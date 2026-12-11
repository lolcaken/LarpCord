/*
 * LarpCord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// The Mode B engine extracted from index.tsx: caches, candidate ranking and the paced concurrent scan.
// The profile/popout/modal UI stays in index.tsx and imports what it needs from here

import * as DataStore from "@api/DataStore";
import { Logger } from "@utils/Logger";
import { findByPropsLazy } from "@webpack";
import {
    ChannelStore,
    Constants,
    GuildMemberCountStore,
    GuildMemberStore,
    MessageStore,
    PresenceStore,
    RestAPI,
    SelectedChannelStore,
    SelectedGuildStore,
    TypingStore,
    UserProfileStore,
    UserStore,
    VoiceStateStore } from "@webpack/common";

const logger = new Logger("ServerFriends", "#dc2626");


// One collator for every alphabetical sort in this plugin (scan order, results, friend picker)
export const nameCollator = new Intl.Collator(undefined, { sensitivity: "base" });

export function memberDisplayName(guildId: string, userId: string): string {
    const user = UserStore.getUser(userId);
    return GuildMemberStore?.getMember?.(guildId, userId)?.nick ?? user?.globalName ?? user?.username ?? userId;
}

export const GuildActions = findByPropsLazy("requestMembersById", "banUser");
const GuildMemberActions = findByPropsLazy("requestMembers", "requestMembersById");

export const CACHE_TTL = 15 * 60_000;
export const CACHE_MAX = 250;

export interface CacheEntry {
    ids: string[];
    at: number;
}

/** Mode B results: a member's raw mutual-friends set, kept so the next Find scan in this server is mostly cache hits */
const rawCache = new Map<string, CacheEntry>();

export function cacheKey(guildId: string, userId: string) {
    return `${UserStore.getCurrentUser()?.id}:${guildId}:${userId}`;
}

export function readEntry(map: Map<string, CacheEntry>, guildId: string, userId: string): CacheEntry | null {
    const entry = map.get(cacheKey(guildId, userId));
    return entry && Date.now() - entry.at < CACHE_TTL ? entry : null;
}

export function writeEntry(map: Map<string, CacheEntry>, guildId: string, userId: string, ids: string[]) {
    const key = cacheKey(guildId, userId);
    map.delete(key);
    map.set(key, { ids, at: Date.now() });
    while (map.size > CACHE_MAX) map.delete(map.keys().next().value!);
}

const readRawCache = (guildId: string, userId: string) => readEntry(rawCache, guildId, userId);
const writeRawCache = (guildId: string, userId: string, ids: string[]) => writeEntry(rawCache, guildId, userId, ids);

// The same raw mutual sets, persisted in DataStore for a day: a whole-server sweep is only ever paid for once,
// and every later scan (in any server, for any friend) answers from here with no requests at all. Writes are
// debounced into one blob save, and the map is capped by evicting the oldest entries first
const PERSIST_TTL = 24 * 60 * 60_000;
const PERSIST_MAX = 2500;
const PERSIST_KEY = "ServerFriends_graph_v1";

interface PersistEntry {
    ids: string[];
    at: number;
}

let persistMirror: Map<string, PersistEntry> | undefined;
let persistLoading: Promise<void> | undefined;
let persistTimer: ReturnType<typeof setTimeout> | undefined;

let persistAccount: string | undefined;
let cacheGeneration = 0;

function loadPersistentCache(account: string | undefined) {
    if (persistAccount !== account) {
        void flushPersistentCache();
        cacheGeneration++;
        persistAccount = account;
        persistMirror = undefined;
        persistLoading = undefined;
    }
    if (!account) return;
    const generation = cacheGeneration;
    persistLoading ??= (async () => {
        const mirror = new Map<string, PersistEntry>();
        const raw = await DataStore.get<Record<string, PersistEntry>>(`${PERSIST_KEY}:${account}`);
        for (const [id, entry] of Object.entries(raw ?? {}).slice(-PERSIST_MAX)) {
            if (entry && Array.isArray(entry.ids) && Date.now() - entry.at < PERSIST_TTL) mirror.set(id, entry);
        }
        if (generation === cacheGeneration) persistMirror = mirror;
    })().catch(error => {
        if (generation === cacheGeneration) persistLoading = undefined;
        logger.warn("Could not load the ServerFriends cache", error);
    });
    return persistLoading;
}

