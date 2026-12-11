/*
 * LarpCord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import "./discordTokens.css";
import "./larpcordTheme.css";
import "./larpcordUi.css";
import "./fixWeirdAppRegionBug.css";
import "./perf.css";

// DO NOT REMOVE UNLESS YOU WISH TO FACE THE WRATH OF THE CIRCULAR DEPENDENCY DEMON!!!!!!!
import { maybeShowWelcome } from "~plugins";

export * as Api from "./api";
export * as Plugins from "./api/PluginManager";
export * as Components from "./components";
export * as Util from "./utils";
export * as Updater from "./utils/updater";
export * as Webpack from "./webpack";
export * as WebpackPatcher from "./webpack/patchWebpack";
export { PlainSettings, Settings };

import { watchPluginHealth } from "@api/PluginHealth";
import { IS_SAFE_MODE, watchStart } from "@api/SafeMode";
import { maybeTakeDailySnapshot } from "@api/SettingsSnapshots";
import { coreStyleRootNode, initStyles } from "@api/Styles";
import { installDelight } from "@components/delight";
import { showSafeModeScreen } from "@components/safeMode";
import { openSettingsTabModal, UpdaterTab } from "@components/settings";
import { installShortcutsHotkey } from "@components/shortcuts";
import { maybeShowWhatsNew } from "@components/whatsNew";
import { debounce } from "@shared/debounce";
import { resolveLowEnd } from "@shared/lowEndMode";
import { IS_WINDOWS } from "@utils/constants";
import { createAndAppendStyle } from "@utils/css";
import { installFrameLimiter, isWindowFocused, setBackgroundFrameRate, setWindowFocused } from "@utils/frameLimiter";
import { recordLarpError } from "@utils/LarpErrorHandling";
import { StartAt } from "@utils/types";
import { SettingsRouter } from "@webpack/common";

import gitHash from "~git-hash";

import { get as dsGet } from "./api/DataStore";
import { NotificationData, showNotification } from "./api/Notifications";
import { initPluginManager, PMLogger, startAllPlugins } from "./api/PluginManager";
import { PlainSettings, Settings, SettingsStore } from "./api/Settings";
import { areLocalSettingsDirty, getCloudSettings, getCloudSyncDirection, markLocalSettingsDirty, putCloudSettings, shouldCloudSync } from "./api/SettingsSync/cloudSync";
import { t } from "./utils/i18n";
import { migrateLegacyStorageKeys } from "./utils/migrateLegacyKeys";
import { relaunch } from "./utils/native";
import { checkForUpdates, update, UpdateLogger } from "./utils/updater";
import { onceReady } from "./webpack";
import { patches } from "./webpack/patchWebpack";
if (IS_REPORTER) {
    require("./debug/runReporter");
}

async function syncSettings() {
    // pre-check for local shared settings
    if (
        Settings.cloud.authenticated &&
        !await dsGet("LarpCord_cloudSecret") // this has been enabled due to local settings share or some other bug
    ) {
        // show a notification letting them know and tell them how to fix it
        showNotification({
            title: t("Cloud Integrations"),
            body: "We've noticed you have cloud integrations enabled in another client! Due to limitations, you will " +
                "need to re-authenticate to continue using them. Click here to go to the settings page to do so!",
            color: "var(--yellow-360)",
            onClick: () => SettingsRouter.openUserSettings("larpcord_cloud_panel")
        });
        return;
    }

    if (
        Settings.cloud.settingsSync && // if it's enabled
        Settings.cloud.authenticated && // if cloud integrations are enabled
        getCloudSyncDirection() !== "manual" // if we're not in manual mode
    ) {
        if (areLocalSettingsDirty() && shouldCloudSync("push")) {
            await putCloudSettings();
        } else if (shouldCloudSync("pull") && await getCloudSettings(false)) { // if we synchronized something (false means no sync)
            // we show a notification here instead of allowing getCloudSettings() to show one to declutter the amount of
            // potential notifications that might occur. getCloudSettings() will always send a notification regardless if
            // there was an error to notify the user, but besides that we only want to show one notification instead of all
            // of the possible ones it has (such as when your settings are newer).
            showNotification({
                title: t("Cloud Settings"),
                body: t("Your settings have been updated! Click here to restart to fully apply changes!"),
                color: "var(--green-360)",
                onClick: relaunch
            });
        }
    }

    const saveSettingsOnFrequentAction = debounce(async () => {
        if (Settings.cloud.settingsSync && Settings.cloud.authenticated && shouldCloudSync("push")) {
            await putCloudSettings();
        }
    }, 60_000);

    SettingsStore.addGlobalChangeListener(() => {
        markLocalSettingsDirty();
        saveSettingsOnFrequentAction();
    });
}

let notifiedForUpdatesThisSession = false;

async function runUpdateCheck() {
    if (IS_UPDATER_DISABLED) return;

    const notify = (data: NotificationData) => {
        if (notifiedForUpdatesThisSession) return;
        notifiedForUpdatesThisSession = true;

        setTimeout(() => showNotification({
            permanent: true,
            noPersist: true,
            ...data
        }), 10_000);
    };

    try {
        const isOutdated = await checkForUpdates();
        if (!isOutdated) return;

        if (Settings.autoUpdate) {
            await update();
            if (Settings.autoUpdateNotification) {
                notify({
                    title: t("LarpCord has been updated!"),
                    body: t("Click here to restart"),
                    onClick: relaunch
                });
            }
            return;
        }

        notify({
            title: t("An LarpCord update is available!"),
            body: t("Click here to view the update"),
            onClick: () => openSettingsTabModal(UpdaterTab!)
        });
    } catch (err) {
        UpdateLogger.error("Failed to check for updates", err);
    }
}

async function init() {
    await onceReady;

    installDelight();
    installShortcutsHotkey();
    startAllPlugins(StartAt.WebpackReady);

    // A day's settings are worth keeping once they've proven to start
    watchStart(() => !IS_SAFE_MODE && maybeTakeDailySnapshot());
    // Discord's screen comes up a moment after its code is ready, and the dialog needs it
    if (IS_SAFE_MODE) setTimeout(showSafeModeScreen, 2_000);
    else if (!IS_REPORTER) {
        watchPluginHealth();
        // Wait for startup, then load first-run setup only when it is needed.
        if (Settings.welcomePending) setTimeout(() => maybeShowWelcome().catch(error => PMLogger.error("Welcome setup failed", error)), 2_000);
    }

    // Tells the updater this release works, otherwise it goes back to the last one after a few tries
    if (!IS_UPDATER_DISABLED && IS_STANDALONE) {
        LarpCordNative.updater.confirmUpdate(gitHash).then(justUpdated => {
            if (!IS_SAFE_MODE) return maybeShowWhatsNew(justUpdated);
        }).catch(() => { });

        // Going back happens before any page is up, so this is where the person finds out
        LarpCordNative.updater.takeRollbackNotice().then(notice => notice && showNotification({
            title: t("An LarpCord update was undone"),
            body: t("Release {hash} didn't start on this PC, so the version before it is running again. The next release will be tried again.", { hash: notice.hash }),
            permanent: true,
            noPersist: true
        })).catch(() => { });
    }

    syncSettings();

    if (!IS_WEB && !IS_UPDATER_DISABLED) {
        runUpdateCheck();

        // Check for updates in the background every 15 minutes for all users
        setInterval(runUpdateCheck, 1000 * 60 * 15); // 15 minutes
    }

    if (IS_DEV) {
        const pendingPatches = patches.filter(p => !p.all && p.predicate?.() !== false);
        if (pendingPatches.length)
            PMLogger.warn(
                "Webpack has finished initialising, but some patches haven't been applied yet.",
                "This might be expected since some Modules are lazy loaded, but please verify",
                "that all plugins are working as intended.",
                "You are seeing this warning because this is a Development build of LarpCord.",
                "\nThe following patches have not been applied:",
                `\n\n${pendingPatches.map(p => `${p.plugin}: ${p.find}`).join("\n")}`
            );
    }
}

if (IS_DISCORD_DESKTOP || IS_LARPCORD_DESKTOP) installFrameLimiter();

// Before anything reads a cache marker, carry over the keys the Endcord build saved
migrateLegacyStorageKeys();

initPluginManager();
initStyles();

// LarpCord's screens are smooth unless pixel style is on. An attribute, so Discord resetting its own classes can't drop it.
// LarpCord starts before the page has an <html>, so it's set again once there is one
const applyPixelStyle = () => document.documentElement?.toggleAttribute("data-ec-pixel", Settings.pixelStyle);
applyPixelStyle();
SettingsStore.addChangeListener("pixelStyle", applyPixelStyle);

// Low-end mode: the heavier Chromium switches were set before start (see main/patcher.ts). Here the interface drops the
// effects that cost GPU time. Every control, theme and plugin works exactly the same
const isLowEnd = () => resolveLowEnd(Settings.lowEndMode, LarpCordHardwareLowEnd === true, LarpCordLowEndForced ?? undefined);

// A window nobody is looking at draws almost nothing, so a game in the foreground gets the whole GPU. Focused, the page
// is never capped here: low-end mode and GameMode still set their own rates through setFrameRate, and this background
// cap is a second layer that only ever slows the page further
const BACKGROUND_FPS = 4;
let backgroundCapped = false;
// The window's own focus state, from the main process. document.hasFocus() can read false for a moment while Discord
// moves focus into a popout or a portal, which used to cap the whole page at 4 FPS mid-click
const applyWindowFocus = () => {
    const background = document.hidden || !isWindowFocused();
    document.documentElement?.toggleAttribute("data-lc-unfocused", background);

    if (background && !backgroundCapped) {
        setBackgroundFrameRate(BACKGROUND_FPS);
        backgroundCapped = true;
    } else if (!background && backgroundCapped) {
        setBackgroundFrameRate(0);
        backgroundCapped = false;
    }
};

const applyLowEndMode = () => {
    document.documentElement?.toggleAttribute("data-lc-lowend", isLowEnd());
};
applyLowEndMode();

// Opt-in speed over smoothness (see perf.css): off by default, so animations and modal blur stay as they are
const applyLowLatencyLite = () => {
    document.documentElement?.classList.toggle("lc-low-latency", !!Settings.lowLatencyLite);
};
applyLowLatencyLite();

try {
    setWindowFocused(LarpCordNative.native.isWindowFocused());
} catch { }
LarpCordNative.native.onWindowFocusChange?.(focused => {
    setWindowFocused(focused);
    applyWindowFocus();
    // GameMode and anything else that reacts to the real window focus rather than a popout
    window.dispatchEvent(new Event("larpcord-window-focus"));
});

applyWindowFocus();
SettingsStore.addChangeListener("lowEndMode", applyLowEndMode);
SettingsStore.addChangeListener("lowLatencyLite", applyLowLatencyLite);

// One net under everything still uncaught: record it in the shared log (scrubbed and deduplicated there).
// Repeated renderer deaths already feed the boot guard through render-process-gone in the main process
window.addEventListener("error", e => recordLarpError({ source: "renderer", code: "ERR_UNCAUGHT", error: e.error ?? e.message }));
window.addEventListener("blur", applyWindowFocus);
window.addEventListener("focus", applyWindowFocus);
document.addEventListener("visibilitychange", applyWindowFocus);
startAllPlugins(StartAt.Init);
init();

document.addEventListener("DOMContentLoaded", () => {
    applyPixelStyle();
    applyLowLatencyLite();
    startAllPlugins(StartAt.DOMContentLoaded);

    // FIXME
    if (IS_DISCORD_DESKTOP && Settings.winNativeTitleBar && IS_WINDOWS) {
        createAndAppendStyle("larpcord-native-titlebar-style", coreStyleRootNode).textContent = "[class*=titleBar]{display: none!important}";
    }
}, { once: true });
