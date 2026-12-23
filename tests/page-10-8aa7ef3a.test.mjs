import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

import { segmentedHtml, switchHtml } from "../app/controls.js";
import { autoFeedFor, autoFeedLine, campaignFeedStart, campaignStateNote, inviteAttentionText, queueAnswerIsCurrent } from "../app/warmup-view.js";
import { allowanceReason } from "../warmup/campaigns.mjs";

// Сторінка «Акаунти LinkedIn» (таск 8aa7ef3a): каркас одразу, рядки за профілем, помилка замість вічного
// читання, причини українською. Виконується весь модуль екрана; підроблені сторінка й мережа (сам patchHtml
// у справжньому браузері перевіряє patch-html.test.mjs).

const read = (path) => readFileSync(new URL(`../app/${path}`, import.meta.url), "utf8");
const strip = (source) => source.replace(/^import (?:\{[^}]*\} from )?"[^"]+";\n/gm, "").replace(/^export (?=(?:async function|function|const|let) )/gm, "");
const settle = async () => { for (let round = 0; round < 8; round += 1) await new Promise((resolve) => setImmediate(resolve)); };

const profile = (id, more = {}) => ({
  id, name: `Profile ${id}`, status: "warming", day: 5, tags: [], proxy: true, agentOff: null,
  account: { id: `acc-${id}`, status: "warming", health: "ok" }, connections: { today: 1, quota: 4, off: false }, ...more
});

function page({ screens = new Map() } = {}) {
  const asked = [];
  const alerts = [];
  const nodes = new Map();
  const on = {};
  const node = (id) => {
    if (!nodes.has(id)) {
      nodes.set(id, {
        id, html: "", textContent: "", hidden: false, disabled: false, dataset: {}, parentElement: null, nextSibling: null,
        classList: { toggle() {} }, querySelector: () => null, closest: () => null,
        addEventListener: (type, run) => { (on[`${id}:${type}`] ||= []).push(run); }
      });
    }
    return nodes.get(id);
  };
  const home = { insertBefore() {} };
  node("warmupDetailPanel").parentElement = home;
  let hooks;
  let reset;
  const context = vm.createContext({
    console, CSS: { escape: String }, setTimeout,
    window: { alert: (text) => alerts.push(text), confirm: () => true },
    document: { getElementById: node, querySelector: () => null, addEventListener() {} },
    answerTurn: () => { let current = 0; return { next: () => (current += 1), is: (mine) => mine === current }; },
    api: (path, options = {}) => new Promise((resolve, reject) => asked.push({ path: path.replace("/api/warmup", ""), body: options.body ? JSON.parse(options.body) : null, resolve, reject })),
    escapeHtml: String, escapeAttr: String, refreshIcons() {}, uaPlural: (n, one) => one,
    patchHtml: (target, html) => { target.html = html; },
    onScreen: (view, given) => { hooks = given; }, onCacheReset: (run) => { reset = run; },
    recallScreen: (key) => (screens.has(key) ? { value: screens.get(key) } : null), rememberScreen: (key, value) => screens.set(key, value),
    segmentedHtml, switchHtml, autoFeedFor, inviteAttentionText, queueAnswerIsCurrent,
    accountLeadgenSlot: () => "", fillAccountLeadgen: async () => {},
    loadWarmupInbox: async () => {}, setWarmupUnread() {}, warmupAccountRepliesHtml: () => "", warmupInboxUnreadFor: () => 0,
    loadWarmupCampaigns: async () => {}, loadWarmupStrategy: async () => {}, renderWarmupCampaignDetail() {}, renderWarmupCampaigns() {},
    renderWarmupStrategy() {}, warmupAccountCampaign: () => null, warmupAutoFeedHtml: () => "", warmupEditsInProgress: () => ({ form: false, strategy: false })
  });
  vm.runInContext(strip(read("screens/warmup-accounts.js")), context, { filename: "warmup-accounts.js" });
  const take = (path) => {
    const at = asked.findIndex((row) => row.path.startsWith(path));
    assert.ok(at >= 0, `не питали ${path}: ${asked.map((row) => row.path).join(", ")}`);
    return asked.splice(at, 1)[0];
  };
  return {
    asked, alerts, take, hooks, reset: () => reset(), run: (text) => vm.runInContext(text, context),
    table: () => node("warmupProfileTableBody").html, card: () => node("warmupDetailBody").html, note: () => node("warmupConfigNote").html,
    async answer(path, value) { take(path).resolve(value); await settle(); },
    async fail(path, message, status) { take(path).reject(Object.assign(new Error(message), { status })); await settle(); }
  };
}

