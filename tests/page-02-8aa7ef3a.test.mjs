import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

import { declaration } from "./app-main-excerpt.mjs";

/**
 * Сторінка 02 «Нові ліди» (таск 8aa7ef3a): цілі модулі екрана проти підробленого документа.
 * patchHtml тут лише кладе HTML у вузол — що він міняє саме змінене, доводить patch-html.test.mjs.
 */

const read = (path) => readFileSync(new URL(`../app/${path}`, import.meta.url), "utf8");
const plain = (source) => source.replace(/^import .*\n/gm, "").replace(/^export /gm, "");
const settle = async () => { for (let round = 0; round < 12; round += 1) await new Promise((resolve) => setImmediate(resolve)); };
const escape = (value) => String(value ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const PAID = /\/api\/(triage\/(next|prepare|photo|enrich(?!-settings)|company|before-call|facebook)|facebook\/)/;

/** Модулі в пісочниці: відповіді на запити й хід часу дає тест. */
function sandbox(sources, { stored = {}, snapshot = null } = {}) {
  const nodes = new Map();
  const node = (id) => {
    if (!nodes.has(id)) nodes.set(id, { id, innerHTML: "", hidden: false, isConnected: true, on: [], querySelector: () => null, addEventListener(type, work) { this.on.push([type, work]); } });
    return nodes.get(id);
  };
  const page = { on: [] };
  const asked = [];
  const log = [];
  const timers = [];
  const memory = { triage: snapshot };
  const core = vm.createContext({});
  vm.runInContext(declaration(plain(read("core.js")), "answerTurn"), core);
  const context = vm.createContext({
    URLSearchParams, CustomEvent: class {},
    window: { localStorage: { getItem: (key) => stored[key] ?? null, setItem: (key, value) => { stored[key] = value; } } },
    document: { getElementById: node, querySelector: () => null, addEventListener: (type, work) => page.on.push([type, work]), dispatchEvent: () => {} },
    setTimeout: (work, ms) => { const timer = { work, ms }; timers.push(timer); return timer; },
    clearTimeout: (timer) => { const at = timers.indexOf(timer); if (at >= 0) timers.splice(at, 1); },
    setInterval: (work, ms) => { const timer = { work, ms, repeat: true }; timers.push(timer); return timer; },
    clearInterval: (timer) => { const at = timers.indexOf(timer); if (at >= 0) timers.splice(at, 1); },
    api: (path, options = {}) => new Promise((resolve, reject) => {
      log.push(`${options.method || "GET"} ${path.split("?")[0]}`);
      asked.push({ path, options, resolve, reject });
    }),
    answerTurn: vm.runInContext("answerTurn", core),
    escapeAttr: escape, escapeHtml: escape, refreshIcons: () => {},
    patchHtml: (target, html) => { target.innerHTML = html; },
    getCacheScope: () => "me", recallScreen: (key) => (memory[key] ? { at: 1, value: memory[key] } : null), rememberScreen: (key, value) => { memory[key] = JSON.parse(JSON.stringify(value)); },
    loadPitchProducts: async () => {}, pitchProducts: () => [], pitchProductChoices: () => [],
    dropdownHtml: ({ id, value, options, placeholder = "", disabled }) => `<div class="dd" data-dd="${id}">${escape(options.find((row) => row.value === value)?.label || placeholder)}${disabled ? " [off]" : ""}</div>`
  });
  for (const source of sources) vm.runInContext(source, context);
  const answer = async (part, payload) => {
    const index = asked.findIndex((row) => row.path.includes(part));
    assert.ok(index >= 0, `не питали ${part}; чекають ${asked.map((row) => row.path).join(", ")}`);
    const [request] = asked.splice(index, 1);
    payload instanceof Error ? request.reject(payload) : request.resolve(payload);
    await settle();
  };
  /** Минуло стільки, скільки чекав кожен відкладений крок із цим інтервалом. */
  const pass = async (ms) => {
    for (const timer of timers.filter((row) => row.ms === ms)) {
      if (!timer.repeat) timers.splice(timers.indexOf(timer), 1);
      timer.work();
    }
    await settle();
  };
  const fire = async (host, type, target) => { for (const [kind, work] of host.on) if (kind === type) work({ target }); await settle(); };
  return { context, node, page, asked, log, timers, memory, stored, answer, pass, fire, get: (name) => vm.runInContext(name, context) };
}

const CARD_SOURCES = () => [plain(read("controls.js")), plain(read("screens/triage-frames.js")), plain(read("screens/first-draft.js")), plain(read("screens/home-triage.js"))];

function conveyor(options = {}) {
  const box = sandbox(CARD_SOURCES(), { ...options, stored: { "outbound.triage.folder": "f1", ...options.stored } });
  const root = box.node("triageRoot");
  return Object.assign(box, {
    root, triage: box.get("triage"), html: () => root.innerHTML,
    paid: () => box.log.filter((row) => PAID.test(row)),
    click: (dataset) => box.fire(root, "click", { classList: { contains: () => false }, closest: (selector) => (selector === "button" ? { dataset } : null) }),
    type: (field, value) => box.fire(root, "input", { dataset: { triageText: field }, value, matches: () => false })
  });
}

const FOLDERS = { folders: [{ id: "f1", name: "Папка" }, { id: "f2", name: "Друга" }] };
const steps = [{ state: "running", label: "Профіль" }];
const lead = (id, more = {}) => ({ cursor: 1, total: 9, contact: { id, name: `Лід ${id}`, linkedin: `linkedin.com/in/${id}` }, linkedin: { friends: [], pending: [] }, email: { addresses: [] }, ...more });
const mail = (address) => ({ address, source: "crm", check: { status: "valid" } });

async function opened(person = lead("p1"), options) {
  const page = conveyor(options);
  void page.get("openTriage")();
  await settle();
  await page.answer("/contacts/folders", FOLDERS);
  await page.answer("/triage/next", person);
  return page;
}

/** Шлях до вузла: на кожному рівні — усе, що стоїть перед ним, разом із текстами між тегами. */
function wayTo(html, mark) {
  const stack = [[]];
  for (const [part, close, tag] of html.matchAll(/<(\/?)([a-z][\w-]*)(?:"[^"]*"|[^>"])*>|[^<]+/g)) {
    if (!tag) { stack.at(-1).push("text"); continue; }
    if (close) { stack.pop(); continue; }
    stack.at(-1).push(`${tag}.${/class="([\w-]*)/.exec(part)?.[1] || ""}`);
    if (part.includes(mark)) return stack.map((level) => level.join(" "));
    if (!["input", "img", "br"].includes(tag)) stack.push([]);
  }
  assert.fail(`нема ${mark}`);
}

