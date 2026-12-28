import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { listeningOrigin } from "./server-origin.mjs";
import { checkedFrame, frameData, frameForPrompt, frameOptions, strongestFrame, usesFrames } from "../triage/frames.mjs";
import { emptySpend, normalizeEnrichSettings, overLimit, recordSpend, spendView, stepOn, withLead, withStep } from "../triage/lead-spend.mjs";
import { frameSendEntry, frameTable, recordFrameSend } from "../triage/frame-ledger.mjs";
import { productKind, signalBrief } from "../triage/account-signals.mjs";
import { draftsPromptPayload, normalizeDrafts, buildFallbackDrafts } from "../contacts/drafts.mjs";

// Таск 95ef8e5d: «Нові» під Stelemind. Особисте ліда в листі, фрейми А-Д за сигналом, облік
// надісланого за фреймами, налаштування збагачення з ціною на ліда і прогнозом. ADvantage як був.

const day = (offset = 0) => new Date(Date.now() - offset * 86_400_000).toISOString().slice(0, 10);

test("фрейм за найсильнішим сигналом: свіжий пост ліда > зміна в компанії > AI > роль; Д лише коли роль неясна", () => {
  const post = { title: "Two new account managers", text: "We are hiring two account managers", date: day(10), url: "https://www.linkedin.com/posts/x-1" };
  const withPost = frameData({ contact: { position: "Founder & CEO" }, research: { person: { posts: [post] } } });
  assert.equal(withPost.personPost, true);
  assert.equal(strongestFrame(withPost), "A");

  const change = { title: "Agency opens Berlin office", text: "new office", date: day(20), url: "https://news.example/berlin", type: "team_growth" };
  const onlyChange = frameData({ contact: { position: "Managing Director" }, research: { signals: [change] } });
  assert.equal(strongestFrame(onlyChange), "B");

  const ai = { title: "How we use ChatGPT for briefs", text: "ChatGPT in every brief", date: day(30), url: "https://blog.example/ai" };
  // v1.2 (таск 603b2de9): Г це слова самого ліда, а що пише компанія, іде в Е.
  assert.equal(strongestFrame(frameData({ contact: { position: "COO" }, research: { signals: [{ ...ai, type: "ai_or_process" }] } })), "E");
  assert.equal(frameData({ contact: { position: "COO" }, research: { person: { posts: [ai] } } }).aiTalk, true);

  const old = { ...post, date: day(200) };
  const stale = frameData({ contact: { position: "Owner" }, research: { person: { posts: [old] } } });
  assert.equal(stale.personPost, false, "пост старший за 90 днів не сигнал");
  assert.equal(strongestFrame(stale), "V");

  assert.equal(strongestFrame(frameData({ contact: { position: "Marketing intern" }, research: {} })), "D");
  const options = frameOptions(stale);
  assert.deepEqual(options.map((row) => row.id), ["A", "B", "G", "E", "V", "D"]);
  assert.match(options[0].why, /постів/);
});

test("вибраний руками фрейм без даних падає в «сама вибере»; розмова з компанією вже йде — це в інструкції", () => {
  const data = frameData({ contact: { position: "CEO" }, research: { companyTalk: { going: true } } });
  const asked = frameForPrompt("A", data);
  assert.equal(asked.id, "auto");
  assert.equal(asked.frames, true);
  assert.match(asked.instruction, /A \(their own fresh post\) > B/);
  assert.match(asked.instruction, /already going/);
  assert.ok(!asked.tactics.some((row) => row.id === "A"), "фрейм без поста не пропонується");
  const role = frameForPrompt("V", data);
  assert.equal(role.id, "V");
});

test("джерело фрейму лише з того, що ми дали моделі: чуже посилання не стає доказом", () => {
  const research = { person: { posts: [{ title: "AI chaos", date: day(5), url: "https://www.linkedin.com/posts/lead-ai" }] } };
  const good = checkedFrame({ id: "a", signal: "post about AI chaos", sourceUrl: "https://www.linkedin.com/posts/lead-ai/" }, { research });
  assert.equal(good.id, "A");
  assert.equal(good.sourceUrl, "https://www.linkedin.com/posts/lead-ai");
  assert.equal(good.sourceKind, "пост ліда");
  assert.equal(good.sourceDate, day(5));
  const invented = checkedFrame({ id: "B", signal: "raised funding", sourceUrl: "https://made.up/news" }, { research });
  assert.equal(invented.sourceUrl, null);
  assert.equal(invented.unknownSource, true);
  assert.equal(checkedFrame({ id: "Z" }, { research }), null);
  assert.equal(checkedFrame(null, { research, fallbackId: "V" }).id, "V");
});

