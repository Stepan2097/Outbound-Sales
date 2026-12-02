import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { TOKEN_PREFIX, issueToken, publicToken, revokeToken, tokenRow } from "../state/access-tokens.mjs";
import { MCP_TOOL_NAMES, mcpServer } from "../state/mcp.mjs";
import { listeningOrigin } from "./server-origin.mjs";

/**
 * Власник 27.11: «зробити можливість щоб чат гпт підключався до оутбаун і мав можливість писати
 * листи людям через лінкедин … дати таку можливість Богдану». ChatGPT підключається як конектор
 * MCP з особистим ключем людини й робить те саме, що вона в Workspace, — не більше.
 */

test("ключ: показується раз, зберігається лише хеш, відкликається одразу", () => {
  const { plain, row, list } = issueToken([], { userId: "bohdan", email: "Bohdan@x.co" });
  assert.ok(plain.startsWith(TOKEN_PREFIX));
  assert.equal(JSON.stringify(list).includes(plain), false, "сам ключ ніде не лежить");
  assert.equal(tokenRow(list, plain)?.userId, "bohdan");
  assert.equal(tokenRow(list, `${plain}x`), null);
  assert.equal(tokenRow(list, "obk_short"), null);
  assert.deepEqual(Object.keys(publicToken(row)).sort(), ["client", "createdAt", "id", "label", "lastUsedAt"]);
  assert.equal(tokenRow(revokeToken(list, { id: row.id, userId: "someone-else" }), plain)?.userId, "bohdan", "чужий ключ не відкликати");
  assert.equal(tokenRow(revokeToken(list, { id: row.id, userId: "bohdan" }), plain), null);
});

function fakePortal() {
  const calls = [];
  const threads = [
    { accountId: "acc-bohdan", accountIdentity: "Bohdan N", threadKey: "t1", participant: { name: "Ivan Petrenko", headline: "CMO" }, unread: true, answered: true, lastMessage: { direction: "in", body: "Hi! Let's talk", sentAt: "2026-11-27T09:00:00Z" } },
    { accountId: "acc-chloe", accountIdentity: "Chloe", threadKey: "t2", participant: { name: "Somebody Else" }, unread: false, answered: false, lastMessage: { direction: "out", body: "Hello", sentAt: "2026-11-26T09:00:00Z" } }
  ];
  const call = async (path, { method = "GET", body } = {}) => {
    calls.push({ path, method, body });
    if (path.startsWith("/api/warmup/inbox/thread")) return { status: 200, data: { thread: { participant: { name: "Ivan Petrenko" } }, messages: [{ direction: "in", body: "Hi! Let's talk", sentAt: "2026-11-27T09:00:00Z" }], outbox: [] } };
    if (path.startsWith("/api/warmup/inbox/reply")) return { status: 201, data: { success: true, goesOutNow: true, goesOutAt: "2026-11-27T09:05:00Z" } };
    if (path.startsWith("/api/warmup/inbox")) return { status: 200, data: { threads } };
    if (path.startsWith("/api/today")) return { status: 200, data: { configured: true, blocks: { replies: [{ name: "Ivan Petrenko", reasonTitle: "Відповісти", accountId: "acc-bohdan", threadKey: "t1", preview: { direction: "in", body: "Hi" } }], first: [{ name: "Olena", accountId: "acc-chloe", outreachId: "o9" }] } } };
    if (path.startsWith("/api/warmup/first-messages/send")) return { status: 409, data: { error: "Перше повідомлення цій людині вже надіслано." } };
    return { status: 404, data: { error: "?" } };
  };
  return { call, calls };
}

const rpc = (id, method, params) => ({ jsonrpc: "2.0", id, method, params });

