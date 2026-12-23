/**
 * Стенд Outbound Sales однією командою: `npm run stand`.
 *
 * Справжній server.mjs і справжні екрани, а бази, акаунти й переписки вигадані (stand/data.mjs).
 * Кожен запуск починає з чистих даних: усе живе в пам'яті й у тимчасовій папці, яка стирається.
 * Назовні не виходить нічого: сервер під замком (stand/no-network.mjs), сторінка під CSP.
 */
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { watchFile, unwatchFile, openSync, closeSync, rmSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { logic, seed, seedState, seedWorkLog } from "./data.mjs";
import { createFakeDb } from "./fake-db.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = dirname(here);

const freePort = () => new Promise((resolve) => {
  const probe = http.createServer().listen(0, "127.0.0.1", () => { const { port } = probe.address(); probe.close(() => resolve(port)); });
});

/**
 * Змінні сервера: повний список, а не доповнення до оточення. Ключ із термінала чи .env сюди не
 * потрапляє. Платні сервіси мають вигадані ключі, щоб код справді спробував подзвонити і був зупинений.
 */
function serverEnv({ port, dbPort, dir, networkLog }) {
  const database = `http://127.0.0.1:${dbPort}`;
  const fake = "stand-not-a-key";
  return {
    PATH: process.env.PATH, HOME: dir, TMPDIR: dir, TZ: process.env.TZ || "Europe/Kyiv", NODE_ENV: "development",
    PORT: String(port), LISTEN_HOST: "127.0.0.1", AUTH_DEV_BYPASS: "1",
    STATE_FILE_PATH: join(dir, "outbound-state.json"), OUTBOUND_SECRETS_KEY: "stand-secrets-key-for-invented-data-only",
    SUPABASE_URL: database, SUPABASE_API_KEY: fake, WARMUP_CRM_SUPABASE_URL: database, WARMUP_CRM_SERVICE_ROLE_KEY: fake, ANTY_SUPABASE_URL: database, ANTY_SERVICE_ROLE_KEY: fake,
    ANTHROPIC_API_KEY: fake, OPENROUTER_API_KEY: fake, APIFY_API_TOKEN: fake,
    // Фонове, що саме ходило б у платні сервіси чи DNS без жодної дії людини.
    REPLY_LABELS: "off", ESP_MONITOR: "off", ESP_WARMUP: "off", LEADGEN_DIGEST: "off",
    STAND_OPEN_PORTS: `${port},${dbPort}`, STAND_NETWORK_LOG: networkLog
  };
}

// Сторінка бере лише своє: інакше браузер сам пішов би по шрифти й іконки.
const CSP = "default-src 'self' data: blob: 'unsafe-inline' 'unsafe-eval'; form-action 'self'";
const BANNER = `<div style="position:fixed;left:50%;top:0;transform:translateX(-50%);z-index:99999;pointer-events:none;padding:0 10px;border-radius:0 0 8px 8px;background:#b45309;color:#fff;font:600 10px/1.5 system-ui;white-space:nowrap">Стенд: дані вигадані, без мережі</div>`;

/** Чужі адреси в розмітці: іконки зі стенда, решта (шрифти) прибрана. */
export function offlinePage(html) {
  return html
    .replace(/(<script\b[^>]*\bsrc=")https?:\/\/[^"]*lucide[^"]*"/g, "$1/__stand/icons.js\"")
    .replace(/<link\b[^>]*\bhref="https?:\/\/[^"]*"[^>]*>/g, "")
    .replace(/(<body\b[^>]*>)/, `$1${BANNER}`);
}

function frontDoor(target) {
  return http.createServer(async (request, response) => {
    if (request.url === "/__stand/icons.js") {
      response.writeHead(200, { "Content-Type": "text/javascript; charset=utf-8", "Content-Security-Policy": CSP });
      return response.end(await readFile(join(here, "icons.js")));
    }
    const headers = { ...request.headers };
    // Сторінку треба прочитати й поправити: просимо її цілою і нестиснутою.
    const wantsPage = request.method === "GET" && String(headers.accept || "").includes("text/html");
    if (wantsPage) for (const name of ["accept-encoding", "if-none-match", "if-modified-since"]) delete headers[name];
    const inner = http.request({ host: "127.0.0.1", port: target, method: request.method, path: request.url, headers }, async (answer) => {
      const out = { ...answer.headers, "content-security-policy": CSP };
      if (!wantsPage || !String(answer.headers["content-type"]).includes("text/html")) { response.writeHead(answer.statusCode, out); return answer.pipe(response); }
      let html = "";
      answer.setEncoding("utf8");
      for await (const chunk of answer) html += chunk;
      for (const name of ["content-length", "etag", "transfer-encoding"]) delete out[name];
      response.writeHead(answer.statusCode, { ...out, "cache-control": "no-store" });
      response.end(offlinePage(html));
    });
    inner.on("error", () => { if (!response.headersSent) response.writeHead(502, { "Content-Type": "text/plain; charset=utf-8" }); response.end("Сервер стенда ще не відповідає."); });
    request.pipe(inner);
  });
}

/** Підняти стенд. `port: 0` бере вільний. Повертає адресу, базу в пам'яті, журнал зупиненого і `close()`. */
export async function startStand({ port = 0, quiet = false } = {}) {
  const dir = await mkdtemp(join(tmpdir(), "outbound-stand-"));
  const networkLog = join(dir, "stopped.log");
  const db = createFakeDb(seed(), logic);
  const base = await db.listen();
  const serverPort = await freePort();
  await writeFile(join(dir, "outbound-state.json"), JSON.stringify(seedState()));
  await writeFile(join(dir, "work-log.jsonl"), seedWorkLog());
  await writeFile(networkLog, "");

  const outputPath = join(dir, "server.log");
  const output = openSync(outputPath, "a");
  const server = spawn(process.execPath, ["--import", pathToFileURL(join(here, "no-network.mjs")).href, join(root, "server.mjs")], {
    cwd: dir, env: serverEnv({ port: serverPort, dbPort: base.port, dir, networkLog }), stdio: ["ignore", output, output]
  });
  closeSync(output);
  const killNow = () => { server.kill("SIGKILL"); rmSync(dir, { recursive: true, force: true }); };
  process.once("exit", killNow);

  const front = frontDoor(serverPort);
  const close = async () => {
    unwatchFile(networkLog);
    if (server.exitCode === null && server.signalCode === null) {
      const gone = new Promise((resolve) => server.once("exit", resolve));
      server.kill("SIGKILL");
      await gone;
    }
    front.closeAllConnections();
    await new Promise((resolve) => front.close(resolve));
    await base.close();
    await rm(dir, { recursive: true, force: true });
    process.removeListener("exit", killNow);
  };

  try {
    for (let tries = 0; ; tries += 1) {
      if (server.exitCode !== null) throw new Error(`Сервер не піднявся:\n${await readFile(outputPath, "utf8")}`);
      if (await fetch(`http://127.0.0.1:${serverPort}/health`).then((answer) => answer.ok, () => false)) break;
      if (tries > 150) throw new Error(`Сервер не відповів за 30 секунд:\n${await readFile(outputPath, "utf8")}`);
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    await new Promise((resolve, reject) => { front.once("error", reject); front.listen(port, "127.0.0.1", resolve); });
  } catch (error) {
    await close();
    throw error;
  }

  const stopped = async () => (await readFile(networkLog, "utf8")).split("\n").filter(Boolean);
  if (!quiet) {
    let shown = 0;
    watchFile(networkLog, { interval: 1000 }, async () => {
      const lines = await stopped().catch(() => []);
      for (const line of lines.slice(shown)) console.log(`  зупинено: ${line}`);
      shown = lines.length;
    });
  }
  return { url: `http://127.0.0.1:${front.address().port}`, db, dir, stopped, serverLog: () => readFile(outputPath, "utf8"), exited: new Promise((resolve) => server.once("exit", resolve)), close };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.STAND_PORT || 4190);
  try {
    const stand = await startStand({ port });
    console.log(`Стенд Outbound Sales: ${stand.url}\nВигадані дані, без мережі. Ctrl+C зупиняє, новий запуск починає з чистих даних.`);
    let closing = false;
    const finish = async () => { if (closing) return; closing = true; await stand.close(); process.exit(0); };
    process.on("SIGINT", finish);
    process.on("SIGTERM", finish);
    void stand.exited.then(async () => {
      if (closing) return;
      console.error(`Сервер стенда зупинився сам:\n${(await stand.serverLog()).slice(-3000)}`);
      closing = true;
      await stand.close();
      process.exit(1);
    });
  } catch (error) {
    console.error(error.code === "EADDRINUSE" ? `Порт ${port} зайнятий. Інший: STAND_PORT=4191 npm run stand` : error.message);
    process.exit(1);
  }
}
