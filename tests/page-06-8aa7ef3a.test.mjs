import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

/**
 * Контакти й папки (таск 8aa7ef3a): картка стоїть одразу з рядка списку, решта доїжджає
 * частинами, збій однієї людини не ховає список, а вибрана людина переживає
 * перезавантаження. Модуль виконується цілим, з підробленою мережею; patchHtml тут лише
 * кладе HTML (сам він перевірений у patch-html.test.mjs).
 */
const read = (path) => readFileSync(new URL(`../app/${path}`, import.meta.url), "utf8");
const code = read("screens/contacts.js").replace(/^import [\s\S]*?from "[^"]+";\n/gm, "").replace(/^export /gm, "");
const css = read("styles/contacts.css");
const FOLDERS = [{ id: "f-1", name: "Ліди", contactCount: 2 }];
const ANNA = { id: "anna", name: "Anna", position: "CMO", company: "Northwind", country: "Ukraine", email: "anna@x.co", linkedin: "https://linkedin.com/company/northwind" };
const BORYS = { id: "borys", name: "Borys", position: "CEO", company: "Acme", country: "Poland" };
const DRAFTS = { productId: "", language: "ru", instruction: "без ціни", email: { body: "Hi" }, telegram: {}, linkedin: {} };
const tick = () => new Promise((resolve) => setImmediate(resolve));

function page({ saved = null, narrow = false, hash = "" } = {}) {
  const ids = {}, handlers = {}, calls = [], scrolled = [], screens = new Map(saved ? [["contacts", saved]] : []);
  const byId = (id) => (ids[id] ||= { id, innerHTML: "", textContent: "", value: "", addEventListener: (type, work) => { handlers[`${id}:${type}`] = work; } });
  const ask = (path) => new Promise((resolve, reject) => calls.push({ path, resolve, reject }));
  const location = { hash };
  let open;
  vm.runInNewContext(code, {
    HISTORY_EVENT_LABEL: {}, WARMUP_OUTREACH_LABEL: {}, WARMUP_OUTREACH_TONE: {},
    answerTurn: () => { let current = 0; return { next: () => (current += 1), is: (mine) => mine === current }; },
    api: ask, warmupApi: (path) => ask(`/api/warmup${path}`),
    cachedRead: (_, loader, options) => loader({ signal: options?.signal }),
    escapeAttr: String, escapeHtml: String, linkIfUrl: String, relativeTime: () => "вчора", uaPlural: (n, one, few, many) => many,
    onScreen: (_, hooks) => { open = hooks.open; }, onCacheReset: () => {}, onReadsInvalidated: () => {},
    patchHtml: (target, html) => { target.innerHTML = html; }, refreshIcons: () => {}, setText: (id, text) => { byId(id).textContent = text; },
    recallScreen: (key) => (screens.has(key) ? { at: 1, value: screens.get(key) } : null),
    rememberScreen: (key, value) => screens.set(key, JSON.parse(JSON.stringify(value))),
    loadPitchProducts: async () => [], pitchProducts: () => [], pitchProductOptions: () => "", frameUsedHtml: () => "",
    AbortController, URL, URLSearchParams, location, navigator: {},
    document: { getElementById: byId, addEventListener: () => {}, querySelector: (selector) => (selector === ".contact-card-panel" ? { scrollIntoView: () => scrolled.push(byId("contactCardTitle").textContent) } : null) },
    window: { clearTimeout: () => {}, setTimeout: () => 1, matchMedia: () => ({ matches: narrow }), history: { replaceState: (_, __, to) => { location.hash = to; } } }
  });
  const pending = (part) => calls.findLast((call) => call.path.startsWith(part));
  const target = (selector, dataset) => ({ closest: (asked) => (asked === selector ? { dataset } : null) });
  return {
    calls, screens, scrolled, location,
    open: () => open(),
    list: () => byId("crmContactList").innerHTML, card: () => byId("contactCardBody").innerHTML, title: () => byId("contactCardTitle").textContent,
    answer: async (part, value) => { pending(part).resolve(value); await tick(); },
    fail: async (part, message) => { pending(part).reject(new Error(message)); await tick(); },
    pick: (id) => void handlers["crmContactList:click"]({ target: target("[data-contact]", { contact: id }) }),
    againList: () => void handlers["crmContactList:click"]({ target: target("[data-contacts-again]", {}) }),
    again: (what) => void handlers["contactCardBody:click"]({ target: target("[data-contact-again]", { contactAgain: what }) }),
    type: (field, value) => handlers["contactCardBody:input"]({ target: { closest: () => ({ dataset: { draftField: field }, value }) } }),
    unfold: () => handlers["contactCardBody:toggle"]({ target: { matches: () => true, open: true } })
  };
}

