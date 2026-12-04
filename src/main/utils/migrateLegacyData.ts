/*
 * LarpCord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { cpSync, existsSync, readFileSync, writeFileSync } from "fs";
import { join } from "path";

/**
 * Folder and plugin names this client used before the fork renamed itself. Anything a person set up in Endcord keeps
 * working in LarpCord: the names are the keys settings are stored under, so they have to move with the data
 */
const RENAMED_PLUGIN_KEYS: Record<string, string> = {
    EndcordToolbox: "LarpCordToolbox",
    HideEndcord: "HideLarpCord"
};

/** Moves plugin entries saved under an old name to the new one, without touching anything else in the file */
function renamePluginKeys(file: string) {
    if (!existsSync(file)) return;

    const data = JSON.parse(readFileSync(file, "utf-8"));
    const plugins = data?.plugins;
    if (!plugins || typeof plugins !== "object") return;

    let changed = false;
    for (const [from, to] of Object.entries(RENAMED_PLUGIN_KEYS)) {
        if (!(from in plugins)) continue;
        plugins[to] ??= plugins[from];
        delete plugins[from];
        changed = true;
    }

    if (changed) writeFileSync(file, `${JSON.stringify(data, null, 4)}\n`);
}

/**
 * First start after the rename: copies an existing Endcord data folder to LarpCord's, if LarpCord has none yet.
 * It is a copy, never a move: the Endcord folder is left exactly as it was, so going back to it keeps everything,
 * and this only ever runs when LarpCord has no folder of its own.
 */
export function migrateLegacyData(targetDir: string, legacyDir?: string) {
    if (!legacyDir || targetDir === legacyDir) return;

    try {
        // With a LarpCord folder that's in use, don't merge into it: a half-copied settings file is worse than none
        if (existsSync(targetDir) || !existsSync(legacyDir)) return;

        cpSync(legacyDir, targetDir, {
            recursive: true,
            force: false,
            errorOnExist: false
        });

        renamePluginKeys(join(targetDir, "settings", "settings.json"));
        renamePluginKeys(join(targetDir, "settings", "native-settings.json"));
    } catch (err) {
        console.error("[LarpCord] Couldn't copy the Endcord data folder", err);
    }
}
