/*
 * LarpCord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { app } from "electron";
import { join } from "path";

import { migrateLegacyData } from "./migrateLegacyData";

const APP_FOLDER = "LarpCord";
const LEGACY_APP_FOLDER = "Endcord";

/** Where this build keeps its settings, themes and caches, and where the Endcord build kept them before the fork renamed */
function resolveDataDir(): { dataDir: string; legacyDir?: string; } {
    // An explicit folder is used as given: whoever set it decides what migrates
    const explicit = process.env.LARPCORD_USER_DATA_DIR ?? process.env.ENDCORD_USER_DATA_DIR;
    if (explicit) return { dataDir: explicit };

    if (process.env.DISCORD_USER_DATA_DIR) {
        const parent = join(process.env.DISCORD_USER_DATA_DIR, "..");
        return {
            dataDir: join(parent, `${APP_FOLDER}Data`),
            legacyDir: join(parent, `${LEGACY_APP_FOLDER}Data`)
        };
    }

    // Discord's userData is %APPDATA%\discord, so this is %APPDATA%\LarpCord there, ~/.config/LarpCord on Linux and
    // ~/Library/Application Support/LarpCord on macOS
    const parent = join(app.getPath("userData"), "..");
    return {
        dataDir: join(parent, APP_FOLDER),
        legacyDir: join(parent, LEGACY_APP_FOLDER)
    };
}

const { dataDir, legacyDir } = resolveDataDir();

// Read-only copy of an existing Endcord folder, before anything reads a settings file (see migrateLegacyData)
migrateLegacyData(dataDir, legacyDir);

export const DATA_DIR = dataDir;
export const SETTINGS_DIR = join(DATA_DIR, "settings");
export const THEMES_DIR = join(DATA_DIR, "themes");
export const QUICK_CSS_PATH = join(SETTINGS_DIR, "quickCss.css");
export const SETTINGS_FILE = join(SETTINGS_DIR, "settings.json");
export const NATIVE_SETTINGS_FILE = join(SETTINGS_DIR, "native-settings.json");

export const IS_VANILLA = /* @__PURE__ */ process.argv.includes("--vanilla");
