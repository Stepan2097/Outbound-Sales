import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { BOOTSTRAP_TOKEN_ENV, checkBootstrapToken } from "../state/bootstrap-token.mjs";
import { noteStateWriteFailure, noteStateWriteOk, resetStateWriteHealth, stateWriteAlert, stateWriteHealth } from "../state/write-health.mjs";
import { readSavedState } from "./saved-state.mjs";
import { listeningOrigin } from "./server-origin.mjs";

// Таск 462006c3 (аудит Outbound, баги Е2, Е3, Е10). Три двері, якими стан робочого
// простору зникав мовчки: файл, що не читається, ставав порожнім простором і
// перезаписувався; порожній список користувачів відкривав створення власника будь-кому;
// невдалий запис на диск бачила лише консоль контейнера.

const QUIET = { OPENROUTER_API_KEY: "", OPENROUTER_ANALYSIS_MODEL: "", OPENROUTER_WRITING_MODEL: "", TRANSCRIPT_WEBHOOK_TOKEN: "", WARMUP_SCHEDULER_DISABLED: "1" };

async function space() {
  const directory = await mkdtemp(join(tmpdir(), "outbound-state-safety-"));
  return { directory, statePath: join(directory, "state.json"), cleanup: () => rm(directory, { recursive: true, force: true }) };
}

function launch(statePath, env = {}) {
  const base = { ...process.env, ...QUIET, PORT: "0", STATE_FILE_PATH: statePath };
  delete base[BOOTSTRAP_TOKEN_ENV];
  const child = spawn(process.execPath, ["server.mjs"], {
    cwd: new URL("..", import.meta.url),
    env: { ...base, ...env },
    stdio: ["ignore", "pipe", "pipe"]
  });
  let stderr = "";
  child.stderr.on("data", (chunk) => { stderr += String(chunk); });
  const exited = new Promise((resolve) => child.once("exit", (code, signal) => resolve({ code, signal })));
  return { child, exited, stderr: () => stderr };
}

async function boot(statePath, env = {}) {
  const { child, exited, stderr } = launch(statePath, env);
  const origin = await listeningOrigin(child);
  const call = async (method, path, body) => {
    const response = await fetch(`${origin}${path}`, {
      method,
      headers: body === undefined ? {} : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    return { status: response.status, payload: await response.json().catch(() => ({})) };
  };
  return {
    stderr,
    get: (path) => call("GET", path),
    post: (path, body = {}) => call("POST", path, body),
    async stop() {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
      await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 2000))]);
    }
  };
}

const sha = (buffer) => createHash("sha256").update(buffer).digest("hex");

// ── файл стану, що не читається ────────────────────────────────────────────

for (const [name, content] of [
  ["обрізаний JSON", '{"version":1,"users":[{"id":"u-1","email":"owner@example.test","role":"admin"'],
  ["порожній файл", ""],
  ["JSON, але не об'єкт стану", "[1,2,3]"]
]) {
  test(`зіпсований файл стану (${name}): сервер не стартує, причина в лозі, файл не змінено`, async () => {
    const place = await space();
    try {
      await writeFile(place.statePath, content, "utf8");
      const before = { hash: sha(await readFile(place.statePath)), mtimeMs: (await stat(place.statePath)).mtimeMs };
      const server = launch(place.statePath, { AUTH_DEV_BYPASS: "1" });
      let listening = "";
      server.child.stdout.on("data", (chunk) => { listening += String(chunk); });
      const result = await Promise.race([server.exited, new Promise((resolve) => setTimeout(() => resolve(null), 10000))]);
      if (!result) server.child.kill("SIGKILL");
      assert.ok(result, "сервер не вийшов сам за 10 с, тобто стартував на зіпсованому файлі");
      assert.equal(result.code, 1, "вихід має бути з кодом 1, щоб оркестратор не вважав старт вдалим");
      assert.doesNotMatch(listening, /running at http/, "сервер почав слухати порт");
      assert.match(server.stderr(), /\[state\] Refusing to start/);
      assert.ok(server.stderr().includes(place.statePath), "у лозі має бути шлях файла, який не прочитався");
      assert.match(server.stderr(), /left untouched/);
      const after = { hash: sha(await readFile(place.statePath)), mtimeMs: (await stat(place.statePath)).mtimeMs };
      assert.deepEqual(after, before, "файл стану на диску змінився");
    } finally {
      await place.cleanup();
    }
  });
}

