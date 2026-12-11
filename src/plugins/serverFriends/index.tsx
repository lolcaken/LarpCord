/*
 * LarpCord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import "./styles.css";

import { NavContextMenuPatchCallback } from "@api/ContextMenu";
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
import { findCssClassesLazy } from "@webpack";
import {
    Constants,
    GuildMemberStore,
    IconUtils,
    Menu,
    openModal,
    Popout,
    PresenceStore,
    RelationshipStore,
    RestAPI,
    ScrollerThin,
    SelectedGuildStore,
    useEffect,
    useRef,
    UserStore,
    useState,
    useStateFromStores } from "@webpack/common";


const logger = new Logger("ServerFriends", "#dc2626");

import {
    type CacheEntry,
    cancelActiveScan,
    clearRawCache,
    collectCandidates,
    enqueue,
    flushPersistentCache,
    GuildActions,
    memberDisplayName,
    mutualFriendId,
    nameCollator,
    readEntry,
    resetRequestQueue,
    scanForFriendConnections,
    type ScanProgress, writeEntry } from "./scan";

const MenuItemClasses = findCssClassesLazy("item", "labelContainer", "colorDefault", "label", "iconContainer");

/** Mode A results: who a given user is friends with, already intersected with this server's members */
const cache = new Map<string, CacheEntry>();

const readCache = (guildId: string, userId: string) => readEntry(cache, guildId, userId);
const writeCache = (guildId: string, userId: string, ids: string[]) => writeEntry(cache, guildId, userId, ids);




function fetchServerFriends(userId: string, guildId: string, force = false): Promise<string[]> {
    if (!force) {
        const cached = readCache(guildId, userId);
        if (cached) return Promise.resolve(cached.ids);
    }

    const account = UserStore.getCurrentUser()?.id;
    return enqueue(async () => {
        if (!account || account !== UserStore.getCurrentUser()?.id) return [];
        const { body } = await RestAPI.get({
            url: Constants.Endpoints.USER_PROFILE(userId),
            query: { with_mutual_friends: true, guild_id: guildId }
        });

        const memberIds = new Set<string>(GuildMemberStore.getMemberIds(guildId) ?? []);
        const ids = (body?.mutual_friends ?? [])
            .map(mutualFriendId)
            .filter((id): id is string => id !== null && id !== userId && memberIds.has(id));

        if (account !== UserStore.getCurrentUser()?.id) return [];
        writeCache(guildId, userId, ids);
        return ids;
    });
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

type ScanPhase = "idle" | "scanning" | "done" | "cancelled" | "failed";

function ScanModal({ guildId, targetId, onClose, transitionState }: RenderModalProps & { guildId: string; targetId: string; }) {
    const targetUser = useStateFromStores([UserStore], () => UserStore.getUser(targetId), [targetId]);
    const targetName = targetUser?.globalName ?? targetUser?.username ?? t("this friend");

    // Who would be checked is worked out up front (no requests in it), so the count and the recent badges are
    // already known when the panel opens; the scan itself only starts from the button below
    const [plan] = useState(() => collectCandidates(guildId, targetId));
    const [phase, setPhase] = useState<ScanPhase>("idle");
    const [progress, setProgress] = useState<ScanProgress>({ scanned: 0, total: plan.candidates.length, found: [] });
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
        setProgress({ scanned: 0, total: plan.candidates.length, found: [] });
        scanForFriendConnections(plan.candidates, guildId, targetId, p => {
            if (mounted.current) setProgress(p);
        }).then(outcome => {
            if (!mounted.current) return;
            setElapsedS(((Date.now() - startedAt.current) / 1000).toFixed(1));
            setProgress(outcome);
            setPhase(outcome.cancelled ? "cancelled" : "done");
        }).catch(e => {
            logger.error("Find scan failed", e);
            if (mounted.current) setPhase("failed");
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
            : progress.fetching
                ? t("Fetching full member list ({loaded} / {total})…", { loaded: progress.fetching.loaded, total: progress.fetching.total })
                : t("Scanning {scanned} / {total} members ({elapsed}s) • Found {found}", { scanned: progress.scanned, total: progress.total, elapsed: elapsedS, found: progress.found.length })
        : phase === "failed"
            ? t("Scan interrupted. Try again.")
            : phase === "done" && (progress.coverage || progress.failures)
                ? t("Partial coverage • Checked {scanned} profiles • Roster {loaded} / {total} • Found {found}", { scanned: progress.scanned, loaded: progress.coverage?.loaded ?? progress.total, total: (progress.coverage?.total ?? progress.total) || "?", found: progress.found.length })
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
        clearRawCache();
        resetRequestQueue();
    }
});
