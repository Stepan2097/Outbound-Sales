// Денний ліміт на AI й Apify (таск 62174804): за ліміту $1 на пробі витратилось $3,60, бо одночасні
// виклики звірялись із витраченим, якого ще ніхто не записав. Тут справжній сервер і підставна мережа.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { readSavedState } from "./saved-state.mjs";
import { listeningOrigin } from "./server-origin.mjs";

const { emptySpend, neverStop, normalizeEnrichSettings, normalizeSpend, reserveSpend, spendView } = await import("../triage/lead-spend.mjs");
const STUB = new URL("./stub-network.mjs", import.meta.url).href;
const BENCH = new URL("./bench-routes.mjs", import.meta.url).href;
const today = () => new Date().toISOString().slice(0, 10);
const checked = new Date().toISOString();

const lead = (n) => ({
  id: `lead-${n}`, name: `Test Person${n}`, company: `Harbor ${n}`, title: "CMO", website: `harbor${n}.example`, linkedin: `https://www.linkedin.com/in/stand-person-${n}`, status: "new",
  publicCompanyResearch: { checkedAt: checked, url: `https://harbor${n}.example`, domain: `harbor${n}.example`, title: "Harbor", description: "Games", source: "public_web_search", confidence: 70 },
  publicSocialResearch: { checkedAt: checked, facebookUrl: "", facebookTitle: "", facebookSnippet: "", source: "public_web_search", confidence: 0 },
  publicAccountSignals: { checkedAt: checked, signals: [] }
});

async function withServer({ limits, leadSpend, env = {}, leads = 10 }, run) {
  const dir = await mkdtemp(join(tmpdir(), "spend-limit-"));
  const statePath = join(dir, "state.json");
  const logPath = join(dir, "net.log");
  await writeFile(statePath, JSON.stringify({ version: 1, prospects: Array.from({ length: leads }, (_, n) => lead(n)), interactions: [], enrichSettings: { limits }, ...(leadSpend === undefined ? {} : { leadSpend }) }));
  await writeFile(logPath, "");
  const child = spawn(process.execPath, ["server.mjs"], {
    cwd: new URL("..", import.meta.url),
    env: {
      ...process.env, NODE_OPTIONS: `--import=${STUB} --import=${BENCH}`, STUB_NETWORK_LOG: logPath, STUB_DELAY_MS: "300", PORT: "0", STATE_FILE_PATH: statePath, AUTH_DEV_BYPASS: "1", WARMUP_SCHEDULER_DISABLED: "1",
      ANTHROPIC_API_KEY: "", OPENROUTER_API_KEY: "", APIFY_API_TOKEN: "", WARMUP_CRM_SUPABASE_URL: "http://127.0.0.1:9", WARMUP_CRM_SERVICE_ROLE_KEY: "test-key", STUB_OPENROUTER_JSON: JSON.stringify({ summary: "Stub", account_summary: "Stub", fit_score: 70 }), ...env
    },
    stdio: ["ignore", "pipe", "ignore"]
  });
  const exited = new Promise((resolve) => child.once("exit", resolve));
  try {
    const origin = await listeningOrigin(child);
    const call = async (path, json) => {
      const answer = await fetch(`${origin}${path}`, json ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(json) } : {});
      return { status: answer.status, body: await answer.json() };
    };
    const started = async (kind) => (await readFile(logPath, "utf8")).split("\n").filter((line) => line.startsWith(kind)).length;
    const view = async () => { const answer = await call("/api/triage/enrich-settings"); assert.equal(answer.status, 200, JSON.stringify(answer.body)); return answer.body.view; };
    await run({ call, started, view, statePath });
  } finally {
    child.kill();
    await exited;
    await rm(dir, { recursive: true, force: true });
  }
}

const APIFY = { APIFY_API_TOKEN: "test-token", APIFY_PERSON_ENRICHMENT_ACTOR_ID: "test/person", APIFY_MAX_ACTORS_PER_LEAD: "1", APIFY_CONTACT_MAX_CHARGE_USD: "0.36", APIFY_MAX_CHARGE_USD: "0.36", STUB_APIFY_RUN_USD: "0.36" };
const enrichAll = (call, count = 10) => Promise.all(Array.from({ length: count }, (_, n) => call("/api/bench/enrich", { prospectId: `lead-${n}`, force: true })));

