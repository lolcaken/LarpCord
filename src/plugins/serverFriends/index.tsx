/*
 * LarpCord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import "./styles.css";

import { NavContextMenuPatchCallback } from "@api/ContextMenu";
import * as DataStore from "@api/DataStore";
import { Button } from "@components/Button";
import ErrorBoundary from "@components/ErrorBoundary";
import { LarpCordModal } from "@components/LarpCordModal";
import type { RenderModalProps, User } from "@larpcord/discord-types";
import { Devs } from "@utils/constants";
import { getUniqueUsername, openUserProfile } from "@utils/discord";
import { t } from "@utils/i18n";
import { Logger } from "@utils/Logger";
import { classes } from "@utils/misc";
import definePlugin from "@utils/types";
import { findByPropsLazy, findCssClassesLazy } from "@webpack";
import {
    ChannelStore,
    Constants,
    GuildMemberStore,
    IconUtils,
    Menu,
    MessageStore,
    openModal,
    Popout,
    PresenceStore,
    RelationshipStore,
    RestAPI,
    ScrollerThin,
    SelectedChannelStore,
    SelectedGuildStore,
    TypingStore,
    useEffect,
    useRef,
    UserProfileStore,
    UserStore,
    useState,
    useStateFromStores, VoiceStateStore } from "@webpack/common";

// One collator for every alphabetical sort in this plugin (scan order, results, friend picker)
const nameCollator = new Intl.Collator(undefined, { sensitivity: "base" });

function memberDisplayName(guildId: string, userId: string): string {
    const user = UserStore.getUser(userId);
    return GuildMemberStore?.getMember?.(guildId, userId)?.nick ?? user?.globalName ?? user?.username ?? userId;
}

const logger = new Logger("ServerFriends", "#dc2626");

const MenuItemClasses = findCssClassesLazy("item", "labelContainer", "colorDefault", "label", "iconContainer");
const GuildActions = findByPropsLazy("requestMembersById", "banUser");

const CACHE_TTL = 15 * 60_000;
const CACHE_MAX = 250;

interface CacheEntry {
    ids: string[];
    at: number;
}

/** Mode A results: who a given user is friends with, already intersected with this server's members */
const cache = new Map<string, CacheEntry>();
/** Mode B results: a member's raw mutual-friends set, kept so the next Find scan in this server is mostly cache hits */
const rawCache = new Map<string, CacheEntry>();

function cacheKey(guildId: string, userId: string) {
    return `${guildId}:${userId}`;
}

function readEntry(map: Map<string, CacheEntry>, guildId: string, userId: string): CacheEntry | null {
    const entry = map.get(cacheKey(guildId, userId));
    return entry && Date.now() - entry.at < CACHE_TTL ? entry : null;
}

function writeEntry(map: Map<string, CacheEntry>, guildId: string, userId: string, ids: string[]) {
    const key = cacheKey(guildId, userId);
    map.delete(key);
    map.set(key, { ids, at: Date.now() });
    while (map.size > CACHE_MAX) map.delete(map.keys().next().value!);
}

const readCache = (guildId: string, userId: string) => readEntry(cache, guildId, userId);
const writeCache = (guildId: string, userId: string, ids: string[]) => writeEntry(cache, guildId, userId, ids);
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

function loadPersistentCache(): Promise<void> {
    persistLoading ??= (async () => {
        persistMirror = new Map();
        try {
            const raw = await DataStore.get<Record<string, PersistEntry>>(PERSIST_KEY);
            if (raw && typeof raw === "object") {
                for (const [userId, entry] of Object.entries(raw)) {
                    if (entry && Array.isArray(entry.ids) && typeof entry.at === "number" && Date.now() - entry.at < PERSIST_TTL)
                        persistMirror.set(userId, entry);
                }
            }
        } catch { }
    })();
    return persistLoading;
}

function readPersistent(memberId: string): string[] | undefined {
    const entry = persistMirror?.get(memberId);
    return entry && Date.now() - entry.at < PERSIST_TTL ? entry.ids : undefined;
}

