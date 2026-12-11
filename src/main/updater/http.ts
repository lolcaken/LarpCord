/*
 * LarpCord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { RendererSettings } from "@main/settings";
import { openExternally } from "@main/utils/externalLinks";
import { fetchBuffer, fetchJson } from "@main/utils/http";
import { handleIpc } from "@main/utils/ipc";
import { isMainPage, SIGNED_OUT_PAGE } from "@shared/bootGuard";
import { IpcEvents } from "@shared/IpcEvents";
import { LARPCORD_USER_AGENT } from "@shared/larpcordUserAgent";
import { isDiscordOrigin } from "@shared/trustedOrigins";
import { createHash, verify } from "crypto";
import { app, BrowserWindow, Notification } from "electron";
import updateKey from "file://updateKey.pem";
import { readFile, rename, rm, writeFile } from "fs/promises";
import { join } from "path";

import gitHash from "~git-hash";

import { LARPCORD_FILES, MANIFEST_URL, serializeErrors, UpdateTrust } from "./common";
import { abortSwap, confirmUpdate, finishSwap, getRollbackStatus, initUpdateRollback, isRejectedUpdate, keepPreviousVersion, recoverInterruptedUpdates, restartAfterUpdate, takeRollbackNotice, takeUpdateLock } from "./rollback";

const API_BASE = "https://api.github.com/repos/lolcaken/LarpCord";
const ASSET_HOSTS = ["raw.githubusercontent.com"];

interface PendingAsset {
    name: string;
    url: string;
    sha256: string;
}
let PendingUpdates = [] as PendingAsset[];
let pendingHash = "";
const trust: Pick<UpdateTrust, "checkedAt" | "signed" | "installedFiles"> = { checkedAt: 0, signed: false, installedFiles: "unknown" };

async function githubGet<T = any>(endpoint: string) {
    return fetchJson<T>(API_BASE + endpoint, {
        headers: {
            Accept: "application/vnd.github+json",
            // "All API requests MUST include a valid User-Agent header.
            // Requests with no User-Agent header will be rejected."
            "User-Agent": LARPCORD_USER_AGENT
        }
    });
}

async function calculateGitChanges() {
    const isOutdated = await fetchUpdates();
    if (!isOutdated) return [];

    try {
        const data = await githubGet(`/compare/${gitHash}...HEAD`);

        return data.commits.map((c: any) => ({
            // github api only sends the long sha
            hash: c.sha.slice(0, 7),
            author: c.author?.login ?? c.commit?.author?.name ?? "Unknown Author",
            message: c.commit.message.split("\n")[0]
        }));
    } catch {
        return [{
            hash: "new",
            author: "GitHub",
            message: "New update available on GitHub"
        }];
    }
}

function isAllowedAssetUrl(url: string) {
    try {
        const { protocol, hostname } = new URL(url);
        return protocol === "https:" && ASSET_HOSTS.includes(hostname);
    } catch {
        return false;
    }
}

// The checksums only prove a download is intact, this proves the release is ours.
// Keep the payload in sync with signManifest in scripts/uploadRelease.mjs
const SHA256 = /^[a-f0-9]{64}$/i;

function isSignedManifest({ version, hash, updatedAt, installerSha256, assets, signature }: any) {
    if (![version, hash, installerSha256, signature].every(field => typeof field === "string") || !Number.isSafeInteger(updatedAt)) return false;
    // The signed text is these fields joined by line breaks. Each must keep to its own line, or a file's line could sit
    // inside the installer hash and the signature would still match a release with that file left out
    if (!/^[\w.+-]{1,64}$/.test(version) || !/^[\w.-]{1,64}$/.test(hash) || !SHA256.test(installerSha256)) return false;
    // This build's own files, all of them, once each: another product's release or half of one isn't what was signed
    if (!Array.isArray(assets) || assets.length !== LARPCORD_FILES.length) return false;
    if (!LARPCORD_FILES.every(name => assets.some(a => a?.name === name && SHA256.test(a.sha256 ?? "")))) return false;

    const payload = [version, hash, updatedAt, installerSha256, ...assets.map(a => `${a.name} ${a.sha256.toLowerCase()}`).sort()].join("\n");
    try {
        return verify("sha256", Buffer.from(payload), updateKey, Buffer.from(signature, "base64"));
    } catch {
        return false;
    }
}

const NEW_APP_WORDS: Record<string, [title: string, body: string]> = {
    en: ["A new LarpCord Desktop is out", "This one needs a fresh download. Click to get it."],
    tr: ["Yeni bir LarpCord Desktop çıktı", "Bu sürüm yeniden indirilmeli. Almak için tıkla."],
    es: ["Hay un nuevo LarpCord Desktop", "Esta versión hay que descargarla de nuevo. Haz clic para obtenerla."],
    fr: ["Un nouvel LarpCord Desktop est sorti", "Cette version doit être téléchargée à nouveau. Cliquez pour l'obtenir."],
    ru: ["Вышел новый LarpCord Desktop", "Эту версию нужно скачать заново. Нажмите, чтобы получить её."],
};
let announcedApp = "";

/**
 * Endcord Desktop's releases name the Electron they were built on in their signed version ("1.2.0+electron45.1.0").
 * Files built on another Electron may not run on this one, so such a release is a new download, announced once
 */
