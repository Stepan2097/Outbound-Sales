import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";

import { handleWarmupApi } from "../warmup/api.mjs";
import { forgetAdoptionFolder } from "../warmup/people.mjs";
import { HOLD_RETRY_MS, NOT_READ, SEND_GAP_MS, asksToStop, prepareReply, queueTimes, repliesOf, sendStop } from "../warmup/outbox.mjs";
import { finishRun, grantLease, leaseAccount, releaseLease, resetScheduler } from "../warmup/scheduler.mjs";
import { SESSION_WINDOW } from "../warmup/schedule.mjs";
import { DEFAULT_STRATEGY } from "../warmup/strategy.mjs";
import { replyDraftStore } from "../warmup/reply-drafts.mjs";

/**
 * Перед самою відправкою людину перевіряють ще раз (таск cb090f7b, Д12 аудиту 22.12): відмовилась чи
 * написала сама, поки повідомлення чекало, то воно не йде. Ті самі маршрути, що їх кличуть сторінка й
 * агент, над заглушкою обох баз; люди вигадані, назовні нічого не йде.
 */

// Хто може писати від імені акаунта (таск 12e044b4): сервер передає це завжди, тест за потреби.
let mayWriteAs = null;
const rows = {};
const refuse = {};
// How many requests the stub was asked, as `METHOD table`.
const hits = {};
let stub;
let previousEnv;
let nextId = 0;
// Чернетки (02.12): той самий стан, що на сервері, але в пам'яті тесту.
let draftState = {};
const replyDrafts = replyDraftStore({ read: () => draftState, write: async (value) => { draftState = value; } });

function columnValue(row, column) {
  if (!column.includes("->>")) return row[column];
  const [outer, key] = column.split("->>");
  const holder = row[outer];
  const value = holder && typeof holder === "object" ? holder[key] : undefined;
  return value === null || value === undefined ? value : String(value);
}

function ilike(value, pattern) {
  if (value === null || value === undefined) return false;
  const like = pattern.replaceAll("*", "%");
  const literal = (char) => char.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
  let source = "";
  for (let at = 0; at < like.length; at += 1) {
    const char = like[at];
    if (char === "\\" && at + 1 < like.length) source += literal(like[++at]);
    else if (char === "%") source += ".*";
    else if (char === "_") source += ".";
    else source += literal(char);
  }
  return new RegExp(`^${source}$`, "is").test(String(value));
}

function listValues(list) {
  const values = [];
  let at = 1;
  while (at < list.length) {
    let value = "";
    if (list[at] === "\"") {
      at += 1;
      while (at < list.length && list[at] !== "\"") {
        if (list[at] === "\\") at += 1;
        value += list[at];
        at += 1;
      }
      at += 1;
    } else {
      while (at < list.length && list[at] !== "," && list[at] !== ")") value += list[at++];
    }
    values.push(value);
    if (list[at] === ")") break;
    at += 1;
  }
  return values;
}

function matches(row, params) {
  for (const [column, expression] of params.entries()) {
    if (["select", "limit", "offset", "order"].includes(column)) continue;
    const value = columnValue(row, column);
    if (expression === "is.null") {
      if (value !== null && value !== undefined) return false;
    } else if (expression === "not.is.null") {
      if (value === null || value === undefined) return false;
    } else if (expression.startsWith("eq.")) {
      if (String(value) !== expression.slice(3)) return false;
    } else if (expression.startsWith("neq.")) {
      if (String(value) === expression.slice(4)) return false;
    } else if (expression.startsWith("ilike.")) {
      if (!ilike(value, expression.slice(6))) return false;
    } else if (expression.startsWith("not.in.(")) {
      if (listValues(expression.slice(7)).includes(String(value))) return false;
    } else if (expression.startsWith("in.(")) {
      if (!listValues(expression.slice(3)).includes(String(value))) return false;
    } else if (expression.startsWith("gt.")) {
      if (value === null || value === undefined || !(String(value) > expression.slice(3))) return false;
    } else if (expression.startsWith("lt.")) {
      if (value === null || value === undefined || !(String(value) < expression.slice(3))) return false;
    } else if (expression.startsWith("gte.")) {
      if (value === null || value === undefined || !(String(value) >= expression.slice(4))) return false;
    }
  }
  return true;
}

function ordered(found, params) {
  const terms = (params.get("order") || "").split(",").filter(Boolean).map((term) => {
    const [column, direction] = term.split(".");
    return { column, sign: direction === "desc" ? -1 : 1 };
  });
  const sorted = found.slice().sort((left, right) => {
    for (const { column, sign } of terms) {
      const a = String(left[column] ?? "");
      const b = String(right[column] ?? "");
      if (a !== b) return a < b ? -sign : sign;
    }
    return 0;
  });
  const offset = Number(params.get("offset")) || 0;
  const limit = params.has("limit") ? Number(params.get("limit")) : Infinity;
  return sorted.slice(offset, offset + limit);
}

