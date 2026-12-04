import assert from "node:assert/strict";
import test from "node:test";

import { dailyFrom, funnelFrom, kpisFrom, rangeInstants, statsRange, teamFrom, workCohort, workFunnel, workFunnelFrom } from "../triage/crm-stats.mjs";
import { loadMain } from "./app-main-excerpt.mjs";

// «Статистика» як у CRM (23.10): ті самі функції бази, той самий розбір.

test("періоди: тиждень з понеділка, місяць, попередні; свої дати; межі — за Варшавою", () => {
  const now = Date.parse("2026-10-23T10:00:00Z"); // п'ятниця
  assert.deepEqual(statsRange({ preset: "this_week", now }), { from: "2026-10-19", to: "2026-10-25", preset: "this_week" });
  assert.deepEqual(statsRange({ preset: "prev_week", now }), { from: "2026-10-12", to: "2026-10-18", preset: "prev_week" });
  assert.deepEqual(statsRange({ preset: "this_month", now }), { from: "2026-10-01", to: "2026-10-31", preset: "this_month" });
  assert.deepEqual(statsRange({ preset: "prev_month", now }), { from: "2026-09-01", to: "2026-09-30", preset: "prev_month" });
  assert.deepEqual(statsRange({ from: "2026-10-01", to: "2026-10-05", now }), { from: "2026-10-01", to: "2026-10-05", preset: null });
  const { current, previous } = rangeInstants({ from: "2026-10-19", to: "2026-10-25" });
  assert.equal(current.start, "2026-10-18T22:00:00.000Z", "північ у Варшаві (CEST)");
  assert.equal(current.end, "2026-10-25T22:59:59.999Z", "25.10 — перехід на зимовий час");
  assert.equal(Date.parse(previous.end) + 1, Date.parse(current.start));
});

test("воронка й показники — як у CRM", () => {
  const funnel = funnelFrom({ total_contacts: 15, processed_contacts: 12, linkedin_activity_contacts: 8, deal_contacts: 4, won: 1, lost: 0, status_counts: { new: 10, in_progress: 3, responded: 5, booked_call: 2 } });
  const stage = Object.fromEntries(funnel.stages.map((row) => [row.key, row.count]));
  assert.deepEqual(stage, { new: 15, in_progress: 3, linkedin_activity: 8, responded_or_other: 7, booked_call: 2, deal_created: 4, won: 1, lost: 0 });
  assert.equal(funnel.transitions.find((row) => row.to === "responded_or_other").conversionRate, 88);
  const kpis = kpisFrom(funnel, funnelFrom({ total_contacts: 10, processed_contacts: 12, deal_contacts: 2, won: 1 }), 5000, 0);
  assert.deepEqual(kpis.map((row) => [row.key, row.value, row.delta]), [["new", 15, 50], ["processed", 12, 0], ["deals", 4, 100], ["won", 1, 0], ["revenue", 5000, 100], ["winRate", 25, -50]]);
});

test("команда й дні: лише підтверджені люди, найзавантаженіші зверху, новіші дні зверху", () => {
  const people = [{ id: "a", email: "a@x" }, { id: "b", email: "b@x" }];
  const team = teamFrom(people, [{ user_id: "b", weekday_index: 0, linkedin_sent: 5, total: 7 }, { user_id: "b", weekday_index: 1, linkedin_sent: 1, total: 1 }, { user_id: "z", total: 99 }], [{ user_id: "b", channel: "linkedin", sent_people: 4 }]);
  assert.deepEqual(team.map((row) => [row.email, row.linkedin_count, row.total_activities]), [["b@x", 6, 8], ["a@x", 0, 0]]);
  assert.equal(team[0].channels.linkedin.sent_people, 4);
  assert.deepEqual(dailyFrom(people, [{ user_id: "a", day: "2026-10-22", contacts_added: 2 }, { user_id: "a", day: "2026-10-23", sales_activities: 3 }, { user_id: "z", day: "2026-10-23" }]).map((row) => row.day), ["2026-10-23", "2026-10-22"]);
});

