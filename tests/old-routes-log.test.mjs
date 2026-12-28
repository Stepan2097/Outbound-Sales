import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { logOldRoute, useOldRoutesLog } from "../state/old-routes-log.mjs";
import { listeningOrigin } from "./server-origin.mjs";

// Старі адреси прибрано за непрямими доказами (таск a9718c4c), тож помилку видно лише тут:
// хтось кличе адресу, якої немає, і рядок лишається й після наступного деплою.

const lines = async (file) => (await readFile(file, "utf8").catch(() => "")).split("\n").filter(Boolean).map((line) => JSON.parse(line));

async function until(read, ready) {
  for (let at = 0; at < 50; at += 1) {
    const value = await read();
    if (ready(value)) return value;
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  return read();
}

test("виклик адреси, якої немає, лягає в журнал поруч зі станом без тіла й параметрів", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "outbound-old-routes-"));
  const env = { ...process.env, PORT: "0", STATE_FILE_PATH: join(directory, "state.json"), AUTH_DEV_BYPASS: "1", WARMUP_SCHEDULER_DISABLED: "1" };
  for (const key of ["APP_ENV", "NODE_ENV", "OLD_ROUTES_LOG_PATH"]) delete env[key];
  const child = spawn(process.execPath, ["server.mjs"], { cwd: new URL("..", import.meta.url), env, stdio: ["ignore", "pipe", "pipe"] });
  t.after(async () => {
    const exited = new Promise((resolve) => child.once("exit", resolve));
    child.kill();
    await exited;
    await rm(directory, { recursive: true, force: true });
  });
  const origin = await listeningOrigin(child);
  const ask = (path, options) => fetch(`${origin}${path}`, options);
  const post = (path) => ask(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ apiKey: "secret-in-body" }) });

  assert.equal((await ask("/api/account/profile")).status, 200);
  assert.equal((await post("/api/no-such-route?token=secret-in-query")).status, 404);
  assert.equal((await post("/api/no-such-route")).status, 404);
  // Лишена через сумнів: відповідає, як і раніше, і теж видна в журналі.
  assert.equal((await ask("/api/research/jobs/none")).status, 404);

  const file = join(directory, "old-routes-log.jsonl");
  const rows = await until(() => lines(file), (value) => value.length >= 2);
  assert.deepEqual(rows.map((row) => [row.request, row.status]), [["POST /api/no-such-route", 404], ["GET /api/research/jobs/none", "стара"]]);
  assert.equal(JSON.stringify(rows).includes("secret"), false, "у журнал потрапив вміст запиту");
});

test("та сама адреса пишеться раз на хвилину, інша людина чи інша адреса одразу", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "outbound-old-routes-"));
  t.after(() => { useOldRoutesLog(""); return rm(directory, { recursive: true, force: true }); });
  const file = join(directory, "log.jsonl");
  useOldRoutesLog(file);
  const call = { method: "POST", route: "/api/x", status: 404, email: "a@example.com" };
  assert.equal(await logOldRoute(call, 1_000_000), true);
  assert.equal(await logOldRoute(call, 1_030_000), false);
  assert.equal(await logOldRoute({ ...call, email: "b@example.com" }, 1_030_000), true);
  assert.equal(await logOldRoute(call, 1_060_000), true);
  assert.equal((await lines(file)).length, 3);

  // Диск не прийняв запис: запит людини це не ламає.
  useOldRoutesLog(join(directory, "немає", "log.jsonl"));
  assert.equal(await logOldRoute({ ...call, route: "/api/y" }, 1_060_000), true);
});
