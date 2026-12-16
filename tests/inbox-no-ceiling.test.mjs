import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";

import { EVENT_PAGE, PAGE_WAVE, listThreads, readAllRows, syncSummary } from "../warmup/inbox.mjs";
import { forgetAdoptionFolder } from "../warmup/people.mjs";
import { handleTodayApi, reconcilePings, setLeadgenStore, todayList, unlinkedThreads } from "../triage/today.mjs";

/**
 * Розмови й позначки без стелі (таск bed7dfa3, аудит А2, А3, А6).
 *
 * До 04.12 список розмов будувався з останніх 4 000 подій, а позначки прочитання,
 * синхронізації й прив'язки читались одним запитом, який база обрізає до тисячі рядків.
 * Заглушка тут поводиться, як база на проді: віддає не більше 1 000 рядків за запит,
 * зважає на зсув, ліміт і порядок. Обидві бази (прогрів і CRM) грає вона одна.
 */

const SERVER_MAX_ROWS = 1000;
const rows = {};
const asked = [];
let stub;
let previousEnv;
let nextId = 0;

function columnValue(row, column) {
  if (!column.includes("->>")) return row[column];
  const [outer, key] = column.split("->>");
  const holder = row[outer];
  const value = holder && typeof holder === "object" ? holder[key] : undefined;
  return value === null || value === undefined ? value : String(value);
}