/** Tables as arrays; eq/in/gte/lte/notNull filter, the rest pass. */
function fakeDb(tables) {
  return {
    configured: () => true,
    from(table) {
      const filters = [];
      let offset = 0;
      const self = {
        select: () => self, order: () => self, limit: () => self,
        offset: (value) => { offset = value; return self; },
        eq: (column, value) => { filters.push((row) => row[column] === value); return self; },
        in: (column, values) => { filters.push((row) => values.includes(row[column])); return self; },
        gte: (column, value) => { filters.push((row) => row[column] >= value); return self; },
        lt: (column, value) => { filters.push((row) => row[column] < value); return self; },
        notNull: (column) => { filters.push((row) => row[column] != null); return self; },
        async rows() { return offset ? [] : (tables[table] || []).filter((row) => filters.every((keep) => keep(row))); }
      };
      return self;
    }
  };
}

// Тиждень на проді 04.12: написали 13 людям, а відповіли за тиждень 23, бо частина відповіла
// на повідомлення минулих тижнів. Воронка бере лише людей з попереднього кроку.
const WEEK = { start: "2026-11-29T23:00:00.000Z", end: "2026-12-06T22:59:59.999Z" };
const message = (id, contact, direction, at, user = null, type = "linkedin") => ({ id, contact_id: contact, direction, type, created_at: at, user_id: user });
const weekTables = () => ({
  activities: [
    message("a1", "c1", "outgoing", "2026-12-01T09:00:00Z", "bohdan"),
    message("a2", "c1", "outgoing", "2026-12-02T09:00:00Z", "bohdan"),
    message("a3", "c2", "outgoing", "2026-12-01T10:00:00Z", "bohdan"),
    message("a4", "c3", "outgoing", "2026-12-06T22:59:59.999Z", "olena", "email"),
    message("a5", "c9", "outgoing", "2026-11-20T10:00:00Z", "bohdan"),
    message("a6", null, "outgoing", "2026-12-01T10:00:00Z", "bohdan"),
    message("a7", "c7", "outgoing", "2026-12-01T10:00:00Z", "bohdan", "note"),
    message("b1", "c1", "incoming", "2026-12-03T09:00:00Z"),
    message("b2", "c9", "incoming", "2026-12-03T09:00:00Z"),
    message("b3", "c8", "incoming", "2026-12-03T10:00:00Z")
  ],
  contact_status_history: [
    { id: "h1", contact_id: "c2", new_status: "responded", changed_at: "2026-12-04T09:00:00Z" },
    { id: "h2", contact_id: "c1", new_status: "booked_call", changed_at: "2026-12-04T10:00:00Z" },
    { id: "h3", contact_id: "c9", new_status: "booked_call", changed_at: "2026-12-04T10:00:00Z" },
    { id: "h4", contact_id: "c3", new_status: "qualified", changed_at: "2026-12-04T10:00:00Z" },
    { id: "h5", contact_id: "c3", new_status: "responded", changed_at: "2026-11-20T10:00:00Z" }
  ],
  deals: [
    { id: "d1", stage: "proposal", created_at: "2026-12-05T09:00:00Z" },
    { id: "d2", stage: "proposal", created_at: "2026-12-05T10:00:00Z" },
    { id: "d3", stage: "meeting", created_at: "2026-12-05T11:00:00Z" }
  ],
  deal_contacts: [{ deal_id: "d1", contact_id: "c1" }, { deal_id: "d2", contact_id: "c9" }, { deal_id: "d3", contact_id: "c2" }]
});

test("воронка роботи: кожен крок це люди з попереднього, тож наступний не буває більшим", async () => {
  // Написали c1, c2, c3; з них відповіли c1 і c2 (c9 і c8 відповіли на давнє); дзвінок c1 і c2
  // (c2 угодою на стадії meeting; c9 поза воронкою); угода d1 з c1 (d2 з c9 поза воронкою).
  assert.deepEqual(await workCohort({ crm: fakeDb(weekTables()), ...WEEK }), { written: 3, replied: 2, booked_call: 2, deal: 1 });
  // Один лідген: лише ті, кому писав він; статус їм міг поставити будь-хто.
  assert.deepEqual(await workCohort({ crm: fakeDb(weekTables()), ...WEEK, who: "olena" }), { written: 1, replied: 0, booked_call: 0, deal: 0 });
  assert.deepEqual(await workCohort({ crm: fakeDb(weekTables()), ...WEEK, who: "bohdan" }), { written: 2, replied: 2, booked_call: 2, deal: 1 });
});

