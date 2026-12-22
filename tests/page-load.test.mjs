// Павло 22.12: «всі сторінки довго прогружаються… не повинно бути такого що сторінка на якій тільки текст
// щоб вона довго завантажувалася». Перший текст на проді з'являвся через 9,8 с: 33 стилі, ланцюжок модулів
// і чужі сервери шрифтів та іконок стояли перед ним.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { brotliDecompressSync, gunzipSync } from "node:zlib";
import { request as httpRequest } from "node:http";
import { appRelease, pageModules, pageStyles, serveStaticFile, STYLES_BUNDLE } from "../state/static-files.mjs";
import { loadMain } from "./app-main-excerpt.mjs";

const appRoot = fileURLToPath(new URL("../app", import.meta.url));
const type = (path) => path.endsWith(".css") ? "text/css; charset=utf-8" : path.endsWith(".js") ? "text/javascript; charset=utf-8" : path.endsWith(".html") ? "text/html; charset=utf-8" : "image/webp";

async function withServer(work) {
  const server = createServer(async (req, res) => { if (!await serveStaticFile(req, res, appRoot, req.url, type)) { res.writeHead(404); res.end(); } });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  const get = (path, headers = {}) => new Promise((resolve, reject) => {
    httpRequest({ host: "127.0.0.1", port, path, headers }, (res) => {
      const parts = [];
      res.on("data", (part) => parts.push(part));
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(parts) }));
    }).on("error", reject).end();
  });
  try { return await work(get); } finally { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); }
}