async function call({ method, path, body = null }) {
  let captured = null;
  await handleWarmupApi({
    request: { method, headers: {}, auth: { profile: { email: "seller@example.com" } } },
    response: {},
    url: new URL(`http://127.0.0.1${path}`),
    sendJson: (_response, status, payload) => { captured = { status, payload }; },
    readJson: async () => body,
    campaigns: { read: () => [], readTargeting: () => null, write: async () => {}, products: () => [] },
    replyDrafts,
    mayWriteAs
  });
  return captured;
}

test.before(async () => {
  stub = createServer((request, response) => {
    const [route, query] = request.url.split("?");
    const table = route.replace("/rest/v1/", "");
    const params = new URLSearchParams(query || "");
    const found = (rows[table] ?? []).filter((row) => matches(row, params));

    hits[`${request.method} ${table}`] = (hits[`${request.method} ${table}`] || 0) + 1;
    const refused = refuse[table]?.[request.method];
    const answer = (payload, status = 200) => {
      response.writeHead(status, { "Content-Type": "application/json" });
      response.end(JSON.stringify(payload));
    };
    if (refused) {
      request.resume();
      return answer({ message: "the CRM is not answering", code: "57014" }, refused);
    }
    if (request.method === "GET") return answer(ordered(found, params).slice(0, 1000));

    let payload = "";
    request.on("data", (chunk) => { payload += chunk; });
    request.on("end", () => {
      const sent = payload ? JSON.parse(payload) : null;
      if (request.method === "POST") {
        const at = new Date(Date.now() + ++nextId).toISOString();
        const made = (Array.isArray(sent) ? sent : [sent]).map((value) => ({ id: `row-${++nextId}`, created_at: at, ...value }));
        rows[table] = [...(rows[table] ?? []), ...made];
        return answer(made, 201);
      }
      return answer(found.map((row) => Object.assign(row, sent)));
    });
  });
  await new Promise((resolve) => stub.listen(0, "127.0.0.1", resolve));

  previousEnv = {
    url: process.env.ANTY_SUPABASE_URL, key: process.env.ANTY_SERVICE_ROLE_KEY,
    crmUrl: process.env.WARMUP_CRM_SUPABASE_URL, crmKey: process.env.WARMUP_CRM_SERVICE_ROLE_KEY,
    adopt: process.env.INBOX_ADOPT_CONTACTS, folder: process.env.INBOX_CONTACTS_FOLDER, owner: process.env.WARMUP_CRM_LEADS_OWNER_ID
  };
  const address = `http://127.0.0.1:${stub.address().port}`;
  process.env.ANTY_SUPABASE_URL = address;
  process.env.ANTY_SERVICE_ROLE_KEY = "stub-key";
  process.env.WARMUP_CRM_SUPABASE_URL = address;
  process.env.WARMUP_CRM_SERVICE_ROLE_KEY = "stub-key";
});

test.after(async () => {
  const restore = (name, value) => { if (value === undefined) delete process.env[name]; else process.env[name] = value; };
  restore("ANTY_SUPABASE_URL", previousEnv.url);
  restore("ANTY_SERVICE_ROLE_KEY", previousEnv.key);
  restore("WARMUP_CRM_SUPABASE_URL", previousEnv.crmUrl);
  restore("WARMUP_CRM_SERVICE_ROLE_KEY", previousEnv.crmKey);
  restore("INBOX_ADOPT_CONTACTS", previousEnv.adopt);
  restore("INBOX_CONTACTS_FOLDER", previousEnv.folder);
  restore("WARMUP_CRM_LEADS_OWNER_ID", previousEnv.owner);
  await new Promise((resolve) => stub.close(resolve));
});


test.beforeEach(() => {
  draftState = {};
  mayWriteAs = null;
  for (const table of Object.keys(refuse)) delete refuse[table];
  for (const key of Object.keys(hits)) delete hits[key];
  delete process.env.INBOX_REPLIES_PER_DAY;
  forgetAdoptionFolder();
  rows.wl_accounts = [
    { id: "acc-1", label: "Chloe Stewart", login: "chloe@example.com", profile_remote_id: "profile-1", status: "warming", health: "ok" },
    { id: "acc-2", label: "Mary Lindsay", login: "mary@example.com", profile_remote_id: "profile-2", status: "warming", health: "ok" }
  ];
  const started = new Date();
  started.setUTCDate(started.getUTCDate() - 11);
  started.setUTCHours(0, 0, 0, 0);
  rows.wl_runs = ["acc-1", "acc-2"].map((accountId) => ({
    id: `run-${accountId}`, account_id: accountId, state: "running", started_at: started.toISOString(),
    paused_days: 0, paused_until: null, strategy_snapshot: DEFAULT_STRATEGY
  }));
  rows.wl_day_actions = [];
  rows.wl_sessions = [];
  rows.wl_events = [];
  switchCheck("acc-1", true);
  rows.wl_outreach = [];
  rows.contacts = [];
  rows.contact_folders = [];
  rows.activities = [];
});

/** Перемикач перевірки: без події вимкнено, найновіша подія каже. */
const switchCheck = (accountId, enabled) => rows.wl_events.push({ id: `check-${++nextId}`, account_id: accountId, level: "info", type: "send_check.setting",
  message: "", meta: { enabled }, created_at: new Date(Date.now() - 3_600_000 + ++nextId).toISOString() });