test("MCP: знайомство, інструменти, лідген бачить і пише лише зі своїх акаунтів", async () => {
  const portal = fakePortal();
  const handle = mcpServer({ call: portal.call, allowed: (accountId) => accountId === "acc-bohdan" });

  const hello = await handle(rpc(1, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "chatgpt" } }));
  assert.equal(hello.result.protocolVersion, "2025-06-18");
  assert.ok(hello.result.capabilities.tools);
  assert.equal(await handle({ jsonrpc: "2.0", method: "notifications/initialized" }), null, "сповіщення — без відповіді");

  const list = await handle(rpc(2, "tools/list"));
  assert.deepEqual(list.result.tools.map((tool) => tool.name), MCP_TOOL_NAMES);
  assert.ok(list.result.tools.every((tool) => tool.inputSchema?.type === "object"));

  const conversations = await handle(rpc(3, "tools/call", { name: "list_conversations", arguments: {} }));
  assert.deepEqual(conversations.result.structuredContent.conversations.map((row) => row.person), ["Ivan Petrenko"], "чужого акаунта не видно");

  const foreign = await handle(rpc(4, "tools/call", { name: "send_message", arguments: { account_id: "acc-chloe", thread_key: "t2", text: "hi" } }));
  assert.equal(foreign.result.isError, true);
  assert.equal(portal.calls.some((call) => call.path === "/api/warmup/inbox/reply"), false, "з чужого акаунта нічого не пішло");

  const sent = await handle(rpc(5, "tools/call", { name: "send_message", arguments: { account_id: "acc-bohdan", thread_key: "t1", text: "Привіт, Іване!" } }));
  assert.equal(sent.result.isError, undefined);
  assert.match(sent.result.content[0].text, /Поставлено в чергу: піде за кілька хвилин/);
  assert.deepEqual(portal.calls.find((call) => call.path === "/api/warmup/inbox/reply").body, { accountId: "acc-bohdan", threadKey: "t1", text: "Привіт, Іване!" });

  const work = await handle(rpc(6, "tools/call", { name: "todays_work", arguments: {} }));
  assert.deepEqual(work.result.structuredContent.items.map((item) => item.person), ["Ivan Petrenko"]);

  const first = await handle(rpc(7, "tools/call", { name: "send_first_message", arguments: { outreach_id: "o9", text: "Hi" } }));
  assert.equal(first.result.isError, true);
  assert.match(first.result.content[0].text, /вже надіслано/);

  assert.equal((await handle(rpc(8, "nope"))).error.code, -32601);
  assert.equal((await handle(rpc(9, "tools/call", { name: "nope" }))).error.code, -32602);
});

