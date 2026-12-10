import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { listeningOrigin } from "./server-origin.mjs";

/**
 * Власник 01.12: «при збагаченні ти ще шукав і фейсбук акаунти … і це має працювати через мсп і щоб чат
 * активно пропонував людині знайти її профіль на фб». Таск c25283f7 (10.12): шукати через Apify, а не
 * через наші акаунти. Повний шлях без мережі (заглушка Apify): чат ставить пошук → сервер питає актор
 * Google Search → зводить кандидатів із даними людини (лише місто — мало) → чат читає результат.
 */
const STUB = fileURLToPath(new URL("./stub-network.mjs", import.meta.url));
const ACTOR = "apify/google-search-scraper";
const SECRET = "test-apify-token-xyz";
// Публічна сторінка кандидата (актор Facebook) і LinkedIn людини (актор LinkedIn): те, чого немає в Google.
const FACEBOOK_PROFILE = { username: "maria.shevchyk.ua", name: "Maria Shevchyk", work: ["Head of UA at Digitalbeat"], workHistory: [{ organization: "Digitalbeat" }], education: [], currentCity: "Kyiv", profilePictureUrl: "" };
const LINKEDIN_PROFILE = { firstName: "Maria", lastName: "Shevchyk", headline: "Head of UA", location: { parsed: { city: "Kyiv" } }, education: [{ schoolName: "KNU" }], experience: [{ companyName: "Digitalbeat" }, { companyName: "OldCo" }], photo: "" };

const PAGE = {
  organicResults: [
    // У видачі роботодавця немає: його знайде лише читання сторінки кандидата.
    { url: "https://www.facebook.com/maria.shevchyk.ua", title: "Maria Shevchyk | Facebook", description: "Lives in Kyiv" },
    { url: "https://www.facebook.com/maria.kovalenko", title: "Maria Kovalenko | Facebook", description: "Lives in Kyiv, Ukraine" },
    { url: "https://www.facebook.com/groups/ua-marketers", title: "Maria Shevchyk community", description: "Group" }
  ]
};

async function withServer(env, run) {
  const directory = await mkdtemp(join(tmpdir(), "outbound-fb-test-"));
  const statePath = join(directory, "state.json");
  await writeFile(statePath, JSON.stringify({ version: 1 }), "utf8");
  const logPath = join(directory, "net.log");
  const child = spawn(process.execPath, ["server.mjs"], {
    cwd: new URL("..", import.meta.url),
    env: {
      ...process.env, PORT: "0", STATE_FILE_PATH: statePath, MCP_LOG_PATH: join(directory, "mcp-log.jsonl"), AUTH_DEV_BYPASS: "1",
      WARMUP_SCHEDULER_DISABLED: "1", WARMUP_AGENT_TOKEN: "agent-secret", ANTHROPIC_API_KEY: "", OPENROUTER_API_KEY: "", APIFY_API_TOKEN: "",
      NODE_OPTIONS: `--import ${STUB}`, STUB_NETWORK_LOG: logPath, STUB_APIFY_ITEMS: JSON.stringify({ [ACTOR]: [PAGE], "memo23/facebook-profile-scraper": [FACEBOOK_PROFILE], "harvestapi/linkedin-profile-scraper": [LINKEDIN_PROFILE] }), STUB_APIFY_RUN_USD: "0.0125", ...env
    },
    stdio: ["ignore", "pipe", "ignore"]
  });
  const exited = new Promise((resolve) => child.once("exit", resolve));
  try {
    const origin = await listeningOrigin(child);
    const json = async (path, init = {}) => {
      const response = await fetch(`${origin}${path}`, { ...init, headers: { "content-type": "application/json", ...(init.headers || {}) } });
      return { status: response.status, body: await response.json() };
    };
    const key = (await json("/api/account/tokens")).body.links[0].key;
    const rpc = (id, name, args) => json(`/mcp?key=${key}`, { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } }) });
    await run({ json, rpc, key, read: async () => ({ state: await readFile(statePath, "utf8"), net: await readFile(logPath, "utf8").catch(() => "") }) });
  } finally {
    if (child.exitCode === null) child.kill("SIGTERM");
    await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 2000))]);
    await rm(directory, { recursive: true, force: true });
  }
}

