/*
 * LarpCord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { isSnowflake } from "@shared/hosts";

export interface Bookmark {
    messageId: string;
    channelId: string;
    guildId: string | null;
    author: string;
    content: string;
}

export const bookmarkKey = (accountId: string) => `LarpCord_bookmarks:${accountId}`;

export function readBookmarks(value: unknown): Bookmark[] {
    if (!Array.isArray(value)) return [];
    return value.filter((b): b is Bookmark => b && isSnowflake(b.messageId) && isSnowflake(b.channelId)
        && (b.guildId === null || isSnowflake(b.guildId)) && typeof b.author === "string" && typeof b.content === "string").slice(0, 500);
}

export function promoteBookmark(list: Bookmark[], bookmark: Bookmark) {
    return [bookmark, ...list.filter(b => b.messageId !== bookmark.messageId)].slice(0, 500);
}
