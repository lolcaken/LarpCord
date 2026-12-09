/*
 * LarpCord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import * as DataStore from "@api/DataStore";
import { showNotification } from "@api/Notifications";
import { failedPlugins, isPluginEnabled } from "@api/PluginManager";
import { t } from "@utils/i18n";
import { SettingsRouter } from "@webpack/common";
import { patchProblems } from "@webpack/patcher";

const NOTIFIED_KEY = "LarpCord_notifiedBrokenPlugins";
// Most of Discord's code has loaded by then, and with it most of what plugins change
const CHECK_AFTER = 30_000;

/** How many of a plugin's changes to Discord found their spot but didn't apply, so far this session */
export const getPatchProblemCount = (name: string) => patchProblems.get(name)?.size ?? 0;

/** Plugins that are on and partly not working on this version of Discord */
export function getBrokenPlugins() {
    return [...patchProblems.keys()].filter(name => isPluginEnabled(name)).sort();
}

let notifiedStartFailures = false;

/** Notifies once per new set of broken plugins (usually right after a Discord update), so it doesn't nag */
export function watchPluginHealth() {
    setTimeout(async () => {
        // Plugins that failed to start are still marked on, so the switch alone never says why they do nothing
        const failed = [...failedPlugins];
        if (failed.length && !notifiedStartFailures) {
            notifiedStartFailures = true;
            showNotification({
                title: failed.length === 1
                    ? t("{name} failed to start", { name: failed[0] })
                    : t("{count} plugins failed to start", { count: failed.length }),
                body: t("{list}. They stay on, so nothing is turned off for you. Open the Plugins tab to see which and turn them off there.", { list: failed.join(", ") }),
                color: "#eed202",
                onClick: () => SettingsRouter.openUserSettings("larpcord_plugins_panel")
            });
        }

        const broken = getBrokenPlugins();
        if (!broken.length) return;

        const key = broken.join(",");
        if (await DataStore.get(NOTIFIED_KEY) === key) return;
        await DataStore.set(NOTIFIED_KEY, key);

        showNotification({
            title: broken.length === 1
                ? t("{name} needs a fix for this Discord version", { name: broken[0] })
                : t("{count} plugins need a fix for this Discord version", { count: broken.length }),
            body: t("Discord changed code they rely on, so part of what they do may not work until LarpCord updates them. Click to see which."),
            noPersist: true,
            onClick: () => SettingsRouter.openUserSettings("larpcord_diagnostics_panel")
        });
    }, CHECK_AFTER);
}
