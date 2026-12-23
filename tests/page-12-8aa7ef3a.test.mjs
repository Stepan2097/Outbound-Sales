import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

import { segmentedHtml } from "../app/controls.js";
import { pathTracks } from "../app/screens/work-path.js";
import { declaration, mainSource } from "./app-main-excerpt.mjs";

/**
 * 22.12.2026, таск 8aa7ef3a, «Звіт команди»: зведення й журнал малюються окремо, каркас стоїть
 * одразу з «—», бачене показується одразу, а під вибраною датою не стоять цифри іншої дати чи людини.
 */

const screen = readFileSync(new URL("../app/screens/work.js", import.meta.url), "utf8");
const css = readFileSync(new URL("../app/styles/work.css", import.meta.url), "utf8");
const settle = async () => { for (let round = 0; round < 5; round += 1) await new Promise((resolve) => setImmediate(resolve)); };
const TODAY = new Date().toLocaleDateString("en-CA", { timeZone: "Europe/Kyiv" });
const shift = (date, days) => new Date(Date.parse(`${date}T12:00:00Z`) + days * 86400000).toISOString().slice(0, 10);
const YESTERDAY = shift(TODAY, -1);

/** Увесь екран у пісочниці: справжній код work.js, підроблені лише мережа, сховище й сторінка. */
function page({ role = "admin", saved = {} } = {}) {
  const asked = [];
  const out = { html: "", asked, saved };
  const root = { contains: () => true, querySelector: () => null };
  const context = vm.createContext({
    URLSearchParams, CSS: { escape: String }, setInterval: () => 0, clearInterval() {}, segmentedHtml, pathTracks,
    localStorage: { getItem: () => null, setItem() {} },
    document: { getElementById: (id) => (id === "workRoot" ? root : null), querySelector: () => null, addEventListener: (type, hook) => { out[type] = hook; } },
    api: (path) => new Promise((resolve, reject) => { asked.push({ path, resolve: (value) => { saved[path] = value; resolve(value); }, reject }); }),
    recallRead: (path) => saved[path], rememberRead: (path, value) => { saved[path] = value; }, onCacheReset() {},
    authState: { user: { role, email: "boss@x.co" } }, escapeAttr: String, escapeHtml: String, refreshIcons() {},
    onScreen: (view, hooks) => { out.hooks = hooks; }, patchHtml: (target, html) => { out.html = html; }
  });
  const code = screen.replace(/^import .*;\n/gm, "").replace(/^export /gm, "");
  vm.runInContext(`${declaration(mainSource(), "answerTurn")}\n${code}`, context, { filename: "work.js" });
  out.run = (text) => vm.runInContext(text, context);
  out.take = (part) => { const at = asked.findIndex((row) => row.path.startsWith(`/api/work/${part}`)); return asked.splice(at, 1)[0]; };
  return out;
}

const report = (date, written, more = {}) => ({ period: "day", from: date, to: date, prevFrom: shift(date, -7), prevTo: shift(date, -7), today: TODAY, admin: true, total: { written, replied: 1, qualified: 0, calls: 0, slow: 0, responseMedianMinutes: 5 }, previous: {}, rows: [{ key: "anna@x.co", name: "Анна", written }], days: [], ...more });
const person = (key, name, more = {}) => ({ key, name, users: ["anna@x.co"], actions: [{ action: "wrote", channel: "linkedin", at: `${TODAY}T08:00:00Z`, user: "anna@x.co" }], ...more });
const day = (date, contacts, more = {}) => ({ date, today: TODAY, user: "all", admin: true, viewer: "boss@x.co", users: [{ user: "anna@x.co", name: "Анна" }], days: [{ date, contacts: 77 }], total: {}, contacts, ...more });
const summary = (html) => html.slice(html.indexOf("work-summary"), html.indexOf("work-journal"));