test("платні запити: одна людина — один next, підготовка раз на 2 с до «готово», фото щонайбільше 5 разів", async () => {
  const page = await opened();
  assert.deepEqual(page.paid(), ["GET /api/triage/next", "GET /api/triage/prepare"]);
  await page.answer("/triage/prepare", { prep: { contactId: "p1", state: "running", steps } });
  assert.equal(page.paid().length, 2, "до наступних 2 с — тиша");
  await page.pass(2000);
  // Сервер перезапустився й підготовки не має — просимо її один раз.
  await page.answer("/triage/prepare", { prep: null });
  assert.deepEqual(page.paid().slice(2), ["GET /api/triage/prepare", "POST /api/triage/prepare"]);
  await page.answer("/triage/prepare", { prep: { contactId: "p1", state: "done", steps } });
  assert.equal(page.timers.filter((row) => row.ms === 2000).length, 0, "готово — більше не питаємо");
  for (let round = 0; round < 7; round += 1) {
    await page.pass(6000);
    if (page.asked.some((row) => row.path.includes("/photo"))) await page.answer("/photo", {});
  }
  assert.equal(page.paid().filter((row) => row.includes("/photo")).length, 5);
  assert.equal(page.paid().length, 9);
  // Читання про відправку, акаунти й сьогоднішніх людей платних запитів не додають.
  await page.answer("/esp/limits", { senders: [] });
  await page.answer("/esp/halt", { liveSend: true });
  await page.answer("/invites/accounts", { accounts: [] });
  await page.answer("/work/day", { contacts: [] });
  assert.equal(page.paid().length, 9);
});

