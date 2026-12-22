import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

// Сторінка «Звіти кампаній» (таск 8aa7ef3a). Виконуються обидва модулі екрана цілком; підроблені лише
// сторінка, мережа й сховище (patchHtml у справжньому браузері перевіряє patch-html.test.mjs).

const read = (path) => readFileSync(new URL(`../app/${path}`, import.meta.url), "utf8");
const plain = (path) => read(path).replace(/^import \{[^}]*\} from "[^"]+";\n/gm, "").replace(/^export /gm, "");
const CSS = read("styles/mail-reports.css");
const DAY = 86_400_000;

function screen({ saved = new Map(), now = Date.parse("2026-12-22T09:00:00Z"), width = 1100, confirm = () => true } = {}) {
  const clock = { now };
  const asked = [];
  const hooks = [];
  const resets = [];
  const questions = [];
  const box = () => { const on = {}; return { html: "", on, clientWidth: width, addEventListener: (type, run) => { on[type] = run; } }; };
  const top = box();
  const tables = box();
  class Clock extends Date { constructor(...args) { super(...(args.length ? args : [clock.now])); } static now() { return clock.now; } }
  const context = vm.createContext({
    URLSearchParams, Date: Clock, console,
    window: { confirm: (text) => { questions.push(text); return confirm(text); } },
    document: { getElementById: (id) => ({ reportsTop: top, espReportsBody: tables })[id] || null },
    answerTurn: () => { let current = 0; return { next: () => (current += 1), is: (mine) => mine === current }; },
    api: (path, options) => new Promise((resolve, reject) => asked.push({ path, options, resolve, reject })),
    escapeHtml: String, escapeAttr: String, refreshIcons() {}, uaPlural: (count, one, few, many) => many,
    onScreen: (view, given) => { hooks.push(given); },
    onCacheReset: (run) => { resets.push(run); },
    recallScreen: (key) => (saved.has(key) ? { value: JSON.parse(saved.get(key)) } : null),
    rememberScreen: (key, value) => { saved.set(key, JSON.stringify(value)); },
    patchHtml: (target, html) => { target.html = html; }
  });
  vm.runInContext(plain("controls.js"), context);
  // Кожен модуль — у своїй функції, як у браузері: однакові назви в них не змішуються.
  vm.runInContext(`const mail = (() => {${plain("screens/mail-reports.js")}\nreturn { onReportsPeriod, periodText, reportsRange, reportsState }; })();
    (() => { const { onReportsPeriod, periodText, reportsRange, reportsState } = mail; ${plain("screens/esp-reports.js")} })();`, context);
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  const click = (target, attr, value = "") => target.on.click({ target: { closest: (what) => (what === `[data-${attr}]` ? { dataset: { [attr.replace(/-(\w)/g, (_, letter) => letter.toUpperCase())]: value } } : null) } });
  const last = (part) => asked.findLast((row) => row.path.includes(part));
  return {
    top, tables, asked, clock, saved, questions, settle, last,
    open: () => hooks.forEach((hook) => hook.open()), fresh: () => hooks.forEach((hook) => hook.fresh()),
    reset: () => resets.forEach((run) => run()),
    choose: (id, value) => top.on.change({ target: { id, value } }),
    clickTop: (attr, value) => click(top, attr, value), clickTables: (attr, value) => click(tables, attr, value),
    async answer(row, data) { row.resolve(data); await settle(); },
    async fail(row, message, status) { row.reject(Object.assign(new Error(message), { status })); await settle(); }
  };
}