const IVAN = { name: "Ivan Petrov", slug: "ivan-petrov", headline: "Head of UA, Pixel Forge" };
const OURS = { externalId: "m-1", direction: "out", body: "Вітаю, Іване! Бачу, ви в Pixel Forge.", sentAt: "2026-09-20T09:00:00.000Z" };
const THEIRS = { externalId: "m-2", direction: "in", body: "Привіт! Розкажіть детальніше.", sentAt: "2026-09-20T11:30:00.000Z" };

const post = (body) => call({ method: "POST", path: "/api/warmup/agent", body });
const ask = (path, body) => call({ method: "POST", path: `/api/warmup/${path}`, body });
const store = (messages, participant = IVAN, threadKey = "t-ivan", accountId = "acc-1") =>
  post({ action: "inbox.thread", accountId, threadKey, participant, messages });
const reply = (text, overrides = {}) => ask("inbox/reply", { accountId: "acc-1", threadKey: "t-ivan", text, ...overrides });
const plan = async (accountId = "acc-1") =>
  (await call({ method: "GET", path: `/api/warmup/agent?accountId=${accountId}` })).payload;
const openThread = async (threadKey = "t-ivan", accountId = "acc-1") =>
  (await call({ method: "GET", path: `/api/warmup/inbox/thread?accountId=${accountId}&threadKey=${threadKey}` })).payload;
const events = (type) => rows.wl_events.filter((row) => row.type === type);

const NOT_NOW = /^не надсилаємо, бо /;
/** Агент щойно прочитав скриньку: так сесія робить перед кожною відправкою. */
const inboxRead = (minutesAgo = 0) => rows.wl_events.push({ id: `read-${++nextId}`, account_id: "acc-1", level: "info", type: "inbox.synced",
  message: "", meta: { threadsSeen: 1 }, created_at: new Date(Date.now() - minutesAgo * 60_000).toISOString() });
const sweep = (level, notes = [], minutesAgo = 0) => rows.wl_events.push({ id: `sweep-${++nextId}`, account_id: "acc-1", level, type: "agent.inbox",
  message: "Inbox sweep", meta: { notes }, created_at: new Date(Date.now() - minutesAgo * 60_000).toISOString() });
const prepare = async (replyId, { read = true } = {}) => {
  if (read) inboxRead();
  return askAgent(replyId);
};
const askAgent = async (replyId) => (await post({ action: "outbox.prepare", accountId: "acc-1", replyId })).payload;
const contact = (status) => { rows.contacts = [{ id: "c-1", name: "Ivan Petrov", linkedin: "https://www.linkedin.com/in/ivan-petrov", lead_status: status, folder_id: null, created_at: "2026-09-01T10:00:00Z" }]; };
const accepted = (status = "accepted") => {
  rows.wl_outreach = [{ id: "o-1", account_id: "acc-1", crm_contact_id: "c-1", person_name: "Ivan Petrov", person_company: "", person_position: "",
    person_linkedin: "https://www.linkedin.com/in/ivan-petrov", person_country: "", status, created_at: "2026-09-15T10:00:00.000Z" }];
};
const sendFirst = (text = "Hi Ivan, thanks for connecting!") => ask("first-messages/send", { outreachId: "o-1", text });
/** Не пішло: дозволу й тексту немає, причина на самому повідомленні й у журналі акаунта, агентові його більше не дають. */
async function stopped(replyId, why) {
  const answer = await prepare(replyId);
  assert.equal(answer.allowed, false);
  assert.equal(answer.reply, null, "тексту агент не отримує");
  assert.equal(answer.stopAll, false, "інші повідомлення акаунта йдуть далі");
  assert.match(answer.reason, NOT_NOW);
  assert.match(answer.reason, why);
  assert.equal(events("outbox.failed").at(-1).meta.reason, answer.reason);
  const journal = (await call({ method: "GET", path: "/api/warmup/events?accountId=acc-1&limit=30" })).payload;
  assert.match(JSON.stringify(journal), /не надсилаємо, бо /, "журнал акаунта каже чому");
  assert.deepEqual((await plan()).outbox.toSend, []);
}

// ── П'ять проб аудиту ─────────────────────────────────────────────────────

test("проба 1: перше повідомлення людині зі статусом «Не актуально» не стає в чергу", async () => {
  contact("not_interested");
  accepted();
  const refused = await sendFirst();
  assert.equal(refused.status, 409);
  assert.match(refused.payload.error, NOT_NOW);
  assert.match(refused.payload.error, /відмовилась/);
  assert.equal(events("outbox.queued").length, 0);
});

test("проба 2: перше повідомлення чекало, людину позначили «Не актуально»: не йде", async () => {
  contact("new");
  accepted();
  const made = (await sendFirst()).payload.reply;
  contact("not_interested");
  await stopped(made.id, /відмовилась/);
});

test("проба 3: перше повідомлення чекало, людина написала сама: не йде, і причину видно в її розмові", async () => {
  contact("new");
  accepted();
  const made = (await sendFirst()).payload.reply;
  await store([THEIRS]);
  await stopped(made.id, /написала сама/);
  const shown = (await openThread()).outbox;
  assert.equal(shown.length, 1);
  assert.equal(shown[0].state, "failed");
  assert.match(shown[0].reason, /написала сама/);
});