test("папка не прочиталась: пояснення й кнопка, а новий запит — лише за кліком і лише один", async () => {
  const page = await opened(new Error("CRM не відповіла"));
  assert.match(page.html(), /CRM не відповіла/);
  assert.match(page.html(), /data-triage="retry">Спробувати ще раз/);
  for (const ms of [2000, 6000, 8000]) await page.pass(ms);
  assert.deepEqual(page.paid(), ["GET /api/triage/next"]);
  await page.click({ triage: "retry" });
  assert.deepEqual(page.paid(), ["GET /api/triage/next", "GET /api/triage/next"]);
  assert.doesNotMatch(page.html(), /data-triage="retry"/, "другого кліку вже нема куди");
  await page.answer("/triage/next", lead("p1"));
  assert.match(page.html(), /Лід p1/);
});

test("виправлений текст чекає на свою людину й тоді, коли папка спершу не прочиталась", async () => {
  const texts = { contactId: "p1", fields: { linkedin: "мій текст" } };
  const page = await opened(new Error("ні"), { stored: { "outbound.triage.v1": JSON.stringify({ scope: "me", folderId: "f1", cursor: 0, skip: [], texts }) } });
  assert.deepEqual(JSON.parse(page.stored["outbound.triage.v1"]).texts, texts);
  await page.click({ triage: "retry" });
  await page.answer("/triage/next", lead("p1"));
  assert.equal(page.triage.texts.linkedin, "мій текст");
});

test("підготовка оновлює картку, а поле лишається тим самим вузлом: перед ним на жодному рівні нічого не міняється", async () => {
  const page = await opened(lead("p1", { email: { addresses: [mail("a@x.com")] } }));
  const fields = ['data-triage-text="linkedin"', "data-triage-uk", 'data-triage-text="subject"', 'data-triage-text="body"'];
  const before = fields.map((mark) => wayTo(page.html(), mark));
  await page.type("linkedin", "набране <руками>");
  await page.answer("/triage/prepare", {
    prep: {
      contactId: "p1", state: "done", steps, profile: { headline: "CEO", about: "а".repeat(200) }, companyBlock: { company: "Acme", people: [], conversation: { going: true, with: ["Іра"] } },
      emails: [mail("a@x.com"), mail("b@x.com")], beforeCall: { facts: [{ text: "Факт", url: "https://x.com" }], searched: ["новини"] },
      drafts: { linkedin: { body: "від моделі" }, email: { subject: "Тема", body: "Лист" }, frame: { label: "А", signal: "пост" } }
    }
  });
  assert.match(page.html(), /b@x\.com/);
  assert.deepEqual(fields.map((mark) => wayTo(page.html(), mark)), before);
  assert.match(page.html(), /data-triage-text="linkedin"[^>]*>\nнабране &lt;руками&gt;<\/textarea>/);
  assert.match(page.html(), /data-triage-text="body"[^>]*>\nЛист<\/textarea>/);
  assert.equal(page.html().includes("undefined"), false);
});

test("розгорнуте й згорнуте всередині картки переживає оновлення й не переходить до іншої людини", async () => {
  const page = await opened(lead("p1", { profile: { headline: "CEO", about: "а".repeat(200) } }));
  assert.match(page.html(), /data-tri-more="about-p1" >/);
  await page.fire(page.root, "toggle", { dataset: { triMore: "about-p1" }, open: true });
  await page.answer("/triage/prepare", { prep: { contactId: "p1", state: "running", steps } });
  assert.match(page.html(), /data-tri-more="about-p1" open>/);
  await page.click({ triage: "skip" });
  await page.answer("/triage/next", lead("p2", { profile: { headline: "CTO", about: "б".repeat(200) } }));
  assert.match(page.html(), /data-tri-more="about-p2" >/);
});