test("Apify: ліміт $1, десять одночасних збагачень по $0.36: не більше $1, решта з причиною", async () => {
  await withServer({ limits: { apifyUsdPerDay: 1 }, env: APIFY }, async ({ call, started, view }) => {
    const answers = await enrichAll(call);
    assert.ok(answers.every((answer) => answer.status === 200));
    const spent = (await started("apify ")) * 0.36;
    console.log(`# Apify: ліміт $1.00, витрачено $${spent.toFixed(2)}`);
    assert.ok(spent > 0 && spent <= 1, `витрачено $${spent.toFixed(2)}`);
    const warnings = JSON.stringify((await call("/api/state")).body);
    assert.match(warnings, /денний ліміт на Apify \(\$1\.00\) не дає почати: виклик може коштувати до/);
    const seen = await view();
    assert.equal(seen.today.apify, Number(spent.toFixed(4)));
    assert.equal(seen.stopped[0].kind, "apify");
  });
});

test("AI: ліміт $1, шістнадцять одночасних аналізів по $0.08: не більше $1, решта з причиною", async () => {
  await withServer({ limits: { aiUsdPerDay: 1 }, leads: 16, env: { ANTHROPIC_API_KEY: "test", ANTHROPIC_ENRICH_MODEL: "claude-opus-5-5", STUB_ANTHROPIC_OUTPUT_TOKENS: "4000" } }, async ({ call, started, view }) => {
    await Promise.all(Array.from({ length: 16 }, (_, n) => call("/api/bench/analyze", { prospectId: `lead-${n}`, force: true })));
    const spent = (await started("anthropic messages")) * ((120 * 4 + 4000 * 20) / 1e6);
    console.log(`# AI: ліміт $1.00, витрачено $${spent.toFixed(4)}`);
    assert.ok(spent > 0 && spent <= 1, `витрачено $${spent.toFixed(4)}`);
    assert.match((await view()).stopped[0].reason, /денний ліміт на AI/);
  });
});

test("дешевші за стелю виклики повертають різницю: по черзі проходять усі десять", async () => {
  await withServer({ limits: { apifyUsdPerDay: 1 }, env: { ...APIFY, STUB_APIFY_RUN_USD: "0.02", STUB_DELAY_MS: "0" } }, async ({ call, started, view }) => {
    for (let n = 0; n < 10; n += 1) await call("/api/bench/enrich", { prospectId: `lead-${n}`, force: true });
    const runs = await started("apify ");
    assert.ok(runs >= 10, `пройшло ${runs}`);
    assert.equal((await view()).stopped.length, 0);
  });
});

test("виклики з відмовою постачальника не з'їдають день", async () => {
  await withServer({ limits: { aiUsdPerDay: 0.1 }, env: { ANTHROPIC_API_KEY: "test", STUB_ANTHROPIC_STATUS: "500", STUB_DELAY_MS: "0" } }, async ({ call, started, view }) => {
    for (let n = 0; n < 10; n += 1) await call("/api/bench/analyze", { prospectId: `lead-${n}`, force: true });
    assert.ok(await started("anthropic messages") >= 10);
    const seen = await view();
    assert.equal(seen.today.ai, 0);
    assert.equal(seen.stopped.length, 0);
  });
});

test("лічильник не прочитався за ввімкненого ліміту: жодного платного виклику, причину видно", async () => {
  await withServer({ limits: { apifyUsdPerDay: 1 }, leadSpend: { leads: {}, days: { [today()]: { ai: 0, apify: "зіпсовано" } } }, env: APIFY }, async ({ call, started, view }) => {
    await enrichAll(call, 3);
    assert.equal(await started("apify "), 0);
    assert.match((await view()).stopped[0].reason, /лічильник витрат за сьогодні не прочитався/);
  });
});

test("запуск скінчився, а ціна ще нуль: гроші лишаються зайнятими, доки рахунок не осяде", async () => {
  await withServer({ limits: { apifyUsdPerDay: 0.5 }, leads: 2, env: { ...APIFY, STUB_APIFY_RUN_USD: "0", STUB_DELAY_MS: "0" } }, async ({ call, started, view }) => {
    await enrichAll(call, 1);
    const before = await started("apify ");
    await call("/api/bench/enrich", { prospectId: "lead-1", force: true });
    assert.equal(await started("apify "), before);
    assert.match((await view()).stopped[0].reason, /тримають виклики/);
  });
});

