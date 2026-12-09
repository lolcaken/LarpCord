/*
 * LarpCord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import "./styles.css";

import { NavContextMenuPatchCallback } from "@api/ContextMenu";
import { definePluginSettings } from "@api/Settings";
import { Button } from "@components/Button";
import ErrorBoundary from "@components/ErrorBoundary";
import { LarpCordModal } from "@components/LarpCordModal";
import type { RenderModalProps, User } from "@larpcord/discord-types";
import { Devs } from "@utils/constants";
import { getUniqueUsername, openUserProfile } from "@utils/discord";
import { t } from "@utils/i18n";
import { Logger } from "@utils/Logger";
import { classes } from "@utils/misc";
import definePlugin, { OptionType } from "@utils/types";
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
    useEffect,
    useRef,
    UserStore,
    useState,
    useStateFromStores } from "@webpack/common";

const settings = definePluginSettings({
    maxScanMembers: {
        type: OptionType.SLIDER,
        description: "Members to check at most in a Find scan. Recent chatters come first, and each uncached check waits over a second, so a big server takes a while by design",
        markers: [25, 40, 50, 65, 80, 100, 125, 150],
        stickToMarkers: true,
        default: 80
    }
});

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

/** A member's full mutual-friends set (not intersected with the server), cached for Find scans */
function fetchRawMutualFriends(memberId: string, guildId: string): Promise<string[]> {
    const cached = readRawCache(guildId, memberId);
    if (cached) return Promise.resolve(cached.ids);

    return enqueue(async () => {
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
        return ids;
    });
}

interface CandidateList {
    candidates: string[];
    /** The loaded channel a candidate was recently heard in, for a small badge on their result row */
    badges: Map<string, string>;
}

/**
 * Who a Find scan checks, in order: people who spoke recently in the channel already loaded first (most likely
 * to matter, and free to know about), then the rest of the server's member list. Bots, you, and the friend
 * being looked up never make the list
 */
function collectCandidates(guildId: string, targetId: string, max: number): CandidateList {
    const selfId = UserStore.getCurrentUser()?.id;
    const seen = new Set<string>();
    const candidates: string[] = [];
    const badges = new Map<string, string>();

    const consider = (id: string | undefined, channelLabel?: string) => {
        if (!id || id === selfId || id === targetId || seen.has(id) || candidates.length >= max) return;
        if (UserStore.getUser(id)?.bot) return;
        seen.add(id);
        candidates.push(id);
        if (channelLabel) badges.set(id, channelLabel);
    };

    try {
        const channelId = SelectedChannelStore.getChannelId();
        const messages = channelId ? MessageStore.getMessages(channelId)?._array : undefined;
        const channel = channelId ? ChannelStore.getChannel(channelId) : undefined;
        const label = channel?.name ? `#${channel.name}` : undefined;
        if (messages?.length) {
            for (let i = messages.length - 1; i >= 0 && candidates.length < max; i--)
                consider(messages[i].author?.id, label);
        }
    } catch {
        // The loaded messages are a head start, never a requirement
    }

    for (const id of GuildMemberStore?.getMemberIds?.(guildId) ?? []) {
        if (candidates.length >= max) break;
        consider(id);
    }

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
}

interface ScanOutcome extends ScanProgress {
    cancelled: boolean;
    rateLimitedAfter: number | null;
}

