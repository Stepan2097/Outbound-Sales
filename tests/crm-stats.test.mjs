import assert from "node:assert/strict";
import test from "node:test";

import { dailyFrom, funnelFrom, kpisFrom, rangeInstants, statsRange, teamFrom, workFunnel, workFunnelFrom } from "../triage/crm-stats.mjs";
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

// Тиждень на проді 04.12: написали 13 людям, а відповіли за тиждень 25, бо частина відповіла
// на повідомлення минулих тижнів. Воронка бере лише людей з попереднього кроку, і рахує це
// сама функція бази get_work_funnel (таск a93620aa): і CRM, і Outbound читають її.
const WEEK = { start: "2026-11-29T23:00:00.000Z", end: "2026-12-06T22:59:59.999Z" };

test("кроки воронки: «Написали» з двох частин, число періоду поруч, відсоток від попереднього кроку", () => {
  const week = { wrote_first: 9, wrote_again: 4, replied: 11, booked_call: 1, deal: 0, replied_total: 25, booked_call_total: 2, deals: 1, won: 0, lost: 0 };
  const steps = workFunnelFrom(week);
  assert.deepEqual(steps.map((step) => [step.key, step.count, step.total, step.rate]),
    [["written", 13, 13, null], ["replied", 11, 25, 85], ["booked_call", 1, 2, 9], ["deal", 0, 1, 0]]);
  assert.deepEqual(steps[0].parts.map((part) => [part.key, part.count]), [["wrote_first", 9], ["wrote_again", 4]]);
  assert.deepEqual(steps.map((step) => step.label), ["Написали", "Відповіли", "Дзвінок", "Угода"]);
  // Кілька угод з однією людиною, або база відповіла числами, що не складаються: крок усе одно
  // не більший за попередній.
  for (const odd of [{ replied: 20, booked_call: 30, deal: 40 }, { replied: 0, booked_call: 5, deal: 9 }, { replied: 11, booked_call: 1, deal: 3 }]) {
    const counts = workFunnelFrom({ ...week, ...odd }).map((step) => step.count);
    for (let at = 1; at < counts.length; at += 1) assert.ok(counts[at] <= counts[at - 1], `${JSON.stringify(odd)}: ${counts}`);
  }
  assert.deepEqual(workFunnelFrom({}).map((step) => [step.count, step.total, step.rate]), [[0, 0, null], [0, 0, null], [0, 0, null], [0, 0, null]], "порожній період без відсотків");
});

test("воронка роботи: і кроки, і числа періоду з тієї самої функції бази, що в CRM; власного підрахунку немає", async () => {
  const asked = [];
  const crm = {
    from(table) { throw new Error(`воронка не має читати таблицю ${table}: кроки рахує база`); },
    rpc: (name, args) => ({ rows: async () => { asked.push([name, args]); return [{ wrote_first: 2, wrote_again: 1, replied: 2, booked_call: 2, deal: 1, replied_total: 5, booked_call_total: 3, deals: 2, won: 0, lost: 0 }]; } })
  };
  const steps = await workFunnel({ crm, ...WEEK, who: null });
  assert.deepEqual(asked, [["get_work_funnel", { p_start: WEEK.start, p_end: WEEK.end, p_user: null }]]);
  assert.deepEqual(steps.map((step) => [step.key, step.count, step.total, step.rate]),
    [["written", 3, 3, null], ["replied", 2, 5, 67], ["booked_call", 2, 3, 100], ["deal", 1, 2, 50]]);
  // Один лідген: той самий виклик з його id; база сама йде за людьми, яким писав він.
  await workFunnel({ crm, ...WEEK, who: "bohdan" });
  assert.deepEqual(asked[1], ["get_work_funnel", { p_start: WEEK.start, p_end: WEEK.end, p_user: "bohdan" }]);
  // Функція може прийти загорнутою в ім'я (PostgREST для jsonb): читаємо так само.
  const wrapped = { rpc: () => ({ rows: async () => [{ get_work_funnel: { wrote_first: 1, wrote_again: 0, replied: 1, booked_call: 0, deal: 0, replied_total: 4, booked_call_total: 0, deals: 0 } }] }) };
  assert.deepEqual((await workFunnel({ crm: wrapped, ...WEEK })).map((step) => [step.count, step.total]), [[1, 1], [1, 4], [0, 0], [0, 0]]);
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
