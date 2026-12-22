import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

/**
 * Сторінка 03 «Розмови LinkedIn» (таск 8aa7ef3a). Відповідь іде справжнім людям: повідомлення йде лише
 * тій людині, чия картка й текст на екрані, а пізня відповідь, чернетка чи помилка попередньої на нову
 * не лягає. Обидва модулі виконуються цілими з підробленою мережею й документом; patchHtml тут лише
 * кладе HTML у вузол — що він міняє саме змінене, доводить patch-html.test.mjs.
 */
const read = (path) => readFileSync(new URL(`../app/${path}`, import.meta.url), "utf8");
const moduleCode = (path) => read(path).replace(/^import (?:[^;"]|\n)*?from "[^"]+";\n/gm, "").replace(/^export /gm, "");
const settle = async () => { for (let round = 0; round < 10; round += 1) await new Promise((resolve) => setImmediate(resolve)); };
const escape = (value) => String(value ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const unescape = (value) => value.replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

function network() {
  const asked = [];
  const api = (path, options = {}) => new Promise((resolve, reject) => asked.push({ path, body: options.body ? JSON.parse(options.body) : null, resolve, reject }));
  const find = (part) => asked.filter((row) => row.path.includes(part));
  const finish = async (row, payload) => { payload instanceof Error ? row.reject(payload) : row.resolve(payload); await settle(); };
  return { asked, api, find, finish };
}

/* ── «До роботи» ─────────────────────────────────────────────────────────── */

const ping = (id, name) => ({ pingId: id, name, block: "replies", channel: "thread", accountId: "acc", accountName: "Mary", threadKey: `t-${id}`, contactId: `c-${id}`, dueDay: "2026-12-22", reasonTitle: "Відповісти", preview: { direction: "in", body: `Питання ${name}` } });
const ANNA = ping("a", "Анна");
const BORIS = ping("b", "Борис");
const CLARA = ping("c", "Клара");
const queueOf = (...items) => ({ configured: true, today: "2026-12-22", blocks: { replies: items, first: [], overdue: [], today: [] }, later: [], notLeadBases: [["vendor", "Вендор"]] });
const talk = (item, draft = "") => ({ item, messages: [{ direction: "in", body: `Розмова: ${item.name}` }], draft: draft ? { text: draft } : null, campaigns: [] });

async function work({ phone = false, stored = {}, queue = queueOf(ANNA, BORIS, CLARA) } = {}) {
  const net = network();
  const listeners = {};
  const store = new Map(Object.entries(stored));
  let html = "";
  // Поле — той самий вузол, доки той самий пінг: як у patchHtml, набране не стирається саме.
  let area = null;
  const thread = { scrollTop: 0, scrollHeight: 700, offsetParent: {}, key: "" };
  const host = {
    querySelectorAll: () => [],
    querySelector: (selector) => {
      if (selector === "#todayText") return area;
      if (selector === ".today-thread") return html.includes("today-thread") ? thread : null;
      return null;
    }
  };
  const draw = (target, next) => {
    if (target !== host) return;
    html = next;
    const field = /<textarea id="todayText"[^>]*data-ping="([^"]*)"[^>]*>([\s\S]*?)<\/textarea>/.exec(next);
    if (!field) area = null;
    else if (area?.dataset.ping !== field[1]) area = { id: "todayText", dataset: { ping: field[1] }, value: unescape(field[2]), focus() {} };
    const key = /data-key="thread:([^"]*)"/.exec(next)?.[1] || "";
    if (key !== thread.key) Object.assign(thread, { key, scrollTop: 0 });
  };
  const hooks = {};
  let reset;
  const window = { localStorage: { getItem: (key) => store.get(key) ?? null, setItem: (key, value) => store.set(key, value) }, scrollY: 0, scrollTo() {} };
  const context = vm.createContext({
    window, setTimeout: () => 0, clearTimeout() {}, queueMicrotask,
    matchMedia: () => ({ matches: phone }),
    document: { addEventListener: (type, work) => { (listeners[type] ||= []).push(work); }, getElementById: (id) => (id === "todayRoot" ? host : id === "todayText" ? area : null), querySelector: () => null, querySelectorAll: () => [] },
    api: net.api, patchHtml: draw, escapeAttr: escape, escapeHtml: escape, refreshIcons() {}, uaPlural: (count, one, few, many) => many,
    onScreen: (_, given) => Object.assign(hooks, given), onCacheReset: (hook) => { reset = hook; }, getCacheScope: () => "me", recallRead: () => undefined, rememberRead() {}, recallScreen: () => null, rememberScreen() {},
    segmentedHtml: () => "", connectInboxWork() {}, renderWarmupInbox() {}, warmupAccountsNeedingPerson: () => [], warmupThreadAiLabel: () => null, warmupThreadTotal: () => 3, showWarmupInboxThread() {},
    warmupGoesOutText: () => "за кілька хвилин", warmupMessageHtml: (message) => `<li>${escape(message.body)}</li>`, warmupProfileUrl: () => null,
    showContactCard() {}, warmupState: { inbox: {} }, createCampaignFor() {}, leaveNewContacts() {}, openNewContacts() {}
  });
  vm.runInContext(moduleCode("screens/today.js"), context);
  const press = (dataset) => { for (const listener of listeners.click.slice(1)) listener({ target: { closest: (selector) => (selector === "#todayRoot [data-today]" ? { dataset, closest: () => null } : selector === ".today-filter" ? {} : null) } }); return settle(); };
  const page = {
    ...net, press, reset: () => reset(), state: vm.runInContext("today", context), thread,
    html: () => html, area: () => area,
    /** Права частина: картка без списку черги. */
    card: () => html.slice(html.indexOf('<article class="today-work">')),
    list: () => html.slice(html.indexOf('<aside class="today-queue">'), html.indexOf('<article class="today-work">')),
    open: (id) => press({ today: "select", id }),
    type: (text) => { area.value = text; for (const listener of listeners.input) listener({ target: area }); },
    // Кнопку беремо з намальованого: кому вона пише, вирішує екран.
    send: () => press({ today: "send", ping: /data-today="send" data-ping="([^"]*)"/.exec(html)?.[1] }),
    detail: async (item, payload = talk(item, `Чернетка: ${item.name}`)) => net.finish(net.find(`/item?pingId=${item.pingId}`).at(-1), payload),
    store
  };
  hooks.open();
  await settle();
  await net.finish(net.find("/api/today?").at(-1), queue);
  return page;
}