test("лист картки з фреймами просить фрейм, сигнал і джерело; ADvantage просить тактику, як раніше", () => {
  const tactic = frameForPrompt("auto", frameData({ contact: { position: "CEO" }, research: {} }));
  const research = { person: { name: "Ann", posts: [{ title: "x", date: day(2), url: "https://l/1" }] } };
  const payload = draftsPromptPayload({ contact: { name: "Ann" }, product: {}, language: "en", research, tactic });
  assert.ok(payload.requiredJsonShape.frame, "фрейм у формі відповіді");
  assert.equal(payload.requiredJsonShape.tacticUsed, undefined);
  assert.match(payload.instruction, /chosen frame/);
  assert.match(payload.instruction, /research\.person is the lead's own LinkedIn profile and posts/);
  const fallback = buildFallbackDrafts({ contact: { name: "Ann" }, product: {}, language: "en" });
  const normal = normalizeDrafts({ linkedin: { body: "Hi" }, frame: { id: "A", signal: "post", sourceUrl: "https://l/1" } }, fallback);
  assert.equal(normal.frame.id, "A");

  const plain = draftsPromptPayload({ contact: { name: "Rodrigo" }, product: {}, language: "en", research: { company: { name: "X" } }, tactic: { id: "auto", label: "Сама вибере", instruction: "pick", tactics: [{ id: "news" }] } });
  assert.equal(plain.requiredJsonShape.frame, undefined);
  assert.ok(plain.requiredJsonShape.tacticUsed);
  assert.doesNotMatch(plain.instruction, /research\.person/);
});

test("сигнали Stelemind свої, а iGaming-продукт шукає як раніше", () => {
  assert.equal(productKind({ product: "Stelemind: AI-система для агенцій. Never mention ADvantage, iGaming or media buying." }), "ai_agency");
  assert.equal(productKind({ product: "Black Affiliate: casino affiliate media buying" }), "igaming");
  const brief = signalBrief({ company: "Northbeam", kind: "ai_agency" });
  assert.match(brief, /operations, project manager, account manager or AI roles/);
  assert.match(brief, /Notion, ClickUp/);
  assert.match(brief, /team_growth\|hiring\|new_service\|leadership_change\|ai_talk\|stack/);
  const operator = signalBrief({ company: "Bet", kind: "igaming" });
  assert.match(operator, /gambling licences/);
  assert.match(operator, /licence\|brand_or_market/);
});

test("ціна пишеться на ліда і крок; поза лідом не пишеться; прогноз рахує лише увімкнені кроки", async () => {
  const spend = emptySpend();
  assert.equal(recordSpend(spend, { kind: "ai", usd: 1 }), false, "поза лідом це не збагачення");
  for (const id of ["c1", "c2"]) {
    await withLead({ contactId: id, name: id, productId: "stelemind" }, async () => {
      await withStep("facebook", async () => { recordSpend(spend, { kind: "apify", usd: 0.5 }); recordSpend(spend, { kind: "ai", usd: 0.02, tokens: 900 }); });
      await withStep("posts", async () => recordSpend(spend, { kind: "apify", usd: 0.03 }));
      await withStep("drafts", async () => recordSpend(spend, { kind: "ai", usd: 0.05, tokens: 3000 }));
    });
  }
  await withLead({ contactId: "other", productId: "fb-training" }, async () => withStep("contacts", async () => recordSpend(spend, { kind: "apify", usd: 0.4 })));

  const on = normalizeEnrichSettings(null);
  const view = spendView(spend, on, { n: 10, productId: "stelemind" });
  assert.equal(view.measured, 2);
  assert.equal(view.spent.total, 1.2);
  assert.equal(view.spent.perLead, 0.6);
  assert.equal(view.forecast.total, 6, "10 лідів по $0.60");
  const facebookRow = view.steps.find((row) => row.id === "facebook");
  assert.equal(facebookRow.perLead, 0.52);

  const off = normalizeEnrichSettings({ byProduct: { stelemind: { steps: { facebook: false } } } });
  assert.equal(stepOn(off, "facebook", "stelemind"), false);
  assert.equal(stepOn(off, "facebook", "fb-training"), true, "інший продукт не зачеплено");
  const cheaper = spendView(spend, off, { n: 10, productId: "stelemind" });
  assert.equal(cheaper.forecast.perLead, 0.08, "без Facebook лишаються пости й лист");
  assert.equal(cheaper.forecast.total, 0.8);
  assert.equal(spendView(spend, on, { n: 10 }).measured, 3);
});

test("денний ліміт зупиняє лише платні виклики в межах ліда", async () => {
  const spend = emptySpend();
  const settings = normalizeEnrichSettings({ limits: { apifyUsdPerDay: 1, aiUsdPerDay: 0 } });
  await withLead({ contactId: "c1" }, async () => {
    assert.equal(overLimit(spend, settings, "apify"), "");
    recordSpend(spend, { kind: "apify", usd: 1.2 });
    assert.match(overLimit(spend, settings, "apify"), /денний ліміт на Apify \(\$1\.00\) вичерпано/);
    assert.equal(overLimit(spend, settings, "ai"), "", "на AI ліміту немає");
  });
  assert.match(overLimit(spend, settings, "apify"), /вичерпано/, "поза лідом ліміт той самий (таск 62174804)");
});

test("облік: надіслане з «Нових» лягає з фреймом, сигналом і компанією; таблиця по фреймах рахує людей раз", () => {
  const ledger = [];
  const drafts = { productId: "stelemind", contactName: "Ann", frame: { id: "A", label: "А: пост або думка ліда", signal: "post about AI", sourceUrl: "https://l/1" } };
  recordFrameSend(ledger, frameSendEntry({ contactId: "c1", company: "Northbeam", channel: "linkedin", account: "Alvarez Susana", drafts }));
  recordFrameSend(ledger, frameSendEntry({ contactId: "c1", company: "Northbeam", channel: "email", account: "a@x.io", drafts }));
  recordFrameSend(ledger, frameSendEntry({ contactId: "c2", company: "Brightside", channel: "linkedin", drafts: { ...drafts, frame: { id: "V", label: "В: роль і ринок", signal: "немає свіжого" } } }));
  recordFrameSend(ledger, frameSendEntry({ contactId: "c3", company: "Brightside", channel: "linkedin", drafts: { ...drafts, frame: { id: "V", label: "В: роль і ринок", signal: "немає свіжого" } } }));
  recordFrameSend(ledger, frameSendEntry({ contactId: "c9", channel: "linkedin", drafts: { productId: "fb-training", tacticUsed: "news" } }));
  assert.equal(ledger[0].frame, "A");
  assert.equal(ledger[0].company, "Northbeam");
  assert.equal(ledger[0].sourceUrl, "https://l/1");
  assert.equal(ledger[4].tactic, "news");
  assert.equal(frameSendEntry({ channel: "linkedin" }), null);

  const status = { c1: "booked_call", c2: "not_interested", c3: "responded" };
  const rows = frameTable(ledger, { productId: "stelemind", statusOf: (id) => status[id] });
  assert.deepEqual(rows.map((row) => [row.frame, row.sent, row.meaningful, row.demo, row.no]), [["A", 1, 1, 1, 0], ["V", 2, 1, 0, 1]]);
  assert.deepEqual(rows[1].signals, [{ text: "немає свіжого", count: 2 }]);
  const all = frameTable(ledger, {});
  assert.ok(all.some((row) => row.key === "tactic:news"));
});

test("лише картка Stelemind пише фреймами", () => {
  assert.equal(usesFrames("Stelemind"), true);
  assert.equal(usesFrames(" stelemind "), true);
  assert.equal(usesFrames(""), false);
  assert.equal(usesFrames("ADvantage"), false);
});

// ── сервер: налаштування збагачення переживають рестарт, змінює лише адмін ──────────────

async function startServer(dir, role = "admin") {
  const statePath = join(dir, "state.json");
  await writeFile(statePath, JSON.stringify({
    version: 1,
    users: [{ id: "dev-user", email: "developer@localhost", name: "Local Tester", role, status: "active", createdAt: new Date().toISOString() }]
  }), "utf8");
  return spawnServer(statePath);
}

async function spawnServer(statePath) {
  const child = spawn(process.execPath, ["server.mjs"], {
    cwd: new URL("..", import.meta.url),
    env: { ...process.env, PORT: "0", STATE_FILE_PATH: statePath, AUTH_DEV_BYPASS: "1", WARMUP_SCHEDULER_DISABLED: "1", WARMUP_CRM_SUPABASE_URL: "http://127.0.0.1:9", WARMUP_CRM_SERVICE_ROLE_KEY: "test-key" },
    stdio: ["ignore", "pipe", "pipe"]
  });
  const origin = await listeningOrigin(child);
  const exited = new Promise((resolve) => child.once("exit", resolve));
  const call = async (path, { method = "GET", json } = {}) => {
    const response = await fetch(`${origin}${path}`, { method, headers: json !== undefined ? { "Content-Type": "application/json" } : {}, body: json !== undefined ? JSON.stringify(json) : undefined });
    return { status: response.status, body: await response.json() };
  };
  return { call, stop: async () => { child.kill(); await exited; } };
}

test("перемикачі збагачення: Facebook і пошук пошт і телефонів вимикаються для картки, ліміт зберігається, усе переживає рестарт", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "enrich-settings-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  let server = await startServer(dir);
  const first = await server.call("/api/triage/enrich-settings?productId=stelemind&n=10");
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.equal(first.body.canEdit, true);
  assert.deepEqual(first.body.steps.map((step) => step.id), ["contacts", "facebook", "profile", "posts", "signals"]);
  assert.equal(first.body.view.forecast.total, null, "замірів ще немає: прогноз не вигадується");

  const saved = await server.call("/api/triage/enrich-settings?n=25", { method: "POST", json: { productId: "stelemind", steps: { facebook: false, contacts: false }, limits: { aiUsdPerDay: 3, apifyUsdPerDay: 5 } } });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.deepEqual(saved.body.settings.byProduct.stelemind.steps, { contacts: false, facebook: false });
  assert.equal(saved.body.settings.steps.facebook, true, "для ADvantage Facebook лишився");
  assert.deepEqual(saved.body.settings.limits, { aiUsdPerDay: 3, apifyUsdPerDay: 5 });
  assert.equal(saved.body.view.n, 25);
  await server.stop();

  server = await spawnServer(join(dir, "state.json"));
  const again = await server.call("/api/triage/enrich-settings?productId=stelemind");
  assert.equal(again.body.settings.byProduct.stelemind.steps.facebook, false, "після рестарту вимкнено");
  assert.equal(again.body.settings.limits.apifyUsdPerDay, 5);
  const back = await server.call("/api/triage/enrich-settings", { method: "POST", json: { productId: "stelemind", steps: { facebook: true } } });
  assert.equal(back.body.settings.byProduct.stelemind.steps.facebook, true, "телефон і Facebook вмикаються назад, нічого не видалено");
  const frames = await server.call("/api/triage/frames?productId=stelemind");
  assert.equal(frames.status, 200, JSON.stringify(frames.body));
  assert.deepEqual(frames.body.rows, []);
  await server.stop();
});

