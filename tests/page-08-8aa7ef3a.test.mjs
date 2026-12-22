import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

// Сторінка «Кампанії пошти» (таск 8aa7ef3a): кампанія відкривається з пам'яті, набране не губиться,
// а запуск, пауза, збереження й видалення діють лише на ту кампанію, що на екрані. Виконується весь
// модуль екрана; підроблені лише сторінка й мережа (patchHtml у браузері перевіряє patch-html.test.mjs).

const SOURCE = readFileSync(new URL("../app/screens/mail-campaigns.js", import.meta.url), "utf8")
  .replace(/^import \{[^}]*\} from "[^"]+";\n/gm, "").replace(/^export /gm, "");
const CSS = readFileSync(new URL("../app/styles/mail-campaigns.css", import.meta.url), "utf8");
const plain = (value) => JSON.parse(JSON.stringify(value));
const escape = (value) => String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");

const campaign = (id, extra = {}) => ({
  id, name: `Кампанія ${id}`, state: "draft", people: 2, sent: 0, replied: 0, bounced: 0, unsubscribed: 0, senders: ["a@x.com"], bySender: [], byStep: [], byStatus: {},
  spinMode: "all", zone: "", signature: { company: "Фірма" }, createdAt: "2026-12-01T10:00:00Z", steps: [{ templateId: `${id}-1`, delayDays: 0 }, { templateId: `${id}-2`, delayDays: 3 }], ...extra
});
const letters = (...ids) => ids.flatMap((id) => [1, 2].map((step) => ({ id: `${id}-${step}`, campaignId: id, name: "", subject: `Тема ${id}-${step}`, body: `Текст ${id}-${step}` })));
const LIMITS = { senders: ["a@x.com", "b@x.com"].map((email) => ({ email, status: "active", today: 0, limit: 5, tags: [] })), tagCatalog: [] };
const PEOPLE = (id) => ({ people: [1, 2].map((n) => ({ email: `${id}${n}@lead.com`, name: `${id}${n}`, status: "active", step: 0, sender: "a@x.com" })) });

