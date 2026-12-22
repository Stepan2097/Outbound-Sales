import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

/**
 * Головна (таск 8aa7ef3a): каркас стоїть одразу, кожна з чотирьох відповідей малює свою
 * частину, збій не стирає показане й не стає нулем. Модуль виконується цілим, з підробленою
 * мережею; patchHtml тут лише запам'ятовує HTML (сам він перевірений у patch-html.test.mjs).
 */
const read = (path) => readFileSync(new URL(`../app/${path}`, import.meta.url), "utf8");
const code = read("screens/home.js").replace(/^import .*;\n/gm, "").replace(/^export /gm, "");
const TODAY = { today: "2026-12-22", blocks: { replies: [{ assignee: "b@x.co" }], first: [{ assignee: "b@x.co" }, { assignee: "b@x.co" }], overdue: [], today: [] } };
const WARMUP = { attention: [], inbox: {} };
const DAY = { byUser: [{ user: "b@x.co", name: "Bohdan", counts: { contacts: 12, replied: 4 } }], contacts: [{ name: "зайве" }] };
const tick = () => new Promise((resolve) => setImmediate(resolve));

function page({ role = "admin", saved = null } = {}) {
  const calls = [];
  const out = { html: "", saves: [], opened: [], calls };
  let click, open, reset;
  let timers = [];
  const ask = (path) => new Promise((resolve, reject) => calls.push({ path, resolve, reject }));
  const root = { addEventListener: (_, handler) => { click = handler; } };
  vm.runInNewContext(code, {
    answerTurn: () => { let current = 0; return { next: () => (current += 1), is: (mine) => mine === current }; },
    api: ask, warmupApi: (path) => ask(`/api/warmup${path}`),
    authState: { user: { role } },
    escapeAttr: String, escapeHtml: String, uaPlural: (n, one, few, many) => many,
    onScreen: (_, hooks) => { open = hooks.open; },
    patchHtml: (_, html) => { out.html = html; }, refreshIcons: () => {},
    onCacheReset: (hook) => { reset = hook; },
    recallScreen: () => saved && { at: 1, value: saved }, rememberScreen: (_, value) => out.saves.push(JSON.parse(JSON.stringify(value))),
    openNewTab: () => {}, openTodayBlock: (key) => out.opened.push(key),
    setTimeout: (work) => { timers = [work]; return 1; }, clearTimeout: () => { timers = []; },
    document: { getElementById: () => root, querySelector: () => null }
  });
  const pending = (part) => calls.findLast((call) => call.path.startsWith(part));
  return Object.assign(out, {
    open: () => open(), reset: () => reset(),
    answer: async (part, value) => { pending(part).resolve(value); await tick(); },
    fail: async (part, message = "збій") => { pending(part).reject(new Error(message)); await tick(); },
    press: (go) => click({ target: { closest: () => ({ dataset: { homeGo: go } }) } }),
    saveNow: () => { for (const work of timers.splice(0)) work(); }
  });
}

test("до відповідей стоїть увесь каркас: заголовки, підписи, «—» і жодного нуля", () => {
  const home = page();
  home.open();
  for (const text of ["До роботи сьогодні <b>—</b>", "Потребує уваги", "По лідгенах — зараз", "перші повідомлення", "Почати з відповідей", "Нові контакти"]) assert.ok(home.html.includes(text), text);
  assert.doesNotMatch(home.html, />0</);
  assert.doesNotMatch(home.html, /Усе розібрано|проблем нема|Повторити/);
  assert.equal(home.calls.length, 4);
});

test("кожна відповідь малює своє, не чекаючи інших", async () => {
  const home = page();
  home.open();
  await home.answer("/api/today?", TODAY);
  assert.match(home.html, /До роботи сьогодні <b>3<\/b>/);
  assert.match(home.html, /<td class="is-hot">1<\/td><td class="">0<\/td><td>—<\/td><td>—<\/td>/);
  assert.doesNotMatch(home.html, /проблем нема/, "прогрів іще не прочитано");
  await home.answer("/api/work/day", DAY);
  assert.match(home.html, /<b title="Bohdan">Bohdan<\/b>/);
  assert.match(home.html, /<td>12<\/td><td>4<\/td>/);
  await home.answer("/api/warmup/home", WARMUP);
  assert.match(home.html, /Зараз проблем нема/);
});

test("«Потребує уваги» вище таблиці команди; лідген таблиці не має і роботу команди не читає", () => {
  const admin = page();
  admin.open();
  assert.ok(admin.html.indexOf("home-attention") < admin.html.indexOf("home-team"));
  const seller = page({ role: "seller" });
  seller.open();
  assert.doesNotMatch(seller.html, /home-team/);
  assert.equal(seller.calls.some((call) => call.path.includes("work/day")), false);
});

test("черга роботи та сама, що в «Розмовах»", () => {
  const order = (source, name) => [...new RegExp(`const ${name} = \\[\\n([\\s\\S]*?)\\n\\];`).exec(source)[1].matchAll(/^\s*\["(\w+)"/gm)].map((match) => match[1]);
  assert.deepEqual(order(read("screens/home.js"), "PLAN"), order(read("screens/today.js"), "BLOCKS"));
});

test("збій одного запиту: решта показана й збережена, «Повторити» перечитує лише його", async () => {
  const home = page({ saved: { today: TODAY } });
  home.open();
  assert.match(home.html, /До роботи сьогодні <b>3<\/b>/, "знімок з однією частиною вже показано");
  await home.fail("/api/today?");
  await home.answer("/api/warmup/home", WARMUP);
  await home.answer("/api/work/day", DAY);
  await home.answer("/api/today/gate", { allowed: true });
  assert.match(home.html, /До роботи сьогодні <b>3<\/b>/);
  assert.match(home.html, /пінги: збій.*Повторити/);
  home.saveNow();
  assert.equal(home.saves.length, 1);
  assert.equal(home.saves[0].today.blocks.first.length, 2, "останнє відоме лишається у знімку");
  assert.deepEqual(home.saves[0].day, { byUser: DAY.byUser });
  home.press("again");
  assert.deepEqual(home.calls.slice(4).map((call) => call.path), ["/api/today?scope=all"]);
  await home.answer("/api/today?", TODAY);
  assert.doesNotMatch(home.html, /Не все прочиталось/);
});

test("пінги не прочитались і знімка нема: «—» і «Повторити», а не «Усе розібрано»", async () => {
  const home = page();
  home.open();
  await home.fail("/api/today?");
  assert.match(home.html, /До роботи сьогодні <b>—<\/b>/);
  assert.match(home.html, /data-home-go="again"/);
  assert.doesNotMatch(home.html, /Усе розібрано/);
});

test("відповідь, що прийшла після зміни людини, не показується й не зберігається", async () => {
  const home = page();
  home.open();
  home.reset();
  const before = home.html;
  await home.answer("/api/today?", TODAY);
  home.saveNow();
  assert.equal(home.html, before);
  assert.equal(home.saves.length, 0);
});

test("телефон: таблиця без спільного мінімуму, короткі заголовки, 40 px для пальця", () => {
  const css = read("styles/home.css");
  assert.match(css, /\.home-team table \{ width: 100%; min-width: 0; \}/);
  const phone = css.slice(css.lastIndexOf("@media (max-width: 640px)"));
  assert.match(phone, /\.home-th-full \{ display: none; \}/);
  assert.match(phone, /\.home-bar \{[^}]*height: 40px/);
  assert.match(phone, /\.home-legend-item:hover \{ min-height: 40px; \}/);
});
