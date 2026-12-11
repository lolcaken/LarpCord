/*
 * LarpCord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { addAudioProcessor, removeAudioProcessor } from "@api/AudioPlayer";
import { addProfileBadge, removeProfileBadge } from "@api/Badges";
import { addChatBarButton, addChatBarButtonWrapper, removeChatBarButton, removeChatBarButtonWrapper } from "@api/ChatButtons";
import { registerCommand, unregisterCommand } from "@api/Commands";
import { addContextMenuPatch, removeContextMenuPatch } from "@api/ContextMenu";
import { addChannelToolbarButton, addHeaderBarButton, removeChannelToolbarButton, removeHeaderBarButton } from "@api/HeaderBar";
import { addMemberListDecorator, removeMemberListDecorator } from "@api/MemberListDecorators";
import { addMessageAccessory, removeMessageAccessory } from "@api/MessageAccessories";
import { addMessageDecoration, removeMessageDecoration } from "@api/MessageDecorations";
import { addMessageClickListener, addMessagePreEditListener, addMessagePreSendListener, removeMessageClickListener, removeMessagePreEditListener, removeMessagePreSendListener } from "@api/MessageEvents";
import { addMessagePopoverButton, removeMessagePopoverButton } from "@api/MessagePopover";
import { addNicknameIcon, removeNicknameIcon } from "@api/NicknameIcons";
import { addProfileCollection, removeProfileCollection } from "@api/ProfileCollections";
import { addProfileSection, removeProfileSection } from "@api/ProfileSections";
import { findSuspects, IS_SAFE_MODE } from "@api/SafeMode";
import { Settings, SettingsStore } from "@api/Settings";
import { disableStyle, enableStyle } from "@api/Styles";
import { addUserAreaButton, removeUserAreaButton } from "@api/UserArea";
import { traceFunction } from "@debug/Tracer";
import { clearPluginFault, configureLarpErrorHandling, faultedPlugins, recordLarpError } from "@utils/LarpErrorHandling";
import { Logger } from "@utils/Logger";
import { onlyOnce } from "@utils/onlyOnce";
import { canonicalizeFind, canonicalizeReplacement } from "@utils/patches";
import { DefinedSettings, Patch, Plugin, PluginDef, PluginSettingDef, ReporterTestable, StartAt } from "@utils/types";
import { FluxDispatcher } from "@webpack/common";
import { patches } from "@webpack/patcher";

import Plugins, { getPluginFlag, getPluginListInfo, isPluginLoaded, PluginMeta, preloadPluginCode, setPluginLoadHook } from "~plugins";

import { applyNewPluginDefaults } from "./pluginDefaults";
export { Plugins as plugins };
const logger = new Logger("PluginManager", "#a6d189");

/** Plain CSS imported inside a plugin folder, registered at build time and only injected while that plugin runs */
function getFolderStyles(name: string): string[] {
    const folder = PluginMeta[name]?.folderName;
    return (folder && window.LarpCordPluginStyles?.[folder]) || [];
}

export const PMLogger = logger;

/** Whether we have subscribed to flux events of all the enabled plugins when FluxDispatcher was ready */
let enabledPluginsSubscribedFlux = false;
const subscribedFluxEventsPlugins = new Set<string>();

/** The plugins people see in the list, which leaves out hidden ones and APIs with nothing to set */
export const isListedPlugin = (plugin: Plugin) => !plugin.hidden && (!!plugin.settings || !plugin.name.endsWith("API"));

export function isPluginEnabled(p: string) {
    // Must not load lazy plugins: this runs for every plugin at startup.
    // A plugin can only be a dependency once something loaded it.
    return (
        getPluginFlag(p, "required") ||
        (isPluginLoaded(p) && Plugins[p]?.isDependency) ||
        // In safe mode only what LarpCord itself needs runs. The choices stay saved for the next normal start
        (!IS_SAFE_MODE && Settings.plugins[p]?.enabled)
    ) ?? false;
}