test("сервер: постійна адреса MCP пускає в /mcp як цю людину, дії — в журнал; нова адреса гасить стару", async () => {
  const directory = await mkdtemp(join(tmpdir(), "outbound-mcp-test-"));
  const statePath = join(directory, "state.json");
  await writeFile(statePath, JSON.stringify({ version: 1 }), "utf8");
  const child = spawn(process.execPath, ["server.mjs"], {
    cwd: new URL("..", import.meta.url),
    env: { ...process.env, PORT: "0", STATE_FILE_PATH: statePath, MCP_LOG_PATH: join(directory, "mcp-log.jsonl"), AUTH_DEV_BYPASS: "1", WARMUP_SCHEDULER_DISABLED: "1", ANTHROPIC_API_KEY: "", OPENROUTER_API_KEY: "" },
    stdio: ["ignore", "pipe", "ignore"]
  });
  const exited = new Promise((resolve) => child.once("exit", resolve));
  try {
    const origin = await listeningOrigin(child);
    const json = async (path, init = {}) => {
      const response = await fetch(`${origin}${path}`, { ...init, headers: { "content-type": "application/json", ...(init.headers || {}) } });
      return { status: response.status, body: response.status === 202 ? null : await response.json() };
    };
    // Власник 30.11: адреса вже створена й завжди видна — своя для ChatGPT і своя для Claude.
    const first = await json("/api/account/tokens");
    assert.equal(first.status, 200);
    // …а потім: «воно ж однакове — просто MCP»: одна адреса.
    assert.deepEqual(first.body.links.map((link) => link.label), ["MCP"]);
    const again = await json("/api/account/tokens");
    assert.deepEqual(again.body.links.map((link) => link.key), first.body.links.map((link) => link.key), "та сама адреса щоразу");
    const key = first.body.links[0].key;
    assert.ok(key.startsWith(TOKEN_PREFIX));

    assert.equal((await json("/mcp", { method: "POST", body: JSON.stringify(rpc(1, "tools/list")) })).status, 401, "без ключа");
    const viaUrl = await json(`/mcp?key=${key}`, { method: "POST", body: JSON.stringify(rpc(1, "tools/list")) });
    assert.equal(viaUrl.status, 200);
    assert.ok(viaUrl.body.result.tools.length >= 5);
    const viaHeader = await json("/mcp", { method: "POST", headers: { authorization: `Bearer ${key}` }, body: JSON.stringify(rpc(2, "initialize", { protocolVersion: "2025-03-26" })) });
    assert.equal(viaHeader.body.result.serverInfo.name, "outbound");
    assert.equal((await json(`/mcp?key=${key}`, { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) })).status, 202);
    assert.equal((await fetch(`${origin}/mcp?key=${key}`)).status, 405);

    // Кожен виклик інструмента — у журналі: хто, що й з чим (30.11: «по логах глянути, хто накосячив»).
    await json(`/mcp?key=${key}`, { method: "POST", body: JSON.stringify(rpc(3, "tools/call", { name: "send_message", arguments: { account_id: "nobody", thread_key: "t", text: "Привіт" } })) });
    await new Promise((resolve) => setTimeout(resolve, 100));
    const log = await json("/api/account/mcp-log");
    assert.equal(log.status, 200);
    assert.equal(log.body.entries[0].tool, "send_message");
    assert.equal(log.body.entries[0].email, "developer@localhost");
    assert.equal(log.body.entries[0].text, "Привіт");
    assert.equal(log.body.entries[0].ok, false);

    // Адмін бере адресу людини з команди (30.11) — і це в журналі.
    const taken = await json("/api/account/tokens?user=dev-user");
    assert.equal(taken.body.links[0].key, key);
    assert.equal((await json("/api/account/tokens?user=nobody")).status, 404);
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal((await json("/api/account/mcp-log")).body.entries[0].tool, "copied_key");

    // Ключем адрес не побачити й не змінити.
    assert.equal((await json("/api/account/tokens", { headers: { authorization: `Bearer ${key}` } })).status, 403);
    assert.equal((await json("/api/account/tokens", { method: "POST", headers: { authorization: `Bearer ${key}` }, body: "{}" })).status, 403);

    // «Нова адреса»: стара не працює, нова — так.
    const rotated = await json("/api/account/tokens", { method: "POST", body: JSON.stringify({ client: "chatgpt" }) });
    const fresh = rotated.body.links[0].key;
    assert.notEqual(fresh, key);
    assert.equal(rotated.body.links.length, 1);
    assert.equal((await json(`/mcp?key=${key}`, { method: "POST", body: JSON.stringify(rpc(4, "tools/list")) })).status, 401, "стара адреса");
    assert.equal((await json(`/mcp?key=${fresh}`, { method: "POST", body: JSON.stringify(rpc(5, "tools/list")) })).status, 200);

    // Правила письма: читаються, адмін дописує через MCP-ключ, чернетки беруть їх, історія лишається.
    const before = await json("/api/writing-rules");
    assert.equal(before.body.rules.linkedin.isDefault, true);
    assert.equal(before.body.canEdit, true);
    const wrote = await json(`/mcp?key=${fresh}`, { method: "POST", body: JSON.stringify(rpc(6, "tools/call", { name: "save_writing_rules", arguments: { channel: "linkedin", text: "Never mention Meta traffic." } })) });
    assert.equal(wrote.body.result.isError, undefined);
    const after = await json("/api/writing-rules");
    assert.equal(after.body.rules.linkedin.isDefault, false);
    assert.match(after.body.rules.linkedin.text, /Never mention Meta traffic\.$/);
    assert.equal(after.body.history[0].channel, "linkedin");
    const logged = await json("/api/account/mcp-log");
    assert.ok(logged.body.entries.some((entry) => entry.tool === "save_writing_rules" && entry.ok));

    // Засвічена адреса людини (02.12): адмін замінює її сам; стара гасне одразу, заміна в журналі.
    assert.equal((await json("/api/account/tokens?user=dev-user", { method: "POST", headers: { authorization: `Bearer ${fresh}` }, body: "{}" })).status, 403, "ключем чужу адресу не замінити");
    const replaced = await json("/api/account/tokens?user=dev-user", { method: "POST", body: "{}" });
    assert.equal(replaced.status, 201);
    const newest = replaced.body.links[0].key;
    assert.notEqual(newest, fresh);
    assert.equal((await json(`/mcp?key=${fresh}`, { method: "POST", body: JSON.stringify(rpc(7, "tools/list")) })).status, 401, "засвічена адреса більше не працює");
    assert.equal((await json(`/mcp?key=${newest}`, { method: "POST", body: JSON.stringify(rpc(8, "tools/list")) })).status, 200);
    assert.equal((await json("/api/account/tokens?user=nobody", { method: "POST", body: "{}" })).status, 404);
    await new Promise((resolve) => setTimeout(resolve, 50));
    const rotatedLog = (await json("/api/account/mcp-log")).body.entries[0];
    assert.equal(rotatedLog.tool, "rotated_key");
    assert.equal(JSON.stringify(rotatedLog).includes(newest), false, "сама адреса в журнал не пишеться");
  } finally {
    if (child.exitCode === null) child.kill("SIGTERM");
    await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 2000))]);
    await rm(directory, { recursive: true, force: true });
  }
});