function cacheChanged() {
    persistTimer ??= setTimeout(() => { void flushPersistentCache(); }, 300);
}

function readPersistent(memberId: string) {
    const entry = persistMirror?.get(memberId);
    if (!entry || Date.now() - entry.at >= PERSIST_TTL) return;
    persistMirror!.delete(memberId);
    persistMirror!.set(memberId, entry);
    cacheChanged();
    return entry.ids;
}

function writePersistent(memberId: string, ids: string[]) {
    if (!persistMirror) return;
    persistMirror.delete(memberId);
    persistMirror.set(memberId, { ids, at: Date.now() });
    if (persistMirror.size > PERSIST_MAX) persistMirror.delete(persistMirror.keys().next().value!);
    cacheChanged();
}

export async function flushPersistentCache() {
    if (persistTimer) {
        clearTimeout(persistTimer);
        persistTimer = undefined;
    }
    if (!persistMirror) return;
    try {
        await DataStore.set(`${PERSIST_KEY}:${persistAccount}`, Object.fromEntries(persistMirror));
    } catch { }
}

export function mutualFriendId(entry: unknown): string | null {
    if (typeof entry === "string") return entry;
    if (entry && typeof entry === "object") {
        const record = entry as { id?: unknown; user?: { id?: unknown; }; };
        if (typeof record.id === "string") return record.id;
        if (typeof record.user?.id === "string") return record.user.id;
    }
    return null;
}

/**
 * One request at a time, only ever started by an explicit click (a Check button, a refresh, or opening the
 * context-menu popout). Nothing here runs because a profile was merely hovered or a guild was joined, so the
 * account never sees a burst it did not ask for
 */
let queue: Promise<unknown> = Promise.resolve();

/** Runs work strictly one request at a time, after everything queued before it */
export function enqueue<T>(run: () => Promise<T>): Promise<T> {
    const task = queue.then(run, run);
    queue = task.catch(() => undefined);
    return task;
}

export function resetRequestQueue() {
    queue = Promise.resolve();
}

export function clearRawCache() {
    rawCache.clear();
}

/**
 * A member's full mutual-friends set (not intersected with the server), cached for Find scans. Pooled calls
 * (from the scan's workers) skip the shared queue: the workers themselves are the concurrency limit there,
 * and routing through the one-at-a-time queue would serialize them back to a single file
 */
function fetchRawMutualFriends(memberId: string, guildId: string, pooled = false): Promise<string[]> {
    const cached = readRawCache(guildId, memberId);
    if (cached) return Promise.resolve(cached.ids);

    const account = UserStore.getCurrentUser()?.id;
    const run = async () => {
        // Cached meanwhile by an earlier queued request for the same member
        const again = readRawCache(guildId, memberId);
        if (again) return again.ids;

        const { body } = await RestAPI.get({
            url: Constants.Endpoints.USER_PROFILE(memberId),
            query: { with_mutual_friends: true, with_mutual_guilds: false }
        });

        const ids = (body?.mutual_friends ?? [])
            .map(mutualFriendId)
            .filter((id): id is string => id !== null && id !== memberId);

        if (!account || account !== UserStore.getCurrentUser()?.id) return [];
        writeRawCache(guildId, memberId, ids);
        writePersistent(memberId, ids);
        return ids;
    };

    return pooled ? run() : enqueue(run);
}

export interface CandidateList {
    candidates: string[];
    /** The loaded channel a candidate was recently heard in, for a small badge on their result row */
    badges: Map<string, string>;
}

/**
 * The whole server, ranked so likely hits come first: people in voice, typing or online; then recent authors
 * across the guild's cached channels (the open channel's authors keep their #channel badge); then everyone
 * else A→Z. Bots, you, and the friend being looked up never make the list. Everything here is local data
 * already loaded — no requests happen while ranking
 */