test("каркас стоїть одразу з «—»; зведення й журнал малюються, щойно прийшов кожен", async () => {
  const app = page();
  app.hooks.open();
  assert.equal((app.html.match(/class="work-stat"/g) || []).length, 6);
  assert.equal((app.html.match(/<b>—<\/b><span>/g) || []).length, 6, "ні нулів, ні порожнього");
  assert.equal((app.html.match(/data-work-day=/g) || []).length, 15);
  assert.doesNotMatch(app.html, /work-body/, "порожній журнал не стоїть під таблицею, яка його виштовхне");
  app.take("report").resolve(report(TODAY, 41)); await settle();
  assert.match(app.html, /<b>41<\/b>/, "зведення не чекає журналу");
  assert.match(app.html, /Читаю журнал…/);
  assert.match(app.html, /Усі <b>—<\/b>/);
  app.take("day").resolve(day(TODAY, [person("id:1", "Іван")])); await settle();
  assert.match(app.html, /data-key="id:1" data-work-open="id:1"/);
  assert.doesNotMatch(app.html, /Читаю журнал…/);
});

test("журнал прийшов першим — видно його; збій зведення не ховає журнал, а збій журналу — зведення", async () => {
  const app = page();
  app.hooks.open();
  app.take("day").resolve(day(TODAY, [person("id:1", "Іван")])); await settle();
  assert.match(app.html, /Іван/);
  app.take("report").reject(new Error("впало")); await settle();
  assert.match(app.html, /Зведення не прочиталось: впало <button type="button" data-work="reload">Повторити/);
  assert.match(app.html, /Іван/);
  void app.run("load({ quiet: true })");
  app.take("report").resolve(report(TODAY, 41)); app.take("day").reject(new Error("нема")); await settle();
  assert.match(app.html, /<b>41<\/b>/);
  assert.match(app.html, /Журнал дня не оновився: нема/);
  assert.match(app.html, /Іван/, "помилка не стирає показане");
});

test("інша дата: цифри попередньої не стоять ні в зведенні, ні в журналі, поки не прийде своя", async () => {
  const app = page();
  app.hooks.open();
  app.take("report").resolve(report(TODAY, 41)); app.take("day").resolve(day(TODAY, [person("id:1", "Іван")])); await settle();
  app.run(`pickDate("${YESTERDAY}")`);
  assert.match(app.html, /<h2 class="work-title">Вчора/);
  assert.doesNotMatch(app.html, /<b>41<\/b>|Іван/);
  assert.match(app.html, /<b>77<\/b>/, "смуга днів: число підписане своєю датою, тож лишається");
  app.take("day").resolve(day(YESTERDAY, [person("id:2", "Олег")])); await settle();
  assert.match(app.html, /Олег/);
  assert.doesNotMatch(summary(app.html), /<b>\d+<\/b>/, "зведення ще не прийшло");
  app.take("report").resolve(report(YESTERDAY, 12)); await settle();
  assert.match(summary(app.html), /<b>12<\/b>/);
  // Назад на сьогодні: бачене — одразу, ще до відповіді.
  app.run(`pickDate("${TODAY}")`);
  assert.match(app.html, /<b>41<\/b>/);
  assert.match(app.html, /Іван/);
  assert.doesNotMatch(app.html, /Олег/);
});

test("інша людина: зведення команди лишається, журнал і смуга днів попередньої зникають", async () => {
  const app = page();
  app.hooks.open();
  app.take("report").resolve(report(TODAY, 41)); app.take("day").resolve(day(TODAY, [person("id:1", "Іван")])); await settle();
  app.run('pickUser("anna@x.co")');
  assert.match(summary(app.html), /<b>41<\/b>/);
  assert.doesNotMatch(app.html, /Іван|<b>77<\/b>/);
  assert.match(app.take("day").path, /user=anna/);
  assert.match(app.html, /<option value="anna@x.co" selected>Анна/);
  app.run('pickUser("all")');
  assert.match(app.html, /Іван/);
  assert.doesNotMatch(app.take("day").path, /user=/, "вибір за замовчуванням адреси не міняє");
});

