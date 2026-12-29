import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";

import { periodReport } from "../triage/team-report.mjs";
import { datedEvents, dayRecords, resultRecords } from "../triage/sales-records.mjs";
import { recordsDue, recordsWindow, sendSalesRecords } from "../triage/sales-records-sync.mjs";
import { stand } from "./first-messages-stand.mjs";

/** Робота сейлзів у Base (таск 64589a04). Люди, компанії й розмови вигадані. */

const BOGDAN = "b@agency.co";
const message = (type, thread, raw, read, position = 0, account = "acc1") => ({ id: `${account}-${thread}-${read}-${position}`, type: `message.${type}`, account_id: account, created_at: read, meta: { threadKey: thread, sentAtRaw: raw, sentAtGiven: false, sentAtIso: false, sentAt: read, position, body: "hello" } });
const facts = (events, extra = {}) => ({ events, leadgens: { acc1: "u-b", acc2: "u-b" }, people: new Map([["u-b", BOGDAN]]), entries: [], journal: [], ...extra });
const week = { from: "2026-12-21", to: "2026-12-25", now: new Date("2026-12-25T20:00:00Z") };

test("доганяння старих розмов не стає роботою дня: звіт бачить день читання, запис день LinkedIn", () => {
  const read = "2026-12-22T09:00:00Z";
  const old = Array.from({ length: 30 }, (_, n) => message("out", `old${n}`, "12 лист.", read, 0, "acc2"));
  const events = [...old, message("out", "t1", "Сьогодні", read), message("out", "t1", "10:40", read, 1), message("in", "t1", "10:55", read, 2), message("out", "t2", "понеділок", read)];
  const report = periodReport({ ...facts(events), calls: [], qualified: [] }, { from: "2026-12-22", to: "2026-12-22", now: week.now });
  assert.equal(report.rows[0].written, 32, "звіт рахує все прочитане того дня");
  const { records, undated } = dayRecords(facts(events), week);
  assert.deepEqual(records.map((row) => [row.day, row.written, row.replied, row.title]), [
    ["2026-12-21", 1, 0, "Лідген, 21.12: 1 розмова, 0 відповідей"],
    ["2026-12-22", 1, 1, "Лідген, 22.12: 1 розмова, 1 відповідь"]
  ]);
  assert.equal(undated, 0);
});

test("усі дати точні: числа ті самі, що у «Звіті команди»", () => {
  const events = ["t1", "t2", "t3"].map((thread) => message("out", thread, "Сьогодні", "2026-12-23T10:00:00Z")).concat(message("in", "t2", "Сьогодні", "2026-12-23T12:00:00Z"));
  const [row] = periodReport({ ...facts(events), calls: [], qualified: [] }, { from: "2026-12-23", to: "2026-12-23", now: week.now }).rows;
  const [record] = dayRecords(facts(events), week).records;
  assert.deepEqual([record.written, record.replied], [row.written, row.replied]);
});

test("немає точної дати: не рахуємо, а називаємо", () => {
  const { dated, undated } = datedEvents([
    message("out", "a", null, "2026-12-22T09:00:00Z"),
    message("out", "b", "14:31", "2026-12-22T09:00:00Z"),
    message("out", "c", "Сьогодні", "2026-12-21T09:00:00Z"), message("out", "c", "14:31", "2026-12-23T09:00:00Z")
  ]);
  assert.equal(dated.length, 1, "годинник із іншого читання міг належати будь-якому дню між ними");
  assert.equal(undated.length, 3);
  assert.equal(dayRecords(facts([message("out", "a", null, "2026-12-22T09:00:00Z")]), week).undated, 1);
});

test("день без власних повідомлень запису не дає; чужий акаунт і розсилка теж", () => {
  assert.deepEqual(dayRecords(facts([message("in", "t", "Сьогодні", "2026-12-22T09:00:00Z")]), week).records, []);
  assert.deepEqual(dayRecords(facts([message("out", "t", "Сьогодні", "2026-12-22T09:00:00Z", 0, "acc-free")]), week).records, []);
  assert.deepEqual(dayRecords(facts([], { journal: [{ type: "message.sent", at: "2026-12-22T09:00:00Z", contact: "a@x.co" }] }), week).records, []);
});