test("без ліміту йдуть усі десять, як і було", async () => {
  await withServer({ limits: {}, env: APIFY }, async ({ call, started, view }) => {
    await enrichAll(call);
    assert.ok(await started("apify ") >= 10);
    assert.deepEqual((await view()).stopped, []);
  });
});

test("витрачене й зайняте переживають перезапуск сервера", async () => {
  await withServer({ limits: { apifyUsdPerDay: 1 }, env: APIFY, leads: 2 }, async ({ call, statePath }) => {
    await enrichAll(call, 1);
    await new Promise((resolve) => setTimeout(resolve, 500));
    const { leadSpend } = await readSavedState(statePath);
    assert.ok(leadSpend.paid[today()].apify >= 0.36);
  });
  const back = normalizeSpend({ leads: {}, days: {}, paid: { [today()]: { ai: 0, apify: 0.5 } }, held: { x: { day: today(), kind: "apify", usd: 0.3 } } });
  assert.equal(back.paid[today()].apify, 0.8, "чим скінчився виклик, невідомо: рахуємо його витраченим");
});

const cap = (usd) => normalizeEnrichSettings({ limits: { aiUsdPerDay: usd, apifyUsdPerDay: usd } });

test("квиток: ціна невідома рахує все зайняте, подвійне закриття нічого не псує, дорожче за стелю записується чесно", () => {
  const spend = emptySpend();
  const first = reserveSpend(spend, cap(1), { kind: "ai", usd: 0.4 });
  first.settle(0.1); first.settle(0.1);
  reserveSpend(spend, cap(1), { kind: "ai", usd: 0.4 }).settle(null);
  reserveSpend(spend, cap(1), { kind: "ai", usd: 0.5 }).settle(0.7);
  assert.equal(spend.paid[today()].ai, 1.2);
  assert.throws(() => reserveSpend(spend, cap(1), { kind: "ai", usd: 0.01 }), (error) => error.code === "spend_limit" && /вичерпано/.test(error.message));
  assert.equal(reserveSpend(spend, cap(1), { kind: "apify", usd: 1 }).usd, 1, "AI й Apify рахуються окремо");
});

test("стеля актора більша за весь ліміт: дістає вільне; менша: або вся, або нічого", () => {
  const spend = emptySpend();
  assert.equal(reserveSpend(spend, cap(1), { kind: "apify", usd: 1.5, atLeast: 0.05 }).usd, 1);
  assert.throws(() => reserveSpend(spend, cap(1), { kind: "apify", usd: 1.5, atLeast: 0.05 }), /тримають виклики/);
  const other = emptySpend();
  reserveSpend(other, cap(1), { kind: "apify", usd: 0.8 });
  assert.throws(() => reserveSpend(other, cap(1), { kind: "apify", usd: 0.3, atLeast: 0.05 }), /вільно \$0\.20/);
});

test("опівночі: виклик лишається на дні, коли почався; новий день чистий, і зіпсований учора лічильник не заважає", () => {
  const spend = emptySpend();
  const late = reserveSpend(spend, cap(1), { kind: "ai", usd: 1, now: new Date("2026-12-24T23:59:59Z") });
  const next = reserveSpend(spend, cap(1), { kind: "ai", usd: 1, now: new Date("2026-12-25T00:00:01Z") });
  late.settle(0.9); next.settle(0.2);
  assert.deepEqual([spend.paid["2026-12-24"].ai, spend.paid["2026-12-25"].ai], [0.9, 0.2]);
  spend.unread = "2026-12-24";
  assert.ok(reserveSpend(spend, cap(1), { kind: "ai", usd: 0.1, now: new Date("2026-12-25T01:00:00Z") }));
});

test("мітка відповіді ліда рахується, але не спиняється", () => {
  const spend = emptySpend();
  reserveSpend(spend, cap(1), { kind: "ai", usd: 1 }).settle(1);
  neverStop(() => reserveSpend(spend, cap(1), { kind: "ai", usd: 0.01 })).settle(0.01);
  assert.equal(spendView(spend, cap(1)).today.ai, 1.01);
});

test("жоден платний запит не обходить ліміт мовчки", async () => {
  const source = await readFile(new URL("../server.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(source, /[^A-Za-z]fetch\((["`])https:\/\/api\.anthropic\.com|[^A-Za-z]fetch\(`\$\{openRouterBaseUrl\(\)\}\/chat/);
  assert.equal(source.match(/startApifyActor\(/g).length, 2, "запуск актора лише через runApifyActor");
});
