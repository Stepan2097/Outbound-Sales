import assert from "node:assert/strict";
import test from "node:test";

import { MCP_ALL_TOOL_NAMES, mcpServer } from "../state/mcp.mjs";

/**
 * Власник 07.12: «це має бути один і той самий мсп зі спільними функціями … адреси можуть бути
 * собі окремі але вести на одну спільну точку входу і відповідно ті самі інструменти».
 * Один /mcp: інструменти Outbound + бази CRM; чернетка одна — у картці CRM і в полі відповіді
 * розмови Outbound; надсилати інструменти CRM нічого не вміють.
 */

const rpc = (id, name, args) => ({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } });
const TAISIIA = "3b93e0ae-62f1-4caa-a433-1456792e7817";

function fakes() {
  const portal = [];
  const base = [];
  const call = async (path, { method = "GET", body } = {}) => {
    portal.push({ path, method, body });
    if (path === "/api/warmup/inbox") return { status: 200, data: { threads: [
      { accountId: "acc-stepan", accountIdentity: "Stepan P", threadKey: "t1", participant: { name: "Taisiia Miropolskaya", slug: "mtaisiiia" } },
      { accountId: "acc-other", threadKey: "t2", participant: { name: "Taisiia Miropolskaya", slug: "mtaisiiia" } }
    ] } };
    if (path.startsWith("/api/warmup/inbox/thread")) return { status: 200, data: { thread: { participant: { name: "Taisiia Miropolskaya", slug: "mtaisiiia" } }, messages: [] } };
    if (path === "/api/warmup/inbox/draft") return { status: 200, data: { draft: { text: body.text } } };
    return { status: 404, data: { error: "?" } };
  };
  const crm = async (path, { method = "GET", body } = {}) => {
    base.push({ path, method, body });
    if (path.startsWith("/rest/v1/contacts?") && method === "GET") return { status: 200, data: [{ id: TAISIIA, name: "Taisiia Miropolskaya", company: null, linkedin: "https://www.linkedin.com/in/mtaisiiia", lead_status: "new", owner_id: null }] };
    if (path.startsWith("/rest/v1/activities?")) return { status: 200, data: [
      { id: "a1", created_at: "2026-10-05T12:54:00Z", type: "linkedin", direction: "outgoing", origin: "linkedin_export", content: "Привет!", user_id: "u-stepan" },
      { id: "a2", created_at: "2026-10-14T15:54:00Z", type: "linkedin", direction: "incoming", origin: "linkedin_export", content: "Привет :)", user_id: "u-stepan" }
    ] };
    if (path.startsWith("/rest/v1/profiles?")) return { status: 200, data: [{ id: "u-stepan", email: "stepan@x" }] };
    if (path === "/rest/v1/contact_drafts" && method === "POST") return { status: 201, data: [{ id: "d1", status: "draft", created_at: "2026-12-07T10:00:00Z" }] };
    if (path === "/rest/v1/rpc/find_contact_by_linkedin") return { status: 200, data: [{ id: TAISIIA }] };
    return { status: 200, data: [] };
  };
  return { call, crm, portal, base };
}

test("один /mcp: інструменти Outbound і CRM разом, надсилання з CRM-боку немає", async () => {
  const f = fakes();
  const handle = mcpServer({ call: f.call, crm: f.crm, me: { id: "u-stepan", email: "stepan@x" }, allowed: (id) => id === "acc-stepan" });
  const list = await handle({ jsonrpc: "2.0", id: 1, method: "tools/list" });
  const names = list.result.tools.map((tool) => tool.name);
  assert.deepEqual(names, MCP_ALL_TOOL_NAMES);
  for (const name of ["list_conversations", "read_conversation", "create_draft", "todays_work", "search_contacts", "get_contact_context", "save_draft", "mark_draft_sent"]) assert.ok(names.includes(name), name);
  // Без бази CRM (старий виклик) — лише інструменти Outbound, як раніше.
  const old = await mcpServer({ call: f.call, allowed: () => true })({ jsonrpc: "2.0", id: 2, method: "tools/list" });
  assert.equal(old.result.tools.some((tool) => tool.name === "search_contacts"), false);
});

test("історія з CRM: хто писав — лід чи хтось із команди", async () => {
  const f = fakes();
  const handle = mcpServer({ call: f.call, crm: f.crm, me: { id: "u-stepan" }, allowed: () => true });
  const answer = await handle(rpc(3, "get_contact_context", { contact_id: TAISIIA }));
  const data = answer.result.structuredContent;
  assert.equal(data.messages.length, 2);
  assert.equal(data.messages[0].from, "stepan@x");
  assert.equal(data.messages[1].from, "lead");
});

test("save_draft: картка CRM + поле відповіді розмови Outbound, лише на своєму акаунті, нічого не надіслано", async () => {
  const f = fakes();
  const handle = mcpServer({ call: f.call, crm: f.crm, me: { id: "u-stepan" }, allowed: (id) => id === "acc-stepan" });
  const answer = await handle(rpc(4, "save_draft", { contact_id: TAISIIA, body: "Привет, Таисия!" }));
  assert.equal(answer.result.isError, undefined);
  const insert = f.base.find((row) => row.path === "/rest/v1/contact_drafts");
  assert.equal(insert.body.user_id, "u-stepan");
  assert.equal(insert.body.body, "Привет, Таисия!");
  const drafts = f.portal.filter((row) => row.path === "/api/warmup/inbox/draft");
  assert.equal(drafts.length, 1);
  assert.equal(drafts[0].body.accountId, "acc-stepan", "чужий акаунт не чіпає");
  assert.equal(f.portal.some((row) => /reply|send/.test(row.path)), false, "у чергу нічого");
});

