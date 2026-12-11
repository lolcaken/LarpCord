/*
 * LarpCord, a Discord client mod
 * Copyright (c) 2026 rootpoi and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { resolve } from "node:path";

import { build } from "esbuild";

const repo = resolve(import.meta.dirname, "..");
const saved = globalThis.scanStorage = new Map();
let account = "self";
const names = "ChannelStore Constants GuildMemberCountStore GuildMemberStore MessageStore PresenceStore RestAPI SelectedChannelStore SelectedGuildStore TypingStore UserProfileStore UserStore VoiceStateStore".split(" ");
const mocks = {
  "@api/DataStore": "export const get=async k=>globalThis.scanStorage.get(k); export const set=async(k,v)=>globalThis.scanStorage.set(k,v);",
  "@utils/Logger": "export class Logger { warn(){} error(){} }",
  "@webpack": "export const findByPropsLazy=()=>({requestMembers:(...args)=>globalThis.scanMock.requestMembers(...args)});",
  "@webpack/common": names.map(n => `export const ${n} = globalThis.scanMock.${n};`).join("\n")
};
const { outputFiles: [{ contents }] } = await build({
  absWorkingDir: repo, entryPoints: ["src/plugins/serverFriends/scan.ts"], bundle: true, write: false, format: "esm",
  plugins: [{ name: "offline-mocks", setup(b) {
    b.onResolve({ filter: /^@/ }, x => x.path in mocks ? { path: x.path, namespace: "mocks" } : null);
    b.onLoad({ filter: /.*/, namespace: "mocks" }, x => ({ contents: mocks[x.path] }));
  } }]
});
const addr = `data:text/javascript;base64,${Buffer.from(contents).toString("base64")}`;
const real = { setTimeout, clearTimeout, now: Date.now, random: Math.random };
let clock, timers, serial;
function useClock() {
  clock = 0;
  timers = new Map();
  serial = 0;
  Date.now = () => clock;
  Math.random = () => 0;
  globalThis.setTimeout = (fn, ms) => { timers.set(++serial, { fn, at: clock + Math.max(ms, 0) }); return serial; };
  globalThis.clearTimeout = id => timers.delete(id);
}
async function tickTo(ms) {
  while (true) {
    for (let i = 0; i < 20; i++) await Promise.resolve();
    const soon = [...timers.entries()].sort((a, b) => a[1].at - b[1].at)[0];
    if (!soon || soon[1].at > ms) { clock = ms; return; }
    clock = soon[1].at;
    timers.delete(soon[0]);
    soon[1].fn();
  }
}
function setMocks({ roster, count, requestMembers = () => {}, getMutualFriends, get = async () => ({ body: { mutual_friends: [] } }) }) {
  globalThis.scanMock = {
    GuildMemberStore: { getMemberIds: roster }, GuildMemberCountStore: { getMemberCount: count },
    SelectedGuildStore: { getGuildId: () => "guild" },
    UserStore: { getCurrentUser: () => ({ id: account }), getUser: () => ({}) },
    UserProfileStore: { getMutualFriends },
    Constants: { Endpoints: { USER_PROFILE: x => x } }, RestAPI: { get }, requestMembers
  };
}
try {
  useClock();
  const fullRoster = Array.from({ length: 100 }, (_, i) => `member${i}`);
  const initialRoster = fullRoster.slice(0, 95);
  let observedRoster = initialRoster;
  setMocks({
    roster: () => observedRoster, count: () => 100, getMutualFriends: () => [],
    requestMembers: () => setTimeout(() => { observedRoster = fullRoster; }, 2500)
  });
  const late = await import(`${addr}#late`);
  let lateResult;
  const lateRun = late.scanForFriendConnections(initialRoster, "guild", "target", () => {}).then(x => { lateResult = { ...x, completedAt: clock }; });
  await tickTo(3000);
  await lateRun;
  assert.equal(lateResult.scanned, 100);
  assert.equal(lateResult.cancelled, false);
  assert.equal(observedRoster.length, 100);
  console.log("Late roster: completed", lateResult.scanned, "of", observedRoster.length, "at", lateResult.completedAt, "ms");

  useClock();
  const sent = [];
  let first = true;
  setMocks({
    roster: () => ["A", "B"], count: () => 2,
    get: ({ url }) => {
      sent.push([url, clock]);
      if (first) { first = false; return new Promise((_, reject) => setTimeout(() => reject({ status: 429, body: { retry_after: 3 } }), 300)); }
      return Promise.resolve({ body: { mutual_friends: [] } });
    }
  });
  const cooldown = await import(`${addr}#cooldown`);
  const cooldownRun = cooldown.scanForFriendConnections(["A", "B"], "guild", "target", () => {});
  await tickTo(5000);
  assert.equal((await cooldownRun).scanned, 2);
  assert.ok(sent[1][1] >= 3800);
  console.log("Cooldown: worker sent at", sent[1][1], "ms, cooldown ended at 3800 ms");
  useClock();
  setMocks({ roster: () => ["only"], count: () => 3, getMutualFriends: () => [] });
  const partial = await import(`${addr}#partial`);
  const timed = partial.scanForFriendConnections(["only"], "guild", "target", () => {});
  await tickTo(17000);
  assert.deepEqual((await timed).coverage, { loaded: 1, total: 3 });

  useClock();
  account = "first";
  const key = "ServerFriends_graph_v1:first";
  const ids = Array.from({ length: 2500 }, (_, i) => `u${i}`);
  saved.set(key, Object.fromEntries(ids.map(id => [id, { ids: ["target"], at: 0 }])));
  setMocks({ roster: () => ["u0", "new"], count: () => 2, getMutualFriends: () => [] });
  const scoped = await import(`${addr}#accounts`);
  const scan = () => scoped.scanForFriendConnections(["u0", "new"], "guild", "target", () => {});
  const one = scan();
  await tickTo(2000);
  assert.deepEqual((await one).found, ["u0"]);
  await scoped.flushPersistentCache();
  assert.equal(Object.keys(saved.get(key)).length, 2500);
  assert.ok(saved.get(key).u0 && !saved.get(key).u1);
  account = "second";
  const two = scan();
  await tickTo(4000);
  assert.deepEqual((await two).found, []);
  await scoped.flushPersistentCache();
  assert.ok(saved.has("ServerFriends_graph_v1:second"));
  console.log("Partial roster, account isolation and bounded LRU passed");
} finally {
  globalThis.setTimeout = real.setTimeout;
  globalThis.clearTimeout = real.clearTimeout;
  Date.now = real.now;
  Math.random = real.random;
}
