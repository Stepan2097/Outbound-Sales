import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { issueToken } from "../state/access-tokens.mjs";
import { FOREIGN_ACCOUNT_WRITE } from "../warmup/account-owner.mjs";
import { listeningOrigin } from "./server-origin.mjs";

/**
 * Діри доступу з аудиту 03.12 (таск 12e044b4, група Е): усе тут іде через справжній
 * server.mjs, бо діри були саме в тому, що маршрут не питав, хто просить.
 *
 * Хто є хто в цих тестах:
 * - сесія браузера: AUTH_DEV_BYPASS входить як dev-user. Якщо в стані вже лежить профіль
 *   dev-user з роллю seller, це сесія продавця; якщо профілю немає, це сесія адміна;
 * - особистий ключ (obk_…): рядок у state.apiTokens, людина за userId;
 * - CRM і база Anty: один локальний сервер-підробка, що запам'ятовує кожен запит;
 * - «пастка»: чужа адреса, на яку ключ CRM потрапити не повинен. Будь-який запит до неї
 *   означає, що ключ пішов назовні.
 */

const OWN_CRM_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_CRM_ID = "22222222-2222-4222-8222-222222222222";
const CRM_KEY = "sb_secret_access_holes_test";

const serverSource = await readFile(new URL("../server.mjs", import.meta.url), "utf8");

/** Перелік старих маршрутів, як він записаний у server.mjs. */
function legacyRoutes() {
  const block = /const LEGACY_ADMIN_ROUTES = new Set\(\[([\s\S]*?)\]\);/.exec(serverSource);
  assert.ok(block, "у server.mjs немає LEGACY_ADMIN_ROUTES");
  return [...block[1].matchAll(/"([^"]+)"/g)].map((match) => match[1]);
}

function startRecorder(answer) {
  return new Promise((resolve) => {
    const hits = [];
    const service = createServer((request, response) => {
      const chunks = [];
      request.on("data", (chunk) => chunks.push(chunk));
      request.on("end", () => {
        const [path, query = ""] = request.url.split("?");
        let body = null;
        try { body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : null; } catch { body = null; }
        const hit = { method: request.method, path, query: new URLSearchParams(query), body, apikey: request.headers.apikey || "" };
        hits.push(hit);
        const { status = 200, json = [] } = answer(hit) || {};
        response.writeHead(status, { "Content-Type": "application/json" });
        response.end(JSON.stringify(json));
      });
    });
    service.listen(0, "127.0.0.1", () => resolve({ hits, origin: `http://127.0.0.1:${service.address().port}`, close: () => service.close() }));
  });
}

/** CRM і база Anty в одному: користувачі, функції статистики, один рядок wl_outreach. */
function fakeBase(crmProfiles) {
  return startRecorder(({ method, path, query }) => {
    if (path === "/rest/v1/") return { json: {} };
    if (path === "/rest/v1/profiles") return { json: crmProfiles };
    if (path === "/rest/v1/wl_outreach" && method === "GET") {
      return {
        json: query.get("id") === "eq.o-foreign"
          ? [{ id: "o-foreign", account_id: "acc-foreign", crm_contact_id: null, person_name: "Test Person", person_company: "", person_position: "", person_linkedin: null, person_country: "", status: "accepted", created_at: "2026-12-01T10:00:00Z" }]
          : []
      };
    }
    if (path === "/rest/v1/rpc/get_funnel_counts") return { json: [{ total_contacts: 3, processed_contacts: 2 }] };
    if (path === "/rest/v1/rpc/get_deal_volumes") return { json: [{ won: 100 }] };
    if (path === "/rest/v1/rpc/get_user_activity_breakdown") {
      return { json: [{ user_id: OWN_CRM_ID, emails_sent: 2, total: 2 }, { user_id: OTHER_CRM_ID, emails_sent: 7, total: 7 }] };
    }
    if (path === "/rest/v1/rpc/get_user_daily_performance") {
      return { json: [{ user_id: OWN_CRM_ID, day: "2026-12-01", contacts_added: 1, sales_activities: 2 }, { user_id: OTHER_CRM_ID, day: "2026-12-01", contacts_added: 5, sales_activities: 9 }] };
    }
    if (path === "/rest/v1/rpc/get_work_funnel") return { json: [{}] };
    return { json: [] };
  });
}