async function listed(options) {
  const s = page(options);
  s.open();
  await s.answer("/api/contacts/folders", { folders: FOLDERS });
  await s.answer("/api/contacts?", { contacts: [ANNA, BORYS], total: 2 });
  return s;
}

test("картка стоїть одразу з рядка списку: ім'я, посада, пошта; LinkedIn і чернетки чекають повного запису", async () => {
  const s = await listed();
  s.pick("anna");
  assert.equal(s.title(), "Anna");
  assert.match(s.card(), /CMO/);
  assert.match(s.card(), /anna@x\.co/);
  assert.match(s.card(), /<dt>LinkedIn<\/dt><dd>—<\/dd>/, "у рядку може бути сторінка компанії");
  assert.doesNotMatch(s.card(), /company\/northwind|Контакт не вибрано|>немає</);
  assert.match(s.card(), /id="contactGenerateBtn" disabled/);
  assert.ok(s.calls.some((call) => call.path.startsWith("/api/esp/contacts/timeline")), "пошта не чекає на повний запис");
  await s.answer("/api/contacts/anna", { contact: { ...ANNA, linkedin: "https://linkedin.com/in/anna" }, drafts: null });
  assert.match(s.card(), /linkedin\.com\/in\/anna/);
  assert.doesNotMatch(s.card(), /Читаємо решту|contactGenerateBtn" disabled/);
});

test("збій картки: список лишається, пояснення й «Повторити» — на картці, і воно перечитує цю людину", async () => {
  const s = await listed();
  s.pick("anna");
  await s.fail("/api/contacts/anna", "CRM мовчить");
  assert.match(s.list(), /Anna[\s\S]*Borys/);
  assert.doesNotMatch(s.list(), /CRM мовчить/);
  assert.match(s.card(), /CRM мовчить[\s\S]*data-contact-again="card"/);
  assert.match(s.card(), /anna@x\.co/, "відоме з рядка лишається");
  s.again("card");
  assert.doesNotMatch(s.card(), /CRM мовчить/);
  await s.answer("/api/contacts/anna", { contact: ANNA });
  s.pick("borys");
  assert.equal(s.title(), "Borys");
});

test("порядок: поля, «Перед розмовою», LinkedIn, пошта, чернетки", async () => {
  const s = await listed();
  s.pick("anna");
  await s.answer("/api/contacts/anna", { contact: ANNA, beforeCall: { empty: true, checkedAt: "2026-12-01" } });
  const at = ["contact-fields", "Перед розмовою", "Листування в LinkedIn", "<strong>Пошта</strong>", "contact-messages"].map((text) => s.card().indexOf(text));
  assert.ok(at.every((place) => place >= 0), String(at));
  assert.deepEqual(at, [...at].sort((left, right) => left - right));
});

test("картка й форма мають ключ людини; набране для однієї в іншої не з'являється", async () => {
  const s = await listed();
  s.pick("anna");
  s.type("instruction", "для Анни");
  s.unfold();
  assert.match(s.list(), /data-key="anna"/);
  await s.answer("/api/contacts/anna", { contact: { ...ANNA, custom_fields: { a: 1 } }, drafts: DRAFTS });
  assert.match(s.card(), /data-key="contact-anna"[\s\S]*data-key="draft-anna"/);
  assert.match(s.card(), /value="для Анни"/, "набране, поки картка вантажилась, сильніше за збережене");
  assert.match(s.card(), /value="ru" selected/, "незаймане береться з чернеток");
  assert.match(s.card(), /<details class="contact-custom" open>/);
  s.pick("borys");
  assert.match(s.card(), /data-key="contact-borys"[\s\S]*data-key="draft-borys"/);
  assert.doesNotMatch(s.card(), /для Анни/);
});

test("запізніла картка не лягає під новий вибір", async () => {
  const s = await listed();
  s.pick("anna");
  const late = s.calls.findLast((call) => call.path === "/api/contacts/anna");
  s.pick("borys");
  late.resolve({ contact: ANNA });
  await tick();
  assert.equal(s.title(), "Borys");
});

test("після перезавантаження та сама людина стоїть одразу, а картка не чекає на папки", async () => {
  const first = await listed();
  first.pick("anna");
  await first.answer("/api/contacts/anna", { contact: { ...ANNA, description: "нотатка" }, drafts: DRAFTS });
  const s = page({ saved: first.screens.get("contacts") });
  s.open();
  assert.equal(s.title(), "Anna");
  assert.match(s.card(), /нотатка[\s\S]*без ціни/);
  assert.match(s.list(), /contact-row active" data-key="anna"/);
  await tick();
  assert.equal(s.calls.filter((call) => call.path === "/api/contacts/anna").length, 1, "свіже читається, поки папки ще мовчать");
});

test("посилання на людину сильніше за збережену, а далі адреса йде за вибором", async () => {
  const first = await listed();
  first.pick("anna");
  const s = page({ saved: first.screens.get("contacts"), hash: "#contacts/borys" });
  s.open();
  assert.equal(s.title(), "Borys");
  assert.equal(s.location.hash, "#contacts/borys");
  s.pick("anna");
  assert.equal(s.location.hash, "#contacts/anna");
});

test("та сама людина ще раз: листування лишається до нової відповіді, а збій його не стирає", async () => {
  const s = await listed();
  s.pick("anna");
  await s.answer("/api/warmup/history", { entries: [{ kind: "message", direction: "in", body: "Привіт" }] });
  await s.answer("/api/contacts/anna", { contact: ANNA });
  s.open();
  await tick();
  assert.match(s.card(), /Привіт/);
  assert.doesNotMatch(s.card(), /Читаємо листування/);
  await s.fail("/api/warmup/history", "прогрів мовчить");
  assert.match(s.card(), /прогрів мовчить[\s\S]*data-contact-again="history"[\s\S]*Привіт/);
});

test("збій списку лишає показаних людей і дає «Повторити»; під іншою папкою чужих людей нема", async () => {
  const first = await listed();
  const s = page({ saved: { ...first.screens.get("contacts"), foldersAt: 0 } });
  s.open();
  await s.fail("/api/contacts/folders", "CRM не відповіла");
  assert.match(s.list(), /CRM не відповіла[\s\S]*data-contacts-again[\s\S]*Anna/);
  s.againList();
  await s.answer("/api/contacts/folders", { folders: [{ id: "f-2", name: "Інша", contactCount: 1 }] });
  await s.fail("/api/contacts?", "збій сторінки");
  assert.match(s.list(), /збій сторінки/);
  assert.doesNotMatch(s.list(), /Anna/);
});

test("телефон: вибір переводить до картки цієї людини, а порожня картка місця не займає", async () => {
  const phone = await listed({ narrow: true });
  assert.match(phone.card(), /^<div class="empty-state">/);
  phone.pick("anna");
  assert.deepEqual(phone.scrolled, ["Anna"]);
  assert.doesNotMatch(phone.card(), /^<div class="empty-state">/);
  const desk = await listed();
  desk.pick("anna");
  assert.deepEqual(desk.scrolled, []);
  assert.match(css, /@media \(max-width: 900px\) \{[^@]*\.contacts-detail:has\(#contactCardBody > \.empty-state\) \{ display: none; \}/);
});