test("проба 4: відповідь чекала, людина попросила не писати: не йде", async () => {
  contact("responded");
  await store([OURS, THEIRS]);
  const made = (await reply("Ось приклад")).payload.reply;
  await store([OURS, THEIRS, { externalId: "m-3", direction: "in", body: "Please do not write to me again.", sentAt: new Date().toISOString() }]);
  await stopped(made.id, /попросила більше їй не писати/);
  assert.match((await openThread()).outbox[0].reason, NOT_NOW);
  // І написати знову не можна, доки вона сама не повернеться до розмови.
  assert.equal((await reply("Точно?")).status, 409);
});

test("проба 5: відповідь чекала, статус у CRM став «Не актуально»: не йде", async () => {
  contact("responded");
  await store([OURS, THEIRS]);
  const made = (await reply("Ось приклад")).payload.reply;
  contact("not_interested");
  await stopped(made.id, /відмовилась/);
});

// ── Решта випадків ────────────────────────────────────────────────────────

test("людина відповіла будь-що, поки відповідь чекала: стара не йде, нова після прочитаного йде", async () => {
  contact("responded");
  await store([OURS, THEIRS]);
  const made = (await reply("Ось приклад")).payload.reply;
  await store([OURS, THEIRS, { externalId: "m-3", direction: "in", body: "До речі, ми вже все вирішили.", sentAt: new Date().toISOString() }]);
  await stopped(made.id, /відповіла, поки повідомлення чекало/);
  const again = await reply("Радий чути!");
  assert.equal(again.status, 201);
  assert.equal((await prepare(again.payload.reply.id)).allowed, true);
});

test("людина відповіла іншому нашому акаунту (рядок у CRM): вступне повідомлення не йде", async () => {
  contact("new");
  accepted();
  const made = (await sendFirst()).payload.reply;
  rows.activities.push({ id: "a-1", contact_id: "c-1", type: "linkedin", direction: "incoming", content: "Hello" });
  await stopped(made.id, /написала сама/);
});

test("запрошення відкликано, поки перше повідомлення чекало: не йде", async () => {
  contact("new");
  accepted();
  const made = (await sendFirst()).payload.reply;
  accepted("withdrawn");
  await stopped(made.id, /не у ваших контактах/);
});

test("нічого не змінилось: перше повідомлення й відповідь ідуть, як раніше", async () => {
  contact("in_progress");
  accepted();
  const first = await sendFirst();
  assert.equal(first.status, 201);
  assert.equal((await prepare(first.payload.reply.id)).reply.text, "Hi Ivan, thanks for connecting!");
  rows.wl_events = rows.wl_events.filter((row) => !row.type.startsWith("outbox."));
  rows.wl_outreach = [];
  await store([OURS, THEIRS]);
  const made = await reply("Ось приклад");
  assert.equal(made.status, 201);
  const yes = await prepare(made.payload.reply.id);
  assert.equal(yes.allowed, true);
  assert.equal(yes.reply.text, "Ось приклад");
  assert.equal(events("outbox.failed").length + events("outbox.held").length, 0);
});

test("CRM не відповіла: не йде зараз, чекає з причиною, браузер щоразу не відкривають, а потім іде", async () => {
  contact("responded");
  await store([OURS, THEIRS]);
  const made = (await reply("Ось приклад")).payload.reply;
  refuse.contacts = { GET: 503 };
  const held = await prepare(made.id);
  assert.equal(held.allowed, false);
  assert.equal(held.stopAll, false);
  assert.equal(held.reason, NOT_READ);
  const shown = (await openThread()).outbox[0];
  assert.equal(shown.state, "waiting", "лишилась у черзі");
  assert.equal(shown.reason, NOT_READ);
  const outbox = (await plan()).outbox;
  assert.equal(outbox.waiting, 1);
  assert.deepEqual(outbox.toSend, [], "пів години агентові її не дають");

  delete refuse.contacts;
  events("outbox.held")[0].created_at = new Date(Date.now() - HOLD_RETRY_MS).toISOString();
  assert.equal((await plan()).outbox.toSend.length, 1);
  assert.equal((await prepare(made.id)).allowed, true);
});

test("CRM не відповіла, коли людина тисне «Надіслати»: повідомлення стає в чергу, перевірять перед відправкою", async () => {
  contact("new");
  accepted();
  refuse.contacts = { GET: 503 };
  const made = await sendFirst();
  assert.equal(made.status, 201);
  assert.equal((await prepare(made.payload.reply.id)).reason, NOT_READ);
});

test("без перевірки людини дозволу немає", async () => {
  await store([OURS, THEIRS]);
  const made = (await reply("Ось приклад")).payload.reply;
  assert.equal((await prepareReply("acc-1", made.id, { todayIso: "2026-12-23" })).allowed, false);
});

