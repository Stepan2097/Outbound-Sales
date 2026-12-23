import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

// Сторінка «Скриньки й прогрів» (таск 8aa7ef3a): дія стосується лише пошти свого рядка, помилка
// не схожа на успіх, каркас із «—», свіжа відповідь не чіпає набраного. Виконуються обидва модулі
// екрана; підроблені лише сторінка й мережа (patchHtml у браузері перевіряє patch-html.test.mjs).

const read = (path) => readFileSync(new URL(`../app/${path}`, import.meta.url), "utf8");
const source = (path) => read(path).replace(/^import \{[^}]*\} from "[^"]+";\n/gm, "").replace(/^export \{[^}]*\};\n/gm, "").replace(/^export /gm, "");
const ACCOUNTS = ["accounts", "accountActionsHtml", "accountNotesHtml", "accountsNoticeHtml", "addButtonHtml", "addDialogHtml", "afterAccountsRender", "bindAccounts", "loadAccounts", "noteWrite", "onAccountsChange", "openAddMailbox", "readAccountsReturn", "readPage", "tagEditorHtml"];

const ANNA = "anna@x.com";
const BORYS = "borys@x.com";
const CLARA = "clara@x.com";
const row = (email, extra = {}) => ({ email, domain: "x.com", role: "cold", tags: ["Розсилка"], status: "never", plannedToday: 5, firstsToday: 1, repliesToday: 0, repliesReceived: 2, repliesSent: 1, sent: 10, landedInSpam: 1, rescued: 1, coldToday: 0, limit: 5, coldAllowed: 5, startedAt: null, pausedAt: null, lastError: null, ...extra });
const warmup = (rows = [row(ANNA), row(BORYS, { status: "running" }), row(CLARA)], extra = {}) => ({ mode: { text: "" }, halted: false, rows, removed: [], log: [], plan: { start: 3, step: 2, max: 20 }, planBounds: { start: [1, 10], step: [0, 10], max: [1, 40] }, tagCatalog: ["Розсилка", "Прогрів"], canChange: true, rescueRefused: null, ...extra });
const google = (mailboxes = []) => ({ configured: true, domainKey: false, canManage: true, mailboxes, tagCatalog: [] });
const signed = (email, extra = {}) => ({ email, via: "google", status: "ok", canModify: true, error: null, ...extra });

