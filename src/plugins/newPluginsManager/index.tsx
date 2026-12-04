/*
 * LarpCord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { Devs } from "@utils/constants";
import definePlugin from "@utils/types";

// Read on first use, not at startup: this plugin runs on every connection, and most connections have nothing new to show
const knownSettings = () => require("./knownSettings") as typeof import("./knownSettings");
const newPluginsModal = () => require("./NewPluginsModal") as typeof import("./NewPluginsModal");

export default definePlugin({
    name: "NewPluginsManager",
    description: "Utility that notifies you when new plugins are added to LarpCord",
    tags: ["Utility"],
    authors: [Devs.rootpoi, Devs.kraethis, Devs.ewlle],
    enabledByDefault: true,
    flux: {
        async POST_CONNECTION_OPEN() {
            newPluginsModal().openNewPluginsModal();
        }
    },
    get openNewPluginsModal() {
        return newPluginsModal().openNewPluginsModal;
    },
    get KNOWN_PLUGINS_LEGACY_DATA_KEY() {
        return knownSettings().KNOWN_PLUGINS_LEGACY_DATA_KEY;
    },
    get KNOWN_SETTINGS_DATA_KEY() {
        return knownSettings().KNOWN_SETTINGS_DATA_KEY;
    },
    get KnownSettings() {
        return knownSettings();
    }
});