test("налаштування збагачення змінює лише адмін", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "enrich-settings-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const server = await startServer(dir, "member");
  const answer = await server.call("/api/triage/enrich-settings", { method: "POST", json: { steps: { facebook: false } } });
  assert.equal(answer.status, 403);
  const view = await server.call("/api/triage/enrich-settings");
  assert.equal(view.body.canEdit, false);
  assert.equal(view.body.settings.steps.facebook, true);
  await server.stop();
});

test("Apify cost counts pay-per-event charges when the bill has not settled yet", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(new URL("../server.mjs", import.meta.url), "utf8");
  const body = source.match(/function apifyRunView\(run\) \{[\s\S]*?\n\}/)[0];
  const apifyRunView = new Function(`${body}; return apifyRunView;`)();
  const prices = { pricingPerEvent: { actorChargeEvents: { profile: { eventPriceUsd: 0.004 }, profile_with_email: { eventPriceUsd: 0.01 } } } };
  assert.equal(apifyRunView({ usageTotalUsd: 0, chargedEventCounts: { profile: 1, profile_with_email: 0 }, pricingInfo: prices }).costUsd, 0.004);
  assert.equal(apifyRunView({ usageTotalUsd: 0.05, chargedEventCounts: { profile: 1 }, pricingInfo: prices }).costUsd, 0.05);
  assert.equal(apifyRunView({ usageTotalUsd: 0.0123 }).costUsd, 0.0123);
  assert.equal(apifyRunView({}).costUsd, null);
});
