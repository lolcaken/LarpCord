/*
 * LarpCord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { Style } from "@api/Styles";

declare global {
    /**
     * This exists only at build time, so references to it in patches should insert it
     * via String interpolation OR use different replacement code based on this
     * but NEVER reference it inside the patched code
     *
     * @example
     * // BAD
     * replace: "IS_WEB?foo:bar"
     * // GOOD
     * replace: IS_WEB ? "foo" : "bar"
     * // also okay
     * replace: `${IS_WEB}?foo:bar`
     */
    export var IS_WEB: boolean;
    export var IS_EXTENSION: boolean;
    export var IS_USERSCRIPT: boolean;
    export var IS_STANDALONE: boolean;
    export var IS_UPDATER_DISABLED: boolean;
    export var IS_DEV: boolean;
    export var IS_REPORTER: boolean;
    export var IS_ANTI_CRASH_TEST: boolean;
    export var IS_DISCORD_DESKTOP: boolean;
    export var IS_LARPCORD_DESKTOP: boolean;
    export var VERSION: string;
    export var BUILD_TIMESTAMP: number;

    export var LarpCordNative: typeof import("./LarpCordNative").default;
    export var LarpCord: typeof import("./LarpCord");
    export var LarpCordStyles: Map<string, Style>;
    export var LarpCordPluginStyles: Record<string, string[]> | undefined;
    /** CSS of LarpCord's own screens, or where it is in the desktop build (see enableScreenStyles in @api/Styles) */
    export var LarpCordScreenStyles: Array<string | { k: string; }> | undefined;
    export var appSettings: {
        set(setting: string, v: any): void;
    };
    /**
     * Only available when running in Electron, undefined on web.
     * Thus, avoid using this or only use it inside an {@link IS_WEB} guard.
     *
     * If you really must use it, mark your plugin as Desktop App only by naming it Foo.desktop.ts(x)
     */
    export var DiscordNative: any;
    export var EndcordDesktopNative: any;
    /** Set by preload.ts: this computer has 6 GB of RAM or less, or 4 threads or less */
    export var LarpCordHardwareLowEnd: boolean | undefined;
    /** Set by preload.ts from LARPCORD_LOW_END: true or false force the mode, null follows the setting */
    export var LarpCordLowEndForced: boolean | null | undefined;

    interface Window extends Record<PropertyKey, any> { }
}

export { };