test("цілий файл стану піднімається як раніше, а без файла сервер стартує з порожнього простору", async () => {
  const place = await space();
  let server;
  try {
    await writeFile(place.statePath, JSON.stringify({ version: 1, budgets: { monthlyWorkspaceBudgetUsd: 321, dailyWorkspaceBudgetUsd: 12, perUserMonthlyBudgetUsd: 34, hardLimitEnabled: true, warningThresholdPercent: 70 } }), "utf8");
    server = await boot(place.statePath, { AUTH_DEV_BYPASS: "1" });
    assert.equal((await server.get("/api/state")).payload.budgets.monthlyWorkspaceBudgetUsd, 321);
    await server.stop();

    await rm(place.statePath);
    server = await boot(place.statePath, { AUTH_DEV_BYPASS: "1" });
    const health = await server.get("/health");
    assert.equal(health.status, 200);
    assert.equal(health.payload.status, "ok");
  } finally {
    await server?.stop();
    await place.cleanup();
  }
});

// ── створення власника ─────────────────────────────────────────────────────

const OWNER = { name: "Owner", email: "owner@example.test", password: "correct-horse-battery" };
const TOKEN = "t".repeat(32);

test("створення власника при порожньому списку користувачів: без токена з оточення відмова", async () => {
  const place = await space();
  let server;
  try {
    server = await boot(place.statePath);
    const bare = await server.post("/api/auth/bootstrap", OWNER);
    assert.equal(bare.status, 403);
    assert.match(bare.payload.error, /OUTBOUND_BOOTSTRAP_TOKEN/);
    // Токен у запиті нічого не дає, поки його не задано на сервері.
    const guessed = await server.post("/api/auth/bootstrap", { ...OWNER, bootstrapToken: TOKEN });
    assert.equal(guessed.status, 403);
  } finally {
    await server?.stop();
    await place.cleanup();
  }
});

test("створення власника: з токеном в оточенні проходить лише запит із цим самим токеном", async () => {
  const place = await space();
  let server;
  try {
    server = await boot(place.statePath, { [BOOTSTRAP_TOKEN_ENV]: TOKEN });
    const missing = await server.post("/api/auth/bootstrap", OWNER);
    assert.equal(missing.status, 403);
    const wrong = await server.post("/api/auth/bootstrap", { ...OWNER, bootstrapToken: "w".repeat(32) });
    assert.equal(wrong.status, 403);
    assert.match(wrong.payload.error, /Токен запуску не підходить/);
    // З правильним токеном запит минає перевірку й упирається вже в те, що в тесті немає
    // сервера входу: будь-яка відповідь, крім відмови за токеном.
    const right = await server.post("/api/auth/bootstrap", { ...OWNER, bootstrapToken: TOKEN });
    assert.notEqual(right.status, 403, JSON.stringify(right.payload));
    assert.doesNotMatch(String(right.payload.error || ""), /[Тт]окен/);
  } finally {
    await server?.stop();
    await place.cleanup();
  }
});

test("токен створення власника: закороткий не вважається заданим, використаний удруге не діє", async () => {
  const place = await space();
  try {
    const usedPath = join(place.directory, ".bootstrap-token.used");
    assert.equal(checkBootstrapToken("short", { env: { [BOOTSTRAP_TOKEN_ENV]: "short" }, usedPath }).ok, false);
    assert.equal(checkBootstrapToken("", { env: {}, usedPath }).ok, false);
    const env = { [BOOTSTRAP_TOKEN_ENV]: TOKEN };
    const first = checkBootstrapToken(TOKEN, { env, usedPath });
    assert.equal(first.ok, true);
    await first.burn();
    const second = checkBootstrapToken(TOKEN, { env, usedPath });
    assert.equal(second.ok, false);
    assert.equal(second.status, 403);
    assert.match(second.error, /вже використано/);
    // У файлі лежить відбиток, самого токена там немає.
    const marker = await readFile(usedPath, "utf8");
    assert.ok(!marker.includes(TOKEN));
    assert.match(marker.trim(), /^[0-9a-f]{64}$/);
    // Новий токен після використаного працює.
    const next = "n".repeat(32);
    assert.equal(checkBootstrapToken(next, { env: { [BOOTSTRAP_TOKEN_ENV]: next }, usedPath }).ok, true);
  } finally {
    await place.cleanup();
  }
});

