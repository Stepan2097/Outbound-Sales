import assert from "node:assert/strict";
import test from "node:test";

import { MCP_POWER_TOOL_NAMES, MCP_TOOL_NAMES, mcpServer, portalPathRefusal } from "../state/mcp.mjs";

/**
 * Власник 09.12: чат бачив лише 100 розмов і не міг «робити все що захоче». Розмови гортаються
 * без стелі, акаунти видно, а адміністратору відкрито будь-який запит порталу, крім входу й ключів.
 */
const rpc = (id, method, params) => ({ jsonrpc: "2.0", id, method, params });
const tool = (name, args) => rpc(1, "tools/call", { name, arguments: args });

function portal(threadCount = 250) {
  const calls = [];
  const threads = Array.from({ length: threadCount }, (_, index) => ({
    accountId: "acc", threadKey: `t${index}`, participant: { name: `Person ${index}` },
    lastMessage: { direction: "in", body: "hi", sentAt: new Date(Date.UTC(2026, 10, 1) + index * 60000).toISOString() }
  }));
  const call = async (path, options = {}) => {
    calls.push({ path, ...options });
    if (path.startsWith("/api/warmup/inbox")) return { status: 200, data: { threads } };
    if (path === "/api/warmup/accounts") return { status: 200, data: { accounts: [{ id: "acc", label: "Profile 48", identity: { name: "Gener" }, status: "warming", health: "ok", proxy: { username: "secret-user" } }] } };
    if (path.startsWith("/api/campaigns")) return { status: 200, data: { campaigns: [{ id: "c1" }] } };
    return { status: 404, data: { error: "?" } };
  };
  return { call, calls };
}

test("розмови: більше 100, total і гортання offset", async () => {
  const handle = mcpServer({ call: portal().call, allowed: () => true });
  const first = (await handle(tool("list_conversations", { limit: 1000 }))).result.structuredContent;
  assert.equal(first.total, 250);
  assert.equal(first.returned, 250, "стелі 100 більше немає");
  assert.equal(first.has_more, false);
  const page = (await handle(tool("list_conversations", { limit: 100, offset: 200 }))).result.structuredContent;
  assert.equal(page.returned, 50);
  assert.equal(page.total, 250);
  const head = (await handle(tool("list_conversations", { limit: 100 }))).result.structuredContent;
  assert.equal(head.has_more, true);
  assert.equal(head.next_offset, 100);
});

test("акаунти: стан без даних проксі", async () => {
  const handle = mcpServer({ call: portal().call, allowed: () => true });
  const answer = (await handle(tool("list_accounts", {}))).result;
  assert.equal(answer.structuredContent.accounts[0].health, "ok");
  assert.equal(JSON.stringify(answer).includes("secret-user"), false);
});

test("повний доступ: лише коли дано power, і закрито вхід та ключі", async () => {
  const plain = mcpServer({ call: portal().call, allowed: () => true });
  assert.deepEqual((await plain(rpc(2, "tools/list"))).result.tools.map((item) => item.name), MCP_TOOL_NAMES);
  assert.equal((await plain(tool("portal_api", { path: "/api/campaigns" }))).error?.code, -32602, "без power інструмента немає");

  const portalFake = portal();
  const handle = mcpServer({ call: portalFake.call, allowed: () => true, power: { routes: async () => [{ method: "GET", path: "/api/campaigns" }, { method: "POST", path: "/api/auth/login" }] } });
  const names = (await handle(rpc(3, "tools/list"))).result.tools.map((item) => item.name);
  for (const name of MCP_POWER_TOOL_NAMES) assert.ok(names.includes(name));

  const done = (await handle(tool("portal_api", { path: "/api/campaigns" }))).result;
  assert.equal(done.isError, undefined);
  assert.deepEqual(done.structuredContent.campaigns, [{ id: "c1" }]);
  const routes = (await handle(tool("portal_routes", {}))).result.structuredContent.routes;
  assert.deepEqual(routes, ["GET /api/campaigns"], "закритий розділ у списку не показується");

  for (const [method, path] of [["POST", "/api/auth/login"], ["GET", "/api/account/tokens"], ["POST", "/api/account/password"], ["POST", "/api/integrations/crm/configure"], ["POST", "/api/warmup/accounts"], ["GET", "/other"], ["GET", "/api/../mcp"]]) {
    const refused = (await handle(tool("portal_api", { method, path }))).result;
    assert.equal(refused.isError, true, `${method} ${path}`);
  }
  assert.equal(portalFake.calls.some((row) => /auth|tokens|password|integrations/.test(row.path)), false, "закриті запити до порталу не доходять");
  assert.equal(portalPathRefusal("/api/warmup/accounts", "GET"), "", "читати акаунти можна");
});

test("crm_read: лише читання таблиць", async () => {
  const seen = [];
  const handle = mcpServer({
    call: portal().call, allowed: () => true, me: { id: "u", email: "a@b.co" },
    crm: async (path) => { seen.push(path); return { status: 200, data: [{ id: 1 }] }; },
    power: { routes: async () => [] }
  });
  const ok = (await handle(tool("crm_read", { path: "contacts?select=id&limit=5" }))).result;
  assert.equal(ok.structuredContent.count, 1);
  assert.deepEqual(seen, ["/rest/v1/contacts?select=id&limit=5"]);
  assert.equal((await handle(tool("crm_read", { path: "rpc/anything" }))).result.isError, true);
});