async function opened(profiles, sync = { success: true, opened: 0, closed: 0 }) {
  const app = page();
  app.hooks.open();
  await app.answer("/profiles", { profiles });
  await app.answer("/dashboard", { totals: {}, todayProgress: { done: 1, planned: 2 } });
  await app.answer("/config", { configured: true, teamConfigured: true, crmConfigured: true, secretsConfigured: true, healthValues: [{ value: "ok", label: "OK" }, { value: "captcha", label: "Captcha" }] });
  await app.answer("/sync", sync);
  return app;
}
const row = (html, id) => html.split("<tr").find((part) => part.includes(`data-warmup-profile="${id}"`)) || "";

test("до відповіді стоять рядки з «—», а «акаунтів немає» — лише коли сервер так відповів", async () => {
  const app = page();
  app.hooks.open();
  assert.match(app.table(), /warmup-row-waiting/);
  assert.doesNotMatch(app.table(), /немає/);
  await app.answer("/profiles", { profiles: [] });
  assert.match(app.table(), /Акаунтів LinkedIn в Anty немає/);
});

test("таблиця не прочиталась: помилка й «Повторити», а показані рядки збій не стирає", async () => {
  const app = page();
  app.hooks.open();
  await app.fail("/profiles", "база мовчить");
  assert.match(app.table(), /база мовчить.*data-warmup-retry/s);
  assert.doesNotMatch(app.table(), /Anty немає/);

  const shown = await opened([profile("a")]);
  shown.hooks.open();
  await shown.fail("/profiles", "база мовчить");
  await shown.answer("/dashboard", { totals: {}, todayProgress: { done: 1, planned: 2 } });
  await shown.answer("/config", { configured: true, teamConfigured: true, crmConfigured: true, secretsConfigured: true });
  assert.ok(row(shown.table(), "a"));
  assert.match(shown.note(), /база мовчить.*data-warmup-retry/s);
});

test("рядок має ключ профілю; «Прогріти» й підписи клітинок є в самому рядку", async () => {
  const app = await opened([profile("a"), profile("b", { account: null, status: "off" })]);
  assert.match(row(app.table(), "a"), /data-key="a"/);
  app.run("warmupState.showIdleProfiles = true; renderWarmupProfiles()");
  assert.match(row(app.table(), "b"), /data-label="Прогрів"><button[^>]*data-warmup-adopt/);
  for (const label of ["Теги", "Стан", "День", "Запити в друзі"]) assert.ok(row(app.table(), "a").includes(`data-label="${label}"`), label);
});

test("друге читання профілів — лише коли звірка відкрила чи закрила сесію", async () => {
  const quiet = await opened([profile("a")]);
  assert.equal(quiet.asked.filter((item) => item.path.startsWith("/profiles")).length, 0);
  const moved = await opened([profile("a")], { success: true, opened: 1, closed: 0 });
  assert.equal(moved.asked.filter((item) => item.path.startsWith("/profiles")).length, 1);
});

test("перемикач діє лише на акаунт свого рядка; читання, що випередило запис, його не повертає", async () => {
  const app = await opened([profile("a"), profile("b")]);
  const on = (id, name) => / checked/.test(new RegExp(`<input[^>]*data-warmup-${name}="acc-${id}"[^>]*>`).exec(row(app.table(), id))[0]);
  app.run('void setWarmupAgent("acc-a", false); void setWarmupInvites("acc-b", false)');
  assert.deepEqual([on("a", "agent"), on("a", "invites"), on("b", "agent"), on("b", "invites")], [false, true, true, false]);

  app.run("void loadWarmupProfiles()");
  await app.answer("/profiles", { profiles: [profile("a"), profile("b")] });
  assert.deepEqual([on("a", "agent"), on("a", "invites"), on("b", "agent"), on("b", "invites")], [false, true, true, false]);

  const agent = app.take("/accounts/agent");
  assert.deepEqual(agent.body, { accountId: "acc-a", enabled: false });
  agent.reject(new Error("не вийшло"));
  await settle();
  assert.deepEqual([on("a", "agent"), on("b", "invites")], [true, false], "повернувся лише той, що не записався");
  assert.deepEqual(app.alerts, ["не вийшло"]);
  assert.deepEqual(app.take("/accounts/invites").body, { accountId: "acc-b", enabled: false });
});