function screen() {
  const asked = [];
  const on = {};
  const resets = [];
  const saved = [];
  const page = { html: "", addEventListener: (type, run) => { (on[type] ||= []).push(run); } };
  const dialog = { html: "", open: false, showModal() { this.open = true; } };
  let hooks;
  const window = { location: { hash: "", pathname: "/", search: "", assign(url) { this.went = url; } }, history: { replaceState() {} }, confirm: () => true };
  const context = vm.createContext({
    window, console, Date, encodeURIComponent, decodeURIComponent,
    FormData: class { constructor(form) { this.form = form; } entries() { return Object.entries(this.form.values); } },
    document: { getElementById: (id) => ({ mailWarmupRoot: page, mailAccountsDialog: dialog })[id] || null, addEventListener() {}, querySelector: () => null },
    answerTurn: () => { let current = 0; return { next: () => (current += 1), is: (mine) => mine === current }; },
    api: (path, options = {}) => new Promise((resolve, reject) => asked.push({ path, stale: Boolean(options.stale), method: options.method || "GET", body: options.body ? JSON.parse(options.body) : null, resolve, reject })),
    escapeHtml: String, escapeAttr: String, refreshIcons() {}, uaPlural: (count, one, few, many) => many,
    onScreen: (view, given) => { hooks = given; },
    onCacheReset: (run) => resets.push(run),
    rememberRead: (path, value) => saved.push({ path, value }),
    patchHtml: (target, html) => { if (target) target.html = html; }
  });
  vm.runInContext(`const { ${ACCOUNTS.join(", ")} } = (() => { ${source("screens/mail-accounts.js")}\nreturn { ${ACCOUNTS.join(", ")} }; })();\n${source("screens/mail-warmup.js")}`, context);
  const settle = async () => { for (let round = 0; round < 6; round += 1) await new Promise((resolve) => setImmediate(resolve)); };
  const fire = (type, target) => { for (const run of on[type]) run({ target, preventDefault() {} }); };
  const last = (path, method = "GET") => asked.filter((item) => item.path === path && item.method === method).at(-1);
  return {
    page, dialog, asked, hooks, window, saved, last, settle,
    reset: () => { for (const run of resets) run(); },
    get: (name) => vm.runInContext(name, context),
    // Кнопка: `closest` знаходить лише свій атрибут, як у справжній розмітці.
    click(attribute, value = "") {
      const name = attribute.replace(/-(\w)/g, (_, letter) => letter.toUpperCase());
      const node = { dataset: { [name]: value }, hasAttribute: (key) => key === `data-${attribute}` };
      fire("click", { closest: (what) => (what.split(",").some((part) => part.trim() === `[data-${attribute}]`) ? node : null) });
    },
    choose(attribute, email, value) {
      const name = attribute.replace(/-(\w)/g, (_, letter) => letter.toUpperCase());
      const node = { dataset: { [name]: email }, value };
      fire("change", { id: "", closest: (what) => (what === `[data-${attribute}]` ? node : null) });
    },
    typePlan: (name, value) => fire("input", { name, value, form: { id: "mailWarmupPlan" } }),
    savePlan: (values) => fire("submit", { id: "mailWarmupPlan", values, closest: () => null }),
    async answer(path, data, method = "GET") { last(path, method).resolve(data); await settle(); },
    async fail(path, message, method = "GET", status = 500) { last(path, method).reject(Object.assign(new Error(message), { status })); await settle(); }
  };
}

const ROWS = "/api/esp/warmup";
const GOOGLE = "/api/esp/oauth/google";
const rowHtml = (html, email) => new RegExp(`<tr class="warmup-mail-row" data-key="${email}">[\\s\\S]*?</tr>`).exec(html)?.[0] || "";
const locked = (html, email) => / disabled/.test(rowHtml(html, email));

async function ready(options = {}) {
  const view = screen();
  view.hooks.open();
  await view.answer(ROWS, warmup(options.rows, options.extra));
  await view.answer(GOOGLE, google(options.mailboxes || [signed(ANNA), signed(BORYS), signed(CLARA)]));
  return view;
}

test("перше відкриття: каркас із «—», таблиця не чекає на підключення", async () => {
  const view = screen();
  view.hooks.open();
  for (const text of ["Додати пошту", "План прогріву", "Гріються", "Холодних листів", "<strong>—</strong>"]) assert.ok(view.page.html.includes(text), text);
  assert.doesNotMatch(view.page.html, /undefined|NaN|<strong>0/);
  assert.doesNotMatch(view.page.html, /Що робив прогрів/, "журнал не стоїть під таблицею, яка його виштовхне");
  assert.ok(view.asked.every((item) => item.stale), "бачене минулого разу показується одразу");
  await view.answer(ROWS, warmup());
  assert.match(view.page.html, /Що робив прогрів/);
  assert.ok(rowHtml(view.page.html, ANNA), "рядки стоять до відповіді про підключення");
  assert.match(rowHtml(view.page.html, ANNA), /acc-icon-place/, "місце під кнопку вже є");
  await view.answer(GOOGLE, google([signed(ANNA)]));
  assert.match(rowHtml(view.page.html, ANNA), /data-acc-check="anna@x\.com"/);
});