test("create_draft з боку Outbound кладе ту саму чернетку і в картку CRM", async () => {
  const f = fakes();
  const handle = mcpServer({ call: f.call, crm: f.crm, me: { id: "u-stepan" }, allowed: (id) => id === "acc-stepan" });
  const answer = await handle(rpc(5, "create_draft", { account_id: "acc-stepan", thread_key: "t1", text: "Привет!" }));
  assert.equal(answer.result.structuredContent.crm_draft_id, "d1");
  const insert = f.base.find((row) => row.path === "/rest/v1/contact_drafts");
  assert.equal(insert.body.contact_id, TAISIIA);
});

test("вступ для нового чату: initialize і get_started кажуть, від чийого імені й з чого почати, без рядків про чужі права", async () => {
  const calls = { call: async () => ({ status: 200, data: {} }), crm: async () => ({ status: 200, data: [] }) };
  const withCrm = mcpServer({ call: calls.call, crm: calls.crm, me: { id: "u-new", email: "new@advantage" }, allowed: () => true });
  const init = (await withCrm({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } })).result.instructions;
  assert.match(init, /new@advantage/);
  assert.match(init, /get_started, потім todays_work/);
  assert.match(init, /search_contacts/);
  assert.doesNotMatch(init, /portal_api/, "без повного доступу рядка про адмінські інструменти немає");
  const started = (await withCrm({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "get_started", arguments: {} } })).result;
  assert.equal(started.content[0].text.split("\n\n")[0], init);
  assert.ok(started.structuredContent.tools.includes("get_started"));

  const outboundOnly = mcpServer({ call: calls.call, allowed: () => true });
  const plain = (await outboundOnly({ jsonrpc: "2.0", id: 3, method: "initialize", params: {} })).result.instructions;
  assert.doesNotMatch(plain, /search_contacts|add_note|portal_api/, "без бази CRM про її інструменти не пишемо");
  assert.match(plain, /read_conversation/);
});

test("юзкейси Павла 16.12: список на сьогодні з папки, діалоги Степана, облік надісланого й опису", async () => {
  const seen = [];
  const crm = async (path, init = {}) => {
    seen.push([init.method || "GET", path, init.body]);
    if (path.startsWith("/rest/v1/rpc/mcp_contacts_for_today")) return { status: 200, data: [{ id: "c1", name: "A", todo: "відповісти" }, { id: "c2", name: "B", todo: "фоллоу-ап" }] };
    if (path.startsWith("/rest/v1/rpc/mcp_writing_examples")) return { status: 200, data: [{ contact_id: "c9", messages: [{ from: "stepan", text: "Hi" }] }] };
    if (path.startsWith("/rest/v1/contacts?select=")) return { status: 200, data: [{ id: "11111111-1111-1111-1111-111111111111", name: "Taisiia", description: "стара" }] };
    if (path.startsWith("/rest/v1/contact_drafts?select=")) return { status: 200, data: [{ id: "d1", body: "Привіт,  як справи?" }] };
    return { status: 200, data: [{ id: "x" }] };
  };
  const handle = mcpServer({ call: async () => ({ status: 200, data: {} }), crm, me: { id: "u-me", email: "me@x" }, allowed: () => true });
  const call = async (name, args) => (await handle({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } })).result;

  const today = await call("contacts_for_today", { folder: "AdAction Prospecting" });
  assert.match(today.content[0].text, /відповісти 1, фоллоу-ап 1/);
  assert.equal(seen.at(-1)[2].p_user, "u-me", "типово лише свої й без власника");

  assert.equal((await call("writing_examples", { query: "puzzle" })).structuredContent.dialogs.length, 1);

  const id = "11111111-1111-1111-1111-111111111111";
  const logged = await call("log_sent_message", { contact_id: id, text: "Привіт, як справи?" });
  const insert = seen.find(([method, path]) => method === "POST" && path === "/rest/v1/activities")[2];
  assert.deepEqual([insert.type, insert.direction, insert.user_id, insert.origin], ["linkedin", "outgoing", "u-me", "mcp"]);
  assert.equal(logged.structuredContent.draft_closed, "d1", "чернетка з тим самим текстом закривається");

  const described = await call("update_contact_description", { contact_id: id, text: "робить puzzle-ігри" });
  assert.match(described.structuredContent.description, /^стара\n\n\d{4}-\d{2}-\d{2}: робить puzzle-ігри$/);

  const init = (await handle({ jsonrpc: "2.0", id: 2, method: "initialize", params: {} })).result.instructions;
  for (const must of [/contacts_for_today/, /веб-пошуком/, /writing_examples/, /log_sent_message/, /update_contact_description/]) assert.match(init, must);
});
