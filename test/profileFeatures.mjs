/*
 * LarpCord, a Discord client mod
 * Copyright (c) 2026 rootpoi and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";

import { build } from "esbuild";

const { outputFiles } = await build({
    stdin: { contents: 'export * from "./src/plugins/snowflakeAge/age";export * from "./src/plugins/larpBookmarks/store";', resolveDir: process.cwd() },
    bundle: true, format: "esm", write: false
});
const { accountAge, bookmarkKey, promoteBookmark, readBookmarks } = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString("base64")}`);
const id = ((BigInt(Date.parse("2020-02-29T12:00:00Z")) - 1420070400000n) << 22n).toString();
const a = accountAge(id, new Date("2021-02-28T12:00:00Z"));
assert.deepEqual([a.created.toISOString(), a.years, a.months], ["2020-02-29T12:00:00.000Z", 1, 0]);
assert.equal(accountAge(id, new Date("2020-02-28")), null);
assert.equal(accountAge("invalid"), null);
assert.notEqual(bookmarkKey("100"), bookmarkKey("200"));
const make = n => ({ messageId: String(n), guildId: null, channelId: "123", author: "Member", content: "Example" });
let list = [];
for (let i = 1; i <= 500; i++) list = promoteBookmark(list, make(i));
list = promoteBookmark(list, make(1));
list = promoteBookmark(list, make(501));
assert.equal(list.length, 500);
assert.deepEqual(list.slice(0, 2).map(b => b.messageId), ["501", "1"]);
assert.equal(list.some(b => b.messageId === "2"), false);
assert.deepEqual(readBookmarks([{}, null, make(1)]), [make(1)]);
console.log("Account ages, bookmark account keys and eviction passed.");