export function isSettingHidden(settings: DefinedSettings, setting: PluginSettingDef) {
    if (!("hidden" in setting)) return false;

    return typeof setting.hidden === "function"
        ? setting.hidden.call(settings)
        : Boolean(setting.hidden);
}

export function isSettingDisabled(settings: DefinedSettings, setting: PluginSettingDef) {
    if (!("disabled" in setting)) return false;

    return typeof setting.disabled === "function"
        ? setting.disabled.call(settings)
        : Boolean(setting.disabled);
}

export function hasAnyVisibleSettings({ settings }: Plugin) {
    return !!settings && Object.values(settings.def).some(s => !isSettingHidden(settings, s));
}

export function addPatch(newPatch: Omit<Patch, "plugin">, pluginName: string, pluginPath = `LarpCord.Plugins.plugins[${JSON.stringify(pluginName)}]`) {
    const patch = newPatch as Patch;
    patch.plugin = pluginName;

    if (IS_REPORTER) {
        delete patch.predicate;
        delete patch.group;
    }

    if (patch.predicate && !patch.predicate()) return;

    canonicalizeFind(patch);
    if (!Array.isArray(patch.replacement)) {
        patch.replacement = [patch.replacement];
    }

    for (const replacement of patch.replacement) {
        canonicalizeReplacement(replacement, pluginPath);

        if (IS_REPORTER) {
            delete replacement.predicate;
        }
    }

    patch.replacement = patch.replacement.filter(({ predicate }) => !predicate || predicate());

    patches.push(patch);
}

function isReporterTestable(p: Plugin, part: ReporterTestable) {
    return p.reporterTestable == null
        ? true
        : (p.reporterTestable & part) === part;
}

export function pluginRequiresRestart(p: Plugin) {
    return p.requiresRestart !== false && (p.requiresRestart || !!p.patches?.length);
}

function canDisablePlugin(p: Plugin) {
    return !p.required && !p.isDependency && !Object.keys(Plugins).some(name => isPluginEnabled(name)
        && (isPluginLoaded(name) ? Plugins[name].dependencies : getPluginListInfo(name)?.p)?.includes(p.name));
}

/** Disable from Settings or crash recovery. Returns whether a restart is needed, if allowed. */
export function disablePlugin(p: Plugin): boolean | undefined {
    if (!canDisablePlugin(p)) return;
    Settings.plugins[p.name].enabled = false;
    dequeuePending(p);
    // Plugins with patches need a restart, the rest can stop right away.
    if (pluginRequiresRestart(p)) return true;
    if (p.started) return !stopPlugin(p);
    unsubscribePluginFluxEvents(p, FluxDispatcher);
    clearPluginFault(p.name);
    return false;
}

/**
 * Required APIs and plugins with patches have to be in place before Discord uses the modules they change. Everything
 * else can start once the first frame is on screen.
 * shortcut: a plugin that needs to run before first paint but has neither flag starts in the first idle batch.
 */
function mustStartAtBoot(name: string, p: Plugin) {
    return getPluginFlag(name, "required") || !!p.patches?.length;
}

/** How long one idle slice may hold the thread before yielding */
const BOOT_SLICE_MS = 5;

/** Plugins waiting for an idle slice. Module-level, so stop(), toggles and flushPendingPluginStarts() all see the same queue */
const pendingStarts: Plugin[] = [];
let bootScheduled = false;

function dequeuePending(p: Plugin) {
    const at = pendingStarts.indexOf(p);
    if (at >= 0) pendingStarts.splice(at, 1);
}

function scheduleBootBatch(first = false) {
    if (bootScheduled || !pendingStarts.length) return;
    bootScheduled = true;
    const next = () => {
        bootScheduled = false;
        runBootBatch();
    };
    if (first) {
        // A window that starts hidden in the tray has no first frame to wait for; its background plugins still start
        if (document.hidden) setTimeout(next, 0);
        else requestAnimationFrame(() => setTimeout(next, 0));
    } else if (!document.hidden && typeof window.requestIdleCallback === "function") window.requestIdleCallback(next, { timeout: 500 });
    else setTimeout(next, 0);
}

