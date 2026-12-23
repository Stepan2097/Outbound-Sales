// Стенд (stand/): піднімається однією командою, нікуди не дзвонить, не бере живих ключів і щоразу чистий.
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";

import { ACCOUNTS, FOLDERS } from "../stand/data.mjs";
import { offlinePage, startStand } from "../stand/stand.mjs";

const guard = fileURLToPath(new URL("../stand/no-network.mjs", import.meta.url));
const ADELA = "stand-thread-stand-demo-adela-fennimore";
const LIVE = { ANTHROPIC_API_KEY: "live-marker-anthropic", APIFY_API_TOKEN: "live-marker-apify", ANTY_SUPABASE_URL: "https://live-marker.supabase.co", ESP_LIVE_SEND: "1" };

let stand;
const call = async (path, body) => {
  const answer = await fetch(`${stand.url}${path}`, body ? { method: "POST", headers: { "Content-Type": "application/json", Origin: stand.url }, body: JSON.stringify(body) } : {});
  return { status: answer.status, body: await answer.json() };
};

before(async () => {
  // Термінал, у якому лежать «живі» ключі: стенд не має взяти жодного.
  const saved = Object.fromEntries(Object.keys(LIVE).map((key) => [key, process.env[key]]));
  Object.assign(process.env, LIVE);
  try { stand = await startStand({ quiet: true }); } finally {
    for (const [key, value] of Object.entries(saved)) if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
});
after(() => stand?.close());

test("екрани мають вигадані ліди, акаунти й переписки", async () => {
  const accounts = await call("/api/warmup/accounts");
  assert.equal(accounts.status, 200);
  assert.match(JSON.stringify(accounts.body), /Marta Vellacourt/);
  const inbox = await call("/api/warmup/inbox");
  assert.equal(inbox.status, 200);
  assert.match(JSON.stringify(inbox.body), /Adela Fennimore/);
  assert.ok(stand.db.tables.contacts.every((row) => /\.(example|test)$/.test(row.email)), "пошти лише на зарезервованих доменах");
});

test("сторінка не посилається на чужі адреси, а CSP не пускає браузер назовні", async () => {
  const page = await fetch(`${stand.url}/`, { headers: { Accept: "text/html" } });
  const html = await page.text();
  assert.doesNotMatch(html, /<(script|link)\b[^>]*(src|href)="https?:/);
  assert.match(html, /\/__stand\/icons\.js/);
  assert.match(page.headers.get("content-security-policy"), /^default-src 'self'/);
  assert.equal(offlinePage("<link rel=\"stylesheet\" href=\"https://fonts.example/a.css\"><body>").includes("https:"), false);
});

test("відповідь у LinkedIn лишається в черзі стенда, лист не йде", async () => {
  const reply = await call("/api/warmup/inbox/reply", { accountId: ACCOUNTS.marta, threadKey: ADELA, text: "Test reply from the stand" });
  assert.equal(reply.status, 201, JSON.stringify(reply.body));
  assert.equal(reply.body.reply.state, "waiting");
  const letter = await call("/api/esp/send-one", { mailbox: "olia.demo@stand.test", subject: "Hi", body: "Hi", lead: { email: "adela@pixel-lantern.example" } });
  assert.equal(letter.status, 409);
  assert.equal(letter.body.code, "sending_locked");
});

test("платний виклик зупинено до мережі, і стенд каже який", async () => {
  const contact = stand.db.tables.contacts.find((row) => row.folder_id === FOLDERS.studios && row.lead_status === "new");
  await call("/api/triage/enrich", { contactId: contact.id });
  const stopped = (await stand.stopped()).join("\n");
  assert.match(stopped, /POST https:\/\/api\.apify\.com\//);
  assert.match(stopped, /POST https:\/\/(api\.anthropic\.com|openrouter\.ai)\//);
  assert.doesNotMatch(stopped, /live-marker|stand-not-a-key/, "ключі в журнал не пишуться");
});

test("ключі з термінала до сервера не доходять", async () => {
  const seen = `${await stand.serverLog()}\n${await readFile(`${stand.dir}/outbound-state.json`, "utf8")}\n${(await stand.stopped()).join("\n")}`;
  assert.doesNotMatch(seen, /live-marker/);
  const source = await readFile(new URL("../stand/stand.mjs", import.meta.url), "utf8");
  assert.deepEqual([...source.matchAll(/process\.env\b(\.\w+)?/g)].map((match) => match[1]).sort(), [".PATH", ".STAND_PORT", ".TZ"], "з оточення лише PATH, TZ і порт");
  assert.doesNotMatch(source, /env-file|loadEnvFile/);
});

test("новий запуск починає з чистих даних", async () => {
  assert.ok(stand.db.tables.wl_events.some((row) => row.meta?.body === "Test reply from the stand"));
  await stand.close();
  stand = await startStand({ quiet: true });
  assert.ok(!stand.db.tables.wl_events.some((row) => row.meta?.body === "Test reply from the stand"));
  assert.doesNotMatch(JSON.stringify((await call("/api/warmup/inbox")).body), /Test reply from the stand/);
});

test("замок зупиняє fetch, https, SMTP, DNS, чужий порт localhost і запуск програм", async () => {
  const script = `
    import { connect } from "node:net"; import tls from "node:tls"; import https from "node:https"; import { resolveMx, lookup } from "node:dns/promises"; import { execFile } from "node:child_process";
    const tried = {};
    const note = (name) => (error) => { tried[name] = error?.code || "пройшло"; };
    const socket = (name, made) => new Promise((done) => made.on("error", (error) => { note(name)(error); done(); }).on("connect", () => { note(name)(); done(); }));
    await fetch("https://gmail.googleapis.com/gmail/v1/users/me/messages/send", { method: "POST" }).then(() => note("fetch")(), note("fetch"));
    await socket("smtp", connect({ host: "smtp.gmail.com", port: 587 }));
    await socket("tls", tls.connect({ host: "192.0.2.1", port: 465 }));
    await socket("https", https.get("https://192.0.2.1/"));
    await socket("localhost", connect(9, "127.0.0.1"));
    await resolveMx("gmail.com").then(() => note("mx")(), note("mx"));
    await lookup("gmail.com").then(() => note("lookup")(), note("lookup"));
    try { execFile("curl", ["https://example.com"]); note("exec")(); } catch (error) { note("exec")(error); }
    console.log(JSON.stringify(tried));`;
  const { stdout } = await promisify(execFile)(process.execPath, ["--import", pathToFileURL(guard).href, "--input-type=module", "-e", script], { env: { PATH: process.env.PATH }, timeout: 20000 });
  const tried = JSON.parse(stdout);
  assert.deepEqual(Object.keys(tried).sort(), ["exec", "fetch", "https", "localhost", "lookup", "mx", "smtp", "tls"]);
  for (const [name, code] of Object.entries(tried)) assert.equal(code, "ESTANDOFFLINE", name);
});
