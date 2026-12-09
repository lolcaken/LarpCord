/*
 * LarpCord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { addSuspects, beginBoot, BootRecord, BootState, confirmBoot, isMainPage, isSignedOutPage, readBootRecord, withGpuDisabled } from "@shared/bootGuard";
import { IpcEvents } from "@shared/IpcEvents";
import { app, type BrowserWindow, type IpcMainEvent, type WebContents } from "electron";
import { basename, join } from "path";

import { SETTINGS_DIR } from "./utils/constants";
import { readJsonDurably, writeFileDurably } from "./utils/durableFile";
import { handleIpc } from "./utils/ipc";

// Stable, PTB and Canary share the settings folder but crash on their own, so each keeps its own count
const BOOT_FILE = join(SETTINGS_DIR, `boot-${basename(app.getPath("userData"))}.json`);

let current: BootState | undefined;
/** The main page whose start is in the count and not confirmed yet */
let unconfirmed: WebContents | undefined;
const watched = new WeakSet<WebContents>();

function read() {
    try {
        return readBootRecord(readJsonDurably(BOOT_FILE));
    } catch {
        return readBootRecord(null);
    }
}

function write(record: BootRecord) {
    try {
        writeFileDurably(BOOT_FILE, JSON.stringify(record));
    } catch (err) {
        console.error("[LarpCord] Failed to write the start record", err);
    }
}

/** Asked for by the page as it starts, through the settings channel (see GET_SETTINGS in ./settings) */
export function beginBootFor(event: IpcMainEvent): BootState {
    const url = event.sender.getURL();
    if (current && !isMainPage(url)) return current;

    // A one-shot recovery flag from the command line: safe this start only, and the record on disk is left alone
    if (process.argv.includes("--safe-mode")) {
        const record = read();
        const signedOut = isSignedOutPage(url);
        unconfirmed = signedOut ? undefined : event.sender;
        watchForSignedOut(event.sender);
        return current = { safeMode: true, reason: "manual", failedStarts: record.pending, suspects: record.suspects, lastGood: record.lastGood };
    }

    const [record, state] = beginBoot(read());
    // Signed out, Discord waits on its login page and never confirms
    const signedOut = isSignedOutPage(url);
    if (signedOut) record.pending--;
    unconfirmed = signedOut ? undefined : event.sender;
    watchForSignedOut(event.sender);
    // The page waits for this answer, and a durable write takes tens of milliseconds on Windows. This process
    // outlives a crashing page, so the record still reaches the disk when written right after answering
    setImmediate(() => write(record));
    return current = state;
}

// Signed out, Discord opens /app and only then moves to /login, so that start is taken back out of the count
function watchForSignedOut(page: WebContents) {
    if (watched.has(page)) return;
    watched.add(page);

    page.on("did-navigate-in-page", (_, url, isMainFrame) => {
        if (!isMainFrame || unconfirmed !== page || !isSignedOutPage(url)) return;
        unconfirmed = undefined;
        const record = read();
        if (record.pending) write({ ...record, pending: record.pending - 1 });
    });
}

handleIpc(IpcEvents.BOOT_CONFIRM, (_, enabledPlugins: unknown) => {
    unconfirmed = undefined;
    write(confirmBoot(read(), current?.safeMode || !Array.isArray(enabledPlugins) ? null : enabledPlugins));
});

handleIpc(IpcEvents.BOOT_REPORT_CRASH, (_, plugins: unknown) => write(addSuspects(read(), plugins)));

handleIpc(IpcEvents.BOOT_REQUEST_SAFE_MODE, () => requestSafeNextBoot());

/** The next start is a safe one, whatever the failed-start count says */
export function requestSafeNextBoot() {
    write({ ...read(), safeNext: true });
}

const RENDERER_CRASH_WINDOW = 5 * 60_000;
const crashWatched = new WeakSet<WebContents>();
const rendererCrashes: number[] = [];

/**
 * A renderer that dies minutes after a good start never trips the failed-start count, and a shell that only reloads
 * it would loop forever. Two abnormal exits inside five minutes asks for a safe start instead
 */
export function watchRendererCrash(win: BrowserWindow) {
    const page = win.webContents;
    if (crashWatched.has(page)) return;
    crashWatched.add(page);

    page.on("render-process-gone", (_event, details) => {
        if (details.reason === "clean-exit") return;
        const url = page.getURL();
        if (url && !isMainPage(url)) return;

        const now = Date.now();
        rendererCrashes.push(now);
        while (rendererCrashes.length && now - rendererCrashes[0] > RENDERER_CRASH_WINDOW) rendererCrashes.shift();
        if (rendererCrashes.length >= 2) requestSafeNextBoot();
    });
}

/** An update that never started was undone. The starts it failed were its doing, not the plugins' */
export function forgetFailedStarts() {
    write({ ...read(), pending: 0 });
}

/** Whether the record says to keep the GPU off; read once at startup to set the command-line switches */
export function isGpuDisabledRequested() {
    return read().disableGpu;
}

const GPU_CRASH_WINDOW = 5 * 60_000;
const gpuCrashes: number[] = [];

/**
 * A GPU process that dies twice in five minutes is a driver problem, not a plugin one: the next start is safe
 * and stays off the GPU entirely. Renderer deaths are counted per window in watchRendererCrash above and only
 * ask for the safe start, so a plugin crash loop never permanently costs hardware acceleration
 */
app.on("child-process-gone", (_event, details) => {
    if (details.type !== "GPU" || details.reason === "clean-exit") return;

    const now = Date.now();
    gpuCrashes.push(now);
    while (gpuCrashes.length && now - gpuCrashes[0] > GPU_CRASH_WINDOW) gpuCrashes.shift();
    if (gpuCrashes.length >= 2) write(withGpuDisabled(read()));
});
