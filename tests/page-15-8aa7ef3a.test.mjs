import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

import { declaration } from "./app-main-excerpt.mjs";

/**
 * Сторінка 15 «Налаштування» (таск 8aa7ef3a): модулі екрана проти підробленого документа.
 * patchHtml тут лише кладе HTML у вузол — що він міняє саме змінене, доводить patch-html.test.mjs.
 */

const read = (path) => readFileSync(new URL(`../app/${path}`, import.meta.url), "utf8");
const bare = (path) => read(path).replace(/^import \{[^}]*\} from "[^"]+";\n/gm, "").replace(/^export /gm, "");
const settle = async () => { for (let round = 0; round < 10; round += 1) await new Promise((resolve) => setImmediate(resolve)); };
const ADMIN = { id: "u1", email: "admin@x.com", name: "Admin", role: "admin" };
const KEY = "sk-very-secret";
const PEOPLE = () => [
  { id: "u1", email: "admin@x.com", name: "Admin", role: "admin" },
  { id: "u2", email: "ira@x.com", name: "Ira", role: "seller" },
  { id: "u3", email: "bob@x.com", name: "Bob", role: "seller" }
];
const LEADERS = () => ({
  accounts: [{ id: "a1", name: "Susana", technical: "P1", profileName: "S", leadgenId: "u2" }, { id: "a2", name: "Luisa", technical: "P2", profileName: "L", leadgenId: "u3" }],
  people: [{ id: "u2", email: "ira@x.com", name: "Іра", shortName: "Іра" }, { id: "u3", email: "bob@x.com", name: "", shortName: "bob" }]
});

