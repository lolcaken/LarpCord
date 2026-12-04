/*
 * LarpCord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/** localStorage keys the client and its plugins used before the rename (cache markers, "last seen" notes) */
const RENAMED_PREFIXES: [from: string, to: string][] = [
    ["Endcord", "LarpCord"],
    ["endcord", "larpcord"]
];

/**
 * Copies keys saved under the old name to their new name, once. The old key is left in place so a downgrade still finds
 * it, and a value that already exists under the new name is never overwritten
 */
export function migrateLegacyStorageKeys() {
    try {
        for (let i = 0; i < localStorage.length; i++) {
            const key = localStorage.key(i);
            if (!key) continue;

            const prefix = RENAMED_PREFIXES.find(([from]) => key.startsWith(from));
            if (!prefix) continue;

            const renamed = prefix[1] + key.slice(prefix[0].length);
            if (localStorage.getItem(renamed) != null) continue;

            const value = localStorage.getItem(key);
            if (value != null) localStorage.setItem(renamed, value);
        }
    } catch { }
}
