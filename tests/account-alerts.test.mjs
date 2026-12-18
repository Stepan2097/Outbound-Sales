import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { NEEDS_PERSON, alertsFor } from "../triage/account-alerts.mjs";

/**
 * Сповіщення у верхньому куті (Марко 23.10, таск 4e97fa87): лідген бачить свої акаунти, що чекають
 * людину (потрібен вхід, капча), з кроками й «Перевірити вхід»; адмін — усі такі акаунти.
 */

const accounts = [
  { id: "gulaj", status: "warming", health: "needs_login" },
  { id: "chloe", status: "warming", health: "ok" },
  { id: "p47", status: "idle", health: "blocked" },
  { id: "cap", status: "warming", health: "captcha" },
  { id: "gone", status: "excluded", health: "needs_login" }
];
const leadgens = { gulaj: "bogdan", chloe: "bogdan", cap: "lilia" };

test("лідген бачить лише свої акаунти, що чекають людину; заблоковані й виключені — ні", () => {
  assert.deepEqual(NEEDS_PERSON, ["needs_login", "captcha"]);
  assert.deepEqual(alertsFor(accounts, { leadgens, viewerId: "bogdan" }).map((row) => row.id), ["gulaj"]);
  assert.deepEqual(alertsFor(accounts, { leadgens, viewerId: "lilia" }).map((row) => row.id), ["cap"]);
  assert.deepEqual(alertsFor(accounts, { leadgens, viewerId: "nobody" }), []);
});

test("адмін бачить усі акаунти, що чекають людину", () => {
  assert.deepEqual(alertsFor(accounts, { leadgens, viewerId: "admin-1", admin: true }).map((row) => row.id), ["gulaj", "cap"]);
});

test("значок на кожному екрані, кроки для лідгена, «Перевірити вхід» — той самий запит, що посилання з групи", () => {
  const html = readFileSync(new URL("../app/index.html", import.meta.url), "utf8");
  const ui = readFileSync(new URL("../app/screens/account-alerts.js", import.meta.url), "utf8");
  const server = readFileSync(new URL("../triage/account-alerts.mjs", import.meta.url), "utf8");
  assert.match(html, /<div class="account-alerts" id="accountAlerts" hidden><\/div>/);
  assert.match(html, /href="\/styles\/account-alerts\.css"/);
  assert.match(ui, /Відкрий в AnyBrowser профіль/);
  assert.match(ui, /Закрий профіль — так AnyBrowser збереже вхід — і натисни «Перевірити вхід»/);
  assert.match(ui, /напиши в чат розробки \(Павлу\)/);
  assert.match(ui, /api\("\/api\/account-alerts\/recheck", \{ method: "POST"/);
  assert.match(server, /type: RECHECK_REQUESTED,/);
  assert.match(server, /meta: \{ nonce, issuedAt: Date\.now\(\), source: "portal" \}/);
});

test("суддя 23.10: акаунт, що щойно відновився за перевіркою, ще 30 хв у сповіщенні з «Вхід є», а не зникає мовчки", async () => {
  const { RECOVERED_SHOW_MS, recoveredFor } = await import("../triage/account-alerts.mjs");
  const now = Date.parse("2026-10-23T10:00:00Z");
  const rows = [{ id: "gulaj", status: "warming", health: "ok" }, { id: "chloe", status: "warming", health: "ok" }];
  const done = [
    { account_id: "gulaj", created_at: "2026-10-23T09:50:00Z", meta: { signedIn: true } },
    { account_id: "chloe", created_at: "2026-10-23T09:50:00Z", meta: { signedIn: false } }
  ];
  assert.equal(RECOVERED_SHOW_MS, 30 * 60000);
  assert.deepEqual(recoveredFor(rows, done, { leadgens, viewerId: "bogdan" }, now).map((row) => row.id), ["gulaj"]);
  assert.deepEqual(recoveredFor(rows, done, { leadgens, viewerId: "lilia" }, now), [], "чужий акаунт — ні");
  assert.deepEqual(recoveredFor(rows, done, { leadgens, viewerId: "bogdan" }, now + 31 * 60000), [], "через 30 хв — уже ні");
  const ui = readFileSync(new URL("../app/screens/account-alerts.js", import.meta.url), "utf8");
  assert.match(ui, /if \(account\.recovered\) \{/);
  assert.match(ui, /data-alerts-seen=/);
  assert.match(ui, /"Вхід відновлено"/);
});

// «Закрити назавжди» (Павло 18.12, таск 9cb501bf): закрите не повертається, нова проблема показується.
test("закрите назавжди сповіщення не повертається, а нова проблема акаунта показується", async () => {
  const { notDismissed, ALERT_DISMISSED } = await import("../triage/account-alerts.mjs");
  const captcha = { id: "a1", health: "captcha", health_changed_at: "2026-11-17T10:00:00Z" };
  const other = { id: "a2", health: "needs_login", health_changed_at: "2026-12-01T10:00:00Z" };
  const closed = [{ account_id: "a1", meta: { viewerId: "u1", reason: "captcha|2026-11-17T10:00:00Z" } }];
  assert.equal(ALERT_DISMISSED, "alert.dismissed");
  assert.deepEqual(notDismissed([captcha, other], closed, "u1").map((a) => a.id), ["a2"], "закрите зникло, інше лишилось");
  assert.deepEqual(notDismissed([captcha], closed, "u2").map((a) => a.id), ["a1"], "інша людина бачить своє");
  assert.deepEqual(notDismissed([{ ...captcha, health: "needs_login", health_changed_at: "2026-12-20T10:00:00Z" }], closed, "u1").map((a) => a.id), ["a1"], "нова проблема показується");
  assert.deepEqual(notDismissed([{ ...captcha, health_changed_at: "2026-12-20T10:00:00Z" }], closed, "u1").map((a) => a.id), ["a1"], "та сама капча вдруге показується");
  const ui = readFileSync(new URL("../app/screens/account-alerts.js", import.meta.url), "utf8");
  // Повернення 18.12 «це мав бути просто хрестик»: закриває сам ✕, окремої кнопки немає.
  assert.match(ui, /data-alerts="close" aria-label="Закрити"/);
  assert.doesNotMatch(ui, /Закрити назавжди</);
  // Повернення 2 (18.12 «зроби мені хрестик щоб закрити сповіщення»): ✕ на кожному сповіщенні, закриває лише його.
  assert.equal((ui.match(/class="icon-button account-alert-close" data-alerts-dismiss=/g) || []).length, 2, "✕ і на «потребує уваги», і на «вхід є»");
  assert.match(ui, /dataset\.alertsDismiss\) return void closeOne\(/);
  assert.match(ui, /dataset\.alerts === "close"\) return void closeForGood\(\)/);
  assert.match(ui, /\/api\/account-alerts\/dismiss/);
  assert.match(readFileSync(new URL("../server.mjs", import.meta.url), "utf8"), /dismissAlert\(/);
});

test("меню не прокручується вбік: nav-list обрізає по ширині, число на дзвонику має місце", () => {
  const css = readFileSync(new URL("../app/styles/stelemind.css", import.meta.url), "utf8");
  assert.match(css, /\.sidebar \.nav-list \{[^}]*overflow-x: hidden/);
  assert.match(css, /\.nav-settings-row \{[^}]*padding: 5px 5px 0 0/);
});
