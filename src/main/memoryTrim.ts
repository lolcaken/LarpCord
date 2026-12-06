/*
 * LarpCord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { execFile } from "child_process";
import { app, type BrowserWindow } from "electron";
import { existsSync } from "fs";
import { dirname, join } from "path";

// Most people leave Discord running in the tray all day. Once the window has been out of sight for a while,
// ask Chromium to behave as if the system were low on memory: it drops decoded images and Blink caches and
// runs a full V8 garbage collection in every process. Nothing visible changes; the memory is simply returned
// to the OS until the window is shown again.
// LarpCord Desktop on Windows then hands what its processes still hold back to Windows as well, through the app's own
// small helper (desktop/trim/Trim.cs): Windows gives those pages to other programs that need memory and brings them back
// as the window is used again. Hidden in the tray, the app then shows a few tens of MB in Task Manager
const WORKING_SET_HELPER = IS_LARPCORD_DESKTOP && process.platform === "win32" ? join(dirname(process.execPath), "EndcordDesktopTrim.exe") : null;
const SETTLE_TIME = 3_000;
/** Chromium's own HTTP cache; anything above this is pruned on an idle trim */
const CACHE_LIMIT = 25 * 1024 * 1024;
/** After this long without input, a trim can't take a garbage collection pause from a click */
const INPUT_QUIET = 15_000;

export interface MemoryStats {
    usedMb: number;
    /** Measured before and after each trim, so it can stay at zero */
    freedMb: number;
    trims: number;
}

export interface MemoryTrimOptions {
    /** Weak hardware: trim sooner, repeat more often, and hand the pages back on every trim */
    lowEnd?: boolean;
}

let freedKilobytes = 0;
let trims = 0;

const usedKilobytes = () => {
    try {
        return app.getAppMetrics().reduce((total, { memory }) => total + memory.workingSetSize, 0);
    } catch {
        return 0;
    }
};
const toMegabytes = (kilobytes: number) => Math.round(kilobytes / 1024);

/**
 * `light` skips the full V8 collection: used while the window is merely unfocused, so a call or a stream playing in
 * another window doesn't take a garbage-collection pause. Chromium still drops decoded images and idle caches.
 */
async function trim(win: BrowserWindow, light = false) {
    if (win.isDestroyed()) return;

    const { debugger: dbg } = win.webContents;
    const wasAttached = dbg.isAttached();
    try {
        if (!wasAttached) dbg.attach("1.3");
        await dbg.sendCommand("Memory.simulatePressureNotification", { level: light ? "moderate" : "critical" });
        if (!light) await dbg.sendCommand("HeapProfiler.collectGarbage");
    } catch {
        // DevTools or another client may own the debugger; trimming is best effort
    } finally {
        if (!wasAttached && dbg.isAttached()) {
            try { dbg.detach(); } catch { }
        }
    }
}

/** The HTTP cache grows back on its own; a prune is only worth it when it has, and never on a window in use */
async function pruneCache(win: BrowserWindow) {
    if (win.isDestroyed()) return;
    try {
        const { session } = win.webContents;
        if (await session.getCacheSize() > CACHE_LIMIT) await session.clearCache();
    } catch {
        // A trim is best effort, like the rest of this file
    }
}

/** The app's processes, the ids Chromium reports, through the helper; skipped where there's no helper */
function emptyWorkingSets() {
    try {
        if (!WORKING_SET_HELPER || !existsSync(WORKING_SET_HELPER)) return Promise.resolve();
        const ids = app.getAppMetrics().map(({ pid }) => String(pid));
        return new Promise<void>(resolve => {
            try {
                execFile(WORKING_SET_HELPER!, ids, { windowsHide: true, timeout: 10_000 }, () => resolve());
            } catch {
                // A missing helper, an antivirus lock or a spawn failure must never fail the trim
                resolve();
            }
        });
    } catch {
        return Promise.resolve();
    }
}

/**
 * Returns the megabytes this trim gave back. workingSets: also hand the pages to Windows, only for a window that's out of
 * sight, since a window in use would only take them straight back
 */
