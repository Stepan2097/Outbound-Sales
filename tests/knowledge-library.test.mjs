import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { knowledgeExcerptsForPrompt, knowledgeFilesForProduct, loadKnowledgeLibrary } from "../knowledge/library.mjs";
import { listeningOrigin } from "./server-origin.mjs";

// Адреси серверів дає ОС, тож вони відомі лише після запуску. Бриф-тест запускає
// свій сервер двічі, і другий отримує інший порт, ніж перший.
let origin = "";

test("the knowledge library seeds two products, shares one file, and keeps files on disk", async () => {
  const directory = await mkdtemp(join(tmpdir(), "outbound-knowledge-test-"));
  const statePath = join(directory, "state.json");
  const child = spawn(process.execPath, ["server.mjs"], {
    cwd: new URL("..", import.meta.url),
    env: { ...process.env, PORT: "0", STATE_FILE_PATH: statePath, AUTH_DEV_BYPASS: "1" },
    stdio: ["ignore", "pipe", "ignore"]
  });
  const exitPromise = new Promise((resolve) => child.once("exit", resolve));
  origin = await listeningOrigin(child);

  try {
    await waitForHealth();

    // The workspace sells two things, and the chooser says so.
    const workspace = await getJson("/api/state");
    assert.deepEqual(
      workspace.products.map((product) => product.id).sort(),
      ["adaction-value-exchange-ua", "black-affiliate"]
    );
    assert.deepEqual(
      workspace.products.map((product) => product.name).sort(),
      ["AdAction", "advantage-course"]
    );

    const seeded = await getJson("/api/knowledge/library");
    const shared = seeded.files.find((file) => file.name === "Outbound-knowledge-base.md");
    const faq = seeded.files.find((file) => file.name.startsWith("FAQ"));
    // The playbook is one file for both products, not two copies that drift apart.
    assert.deepEqual(shared.productIds.slice().sort(), ["adaction-value-exchange-ua", "black-affiliate"]);
    assert.deepEqual(faq.productIds, ["black-affiliate"]);

    const created = await postJson("/api/knowledge/library/files", {
      name: "Тон",
      productIds: ["adaction-value-exchange-ua"],
      content: "# Тон\nКоротко і без пафосу."
    });
    assert.equal(created.file.name, "Тон.md");
    // The document itself is a file on disk, readable without this app.
    const onDisk = await readFile(join(directory, "knowledge", "files", `${created.file.id}.md`), "utf8");
    assert.match(onDisk, /Коротко і без пафосу/);

    const edited = await postJson(`/api/knowledge/library/files/${created.file.id}`, {
      content: "# Тон\nОновлено.",
      productIds: ["adaction-value-exchange-ua", "black-affiliate"]
    });
    assert.equal(edited.file.content, "# Тон\nОновлено.");
    assert.equal(
      await readFile(join(directory, "knowledge", "files", `${created.file.id}.md`), "utf8"),
      "# Тон\nОновлено."
    );

    // A file has to belong to a product, or nothing would ever read it, and a
    // product that does not exist is not one.
    for (const productIds of [[], ["no-such-product"]]) {
      const refused = await fetch(`${origin}/api/knowledge/library/files/${created.file.id}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ productIds })
      });
      assert.equal(refused.status, 400);
    }

    const removed = await postJson(`/api/knowledge/library/files/${created.file.id}/delete`, {});
    assert.equal(removed.deletedFileId, created.file.id);
    assert.ok(removed.library.files.some((file) => file.name === "Outbound-knowledge-base.md"));
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
    await Promise.race([exitPromise, new Promise((resolve) => setTimeout(resolve, 2000))]);
    await rm(directory, { recursive: true, force: true });
  }
});

test("agents get passages from every file of their product, within a budget", async () => {
  const directory = await mkdtemp(join(tmpdir(), "outbound-knowledge-prompt-"));
  try {
    await loadKnowledgeLibrary(
      join(directory, "state.json"),
      () => ["adaction-value-exchange-ua", "black-affiliate"]
    );

    assert.deepEqual(
      knowledgeFilesForProduct("adaction-value-exchange-ua").map((file) => file.name),
      ["Outbound-knowledge-base.md"]
    );
    assert.equal(knowledgeFilesForProduct("black-affiliate").length, 2);
    // A product with no files of its own gets nothing, rather than somebody else's rules.
    assert.deepEqual(knowledgeExcerptsForPrompt("some-other-product", "anything"), []);

    const lead = { name: "Marcus Bell", title: "Head of User Acquisition", company: "Fleetify", notes: "facebook creatives, pwa funnel, deposits" };
    const excerpts = knowledgeExcerptsForPrompt("black-affiliate", lead);
    assert.equal(excerpts.length, 2, "both files of the course must be represented");
    for (const file of excerpts) {
      assert.ok(file.passages.length >= 1);
      // Whole documents are tens of thousands of characters; a prompt gets passages.
      assert.ok(file.passages.join("").length < 6000);
    }
    const total = excerpts.reduce((sum, file) => sum + file.passages.join("").length, 0);
    assert.ok(total <= 6000, `budget respected, got ${total}`);
    assert.ok(total > 2000, `enough context to be useful, got ${total}`);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("a saved product brief survives a restart", async () => {
  const directory = await mkdtemp(join(tmpdir(), "outbound-brief-test-"));
  const statePath = join(directory, "state.json");
  await writeFile(statePath, JSON.stringify({ version: 1, products: [
    { id: "adaction-value-exchange-ua", name: "AdAction", positioning: "Value-exchange", brief: { offer: "Реклама value-exchange для застосунків." } },
    { id: "black-affiliate", name: "Black Affiliate", positioning: "Course" }
  ] }));
  const child = spawn(process.execPath, ["server.mjs"], {
    cwd: new URL("..", import.meta.url),
    env: { ...process.env, PORT: "0", STATE_FILE_PATH: statePath, AUTH_DEV_BYPASS: "1" },
    stdio: ["ignore", "pipe", "ignore"]
  });
  const exitPromise = new Promise((resolve) => child.once("exit", resolve));
  const briefOrigin = await listeningOrigin(child);
  try {
    await waitForHealth(briefOrigin);
    // A restore that throws is caught and logged, and the workspace silently opens on seed data.
    const restored = await fetch(`${briefOrigin}/api/state`).then((response) => response.json());
    assert.match(restored.products.find((item) => item.id === "adaction-value-exchange-ua").brief.offer, /value-exchange/i);
    assert.ok(restored.events.every((event) => !/could not be loaded/i.test(event.text)));
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
    await Promise.race([exitPromise, new Promise((resolve) => setTimeout(resolve, 2000))]);
    await rm(directory, { recursive: true, force: true });
  }
});

async function getJson(path) {
  const response = await fetch(`${origin}${path}`);
  assert.equal(response.status, 200);
  return response.json();
}

async function postJson(path, body, base = origin) {
  const response = await fetch(`${base}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
  assert.ok(response.ok, `${path} answered ${response.status}`);
  return response.json();
}

async function waitForHealth(base = origin) {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${base}/health`);
      if (response.ok) return;
    } catch {
      // Server is still starting.
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error("Test server did not start.");
}