// Власник 30.11: «через MCP дивитися на ті правила і попередні листи і записувати туди щось».
test("правила письма: типові, дописати, замінити, повернути типові; історія; лише адмін", async () => {
  const { CHANNELS, DEFAULT_RULES, effectiveRules, emptyRules, saveRules } = await import("../state/writing-rules.mjs");
  assert.deepEqual(CHANNELS, ["linkedin", "email"]);
  let store = emptyRules();
  assert.equal(effectiveRules(store).linkedin.isDefault, true);
  store = saveRules(store, { channel: "linkedin", text: "Never mention Meta.", mode: "append", by: "pavlo" });
  const appended = effectiveRules(store).linkedin;
  assert.equal(appended.isDefault, false);
  assert.ok(appended.text.startsWith(DEFAULT_RULES.linkedin) && appended.text.endsWith("Never mention Meta."), "дописано до типових, не замість");
  store = saveRules(store, { channel: "email", text: "Short.", mode: "replace", by: "pavlo" });
  assert.equal(effectiveRules(store).email.text, "Short.");
  store = saveRules(store, { channel: "email", text: "", mode: "replace", by: "pavlo" });
  assert.equal(effectiveRules(store).email.isDefault, true, "порожній replace повертає типові");
  assert.equal(store.history.length, 3);
  assert.throws(() => saveRules(store, { channel: "sms", text: "x" }), /linkedin або email/);
  assert.throws(() => saveRules(store, { channel: "linkedin", text: "x".repeat(7000) }), /задовгі/);
});

