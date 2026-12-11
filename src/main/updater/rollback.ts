/*
 * LarpCord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { forgetFailedStarts } from "@main/bootGuard";
import { readJsonDurably, writeFileDurably } from "@main/utils/durableFile";
import { isMainPage, isSignedOutPage } from "@shared/bootGuard";
import { isDiscordOrigin } from "@shared/trustedOrigins";
import { createHash } from "crypto";
import { app } from "electron";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "fs";
import { basename, join } from "path";

import gitHash from "~git-hash";

import { LARPCORD_FILES } from "./common";

// A release that starts but never reaches a working Discord must not stay installed: every client would be stuck
// with it, unable to fetch the fix. So an update counts as unproven until the renderer says it came up.

// The injected loader starts before Discord sets its profile path.
const channel = /(canary|ptb)(?:\.exe)?$/i.exec(process.execPath)?.[1].toLowerCase() ?? "stable";
const STATE_FILE = join(__dirname, `update-state-${channel}.json`);
const LEGACY_STATE = join(__dirname, "update-state.json");
const rejectionFile = (path: string) => join(__dirname, basename(path).replace("state", "rejected"));
const REJECTED_FILE = rejectionFile(STATE_FILE);
const PREVIOUS_DIR = join(__dirname, "previous");

// All channels share the files on disk. Publish our claim before looking for another live owner.
// Simultaneous claimants may both defer. A dead owner's claim can't keep updates locked.
export function takeUpdateLock() {
    const name = `update-${process.pid}-${Date.now()}.lock`;
    const path = join(__dirname, name);
    const release = () => rmSync(path, { force: true });
    try {
        writeFileSync(path, "", { flag: "wx" });
    } catch {
        return;
    }
    try {
        for (const file of readdirSync(__dirname)) {
            if (file === name) continue;
            const pid = /^update-(\d+)-\d+\.lock$/.exec(file)?.[1];
            if (!pid) continue;
            try {
                process.kill(Number(pid), 0);
            } catch (err) {
                if ((err as NodeJS.ErrnoException).code === "ESRCH") {
                    rmSync(join(__dirname, file), { force: true });
                    continue;
                }
            }
            release();
            return;
        }
        return release;
    } catch {
        release();
    }
}

function withUpdateLock<T>(run: () => T) {
    const release = takeUpdateLock();
    if (!release) return;
    try {
        return run();
    } finally {
        release();
    }
}

// Discord reloads itself now and then, so one failed load proves nothing
const MAX_UNCONFIRMED_LOADS = 3;
// A failed start can be Discord's doing rather than the release's, so the release gets another chance after a day
const REJECTION_TTL = 24 * 60 * 60_000;

interface UpdateState {
    hash: string;
    /** Still true on disk means the files were being swapped when the process died, so they may be from two releases */
    swapping: boolean;
    loads: number;
    /** SHA-256 of each kept file. Missing in a state written by an older LarpCord */
    previous?: Record<string, string>;
    /** SHA-256 of each file of the release being installed. Missing in a state written by an older LarpCord */
    next?: Record<string, string>;
}

interface Rejection {
    hash: string;
    at?: number;
    notified?: boolean;
}

const readState = (path = STATE_FILE) => readJsonDurably<UpdateState>(path);
const writeState = (state: UpdateState, path = STATE_FILE) => writeFileDurably(path, JSON.stringify(state));
const readRejection = () => readJsonDurably<Rejection>(REJECTED_FILE);
const sha256 = (path: string) => createHash("sha256").update(readFileSync(path)).digest("hex");
const installedHash = (name: string) => existsSync(join(__dirname, name)) ? sha256(join(__dirname, name)) : undefined;

/** Whether each installed file is the kept one or the update's. Anything else was put there since, by an installer or by hand */
function installedByUpdate({ previous, next }: UpdateState) {
    if (!previous || !next) return true;

    return LARPCORD_FILES.every(name => {
        const installed = installedHash(name);
        return installed === previous[name] || installed === next[name];
    });
}

