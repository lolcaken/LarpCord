/*
 * LarpCord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import "./style.css";

import { addProfileBadge, type ProfileBadge, removeProfileBadge } from "@api/Badges";
import { Devs } from "@utils/constants";
import definePlugin from "@utils/types";

import { accountAge } from "./age";

const dateFormat = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });

const badge: ProfileBadge = {
    id: "larpcord-account-age",
    key: "larpcord-account-age",
    component: ({ userId }) => {
        const age = accountAge(userId);
        if (!age) return null;
        const iso = age.created.toISOString();
        return <time className="ec-snowflake-age" dateTime={iso} title={iso}>
            Created {dateFormat.format(age.created)} • {age.years}y {age.months}m
        </time>;
    }
};

export default definePlugin({
    name: "SnowflakeAge",
    description: "Shows the account creation date and age in profile badges, calculated locally from the Discord ID.",
    authors: [Devs.rootpoi],
    tags: ["Utility", "Appearance"],
    dependencies: ["BadgeAPI"],
    start() { addProfileBadge(badge); },
    stop() { removeProfileBadge(badge); }
});
