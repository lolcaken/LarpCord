/*
 * LarpCord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import "./styles.css";

import { NavContextMenuPatchCallback } from "@api/ContextMenu";
import { Button } from "@components/Button";
import ErrorBoundary from "@components/ErrorBoundary";
import type { User } from "@larpcord/discord-types";
import { Devs } from "@utils/constants";
import { getUniqueUsername, openUserProfile } from "@utils/discord";
import { t } from "@utils/i18n";
import { Logger } from "@utils/Logger";
import { classes } from "@utils/misc";
import definePlugin from "@utils/types";
import { findByPropsLazy, findCssClassesLazy } from "@webpack";
import {
    Constants,
    GuildMemberStore,
    IconUtils,
    Menu,
    Popout,
    PresenceStore,
    RestAPI,
    ScrollerThin,
    SelectedGuildStore,
    useEffect,
    useRef,
    UserStore,
    useState,
    useStateFromStores } from "@webpack/common";

const logger = new Logger("ServerFriends", "#dc2626");

const MenuItemClasses = findCssClassesLazy("item", "labelContainer", "colorDefault", "label", "iconContainer");
const GuildActions = findByPropsLazy("requestMembersById", "banUser");

const CACHE_TTL = 15 * 60_000;
const CACHE_MAX = 250;

interface CacheEntry {
    ids: string[];
    at: number;
}

const cache = new Map<string, CacheEntry>();

function cacheKey(guildId: string, userId: string) {
    return `${guildId}:${userId}`;
}

function readCache(guildId: string, userId: string): CacheEntry | null {
    const entry = cache.get(cacheKey(guildId, userId));
    return entry && Date.now() - entry.at < CACHE_TTL ? entry : null;
}

function writeCache(guildId: string, userId: string, ids: string[]) {
    const key = cacheKey(guildId, userId);
    cache.delete(key);
    cache.set(key, { ids, at: Date.now() });
    while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value!);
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

function fetchServerFriends(userId: string, guildId: string, force = false): Promise<string[]> {
    if (!force) {
        const cached = readCache(guildId, userId);
        if (cached) return Promise.resolve(cached.ids);
    }

    const run = async () => {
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
    };

    queue = queue.then(run, run);
    return queue as Promise<string[]>;
}

const STATUS_COLORS: Record<string, string> = {
    online: "var(--green-360)",
    idle: "var(--yellow-360)",
    dnd: "var(--red-360)",
    streaming: "var(--purple-360)",
    offline: "var(--status-offline, var(--background-modifier-accent))"
};

function FriendRow({ userId, guildId, onOpen }: { userId: string; guildId: string; onOpen?: () => void; }) {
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
        </div>
    );
}

function FriendRows({ ids, guildId, onOpen }: { ids: string[]; guildId: string; onOpen?: () => void; }) {
    useEffect(() => {
        const missing = ids.filter(id => !UserStore.getUser(id));
        if (missing.length) GuildActions.requestMembersById?.(guildId, missing, false);
    }, [guildId, ids]);

    if (!ids.length) return <div className="ec-server-friends-empty">{t("No mutual friends in this server.")}</div>;
    return (
        <>
            {ids.map(id => <FriendRow key={id} userId={id} guildId={guildId} onOpen={onOpen} />)}
        </>
    );
}

function cacheAge(at: number) {
    const minutes = Math.floor((Date.now() - at) / 60_000);
    return minutes < 1 ? t("Cached just now") : t("Cached {minutes}m ago", { minutes });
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
    description: "Shows which of your friends in a server are friends with a member: a Friends in This Server section in their profile, and a Server Friends popout in the user menu. Looked up only when you click, never in bulk.",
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
        cache.clear();
        queue = Promise.resolve();
    }
});
