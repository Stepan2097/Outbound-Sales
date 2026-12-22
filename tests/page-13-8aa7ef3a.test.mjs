import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

// Сторінка «Статистика продажів» (таск 8aa7ef3a): каркас із «—», бачений період одразу, запізніла
// відповідь не лягає під інший вибір, помилка не стирає цифр. Виконується весь модуль екрана;
// підроблені лише сторінка й мережа (patchHtml у справжньому браузері перевіряє patch-html.test.mjs).

const SOURCE = readFileSync(new URL("../app/screens/stats.js", import.meta.url), "utf8")
  .replace(/^import \{[^}]*\} from "[^"]+";\n/gm, "").replace(/^export /gm, "");
const CONTROLS = readFileSync(new URL("../app/controls.js", import.meta.url), "utf8").replace(/^export /gm, "");

function screen({ role = "admin" } = {}) {
  const asked = [];
  const on = {};
  const page = { html: "", addEventListener: (type, run) => { on[type] = run; } };
  let hooks;
  let reset;
  const context = vm.createContext({
    URLSearchParams, Intl, Date, console,
    FormData: class { constructor(form) { this.form = form; } entries() { return Object.entries(this.form.values); } },
    window: { addEventListener() {} },
    document: { getElementById: (id) => (id === "statsRoot" ? page : null), createElement: () => ({ style: {} }), body: { append() {} } },
    authState: { user: { role } },
    answerTurn: () => { let current = 0; return { next: () => (current += 1), is: (mine) => mine === current }; },
    api: (path, options) => new Promise((resolve, reject) => asked.push({ path, options, resolve, reject })),
    escapeHtml: String, escapeAttr: String, refreshIcons() {}, uaPlural: (count, one, few, many) => many,
    onScreen: (view, given) => { hooks = given; },
    onCacheReset: (run) => { reset = run; },
    patchHtml: (target, html) => { target.html = html; }
  });
  vm.runInContext(`${CONTROLS}\n${SOURCE}`, context);
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  return {
    page, asked, hooks, reset: () => reset(), context,
    preset: (value) => on.click({ target: { closest: (what) => (what === "[data-stats-preset]" ? { dataset: { statsPreset: value } } : null) } }),
    again: () => on.click({ target: { closest: (what) => (what === "[data-stats-again]" ? {} : null) } }),
    leadgen: (value) => on.change({ target: { id: "statsUser", value } }),
    typeDate: (name, value) => on.input({ target: { name, value, closest: () => ({}) } }),
    async answer(index, data) { asked[index].resolve(data); await settle(); },
    async fail(index, message) { asked[index].reject(new Error(message)); await settle(); }
  };
}

const PEOPLE = [{ id: "u1", email: "anna@x" }, { id: "u2", email: "borys@x" }];
const answer = (contacts, { range = { from: "2020-01-06", to: "2020-01-12" }, admin = true, delta = -50 } = {}) => ({
  range, people: PEOPLE,
  kpis: [{ key: "new", label: "Нові контакти", value: contacts, previous: contacts * 2, delta }],
  work: [{ key: "written", label: "Написали", hint: "h", count: 0, total: 0, rate: null, parts: [] }],
  deals: { won: 1, lost: 2, revenue: admin ? 10 : null, average: admin ? 10 : null },
  team: PEOPLE.map((person) => ({ userId: person.id, email: person.email, minutes: 5, actions: 1, total_activities: 3, actionsPerHour: 2, weekdayMinutes: [], channels: {} })),
  daily: []
});
const kpi = (html) => /data-key="new">[\s\S]*?<b>(.*?)<\/b>/.exec(html)[1];

test("перше відкриття: каркас стоїть одразу, замість чисел «—», а не 0", () => {
  const { page, asked, hooks } = screen();
  hooks.open();
  assert.equal(asked.length, 1);
  assert.equal(asked[0].path, hooks.warm()[0], "наперед читається та сама адреса");
  assert.equal(asked[0].options.stale, true);
  for (const text of ["Рахую…", "Нові контакти", "Дохід Won", "Win rate", "Написали", "Середній чек Won", "Відписало".toLowerCase(), "Час роботи", "Додано контактів", 'id="statsUser"']) assert.ok(page.html.includes(text), text);
  assert.equal(kpi(page.html), "—");
  assert.doesNotMatch(page.html, /<(b|td)[^>]*>\$?0<|NaN|Invalid|undefined/);
});

test("продавець не бачить у каркасі доходу компанії, годин команди й вибору лідгена", () => {
  const { page, hooks } = screen({ role: "user" });
  hooks.open();
  assert.doesNotMatch(page.html, /Дохід|Сума Won|Середній чек|statsUser|Уся команда|Час роботи/);
  assert.match(page.html, /Лише твої цифри/);
});

