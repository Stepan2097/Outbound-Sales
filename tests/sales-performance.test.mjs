import test from "node:test";
import assert from "node:assert/strict";
import * as sales from "../triage/sales.mjs";
import { salesRequest } from "../triage/sales-api.mjs";

const target = { min: 2500, target: 5000, bonus: 100 };

test("суми з таска: стан, скільки бракує", () => {
  const seen = [0, 1400, 2499, 2500, 3600, 5000, 6500].map((sum) => { const stand = sales.standing({ confirmed: sum, counted: 1 }, target); return [sum, stand.state, stand.toMin, stand.toTarget]; });
  assert.deepEqual(seen, [[0, "below", 2500, 5000], [1400, "below", 1100, 3600], [2499, "below", 1, 2501], [2500, "min", 0, 2500], [3600, "min", 0, 1400], [5000, "hit", 0, 0], [6500, "hit", 0, 0]]);
});

test("вівторкові сповіщення: перший вівторок пропущено, далі щотижня, для будь-якого початку місяця", () => {
  for (let index = 0; index < 28; index += 1) {
    const month = sales.addMonths("2027-01", index);
    const first = `${month}-01`;
    const weekday = (new Date(`${first}T12:00:00Z`).getUTCDay() + 6) % 7;
    const tuesdays = Array.from({ length: sales.daysIn(month) }, (_, day) => sales.addDays(first, day)).filter((day) => new Date(`${day}T12:00:00Z`).getUTCDay() === 2);
    for (const day of tuesdays) {
      const monday = sales.addDays(day, -1);
      assert.equal(sales.isNoticeTuesday(day), monday > first, `${day}, місяць почався днем ${weekday}`);
    }
  }
});

test("09:00 за Варшавою до і після переведення годинника", () => {
  for (const [early, due] of [["2027-03-23T07:59:00Z", "2027-03-23T08:00:00Z"], ["2027-03-30T06:59:00Z", "2027-03-30T07:00:00Z"], ["2027-10-26T06:59:00Z", "2027-10-26T07:00:00Z"], ["2027-11-09T07:59:00Z", "2027-11-09T08:00:00Z"]]) {
    assert.ok(!sales.noticeDue(new Date(early)), early);
    assert.ok(sales.noticeDue(new Date(due)), due);
  }
});

test("без права: жоден запит не йде в базу", async () => {
  const crm = new Proxy({}, { get() { throw new Error("запит у базу"); } });
  const ask = (viewer, method, path) => salesRequest({ crm, viewer, method, path, body: {}, query: new URLSearchParams(), names: new Map(), now: new Date("2027-01-20T11:00:00Z") });
  assert.equal((await ask({ id: "", email: "x@stand.test", admin: false }, "GET", "month")).status, 403);
  for (const path of ["payments/decide", "refunds", "targets"]) assert.equal((await ask({ id: "a", email: "a@stand.test", admin: false }, "POST", path)).status, 403, path);
});
