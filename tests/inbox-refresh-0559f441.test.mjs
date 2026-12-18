import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";

import {
  REFRESH_MIN_GAP_MS, REFRESH_WAIT_MS, askInboxRefresh, decideNext, grantLease, inboxRefreshAsked,
  refreshFrom, resetScheduler, startCoolOff
} from "../warmup/scheduler.mjs";

// Таск 0559f441: «Оновити розмови зараз» читає скриньку акаунта в будь-яку годину,
// з тими самими запобіжниками, що й позачергова сесія; прогрів лишається у вікні.

const account = (id, extra = {}) => ({ id, label: `Account ${id}`, profile_remote_id: `profile-${id}`, status: "warming", health: "ok", ...extra });
const run = (accountId) => ({ id: `run-${accountId}`, account_id: accountId, state: "running", started_at: "2026-12-10T08:00:00.000Z", paused_days: 0 });
const EVENING = new Date(2026, 11, 17, 21, 30, 0).getTime();

test.beforeEach(() => resetScheduler());

test("an asked-for look is due at 21:30, outside the window", () => {
  assert.equal(askInboxRefresh("a", EVENING).ok, true);
  const due = refreshFrom({ accounts: [account("a"), account("b")], runs: [run("a"), run("b")], nowMs: EVENING });
  assert.deepEqual(due.map((pick) => pick.account.id), ["a"], "only the account a person asked for");
  assert.equal(due[0].mode, "inbox");
  assert.equal(due[0].remaining, 0, "no warming in it");
  assert.deepEqual(due[0].kinds, []);
  assert.equal(due[0].upkeep.inbox, true);
  assert.equal(inboxRefreshAsked("a", EVENING), true);
});

test("the guards hold: cool-off, another lease on it, a profile open by hand, no run", () => {
  askInboxRefresh("a", EVENING);
  assert.equal(refreshFrom({ accounts: [account("a")], runs: [], nowMs: EVENING }).length, 0, "no warming run, not opened");
  assert.equal(refreshFrom({ accounts: [account("a")], runs: [run("a")], openProfiles: new Set(["profile-a"]), nowMs: EVENING }).length, 0, "open in Anty");
  grantLease(account("a"), EVENING, { light: true });
  assert.equal(refreshFrom({ accounts: [account("a")], runs: [run("a")], nowMs: EVENING + 1000 }).length, 0, "already running");
});

test("a cooling-off account is refused at the press", () => {
  startCoolOff("a", EVENING);
  const asked = askInboxRefresh("a", EVENING + 1000);
  assert.equal(asked.ok, false);
  assert.match(asked.reason, /відпочиває/);
});

test("not more often than once in a few minutes, and a stale ask is dropped", () => {
  assert.equal(REFRESH_MIN_GAP_MS >= 3 * 60_000, true);
  askInboxRefresh("a", EVENING);
  assert.equal(askInboxRefresh("a", EVENING + 1000).already, true, "a second press is the same ask");
  refreshFrom({ accounts: [], nowMs: EVENING + REFRESH_WAIT_MS + 1 });
  assert.equal(inboxRefreshAsked("a", EVENING + REFRESH_WAIT_MS + 1), false, "nobody served it in time: gone, not carried into the night");
});

test("outside the window with nothing asked the answer is still idle: warming stays in the window", async () => {
  const answer = await decideNext({ now: new Date(EVENING) });
  assert.equal(answer.next, null);
  assert.match(answer.reason, /^outside /);
});

test("the inbox screen has the button and the server has the route, behind the write check", () => {
  const html = readFileSync(new URL("../app/index.html", import.meta.url), "utf8");
  assert.match(html, /id="warmupInboxAskBtn"[^>]*>.*Оновити розмови зараз/s);
  const work = readFileSync(new URL("../app/screens/today.js", import.meta.url), "utf8");
  assert.ok(work.includes('data-today="ask-toggle"') && work.includes('"/api/warmup/inbox/refresh"'), "the visible «Розмови LinkedIn» screen has the button too");
  const api = readFileSync(new URL("../warmup/api.mjs", import.meta.url), "utf8");
  const route = api.slice(api.indexOf('path === "/inbox/refresh"'), api.indexOf("// Чернетка відповіді (02.12"));
  assert.ok(route.includes("mayWriteAs(accountId)"), "only the account's lead-gen or an admin");
  assert.ok(route.includes("replyDoor(account)"), "excluded, problem or unwarmed accounts are refused");
  assert.ok(route.includes("agentOffSince"), "sync switched off is respected");
});