function needsNewApp(version: string, hash: string) {
    const electron = /\+electron(\d+\.\d+\.\d+)$/.exec(version)?.[1];
    if (!electron || electron === process.versions.electron) return false;
    if (announcedApp !== hash && Notification.isSupported()) {
        announcedApp = hash;
        const [title, body] = NEW_APP_WORDS[app.getLocale().slice(0, 2)] ?? NEW_APP_WORDS.en;
        const notice = new Notification({ title, body });
        notice.on("click", () => openExternally("https://github.com/lolcaken/LarpCord/releases/latest#larpcord-desktop"));
        notice.show();
    }
    return true;
}

async function installedFilesMatch(assets: Pick<PendingAsset, "name" | "sha256">[]) {
    const matches = await Promise.all(assets.map(async ({ name, sha256 }) => {
        const contents = await readFile(join(__dirname, name)).catch(() => "");
        return createHash("sha256").update(contents).digest("hex") === sha256.toLowerCase();
    }));

    return matches.every(Boolean);
}

async function recordTrust(manifest: any) {
    try {
        trust.signed = isSignedManifest(manifest);
        trust.installedFiles = !trust.signed || manifest.hash !== gitHash
            ? "unknown"
            : await installedFilesMatch(manifest.assets) ? "match" : "changed";
    } catch {
        trust.signed = false;
        trust.installedFiles = "unknown";
    }

    trust.checkedAt = Date.now();
}

async function fetchUpdates() {
    try {
        const cacheBust = `?t=${Date.now()}`;
        const apiData = await fetchJson<any>(`${MANIFEST_URL}${cacheBust}`);
        const assets = apiData?.assets;
        if (Array.isArray(assets) && assets.length) {
            await recordTrust(apiData);

            const remoteTs = Number(apiData.updatedAt || 0);
            const localTs = typeof BUILD_TIMESTAMP === "number" ? BUILD_TIMESTAMP : 0;

            // Only consider it an update if the remote release timestamp is strictly greater than our build timestamp!
            if (remoteTs > localTs && apiData.hash !== gitHash) {
                if (!isSignedManifest(apiData)) {
                    console.error("[LarpCord] Ignoring update: bad signature");
                    return false;
                }
                if (!assets.every(a => isAllowedAssetUrl(a.url))) return false;
                // Already tried this release and it never came up on this machine
                if (isRejectedUpdate(apiData.hash)) return false;
                if (!IS_DISCORD_DESKTOP && needsNewApp(apiData.version, apiData.hash)) return false;

                PendingUpdates = assets.map(a => ({ name: a.name, url: a.url, sha256: a.sha256.toLowerCase() }));
                pendingHash = apiData.hash;
                return true;
            }
        }
    } catch { }

    return false;
}

