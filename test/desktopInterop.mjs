/*
 * LarpCord, a Discord client mod
 * Copyright (c) 2026 rootpoi and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { runInNewContext } from "node:vm";

const dist = resolve(import.meta.dirname, "../dist");
const require = createRequire(import.meta.url);
const preload = readFileSync(join(dist, "endcordDesktopPreload.js"), "utf8");

function load(origin) {
    const bridge = new Map(), scripts = [];
    const electron = {
        contextBridge: { exposeInMainWorld: (name, value) => bridge.set(name, value) },
        ipcRenderer: { invoke: async () => {}, sendSync: () => ({ plugins: {} }), on() {} },
        webFrame: { executeJavaScript: async script => { scripts.push(script); } }
    };
    runInNewContext(preload, {
        require: name => name === "electron/renderer" ? electron : require(name),
        __dirname: dist, exports: {}, module: { exports: {} }, process, Buffer, console,
        window: { origin }, location: { protocol: new URL(origin).protocol }, setTimeout() {}
    });
    return { bridge, scripts };
}
const discord = load("https://discord.com");
assert.equal(typeof discord.bridge.get("LarpCordNative")?.updater.confirmUpdate, "function");
assert.ok(discord.scripts.some(script => script.includes("larpcord:renderer:start")));
const foreign = load("https://example.org");
assert.equal(foreign.bridge.size, 0);
assert.equal(foreign.scripts.length, 0);
console.log("Built desktop preload loaded the renderer and restricted the bridge to Discord.");