const settled = async (rpc, id, args) => {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const view = (await rpc(id + attempt, "get_facebook_profile", args)).body.result.structuredContent;
    if (view.state === "done" || view.state === "failed") return view;
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error("пошук не закінчився");
};

test("пошук Facebook через Apify: від чату до результату; лише місто не підтверджує; ключ ніде не видно", async () => {
  await withServer({ APIFY_API_TOKEN: SECRET }, async ({ json, rpc, key, read }) => {
    const init = await json(`/mcp?key=${key}`, { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26" } }) });
    assert.match(init.body.result.instructions, /Facebook/);
    const tools = (await json(`/mcp?key=${key}`, { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }) })).body.result.tools.map((tool) => tool.name);
    assert.ok(tools.includes("find_facebook_profile") && tools.includes("get_facebook_profile"));

    assert.equal((await rpc(3, "find_facebook_profile", { name: "Maria Shevchyk" })).body.result.isError, true, "без посилання LinkedIn шукати нема від чого");
    const link = "https://www.linkedin.com/in/maria-shevchyk-4a1b2c3d";
    assert.equal((await rpc(4, "get_facebook_profile", { linkedin_url: link })).body.result.structuredContent.state, "not_searched");

    // Роботодавець (Digitalbeat) є лише на сторінці Шевчик, яку читає окремий актор: підтверджено, без акаунтів Facebook.
    await rpc(5, "find_facebook_profile", { name: "Maria Shevchyk", linkedin_url: link, company: "Digitalbeat", city: "Kyiv" });
    const done = await settled(rpc, 10, { linkedin_url: link });
    assert.equal(done.state, "done");
    assert.equal(done.found.url, "https://www.facebook.com/maria.shevchyk.ua");
    assert.match(done.found.confirmed_by[0], /роботодавець/);
    assert.match(done.note, /Apify/, "сказано, чим шукали");

    // Вартість трьох запусків (Google, LinkedIn, сторінка кандидата) і кількість кандидатів лежать у результаті пошуку.
    const raw = (await json(`/api/facebook/lookup?linkedin=${encodeURIComponent(link)}`)).body.lookup;
    assert.equal(raw.searched.via, "apify");
    assert.equal(raw.searched.costUsd, 0.0375);
    assert.equal(raw.searched.candidates, 2);
    assert.equal(raw.searched.profilesRead, 1, "сторінку читаємо лише в тих, чиє імʼя збіглося");
    assert.equal(raw.searched.linkedinRead, true);

    // Лише місто (Kyiv) збігається в Коваленко: цього мало, знайденим не стає.
    const link2 = "https://www.linkedin.com/in/maria-kovalenko-77";
    await rpc(20, "find_facebook_profile", { name: "Maria Kovalenko", linkedin_url: link2, company: "Other Co", city: "Kyiv" });
    const weak = await settled(rpc, 30, { linkedin_url: link2 });
    assert.equal(weak.found, null);
    assert.equal(weak.possible_not_confirmed.length, 1);
    assert.match(weak.possible_not_confirmed[0].why_not_enough, /цього мало/);

    // Агент Facebook-пошуку нічого не бере: акаунти Facebook для пошуку не потрібні.
    const next = await json("/api/warmup/agent/facebook/next", { headers: { "x-agent-token": "agent-secret" } });
    assert.equal(next.body.job, null);

    // Актор викликано через Apify із ключем сервера; сам ключ не лежить ні в стані, ні в журналі мережі.
    const { state, net } = await read();
    assert.match(net, /apify apify\/google-search-scraper charge=/);
    assert.equal(state.includes(SECRET), false, "ключ Apify не пишеться в стан відкритим");
    assert.equal(net.includes(SECRET), false);
  });
});

test("пошук Facebook без ключа Apify: зрозуміла помилка, а не вічна черга", async () => {
  await withServer({}, async ({ rpc }) => {
    const link = "https://www.linkedin.com/in/ivan-petrenko";
    await rpc(1, "find_facebook_profile", { name: "Ivan Petrenko", linkedin_url: link });
    const failed = await settled(rpc, 10, { linkedin_url: link });
    assert.equal(failed.state, "failed");
    assert.match(failed.error, /Apify не налаштовано/);
  });
});
