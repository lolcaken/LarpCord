/*
 * LarpCord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { getIsLarpCordHidden, setLarpCordHidden } from "@api/LarpCordVisibility";
import { Devs } from "@utils/constants";
import definePlugin from "@utils/types";

export default definePlugin({
    name: "HideLarpCord",
    description: "Press F8 to hide or bring back everything LarpCord shows: buttons, icons, menu entries, badges and settings. Plugins keep working.",
    authors: [Devs.rootpoi],
    required: false,

    start() {
        document.addEventListener("keydown", this._onKeyDown);
    },

    stop() {
        document.removeEventListener("keydown", this._onKeyDown);
        setLarpCordHidden(false);
    },

    _onKeyDown(e: KeyboardEvent) {
        if (e.key === "F8" && !e.ctrlKey && !e.altKey && !e.shiftKey && !e.metaKey) {
            e.preventDefault();
            setLarpCordHidden(!getIsLarpCordHidden());
        }
    }
});