test("вибір лідгена стоїть біля періоду, а не у воронці", async () => {
  const ui = screen();
  ui.hooks.open();
  await ui.answer(0, answer(5));
  const at = (text) => ui.page.html.indexOf(text);
  assert.ok(at("data-stats-preset") < at('id="statsUser"') && at('id="statsUser"') < at("1. Воронка"));
  assert.match(ui.page.html, /3\. Навантаження команди<\/h3><span class="stats-subtle">Уся команда/);
  ui.leadgen("u2");
  assert.equal(ui.asked[1].path, "/api/stats?preset=this_week&user=u2");
  assert.match(ui.page.html, /value="u2" selected/, "вибір видно, поки цифри читаються");
  assert.match(ui.page.html, /data-key="u1"/, "рядки команди лишаються на місці");
});

test("бачений період показується одразу й тихо оновлюється", async () => {
  const ui = screen();
  ui.hooks.open();
  await ui.answer(0, answer(5));
  ui.preset("prev_week");
  assert.equal(kpi(ui.page.html), "—", "цифри іншого періоду не стоять під новою кнопкою");
  await ui.answer(1, answer(7));
  ui.preset("this_week");
  assert.equal(kpi(ui.page.html), "5");
  assert.equal(ui.asked.length, 3);
  await ui.answer(2, answer(6));
  assert.equal(kpi(ui.page.html), "6");
});

test("запізніла відповідь чи помилка першого вибору не лягає під другий", async () => {
  const ui = screen();
  ui.hooks.open();
  ui.preset("prev_week");
  ui.leadgen("u1");
  await ui.answer(2, answer(9));
  await ui.answer(0, answer(1));
  await ui.fail(1, "збій");
  assert.equal(kpi(ui.page.html), "9");
  assert.doesNotMatch(ui.page.html, /збій|Повторити/);
});

test("помилка: «Повторити» поруч, показані цифри лишаються", async () => {
  const ui = screen();
  ui.hooks.open();
  await ui.fail(0, "CRM не відповіла");
  assert.match(ui.page.html, /CRM не відповіла[\s\S]*data-stats-again>Повторити/);
  assert.equal(kpi(ui.page.html), "—");
  ui.again();
  assert.equal(ui.asked[1].path, ui.asked[0].path);
  await ui.answer(1, answer(5));
  assert.doesNotMatch(ui.page.html, /data-stats-again/);
  ui.hooks.open();
  await ui.fail(2, "CRM не відповіла");
  assert.equal(kpi(ui.page.html), "5");
  assert.match(ui.page.html, /Показано цифри, прочитані раніше/);
});

test("«період ще триває»: підпис є, порівняння без червоного; завершений період як раніше", async () => {
  const ui = screen();
  ui.hooks.open();
  await ui.answer(0, answer(5, { range: { from: "2020-01-06", to: "2999-01-01" } }));
  assert.match(ui.page.html, /період ще триває/);
  assert.match(ui.page.html, /<small class="">-50% до попереднього/);
  ui.preset("prev_week");
  await ui.answer(1, answer(5));
  assert.doesNotMatch(ui.page.html, /період ще триває/);
  assert.match(ui.page.html, /<small class="is-down">-50% до попереднього/);
  const running = vm.runInContext("periodRunning", ui.context);
  // 23:30 за Варшавою останнього дня — ще триває, за годину — вже ні.
  assert.equal(running({ to: "2026-10-25" }, Date.parse("2026-10-25T22:30:00Z")), true);
  assert.equal(running({ to: "2026-10-25" }, Date.parse("2026-10-25T23:30:00Z")), false);
});

test("fresh перечитує поточний вибір і не дублює читання, що вже йде", async () => {
  const ui = screen();
  ui.hooks.open();
  ui.hooks.fresh();
  assert.equal(ui.asked.length, 1);
  await ui.answer(0, answer(5));
  ui.hooks.fresh();
  assert.equal(kpi(ui.page.html), "5", "показане не зникає");
  await ui.answer(1, answer(8));
  assert.equal(kpi(ui.page.html), "8");
});

test("вписані дати переживають оновлення цифр, інший період їх скидає", async () => {
  const ui = screen();
  ui.hooks.open();
  ui.typeDate("from", "2026-11-03");
  await ui.answer(0, answer(5));
  assert.match(ui.page.html, /name="from" value="2026-11-03"/);
  assert.match(ui.page.html, /name="to" value="2020-01-12"/);
  ui.preset("prev_month");
  assert.doesNotMatch(ui.page.html, /2026-11-03/);
});

test("інша людина в тій самій вкладці не бачить попередніх цифр і вибору", async () => {
  const ui = screen();
  ui.hooks.open();
  ui.leadgen("u1");
  await ui.answer(1, answer(5));
  ui.leadgen("u2");
  ui.reset();
  await ui.answer(2, answer(77));
  ui.hooks.open();
  assert.equal(ui.asked[3].path, "/api/stats?preset=this_week");
  assert.equal(kpi(ui.page.html), "—");
  assert.doesNotMatch(ui.page.html, /anna@x/);
});