test("вибір людини: її каркас одразу, з рядка списку, а поле закрите, доки не прийде розмова", async () => {
  const page = await work();
  await page.detail(ANNA);
  assert.match(page.card(), /Розмова: Анна/);
  await page.open("b");
  assert.match(page.card(), /data-key="main:b" data-screen-pending/);
  assert.match(page.card(), /<strong>Борис<\/strong>/);
  assert.doesNotMatch(page.card(), /Анна/);
  assert.match(page.card(), /<textarea id="todayText"[^>]*disabled/);
  await page.send();
  assert.equal(page.find("/inbox/reply").length, 0, "у каркас надіслати не можна");
  await page.detail(BORIS);
  assert.equal(page.area().value, "Чернетка: Борис");
  assert.doesNotMatch(page.card(), /data-screen-pending/);
});

test("пізня відповідь: розмова, чернетка й помилка попередньої людини не лягають на нову", async () => {
  const page = await work();
  await page.detail(ANNA, talk(ANNA)); // без готової чернетки — модель пише
  const annaDraft = page.find("/api/today/draft").at(-1);
  await page.press({ today: "detail-retry" });
  const annaTalk = page.find("/item?pingId=a").at(-1);
  await page.open("b");
  await page.detail(BORIS, talk(BORIS));
  const borisDraft = page.find("/api/today/draft").at(-1);
  await page.finish(annaTalk, talk(ANNA, "Чернетка: Анна"));
  await page.finish(annaDraft, new Error("модель упала на Анні"));
  assert.match(page.card(), /Розмова: Борис/);
  assert.doesNotMatch(page.card(), /Анн/);
  assert.equal(page.area().value, "");
  assert.match(page.card(), /Пишу…/, "чернетка Бориса ще пишеться");
  await page.finish(borisDraft, { draft: { text: "Борисе, вітаю" } });
  assert.equal(page.area().value, "Борисе, вітаю");
  await page.send();
  assert.deepEqual(page.find("/inbox/reply")[0].body, { accountId: "acc", threadKey: "t-b", text: "Борисе, вітаю", followUp: false });
});

test("розмова попередньої, що не прочиталась запізно, не стає помилкою нової", async () => {
  const page = await work();
  const anna = page.find("/item?pingId=a").at(-1);
  await page.open("b");
  await page.finish(anna, new Error("збій Анни"));
  assert.doesNotMatch(page.card(), /збій Анни/);
  assert.match(page.card(), /data-screen-pending/);
});

