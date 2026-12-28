import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { readSavedState } from "./saved-state.mjs";
import { listeningOrigin } from "./server-origin.mjs";

// Без налаштованого Apify збагачення каже, чого бракує, і жоден знайдений телефон чи
// пошта не стають каналом самі собою. Платна гілка перевіряється в enrichment-apify.test.mjs.

async function startServer({ savedState = null, env = {} } = {}) {
  const directory = await mkdtemp(join(tmpdir(), "outbound-enrich-gates-test-"));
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
    async savedState() {
      return readSavedState(statePath);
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

const now = new Date().toISOString();

/**
 * Лід, у якого публічне дослідження компанії свіже. Це не декорація: без
 * нього збагачення пішло б у відкритий веб, і тест залежав би від мережі.
 */
function researchedLead(overrides = {}) {
  return {
    id: "lead-enrich",
    name: "Ivan Teslenko",
    company: "Harbor Interactive",
    title: "Head of User Acquisition",
    website: "harborinteractive.example",
    linkedin: "https://www.linkedin.com/in/ivan-teslenko",
    status: "new",
    publicCompanyResearch: {
      checkedAt: now,
      url: "https://harborinteractive.example",
      domain: "harborinteractive.example",
      title: "Harbor Interactive",
      description: "Mobile games studio",
      source: "public_web_search",
      confidence: 70
    },
    publicSocialResearch: { checkedAt: now, facebookUrl: "", facebookTitle: "", facebookSnippet: "", source: "public_web_search", confidence: 0 },
    publicAccountSignals: { checkedAt: now, signals: [] },
    ...overrides
  };
}

function candidatesOf(payload) {
  return payload.prospects.find((item) => item.id === "lead-enrich").contactDiscovery.candidates;
}

test("без налаштованого Apify застосунок каже, чого бракує, і не вигадує прямих контактів", async () => {
  const server = await startServer({ savedState: { version: 1, prospects: [researchedLead()], interactions: [] } });
  try {
    const { status, payload } = await server.post("/api/bench/enrich", { prospectId: "lead-enrich", force: true });
    assert.equal(status, 200);
    const discovery = payload.prospects.find((item) => item.id === "lead-enrich").contactDiscovery;
    // Статус і нотатка називають саме те, чого бракує — токена й акторів.
    assert.ok(["mock_public_search", "public_web_discovery"].includes(discovery.scraperStatus), `несподіваний статус ${discovery.scraperStatus}`);
    assert.match(discovery.scraperNote, /Apify/);

    // Жоден прямий канал не з'являється схваленим сам собою.
    for (const candidate of candidatesOf(payload)) {
      if (!["email", "phone", "sms", "whatsapp", "whatsapp_link", "telegram", "telegram_link"].includes(candidate.type)) continue;
      assert.ok(
        ["pending", "verification_required"].includes(candidate.approvalStatus),
        `${candidate.type} ${candidate.value} прийшов зі статусом ${candidate.approvalStatus}`
      );
    }
  } finally {
    await server.stop();
  }
});