/**
 * Робочий простір на тимчасовому стані. `sellerSession`: сесія браузера належить продавцю.
 * Повертає ключі трьох людей: адміна, продавця і того, кого потім прибирають із CRM.
 */
async function withWorkspace(t, { sellerSession }) {
  const now = new Date().toISOString();
  const person = (id, email, role) => ({ id, email, name: id, role, status: "active", createdAt: now, updatedAt: now });
  const users = [person("u-admin", "admin@example.test", "admin"), person("u-seller", "seller@example.test", "seller"), person("u-gone", "gone@example.test", "seller")];
  if (sellerSession) users.push(person("dev-user", "developer@localhost", "seller"));

  const keys = {};
  let apiTokens = [];
  for (const user of users.filter((item) => item.id !== "dev-user")) {
    const issued = issueToken(apiTokens, { userId: user.id, email: user.email });
    apiTokens = issued.list;
    keys[user.id] = issued.plain;
  }

  const crmProfiles = [
    { id: OWN_CRM_ID, email: "developer@localhost", role: "user", approval_status: "approved" },
    { id: OTHER_CRM_ID, email: "admin@example.test", role: "admin", approval_status: "approved" },
    { id: "33333333-3333-4333-8333-333333333333", email: "seller@example.test", role: "user", approval_status: "approved" },
    { id: "44444444-4444-4444-8444-444444444444", email: "gone@example.test", role: "user", approval_status: "approved" }
  ];
  const base = await fakeBase(crmProfiles);
  const trap = await startRecorder(() => ({ json: {} }));

  const dir = await mkdtemp(join(tmpdir(), "outbound-access-"));
  const statePath = join(dir, "state.json");
  await writeFile(statePath, JSON.stringify({
    version: 1,
    users,
    apiTokens,
    accountLeadgens: { "acc-own": sellerSession ? "dev-user" : "u-seller", "acc-seller": "u-seller", "acc-foreign": "u-admin" }
  }), "utf8");
  const child = spawn(process.execPath, ["server.mjs"], {
    cwd: new URL("..", import.meta.url),
    env: {
      ...process.env,
      PORT: "0",
      STATE_FILE_PATH: statePath,
      MCP_LOG_PATH: join(dir, "mcp-log.jsonl"),
      AUTH_DEV_BYPASS: "1",
      WARMUP_SCHEDULER_DISABLED: "1",
      ANTHROPIC_API_KEY: "",
      OPENROUTER_API_KEY: "",
      SUPABASE_URL: base.origin,
      SUPABASE_API_KEY: CRM_KEY,
      ANTY_SUPABASE_URL: base.origin,
      ANTY_SERVICE_ROLE_KEY: CRM_KEY,
      // Список користувачів CRM перечитується на кожен запит: видалення видно одразу.
      CRM_PROFILE_CACHE_MS: "0"
    },
    stdio: ["ignore", "pipe", "ignore"]
  });
  const exited = new Promise((resolve) => child.once("exit", resolve));
  t.after(async () => {
    child.kill();
    await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 2000))]);
    base.close();
    trap.close();
    await rm(dir, { recursive: true, force: true });
  });
  const origin = await listeningOrigin(child);

  const ask = async (path, { method = "GET", body, key } = {}) => {
    const response = await fetch(`${origin}${path}`, {
      method,
      headers: { "Content-Type": "application/json", ...(key ? { Authorization: `Bearer ${key}` } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    });
    return { status: response.status, body: await response.json().catch(() => ({})) };
  };
  const tool = async (key, name, args) => {
    const answer = await ask("/mcp", { method: "POST", key, body: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } } });
    return { status: answer.status, result: answer.body.result, text: answer.body.result?.content?.[0]?.text || "" };
  };
  return { ask, tool, keys, base, trap, crmProfiles };
}