test("кроки воронки: «Написали» з двох частин, число періоду з бази CRM поруч, відсоток від попереднього кроку", () => {
  const steps = workFunnelFrom({ wrote_first: 9, wrote_again: 4, replied: 23, booked_call: 2, deal: 1 }, { written: 13, replied: 11, booked_call: 1, deal: 0 });
  assert.deepEqual(steps.map((step) => [step.key, step.count, step.total, step.rate]),
    [["written", 13, 13, null], ["replied", 11, 23, 85], ["booked_call", 1, 2, 9], ["deal", 0, 1, 0]]);
  assert.deepEqual(steps[0].parts.map((part) => [part.key, part.count]), [["wrote_first", 9], ["wrote_again", 4]]);
  assert.deepEqual(steps.map((step) => step.label), ["Написали", "Відповіли", "Дзвінок", "Угода"]);
  // Два читання розійшлись (людина відповіла між ними): крок усе одно не більший за попередній.
  for (const cohort of [{ replied: 20, booked_call: 30, deal: 40 }, { replied: 0, booked_call: 5, deal: 9 }, {}]) {
    const counts = workFunnelFrom({ wrote_first: 9, wrote_again: 4, replied: 23, booked_call: 2, deal: 1 }, cohort).map((step) => step.count);
    for (let at = 1; at < counts.length; at += 1) assert.ok(counts[at] <= counts[at - 1], `${JSON.stringify(cohort)}: ${counts}`);
  }
  assert.deepEqual(workFunnelFrom({}).map((step) => [step.count, step.rate]), [[0, null], [0, null], [0, null], [0, null]], "порожній період без відсотків");
});

test("воронка роботи (30.11): числа періоду з тієї самої функції бази, що в CRM", async () => {
  const asked = [];
  const crm = { ...fakeDb(weekTables()), rpc: (name, args) => ({ rows: async () => { asked.push([name, args]); return [{ wrote_first: 2, wrote_again: 1, replied: 5, booked_call: 3, deals: 2, won: 0, lost: 0 }]; } }) };
  const steps = await workFunnel({ crm, ...WEEK, who: null });
  assert.deepEqual(asked, [["get_work_funnel", { p_start: WEEK.start, p_end: WEEK.end, p_user: null }]]);
  assert.deepEqual(steps.map((step) => [step.key, step.count, step.total, step.rate]),
    [["written", 3, 3, null], ["replied", 2, 5, 67], ["booked_call", 2, 3, 100], ["deal", 1, 2, 50]]);
});

test("порівняння з попереднім періодом: поруч саме число, після нуля без відсотка, великий стрибок «у N разів»", () => {
  const number = (value) => String(value);
  const money = (value) => `$${value}`;
  const uaPlural = (count, one, few, many) => (count % 10 === 1 && count % 100 !== 11 ? one : count % 10 >= 2 && count % 10 <= 4 && (count % 100 < 10 || count % 100 >= 20) ? few : many);
  const kpiDelta = loadMain(["kpiValue", "kpiDelta"], { number, money, uaPlural }).get("kpiDelta");
  // Прод 04.12: 72 контакти попереднього тижня і 1 038 цього давали «+1342%».
  assert.deepEqual({ ...kpiDelta({ value: 1038, previous: 72, delta: 1342 }) }, { tone: "is-up", text: "у 14 разів більше, було 72" });
  assert.deepEqual({ ...kpiDelta({ value: 9, previous: 3, delta: 200 }) }, { tone: "is-up", text: "у 3 рази більше, було 3" });
  assert.deepEqual({ ...kpiDelta({ value: 15, previous: 10, delta: 50 }) }, { tone: "is-up", text: "+50% до попереднього періоду, було 10" });
  assert.deepEqual({ ...kpiDelta({ value: 5, previous: 10, delta: -50 }) }, { tone: "is-down", text: "-50% до попереднього періоду, було 10" });
  assert.deepEqual({ ...kpiDelta({ value: 4, previous: 0, delta: 100 }) }, { tone: "is-up", text: "у попередньому періоді 0" });
  assert.deepEqual({ ...kpiDelta({ value: 0, previous: 0, delta: 0 }) }, { tone: "", text: "як у попередньому періоді (0)" });
  assert.deepEqual({ ...kpiDelta({ value: 5000, previous: 2500, delta: 100, money: true }) }, { tone: "is-up", text: "+100% до попереднього періоду, було $2500" });
  const kpis = kpisFrom(funnelFrom({ total_contacts: 1038 }), funnelFrom({ total_contacts: 72 }), 0, 0);
  assert.deepEqual([kpis[0].value, kpis[0].previous], [1038, 72], "сервер віддає й попереднє значення");
});
