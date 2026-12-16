import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { listeningOrigin } from "./server-origin.mjs";
import { checkDraft, companySystem, promptSummary, replyDraftMessages } from "../triage/draft-prompt.mjs";

// Таск f61f7f8b: картка Stelemind у «Смислах» — окрема компанія. Вона з'являється один раз і на
// наповненому томі, не йде в каталог ADvantage, має свій фреймворк LinkedIn, і правила ADvantage
// при цьому не змінюються.

async function startServer(dir, { pitch = null } = {}) {
  const statePath = join(dir, "state.json");
  await writeFile(statePath, JSON.stringify({
    version: 1,
    users: [{ id: "dev-user", email: "developer@localhost", name: "Local Tester", role: "admin", status: "active", createdAt: new Date().toISOString() }]
  }), "utf8");
  if (pitch) {
    await mkdir(join(dir, "pitch", "files"), { recursive: true });
    await writeFile(join(dir, "pitch", "index.json"), JSON.stringify(pitch), "utf8");
  }
  const child = spawn(process.execPath, ["server.mjs"], {
    cwd: new URL("..", import.meta.url),
    env: { ...process.env, PORT: "0", STATE_FILE_PATH: statePath, AUTH_DEV_BYPASS: "1", WARMUP_SCHEDULER_DISABLED: "1" },
    stdio: ["ignore", "pipe", "pipe"]
  });
  const origin = await listeningOrigin(child);
  const exited = new Promise((resolve) => child.once("exit", resolve));
  const call = async (path, { method = "GET", json } = {}) => {
    const response = await fetch(`${origin}${path}`, { method, headers: json !== undefined ? { "Content-Type": "application/json" } : {}, body: json !== undefined ? JSON.stringify(json) : undefined });
    return { status: response.status, body: await response.json() };
  };
  return { call, stop: async () => { child.kill(); await exited; } };
}

async function workspaceDir(t) {
  const dir = await mkdtemp(join(tmpdir(), "pitch-company-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test("a filled volume gets the Stelemind card once; an admin's edits and an archived card stay as they are", async (t) => {
  const dir = await workspaceDir(t);
  const own = { version: 1, intro: "наш вступ", products: [{ id: "fb-training", name: "FB навчання (правка адміна)", sections: [], links: [] }] };
  let server = await startServer(dir, { pitch: own });
  let book = (await server.call("/api/pitch")).body;
  assert.deepEqual(book.products.map((product) => product.id), ["fb-training", "stelemind"]);
  assert.equal(book.products[0].name, "FB навчання (правка адміна)", "наявні картки не перезаписуються");
  assert.equal(book.intro, "наш вступ");
  const card = book.products[1];
  assert.equal(card.company, "Stelemind");
  assert.match(card.linkedinRules, /78ef8d59/);
  assert.ok(card.links.length >= 3);

  const edited = await server.call("/api/pitch/products/stelemind", { method: "POST", json: { linkedinRules: "Framework v1 from Marko", company: "Stelemind" } });
  assert.equal(edited.status, 200, JSON.stringify(edited.body));
  await server.stop();

  server = await startServer(dir);
  t.after(() => server.stop());
  book = (await server.call("/api/pitch")).body;
  assert.equal(book.products.filter((product) => product.id === "stelemind").length, 1, "картка не дублюється при рестарті");
  assert.equal(book.products.find((product) => product.id === "stelemind").linkedinRules, "Framework v1 from Marko", "правка адміна переживає рестарт");
});

test("writing rules: ?product=stelemind gives the card's framework, without it the team's rules as before", async (t) => {
  const dir = await workspaceDir(t);
  const server = await startServer(dir);
  t.after(() => server.stop());
  const team = await server.call("/api/writing-rules");
  assert.equal(team.status, 200);
  assert.equal(team.body.company, undefined);
  assert.equal(team.body.rules.linkedin.isDefault, true);
  const stl = await server.call("/api/writing-rules?product=stelemind");
  assert.equal(stl.body.company, "Stelemind");
  assert.match(stl.body.rules.linkedin.text, /Never mention ADvantage/);
  assert.notEqual(stl.body.rules.linkedin.text, team.body.rules.linkedin.text);
  const advantageCard = await server.call("/api/writing-rules?product=fb-training");
  assert.equal(advantageCard.body.company, undefined, "картка ADvantage не має свого фреймворку: правила команди");
});

test("a reply for another company: its own system prompt, no moves, and ADvantage words are flagged", () => {
  const input = { kind: "reply", company: "Stelemind", rules: "R", moves: [], product: { id: "stelemind", name: "Stelemind" }, writingAs: { name: "Mark" }, conversation: [{ from: "them", text: "what is it?" }] };
  const [system] = replyDraftMessages(input);
  assert.equal(system.content, companySystem("Stelemind"));
  assert.doesNotMatch(system.content, /iGaming media buying \(Meta/);
  assert.match(system.content, /Never name or offer ADvantage/);
  const plain = replyDraftMessages({ ...input, company: "" })[0].content;
  assert.match(plain, /iGaming media buying/, "розмови ADvantage пишуться як раніше");
  assert.deepEqual(checkDraft("We at ADvantage run iGaming campaigns. Open to a demo?", input).length, 1);
  assert.deepEqual(checkDraft("Happy to take advantage of a quick look: would a 20-minute demo work?", input), [], "звичайне слово advantage не бренд");
  assert.deepEqual(checkDraft("We at ADvantage run iGaming campaigns.", { ...input, company: "" }), [], "для ADvantage перевірка як раніше");
  assert.equal(promptSummary(input).rules.source, "card:Stelemind");
  assert.equal(promptSummary({ ...input, company: "" }).rules.source, "saved");
});
