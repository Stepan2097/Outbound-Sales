import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { contactWork, dayActivity, dayOf, leadgenDay, logWork, recentDays, useWorkLog, withLeadgenDay, workEntries, workUsers } from "../triage/work-log.mjs";

/**
 * «По днях» (власник 12.10): за день — кому я написав і хто відповів; хто
 * писав — логін платформи; цифри по кожному працівнику.
 */

const OLENA = { email: "Olena@Advantage-Agency.co", name: "Олена", role: "user" };
const PAVLO = { email: "pavlo@advantage-agency.co", name: "Павло", role: "admin" };
const at = (iso) => ({ now: new Date(iso) });

async function setup(t) {
  const dir = await mkdtemp(join(tmpdir(), "work-log-"));
  const path = join(dir, "work-log.jsonl");
  useWorkLog(path);
  t.after(async () => { useWorkLog(null); await rm(dir, { recursive: true, force: true }); });
  return path;
}

test("each line says which login did it, and survives a restart", async (t) => {
  const path = await setup(t);
  await logWork(OLENA, { action: "wrote", channel: "linkedin", contactId: "c1", name: "Gal", accountId: "acc-1", accountName: "Profile 48" }, at("2026-10-12T08:00:00Z"));
  await logWork(OLENA, { action: "made_up" });
  const lines = (await readFile(path, "utf8")).trim().split("\n").map((line) => JSON.parse(line));
  assert.equal(lines.length, 1, "an unknown action is not written");
  assert.equal(lines[0].user, "olena@advantage-agency.co");
  assert.equal(lines[0].accountName, "Profile 48");
  useWorkLog(path);
  assert.equal((await workEntries()).length, 1, "read back from the file");
});

test("a Kyiv day: who was written to, through what, by whom — and every login's numbers", async (t) => {
  await setup(t);
  // 21:30 UTC on the 11th is 00:30 on the 12th in Kyiv.
  await logWork(OLENA, { action: "viewed", contactId: "c1" }, at("2026-10-11T21:30:00Z"));
  await logWork(OLENA, { action: "viewed", contactId: "c1" }, at("2026-10-12T07:00:00Z"));
  await logWork(OLENA, { action: "wrote", channel: "linkedin", contactId: "c1", accountName: "Profile 48" }, at("2026-10-12T08:00:00Z"));
  await logWork(OLENA, { action: "wrote", channel: "email", contactId: "c1", email: "gal@apester.com", mailbox: "anna@advantage-mail.com" }, at("2026-10-12T08:05:00Z"));
  await logWork(OLENA, { action: "invalid", contactId: "c2" }, at("2026-10-12T09:00:00Z"));
  await logWork(PAVLO, { action: "invited", channel: "linkedin", contactId: "c3", accountName: "Profile 47" }, at("2026-10-12T10:00:00Z"));
  await logWork(PAVLO, { action: "wrote", channel: "email", email: "x@y.com" }, at("2026-10-11T10:00:00Z"));
  const entries = await workEntries();
  assert.equal(dayOf("2026-10-11T21:30:00Z"), "2026-10-12");

  const mine = dayActivity(entries, { date: "2026-10-12", user: "olena@advantage-agency.co" });
  assert.deepEqual(mine.contacts.map((item) => item.key), ["id:c1"], "one person, written twice — once on the list");
  assert.deepEqual(mine.contacts[0].actions.map((row) => row.channel), ["linkedin", "email"]);
  assert.equal(mine.total.viewed, 1, "a card opened twice in a day is one view");
  assert.equal(mine.total.wroteLinkedin, 1);
  assert.equal(mine.total.wroteEmail, 1);
  assert.equal(mine.total.invalid, 1);
  assert.equal(mine.total.contacts, 1);

  const team = dayActivity(entries, { date: "2026-10-12", user: "all" });
  assert.deepEqual(team.users.map((row) => [row.user, row.counts.contacts]), [["olena@advantage-agency.co", 1], ["pavlo@advantage-agency.co", 1]]);
  assert.equal(team.contacts.length, 2);

  const strip = recentDays(entries, { user: "all", until: "2026-10-12", days: 3 });
  assert.deepEqual(strip, [{ date: "2026-10-12", contacts: 2 }, { date: "2026-10-11", contacts: 1 }, { date: "2026-10-10", contacts: 0 }]);
  assert.deepEqual(workUsers(entries).map((row) => row.name), ["Олена", "Павло"]);
  assert.equal(contactWork(entries, { contactId: "c1" }).length, 4, "the dialog shows everything anybody did to the person");
  assert.equal(contactWork(entries, { emails: ["X@Y.com"] }).length, 1, "a letter-only person is found by address");
});