const DETAIL = { account: { id: "acc-a", label: "Profile a", status: "warming", health: "ok", healthNote: "", warmup: null } };

test("картка: розділи одразу, помилка з «Повторити» замість вічного читання, повтор її знімає", async () => {
  const app = await opened([profile("a")]);
  app.run('void selectWarmupProfile("a")');
  assert.match(app.table(), /data-key="detail:a"><td colspan="7" data-patch-skip>/);
  assert.match(app.card(), /Сесії/);
  await app.fail("/accounts?", "немає зв'язку");
  assert.match(app.card(), /немає зв'язку.*data-warmup-detail-retry/s);

  app.asked.length = 0;
  app.run('void loadWarmupAccountDetail("acc-a")');
  await app.answer("/accounts?", DETAIL);
  await app.answer("/sessions", { sessions: [] });
  await app.answer("/events", { events: [{ id: 1, level: "warn", created_at: "2026-12-01T10:00:00Z", message: "LinkedIn warning — all actions stopped for 7 days" }] });
  assert.doesNotMatch(app.card(), /detail-retry/);
  assert.match(app.card(), /Попередження LinkedIn — усі дії зупинено, днів: 7/);

  await app.fail("/outreach", "CRM мовчить");
  const people = app.run("warmupPeopleInnerHtml()");
  assert.match(people, /CRM мовчить/);
  assert.doesNotMatch(people, /нікому не надсилав/, "непрочитане не видається за порожнє");
});

test("незбережений стан акаунта переживає оновлення картки й не переходить на іншу людину", async () => {
  const app = await opened([profile("a"), profile("b")]);
  app.run(`warmupState.config.healthValues = [{ value: "ok" }, { value: "captcha" }];
    Object.assign(warmupState, { selectedAccountId: "acc-a", selectedProfileId: "a", detail: { account: ${JSON.stringify(DETAIL.account)}, sessions: [], events: [] } });
    warmupHealthDraft = { accountId: "acc-a", health: "captcha", note: "бачу капчу" }; renderWarmupDetail()`);
  assert.match(app.card(), /value="captcha" selected/);
  assert.match(app.card(), /value="бачу капчу"/);
  app.run('warmupState.selectedAccountId = "acc-b"; warmupState.detail = { ...warmupState.detail, account: { ...warmupState.detail.account, id: "acc-b" } }; renderWarmupDetail()');
  assert.doesNotMatch(app.card(), /бачу капчу/);
  assert.match(app.card(), /data-key="card:acc-b"/);
});

test("вихід з акаунта стирає прочитані картки", async () => {
  const app = await opened([profile("a")]);
  app.run('warmupDetailCache.set("acc-a", {})');
  app.reset();
  assert.equal(app.run("warmupDetailCache.size + warmupState.profiles.length"), 0);
});

test("причини черги, які складає сервер, — українською з тими самими числами", () => {
  const ua = page().run("warmupUa");
  const said = (more) => ua(allowanceReason({ day: 2, totalDays: 14, quota: 0, spent: 0, queued: 0, ...more }));
  assert.equal(said({ startsDay: 4 }), "День 2 з 14 — запити в друзі починаються з 4-го дня");
  assert.equal(said({}), "День 2 з 14 — на сьогодні запитів у друзі не заплановано");
  assert.equal(said({ quota: 5, spent: 5 }), "День 2 з 14 — сьогоднішні запити в друзі вже використано: 5");
  assert.equal(said({ day: 20, working: true, quota: 5, spent: 5 }), "Робочий режим, день 20 — сьогоднішні запити в друзі вже використано: 5");
  assert.equal(said({ day: 20 }), "Прогрів завершено — день 20 з 14");
  assert.equal(said({ quota: 5, spent: 1, queued: 4 }), "Уже закріплено: 4, а на сьогодні дозволено 5 — спершу має пройти черга");
  assert.equal(ua("Paused until 2026-12-27"), "На паузі до 27.12.2026 включно");
  assert.equal(ua("Account health: Needs login"), "Стан акаунта: потрібен вхід");
  assert.equal(ua("Agent finished after 9 min — Likes: 2, Profile views: 5"), "Агент завершив за 9 хв — Лайки: 2, Перегляди профілів: 5");
  assert.equal(ua("Щось нове"), "Щось нове", "невідоме показується як є");
});

test("конвеєр: п'ять плиток із «—» до відповіді, у пам'ять ідуть лише числа, збій їх не стирає", async () => {
  const kept = new Map();
  const root = { html: "" };
  const answers = [];
  const context = vm.createContext({
    document: { getElementById: () => root, addEventListener() {} }, onScreen() {}, onCacheReset() {}, refreshIcons() {}, escapeHtml: String,
    answerTurn: () => { let current = 0; return { next: () => (current += 1), is: (mine) => mine === current }; },
    patchHtml: (target, html) => { target.html = html; }, warmupCount: String,
    recallScreen: (key) => (kept.has(key) ? { value: kept.get(key) } : null), rememberScreen: (key, value) => kept.set(key, value),
    warmupApi: () => new Promise((resolve, reject) => answers.push({ resolve, reject }))
  });
  vm.runInContext(strip(read("screens/warmup-funnel.js")), context);
  vm.runInContext("void loadWarmupFunnel()", context);
  assert.equal(root.html.match(/home-step-value">—</g).length, 5);
  answers[0].resolve({ funnel: { queued: 3, invited: 7 }, today: { invited: 1 }, toWriteTotal: 2, toWrite: [{ name: "Людина" }] });
  await settle();
  assert.match(root.html, /home-step-value">7</);
  assert.deepEqual(Object.keys(kept.get("warmup-funnel")), ["funnel", "today", "toWriteTotal"]);
  vm.runInContext("void loadWarmupFunnel()", context);
  answers[1].reject(new Error("збій"));
  await settle();
  assert.match(root.html, /home-step-value">7</);
  assert.match(root.html, /збій.*Повторити/s);
});

test("автозапити: до відповіді — картка з «—»; збій читання лишає прочитані кампанії під поясненням", () => {
  const host = { html: "", addEventListener() {}, closest: () => null };
  const warmupState = { campaigns: [], campaignsReady: false, campaignsError: "", folders: [], profiles: [], selectedCampaignId: null };
  const context = vm.createContext({
    document: { getElementById: (id) => (id === "warmupCampaignList" ? host : null) }, warmupState, refreshIcons() {}, escapeHtml: String, escapeAttr: String,
    uaPlural: (n, one) => one, patchHtml: (target, html) => { target.html = html; }, warmupCount: String, warmupDuration: String, WARMUP_DEFAULT_FROM_DAY: 7,
    WARMUP_CAMPAIGN_STATE_LABEL: {}, autoFeedLine, campaignFeedStart, campaignStateNote, warmupUa: () => "На паузі"
  });
  vm.runInContext(strip(read("screens/warmup-campaign.js")), context);
  vm.runInContext("renderWarmupCampaignList()", context);
  assert.match(host.html, /campaigns:waiting/);
  Object.assign(warmupState, { campaigns: [{ id: "c1", name: "Перша", state: "running" }], campaignsReady: true, campaignsError: "сервер мовчить" });
  vm.runInContext("renderWarmupCampaignList()", context);
  assert.match(host.html, /сервер мовчить.*data-warmup-campaigns-retry.*data-key="c1"/s);
  const line = vm.runInContext('warmupAutoFeedHtml({ running: true, ticked: true, blocked: "Paused until 2026-12-27" })', context);
  assert.match(line, /Автопідбір стоїть: На паузі/);
});

test("телефон: клітинки ховаються не в таблицях картки, а рядок акаунта стає карткою", () => {
  const css = read("styles/warmup-accounts.css");
  assert.doesNotMatch(css, /\.warmup-list-panel t[dh]:nth-child\(n\+2\)/);
  assert.match(css, /\.warmup-list-panel > \.table-wrap > table > tbody > tr \{\s*display: grid;/);
  assert.match(css, /td\[data-label\]::before/);
});
