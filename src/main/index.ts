/*
 * LarpCord, a Discord client mod
 * Copyright (c) 2023 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import "./ipcMain";

import { IpcEvents } from "@shared/IpcEvents";
import { app, BrowserWindow, net, protocol } from "electron";
import { join } from "path";
import { pathToFileURL } from "url";

import { isGpuDisabledRequested, watchRendererCrash } from "./bootGuard";
import { initCsp } from "./csp";
import { initMemoryTrim } from "./memoryTrim";
import { preOpenRenderer } from "./preOpenRenderer";
import { RendererSettings } from "./settings";
import { IS_VANILLA, THEMES_DIR } from "./utils/constants";
import { ensureSafePath } from "./utils/ensureSafePath";
import { installExt } from "./utils/extensions";
import { isLowEndMode } from "./utils/lowEnd";

// Rasterization on the GPU keeps scrolling and animation off the CPU. A record left by two GPU crashes (see
// ./bootGuard) drops acceleration instead, so a broken driver starts a usable window rather than a black one.
// The disk cache is bounded either way: Chromium's default grows until the drive complains
if (isGpuDisabledRequested()) app.commandLine.appendSwitch("disable-gpu");
else if (RendererSettings.store.gpuRasterization === true && !app.commandLine.hasSwitch("disable-gpu")) {
    app.commandLine.appendSwitch("enable-gpu-rasterization");
    app.commandLine.appendSwitch("enable-zero-copy");
}
app.commandLine.appendSwitch("disk-cache-size", "104857600");

// The desktop shell locks itself (its main.js), so this is Discord's own process only: a second launch focuses
// the running window instead of racing it on the shared settings and cache files
if (!IS_LARPCORD_DESKTOP && !app.requestSingleInstanceLock()) app.quit();
else if (!IS_LARPCORD_DESKTOP) app.on("second-instance", () => {
    const win = BrowserWindow.getAllWindows().find(w => !w.isDestroyed());
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
});

if (IS_LARPCORD_DESKTOP) preOpenRenderer();

// The renderer caps its own frame rate while it believes nothing is looking at it. document.hasFocus() can briefly read
// false while Discord moves focus into a popout, so the window's own focus state is what the renderer is told
app.on("browser-window-created", (_event, win) => {
    const sendFocus = () => {
        if (!win.isDestroyed()) win.webContents.send(IpcEvents.WINDOW_FOCUS_CHANGE, win.isFocused());
    };
    win.on("focus", sendFocus);
    win.on("blur", sendFocus);
});

if (IS_LARPCORD_DESKTOP || !IS_VANILLA) {
    app.whenReady().then(() => {
        protocol.handle("larpcord", ({ url: unsafeUrl }) => {
            let url = decodeURI(unsafeUrl).slice("larpcord://".length).replace(/\?v=\d+$/, "");

            if (url.endsWith("/")) url = url.slice(0, -1);

            if (url.startsWith("/themes/")) {
                const theme = url.slice("/themes/".length);

                const safeUrl = ensureSafePath(THEMES_DIR, theme);
                if (!safeUrl) {
                    return new Response(null, {
                        status: 404
                    });
                }

                return net.fetch(pathToFileURL(safeUrl).toString());
            }

            // Source Maps! Maybe there's a better way but since the renderer is executed
            // from a string I don't think any other form of sourcemaps would work

            switch (url) {
                case "renderer.js.map":
                case "endcordDesktopRenderer.js.map":
                case "preload.js.map":
                case "endcordDesktopPreload.js.map":
                case "patcher.js.map":
                case "endcordDesktopMain.js.map":
                    return net.fetch(pathToFileURL(join(__dirname, url)).toString());
                default:
                    return new Response(null, {
                        status: 404
                    });
            }
        });

        try {
            if (RendererSettings.store.enableReactDevtools)
                installExt("fmkadmapgofadopljbjfkapdkoienihi")
                    .then(() => console.info("[LarpCord] Installed React Developer Tools"))
                    .catch(err => console.error("[LarpCord] Failed to install React Developer Tools", err));
        } catch { }


        initCsp();
    });
}

if (IS_DISCORD_DESKTOP) {
    require("./patcher");
}

/**
 * Endcord Desktop hands its Discord window over once it's made (see desktop/src/main.ts), for what the patcher does to
 * Discord's own window that doesn't depend on the window's options
 */
export function setupMainWindow(win: BrowserWindow) {
    watchRendererCrash(win);
    if (!RendererSettings.store.disableBackgroundMemoryTrim) initMemoryTrim(win, { lowEnd: isLowEndMode() });
}