function writePersistent(memberId: string, ids: string[]) {
    if (!persistMirror) return;
    persistMirror.delete(memberId);
    persistMirror.set(memberId, { ids, at: Date.now() });
    while (persistMirror.size > PERSIST_MAX) {
        let oldestKey: string | undefined;
        let oldestAt = Infinity;
        for (const [key, entry] of persistMirror) {
            if (entry.at < oldestAt) {
                oldestAt = entry.at;
                oldestKey = key;
            }
        }
        if (!oldestKey) break;
        persistMirror.delete(oldestKey);
    }
    if (persistTimer) return;
    persistTimer = setTimeout(() => { void flushPersistentCache(); }, 300);
}

async function flushPersistentCache() {
    if (persistTimer) {
        clearTimeout(persistTimer);
        persistTimer = undefined;
    }
    if (!persistMirror) return;
    try {
        await DataStore.set(PERSIST_KEY, Object.fromEntries(persistMirror));
    } catch { }
}

function mutualFriendId(entry: unknown): string | null {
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
function enqueue<T>(run: () => Promise<T>): Promise<T> {
    const task = queue.then(run, run);
    queue = task.catch(() => undefined);
    return task;
}

function fetchServerFriends(userId: string, guildId: string, force = false): Promise<string[]> {
    if (!force) {
        const cached = readCache(guildId, userId);
        if (cached) return Promise.resolve(cached.ids);
    }

    return enqueue(async () => {
        const { body } = await RestAPI.get({
            url: Constants.Endpoints.USER_PROFILE(userId),
            query: { with_mutual_friends: true, guild_id: guildId }
        });

        const memberIds = new Set<string>(GuildMemberStore.getMemberIds(guildId) ?? []);
        const ids = (body?.mutual_friends ?? [])
            .map(mutualFriendId)
            .filter((id): id is string => id !== null && id !== userId && memberIds.has(id));

        writeCache(guildId, userId, ids);
        return ids;
    });
}

/**
 * A member's full mutual-friends set (not intersected with the server), cached for Find scans. Pooled calls
 * (from the scan's workers) skip the shared queue: the workers themselves are the concurrency limit there,
 * and routing through the one-at-a-time queue would serialize them back to a single file
 */
function fetchRawMutualFriends(memberId: string, guildId: string, pooled = false): Promise<string[]> {
    const cached = readRawCache(guildId, memberId);
    if (cached) return Promise.resolve(cached.ids);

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

        writeRawCache(guildId, memberId, ids);
        writePersistent(memberId, ids);
        return ids;
    };

    return pooled ? run() : enqueue(run);
}