test("давня історія, дочитана пізніше, не є новою відповіддю; розмова, до якої людина повернулась, відкрита", () => {
  const stored = [
    { direction: "in", storedAt: "2026-12-20T10:00:00Z", sentAt: "2026-12-20T09:00:00Z", sentAtReal: true },
    { direction: "in", storedAt: "2026-12-22T10:00:00Z", sentAt: "2026-11-01T09:00:00Z", sentAtReal: true }
  ];
  const queued = { kind: "reply", queuedAt: "2026-12-21T10:00:00Z" };
  assert.equal(sendStop(queued, { stored }), null);
  // Без справжнього часу: безпечніше вважати новою.
  assert.match(sendStop(queued, { stored: [stored[0], { ...stored[1], sentAtReal: false }] }), NOT_NOW);
  const said = (...lines) => ({ messages: lines.map(([direction, body]) => ({ direction, body })) });
  assert.match(sendStop({ kind: "reply" }, said(["in", "Don't message me"], ["in", "Thanks"], ["out", "Ok"])), NOT_NOW);
  assert.equal(sendStop({ kind: "reply" }, said(["in", "Don't message me"], ["out", "Ok"], ["in", "Actually, tell me more"])), null);
});

test("пряме прохання не писати впізнається, звичайні слова ні", () => {
  for (const text of ["please do not write to me", "Stop messaging me", "Don’t contact us again", "Unsubscribe", "Не пишіть мені більше", "Больше не пишите", "Не турбуйте, будь ласка"]) {
    assert.equal(asksToStop(text), true, text);
  }
  for (const text of ["Not interested right now", "Why don't we talk Thursday?", "Please write to me", "We stop ads in January", "Не пишіть на пошту, краще тут", "Don't write to my email, use LinkedIn", "I don't text much, call me", "Напишіть мені завтра", ""]) {
    assert.equal(asksToStop(text), false, text);
  }
});

// ── Те, чого портал ще не знає (правка судді, коло 1) ─────────────────────

test("сесія, якій є що надіслати, спершу читає скриньку; коли надсилати нічого, як раніше", async () => {
  contact("responded");
  await store([OURS, THEIRS]);
  inboxRead(60);
  const before = await plan();
  assert.equal(before.inbox.due, false, "сьогодні вже прочитано");
  await reply("Ось приклад");
  const after = await plan();
  assert.equal(after.outbox.toSend.length, 1);
  assert.equal(after.inbox.due, true);
});

test("«не пишіть мені» написано в LinkedIn, портал про це не знав: читання в тій самій сесії зупиняє повідомлення", async () => {
  contact("responded");
  await store([OURS, THEIRS]);
  const made = (await reply("Ось приклад")).payload.reply;
  // Без читання дозволу немає, навіть якщо в базі все добре.
  assert.equal((await prepare(made.id, { read: false })).reason, NOT_READ);
  rows.wl_events = rows.wl_events.filter((row) => row.type !== "outbox.held");
  assert.equal((await plan()).inbox.due, true);
  // Агент робить те, що йому дано: читає скриньку, тоді питає дозвіл.
  await store([OURS, THEIRS, { externalId: "m-3", direction: "in", body: "Не пишіть мені більше", sentAt: new Date().toISOString() }]);
  await post({ action: "inbox.done", accountId: "acc-1", threadsSeen: 1 });
  const answer = await prepare(made.id, { read: false });
  assert.equal(answer.allowed, false);
  assert.match(answer.reason, /попросила більше їй не писати/);
});

test("скриньку прочитати не вдалось: позначка є, а дозволу немає, і наступне читання починається з останнього справжнього", async () => {
  contact("responded");
  await store([OURS, THEIRS]);
  const made = (await reply("Ось приклад")).payload.reply;
  inboxRead(300);
  // Одноразове дочитування за 14 днів (таск 3a50f445) цей акаунт уже пройшов.
  rows.wl_events.push({ id: "caught-up", account_id: "acc-1", level: "info", type: "inbox.catchup", message: "", meta: {}, created_at: new Date(Date.now() - 86_400_000).toISOString() });
  const good = events("inbox.synced")[0].created_at;
  sweep("warn");
  inboxRead();
  assert.equal((await plan()).inbox.lastSyncedAt, good);
  assert.equal((await prepare(made.id, { read: false })).reason, NOT_READ);
});

test("читання дві години тому не рахується; збій після доброго читання теж", async () => {
  contact("responded");
  await store([OURS, THEIRS]);
  const made = (await reply("Ось приклад")).payload.reply;
  inboxRead(120);
  assert.equal((await prepare(made.id, { read: false })).reason, NOT_READ);
  inboxRead(15);
  assert.equal((await prepare(made.id, { read: false })).allowed, true);
  sweep("warn");
  assert.equal((await prepare(made.id, { read: false })).reason, NOT_READ);
});

test("саме ця розмова не відкрилась: її повідомлення чекає, інші йдуть", async () => {
  contact("responded");
  const made = [];
  for (const [key, person] of [["t-ivan", IVAN], ["t-olha", { name: "Olha Demo", slug: "olha-demo", headline: "" }]]) {
    await store([{ ...OURS, externalId: `${key}-1` }, { ...THEIRS, externalId: `${key}-2` }], person, key);
    made.push((await reply("Ось приклад", { threadKey: key })).payload.reply.id);
  }
  inboxRead();
  rows.wl_events.push({ id: "missed", account_id: "acc-1", level: "info", type: "agent.inbox", message: "Inbox sweep",
    meta: { notes: ["t-ivan: розмова не відкрилась (by link)"] }, created_at: new Date(Date.now() + 1000).toISOString() });
  assert.equal((await prepare(made[0], { read: false })).reason, NOT_READ);
  assert.equal((await prepare(made[1], { read: false })).allowed, true);
});

