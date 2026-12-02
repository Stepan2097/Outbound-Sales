import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { mcpServer } from "../state/mcp.mjs";
import { listeningOrigin } from "./server-origin.mjs";

/**
 * Власник 01.12: «при збагаченні ти ще шукав і фейсбук акаунти, відштовхуючись від їх лінкедин акаунту …
 * і це має працювати через мсп і щоб чат активно пропонував людині знайти її профіль на фб».
 * Повний шлях без Facebook: чат ставить пошук → агент бере його й повертає кандидатів → сервер зводить
 * із LinkedIn (лише місто — мало) → чат читає результат.
 */
test("пошук Facebook: від чату через агента й назад; лише місто не підтверджує", async () => {
  const directory = await mkdtemp(join(tmpdir(), "outbound-fb-test-"));
  const statePath = join(directory, "state.json");
  await writeFile(statePath, JSON.stringify({ version: 1 }), "utf8");
  const child = spawn(process.execPath, ["server.mjs"], {
    cwd: new URL("..", import.meta.url),
    env: { ...process.env, PORT: "0", STATE_FILE_PATH: statePath, MCP_LOG_PATH: join(directory, "mcp-log.jsonl"), AUTH_DEV_BYPASS: "1", WARMUP_SCHEDULER_DISABLED: "1", WARMUP_AGENT_TOKEN: "agent-secret", ANTHROPIC_API_KEY: "", OPENROUTER_API_KEY: "" },
    stdio: ["ignore", "pipe", "ignore"]
  });
  const exited = new Promise((resolve) => child.once("exit", resolve));
  try {
    const origin = await listeningOrigin(child);
    const json = async (path, init = {}) => {
      const response = await fetch(`${origin}${path}`, { ...init, headers: { "content-type": "application/json", ...(init.headers || {}) } });
      return { status: response.status, body: await response.json() };
    };
    const agent = (path, init = {}) => json(`/api/warmup/agent/facebook/${path}`, { ...init, headers: { "x-agent-token": "agent-secret" } });
    const key = (await json("/api/account/tokens")).body.links[0].key;
    const rpc = (id, name, args) => json(`/mcp?key=${key}`, { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } }) });

    // Чат дізнається, що пропонувати, з інструкції й опису інструментів.
    const init = await json(`/mcp?key=${key}`, { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26" } }) });
    assert.match(init.body.result.instructions, /Facebook/);
    const tools = (await json(`/mcp?key=${key}`, { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }) })).body.result.tools.map((tool) => tool.name);
    assert.ok(tools.includes("find_facebook_profile") && tools.includes("get_facebook_profile"));

    assert.equal((await rpc(3, "find_facebook_profile", { name: "Maria Shevchyk" })).body.result.isError, true, "без посилання LinkedIn шукати нема від чого");
    assert.equal((await rpc(4, "get_facebook_profile", { linkedin_url: "https://www.linkedin.com/in/maria-shevchyk-4a1b2c3d" })).body.result.structuredContent.state, "not_searched");

    const queued = await rpc(5, "find_facebook_profile", { name: "Maria Shevchyk", linkedin_url: "https://www.linkedin.com/in/maria-shevchyk-4a1b2c3d", company: "Digitalbeat", city: "Kyiv" });
    assert.equal(queued.body.result.structuredContent.state, "queued");
    assert.equal((await rpc(6, "find_facebook_profile", { name: "Maria Shevchyk", linkedin_url: "https://www.linkedin.com/in/maria-shevchyk-4a1b2c3d" })).body.result.structuredContent.state, "queued", "вдруге не ставимо");

    // Агент без токена не пройде; з токеном бере завдання один раз.
    assert.equal((await json("/api/warmup/agent/facebook/next")).status, 401);
    const taken = await agent("next");
    assert.equal(taken.body.job.person.name, "Maria Shevchyk");
    assert.equal((await agent("next")).body.job, null);
    assert.equal((await rpc(7, "get_facebook_profile", { linkedin_url: "https://www.linkedin.com/in/maria-shevchyk-4a1b2c3d" })).body.result.structuredContent.state, "running");

    // Знайшов лише збіг міста: цього мало.
    const sent = await agent("result", { method: "POST", body: JSON.stringify({
      id: taken.body.job.id, profile: "fb 1",
      linkedin: { name: "Maria Shevchyk", city: "Kyiv", schools: [], employers: ["Digitalbeat"], headline: "Head of UA" },
      candidates: [
        { name: "Марія Шевчик", url: "https://www.facebook.com/profile.php?id=111", livesIn: "Kyiv, Ukraine", works: [], education: [] },
        { name: "Maria Kovalenko", url: "https://www.facebook.com/maria.k", livesIn: "Kyiv", works: ["Digitalbeat"], education: [] }
      ]
    }) });
    assert.equal(sent.status, 200);
    // Роботодавець у LinkedIn (Digitalbeat) збігається лише в Kovalenko, але в неї інше прізвище → «ні».
    const result = (await rpc(8, "get_facebook_profile", { linkedin_url: "https://www.linkedin.com/in/maria-shevchyk-4a1b2c3d" })).body.result.structuredContent;
    assert.equal(result.state, "done");
    assert.equal(result.found, null, "лише місто — не підтвердження");
    assert.equal(result.possible_not_confirmed.length, 1);
    assert.match(result.possible_not_confirmed[0].why_not_enough, /цього мало/);

    // Повторний результат на закінчений пошук ігнорується.
    assert.equal((await agent("result", { method: "POST", body: JSON.stringify({ id: taken.body.job.id, error: "пізно" }) })).body.ignored, true);

    // Новий пошук (force): тепер збігається роботодавець: підтверджено.
    const again = await rpc(9, "find_facebook_profile", { name: "Maria Shevchyk", linkedin_url: "https://www.linkedin.com/in/maria-shevchyk-4a1b2c3d", company: "Digitalbeat", force: true });
    assert.equal(again.body.result.structuredContent.state, "queued");
    const second = await agent("next");
    await agent("result", { method: "POST", body: JSON.stringify({ id: second.body.job.id, profile: "fb 2", candidates: [{ name: "Maria Shevchyk", url: "https://www.facebook.com/maria.shevchyk.ua", works: ["Head of UA at Digitalbeat"] }] }) });
    const done = (await rpc(10, "get_facebook_profile", { linkedin_url: "https://www.linkedin.com/in/maria-shevchyk-4a1b2c3d" })).body.result.structuredContent;
    assert.equal(done.found.url, "https://www.facebook.com/maria.shevchyk.ua");
    assert.match(done.found.confirmed_by[0], /роботодавець/);
    assert.match(done.note, /LinkedIn/, "сторінку LinkedIn не вдалося прочитати: так і сказано");

    // Помилка агента видна як «не вдалось».
    await rpc(11, "find_facebook_profile", { name: "Ivan Petrenko", linkedin_url: "https://www.linkedin.com/in/ivan-petrenko" });
    const third = await agent("next");
    await agent("result", { method: "POST", body: JSON.stringify({ id: third.body.job.id, error: "Facebook-профілі не відкрили пошук: fb 1: профіль не залогінений" }) });
    const failed = (await rpc(12, "get_facebook_profile", { linkedin_url: "https://www.linkedin.com/in/ivan-petrenko" })).body.result.structuredContent;
    assert.equal(failed.state, "failed");
    assert.match(failed.error, /не залогінений/);
  } finally {
    if (child.exitCode === null) child.kill("SIGTERM");
    await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 2000))]);
    await rm(directory, { recursive: true, force: true });
  }
});