// Antivirus can hold a freshly written file for a moment on Windows
async function renameRetrying(from: string, to: string) {
    for (let attempt = 1; ; attempt++) {
        try {
            return await rename(from, to);
        } catch (err: any) {
            if (attempt === 5 || !["EPERM", "EBUSY", "EACCES"].includes(err?.code)) throw err;
            await new Promise(resolve => setTimeout(resolve, 200 * attempt));
        }
    }
}

let applying: Promise<boolean> | undefined;

// The update button and a stuck start can both get here, and two swaps at once would mix their files
function applyUpdates() {
    applying ??= swapInUpdates().finally(() => { applying = undefined; });
    return applying;
}

async function swapInUpdates() {
    // A check while this downloads may replace the pending release
    const assets = PendingUpdates, hash = pendingHash;
    if (!assets.length) return false;

    // Download and verify everything before touching the installed files.
    const files = await Promise.all(assets.map(async ({ name, url, sha256 }) => {
        const contents = await fetchBuffer(url);
        const actual = createHash("sha256").update(contents).digest("hex");
        if (actual !== sha256)
            throw new Error(`Update rejected: ${name} does not match its checksum`);
        return { target: join(__dirname, name), contents };
    }));

    // Stage next to the real files, then swap them in, so a failed write never leaves a half-written LarpCord.
    // The process id keeps Stable's and Canary's staged files apart
    const staged = (f: typeof files[number]) => `${f.target}.${process.pid}.update`;
    try {
        const release = takeUpdateLock();
        if (!release) throw Object.assign(new Error("Another update is already in progress"), { code: "EBUSY" });
        try {
            recoverInterruptedUpdates();
            // Another channel may have installed it while we downloaded. Keep its last good copy.
            if (!await installedFilesMatch(assets)) {
                await Promise.all(files.map(f => writeFile(staged(f), f.contents)));
                keepPreviousVersion(hash, Object.fromEntries(assets.map(a => [a.name, a.sha256])));
                try {
                    for (const f of files)
                        await renameRetrying(staged(f), f.target);
                } catch (e) {
                    // A swap that dies halfway leaves mixed files behind; put the kept release back before
                    // surfacing the failure, so the next start (or retry) sees one whole version, not two
                    try { abortSwap(); } catch { }
                    throw e;
                }
                finishSwap(hash);
            }
        } finally {
            release();
        }
    } finally {
        await Promise.all(files.map(f => rm(staged(f), { force: true }).catch(() => { })));
    }

    if (PendingUpdates === assets) PendingUpdates = [];
    return true;
}

handleIpc(IpcEvents.GET_REPO, serializeErrors(() => "https://github.com/lolcaken/LarpCord"));
handleIpc(IpcEvents.GET_UPDATES, serializeErrors(calculateGitChanges));
handleIpc(IpcEvents.UPDATE, serializeErrors(fetchUpdates));
handleIpc(IpcEvents.BUILD, serializeErrors(applyUpdates));
handleIpc(IpcEvents.RESTART_UPDATE, serializeErrors(() => {
    restartAfterUpdate();
    return true;
}));
handleIpc(IpcEvents.CONFIRM_UPDATE, ({ sender, senderFrame }, hash: unknown) => {
    if (hash !== gitHash || senderFrame !== sender.mainFrame || !isMainPage(senderFrame.url)) return false;
    cameUp = true;
    try {
        return confirmUpdate(gitHash);
    } catch {
        return false;
    }
});
handleIpc(IpcEvents.TAKE_ROLLBACK_NOTICE, () => {
    try {
        return takeRollbackNotice();
    } catch {
        return null;
    }
});
handleIpc(IpcEvents.GET_UPDATE_TRUST, async (): Promise<UpdateTrust> => {
    if (!trust.checkedAt) await fetchUpdates();

    try {
        return { ...trust, ...getRollbackStatus() };
    } catch {
        return { ...trust, pending: false, hasPrevious: false, rejected: null };
    }
});