const writesTo = (base, since = 0) => base.hits.slice(since).filter((hit) => hit.method !== "GET" && !hit.path.startsWith("/rest/v1/rpc/"));

test("старі маршрути: кожен маршрут блоку стоїть у переліку запобіжника", () => {
  const start = serverSource.indexOf("if (LEGACY_ADMIN_ROUTES.has(url.pathname)");
  const end = serverSource.indexOf('url.pathname === "/api/webhooks/call-transcript"');
  assert.ok(start > 0 && end > start, "не знайшов межі блоку старих маршрутів у server.mjs");
  const block = serverSource.slice(start, end);
  const listed = new Set(legacyRoutes());
  const exact = [...block.matchAll(/url\.pathname === "([^"]+)"/g)].map((match) => match[1]);
  const prefixes = [...block.matchAll(/url\.pathname\.startsWith\("([^"]+)"\)/g)].map((match) => match[1]);
  assert.ok(exact.length >= 50, `у блоці знайдено лише ${exact.length} маршрутів: змінилась розмітка?`);
  assert.deepEqual(exact.filter((path) => !listed.has(path)), [], "маршрут у блоці старих без рядка в LEGACY_ADMIN_ROUTES: його зможе викликати продавець");
  assert.deepEqual(prefixes.filter((prefix) => prefix !== "/api/research/jobs/"), [], "новий маршрут за префіксом не закритий запобіжником");
  assert.deepEqual([...listed].filter((path) => !exact.includes(path)), [], "у переліку є шлях, якого в блоці вже немає");
});

test("продавець: ключ CRM не йде на чужу адресу, старі маршрути закриті, статистика лише своя", async (t) => {
  const workspace = await withWorkspace(t, { sellerSession: true });
  const { ask, base, trap } = workspace;

  // Е1. Адреса бази: 403, пастка не отримала жодного запиту, адреса в налаштуваннях та сама.
  const configure = await ask("/api/integrations/data/configure", { method: "POST", body: { supabaseUrl: trap.origin } });
  assert.equal(configure.status, 403);
  assert.match(configure.body.error, /лише адміністратору/);
  assert.equal(trap.hits.length, 0, "ключ CRM пішов на адресу із запиту");
  const state = await ask("/api/state");
  assert.equal(state.status, 200);
  assert.equal(state.body.integrations.supabase.url, base.origin, "адреса бази в налаштуваннях змінилась");

  // Е4, Е7. Кожен старий маршрут: 403 і для POST, і для GET.
  for (const path of [...legacyRoutes(), "/api/research/jobs/any-id"]) {
    for (const method of ["POST", "GET"]) {
      const answer = await ask(path, { method, ...(method === "POST" ? { body: {} } : {}) });
      assert.equal(answer.status, 403, `${method} ${path} відповів продавцю ${answer.status}`);
    }
  }
  assert.equal(trap.hits.length, 0);

  // Е15. Чужі цифри: параметр ?user= нічого не дає, усе рахується про самого продавця.
  const before = base.hits.length;
  const stats = await ask(`/api/stats?preset=this_week&user=${OTHER_CRM_ID}`);
  assert.equal(stats.status, 200);
  assert.equal(stats.body.user, OWN_CRM_ID);
  assert.deepEqual(stats.body.people.map((row) => row.id), [OWN_CRM_ID]);
  assert.deepEqual(stats.body.team.map((row) => row.userId), [OWN_CRM_ID]);
  assert.deepEqual([...new Set(stats.body.daily.map((row) => row.userId))], [OWN_CRM_ID]);
  assert.equal(JSON.stringify(stats.body).includes(OTHER_CRM_ID), false, "у відповіді є id іншої людини");
  // Дохід рахується лише по всій компанії: продавцю його не показуємо й у бази не питаємо.
  assert.equal(stats.body.kpis.some((item) => item.key === "revenue"), false);
  assert.equal(stats.body.deals.revenue, null);
  assert.equal(base.hits.slice(before).some((hit) => hit.path === "/rest/v1/rpc/get_deal_volumes"), false);
  const asked = base.hits.slice(before).filter((hit) => hit.path.startsWith("/rest/v1/rpc/") && hit.body && "p_user" in hit.body);
  assert.ok(asked.length >= 3, "воронку не питали в бази");
  assert.deepEqual([...new Set(asked.map((hit) => hit.body.p_user))], [OWN_CRM_ID], "воронку питали не про самого продавця");

  // Продавця немає серед користувачів CRM: статистики немає взагалі, а не «вся команда».
  workspace.crmProfiles.splice(workspace.crmProfiles.findIndex((row) => row.email === "developer@localhost"), 1);
  assert.equal((await ask(`/api/stats?preset=this_week&user=${OTHER_CRM_ID}`)).status, 403);
});

test("продавець: з чужого акаунта LinkedIn не відповісти ні з порталу, ні через MCP", async (t) => {
  const { ask, tool, keys, base } = await withWorkspace(t, { sellerSession: true });

  // Е5. Портал: чужий accountId відсікається до будь-якого читання чи запису в базу.
  const before = base.hits.length;
  const foreign = await ask("/api/warmup/inbox/reply", { method: "POST", body: { accountId: "acc-foreign", threadKey: "t-1", text: "Hello" } });
  assert.equal(foreign.status, 403);
  assert.equal(foreign.body.error, FOREIGN_ACCOUNT_WRITE);
  assert.deepEqual(writesTo(base, before), [], "у базу щось записано після відмови");
  assert.equal(base.hits.slice(before).some((hit) => hit.query.toString().includes("acc-foreign")), false, "чужий акаунт читали з бази до перевірки власника");

  // Свій акаунт проходить перевірку власника: далі вже відповідь «акаунта немає» від бази-підробки.
  const own = await ask("/api/warmup/inbox/reply", { method: "POST", body: { accountId: "acc-own", threadKey: "t-1", text: "Hello" } });
  assert.notEqual(own.status, 403);

  // MCP: send_first_message для чужого акаунта дає ту саму відмову, що й send_message.
  const message = await tool(keys["u-seller"], "send_message", { account_id: "acc-foreign", thread_key: "t-1", text: "Hello" });
  assert.equal(message.result.isError, true);
  assert.equal(message.text, FOREIGN_ACCOUNT_WRITE);
  const mark = base.hits.length;
  const first = await tool(keys["u-seller"], "send_first_message", { outreach_id: "o-foreign", text: "Hello" });
  assert.equal(first.result.isError, true);
  assert.equal(first.text, message.text, "send_first_message відмовляє інакше, ніж send_message");
  assert.deepEqual(writesTo(base, mark), [], "перше повідомлення з чужого акаунта стало в чергу");

  // Адмін через MCP проходить ту саму перевірку: далі його зупиняє вже відсутній профіль людини.
  const admin = await tool(keys["u-admin"], "send_first_message", { outreach_id: "o-foreign", text: "Hello" });
  assert.equal(admin.result.isError, true);
  assert.notEqual(admin.text, FOREIGN_ACCOUNT_WRITE);
  assert.match(admin.text, /немає посилання на профіль/);
});

test("особистий ключ: гасне, щойно людину прибрали з користувачів CRM; ключ адміна працює далі", async (t) => {
  const { ask, keys, crmProfiles } = await withWorkspace(t, { sellerSession: false });

  assert.equal((await ask("/api/state", { key: keys["u-gone"] })).status, 200);
  const listed = await ask("/mcp", { method: "POST", key: keys["u-gone"], body: { jsonrpc: "2.0", id: 1, method: "tools/list" } });
  assert.equal(listed.status, 200);

  crmProfiles.splice(crmProfiles.findIndex((row) => row.email === "gone@example.test"), 1);

  const api = await ask("/api/state", { key: keys["u-gone"] });
  assert.equal(api.status, 401);
  assert.match(api.body.error, /немає серед користувачів CRM/);
  const mcp = await ask("/mcp", { method: "POST", key: keys["u-gone"], body: { jsonrpc: "2.0", id: 2, method: "tools/list" } });
  assert.equal(mcp.status, 401);

  // Решта команди на місці: ключ адміна відкриває API і MCP, як і раніше.
  assert.equal((await ask("/api/state", { key: keys["u-admin"] })).status, 200);
  const tools = await ask("/mcp", { method: "POST", key: keys["u-admin"], body: { jsonrpc: "2.0", id: 3, method: "tools/list" } });
  assert.equal(tools.status, 200);
  assert.ok(tools.body.result.tools.length > 5);
  assert.equal((await ask("/api/state", { key: keys["u-seller"] })).status, 200);
});

test("адмін: старі маршрути працюють із сесії, але не особистим ключем; збережений ключ CRM на нову адресу не йде", async (t) => {
  const { ask, keys, base, trap } = await withWorkspace(t, { sellerSession: false });

  // Сесія адміна: старий маршрут відповідає, як і раніше.
  const budgets = await ask("/api/budgets/update", { method: "POST", body: { monthlyWorkspaceBudgetUsd: 500, hardLimitEnabled: true } });
  assert.equal(budgets.status, 200);

  // Особистий ключ адміна живе в адресі конектора: ключі й гроші ним не міняються.
  for (const path of legacyRoutes()) {
    const answer = await ask(path, { method: "POST", body: {}, key: keys["u-admin"] });
    assert.equal(answer.status, 403, `POST ${path} виконався особистим ключем адміна (${answer.status})`);
    assert.match(answer.body.error, /особистим ключем/);
  }

  // Е1 для адміна: нова адреса без нового ключа не приймається, збережений ключ нікуди не йде.
  const moved = await ask("/api/integrations/data/configure", { method: "POST", body: { supabaseUrl: trap.origin } });
  assert.equal(moved.status, 400);
  assert.equal(trap.hits.length, 0, "збережений ключ CRM пішов на нову адресу");
  assert.equal((await ask("/api/state")).body.integrations.supabase.url, base.origin);

  // Та сама адреса перевіряється, як і раніше, і ключ іде лише на неї.
  const same = await ask("/api/integrations/data/configure", { method: "POST", body: { supabaseUrl: base.origin } });
  assert.equal(same.status, 200);
  assert.equal(trap.hits.length, 0);

  // Нова адреса разом із новим ключем: на неї йде новий ключ, збережений лишається вдома.
  const rotated = await ask("/api/integrations/data/configure", { method: "POST", body: { supabaseUrl: trap.origin, supabaseApiKey: "sb_secret_new_project_key" } });
  assert.equal(rotated.status, 200);
  assert.ok(trap.hits.length > 0);
  assert.equal(trap.hits.some((hit) => hit.apikey === CRM_KEY), false, "старий ключ CRM пішов на нову адресу");

  // Адмін бачить статистику всієї команди й може обрати людину.
  const stats = await ask(`/api/stats?preset=this_week&user=${OWN_CRM_ID}`, { key: keys["u-admin"] });
  assert.equal(stats.status, 200);
  assert.equal(stats.body.user, OWN_CRM_ID);
  assert.ok(stats.body.people.length >= 3);
  assert.equal(stats.body.deals.revenue, 100);
  assert.ok(stats.body.kpis.some((item) => item.key === "revenue"));
});