function runBootBatch() {
    const end = performance.now() + BOOT_SLICE_MS;
    while (pendingStarts.length) {
        startPlugin(pendingStarts.shift()!);
        if (performance.now() >= end) break;
    }
    if (pendingStarts.length) scheduleBootBatch();
}

/**
 * Starts everything still queued, right now. Teardown paths and tests call this so a pending idle start can
 * never land after the plugin was stopped or the settings under it changed; each start keeps its own isolation
 */
export function flushPendingPluginStarts() {
    let flushed = 0;
    while (pendingStarts.length) {
        startPlugin(pendingStarts.shift()!);
        flushed++;
    }
    return flushed;
}

export const startAllPlugins = traceFunction("startAllPlugins", function startAllPlugins(target: StartAt) {
    logger.info(`Starting plugins (stage ${target})`);
    const deferred: Plugin[] = [];

    for (const name in Plugins) {
        if (isPluginEnabled(name) && (!IS_REPORTER || isReporterTestable(Plugins[name], ReporterTestable.Start))) {
            const p = Plugins[name];

            const startAt = p.startAt ?? StartAt.WebpackReady;
            if (startAt !== target) continue;

            // WebpackReady is the 500-plugin stage. Start what the first frame depends on now, then let the rest in
            // small slices, so Discord becomes interactive before their start() work runs
            if (target === StartAt.WebpackReady && !mustStartAtBoot(name, p)) {
                deferred.push(p);
                continue;
            }

            startPlugin(p);
        }
    }

    if (!deferred.length) return;
    pendingStarts.push(...deferred);
    scheduleBootBatch(true);
});

/** The API plugins a plugin uses through its definition, without listing them in dependencies */
function implicitApis(p: Plugin) {
    const apis: string[] = [];
    if (p.commands?.length) apis.push("CommandsAPI");
    if (p.onBeforeMessageEdit || p.onBeforeMessageSend || p.onMessageClick) apis.push("MessageEventsAPI");
    if (p.chatBarButton) apis.push("ChatInputButtonAPI");
    if (p.renderMemberListDecorator) apis.push("MemberListDecoratorsAPI");
    if (p.renderMessageAccessory) apis.push("MessageAccessoriesAPI");
    if (p.renderMessageDecoration) apis.push("MessageDecorationsAPI");
    if (p.messagePopoverButton) apis.push("MessagePopoverAPI");
    if (p.userProfileBadge || (p as any).userProfileBadges) apis.push("BadgeAPI");
    if (p.renderNicknameIcon) apis.push("NicknameIconsAPI");
    if (p.headerBarButton) apis.push("HeaderBarAPI");
    if (p.audioProcessor) apis.push("AudioPlayerAPI");
    if (p.userAreaButton) apis.push("UserAreaAPI");
    if (p.renderProfileCollection) apis.push("ProfileCollectionsAPI");
    if (p.chatBarButtonWrapper) apis.push("ChatInputButtonAPI");
    if (p.renderProfileSection) apis.push("ProfileSectionsAPI");
    return apis;
}

export function startDependenciesRecursive(p: Plugin) {
    const settings = Settings.plugins;
    let restartNeeded = false;
    const failures: string[] = [];

    // Turned on while Discord runs, a plugin also needs the APIs it uses implicitly, which only init enables otherwise
    [...p.dependencies ?? [], ...implicitApis(p)].forEach(d => {
        // A required API runs whatever its stored flag says
        if (!isPluginEnabled(d)) {
            const dep = Plugins[d];
            startDependenciesRecursive(dep);

            // If the plugin has patches, don't start the plugin, just enable it.
            settings[d].enabled = true;
            dep.isDependency = true;

            if (pluginRequiresRestart(dep)) {
                logger.warn(`Enabling dependency ${d} requires restart.`);
                restartNeeded = true;
                return;
            }

            const result = startPlugin(dep);
            if (!result) failures.push(d);
        }
    });

    return { restartNeeded, failures };
}

