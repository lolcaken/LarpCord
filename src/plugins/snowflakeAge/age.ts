/*
 * LarpCord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { isSnowflake } from "@shared/hosts";

/** Completed calendar months in UTC. A month-end anniversary falls on the last day of shorter months. */
export function accountAge(id: string, now = new Date()) {
    if (!isSnowflake(id)) return null;
    const snowflake = BigInt(id);
    if (!snowflake || snowflake > 0xffffffffffffffffn) return null;
    const created = new Date(Number((snowflake >> 22n) + 1420070400000n));
    if (created > now) return null;
    const year = now.getUTCFullYear(), month = now.getUTCMonth();
    const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
    const anniversary = new Date(created);
    anniversary.setUTCFullYear(year, month, Math.min(created.getUTCDate(), lastDay));
    const months = (year - created.getUTCFullYear()) * 12 + month - created.getUTCMonth() - Number(now < anniversary);
    return { created, years: Math.floor(months / 12), months: months % 12 };
}