test("MCP: get_writing_rules, save_writing_rules, sent_openers — читає й пише через API, чужі акаунти не показує", async () => {
  const calls = [];
  const call = async (path, { method = "GET", body } = {}) => {
    calls.push({ path, method, body });
    if (path === "/api/writing-rules" && method === "GET") return { status: 200, data: { rules: { linkedin: { text: "A", isDefault: true }, email: { text: "B", isDefault: false, by: "pavlo", at: "2026-11-30T10:00:00Z" } }, canEdit: true, history: [{ channel: "email", mode: "replace", by: "pavlo", at: "2026-11-30T10:00:00Z", text: "B" }] } };
    if (path === "/api/writing-rules") return { status: 200, data: { rules: { linkedin: { text: "A\nNever mention Meta." } } } };
    if (path.startsWith("/api/sent-openers")) return { status: 200, data: { openers: [
      { accountId: "mine", person: "Ivan", headline: "UA", text: "Hi Ivan, saw Link Legends — how do you scale it?", sentAt: "2026-11-01", replied: true, theirMessages: 2, ourMessages: 2 },
      { accountId: "other", person: "Hidden", text: "secret", sentAt: "2026-11-02", replied: false, theirMessages: 0, ourMessages: 1 }
    ] } };
    return { status: 404, data: { error: "?" } };
  };
  const handle = mcpServer({ call, allowed: (id) => id === "mine" });
  const rules = await handle(rpc(1, "tools/call", { name: "get_writing_rules", arguments: {} }));
  assert.equal(rules.result.structuredContent.linkedin.source, "типові");
  assert.match(rules.result.structuredContent.email.source, /pavlo/);
  assert.equal(rules.result.structuredContent.can_edit, true);
  const saved = await handle(rpc(2, "tools/call", { name: "save_writing_rules", arguments: { channel: "linkedin", text: "Never mention Meta." } }));
  assert.equal(saved.result.isError, undefined);
  assert.deepEqual(calls.find((row) => row.method === "POST").body, { channel: "linkedin", text: "Never mention Meta.", mode: "append" });
  assert.equal((await handle(rpc(3, "tools/call", { name: "save_writing_rules", arguments: { channel: "sms", text: "x" } }))).result.isError, true);
  const openers = await handle(rpc(4, "tools/call", { name: "sent_openers", arguments: { replied_only: true } }));
  assert.deepEqual(openers.result.structuredContent.openers.map((row) => row.to), ["Ivan"], "чужого акаунта не видно");
  assert.ok(calls.some((row) => row.path.includes("replied=1")));
});

test("MCP create_draft (02.12): чернетка йде лише в поле відповіді, нічого не ставиться в чергу; чужий акаунт відмова; read_conversation показує чернетку", async () => {
  const calls = [];
  let stored = null;
  const call = async (path, { method = "GET", body } = {}) => {
    calls.push({ path, method, body });
    if (path === "/api/warmup/inbox/draft") {
      stored = body.text ? { text: body.text, by: "bohdan@x.co", at: "2026-12-02T20:00:00Z" } : null;
      return { status: 200, data: { success: true, draft: stored, queued: false } };
    }
    if (path.startsWith("/api/warmup/inbox/thread")) return { status: 200, data: { thread: { participant: { name: "Ivan" } }, messages: [{ direction: "in", body: "Hi" }], outbox: [], draft: stored } };
    return { status: 404, data: { error: "?" } };
  };
  const handle = mcpServer({ call, allowed: (id) => id === "acc-bohdan" });
  assert.ok(MCP_TOOL_NAMES.includes("create_draft"));

  const foreign = await handle(rpc(1, "tools/call", { name: "create_draft", arguments: { account_id: "acc-chloe", thread_key: "t2", text: "hi" } }));
  assert.equal(foreign.result.isError, true);
  assert.equal(calls.length, 0, "з чужим акаунтом нікуди не ходили");

  const saved = await handle(rpc(2, "tools/call", { name: "create_draft", arguments: { account_id: "acc-bohdan", thread_key: "t1", text: "Привіт, Іване!" } }));
  assert.equal(saved.result.isError, undefined);
  assert.match(saved.result.content[0].text, /Чернетку збережено.*Нічого не надіслано й у чергу не поставлено/);
  assert.equal(saved.result.structuredContent.sent, false);
  assert.equal(saved.result.structuredContent.queued, false);
  assert.deepEqual(calls.map((row) => row.path), ["/api/warmup/inbox/draft"], "жодного /inbox/reply чи /first-messages/send");
  assert.deepEqual(calls[0].body, { accountId: "acc-bohdan", threadKey: "t1", text: "Привіт, Іване!", source: "mcp" });

  const read = await handle(rpc(3, "tools/call", { name: "read_conversation", arguments: { account_id: "acc-bohdan", thread_key: "t1" } }));
  assert.equal(read.result.structuredContent.draft.text, "Привіт, Іване!");
  assert.equal(read.result.structuredContent.queued, undefined, "чернетка не показується як така, що чекає відправки");

  const cleared = await handle(rpc(4, "tools/call", { name: "create_draft", arguments: { account_id: "acc-bohdan", thread_key: "t1", text: "" } }));
  assert.match(cleared.result.content[0].text, /Чернетку прибрано/);
});