/** Marks a flux handler that already has the error-reporting wrapper, so toggling a plugin cannot stack wrappers */
const wrappedFluxHandler = Symbol("larpcordWrappedFluxHandler");

export function subscribePluginFluxEvents(p: Plugin, fluxDispatcher: typeof FluxDispatcher) {
    if (p.flux && !subscribedFluxEventsPlugins.has(p.name) && (!IS_REPORTER || isReporterTestable(p, ReporterTestable.FluxEvents))) {
        subscribedFluxEventsPlugins.add(p.name);

        logger.debug("Subscribing to flux events of plugin", p.name);
        for (const [event, handler] of Object.entries(p.flux)) {
            let wrappedHandler = p.flux[event] = handler!;
            if (!(wrappedHandler as any)[wrappedFluxHandler]) {
                const original = wrappedHandler;
                const onFluxError = (e: unknown) => {
                    logger.error(`${p.name}: Error while handling ${event}\n`, e);
                    recordLarpError({ source: "plugin", code: "ERR_PLUGIN_RUNTIME", pluginName: p.name, error: e });
                };
                wrappedHandler = p.flux[event] = function () {
                    // A faulted plugin's listeners pause here: five runtime errors in ten seconds trip the
                    // breaker in LarpErrorHandling, and dropping the event is what stops the 100%-CPU loop.
                    // Restarting or disabling the plugin from the Plugins tab clears the fault
                    if (faultedPlugins.has(p.name)) return;
                    try {
                        const res = original!.apply(p, arguments as any);
                        return res instanceof Promise ? res.catch(onFluxError) : res;
                    } catch (e) {
                        onFluxError(e);
                    }
                };
                Object.defineProperty(wrappedHandler, wrappedFluxHandler, { value: true });
            }

            fluxDispatcher.subscribe(event, wrappedHandler);
        }
    }
}

export function unsubscribePluginFluxEvents(p: Plugin, fluxDispatcher: typeof FluxDispatcher) {
    if (p.flux) {
        subscribedFluxEventsPlugins.delete(p.name);

        logger.debug("Unsubscribing from flux events of plugin", p.name);
        for (const [event, handler] of Object.entries(p.flux)) {
            fluxDispatcher.unsubscribe(event, handler!);
        }
    }
}

export function subscribeAllPluginsFluxEvents(fluxDispatcher: typeof FluxDispatcher) {
    enabledPluginsSubscribedFlux = true;

    for (const name in Plugins) {
        if (!isPluginEnabled(name)) continue;
        subscribePluginFluxEvents(Plugins[name], fluxDispatcher);
    }
}

/** Milliseconds each plugin's start() took this session, for the Diagnostics page */
export const pluginStartTimes = new Map<string, number>();

/** Plugins whose start() threw or rejected this session, read by the Plugins tab and the one startup notice */
export const failedPlugins = new Set<string>();

/** Plugins whose start() took over 10ms this session, read by the Plugins tab's Slow badge. Never auto-disabled */
export const slowPlugins = new Set<string>();
const SLOW_START_MS = 10;

function noteStartFailure(name: string, e: unknown) {
    failedPlugins.add(name);
    logger.error(`Failed to start ${name}\n`, e);
    recordLarpError({ source: "plugin", code: "ERR_PLUGIN_START", pluginName: name, error: e });
}

