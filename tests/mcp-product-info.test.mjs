import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { listeningOrigin } from "./server-origin.mjs";

/**
 * Павло 16.12: «підтягуй актуальну інфу по курсу з сервера 1 розділу про курс». Чат через MCP
 * читає картки «Смислів» з порталу наживо (перша — FB навчання Black Affiliate) і бере факти про
 * курс лише звідти.
 */
test("product_info: чат отримує актуальну картку курсу зі «Смислів» через свій ключ", async () => {
  const directory = await mkdtemp(join(tmpdir(), "outbound-product-test-"));
  const child = spawn(process.execPath, ["server.mjs"], {
    cwd: new URL("..", import.meta.url),
    env: {
      ...process.env, PORT: "0", STATE_FILE_PATH: join(directory, "state.json"), MCP_LOG_PATH: join(directory, "mcp-log.jsonl"), AUTH_DEV_BYPASS: "1",
      WARMUP_SCHEDULER_DISABLED: "1", ANTHROPIC_API_KEY: "", OPENROUTER_API_KEY: "", APIFY_API_TOKEN: ""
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
    const rpc = async (id, method, params) => (await json(`/mcp?key=${key}`, { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id, method, params }) })).body;

    const init = (await rpc(1, "initialize", { protocolVersion: "2025-06-18" })).result.instructions;
    assert.match(init, /product_info/);

    const list = (await rpc(2, "tools/call", { name: "product_info", arguments: {} })).result.structuredContent;
    assert.equal(list.products[0].id, "fb-training");

    const course = (await rpc(3, "tools/call", { name: "product_info", arguments: { product: "курс" } })).result;
    assert.ok(!course.isError);
    assert.equal(course.structuredContent.id, "fb-training");
    assert.match(course.structuredContent.price, /€1 550/);
    assert.ok(course.structuredContent.sections.some((section) => section.title === "Формат"));

    assert.equal((await rpc(4, "tools/call", { name: "product_info", arguments: { product: "немає-такого" } })).result.isError, true);
  } finally {
    if (child.exitCode === null) child.kill("SIGTERM");
    await exited;
    await rm(directory, { recursive: true, force: true });
  }
});