/** Returns whether the kept files were put back. A kept copy that changed on disk since it was saved stays out */
function restorePreviousVersion(state: UpdateState, path = STATE_FILE) {
    if (!installedByUpdate(state)) {
        console.error(`[LarpCord] Rollback ${state.hash} skipped: files changed`);
        rmSync(path, { force: true });
        return false;
    }

    const kept = LARPCORD_FILES.filter(name => existsSync(join(PREVIOUS_DIR, name)));
    const changed = state.previous ? kept.filter(name => sha256(join(PREVIOUS_DIR, name)) !== state.previous![name]) : [];

    if (changed.length) {
        console.error(`[LarpCord] Rollback ${state.hash} skipped: changed backup (${changed.join(", ")})`);
    } else {
        for (const name of kept) copyFileSync(join(PREVIOUS_DIR, name), join(__dirname, name));
        console.error(`[LarpCord] Rolled back ${state.hash} after failed starts`);
    }

    writeFileDurably(rejectionFile(path), JSON.stringify({ hash: state.hash, at: Date.now(), notified: false }));
    rmSync(path, { force: true });
    // Or the next start would be a safe one, blaming the plugins for what the release did
    if (path === STATE_FILE) forgetFailedStarts();
    return !changed.length;
}

export function isRejectedUpdate(hash: string) {
    const rejection = readRejection();
    return rejection?.hash === hash && Date.now() - (rejection.at ?? 0) < REJECTION_TTL;
}

/** Call before the installed files are replaced. `next` holds the SHA-256 of each file about to be installed */
export function keepPreviousVersion(hash: string, next?: Record<string, string>) {
    const state = readState();
    if (state?.swapping) {
        // The files on disk are from two releases. A retry of the same one keeps what was kept before it
        if (state.hash === hash && state.previous && Object.keys(state.previous).every(name => existsSync(join(PREVIOUS_DIR, name)))) {
            writeState({ ...state, loads: 0, next });
            return;
        }
        recoverInterruptedUpdate();
    }

    mkdirSync(PREVIOUS_DIR, { recursive: true });
    const previous: Record<string, string> = {};
    for (const name of LARPCORD_FILES) {
        const current = join(__dirname, name);
        if (!existsSync(current)) continue;

        copyFileSync(current, join(PREVIOUS_DIR, name));
        previous[name] = sha256(current);
    }

    writeState({ hash, swapping: true, loads: 0, previous, next });
}

/** Call once every file is in place */
export function finishSwap(hash: string, path = STATE_FILE) {
    writeState({ ...readState(path), hash, swapping: false, loads: 0 }, path);
}

/** Called by the renderer once LarpCord is running. Returns whether this is the first start of an update */
export function confirmUpdate(hash: string) {
    return withUpdateLock(() => {
        const state = readState();
        if (!state || state.hash !== hash || state.swapping) return false;

        // A later release that starts makes the rejection of an earlier one old news
        if (readRejection()?.hash !== state.hash) rmSync(REJECTED_FILE, { force: true });
        rmSync(STATE_FILE, { force: true });
        return true;
    }) ?? false;
}

/** The release that was undone, handed out once so the renderer can say so */
export function takeRollbackNotice() {
    return withUpdateLock(() => {
        const rejection = readRejection();
        if (!rejection || rejection.notified) return null;

        writeFileDurably(REJECTED_FILE, JSON.stringify({ ...rejection, notified: true }));
        return { hash: rejection.hash };
    }) ?? null;
}

export function getRollbackStatus() {
    return {
        pending: existsSync(STATE_FILE),
        hasPrevious: LARPCORD_FILES.every(name => existsSync(join(PREVIOUS_DIR, name))),
        rejected: readRejection()?.hash ?? null
    };
}

/** Returns whether the previous version was put back */
export function recoverInterruptedUpdate(path = STATE_FILE) {
    const state = readState(path);
    if (!state?.swapping) return false;

    // Every file made it, only the note saying so didn't, or an installer put the same release in place since
    if (state.next && LARPCORD_FILES.every(name => installedHash(name) === state.next![name])) {
        finishSwap(state.hash, path);
        return false;
    }

    return restorePreviousVersion(state, path);
}

