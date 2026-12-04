/*
 * LarpCord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { addMessageAccessory, removeMessageAccessory } from "@api/MessageAccessories";
import { Devs } from "@utils/constants";
import { t } from "@utils/i18n";
import definePlugin from "@utils/types";
import { Text } from "@webpack/common";

/** Whitespace as JS defines it, checked per character: no array of split pieces for every message rendered */
function isWhitespace(code: number) {
    return code === 32 || (code >= 9 && code <= 13) || code === 0xA0 || code === 0x1680
        || (code >= 0x2000 && code <= 0x200A) || code === 0x2028 || code === 0x2029
        || code === 0x202F || code === 0x205F || code === 0x3000 || code === 0xFEFF;
}

/** The same count `split(/\\s+/).filter(Boolean)` gives, without allocating the pieces */
function countWords(text: string) {
    let words = 0;
    let inWord = false;

    for (let i = 0; i < text.length; i++) {
        if (isWhitespace(text.charCodeAt(i))) {
            inWord = false;
        } else if (!inWord) {
            inWord = true;
            words++;
        }
    }

    return words;
}

function WordCount({ messageContent }: { messageContent: string; }) {
    const words = countWords(messageContent);
    if (words <= 5) return null;
    const characters = messageContent.length;

    return (
        <div>
            <Text
                variant="text-xs/normal"
                style={{ color: "var(--text-muted)" }}
            >
                {words}{" "}{t("words,")}{" "}{characters} characters
            </Text>
        </div>
    );
}

export default definePlugin({
    name: "WordCount",
    description: "Shows the word count of a message below it",
    tags: ["Chat", "Utility"],
    authors: [Devs.rootpoi, Devs.kraethis, Devs.ewlle],
    dependencies: ["MessageAccessoriesAPI"],
    async start() {
        addMessageAccessory("word-count", (props: Record<string, any>) => (
            <WordCount messageContent={props.message.content} />
        ), 2);
    },
    stop() {
        removeMessageAccessory("word-count");
    }
});