test("одне натискання — одне повідомлення; після вдалої відправки одразу наступна людина з порожнім полем, звірка у фоні", async () => {
  const page = await work();
  await page.detail(ANNA);
  page.type("Лист для Анни");
  const field = page.area();
  page.send();
  await page.send();
  assert.equal(page.find("/inbox/reply").length, 1);
  assert.match(page.card(), /readonly/);
  await page.finish(page.find("/inbox/reply")[0], { goesOutNow: true });
  assert.equal(page.find("/api/today/refresh").length, 1);
  assert.match(page.card(), /<strong>Борис<\/strong>/, "звірка ще йде, а людина вже наступна");
  assert.notEqual(page.area(), field, "поле нової людини — інший вузол");
  assert.equal(page.area().value, "");
  assert.doesNotMatch(page.list(), /data-id="a"/);
  assert.match(page.card(), /Анна: погоджено, піде за кілька хвилин/);
  await page.detail(BORIS);
  page.type("Пишу Борису");
  // Черга, у якій Анну ще не звірено, не повертає її; картка й текст Бориса на місці.
  await page.finish(page.find("/api/today/refresh")[0], {});
  await page.finish(page.find("/api/today?").at(-1), queueOf(ANNA, BORIS, CLARA));
  assert.doesNotMatch(page.list(), /data-id="a"/);
  assert.equal(page.area().value, "Пишу Борису");
  assert.equal(page.find("/item?pingId=b").length, 1, "фонова звірка картку не перечитує");
  // Анна написала знову — це вже інша відповідь, і вона в черзі.
  page.press({ today: "reload" });
  await page.finish(page.find("/api/today?").at(-1), queueOf({ ...ANNA, preview: { direction: "in", body: "Ще питання" } }, BORIS));
  assert.match(page.list(), /data-id="a"/);
});

test("надіслане не лишається в полі, навіть коли людина та сама й поле у фокусі", async () => {
  const page = await work({ queue: queueOf(ANNA) });
  await page.detail(ANNA);
  page.type("Надісланий текст");
  await page.send();
  await page.finish(page.find("/inbox/reply")[0], {});
  assert.doesNotMatch(page.html(), /Надісланий текст/);
  assert.doesNotMatch(page.store.get("outbound.workspace.v1"), /Надісланий текст/);
  // Та сама картка: стан порожній, а у вузлі лишилось набране — поле очищується.
  const same = await work({ queue: queueOf(ANNA) });
  await same.detail(ANNA);
  same.area().value = "набране поза станом";
  await same.press({ today: "own-text" });
  assert.equal(same.area().value, "");
});

test("помилка після переходу: називає людину, текст чекає в її розмові, а нова картка не зачеплена", async () => {
  const page = await work();
  await page.detail(ANNA);
  page.type("Важливе для Анни");
  await page.send();
  await page.open("b");
  await page.detail(BORIS);
  page.type("Моє для Бориса");
  assert.match(page.card(), /data-today="send" data-ping="b"[^>]*disabled/, "поки одне йде, друге не натиснути");
  await page.finish(page.find("/inbox/reply")[0], new Error("акаунт на паузі"));
  assert.match(page.card(), /Анна: повідомлення не надіслано\. акаунт на паузі Текст збережено в цій розмові\./);
  assert.match(page.card(), /<strong>Борис<\/strong>/);
  assert.equal(page.area().value, "Моє для Бориса");
  assert.match(page.list(), /data-id="a"/, "Анна досі в черзі");
  await page.open("a");
  await page.detail(ANNA);
  assert.equal(page.area().value, "Важливе для Анни");
  await page.open("b");
  await page.detail(BORIS);
  assert.equal(page.area().value, "Моє для Бориса");
});

test("успіх після переходу: відкрита людина, її текст і чернетка лишаються", async () => {
  const page = await work();
  await page.detail(ANNA);
  await page.send();
  await page.open("c");
  await page.detail(CLARA);
  page.type("Текст для Клари");
  await page.finish(page.find("/inbox/reply")[0], {});
  assert.match(page.card(), /<strong>Клара<\/strong>/);
  assert.equal(page.area().value, "Текст для Клари");
  await page.send();
  assert.deepEqual(page.find("/inbox/reply").map((row) => [row.body.threadKey, row.body.text]), [["t-a", "Чернетка: Анна"], ["t-c", "Текст для Клари"]]);
  assert.equal(page.find("/drafts/sent")[0].body.draftText, "Чернетка: Анна");
});

test("набране, поки модель переписує, не затирається її варіантом", async () => {
  const page = await work();
  await page.detail(ANNA);
  await page.press({ today: "rewrite" });
  page.type("Уже пишу сам");
  await page.finish(page.find("/api/today/draft").at(-1), { draft: { text: "Варіант моделі" } });
  assert.equal(page.area().value, "Уже пишу сам");
  await page.press({ today: "rewrite" });
  await page.finish(page.find("/api/today/draft").at(-1), { draft: { text: "Варіант моделі" } });
  assert.equal(page.area().value, "Варіант моделі");
});