/**
 * Checks candidates one by one for the target friend in their mutual-friends set. Uncached checks go through
 * the shared queue with a 1.2s-plus-jitter pause after each, so the account only ever sees one deliberate,
 * paced request at a time; cached members are answered instantly with no pause and no request. A 429 stops the
 * scan with whatever was found kept, and leaving the guild (switching servers) stops it too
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
    let rateLimitedAfter: number | null = null;

    try {
        // One batch so bots can be left out and names resolve while the slow part runs; a gateway request, not
        // one HTTP call per member, and its absence only costs the bot filter
        try {
            const missing = candidates.filter(id => !UserStore.getUser(id));
            if (missing.length) GuildActions.requestMembersById?.(guildId, missing, false);
        } catch { }

        for (const candidateId of candidates) {
            if (token.cancelled || SelectedGuildStore?.getGuildId() !== guildId) break;
            // A bot that only became known once hydrated is skipped instead of spending a paced request on it.
            // The target friend themselves never appears here (collectCandidates left them out)
            if (UserStore.getUser(candidateId)?.bot) {
                scanned++;
                onProgress({ scanned, total: candidates.length, found: [...found] });
                continue;
            }

            const wasCached = readRawCache(guildId, candidateId) !== null;
            let mutualIds: string[];
            try {
                mutualIds = await fetchRawMutualFriends(candidateId, guildId);
            } catch (e) {
                const retryAfter = rateLimitRetryAfter(e);
                if (retryAfter !== null) {
                    rateLimitedAfter = retryAfter;
                    logger.warn(`Find scan rate limited after ${scanned} of ${candidates.length} members`, e);
                    break;
                }
                logger.error(`Couldn't check member ${candidateId} in Find scan`, e);
                scanned++;
                onProgress({ scanned, total: candidates.length, found: [...found] });
                continue;
            }

            scanned++;
            if (mutualIds.includes(targetId)) found.push(candidateId);
            onProgress({ scanned, total: candidates.length, found: [...found] });

            if (!wasCached && scanned < candidates.length && !token.cancelled)
                await pacedSleep(1200 + Math.random() * 300, token);
        }
    } finally {
        if (activeScan === token) activeScan = null;
    }

    return { scanned, total: candidates.length, found, cancelled: token.cancelled, rateLimitedAfter };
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

    return (
        <div
            className="ec-server-friends-row"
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
                <span className="ec-server-friends-name">{member?.nick ?? user.globalName ?? user.username}</span>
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
    const [plan] = useState(() => collectCandidates(guildId, targetId, settings.store.maxScanMembers ?? 80));
    const [phase, setPhase] = useState<ScanPhase>("idle");
    const [progress, setProgress] = useState<ScanProgress>({ scanned: 0, total: plan.candidates.length, found: [] });
    const [retryAfter, setRetryAfter] = useState<number | null>(null);
    const mounted = useRef(true);

    useEffect(() => {
        mounted.current = true;
        return () => {
            mounted.current = false;
            // Closing the panel (or the plugin stopping) ends a running scan at once, wake-up included
            cancelActiveScan();
        };
    }, []);

    const start = () => {
        setPhase("scanning");
        setRetryAfter(null);
        setProgress({ scanned: 0, total: plan.candidates.length, found: [] });
        scanForFriendConnections(plan.candidates, guildId, targetId, p => {
            if (mounted.current) setProgress(p);
        }).then(outcome => {
            if (!mounted.current) return;
            setProgress(outcome);
            setRetryAfter(outcome.rateLimitedAfter);
            setPhase(outcome.rateLimitedAfter !== null ? "rateLimited" : outcome.cancelled ? "cancelled" : "done");
        }).catch(e => {
            logger.error("Find scan failed", e);
            if (mounted.current) setPhase("done");
        });
    };

    const status = phase === "scanning"
        ? t("Scanning {scanned} / {total} members • Found {found}", { scanned: progress.scanned, total: progress.total, found: progress.found.length })
        : phase === "rateLimited"
            ? retryAfter
                ? t("Discord rate limited the scan. Wait {seconds}s, then try again — what was found so far is kept below.", { seconds: Math.ceil(retryAfter) })
                : t("Discord rate limited the scan. Try again shortly — what was found so far is kept below.")
            : phase === "cancelled"
                ? t("Scan stopped after {scanned} of {total} members. Found {found} so far.", { scanned: progress.scanned, total: progress.total, found: progress.found.length })
                : phase === "done"
                    ? progress.found.length
                        ? t("Checked {total} members. Found {found}.", { total: progress.total, found: progress.found.length })
                        : t("Checked {total} members. Nobody checked knows {name}.", { total: progress.total, name: targetName })
                    : t("Checks up to {total} members, one at a time, about a second apart. Nothing is requested until you start.", { total: plan.candidates.length });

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
                        ? <Button size="small" variant="dangerPrimary" onClick={() => cancelActiveScan()}>{t("Cancel")}</Button>
                        : <Button size="small" onClick={start}>{phase === "idle" ? t("Start Scan") : t("Scan Again")}</Button>}
                </div>
                {progress.found.length > 0 && (
                    <div className="ec-server-friends-scan-results">
                        <FriendRows
                            ids={progress.found}
                            guildId={guildId}
                            badges={plan.badges}
                            emptyText={t("Nobody checked knows {name}.", { name: targetName })}
                            onOpen={onClose}
                        />
                    </div>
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
                .sort((a, b) => (a.globalName ?? a.username).localeCompare(b.globalName ?? b.username));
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
    description: "Shows which of your friends in a server are friends with a member, and can scan a server (one paced request at a time, cancel anytime) for who knows a chosen friend. Looked up only when you click, never in bulk.",
    tags: ["Friends", "Servers", "Utility"],
    authors: [Devs.rootpoi],
    settings,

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
        cache.clear();
        rawCache.clear();
        queue = Promise.resolve();
    }
});