test("читання попередньої сесії не рахується, навіть якщо було кілька хвилин тому", async () => {
  contact("responded");
  await store([OURS, THEIRS]);
  const made = (await reply("Ось приклад")).payload.reply;
  inboxRead(5);
  const lease = grantLease({ id: "acc-1", label: "Demo" }, Date.now() - 60_000, { urgent: true });
  try {
    assert.equal((await prepare(made.id, { read: false })).reason, NOT_READ);
    inboxRead();
    assert.equal((await prepare(made.id, { read: false })).allowed, true);
  } finally { releaseLease("acc-1", lease.leaseId); }
});

// ── Перемикач для кожного акаунта (Марко 24.12: «Додати перемикач, почати з одного») ──

test("без перемикача перевірки немає: повідомлення йде, як раніше, і скриньку заради нього не читають", async () => {
  rows.wl_events = [];
  contact("responded");
  await store([OURS, { ...THEIRS, body: "Please stop messaging me" }]);
  const made = (await reply("Піде")).payload.reply;
  const before = await plan();
  const answer = await askAgent(made.id);
  assert.equal(answer.allowed, true);
  assert.equal(answer.reply.text, "Піде");
  assert.equal(events("outbox.held").length, 0);
  switchCheck("acc-2", true);
  assert.equal((await plan()).inbox.due, before.inbox.due, "перемикач іншого акаунта цього не чіпає");
  assert.equal((await askAgent(made.id)).allowed, true);
});

test("увімкнули в порталі: наступна відправка вже перевіряється; вимкнули: ні", async () => {
  rows.wl_events = [];
  contact("responded");
  await store([OURS, { ...THEIRS, body: "Please stop messaging me" }]);
  const made = (await reply("Чекає")).payload.reply;
  assert.equal((await ask("accounts/send-check", { accountId: "acc-1", enabled: true })).status, 200);
  assert.match((await prepare(made.id)).reason, /попросила більше їй не писати/);
  const next = await reply("Ще одна");
  assert.equal(next.status, 409, "у чергу теж не стає");
  await ask("accounts/send-check", { accountId: "acc-1", enabled: false });
  const free = (await reply("Ще одна")).payload.reply;
  assert.equal((await askAgent(free.id)).allowed, true);
  assert.equal((await ask("accounts/send-check", { accountId: "acc-1" })).status, 400);
  mayWriteAs = () => false;
  assert.equal((await ask("accounts/send-check", { accountId: "acc-1", enabled: true })).status, 403, "чужий акаунт не перемикають");
});

// ── Один стоп на всі канали (таск 37e029cb) ───────────────────────────────

const moved = (status) => {
  contact(status);
  rows.contact_status_history = [{ id: "h-1", contact_id: "c-1", new_status: status, changed_at: new Date(Date.now() + 60_000).toISOString() }];
};

test("37e029cb: «Не ICP» і «Дзвінок» спиняють повідомлення в черзі так само, як «Не актуально»", async () => {
  for (const [status, why] of [["not_icp", /не наш клієнт/], ["booked_call", /дзвінок/]]) {
    rows.wl_events = [];
    rows.activities = [];
    contact("new");
    accepted();
    const asked = await sendFirst();
    assert.equal(asked.status, 201, asked.payload.error);
    const made = asked.payload.reply;
    moved(status);
    await stopped(made.id, why);
    rows.wl_events = [];
    assert.equal((await sendFirst()).status, 409, `${status}: вступне не стає в чергу`);

    rows.wl_events = [];
    rows.wl_outreach = [];
    contact("responded");
    await store([OURS, THEIRS]);
    const answer = (await reply("Ось приклад")).payload.reply;
    moved(status);
    await stopped(answer.id, why);
  }
});

test("37e029cb: дзвінок уже призначено, людина пише в живій розмові: відповідь іде", async () => {
  contact("booked_call");
  rows.contact_status_history = [{ id: "h-1", contact_id: "c-1", new_status: "booked_call", changed_at: "2026-09-01T10:00:00Z" }];
  await store([OURS, THEIRS]);
  const made = await reply("До зустрічі в четвер!");
  assert.equal(made.status, 201);
  assert.equal((await prepare(made.payload.reply.id)).allowed, true);
});

test("37e029cb: стоп зняли: повідомлення знову можна поставити, і воно йде", async () => {
  contact("not_icp");
  accepted();
  assert.equal((await sendFirst()).status, 409);
  contact("new");
  const made = await sendFirst();
  assert.equal(made.status, 201);
  assert.equal((await prepare(made.payload.reply.id)).allowed, true);
});

