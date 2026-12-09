/*
 * LarpCord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Ported to LarpCord from Equicord/Vencord (original by Kaerion)

import ErrorBoundary from "@components/ErrorBoundary";
import type { Channel } from "@larpcord/discord-types";
import { Devs } from "@utils/constants";
import { getIntlMessage } from "@utils/discord";
import definePlugin from "@utils/types";
import { findComponentByCodeLazy } from "@webpack";
import { MessageActions } from "@webpack/common";
import type { SVGProps } from "react";

// LarpCord has no up-arrow icon; this one is drawn here so the toolbar button needs nothing else
function UpArrowIcon(props: SVGProps<SVGSVGElement>) {
    return (
        <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" {...props}>
            <path d="M12 5.2 19 12.2l-1.6 1.6L13.5 9.9V19h-3V9.9l-3.9 3.9L5 12.2Z" />
        </svg>
    );
}

function jumpLabel() {
    try {
        return getIntlMessage("JUMP_TO_TOP") ?? "Jump to Top";
    } catch {
        return "Jump to Top";
    }
}

const ChannelToolbarIcon = findComponentByCodeLazy("tooltipPosition:", '"aria-haspopup":', '"data-jump-section":');

function jumpToTop(channelId: string) {
    MessageActions?.jumpToMessage?.({
        channelId,
        messageId: channelId,
        flash: false,
        jumpType: "INSTANT"
    });
}

export default definePlugin({
    name: "JumpToTop",
    description: "Adds a button to jump to the first message in a channel",
    authors: [Devs.Kaerion],
    tags: ["Chat", "Utility"],

    patches: [{
        find: "Missing channel in Channel.renderHeaderToolbar",
        replacement: {
            match: /(?<=renderHeaderToolbar"\);let (\i)=\[\];)/,
            replace: "$1.push($self.renderJumpButton(this.props));"
        }
    }],

    renderJumpButton: ErrorBoundary.wrap(({ channel }: { channel: Channel }) => {
        if (channel.isForumPost()) {
            return null;
        }

        return (
            <ChannelToolbarIcon
                tooltip={jumpLabel()}
                icon={UpArrowIcon}
                onClick={() => jumpToTop(channel.id)}
            />
        );
    }, { noop: true })
});