initUpdateRollback();

// A release that breaks on a new Discord leaves Discord stuck on its loading screen, and the update check runs in the
// page once Discord is up, so it never comes. The main process keeps running either way: when a Discord page still
// hasn't come up a few minutes after loading, it looks for a newer release itself, installs it and loads the page again
const STUCK_AFTER = 3 * 60_000;

const HEALED_WORDS: Record<string, [title: string, body: string]> = {
    en: ["LarpCord fixed itself", "Discord didn't finish starting, so LarpCord installed its newest version and is loading it."],
    tr: ["LarpCord kendini onardı", "Discord açılışı tamamlanmadı, bu yüzden LarpCord en yeni sürümünü kurdu ve yüklüyor."],
    es: ["LarpCord se ha reparado", "Discord no terminó de iniciarse, así que LarpCord instaló su versión más reciente y la está cargando."],
    fr: ["LarpCord s'est réparé", "Discord n'a pas fini de démarrer, LarpCord a donc installé sa dernière version et la charge."],
    ru: ["LarpCord исправил себя", "Discord не запустился до конца, поэтому LarpCord установил последнюю версию и загружает её."]
};
const UPDATE_OFF_WORDS: Record<string, [title: string, body: string]> = {
    en: ["Discord didn't finish starting", "A newer LarpCord is out and may fix it, but automatic updates are off. Click to download it."],
    tr: ["Discord açılışı tamamlanmadı", "Daha yeni bir LarpCord var ve bunu düzeltebilir, ama otomatik güncelleme kapalı. İndirmek için tıkla."],
    es: ["Discord no terminó de iniciarse", "Hay un LarpCord más reciente que puede arreglarlo, pero las actualizaciones automáticas están desactivadas. Haz clic para descargarlo."],
    fr: ["Discord n'a pas fini de démarrer", "Un LarpCord plus récent peut corriger ça, mais les mises à jour automatiques sont désactivées. Cliquez pour le télécharger."],
    ru: ["Discord не запустился до конца", "Вышел новый LarpCord, который может это исправить, но автообновление выключено. Нажмите, чтобы скачать."]
};

let cameUp = false;
let healing = false;
// Once per run: if the newest release doesn't come up either, loading it again and again helps no one
let healed = false;

function notify([title, body]: [string, string], onClick?: () => void) {
    if (!Notification.isSupported()) return;
    const notice = new Notification({ title, body });
    if (onClick) notice.on("click", onClick);
    notice.show();
}

async function healStuckStart(win: BrowserWindow) {
    if (cameUp || healing || healed || win.isDestroyed()) return;

    let path = "";
    try {
        path = new URL(win.webContents.getURL()).pathname;
    } catch { }
    if (SIGNED_OUT_PAGE.test(path)) return;

    healing = true;
    try {
        if (!await fetchUpdates()) return;

        const words = (table: typeof HEALED_WORDS) => table[app.getLocale().slice(0, 2)] ?? table.en;
        if (RendererSettings.store.autoUpdate === false) {
            healed = true;
            notify(words(UPDATE_OFF_WORDS), () => openExternally("https://github.com/lolcaken/LarpCord/releases/latest"));
            return;
        }

        if (!await applyUpdates()) return;
        healed = true;
        notify(words(HEALED_WORDS));
        restartAfterUpdate();
    } catch (err) {
        console.error("[LarpCord] Couldn't update a Discord that didn't start", err);
    } finally {
        healing = false;
    }
}

app.on("browser-window-created", (_, win) => {
    win.webContents.on("did-finish-load", () => {
        if (cameUp || healed) return;
        try {
            if (!isDiscordOrigin(new URL(win.webContents.getURL()).origin)) return;
        } catch {
            return;
        }
        setTimeout(() => void healStuckStart(win), STUCK_AFTER);
    });
});