function page(file) {
  const nodes = new Map();
  const listeners = {};
  const listen = (id) => (type, work) => { listeners[`${id}:${type}`] = work; };
  const node = (id) => {
    if (!nodes.has(id)) nodes.set(id, { id, hidden: false, innerHTML: "", textContent: "", value: "", dataset: {}, resets: 0, reset() { this.resets += 1; }, addEventListener: listen(id) });
    return nodes.get(id);
  };
  const asked = [];
  const remembered = [];
  const hooks = {};
  const session = { epoch: 0 };
  const core = vm.createContext({});
  vm.runInContext(declaration(bare("core.js"), "answerTurn"), core);
  const escape = (value) => String(value ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;");
  const context = vm.createContext({
    URLSearchParams, encodeURIComponent,
    window: { location: { origin: "https://portal.test" }, confirm: () => true, prompt: () => {} },
    navigator: { clipboard: { writeText: async () => {} } },
    document: { getElementById: node, querySelector: (selector) => ({ value: selector }), querySelectorAll: () => [], addEventListener: listen("document") },
    authState: { user: ADMIN },
    api: (path, options = {}) => new Promise((resolve, reject) => { asked.push({ path, options, resolve, reject }); }),
    answerTurn: vm.runInContext("answerTurn", core),
    escapeAttr: escape, escapeHtml: escape, refreshIcons: () => {}, relativeTime: () => "вчора", uaPlural: (_, one, few) => few,
    patchHtml: (target, html) => { target.innerHTML = html; },
    segmentedHtml: (options, current, attr, { disabled } = {}) => `[${attr}=${current}${disabled ? " disabled" : ""}]`,
    setText: (id, value) => { node(id).textContent = value; }, setAuthState: () => {},
    onScreen: (_, given) => Object.assign(hooks, given), onCacheReset: (hook) => { hooks.reset = hook; }, getCacheEpoch: () => session.epoch,
    recallScreen: () => null, recallRead: () => undefined, renderAccountAssignments: async () => {}, renderBaseRecords: async () => {},
    rememberScreen: (key, value) => remembered.push([key, JSON.stringify(value)]), rememberRead: (key, value) => remembered.push([key, JSON.stringify(value)])
  });
  vm.runInContext(bare(file), context);
  const answer = async (part, payload) => {
    const index = asked.findIndex((row) => row.path.includes(part));
    assert.ok(index >= 0, `не питали ${part}; питали ${asked.map((row) => row.path).join(", ")}`);
    const [request] = asked.splice(index, 1);
    payload instanceof Error ? request.reject(payload) : request.resolve(payload);
    await settle();
    return request;
  };
  const target = (map) => ({ closest: (selector) => map[selector] || null });
  const html = (id) => node(id).innerHTML;
  return { context, node, html, asked, remembered, hooks, session, listeners, answer, target, run: (code) => vm.runInContext(code, context) };
}

const rowOf = (html, key) => html.split(/(?=<(?:article|div class="(?:team-gone|account-assign-row)|label class="account-assign-person))/).find((part) => part.includes(`data-key="${key}"`)) || "";

async function settings() {
  const screen = page("screens/settings.js");
  screen.hooks.open();
  await settle();
  return screen;
}

test("команда чекає лише свій список: політики нових і ємності сторінка не читає", async () => {
  const screen = await settings();
  assert.deepEqual(screen.asked.map((row) => row.path).sort(), ["/api/account/directory", "/api/account/mcp-log", "/api/account/tokens"]);
  await screen.answer("directory", { people: PEOPLE() });
  assert.match(screen.html("teamUserList"), /ira@x\.com/);
  assert.doesNotMatch(read("screens/settings.js"), /new-contact-policy|today\/capacity|data-policy|data-hold|data-capacity/);
});

test("рядок MCP одразу в остаточному вигляді, а ключ нікуди не зберігається", async () => {
  const screen = await settings();
  const before = screen.html("chatgptBody");
  assert.match(before, /value=""/);
  assert.match(before, /data-chatgpt="copy"[^>]* disabled>Копіювати/);
  assert.match(before, /data-chatgpt="rotate"[^>]* disabled/);
  assert.match(before, /chatgpt-hint/);
  await screen.answer("account/tokens", { links: [{ client: "chatgpt", label: "MCP", key: KEY }] });
  const after = screen.html("chatgptBody");
  assert.equal(after.replace(`https://portal.test/mcp?key=${KEY}`, "").replace("—", "Читаю адресу…"), before.replaceAll(" disabled", ""), "змінились лише адреса й кнопки");
  assert.equal(after.split(KEY).length, 2, "ключ лише в полі");
  for (const [, key] of after.matchAll(/data-key="([^"]*)"/g)) assert.doesNotMatch(key, /secret/);
  await screen.answer("directory", { people: PEOPLE() });
  assert.doesNotMatch(JSON.stringify(screen.remembered), /secret/);
});

test("читання адреси, почате до «Нової адреси», не вертає стару", async () => {
  const screen = await settings();
  await screen.answer("account/tokens", { links: [{ client: "chatgpt", label: "MCP", key: "old" }] });
  void screen.run("loadChatgpt()");
  const button = { dataset: { chatgpt: "rotate", client: "chatgpt" } };
  void screen.listeners["chatgptBody:click"]({ target: screen.target({ "[data-chatgpt]": button }) });
  const at = screen.asked.findIndex((row) => row.options.method === "POST");
  screen.asked.splice(at, 1)[0].resolve({ links: [{ client: "chatgpt", label: "MCP", key: "new" }] });
  await settle();
  await screen.answer("account/tokens", { links: [{ client: "chatgpt", label: "MCP", key: "old" }] });
  assert.match(screen.html("chatgptBody"), /key=new/);
  assert.match(screen.html("chatgptBody"), /Нова адреса діє, стара вже ні/);
});

test("роль: результат у рядку людини, порядок рядків той самий; невдача вертає роль", async () => {
  const screen = await settings();
  await screen.answer("directory", { people: PEOPLE() });
  const pick = (email, role) => void screen.listeners["teamUserList:click"]({ target: screen.target({ "[data-row-email]": { dataset: { rowEmail: email } }, "[data-role]": { dataset: { role }, classList: { contains: () => false } } }) });
  pick("ira@x.com", "admin");
  assert.match(rowOf(screen.html("teamUserList"), "ira@x.com"), /Зберігаю…/);
  await screen.answer("account/role", { user: {} });
  assert.match(rowOf(screen.html("teamUserList"), "ira@x.com"), /Роль змінено\.[\s\S]*data-role=admin/);
  assert.doesNotMatch(rowOf(screen.html("teamUserList"), "bob@x.com"), /Роль змінено/);
  const [admin, ira, bob] = PEOPLE();
  await screen.answer("directory", { people: [bob, { ...ira, role: "admin" }, admin] });
  assert.deepEqual([...screen.html("teamUserList").matchAll(/data-key="([^"]+)"/g)].map((match) => match[1]), ["admin@x.com", "ira@x.com", "bob@x.com"]);
  pick("bob@x.com", "admin");
  await screen.answer("account/role", new Error("Не можна"));
  assert.match(rowOf(screen.html("teamUserList"), "bob@x.com"), /is-bad[^>]*>Не можна[\s\S]*data-role=seller/);
});

test("прибраний акаунт лишає на своєму місці рядок, що сталося", async () => {
  const screen = await settings();
  await screen.answer("directory", { people: PEOPLE() });
  void screen.listeners["teamUserList:click"]({ target: screen.target({ "[data-remove-user]": { dataset: { removeUser: "u2", removeEmail: "ira@x.com" } } }) });
  await screen.answer("users/remove", { email: "ira@x.com", crmProfileRemains: true });
  await screen.answer("directory", { people: PEOPLE().filter((person) => person.id !== "u2") });
  assert.deepEqual([...screen.html("teamUserList").matchAll(/data-key="([^"]+)"/g)].map((match) => match[1]), ["admin@x.com", "gone:ira@x.com", "bob@x.com"]);
  assert.match(screen.html("teamUserList"), /Рядок у CRM лишився/);
});

test("інша людина в тій самій вкладці: ні адреси, ні команди, ні журналу, ні набраних паролів", async () => {
  const screen = await settings();
  await screen.answer("account/tokens", { links: [{ client: "chatgpt", label: "MCP", key: KEY }] });
  await screen.answer("directory", { people: PEOPLE() });
  await screen.answer("mcp-log", { entries: [{ at: "2026-12-01T10:00:00Z", email: "ira@x.com", tool: "send_message", text: "таємне", ok: true }] });
  assert.match(screen.html("mcpLogList"), /таємне/);
  screen.run("void loadChatgpt()");
  screen.session.epoch += 1;
  screen.hooks.reset();
  await screen.answer("account/tokens", { links: [{ client: "chatgpt", label: "MCP", key: KEY }] });
  assert.doesNotMatch(screen.html("chatgptBody"), /secret/);
  assert.equal(screen.html("teamUserList") + screen.html("mcpLogList"), "");
  assert.ok(screen.node("accountPasswordForm").resets && screen.node("teamUserForm").resets);
});

test("журнал MCP стоїть після акаунтів і команди", () => {
  assert.match(read("styles/settings.css"), /#mcpLogPanel \{\s*order: 1;/);
});

async function assignments() {
  const screen = page("account-assign.js");
  void screen.context.renderAccountAssignments(ADMIN);
  await screen.answer("assignments", LEADERS());
  const change = (map) => screen.listeners["document:change"]({ target: screen.target(map) });
  return { ...screen, pick: (id, value) => change({ "[data-assign-account]": { dataset: { assignAccount: id }, value } }), type: (id, value) => change({ "[data-team-name]": { dataset: { teamName: id }, value } }) };
}

test("невдале закріплення вертає попередню людину, а помилка стоїть у цьому рядку", async () => {
  const screen = await assignments();
  const other = rowOf(screen.html("accountAssignList"), "account:a2");
  screen.pick("a1", "u3");
  assert.match(rowOf(screen.html("accountAssignList"), "account:a1"), /Зберігаю…[\s\S]*disabled[\s\S]*value="u3" selected/);
  await screen.answer("today/leadgens", new Error("База не відповіла"));
  const row = rowOf(screen.html("accountAssignList"), "account:a1");
  assert.match(row, /is-bad[^>]*>База не відповіла/);
  assert.match(row, /value="u2" selected/);
  assert.doesNotMatch(row, /value="u3" selected|disabled/);
  assert.equal(rowOf(screen.html("accountAssignList"), "account:a2"), other);
});

test("вдале закріплення: рядки не міняються місцями, збій перечитування не вертає старого", async () => {
  const screen = await assignments();
  screen.pick("a1", "");
  const sent = await screen.answer("today/leadgens", {});
  assert.deepEqual(JSON.parse(sent.options.body), { accountId: "a1", userId: "" });
  const reread = screen.asked.find((row) => row.path.includes("assignments"));
  assert.ok(!reread.options.stale, "після зміни збережена відповідь не береться");
  const fresh = LEADERS();
  fresh.accounts[0].leadgenId = "";
  fresh.accounts.reverse();
  await screen.answer("assignments", fresh);
  const list = screen.html("accountAssignList");
  assert.ok(list.indexOf("account:a1") < list.indexOf("account:a2"));
  assert.match(rowOf(list, "account:a1"), /is-free[\s\S]*Збережено\./);
  screen.pick("a2", "u2");
  await screen.answer("today/leadgens", {});
  await screen.answer("assignments", new Error("немає мережі"));
  assert.match(rowOf(screen.html("accountAssignList"), "account:a2"), /Збережено\.[\s\S]*value="u2" selected/);
  assert.match(screen.html("accountAssignNote"), /Не вдалося оновити: немає мережі[\s\S]*data-settings-retry="assign"/);
});

test("ім'я, яке не збереглося, лишається в полі й зберігається з «Повторити»", async () => {
  const screen = await assignments();
  screen.type("u3", "Богдан");
  await screen.answer("team-name", new Error("Збій"));
  assert.match(rowOf(screen.html("accountAssignNames"), "name:u3"), /value="Богдан"[\s\S]*Збій[\s\S]*data-team-name-retry="u3"/);
  screen.listeners["document:click"]({ target: screen.target({ "[data-team-name-retry]": { dataset: { teamNameRetry: "u3" } } }) });
  const sent = await screen.answer("team-name", {});
  assert.deepEqual(JSON.parse(sent.options.body), { userId: "u3", name: "Богдан" });
});

test("продавець акаунтів команди не читає, а перемикач «Мої / Усі» лишився лише в адміна", async () => {
  const screen = page("account-assign.js");
  await screen.context.renderAccountAssignments({ role: "seller" });
  assert.equal(screen.asked.length, 0);
  assert.equal(screen.node("accountAssignPanel").hidden, true);
  screen.context.renderAccountsScope({ role: "seller" });
  assert.equal(screen.node("accountsScope").hidden, true);
  screen.context.renderAccountsScope(ADMIN);
  assert.equal(screen.node("accountsScope").hidden, false);
  assert.match(screen.html("accountsScope"), /data-accounts-scope=all/);
});

test("картка акаунта на «Прогріві»: невдача вертає, хто веде, і каже про це поруч", async () => {
  const screen = page("account-leadgen.js");
  const slot = { dataset: { accountLeadgen: "a1" }, innerHTML: "" };
  screen.context.document.querySelector = () => slot;
  screen.context.document.querySelectorAll = () => [slot];
  void screen.context.fillAccountLeadgen();
  await screen.answer("today/leadgens", { leadgens: { a1: "u2" }, people: LEADERS().people, canEdit: true });
  const change = (value) => void screen.listeners["document:change"]({ target: screen.target({ "[data-account-leadgen-select]": { dataset: { accountLeadgenSelect: "a1" }, value } }) });
  change("u3");
  await settle();
  await screen.answer("today/leadgens", new Error("Збій"));
  assert.match(slot.innerHTML, /value="u2" selected[\s\S]*is-bad[^>]*>Збій/);
  change("u3");
  await settle();
  await screen.answer("today/leadgens", {});
  assert.match(slot.innerHTML, /value="u3" selected[\s\S]*Збережено/);
});