test("смуга днів: обраний день посередині, по 7 з боків; дні після сьогодні позначені", async () => {
  const { daysAround } = await import("../triage/work-log.mjs");
  const strip = daysAround([], { date: "2026-10-10", today: "2026-10-14" });
  assert.equal(strip.length, 15);
  assert.equal(strip[7].date, "2026-10-10", "посередині — обраний");
  const list = strip.slice().reverse();
  assert.equal(list[7].date, "2026-10-10", "і в порядку, як їх малює сторінка");
  assert.deepEqual(list.filter((day) => day.future).map((day) => day.date), ["2026-10-15", "2026-10-16", "2026-10-17"]);
});

// ── День лідгена для Головної: з журналу роботи й зі скриньок LinkedIn (таск 18778c2c) ──

const BOHDAN = "bohdan@advantage-agency.co";
const leaderOf = (accountId) => ({ "acc-b": BOHDAN, "acc-o": "olena@advantage-agency.co" })[accountId] || "";
let eventId = 0;
const inboxEvent = (accountId, threadKey, type, iso, contact = null) => ({
  id: `e-${++eventId}`, account_id: accountId, type, created_at: iso,
  meta: { threadKey, sentAt: iso, sentAtIso: true, ...(contact ? { crmContactId: contact } : {}) }
});
const numbers = (day) => Object.fromEntries(day.map((row) => [row.user, [row.people, row.answered]]));

test("лідген відповів ліду в самому LinkedIn: «Відповів у розмовах» зростає на одну розмову", () => {
  const before = [inboxEvent("acc-b", "t-1", "message.in", "2026-12-04T08:00:00Z", "c1")];
  assert.deepEqual(numbers(leadgenDay([], before, { date: "2026-12-04", leaderOf })), {}, "людина написала, ми ще ні");

  const after = [...before, inboxEvent("acc-b", "t-1", "message.out", "2026-12-04T09:00:00Z", "c1")];
  assert.deepEqual(numbers(leadgenDay([], after, { date: "2026-12-04", leaderOf })), { [BOHDAN]: [1, 1] });

  // Два наші повідомлення поспіль після її одного: це одна відповідь в одній розмові.
  const twice = [...after, inboxEvent("acc-b", "t-1", "message.out", "2026-12-04T09:05:00Z", "c1")];
  assert.deepEqual(numbers(leadgenDay([], twice, { date: "2026-12-04", leaderOf })), { [BOHDAN]: [1, 1] });
});

test("перше повідомлення й нагадування рахуються в «Людям сьогодні», але відповіддю не є", () => {
  const events = [
    inboxEvent("acc-b", "t-1", "message.out", "2026-12-04T09:00:00Z", "c1"),
    inboxEvent("acc-b", "t-2", "message.out", "2026-12-01T09:00:00Z", "c2"),
    inboxEvent("acc-b", "t-2", "message.out", "2026-12-04T09:10:00Z", "c2"),
    inboxEvent("acc-b", "t-3", "message.in", "2026-12-03T09:00:00Z"),
    inboxEvent("acc-b", "t-3", "message.out", "2026-12-04T10:00:00Z"),
    // Учорашнє й чуже: не сьогодні й не його.
    inboxEvent("acc-b", "t-4", "message.out", "2026-12-03T10:00:00Z", "c4"),
    inboxEvent("acc-o", "t-5", "message.out", "2026-12-04T10:00:00Z", "c5"),
    inboxEvent("acc-nobody", "t-6", "message.out", "2026-12-04T10:00:00Z", "c6")
  ];
  assert.deepEqual(numbers(leadgenDay([], events, { date: "2026-12-04", leaderOf })), { [BOHDAN]: [3, 1], "olena@advantage-agency.co": [1, 0] },
    "розмова без контакту CRM теж людина; акаунт без лідгена нікому не зарахований");
});