const summary = (sent, { days = 30, bucket = "day" } = {}) => ({
  totals: { sent, firsts: sent, followups: 0, delivered: sent, bounced: 0, hardBounced: 0, deliveredRate: 100, bouncedRate: 0, firstsRate: 100, followupsRate: 0 },
  funnel: { contacted: sent, replied: 0, positive: 0, replyRate: 0, positiveRate: 0 },
  people: { unsubscribed: 0, unsubscribedRate: 0, autoreplied: 0, autorepliedRate: 0 },
  series: Array.from({ length: days }, (_, index) => ({ period: new Date(Date.parse("2026-11-23") + index * DAY).toISOString().slice(0, 10), sent: index })),
  bucket, campaigns: [{ id: "c1", name: "UK operators" }], senders: ["anna@send.com"]
});
const campaigns = { campaigns: [{ campaignId: "c1", name: "UK operators", people: 40, replied: 4, replyRate: 10, positive: 1, positiveRate: 2.5, bounced: 2, unsubscribed: 3, steps: [{ step: 1, sent: 40, replied: 4, replyRate: 10, positive: 1, shareOfReplies: 100 }], bySubject: [], byVariant: [], bySource: [] }] };
const daily = (count) => ({ senders: Array.from({ length: count }, (_, index) => ({ day: "2026-12-21", sender: `s${index}@x`, sent: 2, firsts: 2, followups: 0, bounces: 0, bounceRate: 0, bounceCodes: {}, replies: 0, positive: 0, autoreplies: 0, unsubscribes: 0 })), domains: [] });
const sentOf = (ui) => /Надіслано листів<\/span><strong>(.*?)<\/strong>/.exec(ui.top.html)[1];

test("перше відкриття: фільтри, картки, воронка, графік і таблиця стоять одразу, замість чисел «—»", () => {
  const ui = screen();
  ui.open();
  for (const text of ['id="reportsCampaign"', "Надіслано листів", "Воронка відповідей", "Відписались", '<svg class="reports-chart"', "Автовідповіді", "оновлюю"]) assert.ok(ui.top.html.includes(text), text);
  assert.equal(sentOf(ui), "—");
  for (const text of ["Кампанія</th>", "Строк зберігання"]) assert.ok(ui.tables.html.includes(text), text);
  assert.doesNotMatch(ui.top.html + ui.tables.html, /NaN|undefined|null|Invalid|<(strong|td|b|small)>0/);
  assert.doesNotMatch(ui.top.html, /таких подій не було/);
  assert.equal(ui.asked.length, 4);
  assert.ok(ui.asked.every((row) => row.options.stale));
});

test("таблиця кампаній перша; рядок на кампанію, листи — у розгортанні", async () => {
  const ui = screen();
  ui.open();
  assert.match(ui.tables.html, /segmented[^>]*>\s*<button[^>]*is-on[^>]*data-esp-report-view="campaigns"/);
  await ui.answer(ui.last("/reports/campaigns"), campaigns);
  assert.match(ui.tables.html, /UK operators[\s\S]*<td>40<\/td>/);
  assert.doesNotMatch(ui.tables.html, /1-й/);
  ui.clickTables("esp-report-campaign", "c1");
  assert.match(ui.tables.html, /aria-expanded="true"[\s\S]*1-й/);
  ui.clickTables("esp-report-campaign", "c1");
  assert.doesNotMatch(ui.tables.html, /1-й/);
});

test("повільне читання не тримає інших таблиць", async () => {
  const ui = screen();
  ui.open();
  await ui.answer(ui.last("/retention"), { days: 365, due: 2, last: null, canRun: true });
  assert.match(ui.tables.html, /365 днів/);
  assert.match(ui.tables.html, /data-key="wait"/);
});

test("один період на всю сторінку: вибір угорі перечитує й таблиці; кампанії підписано «За весь час»", async () => {
  const ui = screen();
  ui.open();
  assert.match(ui.tables.html, /За весь час/);
  assert.match(ui.last("/reports/senders").path, /from=2026-11-23$/);
  assert.match(ui.last("/reports/summary").path, /from=2026-11-23&to=2026-12-22/);
  ui.clickTables("esp-report-view", "senders");
  await ui.answer(ui.last("/reports/senders"), daily(2));
  const period = (html) => /Період: <b>(.*?)<\/b>/.exec(html)[1];
  assert.equal(period(ui.tables.html), period(ui.top.html));
  assert.doesNotMatch(ui.tables.html, /data-esp-report-days/);
  ui.choose("reportsDays", "7");
  assert.match(ui.last("/reports/senders").path, /from=2026-12-16$/);
  assert.match(ui.last("/reports/summary").path, /from=2026-12-16&/);
  assert.equal(period(ui.tables.html), period(ui.top.html));
  assert.doesNotMatch(ui.tables.html, /s0@x/, "рядки іншого періоду не стоять під новим підписом");
  ui.choose("reportsDays", "0");
  assert.equal(period(ui.top.html), "увесь час");
});

