import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

const source = readFileSync(new URL("../app/page-worker.js", import.meta.url), "utf8");
const html = (body, init = {}) => new Response(body, { headers: { "content-type": "text/html; charset=utf-8" }, ...init });

function worker({ kept = null, network }) {
  const on = {};
  const store = new Map(kept ? [["/", kept]] : []);
  const cache = { match: async (key) => store.get(key)?.clone(), put: async (key, value) => void store.set(key, value) };
  const self = { addEventListener: (name, run) => { on[name] = run; }, skipWaiting() {}, clients: { claim: async () => {} }, registration: {} };
  vm.runInNewContext(source, { self, caches: { open: async () => cache }, fetch: network, Response, URL, Promise, setTimeout, clearTimeout });
  const open = (path, over = {}) => {
    const event = { request: { mode: "navigate", method: "GET", url: `https://x.test${path}`, ...over }, preloadResponse: undefined, waits: [], waitUntil(work) { this.waits.push(work); }, respondWith(answer) { this.answer = answer; } };
    on.fetch(event);
    return event;
  };
  return { open, store };
}
const after = (ms, value) => new Promise((resolve) => setTimeout(resolve, ms, value));
// Мережа мовчить, доки тест не дозволить: годинник на завантаженій машині тут ні до чого.
const heldLine = () => { let release; const line = new Promise((resolve) => { release = resolve; }); return { line, release }; };

test("a page that comes in time is the fresh one, and is kept", async () => {
  const app = worker({ kept: html("old"), network: async () => html("new") });
  const event = app.open("/");
  assert.equal(await (await event.answer).text(), "new");
  await Promise.all(event.waits);
  assert.equal(await app.store.get("/").text(), "new");
});

test("a slow line opens the kept page at once, and the fresh one is there for the next time", async () => {
  const { line, release } = heldLine();
  const app = worker({ kept: html("old"), network: () => line.then(() => html("new")) });
  const event = app.open("/");
  assert.equal(await (await event.answer).text(), "old", "мережа ще мовчить, а сторінка вже є");
  release();
  await Promise.all(event.waits);
  assert.equal(await app.store.get("/").text(), "new");
});

test("no line at all opens the kept page; the first visit waits for the server", async () => {
  const offline = worker({ kept: html("old"), network: async () => { throw new Error("offline"); } });
  assert.equal(await (await offline.open("/").answer).text(), "old");
  const first = worker({ network: () => after(400, html("new")) });
  assert.equal(await (await first.open("/").answer).text(), "new");
});

test("an error page is never kept, nor shown over the kept one", async () => {
  const app = worker({ kept: html("old"), network: async () => html("Bad gateway", { status: 502 }) });
  const event = app.open("/");
  assert.equal(await (await event.answer).text(), "old", "і не показується, коли є збережена");
  await Promise.all(event.waits);
  assert.equal(await app.store.get("/").text(), "old");
});

test("the API, files, forms and addresses with parameters go to the server untouched", () => {
  const app = worker({ kept: html("old"), network: async () => html("new") });
  for (const [path, over] of [["/api/today", { mode: "cors" }], ["/api/mail/google/callback"], ["/?code=1"], ["/main.js", { mode: "no-cors" }], ["/", { method: "POST" }]]) {
    assert.equal(app.open(path, over).answer, undefined, path);
  }
});

test("a page whose head came but whose body is still on the way counts as slow", async () => {
  const { line, release } = heldLine();
  const body = () => new ReadableStream({ async start(stream) { await line; stream.enqueue(new TextEncoder().encode("new")); stream.close(); } });
  const app = worker({ kept: html("old"), network: async () => html(body()) });
  const event = app.open("/");
  assert.equal(await (await event.answer).text(), "old");
  release();
  await Promise.all(event.waits);
  assert.equal(await app.store.get("/").text(), "new");
});