function screen({ hash = "", saved = new Map() } = {}) {
  const asked = [];
  const on = {};
  const confirms = [];
  let hooks;
  const root = { html: "", offsetParent: {}, classList: { toggle() {} }, querySelector: () => null, addEventListener: (type, run) => { on[type] = run; } };
  const windowOn = {};
  const window = {
    location: { hash }, history: { replaceState: (_, __, to) => { window.location.hash = to; } }, setTimeout, clearTimeout, innerWidth: 1280,
    localStorage: { getItem: () => null, setItem() {} }, prompt: () => "назва",
    confirm: (text) => { confirms.push(text); return ui.yes; }, addEventListener: (type, run) => { windowOn[type] = run; }
  };
  const context = vm.createContext({
    Intl, console, window, authState: { user: { email: "me@x.com" } },
    document: { getElementById: (id) => (id === "mailCampaignsRoot" ? root : null), addEventListener: (type, run) => { on[type] = run; }, createElement: () => ({}), body: { append() {} } },
    FormData: class { constructor(form) { this.values = form.values; } get(name) { return this.values[name] ?? null; } getAll(name) { return [...(this.values[name] || [])]; } entries() { return Object.entries(this.values); } },
    answerTurn: () => { let at = 0; return { next: () => (at += 1), is: (mine) => mine === at }; },
    api: (path, options = {}) => new Promise((resolve, reject) => asked.push({ path, options, method: options.method || "GET", body: options.body ? JSON.parse(options.body) : null, resolve, reject })),
    escapeHtml: escape, escapeAttr: escape, refreshIcons() {}, rememberRead: (path, value) => { saved.set(path, plain(value)); }, recallRead: (path) => saved.get(path), openAddMailbox() {},
    onScreen: (view, given) => { hooks = given; }, patchHtml: (target, html) => { target.html = html; }
  });
  vm.runInContext(SOURCE, context);
  // Без годинника: спершу відповіді, тоді малювання (setTimeout 0, той самий порядок), і так кілька кіл.
  const settle = async () => {
    for (let round = 0; round < 4; round += 1) {
      await new Promise((resolve) => setImmediate(resolve));
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  };
  const ui = {
    yes: true, asked, confirms, hooks, root, window, windowOn, settle,
    open: () => hooks.open(),
    // «/esp/campaigns» — сам список, а не його люди, стан чи план.
    all: (part, method = "GET") => asked.filter((row) => row.method === method && (part === "/esp/campaigns" ? row.path === "/api/esp/campaigns" : row.path.includes(part))),
    last: (part, method) => ui.all(part, method).at(-1),
    count: (part, method) => ui.all(part, method).length,
    /** Клік по кнопці, яка справді намальована: її data-атрибути беруться з HTML. */
    async click(selector) {
      const tag = [...root.html.matchAll(/<(?:button|div)\b[^>]*>/g)].map((match) => match[0]).find((text) => text.includes(selector));
      assert.ok(tag, `на екрані є ${selector}`);
      assert.doesNotMatch(tag, /\sdisabled/, `${selector} натискається`);
      const dataset = Object.fromEntries([...tag.matchAll(/data-([\w-]+)(?:="([^"]*)")?/g)].map((match) => [match[1].replace(/-(\w)/g, (_, letter) => letter.toUpperCase()), match[2] ?? ""]));
      const button = { dataset, closest: () => null };
      on.click({ target: { closest: (what) => (what === "button, [data-mc]" ? button : null) } });
      await settle();
    },
    async type(dataset, value) { on.input({ target: { dataset, value, closest: () => null } }); await settle(); },
    async form(name, values, type = "input") {
      const form = { dataset: { mcForm: name }, values, querySelector: () => ({ value: values.text }) };
      const target = { dataset: {}, closest: () => form };
      if (type === "submit") on.submit({ target, preventDefault() {} }); else on.input({ target });
      await settle();
    },
    async change(dataset, value, checked = false) { on.change({ target: { dataset, value, checked, closest: () => null } }); await settle(); },
    async key(key) { on.keydown({ key }); await settle(); },
    async load(campaigns, { halt = { halt: { on: false }, sequenceOn: true, liveSend: false }, people = true } = {}) {
      ui.last("/esp/campaigns").resolve({ campaigns });
      ui.last("/halt").resolve(halt);
      ui.last("/templates").resolve({ templates: letters(...campaigns.map((row) => row.id)), variables: [] });
      ui.last("/limits").resolve(LIMITS);
      ui.last("/alerts").resolve({ alerts: [] });
      await settle();
      if (people) ui.last("/people")?.resolve(PEOPLE(new URLSearchParams(ui.last("/people").path.split("?")[1]).get("id")));
      await settle();
    }
  };
  return ui;
}

async function opened(id, campaigns = [campaign("a"), campaign("b", { state: "running", sent: 40, replied: 4, bounced: 2, unsubscribed: 1 })]) {
  const ui = screen();
  ui.open();
  await ui.load(campaigns);
  if (id) { await ui.click(`data-mc-open="${id}"`); await ui.load(campaigns); }
  return ui;
}

test("перше відкриття: каркас одразу, «—» замість нулів, кожна відповідь лягає сама", async () => {
  const ui = screen();
  ui.open();
  assert.match(ui.root.html, /Читаю кампанії…/);
  assert.match(ui.root.html, /Чернетки<\/span><b>—<\/b>/);
  assert.doesNotMatch(ui.root.html, /Кампаній ще немає|ESP_SEQUENCE/);
  ui.last("/esp/campaigns").resolve({ campaigns: [campaign("a")] });
  await ui.settle();
  assert.match(ui.root.html, /data-key="a"/, "список не чекає решти чотирьох");
  assert.doesNotMatch(ui.root.html, /ESP_SEQUENCE/, "про відправку ще не прочитано — нічого не стверджуємо");
});

test("кампанія за посиланням: каркас конструктора, доки список читається", async () => {
  const ui = screen({ hash: "#campaigns/a/recipients" });
  ui.open();
  assert.match(ui.root.html, /Читаю кампанію…/);
  await ui.load([campaign("a")]);
  assert.match(ui.root.html, /data-key="body-a-recipients"/);
  assert.match(ui.root.html, /a1@lead\.com/);
});

test("кампанія й список відкриваються з пам'яті, чужих людей під нею нема", async () => {
  const ui = await opened("a");
  assert.match(ui.root.html, /Кому: <b>2<\/b>/);
  await ui.click('data-mc="back"');
  assert.match(ui.root.html, /mc-campaigns/, "список стоїть до відповіді");
  const late = ui.last("/people");
  await ui.click('data-mc-open="b"');
  assert.match(ui.root.html, /data-key="head-b"/, "кампанія стоїть до відповіді");
  late.resolve({ people: [{ email: "late@lead.com", step: 0, status: "active" }] });
  await ui.settle();
  await ui.click('data-mc-step="recipients"');
  assert.doesNotMatch(ui.root.html, /a1@lead|late@lead/);
  assert.match(ui.root.html, /Читаю одержувачів…/);
});

test("запущена кампанія показує свої цифри в шапці, чернетка — ні", async () => {
  const ui = await opened("b");
  const head = /<header class="mc-builder-head"[\s\S]*?<\/header>/.exec(ui.root.html)[0];
  for (const part of ["Надіслано <b>40</b>", "Відповіді <b>4</b> · 10%", "Bounce <b>2</b> · 5%", "Відписки <b>1</b>"]) assert.ok(head.includes(part), part);
  assert.doesNotMatch((await opened("a")).root.html, /mc-head-counts/);
});

test("листи читаються разом, крок не міняється, пізній лист іншої кампанії не лягає", async () => {
  const ui = await opened("b");
  assert.equal(ui.count("/preview", "POST"), 2, "обидва листи одразу");
  const [first, second] = ui.asked.filter((row) => row.path.includes("/preview"));
  assert.deepEqual([first.body.campaignId, first.body.lead.email], ["b", "b1@lead.com"]);
  await ui.click('data-mc-step="sequence"');
  second.resolve({ ok: true, subject: "s", text: "лист другий", bytes: 1 });
  await ui.settle();
  assert.match(ui.root.html, /data-key="body-b-sequence"/, "людина лишилась на своєму кроці");
  await ui.click('data-mc="back"');
  await ui.click('data-mc-open="a"');
  first.resolve({ ok: true, subject: "s", text: "лист чужий", bytes: 1 });
  await ui.settle();
  await ui.click('data-mc-step="review"');
  assert.doesNotMatch(ui.root.html, /лист чужий|лист другий/);
});

test("після перезавантаження листи стоять одразу, минулі, і лише поки сервер складає свіжі", async () => {
  const saved = new Map();
  const hash = "#campaigns/a/review";
  const review = async (people = PEOPLE("a"), templates = letters("a")) => {
    const ui = screen({ hash, saved });
    ui.open();
    ui.last("/esp/campaigns").resolve({ campaigns: [campaign("a")] });
    ui.last("/templates").resolve({ templates, variables: [] });
    ui.last("/limits").resolve(LIMITS);
    await ui.settle();
    const before = ui.root.html;
    ui.last("/people").resolve(people);
    await ui.settle();
    return { ui, before, after: ui.root.html };
  };
  const first = await review();
  assert.match(first.before, /Читаю лист…/);
  for (const [n, row] of first.ui.all("/preview", "POST").entries()) row.resolve({ ok: true, subject: "s", text: `готовий ${n}`, bytes: 1 });
  await first.ui.settle();
  const again = await review();
  assert.match(again.before, /готовий 0[\s\S]*готовий 1/, "ще до одержувачів");
  assert.match(again.after, /готовий 0[\s\S]*готовий 1/, "і поки читаються свіжі");
  assert.doesNotMatch(again.after, /Читаю лист…/);
  for (const row of again.ui.all("/preview", "POST")) row.resolve({ ok: true, subject: "s", text: "свіжий", bytes: 1 });
  await again.ui.settle();
  assert.doesNotMatch(again.ui.root.html, /готовий/);
  const other = await review({ people: [{ email: "new@lead.com", name: "new", status: "active", step: 0 }] });
  assert.doesNotMatch(other.after, /свіжий/, "під іншою людиною чужого листа нема");
  const edited = await review(PEOPLE("a"), letters("a").map((row) => ({ ...row, body: "інший текст" })));
  assert.doesNotMatch(edited.before, /свіжий/, "текст листа змінили — минулий не показується");
});

test("поки одержувачі читаються, рядки стоять на своїх місцях за списком кампаній", async () => {
  const wait = async (row, step) => {
    const ui = screen({ hash: `#campaigns/a/${step}` });
    ui.open();
    await ui.load([row], { people: false });
    return ui;
  };
  const begun = await wait(campaign("a", { state: "paused", sent: 40 }), "sequence");
  assert.match(begun.root.html, /Ланцюжок уже почався/);
  assert.doesNotMatch(begun.root.html, /data-mc-ab|mc-add-menu/);
  const draft = await wait(campaign("a"), "sequence");
  assert.match(draft.root.html, /data-mc-ab="0" disabled/, "кнопка стоїть, та ще не натискається");
  assert.match(draft.root.html, /mc-add-menu">\s*<button type="button" data-mc="add-letter" disabled/);
  draft.last("/people").resolve(PEOPLE("a"));
  await draft.settle();
  assert.doesNotMatch(draft.root.html, /data-mc-ab="0" disabled/);
  const people = await wait(campaign("a", { byStatus: { stopped: 3, active: 7 } }), "recipients");
  assert.match(people.root.html, /<b>7<\/b> у ланцюжку<\/span><span><b>3<\/b> зупинено/);
});

test("помилка читання лишає показане й дає «Повторити»; 403 ховає все", async () => {
  const ui = await opened("a");
  ui.hooks.fresh();
  ui.last("/esp/campaigns").reject(new Error("збій"));
  await ui.settle();
  assert.match(ui.root.html, /збій[\s\S]*data-mc="retry"/);
  assert.match(ui.root.html, /data-key="body-a-sequence"/);
  const reads = ui.count("/esp/campaigns");
  await ui.click('data-mc="retry"');
  assert.ok(ui.count("/esp/campaigns") > reads);
  await ui.load([campaign("a")]);
  assert.doesNotMatch(ui.root.html, /збій/);
  ui.hooks.fresh();
  ui.last("/esp/campaigns").reject(Object.assign(new Error("ні"), { status: 403 }));
  await ui.settle();
  assert.match(ui.root.html, /веде адміністратор/);
  assert.doesNotMatch(ui.root.html, /Кампанія a/);
});

test("папки лідів після збою не читаються по колу; відмову CRM видно", async () => {
  const ui = await opened("a");
  await ui.click('data-mc-step="recipients"');
  assert.equal(ui.count("/leads/lists"), 1);
  ui.last("/leads/lists").reject(new Error("збій папок"));
  await ui.settle();
  await ui.settle();
  assert.equal(ui.count("/leads/lists"), 1);
  assert.match(ui.root.html, /збій папок/);
  await ui.click('data-mc="folders-retry"');
  ui.last("/leads/lists").resolve({ crmFolders: [], crmError: "CRM не відповіла: 500" });
  await ui.settle();
  assert.match(ui.root.html, /CRM не відповіла: 500/);
  assert.doesNotMatch(ui.root.html, /Папок CRM з поштою немає/);
});

test("текст листа переживає фонову відповідь, а закриття питає", async () => {
  const ui = await opened("a");
  await ui.click('data-mc-edit="0"');
  assert.match(ui.root.html, /data-key="letter\|a\|0"/);
  await ui.key("Escape");
  assert.equal(ui.confirms.length, 0, "без змін не питає");
  await ui.click('data-mc-edit="0"');
  await ui.type({ mcEditor: "body" }, "Набране");
  ui.hooks.fresh();
  await ui.load([campaign("a", { sent: 1 })]);
  assert.match(ui.root.html, />\nНабране<\/textarea>/);
  ui.yes = false;
  await ui.key("Escape");
  await ui.click('data-mc="editor-close"');
  assert.equal(ui.confirms.length, 2);
  assert.match(ui.root.html, /Набране/);
  let stopped = 0;
  ui.windowOn.beforeunload({ preventDefault: () => { stopped += 1; } });
  assert.equal(stopped, 1);
  ui.yes = true;
  await ui.key("Escape");
  await ui.click('data-mc-edit="1"');
  assert.match(ui.root.html, /data-key="letter\|a\|1"/);
  assert.match(ui.root.html, />\nТекст a-2<\/textarea>/);
  assert.doesNotMatch(ui.root.html, /Набране/);
});

test("лист зберігається у свою кампанію; дописане під час збереження лишається незбереженим", async () => {
  const ui = await opened("a");
  await ui.click('data-mc-edit="0"');
  await ui.type({ mcEditor: "body" }, "Перше");
  await ui.click('data-mc="editor-save"');
  const write = ui.last("/templates", "PATCH");
  assert.deepEqual([write.body.id, write.body.campaignId, write.body.body], ["a-1", "a", "Перше"]);
  await ui.type({ mcEditor: "body" }, "Перше і друге");
  write.resolve({ template: { id: "a-1", campaignId: "a", subject: "Тема a-1", body: "Перше" }, removed: [] });
  await ui.settle();
  assert.match(ui.root.html, />\nПерше і друге<\/textarea>/);
  ui.yes = false;
  await ui.key("Escape");
  assert.equal(ui.confirms.length, 1);
});

test("параметри: набране переживає фонову відповідь і збереження підпису, відхід питає", async () => {
  const ui = await opened("a");
  await ui.click('data-mc-step="sending"');
  await ui.form("sending", { sender: ["a@x.com", "b@x.com"], spinMode: "all", zone: "Europe/Kyiv" });
  ui.hooks.fresh();
  await ui.load([campaign("a")]);
  assert.match(ui.root.html, /value="b@x\.com" checked/);
  await ui.form("campaign-signature", { name: "", title: "", company: "Нова", site: "", usPostalAddress: "" });
  await ui.form("campaign-signature", { name: "", title: "", company: "Нова", site: "", usPostalAddress: "" }, "submit");
  assert.deepEqual(plain(ui.last("/esp/campaigns", "PATCH").body), { id: "a", signature: { name: "", title: "", company: "Нова", site: "", usPostalAddress: "" } });
  ui.last("/esp/campaigns", "PATCH").resolve({ campaign: campaign("a", { signature: { company: "Нова" } }) });
  await ui.settle();
  assert.match(ui.root.html, /value="b@x\.com" checked/, "друга форма ціла");
  ui.yes = false;
  await ui.click('data-mc-step="review"');
  assert.match(ui.confirms.at(-1), /параметри відправки/);
  assert.match(ui.root.html, /data-key="body-a-sending"/);
  await ui.click('data-mc="back"');
  assert.match(ui.root.html, /data-key="body-a-sending"/);
  await ui.form("sending", { sender: ["a@x.com", "b@x.com"], spinMode: "all", zone: "Europe/Kyiv" }, "submit");
  assert.deepEqual(plain(ui.last("/esp/campaigns", "PATCH").body), { id: "a", senders: ["a@x.com", "b@x.com"], spinMode: "all", zone: "Europe/Kyiv" });
  ui.last("/esp/campaigns", "PATCH").resolve({ campaign: campaign("a", { senders: ["a@x.com", "b@x.com"], zone: "Europe/Kyiv" }) });
  await ui.settle();
  const asked = ui.confirms.length;
  await ui.click('data-mc-step="review"');
  assert.equal(ui.confirms.length, asked, "збережене не питає");
  assert.match(ui.root.html, /data-key="body-a-review"/);
});

test("без списку пошт параметри не зберігаються: порожня форма стерла б обрані", async () => {
  const ui = screen({ hash: "#campaigns/a/sending" });
  ui.open();
  ui.last("/esp/campaigns").resolve({ campaigns: [campaign("a")] });
  await ui.settle();
  await ui.form("sending", { sender: [] }, "submit");
  assert.equal(ui.count("/esp/campaigns", "PATCH"), 0);
});

test("запуск, пауза й видалення — лише кампанія на екрані", async () => {
  const ui = await opened("b");
  await ui.click('data-mc-state="paused"');
  const pause = ui.last("/campaigns/state", "POST");
  assert.deepEqual(pause.body, { id: "b", state: "paused" });
  // Відповідь прийшла, коли відкрито вже іншу кампанію: стан міняється в «b», підсумок її й називає.
  await ui.click('data-mc="back"');
  await ui.click('data-mc-open="a"');
  pause.resolve({});
  await ui.settle();
  assert.match(ui.root.html, /«Кампанія b»: Кампанію поставлено на паузу/);
  assert.match(/data-key="head-a"[\s\S]*?<\/header>/.exec(ui.root.html)[0], /Чернетка/);
  await ui.click('data-mc-step="review"');
  assert.match(ui.root.html, /data-mc-state="running" data-id="a" disabled/, "поки люди не прочитані, запуск вимкнено");
  await ui.load([campaign("a"), campaign("b", { state: "paused" })]);
  await ui.click('data-mc-state="running"');
  assert.deepEqual(ui.last("/campaigns/state", "POST").body, { id: "a", state: "running" });
  ui.last("/campaigns/state", "POST").reject(new Error("ні"));
  await ui.settle();
  assert.match(ui.root.html, /head-a"[\s\S]*?Чернетка/, "після відмови стан не змінився");
});

test("дія з вибраними не чіпає кампанію, якої на екрані нема", async () => {
  const ui = await opened(null, [campaign("a"), campaign("c")]);
  await ui.change({ mcSelect: "a" }, "", true);
  await ui.change({ mcSelect: "c" }, "", true);
  await ui.type({ mcInput: "search" }, "Кампанія c");
  await ui.click('data-mc="bulk-delete"');
  assert.deepEqual(ui.asked.filter((row) => row.method === "DELETE").map((row) => row.path), ["/api/esp/campaigns?id=c"]);
});

test("дві затримки поспіль: друга рахується від збереженої першої", async () => {
  const ui = await opened("a", [campaign("a", { steps: [1, 2, 3].map((n) => ({ templateId: `a-${Math.min(n, 2)}`, delayDays: n === 1 ? 0 : 3 })) })]);
  await ui.change({ mcDelay: "1" }, "5");
  await ui.change({ mcDelay: "2" }, "7");
  assert.equal(ui.count("/esp/campaigns", "PATCH"), 1, "друга чекає першої");
  const first = ui.last("/esp/campaigns", "PATCH");
  first.resolve({ campaign: { steps: first.body.steps } });
  await ui.settle();
  assert.deepEqual(ui.last("/esp/campaigns", "PATCH").body.steps.map((step) => step.delayDays), [0, 5, 7]);
});

test("телефон: кампанії картками, меню дій не обрізане, широкі таблиці гортаються у своїй рамці", () => {
  const narrow = CSS.slice(CSS.indexOf("@media (max-width: 900px)"), CSS.indexOf("/* Прапорці й перемикачі"));
  assert.match(narrow, /\.mc-campaigns tr \{\s*display: flex;/);
  assert.match(narrow, /content: attr\(data-label\)/);
  assert.match(narrow, /\.mc-folders \{[^}]*overflow-x: auto/);
  assert.doesNotMatch(narrow, /\.mc-table-wrap \{/);
  assert.match(narrow, /\.mc-people \{\s*min-width: 680px/);
});
