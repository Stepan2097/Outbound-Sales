import assert from "node:assert/strict";
import test from "node:test";

import { dailyFrom, funnelFrom, kpisFrom, rangeInstants, statsRange, teamFrom, workFunnel, workFunnelFrom } from "../triage/crm-stats.mjs";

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

test("воронка роботи (30.11): одна функція бази для CRM і Outbound — вперше, повторно, відповіли, дзвінок, угода", async () => {
  const asked = [];
  const crm = { rpc: (name, args) => ({ rows: async () => { asked.push([name, args]); return [{ wrote_first: 234, wrote_again: 421, replied: 226, booked_call: 0, deals: 5, won: 0, lost: 0 }]; } }) };
  const steps = await workFunnel({ crm, start: "2026-10-31T23:00:00Z", end: "2026-11-30T22:59:59Z", who: "bohdan" });
  assert.deepEqual(asked, [["get_work_funnel", { p_start: "2026-10-31T23:00:00Z", p_end: "2026-11-30T22:59:59Z", p_user: "bohdan" }]]);
  assert.deepEqual(steps.map((step) => [step.key, step.count, step.rate]), [["wrote_first", 234, null], ["wrote_again", 421, null], ["replied", 226, 54], ["booked_call", 0, 0], ["deal", 5, null]]);
  assert.deepEqual(workFunnelFrom({}).map((step) => step.label), ["Написали вперше", "Написали повторно", "Відповіли", "Дзвінок", "Угода"]);
});