// The shared error log attributes production stacks (WebpackModule ids, no file paths) through the same
// suspect mapping the boot guard uses, and disables a plugin for the ErrorBoundary fallback without the
// boundary having to import this module
configureLarpErrorHandling({
    attribute: stack => {
        const suspects = findSuspects(stack);
        if (suspects.length === 1) return suspects[0];
    },
    disable: name => {
        const id = isPluginLoaded(name) ? name : Object.keys(PluginMeta).find(key => PluginMeta[key].folderName === name);
        if (!id || !isPluginLoaded(id) || !isPluginEnabled(id)) return;
        const p = Plugins[id];
        if (canDisablePlugin(p)) return () => disablePlugin(p);
    }
});

/** For plugins with no patches, which can start and stop without a restart */
export function setPluginEnabled(name: string, enabled: boolean) {
    Settings.plugins[name].enabled = enabled;

    return enabled ? startPlugin(Plugins[name]) : stopPlugin(Plugins[name]);
}

export const startPlugin = traceFunction("startPlugin", function startPlugin(p: Plugin) {
    const {
        name, commands, contextMenus, managedStyle, userProfileBadge,
        onBeforeMessageEdit, onBeforeMessageSend, onMessageClick,
        chatBarButton, renderMemberListDecorator, renderMessageAccessory, renderMessageDecoration, messagePopoverButton,
        renderNicknameIcon, headerBarButton, audioProcessor, userAreaButton, renderProfileCollection, chatBarButtonWrapper,
        renderProfileSection
    } = p;

    dequeuePending(p);

    if (p.start) {
        logger.info("Starting plugin", name);
        if (p.started) {
            logger.warn(`${name} already started`);
            return false;
        }
        const failed = (e: unknown) => noteStartFailure(name, e);
        try {
            const startedAt = performance.now();
            // A rejected async start() would otherwise go unnoticed
            (p.start() as unknown as Promise<void> | undefined)?.catch?.(failed);
            const tookMs = performance.now() - startedAt;
            pluginStartTimes.set(name, tookMs);
            if (tookMs > SLOW_START_MS) slowPlugins.add(name);
            else slowPlugins.delete(name);
        } catch (e) {
            failed(e);
            return false;
        }
    }

    p.started = true;

    if (commands?.length) {
        logger.debug("Registering commands of plugin", name);
        for (const cmd of commands) {
            try {
                registerCommand(cmd, name);
            } catch (e) {
                noteStartFailure(name, e);
                return false;
            }
        }
    }

    if (enabledPluginsSubscribedFlux) {
        subscribePluginFluxEvents(p, FluxDispatcher);
    }

    if (contextMenus) {
        logger.debug("Adding context menus patches of plugin", name);
        for (const navId in contextMenus) {
            addContextMenuPatch(navId, contextMenus[navId]);
        }
    }

    if (managedStyle) enableStyle(managedStyle);
    for (const style of getFolderStyles(name)) enableStyle(style);

    if (userProfileBadge) addProfileBadge(userProfileBadge);
    const customBadges = (p as any).userProfileBadges;
    if (customBadges && Array.isArray(customBadges)) {
        for (const b of customBadges) {
            addProfileBadge(b);
        }
    }

    if (onBeforeMessageEdit) addMessagePreEditListener(onBeforeMessageEdit);
    if (onBeforeMessageSend) addMessagePreSendListener(onBeforeMessageSend);
    if (onMessageClick) addMessageClickListener(onMessageClick);

    if (chatBarButton) addChatBarButton(name, chatBarButton.render, chatBarButton.icon);
    if (renderMemberListDecorator) addMemberListDecorator(name, renderMemberListDecorator);
    if (renderMessageDecoration) addMessageDecoration(name, renderMessageDecoration);
    if (renderMessageAccessory) addMessageAccessory(name, renderMessageAccessory);
    if (messagePopoverButton) addMessagePopoverButton(name, messagePopoverButton.render, messagePopoverButton.icon);
    if (renderNicknameIcon) addNicknameIcon(name, renderNicknameIcon);
    if (headerBarButton) {
        if (headerBarButton.location === "channeltoolbar") addChannelToolbarButton(name, headerBarButton.render, headerBarButton.priority);
        else addHeaderBarButton(name, headerBarButton.render, headerBarButton.priority);
    }
    if (audioProcessor) addAudioProcessor(name, audioProcessor);
    if (userAreaButton) addUserAreaButton(name, userAreaButton.render, userAreaButton.priority);
    if (renderProfileCollection) addProfileCollection(name, renderProfileCollection.render, renderProfileCollection.priority);
    if (chatBarButtonWrapper) addChatBarButtonWrapper(name, chatBarButtonWrapper.wrapper, chatBarButtonWrapper.priority);
    if (renderProfileSection) addProfileSection(name, renderProfileSection.render, renderProfileSection.priority);

    failedPlugins.delete(name);
    clearPluginFault(name);
    return true;
}, p => `startPlugin ${p.name}`);