function ilike(value, pattern) {
  if (value === null || value === undefined) return false;
  const source = pattern.split("*").map((part) => part.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")).join(".*");
  return new RegExp(`^${source}$`, "is").test(String(value));
}

function matches(row, params) {
  for (const [column, expression] of params.entries()) {
    if (["select", "limit", "offset", "order"].includes(column)) continue;
    const value = columnValue(row, column);
    if (expression === "is.null") {
      if (value !== null && value !== undefined) return false;
    } else if (expression.startsWith("eq.")) {
      if (String(value) !== expression.slice(3)) return false;
    } else if (expression.startsWith("ilike.")) {
      if (!ilike(value, expression.slice(6))) return false;
    } else if (expression.startsWith("in.(")) {
      if (!expression.slice(4, -1).split(",").map((item) => item.replace(/^"|"$/g, "")).includes(String(value))) return false;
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
  const limit = Math.min(params.has("limit") ? Number(params.get("limit")) : Infinity, SERVER_MAX_ROWS);
  return sorted.slice(offset, offset + limit);
}

test.before(async () => {
  stub = createServer((request, response) => {
    const [route, query] = request.url.split("?");
    const table = route.replace("/rest/v1/", "");
    const params = new URLSearchParams(query || "");
    const found = (rows[table] ?? []).filter((row) => matches(row, params));
    asked.push({ method: request.method, table, type: params.get("type") || "", offset: Number(params.get("offset")) || 0 });
    const answer = (payload, status = 200) => {
      response.writeHead(status, { "Content-Type": "application/json" });
      response.end(JSON.stringify(payload));
    };
    if (request.method === "GET") return answer(ordered(found, params));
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
  previousEnv = { ...process.env };
  const address = `http://127.0.0.1:${stub.address().port}`;
  Object.assign(process.env, {
    ANTY_SUPABASE_URL: address, ANTY_SERVICE_ROLE_KEY: "stub", WARMUP_CRM_SUPABASE_URL: address, WARMUP_CRM_SERVICE_ROLE_KEY: "stub"
  });
});

test.after(async () => {
  for (const name of ["ANTY_SUPABASE_URL", "ANTY_SERVICE_ROLE_KEY", "WARMUP_CRM_SUPABASE_URL", "WARMUP_CRM_SERVICE_ROLE_KEY"]) {
    if (previousEnv[name] === undefined) delete process.env[name];
    else process.env[name] = previousEnv[name];
  }
  await new Promise((resolve) => stub.close(resolve));
});

test.beforeEach(() => {
  for (const table of Object.keys(rows)) delete rows[table];
  asked.length = 0;
  forgetAdoptionFolder();
  setLeadgenStore({ read: () => ({}), write: async () => {} });
  rows.wl_accounts = [{ id: "acc-1", label: "Chloe Stewart", status: "warming", health: "ok" }];
  rows.wl_events = [];
  rows.wl_outreach = [];
  rows.contacts = [];
  rows.tasks = [];
  rows.activities = [];
  rows.contact_folders = [];
  rows.profiles = [{ id: "u-bohdan", email: "bohdan@example.com", role: "user" }, { id: "u-other", email: "other@example.com", role: "user" }];
});

// Час події за її номером: що більший номер, то новіша. Крок у хвилину, щоб порядок був однозначний.
// Відносно «зараз», а не 01.12: пінги «Відповісти» беруть лише свіжі розмови, і з 16.12 фіксована дата
// випала з вікна, тести стали червоними й автодеплой зупинився (таск f61f7f8b).
const BASE = Date.now() - 60 * 60_000;
const at = (index, total) => new Date(BASE - (total - index) * 60_000).toISOString();

function messageEvent({ id, accountId = "acc-1", threadKey, direction = "in", body = "hi", createdAt, crmContactId = null, participant = { name: "Lead", slug: "lead" } }) {
  return {
    id, account_id: accountId, type: direction === "in" ? "message.in" : "message.out", created_at: createdAt,
    meta: { threadKey, externalId: id, direction, body, sentAt: createdAt, sentAtIso: true, participant, ...(crmContactId ? { crmContactId } : {}) }
  };
}

// ── readAllRows: чиста логіка сторінок ─────────────────────────────────────

function fakeTable(total, { ignoreOffset = false, ignoreLimit = false, grows = false } = {}) {
  const all = Array.from({ length: total }, (_, index) => ({ id: `r-${index}` }));
  const offsets = [];
  const build = () => {
    const query = {
      from: 0, size: Infinity,
      offset(value) { query.from = value; return query; },
      limit(value) { query.size = value; return query; },
      async rows() {
        offsets.push(query.from);
        // «grows»: між першою сторінкою й рештою зверху з'явився новий рядок, усе зсунулось на один.
        const table = grows && query.from > 0 ? [{ id: "r-new" }, ...all] : all;
        const from = ignoreOffset ? 0 : query.from;
        return table.slice(from, ignoreLimit ? undefined : from + Math.min(query.size, SERVER_MAX_ROWS));
      }
    };
    return query;
  };
  return { build, offsets, all };
}

test("readAllRows: читає все, скільки б рядків не було, і зберігає порядок", async () => {
  for (const total of [0, 1, EVENT_PAGE - 1, EVENT_PAGE, EVENT_PAGE + 1, 1500, 5418, EVENT_PAGE * (PAGE_WAVE + 1), 12_345]) {
    const table = fakeTable(total);
    const found = await readAllRows(table.build);
    assert.equal(found.length, total, `з ${total} рядків прочитано ${found.length}`);
    assert.deepEqual(found.map((row) => row.id), table.all.map((row) => row.id), `порядок для ${total} рядків`);
  }
});

test("readAllRows: коротка перша сторінка є одним запитом; довгі читання йдуть хвилями поруч", async () => {
  const short = fakeTable(120);
  await readAllRows(short.build);
  assert.deepEqual(short.offsets, [0], "маленька таблиця не має коштувати зайвих запитів");

  const long = fakeTable(5418);
  await readAllRows(long.build);
  // 5 418 рядків: перша сторінка, далі дві хвилі по PAGE_WAVE сторінок.
  assert.equal(long.offsets.length, 1 + PAGE_WAVE * 2);
  assert.deepEqual(long.offsets.slice(0, 3), [0, EVENT_PAGE, EVENT_PAGE * 2]);
});

test("readAllRows: рядок, що з'явився під час читання, не дублює й не губить сусідів", async () => {
  const table = fakeTable(2300, { grows: true });
  const found = await readAllRows(table.build);
  const ids = found.map((row) => row.id);
  assert.equal(new Set(ids).size, ids.length, "той самий рядок прийшов двічі");
  for (const row of table.all) assert.ok(ids.includes(row.id), `загублено ${row.id}`);
});

test("readAllRows: база, що не зважає на ліміт чи зсув, не зациклює читання", async () => {
  const noLimit = fakeTable(3000, { ignoreLimit: true });
  assert.equal((await readAllRows(noLimit.build)).length, 3000);
  assert.deepEqual(noLimit.offsets, [0], "усе прийшло першим запитом");

  const noOffset = fakeTable(3000, { ignoreOffset: true });
  const found = await readAllRows(noOffset.build);
  assert.equal(found.length, EVENT_PAGE, "та сама сторінка на кожен зсув: читання зупиняється");
  assert.equal(noOffset.offsets.length, 1 + PAGE_WAVE);
});

// ── список розмов ──────────────────────────────────────────────────────────

test("список розмов: 4 600 подій, жодна розмова не зникає; найстаріша з останнім словом ліда має пінг «Відповісти»", async () => {
  const total = 4600;
  // Найстаріша подія: лід написав і йому не відповіли. За старою стелею 4 000 подій її не видно.
  rows.wl_events.push(messageEvent({ id: "m-0", threadKey: "t-old", direction: "in", body: "Are you still there?", createdAt: at(0, total), crmContactId: "c-old", participant: { name: "Old Lead", slug: "old-lead" } }));
  // Решта: наші повідомлення в 300 розмовах на трьох акаунтах.
  rows.wl_accounts.push({ id: "acc-2", label: "Second" }, { id: "acc-3", label: "Third" });
  for (let index = 1; index < total; index += 1) {
    rows.wl_events.push(messageEvent({
      id: `m-${index}`, accountId: `acc-${(index % 3) + 1}`, threadKey: `t-${index % 300}`, direction: "out", body: `follow-up ${index}`,
      createdAt: at(index, total), participant: { name: `Person ${index % 300}`, slug: `person-${index % 300}` }
    }));
  }
  rows.contacts.push({ id: "c-old", name: "Old Lead", position: "CMO", company: "Old Casino", owner_id: "u-bohdan" });

  const threads = await listThreads();
  const inEvents = new Set(rows.wl_events.map((event) => `${event.account_id}|${event.meta.threadKey}`));
  assert.equal(threads.length, inEvents.size, "розмов у списку стільки ж, скільки в подіях");
  const old = threads.find((thread) => thread.threadKey === "t-old");
  assert.ok(old, "розмова за межею 4 000 подій є у списку");
  assert.equal(old.lastMessage.direction, "in");
  assert.equal(old.crmContactId, "c-old");
  assert.equal(threads.reduce((sum, thread) => sum + thread.messageCount, 0), total, "жодне повідомлення не загублено й не подвоєно");
  assert.ok(asked.some((hit) => hit.table === "wl_events" && hit.type.includes("message.in") && hit.offset >= 4000), "події за межею 4 000 не читались");

  await reconcilePings();
  const ping = rows.tasks.find((task) => task.contact_id === "c-old" && !task.completed);
  assert.ok(ping, "у старої розмови немає пінга");
  assert.equal(ping.title, "Відповісти: Old Lead");
  const list = await todayList({ viewerId: "u-bohdan" });
  assert.ok(list.blocks.replies.some((item) => item.contactId === "c-old" && item.threadKey === "t-old"), "пінга немає у «Відповідях»");
});

test("позначки: 1 500 прив'язок до контактів прочитано всі 1 500, прочитання теж", async () => {
  const total = 1500;
  for (let index = 0; index < total; index += 1) {
    const createdAt = at(index, total);
    rows.wl_events.push(messageEvent({ id: `m-${index}`, threadKey: `t-${index}`, direction: "in", createdAt, participant: { name: `Person ${index}`, slug: `person-${index}` } }));
    rows.wl_events.push({ id: `k-${index}`, account_id: "acc-1", type: "inbox.contact", created_at: createdAt, meta: { threadKey: `t-${index}`, crmContactId: `c-${index}` } });
    rows.wl_events.push({ id: `r-${index}`, account_id: "acc-1", type: "inbox.read", created_at: new Date(Date.parse(createdAt) + 1000).toISOString(), meta: { threadKey: `t-${index}` } });
  }
  const threads = await listThreads();
  assert.equal(threads.length, total);
  assert.equal(threads.filter((thread) => thread.crmContactId).length, total, "частина розмов відв'язалась від контактів");
  // Найстаріші прив'язки лежать за першою тисячею рядків: саме їх губило одне читання.
  assert.equal(threads.find((thread) => thread.threadKey === "t-0")?.crmContactId, "c-0");
  assert.equal(threads.filter((thread) => thread.unread).length, 0, "позначки прочитання за тисячею не враховано");
});

test("синхронізація: акаунт, що давно не читав вхідні, показує свій час, а не «ніколи»", async () => {
  rows.wl_accounts.push({ id: "acc-idle", label: "Idle" });
  rows.wl_events.push({ id: "s-idle", account_id: "acc-idle", type: "inbox.synced", created_at: "2026-10-01T08:00:00.000Z", meta: {} });
  for (let index = 0; index < 1100; index += 1) {
    rows.wl_events.push({ id: `s-${index}`, account_id: "acc-1", type: "inbox.synced", created_at: at(index, 1100), meta: {} });
  }
  const summary = await syncSummary(["acc-1", "acc-idle", "acc-never"]);
  assert.equal(summary.accountsSynced, 2);
  assert.equal(summary.byAccount["acc-idle"], "2026-10-01T08:00:00.000Z");
  assert.equal(summary.byAccount["acc-1"], at(1099, 1100));
  assert.equal("acc-never" in summary.byAccount, false);
  const syncReads = asked.filter((hit) => hit.table === "wl_events" && hit.type === "eq.inbox.synced");
  assert.ok(syncReads.length <= 3, `позначки синхронізації прочитано ${syncReads.length} запитами: усі 1 100 читати не треба`);
});

// ── розмови без контакту CRM ───────────────────────────────────────────────

test("unlinkedThreads: лише розмови без контакту з останнім словом ліда, новіші перші", () => {
  const thread = (overrides) => ({
    accountId: "acc-1", threadKey: "t", crmContactId: null, participant: { name: "Ivan Petrenko", slug: null, headline: "CMO" },
    lastMessage: { direction: "in", body: "Hello", at: "2026-11-01T10:00:00.000Z" }, lastStoredAt: "2026-11-01T10:00:00.000Z", ...overrides
  });
  const list = unlinkedThreads([
    thread({ threadKey: "t-old" }),
    thread({ threadKey: "t-linked", crmContactId: "c-1" }),
    thread({ threadKey: "t-ours", lastMessage: { direction: "out", body: "Hi", at: "2026-11-20T10:00:00.000Z" } }),
    thread({ threadKey: "t-new", participant: { name: "Olena K", slug: "olena-k", headline: "" }, lastMessage: { direction: "in", body: "x".repeat(400), at: "2026-11-25T10:00:00.000Z" } })
  ], new Map([["acc-1", "Chloe Stewart"]]));
  assert.deepEqual(list.map((row) => row.threadKey), ["t-new", "t-old"]);
  assert.deepEqual(list.map((row) => row.hasProfile), [true, false], "посилання на профіль є лише в першої");
  assert.equal(list[0].preview.length, 200);
  assert.equal(list[0].accountName, "Chloe Stewart");
});

async function tie(body, viewer) {
  let captured = null;
  await handleTodayApi({
    request: { method: "POST", headers: {} }, response: {}, url: new URL("http://127.0.0.1/api/today/tie"),
    sendJson: (_response, status, payload) => { captured = { status, payload }; },
    readJson: async () => body, viewer, writer: {}
  });
  return captured;
}

test("черга: розмова без контакту CRM з останнім словом ліда видна з пропозицією прив'язати; після прив'язки стає пінгом «Відповісти»", async () => {
  setLeadgenStore({ read: () => ({ "acc-1": "u-bohdan", "acc-2": "u-other" }), write: async () => {} });
  rows.wl_accounts.push({ id: "acc-2", label: "Second" });
  rows.wl_events.push(
    messageEvent({ id: "m-1", threadKey: "t-nolink", direction: "in", body: "Send me the deck", createdAt: at(1, 10), participant: { name: "Ivan Petrenko", headline: "Head of UA" } }),
    messageEvent({ id: "m-2", threadKey: "t-link", direction: "in", body: "Interested", createdAt: at(2, 10), participant: { name: "Olena Koval", slug: "olena-koval" } }),
    messageEvent({ id: "m-3", accountId: "acc-2", threadKey: "t-other", direction: "in", body: "Hi", createdAt: at(3, 10), participant: { name: "Petro S" } }),
    messageEvent({ id: "m-4", threadKey: "t-ours", direction: "out", body: "Hello", createdAt: at(4, 10), participant: { name: "Quiet One" } })
  );
  rows.contacts.push({ id: "c-olena", name: "Olena Koval", linkedin: "https://www.linkedin.com/in/olena-koval", owner_id: "u-bohdan", created_at: "2026-09-01T00:00:00Z" });
  const BOHDAN = { id: "u-bohdan", role: "seller", email: "bohdan@example.com" };

  // Черга показує останню звірку (до хвилини давності): звіряємо, як це робить сервер раз на дві хвилини.
  await reconcilePings();
  // Лідген бачить розмови без контакту на своїх акаунтах, адмін в «Усі» бачить усі.
  let list = await todayList({ viewerId: "u-bohdan" });
  assert.deepEqual(list.unlinked.map((row) => row.threadKey), ["t-link", "t-nolink"]);
  assert.equal(list.blocks.replies.length, 0, "пінга в розмови без контакту ще немає");
  assert.deepEqual((await todayList({ viewerId: "u-admin", scope: "all" })).unlinked.map((row) => row.threadKey), ["t-other", "t-link", "t-nolink"]);
  assert.deepEqual((await todayList({ viewerId: "u-admin" })).unlinked, [], "чужі акаунти в «Мої» не потрапляють");

  // Чужий акаунт прив'язати не можна.
  assert.equal((await tie({ accountId: "acc-1", threadKey: "t-nolink", link: "https://www.linkedin.com/in/ivan-petrenko" }, { id: "u-other", role: "seller" })).status, 403);
  // Посилання на профіль у розмові немає: сервер просить його.
  const asks = await tie({ accountId: "acc-1", threadKey: "t-nolink" }, BOHDAN);
  assert.equal(asks.status, 400);
  assert.equal(asks.payload.needsLink, true);
  // Сторінка компанії профілем людини не є.
  assert.equal((await tie({ accountId: "acc-1", threadKey: "t-nolink", link: "https://www.linkedin.com/company/acme" }, BOHDAN)).status, 400);
  assert.equal(rows.contacts.length, 1, "відмова не створює контакт");

  // З посиланням: контакт створено, розмову прив'язано, переписку перенесено в хронологію.
  const made = await tie({ accountId: "acc-1", threadKey: "t-nolink", link: "https://www.linkedin.com/in/ivan-petrenko/" }, BOHDAN);
  assert.equal(made.status, 200);
  assert.equal(made.payload.created, true);
  const contact = rows.contacts.find((row) => row.id === made.payload.contactId);
  assert.equal(contact.name, "Ivan Petrenko");
  assert.match(contact.linkedin, /linkedin\.com\/in\/ivan-petrenko$/);
  assert.ok(rows.wl_events.some((event) => event.type === "inbox.contact" && event.meta.threadKey === "t-nolink" && event.meta.crmContactId === contact.id));
  assert.ok(rows.activities.some((row) => row.contact_id === contact.id && row.direction === "incoming" && row.content.includes("Send me the deck")));

  // Посилання в розмові є, людина вже в CRM: один натиск, нового контакту немає.
  const linked = await tie({ accountId: "acc-1", threadKey: "t-link" }, BOHDAN);
  assert.equal(linked.status, 200);
  assert.equal(linked.payload.created, false);
  assert.equal(linked.payload.contactId, "c-olena");
  assert.equal(rows.contacts.length, 2);

  // Обидві розмови тепер у «Відповідях», блок без контакту порожній.
  list = await todayList({ viewerId: "u-bohdan" });
  assert.deepEqual(list.unlinked, []);
  assert.deepEqual(list.blocks.replies.map((item) => item.contactId).sort(), ["c-olena", contact.id].sort());
  assert.ok(list.blocks.replies.every((item) => item.reason === "reply"));

  // Повторна прив'язка нічого не подвоює.
  const again = await tie({ accountId: "acc-1", threadKey: "t-nolink", link: "https://www.linkedin.com/in/ivan-petrenko/" }, BOHDAN);
  assert.equal(again.status, 200);
  assert.equal(rows.contacts.length, 2);
  assert.equal(rows.wl_events.filter((event) => event.type === "inbox.contact" && event.meta.threadKey === "t-nolink").length, 1);
});