test("search_contacts: без query всі контакти, до 1000 за раз, has_more й offset", async () => {
  const all = Array.from({ length: 2300 }, (_, index) => ({ id: `c${index}`, name: `N${index}` }));
  const paths = [];
  const handle = mcpServer({
    call: portal().call, allowed: () => true, me: { id: "u", email: "a@b.co" },
    crm: async (path) => {
      paths.push(path);
      const query = new URL(path, "http://x").searchParams;
      return { status: 200, data: all.slice(Number(query.get("offset")), Number(query.get("offset")) + Math.min(1000, Number(query.get("limit")))) };
    }
  });
  const first = (await handle(tool("search_contacts", { limit: 1000 }))).result.structuredContent;
  assert.equal(first.returned, 999, "999 і ще один, щоб знати про наступну сторінку");
  assert.equal(first.has_more, true);
  assert.equal(first.next_offset, 999);
  assert.equal(paths[0].includes("or="), false, "без query фільтра за іменем немає");
  const last = (await handle(tool("search_contacts", { limit: 1000, offset: 2000 }))).result.structuredContent;
  assert.equal(last.returned, 300);
  assert.equal(last.has_more, false);
  assert.equal((await handle(tool("search_contacts", { query: "a" }))).result.isError, true);
});

test("особистий акаунт без підключення: розмови з імпорту видно, читаються, чернетка в CRM, надіслати не можна", async () => {
  const CONTACT = "11111111-1111-4111-8111-111111111111";
  const drafts = [];
  const crm = async (path, options = {}) => {
    if (path.startsWith("/rest/v1/activities")) {
      assert.ok(path.includes("origin=like.linkedin_export*"), "лише повідомлення з експорту");
      return { status: 200, data: [
        { contact_id: CONTACT, user_id: "u-stepan", created_at: "2026-10-14T15:54:00Z", direction: "incoming", content: "Привет :)", contacts: { name: "Taisiia M", company: "Acme", position: "CEO", linkedin: "https://www.linkedin.com/in/taisiia" } },
        { contact_id: CONTACT, user_id: "u-stepan", created_at: "2026-10-05T12:54:00Z", direction: "outgoing", content: "Привет!", contacts: { name: "Taisiia M", company: "Acme", position: "CEO", linkedin: "https://www.linkedin.com/in/taisiia" } }
      ] };
    }
    if (path.startsWith("/rest/v1/profiles")) return { status: 200, data: [{ id: "u-stepan", email: "stepan@x.co" }] };
    if (path === "/rest/v1/contact_drafts") { drafts.push(options.body); return { status: 201, data: [{ id: "d1" }] }; }
    return { status: 200, data: [] };
  };
  const handle = mcpServer({ call: portal(3).call, allowed: () => true, crm, me: { id: "u-stepan", email: "stepan@x.co" }, admin: true });

  const accounts = (await handle(tool("list_accounts", {}))).result.structuredContent.accounts;
  const personal = accounts.find((row) => row.kind === "personal_import");
  assert.equal(personal.account_id, "personal:u-stepan");
  assert.equal(personal.can_send, false);
  assert.equal(personal.conversations, 1);

  const list = (await handle(tool("list_conversations", { limit: 1000 }))).result.structuredContent;
  assert.equal(list.total, 4, "3 командних + 1 з імпорту");
  const row = list.conversations.find((item) => item.account_id === "personal:u-stepan");
  assert.equal(row.person, "Taisiia M");
  assert.equal(row.thread_key, CONTACT);
  const found = (await handle(tool("list_conversations", { search: "taisiia" }))).result.structuredContent;
  assert.equal(found.total, 1);

  const thread = (await handle(tool("read_conversation", { account_id: "personal:u-stepan", thread_key: CONTACT }))).result.structuredContent;
  assert.deepEqual(thread.messages.map((message) => message.text), ["Привет!", "Привет :)"], "від найстарішого");

  const sent = (await handle(tool("send_message", { account_id: "personal:u-stepan", thread_key: CONTACT, text: "hi" }))).result;
  assert.equal(sent.isError, true);
  const draft = (await handle(tool("create_draft", { account_id: "personal:u-stepan", thread_key: CONTACT, text: "Дякую!" }))).result;
  assert.equal(draft.structuredContent.sent, false);
  assert.deepEqual(drafts.map((item) => [item.contact_id, item.body, item.user_id]), [[CONTACT, "Дякую!", "u-stepan"]]);

  // Лідген бачить лише свої імпорти: запит обмежений його user_id.
  const seen = [];
  const lead = mcpServer({ call: portal(0).call, allowed: () => false, crm: async (path) => { seen.push(path); return { status: 200, data: [] }; }, me: { id: "u-lead", email: "l@x.co" }, admin: false });
  await lead(tool("list_accounts", {}));
  assert.ok(seen.some((path) => path.includes("user_id=eq.u-lead")));
});