export async function trimAndMeasure(win: BrowserWindow, { workingSets = false, light = false } = {}) {
    if (win.isDestroyed() || win.webContents.isCurrentlyAudible()) return 0;

    const before = usedKilobytes();

    try {
        await trim(win, light);
        await pruneCache(win);
        await new Promise(resolve => setTimeout(resolve, light ? 1_000 : SETTLE_TIME));
        if (workingSets && !win.isDestroyed() && (!win.isVisible() || win.isMinimized())) await emptyWorkingSets();
    } catch {
        // Trimming is best effort; a failed pass must not reject an IPC call or a timer
        return 0;
    }

    if (win.isDestroyed()) return 0;

    const freed = Math.max(0, before - usedKilobytes());
    freedKilobytes += freed;
    trims++;

    return toMegabytes(freed);
}

export function getMemoryStats(): MemoryStats {
    let used = 0;
    try {
        used = usedKilobytes();
    } catch {
        // The app may be shutting down while the settings page still polls
    }

    return { usedMb: toMegabytes(used), freedMb: toMegabytes(freedKilobytes), trims };
}

export function initMemoryTrim(win: BrowserWindow, { lowEnd = false }: MemoryTrimOptions = {}) {
    // Weak laptops get the memory back sooner; a machine with room to spare waits longer so a reappearing window is instant
    const firstDelay = lowEnd ? 20_000 : 60_000;
    const repeatDelay = lowEnd ? 3 * 60_000 : 10 * 60_000;
    // Long enough that alt-tabbing to a game never pays for a collection, short enough that idle memory comes back
    const unfocusedDelay = 15_000;
    // A window left alone longer than this can afford a full collection, which hands back far more than the light pass
    const deepDelay = 60_000;
    let lastInput = Date.now();

    let timer: ReturnType<typeof setTimeout> | undefined;
    let unfocusedTimer: ReturnType<typeof setTimeout> | undefined;

    const isOutOfSight = () => !win.isDestroyed() && (!win.isVisible() || win.isMinimized());
    const canTrim = () => !win.isDestroyed() && !win.webContents.isCurrentlyAudible();

    const schedule = (delay: number) => {
        clearTimeout(timer);
        timer = setTimeout(async () => {
            if (!isOutOfSight()) return;
            // A hidden window can still be in a call or playing a stream; leave it alone while it is audible
            if (!canTrim()) return schedule(repeatDelay);
            try {
                await trimAndMeasure(win, { workingSets: true });
            } catch { }
            if (isOutOfSight()) schedule(repeatDelay);
        }, delay);
    };

    const onHidden = () => schedule(firstDelay);
    const onShown = () => clearTimeout(timer);

    // Unfocused but still visible: only a light pass, and never while something is playing, so voice, video and screen
    // share keep their frames. A window back in focus cancels it. Input is watched so a collection can never land while
    // someone is typing or clicking, and every input restarts the quiet window
    const onBlur = () => {
        clearTimeout(unfocusedTimer);
        if (!canTrim() || win.isFocused()) return;
        unfocusedTimer = setTimeout(async () => {
            if (!canTrim() || win.isFocused()) return;
            // Recent input means the person is still there, even if the window reports itself unfocused
            if (Date.now() - lastInput < INPUT_QUIET) return onBlur();
            try {
                await trimAndMeasure(win, { light: true });
            } catch { }
            if (!canTrim() || win.isFocused()) return;

            clearTimeout(unfocusedTimer);
            unfocusedTimer = setTimeout(async () => {
                if (!canTrim() || win.isFocused()) return;
                if (Date.now() - lastInput < INPUT_QUIET) return onBlur();
                try {
                    await trimAndMeasure(win, { workingSets: true });
                } catch { }
                if (canTrim() && !win.isFocused()) onBlur();
            }, deepDelay);
        }, unfocusedDelay);
    };
    const onFocus = () => clearTimeout(unfocusedTimer);

    // Any input cancels a trim that was already on its way, then waits the quiet period again
    if (!win.isDestroyed()) {
        win.webContents.on("input-event", () => {
            lastInput = Date.now();
            if (unfocusedTimer !== undefined) {
                clearTimeout(unfocusedTimer);
                unfocusedTimer = undefined;
                onBlur();
            }
        });
    }

    win.on("hide", onHidden);
    win.on("minimize", onHidden);
    win.on("show", onShown);
    win.on("restore", onShown);
    win.on("closed", () => {
        clearTimeout(timer);
        clearTimeout(unfocusedTimer);
    });
    win.on("blur", onBlur);
    win.on("focus", onFocus);
}