export const stopPlugin = traceFunction("stopPlugin", function stopPlugin(p: Plugin) {
    const {
        name, commands, contextMenus, managedStyle, userProfileBadge,
        onBeforeMessageEdit, onBeforeMessageSend, onMessageClick,
        chatBarButton, renderMemberListDecorator, renderMessageAccessory, renderMessageDecoration, messagePopoverButton,
        renderNicknameIcon, headerBarButton, audioProcessor, userAreaButton, renderProfileCollection, chatBarButtonWrapper,
        renderProfileSection
    } = p;
    let ok = true;

    if (p.stop) {
        logger.info("Stopping plugin", name);
        if (!p.started) {
            logger.warn(`${name} already stopped`);
            return false;
        }
        const failed = (e: unknown) => logger.error(`Failed to stop ${name}\n`, e);
        try {
            (p.stop() as unknown as Promise<void> | undefined)?.catch?.(failed);
        } catch (e) {
            failed(e);
            // A throwing stop() must not leave its flux subscriptions, styles and UI hooks behind
            ok = false;
        }
    }

    p.started = false;
    dequeuePending(p);
    failedPlugins.delete(name);
    slowPlugins.delete(name);
    clearPluginFault(name);

    if (commands?.length) {
        logger.debug("Unregistering commands of plugin", name);
        for (const cmd of commands) {
            try {
                unregisterCommand(cmd.name);
            } catch (e) {
                logger.error(`Failed to unregister command ${cmd.name}\n`, e);
                ok = false;
            }
        }
    }

    unsubscribePluginFluxEvents(p, FluxDispatcher);

    if (contextMenus) {
        logger.debug("Removing context menus patches of plugin", name);
        for (const navId in contextMenus) {
            removeContextMenuPatch(navId, contextMenus[navId]);
        }
    }

    if (managedStyle) disableStyle(managedStyle);
    for (const style of getFolderStyles(name)) disableStyle(style);

    if (userProfileBadge) removeProfileBadge(userProfileBadge);
    const customBadgesToRemove = (p as any).userProfileBadges;
    if (customBadgesToRemove && Array.isArray(customBadgesToRemove)) {
        for (const b of customBadgesToRemove) {
            removeProfileBadge(b);
        }
    }

    if (onBeforeMessageEdit) removeMessagePreEditListener(onBeforeMessageEdit);
    if (onBeforeMessageSend) removeMessagePreSendListener(onBeforeMessageSend);
    if (onMessageClick) removeMessageClickListener(onMessageClick);

    if (chatBarButton) removeChatBarButton(name);
    if (renderMemberListDecorator) removeMemberListDecorator(name);
    if (renderMessageDecoration) removeMessageDecoration(name);
    if (renderMessageAccessory) removeMessageAccessory(name);
    if (messagePopoverButton) removeMessagePopoverButton(name);
    if (renderNicknameIcon) removeNicknameIcon(name);
    if (headerBarButton) {
        if (headerBarButton.location === "channeltoolbar") removeChannelToolbarButton(name);
        else removeHeaderBarButton(name);
    }
    if (audioProcessor) removeAudioProcessor(name);
    if (userAreaButton) removeUserAreaButton(name);
    if (renderProfileCollection) removeProfileCollection(name);
    if (chatBarButtonWrapper) removeChatBarButtonWrapper(name);
    if (renderProfileSection) removeProfileSection(name);

    return ok;
}, p => `stopPlugin ${p.name}`);

