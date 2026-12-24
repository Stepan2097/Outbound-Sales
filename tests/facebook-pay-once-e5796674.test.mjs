import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";

import { listeningOrigin } from "./server-origin.mjs";

/**
 * Таск e5796674 (Д17 аудиту 22.12): за пошук Facebook платимо раз. Справжній server.mjs, Apify підмінено
 * (stub-network.mjs), збій вмикає файл `trouble`: datasets (оплачено, результат не читається), cut (зв'язок
 * урвався під час запуску), refused (Apify відмовив до запуску). Люди вигадані.
 */
const STUB = fileURLToPath(new URL("./stub-network.mjs", import.meta.url));
const ACTOR = "apify/google-search-scraper";
const TROUBLE = `
import fs from "node:fs";
const stubbed = globalThis.fetch;
const trouble = () => { try { return fs.readFileSync(process.env.TROUBLE_FILE, "utf8"); } catch { return ""; } };
globalThis.fetch = async (input, init) => {
  const url = String(input?.url ?? input);
  const start = /api\\.apify\\.com\\/v2\\/acts\\/.*\\/runs/.test(url);
  if (start && trouble() === "refused") return new Response("no credit", { status: 402 });
  if (start && trouble() === "cut") { await stubbed(input, init); throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNRESET" } }); }
  if (url.includes("/v2/datasets/") && trouble() === "datasets") throw new TypeError("fetch failed");
  return stubbed(input, init);
};
`;

async function withServer(saved, run) {
  const directory = await mkdtemp(join(tmpdir(), "outbound-fb-pay-"));
  const file = (name) => join(directory, name);
  await writeFile(file("state.json"), JSON.stringify({ version: 1, ...saved }), "utf8");
  await writeFile(file("trouble.mjs"), TROUBLE, "utf8");
  const child = spawn(process.execPath, ["server.mjs"], {
    cwd: new URL("..", import.meta.url),
    env: {
      ...process.env, PORT: "0", STATE_FILE_PATH: file("state.json"), MCP_LOG_PATH: file("mcp-log.jsonl"), AUTH_DEV_BYPASS: "1",
      WARMUP_SCHEDULER_DISABLED: "1", ANTHROPIC_API_KEY: "", OPENROUTER_API_KEY: "", APIFY_API_TOKEN: "test-apify-token-xyz",
      NODE_OPTIONS: `--import ${STUB} --import ${pathToFileURL(file("trouble.mjs"))}`, TROUBLE_FILE: file("trouble"),
      STUB_NETWORK_LOG: file("net.log"), STUB_APIFY_ITEMS: JSON.stringify({ [ACTOR]: [{ organicResults: [] }] })
    },
    stdio: ["ignore", "pipe", "ignore"]
  });
  const exited = new Promise((resolve) => child.once("exit", resolve));
  try {
    const origin = await listeningOrigin(child);
    const json = async (path, body) => (await fetch(`${origin}${path}`, body ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {})).json();
    const link = (name) => `https://www.linkedin.com/in/${name}`;
    await run({
      trouble: (kind) => writeFile(file("trouble"), kind, "utf8"),
      ask: (name, force = false) => json("/api/facebook/lookup", { name: "Ivan Petrenko", linkedin: link(name), force }),
      async settled(name) {
        for (let attempt = 0; attempt < 100; attempt += 1) {
          const { lookup } = await json(`/api/facebook/lookup?linkedin=${encodeURIComponent(link(name))}`);
          if (["done", "failed"].includes(lookup?.state)) return lookup;
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
        throw new Error("пошук не закінчився");
      },
      starts: async () => (await readFile(file("net.log"), "utf8").catch(() => "")).split("\n").filter((line) => line.startsWith(`apify ${ACTOR}`)).length,
      state: async () => JSON.parse(await readFile(file("state.json"), "utf8"))
    });
  } finally {
    if (child.exitCode === null) child.kill("SIGTERM");
    await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 2000))]);
    await rm(directory, { recursive: true, force: true });
  }
}

test("оплачено, результат не прочитався: повтор (і кнопка) бере оплачене, другого запуску немає", async () => {
  for (const force of [false, true]) {
    await withServer({}, async ({ trouble, ask, settled, starts }) => {
      await trouble("datasets");
      await ask("ivan");
      assert.equal((await settled("ivan")).state, "failed");
      assert.equal(await starts(), 1);
      await trouble("");
      await ask("ivan", force);
      const done = await settled("ivan");
      assert.equal(done.state, "done");
      assert.equal(done.searched.costUsd, 0.012, "ціна оплаченого запуску лишилась у результаті");
      assert.equal(await starts(), 1, "Apify запущено вдруге");
    });
  }
});

const interrupted = (extra) => ({ facebookLookups: { items: [{
  id: "fb_1", contactId: "li:ivan", state: "running", by: "", attempts: 1, person: { name: "Ivan Petrenko", linkedin: "https://www.linkedin.com/in/ivan", employers: [], schools: [] },
  createdAt: "2026-12-20T10:00:00Z", claimedAt: "2026-12-20T10:00:00Z", finishedAt: null, profile: "", result: null, error: "", ...extra
}] } });

test("сервер перезапустився після оплати: дочитує той самий запуск", async () => {
  await withServer(interrupted({ runs: { search: { at: "2026-12-20T10:00:00Z", id: "run-apify~google-search-scraper" } } }), async ({ ask, settled, starts }) => {
    await ask("olena"); // інша людина рушить чергу, не чекаючи хвилинного обходу
    assert.equal((await settled("ivan")).state, "done");
    await settled("olena");
    assert.equal(await starts(), 1, "запуск лише для іншої людини");
  });
});

test("сервер перезапустився, а чи оплачено, невідомо: сам не повторює, людина бачить причину й може шукати знову", async () => {
  for (const extra of [{ runs: { search: { at: "2026-12-20T10:00:00Z" } } }, {}]) {
    await withServer(interrupted(extra), async ({ ask, settled, starts }) => {
      await ask("olena");
      const held = await settled("ivan");
      await settled("olena");
      assert.equal(held.state, "failed");
      assert.match(held.error, /невідомо/);
      assert.equal((await ask("ivan")).reused, true);
      assert.equal(await starts(), 1);
      await ask("ivan", true);
      assert.equal((await settled("ivan")).state, "done");
      assert.equal(await starts(), 2, "кнопка запускає новий пошук");
    });
  }
});

test("зв'язок урвався під час запуску: сам не повторює", async () => {
  await withServer({}, async ({ trouble, ask, settled, starts }) => {
    await trouble("cut");
    await ask("ivan");
    assert.match((await settled("ivan")).error, /невідомо/);
    await trouble("");
    assert.equal((await ask("ivan")).lookup.state, "failed");
    assert.equal(await starts(), 1);
  });
});

test("Apify відмовив до запуску: повтор звичайний; «шукати знову» після готового платить, як раніше", async () => {
  await withServer({}, async ({ trouble, ask, settled, starts, state }) => {
    await trouble("refused");
    await ask("ivan");
    assert.match((await settled("ivan")).error, /402/);
    await trouble("");
    await ask("ivan");
    assert.equal((await settled("ivan")).state, "done");
    assert.equal(await starts(), 1);
    assert.equal((await ask("ivan")).reused, true, "свіжий готовий не шукаємо знову");
    await ask("ivan", true);
    await settled("ivan");
    assert.equal(await starts(), 2);
    assert.ok((await state()).facebookLookups.items[0].runs.search.id, "номер запуску на диску");
  });
});
