import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

import { declaration, mainSource } from "./app-main-excerpt.mjs";

/**
 * Сторінка 05 «Ліди» (таск 8aa7ef3a): весь модуль екрана проти підробленого документа.
 * patchHtml тут лише кладе HTML у вузол — що він міняє саме змінене, доводить patch-html.test.mjs.
 */

const read = (path) => readFileSync(new URL(`../app/${path}`, import.meta.url), "utf8");
const settle = async () => { for (let round = 0; round < 8; round += 1) await new Promise((resolve) => setImmediate(resolve)); };
const FOLDERS = [{ id: "a", name: "Папка А", withEmail: 120, contacts: 130 }, { id: "b", name: "Папка Б", withEmail: 3, contacts: 3 }];
const META = { lists: [], total: 0, excluded: 136, campaigns: [], crmFolders: FOLDERS };
const person = (id, name) => ({ id: `crm:${id}`, email: `${id}@x.com`, name, company: "Acme", country: "UK", tone: "valid", campaigns: [], addedAt: "2026-12-01T10:00:00Z" });
const pageOf = (rows, more = {}) => ({ rows, total: rows.length, offset: 0, limit: 50, verification: null, ...more });

/** Екран із запам'ятованим місцем `saved`; відповіді на читання дає тест. */
function screen({ saved = null } = {}) {
  const nodes = new Map();
  const listeners = {};
  const node = (id) => {
    if (!nodes.has(id)) nodes.set(id, { id, hidden: false, innerHTML: "", addEventListener: (type, work) => { (listeners[type] ||= []).push(work); } });
    return nodes.get(id);
  };
  const asked = [];
  const hooks = {};
  const drawn = [];
  const memory = { leads: saved };
  const table = { scrollLeft: 0 };
  const window = { scrollY: 0, scrollTo: (_, top) => { window.scrollY = top; }, setTimeout: () => 0, clearTimeout: () => {} };
  const core = vm.createContext({});
  vm.runInContext(declaration(read("core.js").replace(/^export /gm, ""), "answerTurn"), core);
  const escape = (value) => String(value ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;");
  const context = vm.createContext({
    window, URLSearchParams, setTimeout, FormData,
    document: { getElementById: node, querySelector: (selector) => (selector.includes("table-wrap") ? table : null), querySelectorAll: () => [] },
    api: (path, options = {}) => new Promise((resolve, reject) => { asked.push({ path, options, resolve, reject }); }),
    answerTurn: vm.runInContext("answerTurn", core),
    escapeAttr: escape, escapeHtml: escape, refreshIcons: () => {}, HISTORY_EVENT_LABEL: {},
    patchHtml: (target, html) => { drawn.push(target.id); target.innerHTML = html; },
    segmentedHtml: (options) => options.map((row) => row.join(" ")).join("|"),
    onScreen: (_, given) => Object.assign(hooks, given), onCacheReset: (hook) => { hooks.reset = hook; }, onPersonErased: (hook) => { hooks.erased = hook; }, showPrivacyFor: () => {},
    recallScreen: (key) => (memory[key] ? { at: 1, value: memory[key] } : null), rememberScreen: (key, value) => { memory[key] = JSON.parse(JSON.stringify(value)); }
  });
  vm.runInContext(read("screens/mail-leads.js").replace(/^import .*\n/gm, "").replace(/^export /gm, ""), context);
  const click = (attribute, value) => {
    const key = attribute.replace(/^data-/, "").replace(/-(\w)/g, (_, letter) => letter.toUpperCase());
    const button = { dataset: { [key]: value }, scrollLeft: table.scrollLeft };
    return listeners.click[0]({ target: { closest: (selector) => (selector === `[${attribute}]` ? button : selector === ".leads-table-wrap" ? table : null) } });
  };
  const answer = async (part, payload) => {
    const index = asked.findIndex((row) => row.path.includes(part));
    assert.ok(index >= 0, `не питали ${part}; питали ${asked.map((row) => row.path).join(", ")}`);
    const [request] = asked.splice(index, 1);
    payload instanceof Error ? request.reject(payload) : request.resolve(payload);
    await settle();
  };
  return { state: vm.runInContext("leadsState", context), html: (id) => node(id).innerHTML, node, asked, hooks, drawn, memory, window, table, click, answer };
}

test("після перезавантаження відкривається та сама папка, фільтр і сторінка, а люди читаються поруч зі списками", async () => {
  const page = screen({ saved: { view: "crm:b", name: "Папка Б", provider: "google", offset: 50 } });
  page.hooks.open();
  await settle();
  assert.match(page.html("leadsHead"), /<h2>Папка Б<\/h2>/, "назва стоїть ще до списків");
  assert.match(page.html("leadsHead"), /з поштою — із —/);
  assert.match(page.html("leadsTable"), /<span>—<\/span>/, "лічильник сторінок — «—», а не 0");
  const people = page.asked.find((row) => row.path.startsWith("/api/esp/leads?"));
  assert.deepEqual(Object.fromEntries(new URLSearchParams(people.path.split("?")[1])), { offset: "50", crm: "b", provider: "google" });
  assert.ok(page.asked.some((row) => row.path === "/api/esp/leads/lists"));
  await page.answer("/leads?", pageOf([person("p1", "Анна")], { total: 51, offset: 50 }));
  assert.match(page.html("leadsTable"), /51–51 з 51/);
  await page.answer("/leads/lists", META);
  assert.equal(page.state.view, "crm:b");
  assert.equal(page.asked.filter((row) => row.path.startsWith("/api/esp/leads?")).length, 0, "двічі не читаємо");
});

test("запам'ятованої папки вже немає — відкривається наявна; CRM мовчить — папка лишається", async () => {
  const gone = screen({ saved: { view: "crm:old", name: "Стара", provider: "", offset: 0 } });
  gone.hooks.open();
  await gone.answer("/leads/lists", META);
  assert.equal(gone.state.view, "crm:a");
  const silent = screen({ saved: { view: "crm:b", name: "Папка Б", provider: "", offset: 0 } });
  silent.hooks.open();
  await silent.answer("/leads/lists", { ...META, crmFolders: [], crmError: "CRM не відповіла" });
  assert.equal(silent.state.view, "crm:b");
  assert.match(silent.html("leadsHead"), /<h2>Папка Б<\/h2>/);
});

async function opened() {
  const page = screen({ saved: { view: "crm:a", name: "Папка А", provider: "", offset: 0 } });
  page.hooks.open();
  await page.answer("/leads?", pageOf([person("p1", "Анна"), person("p2", "Борис")], { total: 120 }));
  await page.answer("/leads/lists", META);
  return page;
}

test("повторний вхід у папку показує її рядки одразу; рядки іншої папки під новою назвою не стоять", async () => {
  const page = await opened();
  page.click("data-leads-view", "crm:b");
  assert.doesNotMatch(page.html("leadsTable"), /Анна/);
  assert.match(page.html("leadsTable"), /Читаємо список/);
  await page.answer("crm=b", pageOf([person("p3", "Віра")]));
  page.click("data-leads-view", "crm:a");
  assert.match(page.html("leadsTable"), /Анна/);
  assert.doesNotMatch(page.html("leadsTable"), /Читаємо список/);
  await page.answer("crm=a", pageOf([person("p1", "Анна Нова")], { total: 119 }));
  assert.match(page.html("leadsTable"), /Анна Нова/);
  assert.equal(page.memory.leads.view, "crm:a");
  page.hooks.erased();
  page.click("data-leads-view", "crm:b");
  assert.doesNotMatch(page.html("leadsTable"), /Віра/, "після видалення людини бачене не показується");
  page.hooks.reset();
  assert.equal(page.state.view + page.state.page, "null", "інша людина починає з порожнього");
});

test("помилка читання лишає рядки, каже про себе червоним і дає «Повторити»; порожня папка так не виглядає", async () => {
  const page = await opened();
  page.click("data-leads-page", "1");
  await page.answer("offset=50", new Error("CRM не відповіла"));
  assert.match(page.html("leadsTable"), /Анна/);
  assert.match(page.html("leadsTable"), /is-bad">CRM не відповіла[^<]*попередній список/);
  assert.match(page.html("leadsTable"), /data-leads-again/);
  page.click("data-leads-again");
  await page.answer("offset=50", pageOf([person("p9", "Галя")], { total: 120, offset: 50 }));
  assert.match(page.html("leadsTable"), /Галя/);
  assert.doesNotMatch(page.html("leadsTable"), /is-bad/);

  page.click("data-leads-view", "crm:b");
  await page.answer("crm=b", new Error("CRM не відповіла"));
  assert.doesNotMatch(page.html("leadsTable"), /немає людей|0–0/);
  assert.match(page.html("leadsTable"), /data-leads-again/);
});

test("під рядками попереднього фільтра не можна вибрати «всіх», а зниклий рядок не лишається вибраним", async () => {
  const page = await opened();
  for (const id of ["crm:p1", "crm:p2"]) page.state.selected.add(id);
  page.hooks.fresh();
  await page.answer("crm=a", pageOf([person("p1", "Анна")], { total: 119 }));
  assert.deepEqual([...page.state.selected], ["crm:p1"]);
  assert.match(page.html("leadsTable"), /data-leads-all-folder="1"/);
  page.click("data-leads-provider", "google");
  page.state.selected.add("crm:p1");
  await page.answer("provider=google", new Error("ні"));
  assert.doesNotMatch(page.html("leadsTable"), /data-leads-all-folder/);
});

test("картка одразу з рядка; кожна частина приходить окремо, а «Оновити» нічого не стирає", async () => {
  const page = await opened();
  page.asked.length = 0;
  page.window.scrollY = 900;
  page.table.scrollLeft = 120;
  page.click("data-leads-open", "p1@x.com");
  assert.match(page.html("leadsCard"), /<h2>Анна<\/h2>/);
  assert.match(page.html("leadsCard"), /Acme/);
  assert.match(page.html("leadsCard"), /Усе —\|email Листи —\|linkedin LinkedIn —/);
  assert.equal(page.node("leadsList").hidden, true);
  await page.answer("/timeline", { events: [{ seq: 7, type: "contact.note", at: "2026-12-20T10:00:00Z", data: { text: "Дзвонили" } }] });
  assert.match(page.html("leadsCard"), /Дзвонили/);
  assert.match(page.html("leadsCard"), /Нотатки 1/);
  assert.match(page.html("leadsCard"), /Читаємо LinkedIn/);
  await page.answer("/history", new Error("LinkedIn мовчить"));
  assert.match(page.html("leadsCard"), /is-bad">LinkedIn мовчить/);
  assert.match(page.html("leadsCard"), /Дзвонили/);
  await page.answer("/leads/card", { email: "p1@x.com", lead: { name: "Анна", position: "CMO" }, lists: [], campaigns: [], excluded: null });
  assert.match(page.html("leadsCard"), /CMO/);

  page.click("data-leads-reload");
  assert.match(page.html("leadsCard"), /CMO/);
  assert.match(page.html("leadsCard"), /Дзвонили/);
  await page.answer("/leads/card", new Error("обрив"));
  assert.match(page.html("leadsCard"), /CMO/);
  assert.match(page.html("leadsCard"), /обрив/);

  // Назад — туди ж, де стояв список.
  page.window.scrollY = 0;
  page.table.scrollLeft = 0;
  page.click("data-leads-back");
  assert.equal(page.node("leadsList").hidden, false);
  assert.deepEqual([page.window.scrollY, page.table.scrollLeft], [900, 120]);
});

test("перевірка адрес міняє свої частини, а не панель папок і не назву; збій її не стирає", async () => {
  const page = await opened();
  page.drawn.length = 0;
  const run = { state: "running", done: 5, total: 120, counts: { valid: 5, providers: { google: 5 } } };
  await page.answer("/crm/check", { run, deep: true, providers: { google: "Google" } });
  assert.deepEqual([...new Set(page.drawn)], ["leadsTools", "leadsCheck", "leadsTable"]);
  assert.match(page.html("leadsCheck"), /Перевірка іде: 5 з 120/);
  assert.match(page.html("leadsCheck"), /<summary>Що перевіряємо<\/summary>/);
  assert.match(page.html("leadsCheck"), /class="leads-providers"/, "на телефоні згорнуто, доки не натиснули");
  page.click("data-leads-providers-fold");
  assert.match(page.html("leadsCheck"), /class="leads-providers is-open"/);
  page.hooks.open();
  await settle();
  await page.answer("/crm/check", new Error("обрив"));
  assert.match(page.html("leadsCheck"), /Перевірка іде: 5 з 120/);
  assert.match(page.html("leadsCheck"), /is-bad">обрив/);
});

test("рядки, картка й форми мають ключ людини, а обробники стоять лише на сталому контейнері", () => {
  const source = read("screens/mail-leads.js");
  assert.match(source, /<tr data-key="\$\{escapeAttr\(row\.id\)\}"/);
  assert.match(source, /class="leads-card" data-key="card-\$\{escapeAttr\(email\)\}"/);
  assert.doesNotMatch(source.replace(/^root\(\)\?\.addEventListener/gm, ""), /addEventListener/);
  for (const name of ["mail-leads", "esp-filters", "esp-privacy"]) {
    const redraws = read(`screens/${name}.js`).match(/\.innerHTML = .*/g) || [];
    assert.ok(redraws.every((line) => line.includes('id="leadsList"')), `${name}: ${redraws.join()}`);
  }
  assert.match(declaration(mainSource(), "renderEspPrivacy"), /id="espPrivacyEraseForm" data-key="erase-\$\{escapeAttr\(person\.email\)\}"/);
});

test("стилі: шапка таблиці тримається екрана, а на телефоні провайдери згорнуто й підказка — від лівого краю", () => {
  const css = read("styles/mail-leads.css");
  assert.match(css, /#leadsMain \.mail-main \{\s*overflow: clip;/);
  const narrow = css.split("@media (max-width: 1000px)").at(-1);
  assert.match(narrow, /\.leads-chip\[data-tip\]::after \{\s*right: auto;\s*left: 0;/);
  assert.match(css.split("@media (max-width: 640px)").at(-1), /\.leads-providers:not\(\.is-open\) \{\s*display: none;/);
});