test("37e029cb: перевірку перед відправкою вимкнено, а стоп за статусом CRM однаково діє; CRM мовчить: чекає", async () => {
  switchCheck("acc-1", false);
  for (const status of ["not_interested", "not_icp", "booked_call"]) {
    rows.wl_events = rows.wl_events.filter((row) => row.type === "send_check.setting");
    rows.activities = [];
    contact("new");
    accepted();
    const first = (await sendFirst()).payload.reply;
    moved(status);
    const answer = await askAgent(first.id);
    assert.equal(answer.allowed, false, status);
    assert.match(answer.reason, NOT_NOW);
    assert.equal((await sendFirst("Another hello")).status, 409, `${status}: у чергу не стає`);
  }
  rows.wl_events = rows.wl_events.filter((row) => row.type === "send_check.setting");
  rows.wl_outreach = [];
  contact("responded");
  await store([OURS, THEIRS]);
  const made = (await reply("Піде")).payload.reply;
  refuse.contacts = { GET: 503 };
  const held = await askAgent(made.id);
  assert.equal(held.allowed, false);
  assert.equal(held.reason, NOT_READ);
  delete refuse.contacts;
  assert.equal((await askAgent(made.id)).allowed, true, "прочиталось: іде, скриньку для цього не читали");
});

// ── Довга черга (таск fdabe6af) ───────────────────────────────────────────

const LINES = Array.from({ length: 12 }, (_, at) => `Повідомлення ${at + 1}`);
const MIN = 60_000;
/** Годинник у руках тесту: 28.12.2026, задана година за місцевим часом. База й сервер ходять за ним. */
const clockAt = (context, hour) => {
  resetScheduler();
  context.mock.timers.enable({ apis: ["Date"], now: new Date(2026, 11, 28, hour, 0, 0).getTime() });
  rows.wl_events = [];
  switchCheck("acc-1", true);
  return { pass: (ms) => context.mock.timers.setTime(Date.now() + ms), read: Date.now() };
};
/** Дванадцятеро вигаданих людей, кожен зі своєю розмовою. */
async function twelve() {
  const made = [];
  for (const [at, text] of LINES.entries()) {
    const thread = `t-${at}`;
    await store([{ ...OURS, externalId: `o-${at}` }, { ...THEIRS, externalId: `i-${at}` }], { name: `Лід Номер${at}`, slug: `lead-${at}` }, thread);
    const answer = await reply(text, { threadKey: thread });
    assert.equal(answer.status, 201, answer.payload.error);
    made.push(answer.payload);
  }
  return made;
}
/** Робітник і агент разом: взяв акаунт, прочитав скриньку, спитав дозвіл, надіслав, віддав акаунт. */
async function session(sent, { crash = null, accountId = "acc-1" } = {}) {
  const lease = await leaseAccount({ accountId, now: new Date() });
  if (!lease.ok) return false;
  const work = await plan(accountId);
  if (work.inbox.due) inboxRead();
  for (const item of work.outbox.toSend) {
    const answer = (await post({ action: "outbox.prepare", accountId, replyId: item.id })).payload;
    if (!answer.allowed) continue;
    sent.push({ text: answer.reply.text, at: Date.now() });
    if (crash) { resetScheduler(); return true; }
    assert.equal((await post({ action: "outbox.sent", accountId, replyId: item.id })).payload.success, true);
  }
  await finishRun({ account: rows.wl_accounts.find((row) => row.id === accountId), run: null, leaseId: lease.lease.leaseId, ok: true });
  return true;
}

test("fdabe6af: 12 повідомлень підряд приймаються, у кожного місце й час; ідуть по порядку, з паузою, за день не більше ліміту", async (context) => {
  const clock = clockAt(context, 10);
  const made = await twelve();
  assert.deepEqual(made.map((row) => row.queue.place), LINES.map((_, at) => at + 1));
  const times = made.map((row) => Date.parse(row.queue.at));
  assert.ok(times.every((at, index) => !index || at - times[index - 1] >= SEND_GAP_MS), "час росте не менш як на паузу");
  assert.equal(new Date(times[9]).getDate(), 28);
  assert.equal(new Date(times[10]).getDate(), 29, "понад денний ліміт: завтра");
  assert.equal(new Date(times[10]).getHours(), SESSION_WINDOW.startHour, "зранку, а не вночі");

  const open = await openThread("t-4");
  assert.equal(open.outbox[0].queue.place, 5, "місце видно в розмові");
  assert.equal(open.reply.queue.place, 13, "і для того, що поставили б зараз");

  const sent = [];
  // Дві доби по дві хвилини, і сервер «перезапускають» після кожної сесії: пауза однак тримається.
  for (let at = 0; at < 720; at += 1) {
    if (await session(sent)) resetScheduler();
    clock.pass(2 * MIN);
  }
  assert.deepEqual(sent.map((row) => row.text), LINES, "усі, по порядку, кожне раз");
  assert.ok(sent.every((row, index) => !index || row.at - sent[index - 1].at >= SEND_GAP_MS));
  assert.equal(sent.filter((row) => new Date(row.at).getDate() === 28).length, 10);
  assert.equal(new Date(sent[10].at).getHours(), SESSION_WINDOW.startHour);
  assert.ok(Math.abs(sent[9].at - times[9]) < 60 * MIN, "обіцяний час близький до справжнього");
});