test("нова людина — з останнього повідомлення, перечитування місця читання не міняє", async () => {
  const page = await work();
  await page.detail(ANNA);
  assert.equal(page.thread.scrollTop, 700);
  page.thread.scrollTop = 120;
  await page.press({ today: "detail-retry" });
  await page.detail(ANNA);
  assert.equal(page.thread.scrollTop, 120);
});

test("збій оновлення черги лишає список і картку, поруч — «Спробувати ще раз»", async () => {
  const page = await work();
  await page.detail(ANNA);
  page.press({ today: "reload" });
  await page.finish(page.find("/api/today?").at(-1), new Error("збій"));
  assert.match(page.html(), /Черга не оновилась: збій[\s\S]*data-today="reload">Спробувати ще раз/);
  assert.match(page.list(), /data-id="b"/);
  assert.match(page.card(), /Розмова: Анна/);
});

test("телефон: список і картка по черзі; сховану картку прочитаною не позначаємо", async () => {
  const page = await work({ phone: true });
  await page.detail(ANNA);
  assert.doesNotMatch(page.html(), /has-card/);
  assert.equal(page.find("/inbox/read").length, 0);
  await page.open("a");
  assert.match(page.html(), /today-layout has-card/);
  assert.match(page.card(), /data-today="back"[\s\S]*Назад до списку/);
  assert.equal(page.find("/inbox/read").length, 1);
  await page.press({ today: "back" });
  assert.doesNotMatch(page.html(), /has-card/);
  const css = read("styles/today.css");
  const rules = css.slice(css.lastIndexOf("Телефон (таск 8aa7ef3a)"));
  assert.match(rules, /\.today-layout:not\(\.has-card\) \.today-work,\n  \.today-layout\.has-card \.today-queue,/);
});

test("інший вхід: ні текстів, ні розмови, ні помилки попередньої людини", async () => {
  const page = await work();
  await page.detail(ANNA);
  page.type("Приватне");
  await page.send();
  page.reset();
  const aborted = Object.assign(new Error("Session changed"), { name: "AbortError" });
  await page.finish(page.find("/inbox/reply")[0], aborted);
  assert.equal(page.state.text, "");
  assert.equal(page.state.drafts.size, 0);
  assert.equal(page.state.notice, "");
  assert.equal(page.state.sending, "");
});

/* ── «Усі розмови» ───────────────────────────────────────────────────────── */

const row = (key, name) => ({ accountId: "acc", threadKey: key, accountIdentity: "Mary", unread: false, participant: { name, headline: "Growth" }, crmContactId: `c-${key}`, lastMessage: { direction: "in", body: `Останнє: ${name}`, sentAt: new Date().toISOString() } });
const threadOf = (key, name) => ({ thread: row(key, name), messages: [{ direction: "in", body: `Розмова: ${name}` }], outbox: [], reply: { canWrite: true, limit: 2000 } });

function all() {
  const net = network();
  const nodes = {};
  const node = (id) => (nodes[id] ||= { id, innerHTML: "", value: "", textContent: "", className: "", hidden: false, disabled: false, scrollTop: 0, scrollHeight: 900, offsetParent: {}, listeners: {}, classList: { toggle() {}, contains: () => true }, setAttribute() {}, addEventListener(type, work) { this.listeners[type] = work; } });
  const sides = [];
  const inbox = { threads: [row("a", "Анна"), row("b", "Борис")], accounts: [], unread: 0, sync: null, ready: true, available: true, error: "", openAccountId: null, openThreadKey: null, open: null, openError: "" };
  const context = vm.createContext({
    setInterval: () => 0, clearInterval() {}, setTimeout: () => 0, window: {},
    document: { visibilityState: "visible", getElementById: node, querySelector: () => null, addEventListener() {} },
    warmupState: { inbox, profiles: [], unreadReplies: 0 }, warmupApi: net.api, authState: { authenticated: true },
    escapeAttr: escape, escapeHtml: escape, patchHtml: (target, html) => { target.innerHTML = html; }, refreshIcons() {}, segmentedHtml: () => "", uaPlural: (count, one, few, many) => many, warmupCount: String,
    onScreen() {}, onWorkspaceEnter() {}, onCacheReset() {}, getCacheScope: () => "me", showContactCard() {}, WARMUP_OUTREACH_LABEL: {}, WARMUP_OUTREACH_TONE: {}, recallWarmupInbox() {}, rememberWarmupInbox() {}, renderWarmupProfiles() {}
  });
  vm.runInContext(moduleCode("screens/inbox.js"), context);
  const get = (name) => vm.runInContext(name, context);
  get("connectInboxWork")({ opened: (open) => sides.push(open) });
  return {
    ...net, inbox, node, sides, get,
    open: (key) => { void get("openWarmupThread")("acc", key); return settle(); },
    answer: (key, payload) => net.finish(net.find(`threadKey=${key}&`).at(-1), payload),
    type: (text) => { node("warmupInboxReplyText").value = text; node("warmupInboxReplyText").listeners.input({ target: node("warmupInboxReplyText") }); },
    send: () => { node("warmupInboxReply").listeners.submit({ preventDefault() {} }); return settle(); }
  };
}