test("наступного ранку вчорашні цифри видно одразу, з їхнім справжнім періодом, доки не прийшли свіжі", async () => {
  const before = screen();
  before.open();
  await before.answer(before.last("/reports/summary"), summary(65));
  await before.answer(before.last("/reports/campaigns"), campaigns);
  const old = /Період: <b>(.*?)<\/b>/.exec(before.top.html)[1];
  const ui = screen({ saved: before.saved, now: before.clock.now + DAY });
  ui.open();
  assert.equal(sentOf(ui), "65");
  assert.match(ui.top.html, /UK operators/, "фільтри теж на місці");
  assert.match(ui.tables.html, /UK operators/);
  assert.equal(/Період: <b>(.*?)<\/b>/.exec(ui.top.html)[1], old);
  assert.match(ui.last("/reports/summary").path, /to=2026-12-23/);
  await ui.answer(ui.last("/reports/summary"), summary(70));
  assert.equal(sentOf(ui), "70");
  assert.notEqual(/Період: <b>(.*?)<\/b>/.exec(ui.top.html)[1], old);
});

test("запізніла відповідь чи збій попереднього вибору не лягає під новий", async () => {
  const ui = screen();
  ui.open();
  const first = ui.last("/reports/summary");
  ui.choose("reportsSender", "anna@send.com");
  const second = ui.last("/reports/summary");
  ui.choose("reportsSender", "");
  await ui.answer(ui.last("/reports/summary"), summary(9));
  await ui.answer(first, summary(1));
  await ui.fail(second, "збій");
  assert.equal(sentOf(ui), "9");
  assert.doesNotMatch(ui.top.html, /збій/);
});

test("помилка не стирає показаного, поруч «Повторити»; забране право — стирає", async () => {
  const ui = screen();
  ui.open();
  await ui.answer(ui.last("/reports/summary"), summary(65));
  await ui.answer(ui.last("/reports/campaigns"), campaigns);
  ui.open();
  await ui.fail(ui.last("/reports/summary"), "Сервер мовчить");
  await ui.fail(ui.last("/reports/campaigns"), "Сервер мовчить");
  assert.equal(sentOf(ui), "65");
  assert.match(ui.top.html, /Сервер мовчить[\s\S]*data-reports-again/);
  assert.match(ui.tables.html, /Сервер мовчить[\s\S]*data-esp-report-again="campaigns"[\s\S]*UK operators/);
  ui.clickTop("reports-again");
  await ui.fail(ui.last("/reports/summary"), "ні", 403);
  assert.equal(sentOf(ui), "—");
  assert.equal(ui.saved.get("reports"), "null");
});

test("«По тижнях» чекає лише графік: картки лишаються", async () => {
  const ui = screen();
  ui.open();
  await ui.answer(ui.last("/reports/summary"), summary(65));
  ui.clickTop("reports-bucket", "week");
  assert.equal(sentOf(ui), "65");
  assert.doesNotMatch(ui.top.html, /<polyline/);
  assert.match(ui.last("/reports/summary").path, /bucket=week/);
});

test("fresh перечитує на місці й не дублює читання, що вже йде", async () => {
  const ui = screen();
  ui.open();
  ui.fresh();
  assert.equal(ui.asked.length, 4);
  await ui.answer(ui.last("/reports/summary"), summary(65));
  ui.fresh();
  assert.equal(ui.asked.length, 5);
  assert.equal(sentOf(ui), "65");
});

