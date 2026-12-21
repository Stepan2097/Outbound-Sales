// Таск d06204ec: у таблиці «Акаунти» видно, коли розмови читались, а час сесії підписано як прогрів.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const screen = readFileSync(new URL("../app/screens/warmup-accounts.js", import.meta.url), "utf8");
// Екран тягне DOM при імпорті, тож чисту функцію беремо з джерела.
const body = /export function warmupSyncedLine\(profile, now = new Date\(\)\) \{([\s\S]*?)\n\}/.exec(screen)[1];
const warmupSyncedLine = new Function("profile", "now = new Date()", body);

test("під перемикачем синхронізації: коли розмови читались востаннє", () => {
  const now = new Date("2026-12-21T09:10:00Z");
  assert.match(warmupSyncedLine({ account: { id: "a" }, inboxSyncedAt: "2026-12-21T09:06:00Z" }, now), /^розмови читались о \d\d:\d\d$/);
  assert.match(warmupSyncedLine({ account: { id: "a" }, inboxSyncedAt: "2026-12-19T16:40:00Z" }, now), /^розмови читались \d\d\.\d\d о \d\d:\d\d$/);
  assert.equal(warmupSyncedLine({ account: { id: "a" }, inboxSyncedAt: null }, now), "розмови ще не читались");
  assert.equal(warmupSyncedLine({ account: { id: "a" }, agentOff: { since: "x" }, inboxSyncedAt: "2026-12-21T09:06:00Z" }, now), "", "вимкнена синхронізація: рядка немає");
});

test("«Робочий режим» має підказку, час сесії підписаний як прогрів, рядок стоїть у колонці синхронізації", () => {
  assert.match(screen, /status === "working"\s*\? "Прогрів пройдено/);
  assert.match(screen, /прогрів \$\{next\.today \? "о" : "завтра о"\}/);
  assert.match(screen, /warmup-sync-cell[^\n]*warmupSyncedLine\(profile\)/);
});

test("сервер: останнє читання розмов по кожному акаунту однією вибіркою", async () => {
  const api = readFileSync(new URL("../warmup/api.mjs", import.meta.url), "utf8");
  assert.match(api, /inboxSyncedAt: account \? syncedMap\.get\(account\.id\)/);
  const previous = { url: process.env.ANTY_SUPABASE_URL, key: process.env.ANTY_SERVICE_ROLE_KEY, fetch: globalThis.fetch };
  process.env.ANTY_SUPABASE_URL = "http://anty.test";
  process.env.ANTY_SERVICE_ROLE_KEY = "k";
  const rows = [
    { account_id: "a", created_at: "2026-12-21T08:41:00Z" },
    { account_id: "a", created_at: "2026-12-21T09:06:00Z" },
    { account_id: "b", created_at: "2026-12-20T17:00:00Z" }
  ];
  let asked = "";
  globalThis.fetch = async (url) => { asked = String(url); return new Response(JSON.stringify(rows), { status: 200 }); };
  try {
    const { lastSyncedByAccount } = await import("../warmup/inbox.mjs");
    const found = await lastSyncedByAccount(["a", "b", "c"]);
    assert.equal(found.get("a"), "2026-12-21T09:06:00Z");
    assert.equal(found.get("b"), "2026-12-20T17:00:00Z");
    assert.equal(found.has("c"), false);
    assert.match(decodeURIComponent(asked), /type=eq\.inbox\.synced/);
  } finally {
    globalThis.fetch = previous.fetch;
    for (const [name, value] of [["ANTY_SUPABASE_URL", previous.url], ["ANTY_SERVICE_ROLE_KEY", previous.key]]) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
  }
});