test("«Пропустити», поки йдуть листи на дві адреси: друга дістає лист своєї людини, а нова картка й текст лишаються", async () => {
  const page = await opened(lead("p1", { email: { addresses: [mail("a@x.com"), mail("b@x.com")] } }));
  Object.assign(page.triage, { mailbox: "s@x.com", selected: new Set(["a@x.com", "b@x.com"]) });
  await page.type("subject", "Тема першої");
  await page.type("body", "Лист першої");
  await page.click({ triage: "send-email" });
  await page.click({ triage: "skip" });
  await page.answer("/triage/next", lead("p2"));
  await page.type("subject", "Тема другої");
  await page.type("body", "Лист другої");
  await page.answer("/send-one", { ok: true });
  const second = JSON.parse(page.asked.find((row) => row.path.includes("/send-one")).options.body);
  assert.deepEqual([second.lead.email, second.subject, second.body], ["b@x.com", "Тема першої", "Лист першої"]);
  await page.answer("/send-one", { ok: true });
  assert.equal(page.triage.item.contact.id, "p2");
  assert.equal(page.triage.texts.body, "Лист другої");
  assert.match(page.triage.notice, /^Лід p1: Надіслано/);
  assert.equal(page.log.filter((row) => row === "GET /api/triage/next").length, 2, "зайвого «наступного» не питаємо");
});

