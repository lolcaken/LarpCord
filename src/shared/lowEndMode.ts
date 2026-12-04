/*
 * LarpCord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/** `auto` follows the hardware, `on` and `off` are the person's choice */
export type LowEndMode = "auto" | "on" | "off";

/** 6 GB and less, or 4 threads and less, is a laptop that needs the lighter settings */
export const LOW_END_MAX_MEMORY = 6 * 1024 ** 3;
export const LOW_END_MAX_THREADS = 4;

/** The LARPCORD_LOW_END variable wins over the setting: "1" forces it on, "0" off, anything else follows the setting */
export function envLowEndOverride(value: string | undefined): boolean | undefined {
    if (value === "1" || value?.toLowerCase() === "true") return true;
    if (value === "0" || value?.toLowerCase() === "false") return false;
    return undefined;
}

export function resolveLowEnd(mode: LowEndMode | undefined, hardwareLowEnd: boolean, forced?: boolean): boolean {
    if (forced !== undefined) return forced;

    switch (mode) {
        case "on": return true;
        case "off": return false;
        default: return hardwareLowEnd;
    }
}