/** An interrupted swap can have left shared files mixed even if this process belongs to another channel. */
export function recoverInterruptedUpdates() {
    const legacy = readState(LEGACY_STATE);
    if (legacy?.hash === gitHash && !existsSync(STATE_FILE))
        renameSync(LEGACY_STATE, STATE_FILE);
    for (const name of readdirSync(__dirname))
        if (/^update-state(?:-(?:stable|ptb|canary))?\.json$/.test(name))
            recoverInterruptedUpdate(join(__dirname, name));
}

/** Returns whether the previous version was put back, in which case the page needs loading again */
export function recordUnconfirmedLoad(hash: string) {
    const state = readState();
    if (!state || state.hash !== hash || state.swapping) return false;

    if (++state.loads < MAX_UNCONFIRMED_LOADS) {
        writeState(state);
        return false;
    }

    return restorePreviousVersion(state);
}

/** Takes a load back out of the count: its page turned out to be the login screen, where no update can be confirmed */
export function forgiveUnconfirmedLoad(hash: string) {
    const state = readState();
    if (!state?.loads || state.hash !== hash || state.swapping) return;

    state.loads--;
    writeState(state);
}

/**
 * Undoes a swap that failed partway: puts the kept copies back and drops the pending state, without marking
 * the release rejected — a lock or disk hiccup mid-swap says nothing about the release itself, and the same
 * signed release stays retryable
 */
export function abortSwap(path = STATE_FILE) {
    const state = readState(path);
    let failed = false;
    for (const name of LARPCORD_FILES) {
        const kept = join(PREVIOUS_DIR, name);
        try {
            if (existsSync(kept)) {
                copyFileSync(kept, join(__dirname, name));
                const expected = state?.previous?.[name];
                if (expected && sha256(join(__dirname, name)) !== expected) failed = true;
            } else rmSync(join(__dirname, name), { force: true });
        } catch {
            failed = true;
        }
    }
    // Only drop the journal when every file is verifiably back; otherwise the next start retries the restore
    if (!failed) rmSync(path, { force: true });
    else console.error("[LarpCord] Failed swap rollback incomplete; keeping update state for the next start");
}

export function restartAfterUpdate() {
    // Relaunch first, exit only once it took: exiting after a failed relaunch would strand the user outside Discord
    app.relaunch();
    app.exit(0);
}

export function initUpdateRollback() {
    // A locked or half-written file here must never take the main process down every start: log it and let
    // the journal stay for the next attempt (or the installer's repair) instead of crash-looping
    try {
        withUpdateLock(recoverInterruptedUpdates);
    } catch (e) {
        console.error("[LarpCord] Couldn't recover an interrupted update", e);
    }

    // Counting page loads rather than process starts ignores second instances and starting up offline
    app.on("browser-window-created", (_, win) => {
        // Whether the page showing now is in the count
        let counted = false;
        // Offline, the main frame ends on Chromium's error page under Discord's URL, and Endcord Desktop retries the
        // load on its own: those loads say nothing about the update
        let failed = false;
        win.webContents.on("did-fail-load", (_, code, __, ___, isMainFrame) => { if (isMainFrame && code !== -3) failed = true; });

        win.webContents.on("did-finish-load", () => {
            counted = false;
            if (failed) return void (failed = false);
            const url = win.webContents.getURL();
            let origin: string;
            try {
                ({ origin } = new URL(url));
            } catch {
                return;
            }

            if (!isDiscordOrigin(origin) || !isMainPage(url) || isSignedOutPage(url)) return;
            let rolledBack = false;
            try {
                rolledBack = !!withUpdateLock(() => {
                    counted = true;
                    return recordUnconfirmedLoad(gitHash);
                });
            } catch (e) {
                console.error("[LarpCord] Couldn't count this load for update rollback", e);
            }
            if (rolledBack) {
                try {
                    restartAfterUpdate();
                } catch (e) {
                    console.error("[LarpCord] Couldn't restart after rollback", e);
                }
            }
        });

        // Signed out, Discord opens /app and only then moves to /login. Three starts like that would otherwise undo a
        // working update and refuse it for a day
        win.webContents.on("did-navigate-in-page", (_, url) => {
            if (!counted || !isSignedOutPage(url)) return;
            counted = false;
            try {
                withUpdateLock(() => forgiveUnconfirmedLoad(gitHash));
            } catch (e) {
                console.error("[LarpCord] Couldn't forgive this load for update rollback", e);
            }
        });
    });
}
