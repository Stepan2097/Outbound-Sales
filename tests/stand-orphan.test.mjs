// Вікно термінала закрили або запуск обірвали: сервер стенда не лишається жити сам (таск b93847a3).
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";

const guard = new URL("../stand/no-network.mjs", import.meta.url).href;
const answers = (port) => fetch(`http://127.0.0.1:${port}/`).then((reply) => reply.ok, () => false);

test("запуск стенда обірвано без Ctrl+C: його сервер зупиняється сам", async (t) => {
  // Як у stand.mjs: запуск тримає сервер окремим процесом із замком no-network.
  const server = `const s = require("node:http").createServer((q, r) => r.end("ok")).listen(0, "127.0.0.1", () => console.log(s.address().port + " " + process.pid));`;
  const launcher = spawn(process.execPath, ["-e", `require("node:child_process").spawn(process.execPath, ["--import", ${JSON.stringify(guard)}, "-e", ${JSON.stringify(server)}], { stdio: "inherit" }); setInterval(() => {}, 1000);`], { stdio: ["ignore", "pipe", "inherit"] });
  const [line] = await once(launcher.stdout, "data");
  const [port, pid] = String(line).trim().split(" ").map(Number);
  t.after(() => { launcher.kill("SIGKILL"); try { process.kill(pid, "SIGKILL"); } catch { /* уже зупинився */ } });
  await new Promise((resolve) => setTimeout(resolve, 1500));
  assert.equal(await answers(port), true, "поки запуск живий, сервер працює");
  launcher.kill("SIGKILL");
  let up = true;
  for (let turn = 0; turn < 100 && up; turn += 1) { await new Promise((resolve) => setTimeout(resolve, 100)); up = await answers(port); }
  assert.equal(up, false, "сервер не пережив свій запуск");
});
