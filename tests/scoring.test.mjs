import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { readSavedState } from "./saved-state.mjs";
import { listeningOrigin } from "./server-origin.mjs";

// Скоринг у цьому застосунку — дві різні речі, і плутати їх дорого.
//
// Бал ліда рахується з фактів про людину детерміновано: та сама людина завжди
// отримує те саме число, бо на цьому числі стоїть порядок у черзі, і баєр, що
// відкрив сьогодні 37-го ліда, має побачити той самий бал, що й учора.
//
// Модель скорингу — окрема штука: вона вчиться на розв'язаних результатах з
// CRM і вмикається лише тоді, коли тих результатів справді набралось. Поки їх
// мало, вона не має права чіпати живі бали — інакше бал поїде від чотирьох
// випадкових відповідей, а не від даних.
//
// Нижче тести правил, не рубрики: конкретні ваги можна крутити, а правила —
// ні.

async function startServer({ savedState = null, env = {} } = {}) {
  const directory = await mkdtemp(join(tmpdir(), "outbound-scoring-test-"));
  const statePath = join(directory, "state.json");
  if (savedState) await writeFile(statePath, JSON.stringify(savedState), "utf8");
  const child = spawn(process.execPath, ["server.mjs"], {
    cwd: new URL("..", import.meta.url),
    env: {
      ...process.env,
      PORT: "0",
      STATE_FILE_PATH: statePath,
      AUTH_DEV_BYPASS: "1",
      WARMUP_SCHEDULER_DISABLED: "1",
      NODE_OPTIONS: `--import=${new URL("./bench-routes.mjs", import.meta.url).href}`,
      ...env
    },
    stdio: ["ignore", "pipe", "ignore"]
  });
  const exitPromise = new Promise((resolve) => child.once("exit", resolve));
  const origin = await listeningOrigin(child);
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${origin}/health`);
      if (response.ok) break;
    } catch {
      // Ще піднімається.
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return {
    origin,
    statePath,
    async savedState() {
      return readSavedState(statePath);
    },
    async get(path) {
      const response = await fetch(`${origin}${path}`);
      return { status: response.status, payload: await response.json() };
    },
    async post(path, body) {
      const response = await fetch(`${origin}${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body || {})
      });
      return { status: response.status, payload: await response.json() };
    },
    async stop() {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
      await Promise.race([exitPromise, new Promise((resolve) => setTimeout(resolve, 2000))]);
      await rm(directory, { recursive: true, force: true });
    }
  };
}

function savedProspect(saved, name) {
  return saved.prospects.find((item) => item.name === name);
}

// Бал, що його віддає /api/state, — це бал аналізу під вибраний продукт, і до
// дослідження він нуль. Рубрика ліда живе в збереженому стані, тож саме туди
// ці два тести й дивляться: інакше вони перевіряли б не те, що називають.

test("бал ліда рахується з фактів: ті самі факти — те саме число, і стеля не пробивається", async () => {
  const server = await startServer({});
  try {
    const senior = {
      name: "Maryna Holod",
      company: "Northwind Apps",
      title: "VP Sales",
      notes: "Шукає канал під mobile UA",
      website: "northwind.example",
      linkedin: "https://www.linkedin.com/in/maryna-holod"
    };
    const bare = { name: "Petro Lysyi", company: "Northwind Apps" };

    const first = await server.post("/api/bench/import", { prospects: [senior, bare] });
    assert.equal(first.status, 200);
    const afterFirst = await server.savedState();
    const seniorScore = savedProspect(afterFirst, "Maryna Holod").score;
    const bareScore = savedProspect(afterFirst, "Petro Lysyi").score;

    // Та сама людина, вставлена вдруге — те саме число, і не другий рядок.
    await server.post("/api/bench/import", { prospects: [senior] });
    const afterSecond = await server.savedState();
    const sameNames = afterSecond.prospects.filter((item) => item.name === "Maryna Holod");
    assert.equal(sameNames.length, 1);
    assert.equal(sameNames[0].score, seniorScore);

    // Посада й контекст важать: заповнений профіль не може стояти нижче за
    // голий рядок із тієї ж компанії.
    assert.ok(seniorScore > bareScore, `${seniorScore} має бути вище за ${bareScore}`);
    // Стеля існує, інакше кілька сигналів разом дали б бал поза шкалою.
    assert.ok(seniorScore <= 96, `бал ${seniorScore} пробив стелю`);
    assert.ok(bareScore > 0);
  } finally {
    await server.stop();
  }
});

test("бал, що прийшов разом із лідом, не перераховується", async () => {
  const server = await startServer({});
  try {
    await server.post("/api/bench/import", {
      prospects: [{ name: "Olena Kravets", company: "Dovzhenko Games", title: "Head of Growth", score: 41 }]
    });
    // 41 — це чужа оцінка (CRM або людина). Переписати її своєю рубрикою
    // означає тихо втратити рішення, яке вже хтось ухвалив.
    const saved = await server.savedState();
    assert.equal(savedProspect(saved, "Olena Kravets").score, 41);
  } finally {
    await server.stop();
  }
});