test("інша людина — інша картка, редактор і форма; набране й переклад попередньої до неї не потрапляють", async () => {
  const page = await opened(lead("p1", { email: { addresses: [mail("a@x.com")] } }));
  for (const part of ["lead", "message", "linkedin", "pair", "email"]) assert.match(page.html(), new RegExp(`data-key="${part}-p1"`), part);
  await page.fire(page.root, "input", { dataset: {}, value: "для першої", matches: (selector) => selector === "[data-triage-uk]" });
  await page.pass(900);
  assert.equal(page.asked.filter((row) => row.path.includes("/translate")).length, 1);
  await page.click({ triage: "skip" });
  assert.match(page.html(), /Відкриваю наступну людину…/);
  await page.answer("/triage/next", { ...lead("p2"), contact: { id: "p2", name: "Лід p2" }, email: { addresses: [mail("z@x.com")] } });
  await page.answer("/translate", { text: "for the first one" });
  assert.equal(page.triage.texts.linkedin, "");
  assert.doesNotMatch(page.html(), /для першої|for the first one|-p1"/);
  assert.match(page.html(), /data-key="lead-p2"/);
  assert.equal(page.triage.channel, "email", "канал вибрано для нової людини, а не за попередньою");
});

test("до відповіді — «читаємо», після збою — «не прочитали» й повтор; «нема» й «вимкнено» — лише коли це відомо", async () => {
  const person = lead("p1", { email: { addresses: [mail("a@x.com")] } });
  const page = await opened(person);
  const untrue = /Немає пошти для розсилки|вимкнено для всіх|не надішле жоден акаунт/;
  assert.doesNotMatch(page.html(), untrue);
  assert.match(page.html(), /Читаємо пошти…/);
  assert.match(page.html(), /Читаємо стан відправки листів…/);
  assert.match(page.html(), /data-triage="invite" disabled/, "та сама кнопка стоїть на місці");
  assert.match(page.html(), /data-triage="send-email" disabled/);
  for (const part of ["/esp/limits", "/esp/halt", "/invites/accounts"]) await page.answer(part, new Error("збій"));
  assert.doesNotMatch(page.html(), untrue);
  assert.match(page.html(), /Не прочитали пошти/);
  assert.match(page.html(), /Не прочитали стан відправки листів\. <button[^>]*data-triage="reread"/);
  assert.match(page.html(), /Не прочитали акаунти для запиту\./);
  const paid = page.paid().length;
  await page.click({ triage: "reread" });
  assert.equal(page.paid().length, paid);
  await page.answer("/esp/limits", { senders: [{ email: "m@our.com", domain: "our.com", status: "active", today: 0, limit: 5 }] });
  await page.answer("/esp/halt", { liveSend: true });
  await page.answer("/invites/accounts", { accounts: [{ id: "acc", label: "Богдан", canSend: true, connectsLeft: 2 }] });
  assert.match(page.html(), /data-triage="send-email" +title=""/);
  assert.match(page.html(), /Надіслати з m@our\.com/);
  assert.match(page.html(), /Богдан · сьогодні ще 2/);
  assert.doesNotMatch(page.html(), /Читаємо пошти|Не прочитали/);
});

test("відомо, що нема: так і написано, без службових назв", async () => {
  const page = await opened(lead("p1", { email: { addresses: [mail("a@x.com")] } }));
  await page.answer("/esp/limits", { senders: [] });
  await page.answer("/esp/halt", { liveSend: false });
  await page.answer("/invites/accounts", { accounts: [] });
  assert.match(page.html(), /Немає пошти для розсилки/);
  assert.match(page.html(), /Відправку листів зараз вимкнено для всіх\./);
  assert.match(page.html(), /не надішле жоден акаунт/);
  assert.doesNotMatch(read("screens/home-triage.js"), /ESP_LIVE_SEND|повернуться після перезавантаження/);
});

test("«Показати „Збагатити“» розгортає розділ і нічого не шукає", async () => {
  const page = await opened();
  assert.match(page.html(), /data-triage="show-enrich"/);
  assert.match(page.html(), /data-tri-acc="enrich" >/);
  const asked = page.log.length;
  await page.click({ triage: "show-enrich" });
  assert.match(page.html(), /data-tri-acc="enrich" open>/);
  assert.equal(page.log.length, asked);
});

test("місце під профіль LinkedIn стоїть одразу й лишається, хоч би профілю й не було", async () => {
  const page = await opened();
  assert.match(page.html(), /tri-profile is-empty[\s\S]*Читаємо профіль…/);
  await page.answer("/triage/prepare", { prep: { contactId: "p1", state: "done", steps } });
  assert.match(page.html(), /tri-profile is-empty[\s\S]*З профілю ще нічого не зібрано\./);
  assert.match(read("styles/stelemind.css"), /\.tri-profile \{\s*min-height: 128px;/);
});

// ── «Запити в друзі» ─────────────────────────────────────────────────────────

const PEOPLE = { total: 60, contacts: [{ id: "a", name: "Анна", linkedin: "x" }, { id: "b", name: "Борис", linkedin: "y" }] };

async function invites() {
  const page = sandbox([plain(read("screens/invites-step.js"))], { stored: { "outbound.invites.step": JSON.stringify({ open: true, folderId: "f1", accountId: "acc" }) } });
  void page.get("openInvitesStep")();
  await settle();
  return Object.assign(page, {
    html: () => page.node("invitesStep").innerHTML,
    act: (name) => page.fire(page.page, "click", { closest: () => ({ tagName: "BUTTON", dataset: { invites: name } }) }),
    pick: (id, checked) => page.fire(page.page, "change", { closest: (selector) => (selector.includes("pick") ? { checked, dataset: { invitesPick: id } } : null) })
  });
}
const ACCOUNTS = { accounts: [{ id: "acc", label: "Богдан", connectsLeft: 3, connectQuota: 5 }] };

test("галочка міняє лише рядок і лічильники, без запитів; рядки мають ключ людини", async () => {
  const page = await invites();
  assert.match(page.html(), /class="inv-body is-list"><p class="triage-muted">Читаю папку…/, "місце під список стоїть до відповіді");
  assert.doesNotMatch(page.html(), /Немає акаунта|Обери папку…/);
  await page.answer("/contacts/folders", FOLDERS);
  await page.answer("/invites/accounts", ACCOUNTS);
  await page.answer("/invite-step", PEOPLE);
  const before = page.html();
  const asked = page.log.length;
  await page.pick("b", true);
  const after = page.html();
  assert.equal(page.log.length, asked);
  assert.match(after, /data-key="invite-b" class="inv-row is-picked"/);
  const undo = after.replace(" is-picked", "").replace('data-invites-pick="b" checked', 'data-invites-pick="b" ').replace("Поставити в запити (1)", "Поставити в запити").replace('data-invites="queue" >', 'data-invites="queue" disabled>');
  assert.equal(undo, before, "решта блоку та сама");
  assert.match(read("styles/new-contacts.css"), /\.inv-body\.is-list \{ height: 440px; \}/);
});

test("після надсилання пачки список стоїть, доки не прийде свіжий; пізня відповідь попередньої сторінки не стає під нову", async () => {
  const page = await invites();
  await page.answer("/contacts/folders", FOLDERS);
  await page.answer("/invites/accounts", ACCOUNTS);
  await page.answer("/invite-step", PEOPLE);
  await page.pick("a", true);
  await page.act("queue");
  await page.answer("/invites/batch", { queued: 1, connectsLeft: 2 });
  await page.answer("/invites/accounts", ACCOUNTS);
  assert.match(page.html(), /Анна[\s\S]*Ставлю…/);
  await page.answer("/invite-step", PEOPLE);
  assert.doesNotMatch(page.html(), /Ставлю…/);
  await page.act("next");
  await page.act("next");
  assert.match(page.asked[0].path, /offset=25/);
  const [late] = page.asked.splice(0, 1);
  await page.answer("offset=50", { total: 60, contacts: [{ id: "z", name: "Зоя" }] });
  late.resolve(PEOPLE);
  await settle();
  assert.match(page.html(), /Зоя/);
  assert.doesNotMatch(page.html(), /Анна/);
});

test("папки чи акаунти не прочитались: вибране не губиться, повтор — за кліком", async () => {
  const page = await invites();
  await page.answer("/contacts/folders", new Error("ні"));
  await page.answer("/invites/accounts", new Error("ні"));
  assert.match(page.html(), /Не прочитали папки й акаунти\. <button[^>]*data-invites="reload"/);
  await page.answer("/invite-step", new Error("CRM мовчить"));
  assert.match(page.html(), /CRM мовчить/);
  await page.act("reload");
  await page.answer("/contacts/folders", FOLDERS);
  await page.answer("/invites/accounts", ACCOUNTS);
  assert.match(page.asked[0].path, /folderId=f1/);
  await page.answer("/invite-step", PEOPLE);
  assert.match(page.html(), /Анна/);
  assert.doesNotMatch(page.html(), /Не прочитали/);
});

test("друг із готовим першим повідомленням: у картці його текст і його ж джерело, а не чернетки картки (таск 603b2de9)", async () => {
  const friend = { outreachId: "o1", accountName: "Акаунт", canWrite: true, draft: "First text", draftFrame: { id: "E", label: "Е", sourceUrl: "https://own.example/article", sourceKind: "стаття" } };
  const drafts = { framed: true, linkedin: { body: "Card text" }, frame: { id: "A", label: "А", sourceUrl: "https://other.example/post", sourceKind: "пост" } };
  const stelemind = (page) => { vm.runInContext('pitchProducts = () => [{ id: "stelemind", company: "Stelemind" }]', page.context); page.triage.productId = "stelemind"; page.get("renderTriage")(); };
  const person = lead("p1", { linkedin: { friends: [friend], pending: [] }, drafts });
  const page = await opened(person);
  stelemind(page);
  const own = () => { assert.match(page.html(), /First text/); assert.match(page.html(), /own\.example/); assert.doesNotMatch(page.html(), /other\.example|Card text/); };
  own();
  await page.answer("/triage/prepare", { prep: { contactId: "p1", state: "done", steps, tactic: "auto", productId: "stelemind", language: "en", drafts } });
  own();
  // Без свого джерела: причина словами, чужого посилання немає.
  const bare = await opened(lead("p1", { linkedin: { friends: [{ ...friend, draftFrame: null }], pending: [] }, drafts }));
  stelemind(bare);
  assert.match(bare.html(), /без перевіреного джерела/);
  assert.doesNotMatch(bare.html(), /other\.example/);
});