export function collectCandidates(guildId: string, targetId: string): CandidateList {
    const selfId = UserStore.getCurrentUser()?.id;
    const seen = new Set<string>();
    const candidates: string[] = [];
    const badges = new Map<string, string>();

    const consider = (id: string | undefined, channelLabel?: string) => {
        if (!id || id === selfId || id === targetId || seen.has(id)) return;
        if (UserStore.getUser(id)?.bot) return;
        seen.add(id);
        candidates.push(id);
        if (channelLabel && !badges.has(id)) badges.set(id, channelLabel);
    };

    try {
        const voiceStates = VoiceStateStore?.getVoiceStates?.(guildId);
        if (voiceStates) for (const id of Object.keys(voiceStates)) consider(id);
    } catch { }

    try {
        for (const channelId of ChannelStore?.getChannelIds?.(guildId) ?? []) {
            const typing = TypingStore?.getTypingUsers?.(channelId);
            if (typing) for (const id of Object.keys(typing)) consider(id);
        }
    } catch { }

    const memberIds = GuildMemberStore?.getMemberIds?.(guildId) ?? [];
    for (const id of memberIds) {
        if ((PresenceStore?.getStatus?.(id) ?? "offline") !== "offline") consider(id);
    }

    const recentFrom = (channelId: string, withBadge: boolean) => {
        try {
            const messages = MessageStore.getMessages(channelId)?._array;
            if (!messages?.length) return;
            const label = withBadge ? ChannelStore?.getChannel?.(channelId)?.name : undefined;
            for (let i = messages.length - 1, n = 0; i >= 0 && n < 30; i--, n++)
                consider(messages[i].author?.id, label ? `#${label}` : undefined);
        } catch { }
    };

    const selectedId = SelectedChannelStore?.getChannelId?.();
    if (selectedId) recentFrom(selectedId, true);
    for (const channelId of ChannelStore?.getChannelIds?.(guildId) ?? []) {
        if (channelId !== selectedId) recentFrom(channelId, false);
    }

    const rest = memberIds
        .filter(id => !seen.has(id))
        .sort((a, b) => nameCollator.compare(memberDisplayName(guildId, a), memberDisplayName(guildId, b)));
    for (const id of rest) consider(id);

    return { candidates, badges };
}

interface ScanToken {
    cancelled: boolean;
    wakes: Set<() => void>;
}

let activeScan: ScanToken | null = null;
let dispatchAt = 0;
let pausedUntil = 0;

export function cancelActiveScan() {
    if (!activeScan) return;
    activeScan.cancelled = true;
    for (const wake of activeScan.wakes) wake();
}

function pacedSleep(ms: number, token: ScanToken) {
    if (token.cancelled) return Promise.resolve();
    return new Promise<void>(resolve => {
        const wake = () => {
            clearTimeout(timer);
            token.wakes.delete(wake);
            resolve();
        };
        const timer = setTimeout(wake, ms);
        token.wakes.add(wake);
    });
}

/** Seconds Discord asked to wait if this failure was a 429, or null when it was not one */
function rateLimitRetryAfter(e: unknown): number | null {
    if (!e || typeof e !== "object") return null;
    const err = e as { status?: unknown; body?: { retry_after?: unknown; }; retry_after?: unknown; };
    if (err.status !== 429) return null;
    const retry = err.body?.retry_after ?? err.retry_after;
    return typeof retry === "number" && Number.isFinite(retry) ? retry : 0;
}

export interface ScanProgress {
    coverage?: { loaded: number; total: number; };
    failures?: number;
    scanned: number;
    total: number;
    found: string[];
    /** Seconds of a 429 cooldown the scan is currently pausing for, while it is pausing */
    pausedFor?: number | null;
    /** Members loaded so far while the full roster is still streaming in, or null once it has landed */
    fetching?: { loaded: number; total: number; } | null;
}

interface ScanOutcome extends ScanProgress {
    cancelled: boolean;
}

// Two workers, dispatches staggered 650–850 ms: roughly 1.5–2 uncached requests a second, just under the
// profile endpoint's burst limit (the cached pre-pass above is exempt and stays instant). Four workers at
// ~250 ms drew a ~40s 429 around member 55 in practice; this pacing does not
const SCAN_CONCURRENCY = 2;
const SCAN_DISPATCH_MIN_MS = 650;
const SCAN_DISPATCH_JITTER_MS = 200;