test("«Усі розмови»: каркас із рядка, поле й колонка дій стоять одразу, розмова — з останнього повідомлення", async () => {
  const page = all();
  await page.open("a");
  const pane = page.node("warmupInboxThread");
  const area = page.node("warmupInboxReplyText");
  assert.match(pane.innerHTML, /<strong>Анна<\/strong>[\s\S]*Відкриваємо розмову/);
  assert.equal(page.node("warmupInboxReply").hidden, false);
  assert.equal(area.disabled, true);
  assert.equal(page.sides.at(-1).loading, true);
  area.value = "не туди";
  await page.send();
  assert.equal(page.find("/inbox/reply").length, 0, "розмови ще нема — надсилати нема кому");
  await page.answer("a", threadOf("a", "Анна"));
  assert.equal(pane.scrollTop, 900);
  assert.equal(area.disabled, false);
  assert.equal(area.value, "");
  pane.scrollTop = 300;
  page.get("renderWarmupInbox")();
  assert.equal(pane.scrollTop, 300);
});

test("«Усі розмови»: помилка після переходу називає людину, текст чекає в її розмові, нова не зачеплена", async () => {
  const page = all();
  const area = page.node("warmupInboxReplyText");
  await page.open("a"); await page.answer("a", threadOf("a", "Анна"));
  page.type("Для Анни");
  page.send(); await page.send();
  assert.equal(page.find("/inbox/reply").length, 1);
  await page.open("b"); await page.answer("b", threadOf("b", "Борис"));
  assert.equal(area.disabled, false, "поле Бориса не закрите через Анну");
  page.type("Для Бориса");
  await page.finish(page.find("/inbox/reply")[0], new Error("акаунт на паузі"));
  assert.match(page.node("warmupInboxReplyHint").textContent, /^Анна: відповідь не надіслано\. акаунт на паузі/);
  assert.equal(area.value, "Для Бориса");
  await page.send();
  assert.deepEqual(page.find("/inbox/reply")[1].body, { accountId: "acc", threadKey: "b", text: "Для Бориса" });
  await page.open("a"); await page.answer("a", threadOf("a", "Анна"));
  assert.equal(area.value, "Для Анни");
});

test("«Усі розмови»: пізній успіх не чіпає поля іншої розмови, і кнопка в ній знову працює", async () => {
  const page = all();
  const area = page.node("warmupInboxReplyText");
  await page.open("a"); await page.answer("a", threadOf("a", "Анна"));
  page.type("Для Анни"); await page.send();
  await page.open("b"); await page.answer("b", threadOf("b", "Борис"));
  page.type("Для Бориса");
  assert.equal(page.node("warmupInboxReplySend").disabled, true);
  await page.finish(page.find("/inbox/reply")[0], {});
  assert.equal(area.value, "Для Бориса");
  assert.equal(page.node("warmupInboxReplySend").disabled, false);
  assert.equal(page.get("inboxDrafts").has("acc|a"), false);
});

test("«Усі розмови»: збій оновлення не ховає ні списку, ні відкритої розмови", async () => {
  const page = all();
  await page.open("a"); await page.answer("a", threadOf("a", "Анна"));
  void page.get("loadWarmupInbox")(); await settle();
  await page.finish(page.asked.filter((ask) => ask.path === "/inbox").at(-1), new Error("збій"));
  assert.equal(page.inbox.threads.length, 2);
  assert.equal(page.node("warmupInboxLayout").hidden, false);
  assert.match(page.node("warmupInboxNotice").innerHTML, /Розмови не оновились: збій[\s\S]*data-warmup-inbox-again/);
  void page.get("openWarmupThread")("acc", "a", { refresh: true }); await settle();
  await page.answer("a", new Error("збій"));
  assert.match(page.node("warmupInboxThread").innerHTML, /Розмова: Анна[\s\S]*Розмова не оновилась: збій/);
});