test("повідомлення, надіслане кнопкою порталу, рахується один раз", () => {
  const pressed = (iso, action = "replied") => ({ at: iso, user: BOHDAN, userName: "Богдан", action, channel: "linkedin", contactId: "c1" });
  const incoming = inboxEvent("acc-b", "t-1", "message.in", "2026-12-04T08:00:00Z", "c1");
  // Натиснув і агент доставив того ж дня: і в журналі, і в скриньці, але людина й розмова одна.
  const sameDay = leadgenDay([pressed("2026-12-04T09:00:00Z")], [incoming, inboxEvent("acc-b", "t-1", "message.out", "2026-12-04T09:20:00Z", "c1")], { date: "2026-12-04", leaderOf });
  assert.deepEqual(numbers(sameDay), { [BOHDAN]: [1, 1] });
  assert.equal(sameDay[0].name, "Богдан");

  // Натиснув у четвер, агент доставив у п'ятницю: зараховано в четвер, у п'ятницю вдруге не рахується.
  const entries = [pressed("2026-12-03T15:00:00Z")];
  const delivered = [inboxEvent("acc-b", "t-1", "message.in", "2026-12-03T08:00:00Z", "c1"), inboxEvent("acc-b", "t-1", "message.out", "2026-12-04T07:00:00Z", "c1")];
  assert.deepEqual(numbers(leadgenDay(entries, delivered, { date: "2026-12-03", leaderOf })), { [BOHDAN]: [1, 1] });
  assert.deepEqual(numbers(leadgenDay(entries, delivered, { date: "2026-12-04", leaderOf })), {});

  // Кнопку натиснула Олена з акаунта, який веде Богдан: це її робота, не його.
  const hers = leadgenDay([{ ...pressed("2026-12-04T09:00:00Z", "wrote"), user: "olena@advantage-agency.co", userName: "Олена" }],
    [inboxEvent("acc-b", "t-1", "message.out", "2026-12-04T09:20:00Z", "c1")], { date: "2026-12-04", leaderOf });
  assert.deepEqual(numbers(hers), { "olena@advantage-agency.co": [1, 0] });
});

test("рядки дня: числа лідгена з LinkedIn стають у «По лідгенах», кнопки порталу лишаються", async (t) => {
  await setup(t);
  await logWork(OLENA, { action: "viewed", contactId: "c9" }, at("2026-12-04T08:00:00Z"));
  await logWork(OLENA, { action: "wrote", channel: "linkedin", contactId: "c9", name: "Gal" }, at("2026-12-04T08:05:00Z"));
  const entries = await workEntries();
  const events = [inboxEvent("acc-b", "t-1", "message.in", "2026-12-04T08:00:00Z", "c1"), inboxEvent("acc-b", "t-1", "message.out", "2026-12-04T09:00:00Z", "c1")];
  const day = leadgenDay(entries, events, { date: "2026-12-04", leaderOf });
  const users = withLeadgenDay(dayActivity(entries, { date: "2026-12-04" }).users, day);
  const row = (user) => users.find((item) => item.user === user).counts;
  assert.deepEqual([row("olena@advantage-agency.co").contacts, row("olena@advantage-agency.co").replied, row("olena@advantage-agency.co").viewed], [1, 0, 1]);
  assert.deepEqual([row(BOHDAN).contacts, row(BOHDAN).replied, row(BOHDAN).viewed], [1, 1, 0], "Богдан писав лише в LinkedIn і все одно має рядок");
  // Продавець бачить лише себе.
  assert.deepEqual(withLeadgenDay(dayActivity(entries, { date: "2026-12-04", user: "olena@advantage-agency.co" }).users, day, { only: "olena@advantage-agency.co" }).map((item) => item.user), ["olena@advantage-agency.co"]);
});