// ── невдалий запис стану ───────────────────────────────────────────────────

test("пам'ятка про запис стану: помилка накопичується, вдалий запис її знімає", () => {
  resetStateWriteHealth();
  assert.deepEqual(stateWriteHealth(), { ok: true, lastOkAt: null });
  assert.equal(stateWriteAlert(), null);
  const failure = Object.assign(new Error("ENOSPC: no space left on device, write '/data/.outbound-state.json.1.tmp'"), { code: "ENOSPC" });
  noteStateWriteFailure(failure, new Date("2026-12-04T10:00:00Z"));
  noteStateWriteFailure(failure, new Date("2026-12-04T10:01:00Z"));
  const open = stateWriteHealth();
  assert.equal(open.ok, false);
  assert.equal(open.failures, 2);
  assert.equal(open.failedSince, "2026-12-04T10:00:00.000Z");
  assert.equal(open.lastFailedAt, "2026-12-04T10:01:00.000Z");
  assert.equal(open.code, "ENOSPC");
  assert.ok(!JSON.stringify(open).includes("/data/"), "відкритий /health не показує шляхів");
  assert.match(stateWriteAlert().message, /no space left/);
  noteStateWriteOk(new Date("2026-12-04T10:02:00Z"));
  assert.deepEqual(stateWriteHealth(), { ok: true, lastOkAt: "2026-12-04T10:02:00.000Z" });
  assert.equal(stateWriteAlert(), null);
});

const BUDGETS = { monthlyWorkspaceBudgetUsd: 100, dailyWorkspaceBudgetUsd: 10, perUserMonthlyBudgetUsd: 20, hardLimitEnabled: true, warningThresholdPercent: 60 };

/** Запис ламається й для root (тести деплою йдуть у контейнері під root): на місці файла стану стоїть непорожня тека. */
async function breakStateWrites(statePath) {
  // Сервер може дописати стан між видаленням файла й створенням теки (EEXIST): тоді ще раз.
  for (let attempt = 0; ; attempt += 1) {
    await rm(statePath, { force: true, recursive: true });
    try {
      await mkdir(statePath);
      break;
    } catch (error) {
      if (error.code !== "EEXIST" || attempt >= 50) throw error;
    }
  }
  await writeFile(join(statePath, "occupied"), "x");
}