test("fdabe6af: сесія впала після відправки: повідомлення не йде вдруге, решта йде; впала до неї: не зникає", async (context) => {
  const clock = clockAt(context, 10);
  await twelve();
  const sent = [];
  await session(sent, { crash: true });
  assert.equal(sent.length, 1);
  clock.pass(6 * MIN);
  await session(sent);
  assert.equal(sent.length, 1, "акаунт ще міг набирати: чекаємо");
  // Наступна сесія спершу читає скриньку й бачить у розмові свої ж слова.
  await store([{ externalId: "sent-0", direction: "out", body: LINES[0], sentAt: new Date(sent[0].at).toISOString() }], { name: "Лід Номер0", slug: "lead-0" }, "t-0");
  clock.pass(6 * MIN);
  await session(sent);
  assert.equal((await repliesOf("acc-1"))[0].state, "sent", "знайдено в розмові");
  clock.pass(6 * MIN);
  await session(sent, { crash: true });
  assert.deepEqual(sent.map((row) => row.text), LINES.slice(0, 2));
  // Друга сесія впала, а слів у розмові немає: повідомлення лишилось у черзі й іде знову.
  clock.pass(12 * MIN);
  await session(sent);
  assert.equal(sent.at(-1).text, LINES[1]);
  assert.equal((await repliesOf("acc-1")).filter((row) => row.state === "waiting").length, 10);
});

test("fdabe6af: людина відповіла чи відмовилась, поки чекала: не йде, навіть коли перемикач потім вимкнули; наступні йдуть", async (context) => {
  const clock = clockAt(context, 10);
  await twelve();
  clock.pass(MIN);
  switchCheck("acc-1", false);
  rows.wl_events.at(-1).created_at = new Date().toISOString();
  await store([{ externalId: "late-0", direction: "in", body: "Дякую, поговорімо", sentAt: new Date().toISOString() }], { name: "Лід Номер0", slug: "lead-0" }, "t-0");
  await store([{ externalId: "late-1", direction: "in", body: "Please stop messaging me", sentAt: new Date().toISOString() }], { name: "Лід Номер1", slug: "lead-1" }, "t-1");
  const sent = [];
  for (let at = 0; at < 10; at += 1) { await session(sent); clock.pass(4 * MIN); }
  assert.equal(sent[0].text, LINES[2]);
  const [first, second] = await repliesOf("acc-1");
  assert.match(first.reason, /людина відповіла/);
  assert.match(second.reason, /попросила більше їй не писати/);
});

test("fdabe6af: подвійне натискання не дає другого, скасоване звільняє місце, інший акаунт шле як раніше", async (context) => {
  const clock = clockAt(context, 10);
  const made = await twelve();
  const again = await reply(LINES[3], { threadKey: "t-3" });
  assert.equal(again.payload.duplicate, true);
  assert.equal(again.payload.queue.place, 4);
  assert.equal(events("outbox.queued").length, 12);
  await ask("inbox/reply/cancel", { accountId: "acc-1", replyId: made[0].reply.id });
  assert.equal((await openThread("t-3")).outbox[0].queue.place, 3);

  // Другий акаунт без перевірки: п'ять у черзі, три за сесію, без місця в черзі.
  await store([OURS, THEIRS], IVAN, "t-ivan", "acc-2");
  for (let at = 0; at < 5; at += 1) {
    const answer = await reply(`Інше ${at}`, { accountId: "acc-2" });
    assert.equal(answer.status, 201);
    assert.equal(answer.payload.queue, null);
  }
  const over = await reply("Інше 6", { accountId: "acc-2" });
  assert.equal(over.status, 429);
  assert.match(over.payload.error, /перевірку людини перед відправкою/);
  const sent = [];
  await session(sent, { accountId: "acc-2" });
  assert.equal(sent.length, 3);
  clock.pass(MIN);
  await session(sent);
  assert.equal(sent.at(-1).text, LINES[1], "черга першого акаунта не чекає на другий");
});

test("fdabe6af: черга не встигне за три доби: кажемо, коли ставлять", async (context) => {
  clockAt(context, 10);
  process.env.INBOX_REPLIES_PER_DAY = "2";
  await store([OURS, THEIRS]);
  let refused = null;
  let taken = 0;
  while (!refused && taken < 20) {
    const answer = await reply(`Довга ${taken}`);
    if (answer.status === 201) { taken += 1; assert.equal(answer.payload.queue.late, false); } else refused = answer;
  }
  assert.equal(taken, 8, "два на день: сьогодні й три наступні");
  assert.equal(refused.status, 429);
  assert.match(refused.payload.error, /понад три доби/);
});

test("fdabe6af: погоджене ввечері йде ввечері, а те, що перейшло на інший день, не йде вночі", () => {
  const evening = new Date(2026, 11, 28, 21, 0, 0).getTime();
  const row = (id, queuedMs) => ({ id, state: "waiting", queuedAt: new Date(queuedMs).toISOString() });
  const today = queueTimes([row("a", evening)], { nowMs: evening }).get("a");
  assert.ok(Date.parse(today.at) - evening < 10 * MIN);
  const night = new Date(2026, 11, 29, 3, 0, 0).getTime();
  assert.equal(new Date(queueTimes([row("a", evening)], { nowMs: night }).get("a").at).getHours(), SESSION_WINDOW.startHour);
});