interface CandidateList {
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
function collectCandidates(guildId: string, targetId: string): CandidateList {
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
    wake?: () => void;
    timer?: ReturnType<typeof setTimeout>;
}

let activeScan: ScanToken | null = null;

function cancelActiveScan() {
    if (!activeScan) return;
    activeScan.cancelled = true;
    activeScan.wake?.();
}

/** The one pause a Find scan takes between uncached requests; cancelling wakes it at once so stop() never waits */
function pacedSleep(ms: number, token: ScanToken) {
    return new Promise<void>(resolve => {
        const wake = () => {
            clearTimeout(token.timer);
            if (token.wake === wake) token.wake = undefined;
            resolve();
        };
        token.timer = setTimeout(() => {
            if (token.wake === wake) token.wake = undefined;
            resolve();
        }, ms);
        token.wake = wake;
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

interface ScanProgress {
    scanned: number;
    total: number;
    found: string[];
    /** Seconds of a 429 cooldown the scan is currently pausing for, while it is pausing */
    pausedFor?: number | null;
}

interface ScanOutcome extends ScanProgress {
    cancelled: boolean;
    rateLimitedAfter: number | null;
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
async function scanForFriendConnections(
    candidates: string[],
    guildId: string,
    targetId: string,
    onProgress: (progress: ScanProgress) => void
): Promise<ScanOutcome> {
    const token: ScanToken = { cancelled: false };
    cancelActiveScan();
    activeScan = token;

    const found: string[] = [];
    let scanned = 0;
    const emit = (pausedFor: number | null = null) => onProgress({ scanned, total: candidates.length, found: [...found], pausedFor });
    const stillHere = () => !token.cancelled && SelectedGuildStore?.getGuildId() === guildId;

    try {
        await loadPersistentCache();

        // Hydrate in batches of 100 so bots can be left out and names resolve while the slow part runs; gateway
        // chunk requests, not one HTTP call per member, and their absence only costs the bot filter
        try {
            const missing = candidates.filter(id => !UserStore.getUser(id));
            for (let i = 0; i < missing.length; i += 100)
                GuildActions?.requestMembersById?.(guildId, missing.slice(i, i + 100), false);
        } catch { }

        // Pre-pass: everything already known, answered with no requests at all — this session's cache, then the
        // persisted day-long graph, then profiles Discord has loaded. A repeat sweep of a scanned server
        // resolves entirely here, at 0.0s
        const remaining: string[] = [];
        for (const candidateId of candidates) {
            if (!stillHere()) break;
            if (UserStore.getUser(candidateId)?.bot) {
                scanned++;
                continue;
            }
            const cached = readRawCache(guildId, candidateId);
            const persisted = cached ? undefined : readPersistent(candidateId);
            const loaded = cached || persisted ? undefined : UserProfileStore?.getMutualFriends?.(candidateId);
            const mutualIds = cached?.ids ?? persisted
                ?? loaded?.map(mutualFriendId).filter((id): id is string => id !== null && id !== candidateId);
            if (!mutualIds) {
                remaining.push(candidateId);
                continue;
            }
            if (!cached) writeRawCache(guildId, candidateId, mutualIds);
            if (!persisted) writePersistent(candidateId, mutualIds);
            scanned++;
            if (mutualIds.includes(targetId)) found.push(candidateId);
        }
        emit();

        if (remaining.length && stillHere()) {
            let dispatchAt = 0;
            let pausedUntil = 0;

            const waitTurn = async () => {
                const pauseLeft = pausedUntil - Date.now();
                if (pauseLeft > 0) await pacedSleep(pauseLeft, token);
                const reserved = Math.max(Date.now(), dispatchAt);
                dispatchAt = reserved + SCAN_DISPATCH_MIN_MS + Math.random() * SCAN_DISPATCH_JITTER_MS;
                const wait = reserved - Date.now();
                if (wait > 0) await pacedSleep(wait, token);
            };

            const worker = async () => {
                while (stillHere()) {
                    const candidateId = remaining.shift();
                    if (!candidateId) return;
                    // A bot that only became known once hydrated is skipped instead of spending a request on it.
                    // The target friend themselves never appears here (collectCandidates left them out)
                    if (UserStore.getUser(candidateId)?.bot) {
                        scanned++;
                        emit();
                        continue;
                    }

                    await waitTurn();
                    if (!stillHere()) return;

                    let mutualIds: string[];
                    try {
                        mutualIds = await fetchRawMutualFriends(candidateId, guildId, true);
                    } catch (e) {
                        const retryAfter = rateLimitRetryAfter(e);
                        if (retryAfter !== null) {
                            // Pause every worker for Discord's cooldown plus a small margin, then resume the
                            // same member: progress is never lost and the account never gets hammered past a 429
                            logger.warn(`Find scan rate limited after ${scanned} of ${candidates.length} members`, e);
                            const pauseS = retryAfter + 0.5;
                            pausedUntil = Date.now() + pauseS * 1000;
                            emit(pauseS);
                            await pacedSleep(pauseS * 1000, token);
                            emit();
                            remaining.unshift(candidateId);
                            continue;
                        }
                        logger.error(`Couldn't check member ${candidateId} in Find scan`, e);
                        scanned++;
                        emit();
                        continue;
                    }

                    scanned++;
                    if (mutualIds.includes(targetId)) found.push(candidateId);
                    emit();
                }
            };

            await Promise.all(Array.from({ length: SCAN_CONCURRENCY }, () => worker()));
        }
    } finally {
        if (activeScan === token) activeScan = null;
    }

    // Rate limits now pause and resume inside the scan, so a finished scan never ends on one
    return { scanned, total: candidates.length, found, cancelled: token.cancelled, rateLimitedAfter: null };
}

const STATUS_COLORS: Record<string, string> = {
    online: "var(--green-360)",
    idle: "var(--yellow-360)",
    dnd: "var(--red-360)",
    streaming: "var(--purple-360)",
    offline: "var(--status-offline, var(--background-modifier-accent))"
};

function FriendRow({ userId, guildId, onOpen, badge }: { userId: string; guildId: string; onOpen?: () => void; badge?: string; }) {
    const user = useStateFromStores([UserStore], () => UserStore.getUser(userId), [userId]);
    const member = useStateFromStores([GuildMemberStore], () => GuildMemberStore.getMember(guildId, userId), [guildId, userId]);
    if (!user) return null;

    const status = PresenceStore.getStatus(userId) ?? "offline";
    const displayName = member?.nick ?? user.globalName ?? user.username;

    return (
        <div
            className="ec-server-friends-row"
            data-letter={displayName.charAt(0).toUpperCase()}
            role="button"
            tabIndex={0}
            onClick={() => {
                onOpen?.();
                openUserProfile(userId).catch(e => logger.error("Couldn't open profile", e));
            }}
            onKeyDown={e => {
                if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    onOpen?.();
                    openUserProfile(userId).catch(err => logger.error("Couldn't open profile", err));
                }
            }}
        >
            <span className="ec-server-friends-avatar-wrap">
                <img className="ec-server-friends-avatar" src={IconUtils.getUserAvatarURL(user, false, 48)} alt="" />
                <span
                    className="ec-server-friends-dot"
                    style={{ backgroundColor: STATUS_COLORS[status] ?? STATUS_COLORS.offline }}
                />
            </span>
            <span className="ec-server-friends-names">
                <span className="ec-server-friends-name">{displayName}</span>
                <span className="ec-server-friends-username">@{getUniqueUsername(user)}</span>
            </span>
            {badge && <span className="ec-server-friends-badge">{badge}</span>}
        </div>
    );
}

function FriendRows({ ids, guildId, onOpen, badges, emptyText }: {
    ids: string[];
    guildId: string;
    onOpen?: () => void;
    badges?: Map<string, string>;
    emptyText?: string;
}) {
    useEffect(() => {
        const missing = ids.filter(id => !UserStore.getUser(id));
        if (missing.length) GuildActions.requestMembersById?.(guildId, missing, false);
    }, [guildId, ids]);

    if (!ids.length) return <div className="ec-server-friends-empty">{emptyText ?? t("No mutual friends in this server.")}</div>;
    return (
        <>
            {ids.map(id => <FriendRow key={id} userId={id} guildId={guildId} onOpen={onOpen} badge={badges?.get(id)} />)}
        </>
    );
}

function cacheAge(at: number) {
    const minutes = Math.floor((Date.now() - at) / 60_000);
    return minutes < 1 ? t("Cached just now") : t("Cached {minutes}m ago", { minutes });
}

type ScanPhase = "idle" | "scanning" | "done" | "cancelled" | "rateLimited";

function ScanModal({ guildId, targetId, onClose, transitionState }: RenderModalProps & { guildId: string; targetId: string; }) {
    const targetUser = useStateFromStores([UserStore], () => UserStore.getUser(targetId), [targetId]);
    const targetName = targetUser?.globalName ?? targetUser?.username ?? t("this friend");

    // Who would be checked is worked out up front (no requests in it), so the count and the recent badges are
    // already known when the panel opens; the scan itself only starts from the button below
    const [plan] = useState(() => collectCandidates(guildId, targetId));
    const [phase, setPhase] = useState<ScanPhase>("idle");
    const [progress, setProgress] = useState<ScanProgress>({ scanned: 0, total: plan.candidates.length, found: [] });
    const [retryAfter, setRetryAfter] = useState<number | null>(null);
    const [sortMode, setSortMode] = useState<"active" | "az">("active");
    const resultsRef = useRef<HTMLDivElement>(null);
    const [elapsedS, setElapsedS] = useState("0.0");
    const startedAt = useRef(0);
    const mounted = useRef(true);

    // The 100ms tick only exists while a scan runs, so an idle panel costs no frames
    useEffect(() => {
        if (phase !== "scanning") return;
        setElapsedS("0.0");
        const tick = setInterval(() => setElapsedS(((Date.now() - startedAt.current) / 1000).toFixed(1)), 100);
        return () => clearInterval(tick);
    }, [phase]);

    useEffect(() => {
        mounted.current = true;
        return () => {
            mounted.current = false;
            // Closing the panel (or the plugin stopping) ends a running scan at once, wake-up included
            cancelActiveScan();
        };
    }, []);

    const start = () => {
        startedAt.current = Date.now();
        setElapsedS("0.0");
        setPhase("scanning");
        setRetryAfter(null);
        setProgress({ scanned: 0, total: plan.candidates.length, found: [] });
        scanForFriendConnections(plan.candidates, guildId, targetId, p => {
            if (mounted.current) setProgress(p);
        }).then(outcome => {
            if (!mounted.current) return;
            setElapsedS(((Date.now() - startedAt.current) / 1000).toFixed(1));
            setProgress(outcome);
            setRetryAfter(outcome.rateLimitedAfter);
            setPhase(outcome.rateLimitedAfter !== null ? "rateLimited" : outcome.cancelled ? "cancelled" : "done");
        }).catch(e => {
            logger.error("Find scan failed", e);
            if (mounted.current) setPhase("done");
        });
    };

    const sortedFound = sortMode === "az"
        ? [...progress.found].sort((a, b) => nameCollator.compare(memberDisplayName(guildId, a), memberDisplayName(guildId, b)))
        : progress.found;
    const jumpLetters = [...new Set(sortedFound.map(id => memberDisplayName(guildId, id).charAt(0).toUpperCase()))];
    const jumpToLetter = (letter: string) => {
        resultsRef.current?.querySelector<HTMLElement>(`[data-letter="${CSS.escape(letter)}"]`)?.scrollIntoView({ behavior: "smooth", block: "start" });
    };

    const status = phase === "scanning"
        ? progress.pausedFor
            ? t("Scanning {scanned} / {total} members ({elapsed}s) • Found {found} • Rate-limited — resuming in {seconds}s…", { scanned: progress.scanned, total: progress.total, elapsed: elapsedS, found: progress.found.length, seconds: Math.ceil(progress.pausedFor) })
            : t("Scanning {scanned} / {total} members ({elapsed}s) • Found {found}", { scanned: progress.scanned, total: progress.total, elapsed: elapsedS, found: progress.found.length })
        : phase === "rateLimited"
            ? retryAfter
                ? t("Discord rate limited the scan. Wait {seconds}s, then try again — what was found so far is kept below.", { seconds: Math.ceil(retryAfter) })
                : t("Discord rate limited the scan. Try again shortly — what was found so far is kept below.")
            : phase === "cancelled"
                ? t("Scan stopped after {scanned} of {total} members. Found {found} so far.", { scanned: progress.scanned, total: progress.total, found: progress.found.length })
                : phase === "done"
                    ? progress.found.length
                        ? t("Scanning complete • {scanned} / {total} members in {elapsed}s • Found {found} connections", { scanned: progress.scanned, total: progress.total, elapsed: elapsedS, found: progress.found.length })
                        : t("Scanning complete • {scanned} / {total} members in {elapsed}s • Nobody checked knows {name}.", { scanned: progress.scanned, total: progress.total, elapsed: elapsedS, name: targetName })
                    : t("Checks up to {total} members, a few at a time with pauses between requests. Already-known profiles answer instantly; nothing is requested until you start.", { total: plan.candidates.length });

    return (
        <LarpCordModal
            title={t("Find who in this server knows {name}", { name: targetName })}
            onClose={onClose}
            transitionState={transitionState}
            actions={[{
                text: t("Close"),
                variant: "secondary" as const,
                onClick: () => {
                    cancelActiveScan();
                    onClose();
                }
            }]}
        >
            <div className="ec-server-friends-scan">
                <p className="ec-server-friends-scan-status" role="status">{status}</p>
                <div className="ec-server-friends-scan-controls">
                    {phase === "scanning"
                        ? <Button size="small" variant="dangerPrimary" className="ec-server-friends-cancel" onClick={() => cancelActiveScan()}>{t("Cancel")}</Button>
                        : <Button size="small" onClick={start}>{phase === "idle" ? t("Start Scan") : t("Scan Again")}</Button>}
                    {progress.found.length > 0 && (
                        <>
                            <div className="ec-server-friends-scan-sort" aria-label={t("Sort results")}>
                                <span>{t("Sort")}</span>
                                <button
                                    type="button"
                                    className={sortMode === "active" ? "ec-server-friends-chip ec-server-friends-chip-on" : "ec-server-friends-chip"}
                                    onClick={() => setSortMode("active")}
                                >
                                    {t("Active")}
                                </button>
                                <button
                                    type="button"
                                    className={sortMode === "az" ? "ec-server-friends-chip ec-server-friends-chip-on" : "ec-server-friends-chip"}
                                    onClick={() => setSortMode("az")}
                                >
                                    {t("A → Z")}
                                </button>
                            </div>
                            {sortMode === "az" && jumpLetters.length > 1 && (
                                <div className="ec-server-friends-jumpbar" aria-label={t("Jump to letter")}>
                                    {jumpLetters.map(letter => (
                                        <button key={letter} type="button" onClick={() => jumpToLetter(letter)}>{letter}</button>
                                    ))}
                                </div>
                            )}
                        </>
                    )}
                </div>
                {progress.found.length > 0 && (
                    <>
                        <div className="ec-server-friends-scan-results" ref={resultsRef}>
                            <FriendRows
                                ids={sortedFound}
                                guildId={guildId}
                                badges={plan.badges}
                                emptyText={t("Nobody checked knows {name}.", { name: targetName })}
                                onOpen={onClose}
                            />
                        </div>
                    </>
                )}
            </div>
        </LarpCordModal>
    );
}

function openScanModal(guildId: string, targetId: string) {
    openModal(props => (
        <ErrorBoundary noop>
            <ScanModal {...props} guildId={guildId} targetId={targetId} />
        </ErrorBoundary>
    ));
}

function ServerFriendsPopout({ userId, guildId, closePopout, setPopoutRef }: {
    userId: string;
    guildId: string;
    closePopout(): void;
    setPopoutRef(ref: HTMLDivElement | null): void;
}) {
    const [ids, setIds] = useState<string[] | null>(() => readCache(guildId, userId)?.ids ?? null);
    const [at, setAt] = useState<number | null>(() => readCache(guildId, userId)?.at ?? null);
    const [loading, setLoading] = useState(ids === null);
    const [failed, setFailed] = useState(false);
    const [findTargetId, setFindTargetId] = useState("");

    // Your friends who are also in this server (the profile being viewed aside): the reverse Find scan's picks.
    // Reading the friend list costs no requests; the scan behind the button is the only thing that ever asks
    const findFriends = useStateFromStores(
        [RelationshipStore, GuildMemberStore, UserStore],
        () => {
            const memberIds = new Set<string>(GuildMemberStore.getMemberIds(guildId) ?? []);
            const selfId = UserStore.getCurrentUser()?.id;
            return (RelationshipStore?.getFriendIDs?.() ?? [])
                .filter(id => id !== userId && id !== selfId && memberIds.has(id))
                .map(id => UserStore.getUser(id))
                .filter((u): u is User => !!u)
                .sort((a, b) => nameCollator.compare(memberDisplayName(guildId, a.id), memberDisplayName(guildId, b.id)));
        },
        [guildId, userId]
    );
    const findTarget = findFriends.find(f => f.id === findTargetId);
    const findTargetName = findTarget?.globalName ?? findTarget?.username ?? t("this friend");

    const load = (force: boolean) => {
        setLoading(true);
        setFailed(false);
        fetchServerFriends(userId, guildId, force)
            .then(result => {
                setIds(result);
                setAt(readCache(guildId, userId)?.at ?? Date.now());
            })
            .catch(e => {
                logger.error("Couldn't load server friends", e);
                setFailed(true);
            })
            .finally(() => setLoading(false));
    };

    // Opening this popout is the click that asks, so mounting is what starts the (cached or queued) lookup;
    // the ref keeps a re-render from asking twice while the first lookup is still in flight
    const started = useRef(false);
    useEffect(() => {
        if (started.current || ids !== null) return;
        started.current = true;
        load(false);
    }, [ids, load]);

    return (
        <div className="ec-server-friends-popout" ref={setPopoutRef}>
            <div className="ec-server-friends-popout-head">
                <span className="ec-server-friends-popout-title">{t("Server Friends")}</span>
                {at != null && <span className="ec-server-friends-age">{cacheAge(at)}</span>}
                <Button size="small" variant="secondary" disabled={loading} onClick={() => load(true)}>
                    {t("Refresh")}
                </Button>
            </div>
            {findFriends.length > 0 && (
                <div className="ec-server-friends-find-row">
                    <select
                        className="ec-server-friends-find-select"
                        aria-label={t("Pick a friend")}
                        value={findTargetId}
                        onChange={e => setFindTargetId(e.currentTarget.value)}
                    >
                        <option value="">{t("Pick a friend…")}</option>
                        {findFriends.map(friend => (
                            <option key={friend.id} value={friend.id}>
                                {friend.globalName ?? friend.username}
                            </option>
                        ))}
                    </select>
                    <Button
                        size="small"
                        disabled={!findTarget}
                        onClick={() => {
                            closePopout();
                            openScanModal(guildId, findTarget!.id);
                        }}
                    >
                        {t("Find who in this server knows {name}", { name: findTargetName })}
                    </Button>
                </div>
            )}
            <ScrollerThin className="ec-server-friends-popout-list" fade>
                {loading && ids === null
                    ? <div className="ec-server-friends-empty">{t("Loading…")}</div>
                    : failed
                        ? <div className="ec-server-friends-empty">{t("Couldn't load that. Try Refresh.")}</div>
                        : <FriendRows ids={ids ?? []} guildId={guildId} onOpen={closePopout} />}
            </ScrollerThin>
        </div>
    );
}

function ServerFriendsSection({ userId }: { userId: string; }) {
    const guildId = SelectedGuildStore.getGuildId();
    const [ids, setIds] = useState<string[] | null>(() => (guildId ? readCache(guildId, userId)?.ids ?? null : null));
    const [loading, setLoading] = useState(false);
    const [failed, setFailed] = useState(false);
    const targetUser = useStateFromStores([UserStore], () => UserStore.getUser(userId), [userId]);

    if (!guildId) return null;
    // A profile opened outside this guild (a DM, search) must not show a section for whoever is selected
    if (!GuildMemberStore.getMember(guildId, userId) && !GuildMemberStore.getMemberIds(guildId)?.includes(userId)) return null;
    if (userId === UserStore.getCurrentUser()?.id) return null;

    const check = () => {
        setLoading(true);
        setFailed(false);
        fetchServerFriends(userId, guildId, true)
            .then(setIds)
            .catch(e => {
                logger.error("Couldn't load server friends", e);
                setFailed(true);
            })
            .finally(() => setLoading(false));
    };

    return (
        <div className="ec-server-friends-section">
            <div className="ec-server-friends-section-head">
                <span className="ec-server-friends-section-title">
                    {ids === null ? t("Friends in This Server") : t("Friends in This Server ({count})", { count: ids.length })}
                </span>
                {ids === null
                    ? (
                        <Button size="small" variant="secondary" disabled={loading} onClick={check}>
                            {loading ? t("Checking…") : t("Check")}
                        </Button>
                    )
                    : <Button size="small" variant="secondary" disabled={loading} onClick={check}>{t("Refresh")}</Button>}
            </div>
            {failed && <div className="ec-server-friends-empty">{t("Couldn't load that. Try again.")}</div>}
            {ids !== null && <FriendRows ids={ids} guildId={guildId} />}
            {RelationshipStore?.isFriend?.(userId) && (
                <div className="ec-server-friends-find">
                    <Button size="small" variant="secondary" onClick={() => openScanModal(guildId, userId)}>
                        {t("Find who in this server knows {name}", {
                            name: targetUser?.globalName ?? targetUser?.username ?? t("this friend")
                        })}
                    </Button>
                </div>
            )}
        </div>
    );
}

interface UserContextProps {
    guildId?: string;
    user: User;
}

const UserContext: NavContextMenuPatchCallback = (children, { guildId: menuGuildId, user }: UserContextProps) => {
    const guildId = menuGuildId ?? SelectedGuildStore.getGuildId();
    if (!user || !guildId || user.id === UserStore.getCurrentUser()?.id) return;
    if (!GuildMemberStore.getMember(guildId, user.id)) return;

    const popoutRef: { current: HTMLDivElement | null; } = { current: null };

    children.splice(-1, 0, (
        <Menu.MenuGroup key="ec-server-friends-group">
            <Menu.MenuItem
                id="ec-server-friends"
                label={t("Server Friends")}
                render={() => (
                    <Popout
                        position="right"
                        align="center"
                        autoInvert
                        nudgeAlignIntoViewport
                        targetElementRef={popoutRef}
                        renderPopout={({ closePopout, setPopoutRef }) => (
                            <ErrorBoundary noop>
                                <ServerFriendsPopout
                                    userId={user.id}
                                    guildId={guildId}
                                    closePopout={closePopout}
                                    setPopoutRef={setPopoutRef}
                                />
                            </ErrorBoundary>
                        )}
                    >
                        {popoutProps => (
                            <div
                                ref={ref => { popoutRef.current = ref; }}
                                className={classes(MenuItemClasses.item, MenuItemClasses.labelContainer, MenuItemClasses.colorDefault)}
                                role="menuitem"
                                aria-haspopup="menu"
                                {...popoutProps}
                            >
                                <div className={MenuItemClasses.label}>{t("Server Friends")}</div>
                            </div>
                        )}
                    </Popout>
                )}
            />
        </Menu.MenuGroup>
    ));
};

export default definePlugin({
    name: "ServerFriends",
    description: "Shows which of your friends in a server are friends with a member, and can scan a server for who knows a chosen friend (cached profiles answer instantly; the rest are checked a few at a time with pauses, cancel anytime). Looked up only when you click, never in bulk.",
    tags: ["Friends", "Servers", "Utility"],
    authors: [Devs.rootpoi],

    contextMenus: {
        "user-context": UserContext
    },

    renderProfileSection: {
        priority: 0,
        render: ({ userId }: { userId: string; }) => (
            <ErrorBoundary noop>
                <ServerFriendsSection userId={userId} />
            </ErrorBoundary>
        )
    },

    stop() {
        cancelActiveScan();
        void flushPersistentCache();
        cache.clear();
        rawCache.clear();
        queue = Promise.resolve();
    }
});