test("збережене вчора «сьогодні» вранці не показується; адреса після відповіді та сама", async () => {
  const app = page({ saved: { "/api/work/report?period=day": report(YESTERDAY, 99), "/api/work/day?": day(YESTERDAY, [person("id:9", "Учорашній")]) } });
  app.hooks.open();
  assert.match(app.html, /<h2 class="work-title">Сьогодні/);
  assert.doesNotMatch(app.html, /<b>99<\/b>|Учорашній/);
  const paths = app.asked.map((row) => row.path);
  app.take("report").resolve(report(TODAY, 3)); app.take("day").resolve(day(TODAY, [])); await settle();
  app.hooks.fresh();
  assert.deepEqual(app.asked.map((row) => row.path), paths);
  assert.match(app.html, /<b>3<\/b>/, "свіже перечитується, показане лишається");
});

test("повторне читання, поки перше в дорозі, не йде в мережу вдруге", () => {
  const app = page();
  app.hooks.open();
  app.hooks.fresh();
  assert.equal(app.asked.length, 2);
});

test("вибір людини — біля журналу, не над зведенням; лідген його не має", async () => {
  const app = page();
  app.hooks.open();
  app.take("report").resolve(report(TODAY, 41)); await settle();
  assert.ok(app.html.indexOf('id="workUser"') > app.html.indexOf('<h3 class="work-subtitle">Журнал дня</h3>'));
  assert.ok(app.html.indexOf('id="workUser"') < app.html.indexOf('class="work-body"'));
  const own = page({ role: "seller" });
  own.hooks.open();
  assert.doesNotMatch(own.html, /id="workUser"|work-team/);
});

test("картка: ім'я одразу з рядка, «Відкрити розмову LinkedIn» веде в останню розмову цієї людини", async () => {
  const app = page();
  app.hooks.open();
  app.take("report").resolve(report(TODAY, 41)); app.take("day").resolve(day(TODAY, [person("id:1", "Іван"), person("id:2", "Олег")])); await settle();
  void app.run('openDialog("id:1")');
  const card = () => app.html.slice(app.html.indexOf("<aside"));
  assert.match(card(), /data-key="id:1"[\s\S]*Назад до списку[\s\S]*<h3>Іван<\/h3>[\s\S]*disabled[\s\S]*Читаю розмову…/);
  const first = app.take("contact");
  void app.run('openDialog("id:2")');
  first.reject(new Error("пізно")); await settle();
  assert.match(card(), /<h3>Олег<\/h3>/, "помилка попередньої людини не лягає на цю");
  app.take("contact").resolve({ contact: { name: "Олег" }, emails: [], work: [] }); await settle();
  const history = app.asked.splice(0, 1)[0];
  assert.match(history.path, /warmup\/history\?crmContactId=2/);
  const message = (at, threadKey, matchedBy) => ({ kind: "message", at, direction: "in", body: "x", accountId: "acc", threadKey, matchedBy });
  history.resolve({ entries: [message("2026-12-03", "namesake", "name_or_slug"), message("2026-12-02", "last", "contact_id"), message("2026-12-01", "old", "contact_id")] }); await settle();
  assert.match(card(), /data-work-write="acc" data-work-thread="last"/);
});

test("телефон: картка людини поверх списку, порожня не займає місця, «Назад» видно лише там", () => {
  const narrow = css.slice(css.indexOf("@media (max-width: 960px)"));
  assert.match(narrow, /\.work-dialog \{\n    position: fixed;\n    inset: 0;/);
  assert.match(narrow, /\.work-dialog\.is-empty \{\n    display: none;/);
  assert.match(narrow, /\.work-back \{\n    display: inline-flex;/);
  assert.match(css.slice(0, css.indexOf("@media (max-width: 960px)")), /\.work-back \{\n  display: none;/);
  assert.match(screen, /if \(action === "close"\) closeDialog\(\);/);
});
