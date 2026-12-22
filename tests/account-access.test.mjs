import assert from "node:assert/strict";
import test from "node:test";

process.env.LINKEDIN_SECRET_KEY = "ключ-для-тестів";
process.env.ANTY_SUPABASE_URL = "http://anty.test";
process.env.ANTY_SERVICE_ROLE_KEY = "k";
const { encryptSecret } = await import("../warmup/secretbox.mjs");
const { readAccess, sealAccess } = await import("../warmup/account-access.mjs");
const { handleWarmupApi } = await import("../warmup/api.mjs");
const { portalPathRefusal } = await import("../state/mcp.mjs");

test("доступи лежать зашифрованими, старий пароль читається, непередане лишається", () => {
  const old = { password_cipher: encryptSecret("старий") };
  assert.equal(readAccess(old).password, "старий");
  const sealed = sealAccess(old, { recovery: "r@example.test" });
  assert.doesNotMatch(sealed, /старий|example/);
  const next = readAccess({ password_cipher: sealed });
  assert.deepEqual([next.password, next.recovery, next.mailPassword], ["старий", "r@example.test", ""]);
  assert.equal(sealAccess({ password_cipher: sealed }, { password: "", recovery: "" }), null);
  assert.throws(() => sealAccess({ password_cipher: "v1.зламано" }, { password: "x" }), /не розшифровуються/);
});

test("усі працівники бачать усі акаунти; значень немає ні в списку, ні в подіях; агент бере той самий пароль не більше трьох разів", async () => {
  const account = { id: "a1", label: "Profile 1", login: null, health: "ok", password_cipher: null };
  const events = [];
  const before = globalThis.fetch;
  globalThis.fetch = async (input, options = {}) => {
    const url = String(input?.url || input), method = options.method || "GET", body = options.body ? JSON.parse(options.body) : null;
    let rows = [];
    if (url.includes("/wl_accounts")) { if (method === "PATCH") Object.assign(account, body); rows = [account]; }
    if (url.includes("/wl_events")) {
      if (method === "POST") { const row = { id: String(events.length), created_at: new Date().toISOString(), ...(Array.isArray(body) ? body[0] : body) }; events.push(row); rows = [row]; }
      else if (url.includes("login.password_used")) rows = events.filter((row) => row.type === "login.password_used");
    }
    return new Response(JSON.stringify(rows), { status: 200, headers: { "content-type": "application/json" } });
  };
  const call = async (method, path, body) => {
    let answer;
    await handleWarmupApi({ request: { method, headers: {}, auth: { profile: { email: "leadgen@example.test" } } }, response: {}, url: new URL(`http://x/api/warmup${path}`),
      sendJson: (_, status, payload) => { answer = { status, ...payload }; }, readJson: async () => body, seesAccount: () => false });
    return answer;
  };
  try {
    assert.equal((await call("POST", "/credentials/save", { id: "a1", login: "a@example.test", password: "тест-пароль" })).status, 200);
    const list = await call("GET", "/credentials");
    assert.deepEqual([list.accounts.length, list.accounts[0].saved], [1, true]);
    assert.doesNotMatch(JSON.stringify(list), /тест-пароль|password_cipher/);
    assert.equal((await call("POST", "/credentials/open", { id: "a1" })).password, "тест-пароль");
    const given = [];
    for (let i = 0; i < 4; i += 1) given.push((await call("POST", "/agent", { action: "login.credentials", accountId: "a1" })).password);
    assert.deepEqual(given, ["тест-пароль", "тест-пароль", "тест-пароль", null]);
    assert.ok(events.some((row) => row.type === "credentials.opened" && row.message.includes("leadgen@example.test")));
    assert.doesNotMatch(JSON.stringify(events), /тест-пароль/);
  } finally { globalThis.fetch = before; }
});

test("через MCP доступи не читаються", () => {
  for (const path of ["/api/warmup/credentials", "/api/warmup/credentials/open"]) assert.ok(portalPathRefusal(path, "POST"));
});