const set = (contact, status, at, by = "u-b") => ({ id: `${contact}-${status}-${at}`, contact_id: contact, new_status: status, changed_at: at, changed_by: by });
const results = (history, extra = {}) => resultRecords({ history, people: new Map([["u-b", BOGDAN], ["u-l", "l@agency.co"]]), companies: new Map([["c1", "Acme"]]), contactUrl: (id) => `https://crm/contacts/${id}`, ...extra }, { since: "2026-12-01", to: "2026-12-28" });

test("кваліфікований, дзвінок і угода: по одному запису тому, хто поставив; у назві компанія, всередині картка", () => {
  const { records } = results([set("c1", "qualified", "2026-12-10T10:00:00Z"), set("c1", "booked_call", "2026-12-11T10:00:00Z", "u-l"), set("c1", "not_interested", "2026-12-20T10:00:00Z")], { deals: [{ id: "d1", owner_id: "u-b", created_at: "2026-12-11T10:00:01Z", contactId: "c1" }] });
  assert.deepEqual(records.map((row) => [row.key, row.person, row.day, row.title]), [
    ["qualified:c1", BOGDAN, "2026-12-10", "Кваліфікований лід: Acme"],
    ["booked_call:c1", "l@agency.co", "2026-12-11", "Дзвінок призначено: Acme"],
    ["deal:d1", BOGDAN, "2026-12-11", "Угоду створено: Acme"]
  ]);
  assert.equal(records[0].body, "Картка в CRM: https://crm/contacts/c1");
});

test("скасування прибирає запис, повторне встановлення не дублює", () => {
  const on = set("c1", "booked_call", "2026-12-10T10:00:00Z");
  const off = set("c1", "in_progress", "2026-12-11T10:00:00Z");
  assert.equal(results([on, off]).records.length, 0);
  const again = results([on, off, set("c1", "booked_call", "2026-12-12T10:00:00Z")]).records;
  assert.deepEqual(again.map((row) => row.day), ["2026-12-12"]);
  assert.deepEqual(results([on, set("c1", "booked_call", "2026-12-12T10:00:00Z")]).records.map((row) => row.day), ["2026-12-10"], "двічі поставлений той самий");
});

test("лід замовк, відписав, і система поставила «Відповів»: дзвінок лишається", () => {
  const history = [set("c1", "qualified", "2026-12-09T10:00:00Z"), set("c1", "booked_call", "2026-12-10T10:00:00Z"), set("c1", "no_response", "2026-12-15T10:00:00Z"), set("c1", "responded", "2026-12-20T10:00:00Z"), set("c1", "in_progress", "2026-12-21T10:00:00Z")];
  assert.deepEqual(results(history).records.map((row) => row.key), ["qualified:c1", "booked_call:c1"]);
  assert.deepEqual(results([...history.slice(0, 2), set("c1", "responded", "2026-12-11T10:00:00Z")]).records, [], "крок назад прямо з дзвінка скасовує");
});

test("CRM створила ту саму угоду двічі: запис один; інша людина й інший день лишаються", () => {
  const deal = (id, at, contactId) => ({ id, owner_id: "u-b", created_at: at, contactId });
  const { records } = results([], { deals: [deal("d2", "2026-12-15T17:15:49Z", "c1"), deal("d1", "2026-12-15T17:15:47Z", "c1"), deal("d3", "2026-12-15T17:16:00Z", "c2"), deal("d4", "2026-12-18T10:00:00Z", "c1")] });
  assert.deepEqual(records.map((row) => row.key), ["deal:d1", "deal:d3", "deal:d4"]);
});