test("запис стану не вдався: /health показує помилку, адмін отримує попередження, після вдалого запису воно зникає", async () => {
  const place = await space();
  let server;
  try {
    server = await boot(place.statePath, { AUTH_DEV_BYPASS: "1" });
    assert.equal((await server.post("/api/budgets/update", BUDGETS)).status, 200);
    const calm = await server.get("/health");
    assert.equal(calm.payload.status, "ok");
    assert.equal(calm.payload.stateWrite.ok, true);
    assert.equal((await server.post("/api/account/heartbeat", { tabId: "t" })).payload.systemAlerts, undefined);

    await breakStateWrites(place.statePath);
    assert.equal((await server.post("/api/budgets/update", { ...BUDGETS, monthlyWorkspaceBudgetUsd: 200 })).status, 200);
    for (const path of ["/health", "/api/health"]) {
      const broken = await server.get(path);
      assert.equal(broken.status, 200, `${path}: код лишається 200, інакше Docker зніме контейнер з проксі`);
      assert.equal(broken.payload.status, "degraded");
      assert.equal(broken.payload.stateWrite.ok, false);
      assert.ok(broken.payload.stateWrite.failures >= 1);
      assert.ok(broken.payload.stateWrite.failedSince);
      assert.match(broken.payload.stateWrite.code, /^E[A-Z]+$/);
      assert.ok(!JSON.stringify(broken.payload).includes(place.directory), `${path} показує шлях на диску`);
    }
    const beat = await server.post("/api/account/heartbeat", { tabId: "t" });
    assert.equal(beat.status, 200);
    assert.equal(beat.payload.systemAlerts?.length, 1);
    assert.equal(beat.payload.systemAlerts[0].kind, "state_write_failed");
    assert.ok(beat.payload.systemAlerts[0].since);
    assert.ok(beat.payload.systemAlerts[0].message);
    assert.match(server.stderr(), /Could not persist workspace memory/);

    await rm(place.statePath, { recursive: true, force: true });
    assert.equal((await server.post("/api/budgets/update", { ...BUDGETS, monthlyWorkspaceBudgetUsd: 300 })).status, 200);
    const healed = await server.get("/health");
    assert.equal(healed.payload.status, "ok");
    assert.equal(healed.payload.stateWrite.ok, true);
    assert.equal((await server.post("/api/account/heartbeat", { tabId: "t" })).payload.systemAlerts, undefined);
    assert.equal((await readSavedState(place.statePath)).budgets.monthlyWorkspaceBudgetUsd, 300);
  } finally {
    await server?.stop();
    await place.cleanup();
  }
});

test("попередження про невдалий запис стану отримує лише адмін", async () => {
  const place = await space();
  let server;
  try {
    // Локальний вхід без пароля бере збережений профіль цієї людини разом з її роллю.
    await writeFile(place.statePath, JSON.stringify({
      version: 1,
      users: [
        { id: "u-owner", email: "owner@example.test", name: "Owner", role: "admin", status: "active", createdAt: new Date().toISOString() },
        { id: "dev-user", email: "developer@localhost", name: "Seller", role: "seller", status: "active", createdAt: new Date().toISOString() }
      ]
    }), "utf8");
    server = await boot(place.statePath, { AUTH_DEV_BYPASS: "1" });
    assert.equal((await server.get("/api/auth/status")).payload.user?.role, "seller", "припущення тесту: запит іде від продавця");
    await breakStateWrites(place.statePath);
    // Удар серцебиття сам просить записати стан (не частіше ніж раз на 30 с): перший удар тут і є той запис.
    await server.post("/api/account/heartbeat", { tabId: "t" });
    const deadline = Date.now() + 5000;
    let health;
    do {
      await new Promise((resolve) => setTimeout(resolve, 100));
      health = (await server.get("/health")).payload;
    } while (health.status !== "degraded" && Date.now() < deadline);
    assert.equal(health.status, "degraded", "запис стану мав упасти");
    const beat = await server.post("/api/account/heartbeat", { tabId: "t" });
    assert.equal(beat.status, 200);
    assert.equal(beat.payload.systemAlerts, undefined);
  } finally {
    await server?.stop();
    await place.cleanup();
  }
});

// ── інтерфейс ──────────────────────────────────────────────────────────────

test("форма створення власника просить токен, а смуга про невдалий запис стоїть у розмітці", async () => {
  const html = await readFile(new URL("../app/index.html", import.meta.url), "utf8");
  const core = await readFile(new URL("../app/core.js", import.meta.url), "utf8");
  const css = await readFile(new URL("../app/styles/system-notice.css", import.meta.url), "utf8");
  assert.match(html, /id="authTokenInput"/);
  assert.match(html, /id="systemNotice"[^>]*hidden/);
  assert.match(html, /\/styles\/system-notice\.css/);
  assert.match(core, /bootstrapToken: document\.getElementById\("authTokenInput"\)\.value/);
  assert.match(core, /querySelector\("\.auth-token-field"\)\.hidden = !bootstrap/);
  assert.match(core, /renderSystemNotice\(beat\?\.systemAlerts\)/);
  assert.match(core, /Зміни не зберігаються на диск/);
  assert.match(css, /\.system-notice\[hidden\]\s*\{\s*display:\s*none/);
});
