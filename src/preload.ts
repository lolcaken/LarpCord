/*
 * LarpCord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import type { Settings } from "@api/Settings";
import { debounce } from "@shared/debounce";
import { IpcEvents } from "@shared/IpcEvents";
import { envLowEndOverride, LOW_END_MAX_MEMORY, LOW_END_MAX_THREADS } from "@shared/lowEndMode";
import { RENDERER_FILE } from "@shared/pluginChunks";
import { isDiscordOrigin } from "@shared/trustedOrigins";
import { contextBridge, webFrame } from "electron/renderer";
import { cpus, totalmem } from "os";
import { join } from "path";

import LarpCordNative, { invoke, primeSettings, sendSync } from "./LarpCordNative";
import { discardStartupFile, loadRenderer, splitRenderer } from "./pluginChunkLoader";

// Monaco popout: its code comes from a CDN, so it only gets the three calls it needs
if (location.protocol === "data:") {
    contextBridge.exposeInMainWorld("setCss", debounce(LarpCordNative.quickCss.set));
    contextBridge.exposeInMainWorld("getCurrentCss", LarpCordNative.quickCss.get);
    contextBridge.exposeInMainWorld("getTheme", LarpCordNative.quickCss.getEditorTheme);
} else {
    // Endcord Desktop's window can only stay on Discord (see desktop/src/main.ts), but its blank popouts, which
    // Discord's page fills itself, start this preload too and must not get a second LarpCord
    if (isDiscordOrigin(window.origin) && (IS_DISCORD_DESKTOP || location.protocol === "https:")) {
        contextBridge.exposeInMainWorld("LarpCordNative", LarpCordNative);
        // The renderer decides whether low-end mode applies, from the setting plus this: the page has no os module
        contextBridge.exposeInMainWorld("LarpCordHardwareLowEnd", totalmem() <= LOW_END_MAX_MEMORY || cpus().length <= LOW_END_MAX_THREADS);
        // The variable that forces the mode either way, resolved here because the page can't read the environment
        contextBridge.exposeInMainWorld("LarpCordLowEndForced", envLowEndOverride(process.env.LARPCORD_LOW_END) ?? null);
        invoke(IpcEvents.INIT_FILE_WATCHERS);

        // The renderer file sits next to this preload. Reading it here skips a multi-megabyte synchronous IPC
        // round trip that blocks both the main process and this renderer during startup.
        // Only the script is read and run, with the code of the plugins that are on before it. The translation
        // tables and the other plugins' code after it never run (see @shared/externalLocales, @shared/pluginChunks)
        let settings: Settings | null = null;
        try {
            settings = primeSettings();
        } catch { }

        const rendererPath = join(__dirname, RENDERER_FILE);
        let rendererJs: string;
        try {
            rendererJs = loadRenderer(rendererPath, settings);
        } catch {
            rendererJs = splitRenderer(Buffer.from(sendSync<string>(IpcEvents.PRELOAD_GET_RENDERER_JS), "utf-8"), rendererPath, settings);
        }
        // Wrapped so a failure while the renderer starts prints the stack, which an executeJavaScript rejection never carries
        const source = `try{${rendererJs}}catch(e){console.error("[LarpCord] Renderer failed to start", e && e.stack || e);throw e;}`;
        webFrame.executeJavaScript(source).catch(err => {
            discardStartupFile(rendererPath);
            // The rejected promise has no other handler; log it instead of leaving an unhandled rejection
            console.error("[LarpCord] Renderer failed to start", err);
        });
    }

    // Not supported in sandboxed preload scripts but Discord doesn't support it either so who cares
    if (IS_DISCORD_DESKTOP) require(process.env.DISCORD_PRELOAD!);
}