function bindPluginSettings(p: Plugin) {
    if (!p.settings) return;
    p.settings.pluginName = p.name;

    try {
        for (const [key, def] of Object.entries(p.settings.def ?? {})) {
            if (def.onChange)
                SettingsStore.addChangeListener(`plugins.${p.name}.${key}`, def.onChange);
        }
    } catch (e) {
        logger.error(`Failed to bind settings for ${p.name}\n`, e);
    }
}

let pluginNameByFolder: Map<string, string> | undefined;

function onPluginLoaded(p: Plugin) {
    bindPluginSettings(p);

    // Code imported from another plugin's folder may use that plugin's settings, so load it alongside
    const loadsWith = PluginMeta[p.name]?.loadsWith;
    if (!loadsWith) return;

    pluginNameByFolder ??= new Map(Object.entries(PluginMeta).map(([name, meta]) => [meta.folderName, name]));
    for (const folder of loadsWith) {
        const name = pluginNameByFolder.get(folder);
        if (name) void Plugins[name];
    }
}

export const initPluginManager = onlyOnce(function init() {
    applyNewPluginDefaults(Settings);

    const settings = Settings.plugins;

    // Lazy plugins only get evaluated when something reads them, so bind their settings at that moment.
    // Iterate names below and only read plugin objects that are enabled, to keep disabled ones unloaded.
    setPluginLoadHook(onPluginLoaded);

    // A lazy plugin that renames or absorbs another plugin's settings runs that migration when its module loads.
    // Load it now if those old settings exist, so it is seen as enabled below.
    const { plugins: storedPlugins } = SettingsStore.plain;
    for (const name in PluginMeta) {
        if (PluginMeta[name].migratesFrom?.some(old => old in storedPlugins)) void Plugins[name];
    }

    // The preload already ran the code of the plugins that are on. Get any it didn't know about in one go
    preloadPluginCode(Object.keys(PluginMeta).filter(name => !isPluginLoaded(name) && isPluginEnabled(name)));

    const pluginKeysToBind: Array<keyof PluginDef & `${"on" | "render"}${string}`> = [
        "onBeforeMessageEdit", "onBeforeMessageSend", "onMessageClick",
        "renderMemberListDecorator", "renderMessageAccessory", "renderMessageDecoration", "renderNicknameIcon"
    ];

    const neededApiPlugins = new Set<string>();

    // First round-trip to mark and force enable dependencies
    //
    // FIXME: might need to revisit this if there's ever nested (dependencies of dependencies) dependencies since this only
    // goes for the top level and their children, but for now this works okay with the current API plugins
    for (const name in Plugins) if (isPluginEnabled(name)) {
        const p = Plugins[name];
        p.dependencies?.forEach(d => {
            const dep = Plugins[d];

            if (!dep) {
                const error = new Error(`Plugin ${p.name} has unresolved dependency ${d}`);

                if (IS_DEV) {
                    throw error;
                }

                logger.warn(error);
                return;
            }

            settings[d].enabled = true;
            dep.isDependency = true;
        });

        for (const api of implicitApis(p)) neededApiPlugins.add(api);

        for (const key of pluginKeysToBind) {
            p[key] &&= (p[key] as Function).bind(p);
        }
    }

    for (const p of neededApiPlugins) {
        Plugins[p].isDependency = true;
        settings[p].enabled = true;
    }

    for (const name in Plugins) {
        if (!isPluginEnabled(name)) continue;
        const p = Plugins[name];

        if (p.patches) {
            if (!IS_REPORTER || isReporterTestable(p, ReporterTestable.Patches)) {
                for (const patch of p.patches) {
                    addPatch(patch, p.name);
                }
            }
        }
    }
});