/**
 * Checks candidates for the target friend in their mutual-friends set, in three passes of trust:
 *
 * 1. An instant pre-pass over both caches (this plugin's 15-minute cache, then profiles Discord has already
 *    loaded) — no requests, so known matches are on screen before anything goes out.
 * 2. The rest through a 2-worker pool whose dispatches are staggered 650–850 ms apart (~1.5–2 requests a
 *    second, under the profile endpoint's burst limit), so uncached members stream in steadily and safely.
 * 3. A 429 from any worker pauses every worker for Discord's cooldown plus a small margin (requeueing that
 *    member), then the scan resumes itself with progress intact. Leaving the guild stops it too
 */
export async function scanForFriendConnections(
    candidates: string[],
    guildId: string,
    targetId: string,
    onProgress: (progress: ScanProgress) => void
): Promise<ScanOutcome> {
    const token: ScanToken = { cancelled: false, wakes: new Set() };
    cancelActiveScan();
    activeScan = token;

    const found: string[] = [];
    const selfId = UserStore.getCurrentUser()?.id;
    let scanned = 0;
    let totalCount = candidates.length;
    const emit = (pausedFor: number | null = null, fetching: ScanProgress["fetching"] = null) =>
        onProgress({ scanned, total: totalCount, found: [...found], pausedFor, fetching });
    const stillHere = () => !!selfId && selfId === UserStore.getCurrentUser()?.id && !token.cancelled && SelectedGuildStore?.getGuildId() === guildId;

    // Everything already known about a member, from the cheapest source that has it: session cache, the
    // persisted day-long graph, then profiles Discord itself has loaded. Hits seed the other caches on the way
    const instantMutual = (candidateId: string): string[] | undefined => {
        const cached = readRawCache(guildId, candidateId)?.ids;
        if (cached) return cached;
        const persisted = readPersistent(candidateId);
        if (persisted) {
            writeRawCache(guildId, candidateId, persisted);
            return persisted;
        }
        const loaded = UserProfileStore?.getMutualFriends?.(candidateId);
        if (!loaded) return undefined;
        const ids = loaded.map(mutualFriendId).filter((id): id is string => id !== null && id !== candidateId);
        writeRawCache(guildId, candidateId, ids);
        writePersistent(candidateId, ids);
        return ids;
    };

    // The full roster is not in the store until Discord streams it: ask for every member, and if the sidebar
    // cache is still well short of the server size after a moment, sweep common name prefixes to pull the
    // offline remainder in. Gateway chunk requests only — no HTTP profile calls involved
    let rosterDone = false;
    let coverage: ScanProgress["coverage"];
    let failures = 0;
    const rosterDeadline = Date.now() + 15_000;
    const hydrate = async () => {
        try {
            GuildMemberActions?.requestMembers?.(guildId, "", 0, false);
        } catch { }
        await pacedSleep(1200, token);
        if (!stillHere() || rosterDone) return;
        const memberCount = GuildMemberCountStore?.getMemberCount?.(guildId) ?? 0;
        const loadedCount = GuildMemberStore?.getMemberIds?.(guildId)?.length ?? 0;
        if (!memberCount || loadedCount >= memberCount * 0.9) return;
        for (const prefix of ["a", "e", "i", "o", "u", "s", "m", "t", "c", "r", "b", "d", "k", "l", "n", "p"]) {
            if (!stillHere() || rosterDone) return;
            try {
                GuildMemberActions?.requestMembers?.(guildId, prefix, 100, false);
            } catch { }
            await pacedSleep(150, token);
        }
    };

    try {
        await loadPersistentCache(selfId);
        if (!stillHere()) return { scanned, total: totalCount, found: [], cancelled: true };
        const hydration = hydrate();

        // Hydrate in batches of 100 so bots can be left out and names resolve while the slow part runs; gateway
        // chunk requests, not one HTTP call per member, and their absence only costs the bot filter
        try {
            const missing = candidates.filter(id => !UserStore.getUser(id));
            for (let i = 0; i < missing.length; i += 100)
                GuildActions?.requestMembersById?.(guildId, missing.slice(i, i + 100), false);
        } catch { }

        // Pre-pass: everything already known, answered with no requests at all. A repeat sweep of a scanned
        // server resolves entirely here, at 0.0s
        const remaining: string[] = [];
        const seenMembers = new Set(candidates);
        for (const candidateId of candidates) {
            if (!stillHere()) break;
            if (UserStore.getUser(candidateId)?.bot) {
                scanned++;
                continue;
            }
            const mutualIds = instantMutual(candidateId);
            if (!mutualIds) {
                remaining.push(candidateId);
                continue;
            }
            scanned++;
            if (mutualIds.includes(targetId)) found.push(candidateId);
        }
        emit();

        // As roster chunks land, newly arrived members join the back of the queue and the denominator grows
        // with them, instead of the scan stopping at whoever the sidebar happened to have cached
        const expansion = async () => {
            let lastLoaded = -1;
            while (stillHere()) {
                await pacedSleep(400, token);
                if (!stillHere()) break;
                const ids = GuildMemberStore?.getMemberIds?.(guildId) ?? [];
                let added = 0;
                for (const id of ids) {
                    if (seenMembers.has(id) || id === selfId || id === targetId) continue;
                    seenMembers.add(id);
                    if (UserStore.getUser(id)?.bot) continue;
                    remaining.push(id);
                    added++;
                    totalCount++;
                }
                const memberCount = GuildMemberCountStore?.getMemberCount?.(guildId) ?? 0;
                if (added || ids.length !== lastLoaded)
                    emit(null, ids.length < memberCount ? { loaded: ids.length, total: memberCount } : null);
                lastLoaded = ids.length;
                if ((memberCount > 0 && ids.length >= memberCount) || Date.now() >= rosterDeadline) {
                    if (!memberCount || ids.length < memberCount) coverage = { loaded: ids.length, total: memberCount };
                    break;
                }
            }
            rosterDone = true;
        };

        if (stillHere()) {
            const worker = async () => {
                while (stillHere()) {
                    const candidateId = remaining.shift();
                    if (!candidateId) {
                        // The queue drains faster than the roster arrives: wait for the next chunk landing
                        // instead of finishing on whoever happened to be cached at the start
                        if (rosterDone) return;
                        await pacedSleep(250, token);
                        continue;
                    }
                    // A bot that only became known once hydrated is skipped instead of spending a request on it.
                    // The target friend themselves never appears here (collectCandidates left them out)
                    if (UserStore.getUser(candidateId)?.bot) {
                        scanned++;
                        emit();
                        continue;
                    }

                    // Late arrivals from hydration get the same instant treatment as the pre-pass
                    const instant = instantMutual(candidateId);
                    if (instant) {
                        scanned++;
                        if (instant.includes(targetId)) found.push(candidateId);
                        emit();
                        continue;
                    }

                    // Check both deadlines in the same turn as dispatch, including after every wake.
                    while (stillHere()) {
                        const wait = Math.max(dispatchAt, pausedUntil) - Date.now();
                        if (wait <= 0) break;
                        await pacedSleep(wait, token);
                    }
                    if (!stillHere()) return;

                    dispatchAt = Date.now() + SCAN_DISPATCH_MIN_MS + Math.random() * SCAN_DISPATCH_JITTER_MS;
                    let mutualIds: string[];
                    try {
                        mutualIds = await fetchRawMutualFriends(candidateId, guildId, true);
                    } catch (e) {
                        const retryAfter = rateLimitRetryAfter(e);
                        if (retryAfter !== null) {
                            // Pause every worker for Discord's cooldown plus a small margin, then resume the
                            // same member: progress is never lost and the account never gets hammered past a 429
                            logger.warn(`Find scan rate limited after ${scanned} of ${totalCount} members`, e);
                            const pauseS = retryAfter + 0.5;
                            pausedUntil = Math.max(pausedUntil, Date.now() + pauseS * 1000);
                            emit(pauseS);
                            await pacedSleep(pauseS * 1000, token);
                            emit();
                            remaining.unshift(candidateId);
                            continue;
                        }
                        logger.error(`Couldn't check member ${candidateId} in Find scan`, e);
                        failures++;
                        emit();
                        continue;
                    }

                    if (!stillHere()) return;
                    scanned++;
                    if (mutualIds.includes(targetId)) found.push(candidateId);
                    emit();
                }
            };

            await Promise.all([
                expansion(),
                hydration,
                ...Array.from({ length: SCAN_CONCURRENCY }, () => worker())
            ]);
        }
    } finally {
        if (activeScan === token) activeScan = null;
    }

    // Rate limits now pause and resume inside the scan, so a finished scan never ends on one
    return { scanned, total: totalCount, found: selfId === UserStore.getCurrentUser()?.id ? found : [], coverage, failures, cancelled: !stillHere() };
}