test("дія йде лише своїй пошті й блокує лише її рядок", async () => {
  const view = await ready();
  view.click("warmup-start", ANNA);
  assert.deepEqual(view.last("/api/esp/warmup/start", "POST").body, { mailbox: ANNA });
  assert.ok(locked(view.page.html, ANNA));
  assert.ok(!locked(view.page.html, BORYS) && !locked(view.page.html, CLARA));
  view.click("warmup-start", ANNA);
  assert.equal(view.asked.filter((item) => item.method === "POST").length, 1, "друге натискання нічого не шле");
  view.click("warmup-pause", BORYS);
  assert.deepEqual(view.last("/api/esp/warmup/pause", "POST").body, { mailbox: BORYS });

  await view.answer("/api/esp/warmup/start", { changed: [ANNA], refused: [] }, "POST");
  assert.match(rowHtml(view.page.html, ANNA), /data-warmup-pause/, "підтверджене видно одразу");
  assert.match(rowHtml(view.page.html, BORYS), /data-warmup-pause/);
  const early = view.last(ROWS);
  assert.equal(early.stale, false, "після запису збережена відповідь не береться");
  await view.answer("/api/esp/warmup/pause", { changed: [BORYS], refused: [] }, "POST");
  await view.answer(ROWS, warmup([row(ANNA, { status: "running" }), row(BORYS, { status: "paused" }), row(CLARA)]));
  early.resolve(warmup([row(ANNA, { status: "running" }), row(BORYS, { status: "running" }), row(CLARA)]));
  await view.settle();
  assert.match(rowHtml(view.page.html, BORYS), /data-warmup-start/, "запізніле читання паузи не скасовує");
  assert.equal(view.saved.at(-1).path, ROWS);
});