test("перенесення бази й статуси без автора роботою не рахуються", () => {
  const moved = Array.from({ length: 30 }, (_, n) => set(`m${n}`, "qualified", `2026-12-08T10:00:${String(n).padStart(2, "0")}Z`));
  const { records, skipped } = results([...moved, set("c1", "qualified", "2026-12-09T10:00:00Z", null)]);
  assert.deepEqual([records.length, skipped], [0, { imported: 30, noAuthor: 1 }]);
});

test("вікно й година запуску", () => {
  assert.deepEqual(recordsWindow({ since: "2026-12-26", now: new Date("2026-12-28T20:00:00Z") }), { dayFrom: "2026-12-26", resultFrom: "2026-12-26", to: "2026-12-28" });
  assert.equal(recordsWindow({ since: "2026-01-01", now: new Date("2026-12-28T20:00:00Z") }).dayFrom, "2026-12-22");
  assert.equal(recordsDue(new Date("2026-12-28T18:59:00Z")), false);
  assert.equal(recordsDue(new Date("2026-12-28T19:01:00Z")), true, "21:01 у Києві");
  assert.equal(recordsDue(new Date("2026-12-28T19:01:00Z"), "2026-12-28"), false, "раз на день");
});

test("Base відмовила: помилка, а не тихий успіх", async () => {
  const plan = { dayFrom: "2026-12-22", resultFrom: "2026-12-01", to: "2026-12-28", records: [] };
  await assert.rejects(sendSalesRecords({ url: "http://x", token: "t", plan, fetch: async () => new Response(JSON.stringify({ error: "Немає або хибний ключ" }), { status: 401 }) }), /хибний ключ/);
});

const today = () => new Date().toISOString();
const rowsFor = () => ({
  wl_accounts: [], wl_runs: [], wl_outreach: [],
  wl_events: [message("out", "t1", "Сьогодні", today()), message("out", "t2", "Сьогодні", today())],
  profiles: [{ id: "u-b", email: BOGDAN }],
  contacts: [{ id: "c1", company: "Acme" }],
  contact_status_history: [set("c1", "booked_call", today())],
  deals: [], deal_contacts: []
});
const stateWith = (more = {}) => ({ version: 1, users: [{ id: "dev-user", email: "developer@localhost", name: "Local Tester", role: "admin", status: "active", createdAt: today() }], accountLeadgens: { acc1: "u-b" }, ...more });

test("сервер: вимкнено за замовчуванням, перелік видно, без ключа не вмикається; з ключем один перемикач", async () => {
  const sent = [];
  const base = createServer(async (request, response) => { sent.push(request.url); response.end("{}"); });
  await new Promise((resolve) => base.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${base.address().port}/api/sales-records`;
  const bare = await stand({ rows: rowsFor(), state: stateWith(), env: { BASE_RECORDS_TOKEN: "", BASE_RECORDS_URL: url } });
  try {
    const { status, body } = await bare.call("/api/work/base-records");
    assert.equal(status, 200);
    assert.deepEqual([body.enabled, body.configured, body.records.map((row) => row.kind)], [false, false, ["day", "booked_call"]]);
    assert.equal((await bare.call("/api/work/base-records", { enabled: true })).status, 409);
  } finally { await bare.close(); }
  const keyed = await stand({ rows: rowsFor(), state: stateWith(), env: { BASE_RECORDS_TOKEN: "test-key", BASE_RECORDS_URL: url } });
  try {
    assert.equal((await keyed.call("/api/work/base-records", { enabled: true })).body.enabled, true);
    assert.equal((await keyed.call("/api/work/base-records", { enabled: false })).body.enabled, false);
    assert.equal((await keyed.call("/api/work/base-records", { enabled: "так" })).status, 400);
    keyed.refuse.contact_status_history = 500;
    assert.equal((await keyed.call("/api/work/base-records")).status, 502, "неповний перелік не складається");
  } finally { await keyed.close(); base.close(); }
  assert.deepEqual(sent, [], "сам перегляд і перемикання в Base нічого не шлють");
});