test("графік на телефоні: справжня ширина екрана, підписи не стискаються й не налазять один на одного", async () => {
  const chart = async (width) => {
    const ui = screen({ width });
    ui.open();
    await ui.answer(ui.last("/reports/summary"), summary(65));
    const svg = /<svg class="reports-chart"[\s\S]*?<\/svg>/.exec(ui.top.html)[0];
    return { box: /viewBox="0 0 (\d+) (\d+)"/.exec(svg).slice(1).map(Number), dates: [...svg.matchAll(/<text x="([\d.]+)" y="\d+" class="reports-axis" text-anchor="(start|middle|end)">[^<]*\p{L}/gu)].map((match) => [Number(match[1]), match[2]]) };
  };
  const phone = await chart(358);
  assert.deepEqual(phone.box, [320, 220]);
  assert.ok(phone.dates.length >= 2 && phone.dates.length <= 4, String(phone.dates.length));
  assert.deepEqual([phone.dates[0][1], phone.dates.at(-1)[1]], ["start", "end"], "крайні підписи не виходять за край");
  for (let index = 1; index < phone.dates.length; index += 1) assert.ok(phone.dates[index][0] - phone.dates[index - 1][0] >= 80);
  assert.deepEqual((await chart(1100)).box, [1000, 260]);
});

test("воронка: над стовпчиком на повну висоту є місце для відсотка", () => {
  const rule = (name) => new RegExp(`\\n\\.${name} \\{([^}]*)\\}`).exec(CSS)[1];
  const room = Number(/padding-top: (\d+)px/.exec(rule("reports-funnel-bar"))[1]);
  assert.ok(room > -Number(/top: (-\d+)px/.exec(rule("reports-funnel-bar em"))[1]));
});

test("«Знеособити зараз»: спершу свіжа кількість людей і згода; без згоди нічого не йде", async () => {
  for (const agree of [false, true]) {
    const ui = screen({ confirm: () => agree });
    ui.open();
    await ui.answer(ui.last("/retention"), { days: 365, due: 2, last: null, canRun: true });
    ui.clickTables("esp-retention-run");
    assert.equal(ui.questions.length, 0);
    await ui.answer(ui.last("/retention"), { days: 365, due: 5, last: null, canRun: true });
    assert.match(ui.questions[0], /Знеособити 5 людей\?.*назавжди/);
    const posts = ui.asked.filter((row) => row.options?.method === "POST");
    assert.equal(posts.length, agree ? 1 : 0);
    if (!agree) { assert.doesNotMatch(ui.tables.html, /data-esp-retention-run disabled/); continue; }
    assert.equal(posts[0].path, "/api/esp/retention/run");
    await ui.answer(posts[0], { anonymized: 5 });
    assert.match(ui.tables.html, /Знеособлено: 5\./);
  }
});

test("довгий щоденний список: спершу 300 рядків, «Разом» — за всіма", async () => {
  const ui = screen();
  ui.open();
  ui.clickTables("esp-report-view", "senders");
  await ui.answer(ui.last("/reports/senders"), daily(310));
  const rows = () => [...ui.tables.html.matchAll(/<tr data-key="2026/g)].length;
  assert.equal(rows(), 300);
  assert.match(ui.tables.html, /<td>Разом<\/td><td><\/td><td>620<\/td>/);
  ui.clickTables("esp-report-all");
  assert.equal(rows(), 310);
});

test("інша людина в тій самій вкладці не бачить попередніх цифр і вибору", async () => {
  const ui = screen();
  ui.open();
  ui.choose("reportsDays", "7");
  const late = ui.last("/reports/summary");
  ui.saved.clear();
  ui.reset();
  await ui.answer(late, summary(77));
  ui.open();
  assert.equal(sentOf(ui), "—");
  assert.match(ui.last("/reports/summary").path, /from=2026-11-23/);
});