test("the page asks for one stylesheet and for every module at once, and nothing foreign holds it up", async () => {
  await withServer(async (get) => {
    const html = (await get("/")).body.toString();
    const release = await appRelease(appRoot);
    assert.deepEqual([...html.matchAll(/<link rel="stylesheet" href="(\/[^"]+)"/g)], [], "жодного свого файлу стилів перед першим кадром");
    const css = html.match(/<style>([\s\S]*?)<\/style>/)[1];
    const bundle = (await get(STYLES_BUNDLE)).body.toString().replace(/\/\*[\s\S]*?\*\//g, "");
    assert.ok(css.replace(/\s+/g, "") === bundle.replace(/\s+/g, ""), "у сторінці ті самі стилі, без коментарів");
    const preloaded = [...html.matchAll(/<link rel="modulepreload" href="([^"]+)"/g)].map((match) => match[1]);
    assert.deepEqual(preloaded.sort(), (await pageModules(appRoot)).map((path) => `/r/${release}${path}`).sort());
    for (const path of ["/core.js", "/cache.js", "/controls.js", "/screens/today.js", "/screens/mail-leads.js"]) assert.ok(preloaded.includes(`/r/${release}${path}`), path);
    for (const path of preloaded) assert.equal((await get(path)).status, 200, path);
    const foreign = html.match(/<(?:link rel="stylesheet"|script)[^>]*(?:href|src)="https:[^>]*>/g) || [];
    for (const tag of foreign) assert.match(tag, /media="print"|\sasync\s/, `блокує сторінку: ${tag}`);
  });
});

test("the one stylesheet is every file of the page, in the page's order", async () => {
  const styles = pageStyles(readFileSync(`${appRoot}/index.html`, "utf8"));
  assert.ok(styles.length > 30);
  assert.equal(styles[0], "/styles/tokens.css");
  await withServer(async (get) => {
    const css = (await get(STYLES_BUNDLE)).body.toString();
    let at = -1;
    for (const path of styles) {
      const next = css.indexOf(`/* ${path} */`);
      assert.ok(next > at, path);
      at = next;
      assert.ok(css.includes(readFileSync(`${appRoot}${path}`, "utf8")), path);
    }
    assert.doesNotMatch(css.replace(/\/\*[\s\S]*?\*\//g, ""), /@import|@charset/, "у зшитому файлі не спрацює");
  });
});

test("every stylesheet closes what it opens: in one file an open block swallows every screen after it", () => {
  // 22.12: esp.css кінчався без «}». Окремим файлом це не шкодило, у зшитому зникли сайдбар, меню й перемикачі.
  for (const path of pageStyles(readFileSync(`${appRoot}/index.html`, "utf8"))) {
    const css = readFileSync(`${appRoot}${path}`, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/"[^"\n]*"|'[^'\n]*'/g, '""');
    assert.ok(!css.includes("/*"), `${path}: незакритий коментар`);
    let depth = 0;
    for (const char of css) {
      depth += char === "{" ? 1 : char === "}" ? -1 : 0;
      assert.ok(depth >= 0, `${path}: зайва «}»`);
    }
    assert.equal(depth, 0, `${path}: незакритий блок`);
  }
});

test("files travel compressed, the same bytes to every browser, and revalidate by the same tag", async () => {
  await withServer(async (get) => {
    const plain = (await get("/screens/today.js")).body;
    const br = await get("/screens/today.js", { "accept-encoding": "gzip, br" });
    assert.equal(br.headers["content-encoding"], "br");
    assert.equal(Number(br.headers["content-length"]), br.body.length);
    assert.ok(brotliDecompressSync(br.body).equals(plain));
    assert.ok(br.body.length < plain.length / 3);
    const gz = await get("/screens/today.js", { "accept-encoding": "gzip, br;q=0" });
    assert.equal(gz.headers["content-encoding"], "gzip");
    assert.ok(gunzipSync(gz.body).equals(plain));
    assert.equal((await get("/screens/today.js", { "accept-encoding": "br", "if-none-match": br.headers.etag })).status, 304);
    const image = await get("/brand-outbound.webp", { "accept-encoding": "br" });
    assert.equal(image.headers["content-encoding"], undefined);
  });
});

function boot({ saved = null, answers }) {
  let scope = "";
  const log = [];
  const store = new Map(saved ? [["outbound:session:v1", JSON.stringify(saved)]] : []);
  const main = loadMain(["onlyOwnAccounts", "staleFresh", "api", "authState", "authMode", "SESSION_KEY", "SESSION_MS", "recallSession", "rememberSession", "forgetSession", "bootApplication", "enterWorkspace", "setAuthState", "showAuthGate", "heartbeatTimer"], {
    fetch: async (path) => { log.push(`ask ${path}`); return { ok: true, status: 200, json: answers }; },
    getCacheEpoch: () => 0, getCacheScope: () => scope, setCacheScope: (next) => { scope = next; },
    loadScreens: async () => {}, invalidateReads: () => {}, forgetScreens: () => {}, forgetReads: () => log.push("forget reads"),
    document: { getElementById: (id) => ({ set hidden(value) { if (id === "appShell") log.push(value ? "close" : "enter"); } }) },
    window: { location: { hash: "", origin: "https://w.example" }, clearInterval: () => {}, localStorage: { getItem: (key) => store.get(key) ?? null, setItem: (key, value) => store.set(key, value), removeItem: (key) => store.delete(key) } },
    URLSearchParams, rememberedView: () => "contacts", linkedView: () => null, setView: () => log.push(`screen ${scope ? JSON.parse(scope)[2] : "?"}`),
    render: () => {}, renderAuthForm: () => {}, renderSidebarUser: () => {}, refreshIcons: () => {}, startActivityHeartbeat: () => {}, enterHooks: [], warmScreens: () => {}, settlePreview: () => {}, dropPreview: () => {}, forgetPreview: () => log.push("forget preview")
  });
  return { run: () => main.get("bootApplication")(), log, store };
}
const person = (id) => ({ authenticated: true, workspaceId: "w", user: { id, role: "seller" } });

test("somebody confirmed today is inside before the server answers, and enters once", async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const app = boot({ saved: { at: Date.now() - 60_000, auth: person("u-1") }, answers: async () => { await gate; return person("u-1"); } });
  const running = app.run();
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.ok(app.log.includes("screen u-1"), "екран не чекає відповіді сервера");
  release();
  await running;
  assert.equal(app.log.filter((line) => line.startsWith("screen")).length, 1);
  assert.deepEqual(app.log.filter((line) => line.startsWith("ask")), ["ask /api/auth/status"]);
});

test("a «no» from the server closes the workspace and forgets who was here", async () => {
  const app = boot({ saved: { at: Date.now(), auth: person("u-1") }, answers: async () => ({ authenticated: false }) });
  await app.run();
  assert.equal(app.log.at(-1) === "close" || app.log.includes("close"), true);
  assert.ok(app.log.includes("forget reads") && app.log.includes("forget preview"));
  assert.equal(app.store.has("outbound:session:v1"), false);
});

test("another person on the same browser gets their own workspace; an old confirmation is not used", async () => {
  const other = boot({ saved: { at: Date.now(), auth: person("u-1") }, answers: async () => person("u-2") });
  await other.run();
  assert.equal(other.log.filter((line) => line.startsWith("screen")).at(-1), "screen u-2");
  const old = boot({ saved: { at: Date.now() - 13 * 3_600_000, auth: person("u-1") }, answers: async () => person("u-1") });
  await old.run();
  assert.ok(old.log.indexOf("ask /api/auth/status") < old.log.indexOf("screen u-1"));
  assert.equal(JSON.stringify([...old.store.values()]).includes("oken"), false, "жодного токена в браузері");
});

function bootShell({ saved, hash = "", view = "leads", last = null, own = false }) {
  const html = readFileSync(`${appRoot}/index.html`, "utf8");
  const code = html.match(/<script id="bootShell">([\s\S]*?)<\/script>/)[1];
  const shell = { hidden: true };
  const boxes = [];
  const section = { classList: { add: () => { section.active = true; } }, parentElement: { append: (box) => boxes.push(box) } };
  const store = { "outbound:session:v1": saved && JSON.stringify(saved), "outboundActiveView.v2": view, "outbound:preview:v1": last && JSON.stringify(last), "outbound.accounts.scope": own ? "mine" : null };
  new Function("localStorage", "location", "document", code)({ getItem: (key) => store[key] ?? null }, { hash }, {
    getElementById: (id) => id === "appShell" ? shell : id === "view-leads" ? section : null,
    querySelectorAll: () => [], createElement: () => ({ dataset: {}, setAttribute() {}, attachShadow() { this.tree = { innerHTML: "", prepend() {}, nodes: [{}, {}], querySelectorAll() { return this.nodes; } }; return this.tree; } })
  });
  return { shown: !shell.hidden, active: section.active === true, top: boxes[0]?.tree.nodes[1].scrollTop, html: boxes[0]?.tree.innerHTML.match(/<main[^>]*>(.*)<\/main>/)[1] ?? null, inert: boxes[0]?.inert };
}

test("the menu is shown by the page itself, by the same rules core.js lets a known person in", () => {
  const shown = (saved, hash) => bootShell({ saved, hash }).shown;
  assert.equal(shown({ at: Date.now(), auth: person("u-1") }), true);
  assert.equal(shown(null), false);
  assert.equal(shown({ at: Date.now() - 13 * 3_600_000, auth: person("u-1") }), false);
  assert.equal(shown({ at: Date.now(), auth: { authenticated: false } }), false);
  assert.equal(shown({ at: Date.now(), auth: person("u-1") }, "#type=recovery&access_token=x"), false);
});

test("the last look of the screen stands in the first frame — only this person's, this screen's, these accounts'", () => {
  const saved = { at: Date.now(), auth: person("u-1") };
  const last = { view: "leads", userId: "u-1", own: false, go: "", html: "<p>Ліди</p>" };
  const mine = bootShell({ saved, last });
  assert.deepEqual([mine.active, mine.html, mine.inert], [true, "<p>Ліди</p>", true]);
  assert.equal(bootShell({ saved, last: { ...last, userId: "u-2" } }).html, null, "чужий вигляд не показується");
  assert.equal(bootShell({ saved, last: { ...last, view: "work" } }).html, null);
  assert.equal(bootShell({ saved }).active, false, "без минулого вигляду порожня заготовка екрана не миготить");
  assert.equal(bootShell({ saved, last, own: true }).html, null, "«Мої» не показують минулих «Усіх»");
  assert.equal(bootShell({ saved: null, last }).html, null);
  assert.equal(bootShell({ saved, last, hash: "#campaigns/1" }).html, null, "посилання веде на свій екран");
  const module = readFileSync(`${appRoot}/boot-preview.js`, "utf8");
  assert.match(module, /NEVER = new Set\(\["view-account", "view-warmup"\]\)/, "екрани з ключами й паролями не лишаються в браузері");
});

test("the look is kept with its scroll, and never under the accounts chosen after it was drawn", async () => {
  const saved = { at: Date.now(), auth: person("u-1") };
  assert.equal(bootShell({ saved, last: { view: "leads", userId: "u-1", own: false, go: "", html: "<p>x</p>", scroll: [[1, 340], [9, 5]] } }).top, 340);
  const store = new Map([["outbound:session:v1", JSON.stringify(saved)]]);
  const view = { id: "view-inbox", textContent: "Розмова ".repeat(20), outerHTML: "<section></section>", querySelector: () => null, querySelectorAll: () => [{ scrollTop: 0 }, { scrollTop: 512.4 }] };
  const before = { window: globalThis.window, document: globalThis.document };
  globalThis.window = { localStorage: { getItem: (key) => store.get(key) ?? null, setItem: (key, value) => store.set(key, value), removeItem: (key) => store.delete(key) } };
  globalThis.document = { getElementById: (id) => id === "appShell" ? { hidden: false } : null, querySelector: (selector) => selector.includes(".view") ? view : null };
  try {
    const { savePreview, PREVIEW_KEY } = await import(`../app/boot-preview.js?t=${Date.now()}`);
    savePreview();
    const kept = JSON.parse(store.get(PREVIEW_KEY));
    assert.deepEqual([kept.view, kept.own, kept.scroll], ["inbox", false, [[1, 512]]]);
    store.set("outbound.accounts.scope", "mine"); // натиснули «Мої»: вибір записано, сторінка ще стара
    savePreview();
    assert.equal(store.has(PREVIEW_KEY), false);
    store.delete("outbound.accounts.scope");
    view.id = "view-account";
    savePreview();
    assert.equal(store.has(PREVIEW_KEY), false, "екран із ключами не лишається");
  } finally { Object.assign(globalThis, before); }
});

test("the look stays until the conversation itself is there, however long the list beside it is", async () => {
  let pending = true;
  const live = { textContent: "x".repeat(5000), querySelector: () => pending ? {} : null };
  const box = { isConnected: true, dataset: { chars: "5000" }, remove() { this.isConnected = false; } };
  const before = globalThis.document;
  globalThis.document = { getElementById: () => box, querySelector: () => live };
  try {
    const { settlePreview } = await import(`../app/boot-preview.js?settle=${Date.now()}`);
    settlePreview();
    await new Promise((resolve) => setTimeout(resolve, 120));
    assert.equal(box.isConnected, true, "список є, розмови ще нема");
    pending = false;
    await new Promise((resolve) => setTimeout(resolve, 120));
    assert.equal(box.isConnected, false);
  } finally { globalThis.document = before; }
});

function todayBoot({ item, list, saved = "p-2" }) {
  const asked = [];
  const today = { data: { blocks: { replies: [{ pingId: "p-1" }, { pingId: "p-2" }] } }, scope: "all", restoreSelected: saved, selected: "", drafts: new Map(), detail: null, blockFilter: "" };
  const main = loadMain(["openToday", "loadDetail", "allItems", "firstInQueue", "showQueue", "withoutSent", "switchTo", "keepDraft", "markReplyRead"], {
    today, inboxMode: "work", BLOCKS: [["replies"]], applySavedWorkspace() {}, render() {}, renderWarmupInbox() {}, loadArchive() {}, silentItems: () => [], rememberScreen() {}, recallScreen: () => null, writeDraft() {}, queueMicrotask,
    document: { querySelector: () => null },
    api: (path) => { asked.push(path.split("&")[0]); return path.startsWith("/api/today/item") ? item(path) : path.startsWith("/api/today?") ? list() : Promise.resolve({}); }
  });
  return { run: () => main.get("openToday")(), today, asked };
}
const detailOf = (path) => ({ item: { pingId: new URL(path, "https://x").searchParams.get("pingId"), channel: "email" } });
const blocks = { blocks: { replies: [{ pingId: "p-1" }, { pingId: "p-3" }] } };

test("after a reload the open conversation is read beside the list, once, and stays open", async () => {
  let release;
  const app = todayBoot({ item: async (path) => detailOf(path), list: () => new Promise((resolve) => { release = () => resolve(blocks); }) });
  const running = app.run();
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(app.today.detail?.item.pingId, "p-2", "розмова є, хоч список ще читається");
  release();
  await running;
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(app.today.selected, "p-2", "лишається, навіть коли вийшла з черги");
  assert.equal(app.asked.filter((path) => path.startsWith("/api/today/item")).length, 1);
});

test("a person picked while the list was still coming is not replaced; a conversation that is gone gives way to the first", async () => {
  let release;
  const picked = todayBoot({ item: async (path) => detailOf(path), list: () => new Promise((resolve) => { release = () => resolve(blocks); }) });
  const running = picked.run();
  await new Promise((resolve) => setTimeout(resolve, 10));
  picked.today.selected = "p-3";
  picked.today.detail = { item: { pingId: "p-3" } };
  release();
  await running;
  assert.equal(picked.today.selected, "p-3");
  const gone = todayBoot({ item: async (path) => { if (path.includes("p-2")) throw new Error("нема"); return detailOf(path); }, list: async () => blocks });
  await gone.run();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(gone.today.detail?.item.pingId, "p-1");
  assert.ok(!gone.today.detailError);
});

test("on a phone Conversations never grow wider than the screen, and the Leads table can be moved sideways", async () => {
  const css = async (name) => readFileSync(`${appRoot}/styles/${name}`, "utf8");
  const today = await css("today.css");
  for (const block of [".today", ".today-toolbar"]) assert.match(today, new RegExp(`\\${block} \\{ display: grid; grid-template-columns: minmax\\(0, 1fr\\)`));
  const phone = (await css("mail-leads.css")).split("@media (max-width: 1400px)")[1];
  assert.match(phone, /#leadsMain \.leads-table-wrap \{\s*overflow: auto hidden;/);
  assert.match(phone, /#leadsMain \.leads-table-wrap \{[^}]*overscroll-behavior: auto;/);
});