test("прибирання, повернення, зняття з паузи й перевірка називають пошту свого рядка", async () => {
  const view = await ready();
  view.window.confirm = () => false;
  view.click("warmup-remove", CLARA);
  assert.equal(view.asked.filter((item) => item.method === "POST").length, 0, "без згоди нічого не йде");
  view.window.confirm = (text) => text.includes(CLARA);
  view.click("warmup-remove", CLARA);
  assert.deepEqual(view.last("/api/esp/warmup/remove", "POST").body, { mailbox: CLARA });
  view.click("warmup-restore", BORYS);
  assert.deepEqual(view.last("/api/esp/warmup/restore", "POST").body, { mailbox: BORYS });
  view.click("warmup-unpause", ANNA);
  assert.deepEqual(view.last("/api/esp/senders/status", "POST").body, { email: ANNA, status: "active", reason: "знято з паузи вручну" });
  view.click("acc-check", ANNA);
  view.click("acc-check", BORYS);
  const checks = view.asked.filter((item) => item.path.endsWith("/check"));
  assert.deepEqual(checks.map((item) => item.body.mailbox), [ANNA, BORYS]);
  checks[1].resolve({ ok: false, error: "відмова Google" }); await view.settle();
  assert.match(rowHtml(view.page.html, BORYS), /is-bad">відмова Google/);
  assert.doesNotMatch(rowHtml(view.page.html, ANNA), /відмова Google/);
});

test("помилка дії червона, лишається у своєму рядку й переживає перечитування та чужий успіх", async () => {
  const view = await ready();
  view.click("warmup-start", ANNA);
  await view.fail("/api/esp/warmup/start", "домен не готовий", "POST", 400);
  assert.match(view.page.html, /esp-notice is-bad" data-key="notice" role="alert">anna@x\.com: домен не готовий/);
  await view.answer(ROWS, warmup());
  await view.answer(GOOGLE, google());
  assert.match(view.page.html, /esp-notice is-bad" data-key="notice"/, "успішне читання помилку не стирає");
  view.click("warmup-pause", BORYS);
  await view.answer("/api/esp/warmup/pause", { changed: [BORYS], refused: [] }, "POST");
  assert.match(view.page.html, /esp-notice is-ok" data-key="notice" role="status">borys/);
  assert.match(rowHtml(view.page.html, ANNA), /role="alert">домен не готовий/);
  assert.doesNotMatch(rowHtml(view.page.html, BORYS), /домен не готовий/);
});

test("невдале оновлення не стирає таблиці й має «Повторити»; без права — лише пояснення", async () => {
  const view = await ready();
  view.click("warmup-refresh");
  await view.fail(ROWS, "збій");
  assert.ok(rowHtml(view.page.html, ANNA));
  assert.match(view.page.html, /data-key="read-error" role="alert">Не оновилось, показано попереднє: збій <button[^>]*data-warmup-refresh/);
  await view.fail(GOOGLE, "збій входу");
  assert.match(view.page.html, /збій входу <button[^>]*data-acc-again/);
  assert.match(rowHtml(view.page.html, ANNA), /data-acc-check/, "показані підключення лишаються");
  view.click("warmup-refresh");
  await view.fail(ROWS, "ні", "GET", 403);
  assert.match(view.page.html, /дає адміністратор/);
  assert.doesNotMatch(view.page.html, /Повторити|anna@x/);
});

test("«Призначення» й ліміт: вибране видно одразу, відмова повертає справжнє", async () => {
  const view = await ready();
  view.choose("warmup-cold-limit", ANNA, "12");
  assert.deepEqual(view.last("/api/esp/warmup/cold-limit", "POST").body, { mailbox: ANNA, limit: 12 });
  assert.match(rowHtml(view.page.html, ANNA), /value="12"/);
  assert.match(rowHtml(view.page.html, BORYS), /value="5"/);
  await view.fail("/api/esp/warmup/cold-limit", "забагато", "POST", 400);
  assert.match(rowHtml(view.page.html, ANNA), /value="5"/);
  view.choose("warmup-role", BORYS, "warmup");
  assert.deepEqual(view.last("/api/esp/warmup/role", "POST").body, { mailbox: BORYS, role: "warmup" });
  assert.match(rowHtml(view.page.html, BORYS), /value="warmup" selected/);
  assert.match(rowHtml(view.page.html, CLARA), /value="cold" selected/);
});

test("набрані числа плану переживають свіжу відповідь і відмову, а після збереження відпускаються", async () => {
  const view = await ready();
  view.typePlan("start", "7");
  view.hooks.fresh();
  await view.answer(ROWS, warmup(undefined, { plan: { start: 4, step: 2, max: 20 } }));
  assert.match(view.page.html, /name="start"[^>]*value="7"/);
  view.savePlan({ start: "7", step: "2", max: "20" });
  await view.fail("/api/esp/warmup/plan", "ні", "POST");
  assert.match(view.page.html, /name="start"[^>]*value="7"/);
  await view.answer(ROWS, warmup());
  await view.answer(GOOGLE, google());
  view.savePlan({ start: "7", step: "2", max: "20" });
  assert.deepEqual(view.last("/api/esp/warmup/plan", "POST").body, { start: "7", step: "2", max: "20" });
  await view.answer("/api/esp/warmup/plan", { plan: { start: 7, step: 2, max: 20 } }, "POST");
  await view.answer(ROWS, warmup(undefined, { plan: { start: 9, step: 2, max: 20 } }));
  assert.match(view.page.html, /name="start"[^>]*value="9"/);
});

test("«Запустити всі» бере показані фільтром і не чіпає тих, над ким уже йде дія; відмови — у рядках", async () => {
  const view = await ready();
  view.click("warmup-remove", CLARA);
  assert.match(view.page.html, /Запустити всі \(1\)/);
  view.click("warmup-start-all");
  assert.deepEqual(view.last("/api/esp/warmup/start", "POST").body, { mailboxes: [ANNA] });
  await view.answer("/api/esp/warmup/start", { changed: [], refused: [{ mailbox: ANNA, reason: "домен не готовий" }] }, "POST");
  assert.match(view.page.html, /is-bad" data-key="notice" role="alert">Запущено: 0; не можна: anna/);
  assert.match(rowHtml(view.page.html, ANNA), /домен не готовий/);
});

test("«Увійти через Google» — кнопка з підписом для своєї пошти; відмова лишається біля неї", async () => {
  const view = await ready({ mailboxes: [signed(ANNA, { status: "broken", error: "доступ відкликано" }), signed(BORYS)] });
  assert.match(rowHtml(view.page.html, ANNA), /data-acc-signin="anna@x\.com"[^>]*><i[^>]*><\/i><span>Увійти через Google<\/span>/);
  assert.doesNotMatch(rowHtml(view.page.html, BORYS), /data-acc-signin/);
  view.click("acc-signin", ANNA);
  assert.deepEqual(view.last(`${GOOGLE}/start`, "POST").body, { mailbox: ANNA });
  await view.fail(`${GOOGLE}/start`, "вхід не почався", "POST");
  assert.match(rowHtml(view.page.html, ANNA), /is-bad">вхід не почався/);
  assert.equal(view.dialog.open, false);
  view.click("acc-signin", ANNA);
  await view.answer(`${GOOGLE}/start`, { url: "https://accounts.google.com/x" }, "POST");
  assert.equal(view.window.location.went, "https://accounts.google.com/x");
});

test("вікно «Додати пошту»: відкривається одразу, до відповіді вхід не натискається й не каже «не налаштовано»", async () => {
  const view = screen();
  view.get("openAddMailbox")();
  view.hooks.open();
  assert.equal(view.dialog.open, true);
  assert.match(view.dialog.html, /data-acc-google disabled/);
  assert.doesNotMatch(view.dialog.html, /не налаштовано/);
  await view.answer(GOOGLE, google());
  assert.doesNotMatch(view.dialog.html, /data-acc-google disabled/);
  assert.match(view.page.html, /<dialog[^>]*id="mailAccountsDialog" data-patch-skip>/, "перемальовування не знімає `open`");
});

test("статистика пошти: шапка одразу, відповідь іншої пошти не лягає під відкриту, збій не стирає днів", async () => {
  const view = await ready();
  const history = (email) => `/api/esp/warmup/history?email=${encodeURIComponent(email)}`;
  const day = { date: "2026-12-20", sent: 41, firsts: 30, replies: 11, cold: 0, inSpam: 0, rescued: 0, repliesReceived: 0 };
  view.click("warmup-history", ANNA);
  assert.match(view.page.html, /data-key="history:anna@x\.com"[\s\S]*За весь час/);
  view.click("warmup-history", BORYS);
  await view.answer(history(ANNA), { days: [day], total: day });
  assert.doesNotMatch(view.page.html, /<b>41<\/b>/);
  await view.answer(history(BORYS), { days: [{ ...day, sent: 52 }], total: day });
  assert.match(view.page.html, /<b>52<\/b>/);
  view.click("warmup-history", BORYS);
  view.click("warmup-history", BORYS);
  await view.fail(history(BORYS), "збій");
  assert.match(view.page.html, /<b>52<\/b>/);
  assert.match(view.page.html, /data-warmup-history-again="borys@x\.com"/);
});

test("інша людина в цій вкладці не бачить пошт і незавершених дій попередньої", async () => {
  const view = await ready();
  view.click("warmup-start", ANNA);
  view.reset();
  await view.fail("/api/esp/warmup/start", "Session changed", "POST");
  view.hooks.open();
  assert.doesNotMatch(view.page.html, /anna@x|Session changed/);
  assert.equal(view.get("mailWarmupState").busy.size, 0);
});

test("ключі рядків — адреси; телефон: картка замість таблиці, статистика гортається у своєму контейнері", async () => {
  const view = await ready();
  const keys = [...view.page.html.matchAll(/<tr[^>]*data-key="([^"]+)"/g)].map((match) => match[1]);
  assert.equal(new Set(keys).size, keys.length);
  assert.equal((view.page.html.match(/<tr/g) || []).length, keys.length + 1, "без ключа лише рядок заголовків");
  const phone = read("styles/mail-warmup.css").split("@media (max-width: 720px)")[1];
  assert.match(phone, /tr\.warmup-mail-row \{\s*display: grid/);
  assert.match(phone, /content: attr\(data-label\)/);
  assert.match(phone, /\.warmup-mail-history table \{\s*min-width: 640px/);
  assert.match(read("styles/mail-warmup.css"), /\.warmup-mail-history \{[^}]*overflow: auto/);
  for (const path of ["mail-warmup", "mail-accounts"]) assert.doesNotMatch(read(`screens/${path}.js`), /innerHTML/);
});
