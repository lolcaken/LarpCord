/*
 * LarpCord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { build } from "esbuild";

const root = resolve(import.meta.dirname, "..");
const require = createRequire(import.meta.url);
const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
const names = ["patcher.js", "preload.js", "renderer.js", "renderer.css"];
const digest = value => createHash("sha256").update(value).digest("hex");

for (const platform of ["win32", "darwin", "linux"]) {
    const dir = mkdtempSync(join(tmpdir(), "larpcord-update-"));
    const ctx = globalThis.updateTest = { handlers: {}, listeners: {}, renamed: 0, attempts: 0, failSwap: false, events: [], dir };
    const stubs = {
        electron: `export const app = {
            on: (name, fn) => (updateTest.listeners[name] ??= []).push(fn), getLocale: () => "en",
            relaunch: () => { if (updateTest.failRelaunch) throw Error("Relaunch unavailable"); updateTest.events.push("relaunch"); },
            exit: code => { updateTest.events.push("exit:" + code); }, quit: () => updateTest.events.push("quit")
        }; export class BrowserWindow {} export class Notification { static isSupported() {return false;} }
        export const ipcMain = { handle: (name, fn) => updateTest.handlers[name] = fn };`,
        "@main/bootGuard": "export function forgetFailedStarts() {}",
        "@main/settings": "export const RendererSettings = { store: { autoUpdate: false } };",
        "@main/utils/externalLinks": "export function openExternally() {}",
        "@main/utils/http": "export const fetchJson = async () => updateTest.manifest; export const fetchBuffer = async () => Buffer.from('new');",
        "~git-hash": "export default 'old';",
        "~git-remote": "export default 'lolcaken/LarpCord';",
        "file://updateKey.pem": `export default ${JSON.stringify(publicKey.export({ type: "spki", format: "pem" }))};`,
        "fs/promises": `export * from "node:fs/promises";
            import * as fs from "node:fs/promises";
            export async function rename(from,to) {
                updateTest.attempts++;
                if (updateTest.failSwap && to.endsWith("preload.js")) throw Object.assign(Error("File locked"),{code:"EPERM"});
                updateTest.renamed++; return fs.rename(from,to);
            }`
    };
    try {
        await build({
            stdin: { contents: 'export * from "./src/main/updater/rollback"; import "./src/main/updater/http";', resolveDir: root },
            bundle: true, platform: "node", format: "cjs", outfile: join(dir, "test.cjs"), tsconfig: join(root, "tsconfig.json"),
            define: { IS_DISCORD_DESKTOP: "true", IS_LARPCORD_DESKTOP: "false", IS_STANDALONE: "true", BUILD_TIMESTAMP: "1", "process.platform": JSON.stringify(platform) },
            plugins: [{ name: "update-stubs", setup(b) {
                b.onResolve({ filter: /.*/ }, args => args.path in stubs ? { path: args.path, namespace: "stub" } : null);
                b.onLoad({ filter: /.*/, namespace: "stub" }, args => ({ contents: stubs[args.path] }));
            } }]
        });
        const rollback = require(join(dir, "test.cjs"));
        const frame = { url: "https://discord.com/app", origin: "https://discord.com" };
        const event = { senderFrame: frame, sender: { mainFrame: frame } };
        const invoke = name => ctx.handlers[`LarpCord${name}`](event);
        const manifest = ctx.manifest = { version: "4.2.1", hash: "new", updatedAt: 2, installerSha256: digest("installer"),
            assets: names.map(name => ({ name, url: `https://raw.githubusercontent.com/test/${name}`, sha256: digest("new") })) };
        const payload = [manifest.version, manifest.hash, manifest.updatedAt, manifest.installerSha256, ...manifest.assets.map(a => `${a.name} ${a.sha256}`).sort()].join("\n");
        manifest.signature = sign("sha256", Buffer.from(payload), privateKey).toString("base64");
        const resetFiles = () => names.forEach(name => writeFileSync(join(dir, name), "old"));
        resetFiles();
        assert.equal((await invoke("Update")).value, true);
        const release = rollback.takeUpdateLock();
        try {
            assert.equal((await invoke("Build")).ok, false, "busy update lock must surface a retryable failure");
        } finally { release(); }
        ctx.failSwap = true;
        const failed = await invoke("Build");
        assert.equal(failed.ok, false);
        assert.ok(ctx.attempts >= 5, "Windows file locks are retried");
        for (const name of names) assert.equal(readFileSync(join(dir, name), "utf8"), "old", "a partial swap restores every old file");
        assert.ok(!readdirSync(dir).some(name => /\.(lock|update)$/.test(name)), "locks and staging files released on failure");
        ctx.failSwap = false;
        assert.equal((await invoke("Update")).value, true, "a failed copy can retry the same signed release");
        assert.equal((await invoke("Build")).value, true);
        for (const name of names) assert.equal(readFileSync(join(dir, name), "utf8"), "new");
        assert.deepEqual(ctx.events, [], "app stays open until successful staging and explicit restart");
        ctx.failRelaunch = true;
        assert.equal((await invoke("RestartUpdate")).ok, false);
        assert.deepEqual(ctx.events, [], "failed relaunch must not exit");
        ctx.failRelaunch = false;
        assert.equal((await invoke("RestartUpdate")).ok, true);
        assert.deepEqual(ctx.events, ["relaunch", "exit:0"]);
        assert.ok(!readdirSync(dir).some(name => name.endsWith(".lock")));
        console.log(`${platform}: update lock, partial-swap recovery, retry and relaunch passed`);
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
}
