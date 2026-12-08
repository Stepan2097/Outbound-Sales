import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";

import { reconcilePings, setLeadgenStore, setManualPing, todayItem, todayList } from "../triage/today.mjs";
import { addWorkingDays, dayIn, taskMarks, workday } from "../triage/pings.mjs";

// «Сьогодні» і пінги в CRM (етап 1/6, таск 5f5343cb) — через звірку, на заглушці,
// що грає обидві бази: прогрів (wl_*) і CRM (contacts, tasks, profiles).

const rows = {};
let stub;
let previousEnv;
let nextId = 0;

function columnValue(row, column) {
  if (!column.includes("->>")) return row[column];
  const [outer, key] = column.split("->>");
  const value = row[outer]?.[key];
  return value === null || value === undefined ? value : String(value);
}

function listValues(list) {
  return list.replace(/^\(|\)$/g, "").split(",").map((value) => value.replace(/^"|"$/g, ""));
}

function matches(row, params) {
  for (const [column, expression] of params.entries()) {
    if (["select", "limit", "offset", "order"].includes(column)) continue;
    const value = columnValue(row, column);
    if (expression.startsWith("eq.") && String(value) !== expression.slice(3)) return false;
    if (expression.startsWith("in.(") && !listValues(expression.slice(3)).includes(String(value))) return false;
    if (expression.startsWith("gte.") && !(String(value) >= expression.slice(4))) return false;
    if (expression.startsWith("ilike.")) {
      const pattern = new RegExp(`^${expression.slice(6).split("*").map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`, "is");
      if (!pattern.test(String(value ?? ""))) return false;
    }
  }
  return true;
}

function ordered(found, params) {
  const [column, direction] = (params.get("order") || "").split(".");
  const sorted = column ? found.slice().sort((a, b) => String(a[column] ?? "").localeCompare(String(b[column] ?? "")) * (direction === "desc" ? -1 : 1)) : found;
  return sorted.slice(0, params.has("limit") ? Number(params.get("limit")) : Infinity);
}

test.before(async () => {
  stub = createServer((request, response) => {
    const [route, query] = request.url.split("?");
    const table = route.replace("/rest/v1/", "");
    const params = new URLSearchParams(query || "");
    const found = (rows[table] ?? []).filter((row) => matches(row, params));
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

const ago = (minutes) => new Date(Date.now() - minutes * 60_000).toISOString();
const BOHDAN = { id: "u-bohdan", role: "seller" };

function message(direction, body, minutesAgo, contactId = "c1", threadKey = "t1") {
  return {
    id: `m-${++nextId}`, account_id: "acc-1", type: direction === "in" ? "message.in" : "message.out", created_at: ago(minutesAgo),
    meta: { threadKey, crmContactId: contactId, body, sentAt: ago(minutesAgo + 1), participant: { name: "Lead One", slug: "lead-one" } }
  };
}

const outboxQueued = (body, minutesAgo) => ({
  id: `q-${++nextId}`, account_id: "acc-1", type: "outbox.queued", created_at: ago(minutesAgo), meta: { threadKey: "t1", body, participantName: "Lead One" }
});

const tasksOf = (contactId) => (rows.tasks || []).filter((row) => row.contact_id === contactId);
const openOf = (contactId) => tasksOf(contactId).filter((row) => !row.completed);

test.beforeEach(() => {
  for (const table of Object.keys(rows)) delete rows[table];
  rows.wl_accounts = [{ id: "acc-1", label: "Chloe Stewart", login: "chloe@example.com", status: "warming", health: "ok" }];
  rows.wl_events = [message("in", "Hi, tell me more", 60)];
  rows.wl_outreach = [];
  rows.contacts = [
    { id: "c1", name: "Lead One", position: "Head of UA", company: "Casino One", owner_id: "u-bohdan" },
    { id: "c2", name: "Lead Two", position: "CMO", company: "Casino Two", owner_id: null }
  ];
  rows.profiles = [{ id: "u-bohdan", email: "bohdan@example.com", role: "user" }, { id: "u-admin", email: "admin@example.com", role: "admin" }];
  rows.tasks = [];
});

test("лід відповів → у CRM задача «Відповісти» на власника контакту, і він першим у «Відповідях»", async () => {
  await reconcilePings();
  const [ping] = openOf("c1");
  assert.ok(ping, "задача створена");
  assert.equal(ping.queue, "Outbound");
  assert.equal(ping.assigned_to, "u-bohdan");
  assert.equal(ping.title, "Відповісти: Lead One");
  assert.equal(dayIn(ping.due_date), dayIn(new Date()));
  assert.match(taskMarks(ping).key, /^reply:c1:/);
  assert.doesNotMatch(ping.description, /⟦ob:/, "опис у CRM — без службового рядка");

  const list = await todayList({ viewerId: "u-bohdan" });
  assert.equal(list.blocks.replies[0]?.contactId, "c1");
  assert.equal(list.blocks.replies[0].accountName, "chloe@example.com");
  assert.equal(list.newContactsAllowed, false, "поки є відповіді — нових контактів немає");

  const detail = await todayItem({ pingId: ping.id, viewer: BOHDAN });
  assert.deepEqual(detail.messages.map((entry) => entry.body), ["Hi, tell me more"]);

  await reconcilePings();
  assert.equal(tasksOf("c1").length, 1, "повторна звірка не дублює задачу");
});

test("відповідь поставлена в чергу → пінг закрито, новий «Нагадати» на +2 робочі дні (перший крок з 20.10); скасували → «Відповісти» повертається", async () => {
  await reconcilePings();
  const [reply] = openOf("c1");

  const queued = outboxQueued("Sure — what GEO do you run?", 5);
  rows.wl_events.push(queued);
  await reconcilePings();
  assert.equal(rows.tasks.find((row) => row.id === reply.id).completed, true, "пінг відповіді закрито");
  const [silent] = openOf("c1");
  assert.equal(silent.title, "Нагадати: Lead One");
  assert.equal(dayIn(silent.due_date), addWorkingDays(dayIn(new Date()), 2));
  const list = await todayList({ viewerId: "u-bohdan" });
  assert.equal(list.blocks.replies.length, 0);
  assert.equal(list.later[0]?.contactId, "c1", "наступний пінг — далі за планом");

  rows.wl_events.push({ id: `x-${++nextId}`, account_id: "acc-1", type: "outbox.cancelled", created_at: ago(1), meta: { replyId: queued.id } });
  await reconcilePings();
  const open = openOf("c1");
  assert.deepEqual(open.map((row) => row.id), [reply.id], "та сама задача «Відповісти» відкрита знову, «Нагадати» закрито");
});

test("стара задача з ключем лише в описі: заміна й повторне відкриття переносять ключ у ping_key, дублів немає", async () => {
  await reconcilePings();
  const [reply] = openOf("c1");
  const key = reply.ping_key;
  // Так задачу записував код до 16.10: ключ — рядком в описі, колонки порожні.
  Object.assign(rows.tasks.find((row) => row.id === reply.id), { ping_key: null, ping_superseded: null, description: `${reply.description}\n⟦ob:${key}⟧` });

  const queued = outboxQueued("Sure — what GEO do you run?", 5);
  rows.wl_events.push(queued);
  await reconcilePings();
  const closed = rows.tasks.find((row) => row.id === reply.id);
  assert.equal(closed.completed, true);
  assert.equal(closed.ping_superseded, true);
  assert.equal(closed.ping_key, key, "ключ перейшов з опису в колонку");
  assert.doesNotMatch(closed.description, /⟦ob:/);

  rows.wl_events.push({ id: `x-${++nextId}`, account_id: "acc-1", type: "outbox.cancelled", created_at: ago(1), meta: { replyId: queued.id } });
  await reconcilePings();
  const open = openOf("c1");
  assert.deepEqual(open.map((row) => row.id), [reply.id], "відкрита знову та сама задача, нової не створено");
  assert.equal(open[0].ping_key, key);
  assert.equal(open[0].ping_superseded, false);
  await reconcilePings();
  assert.equal(openOf("c1").length, 1, "повторна звірка не дублює");
});

test("людина перенесла пінг на завтра — звірка дату не чіпає; чужий лідген перенести не може", async () => {
  await reconcilePings();
  const [ping] = openOf("c1");
  await assert.rejects(setManualPing({ pingId: ping.id, when: "+1", viewer: { id: "u-other", role: "seller" } }), /іншого лідгена/);
  const result = await setManualPing({ pingId: ping.id, when: "+1", viewer: BOHDAN });
  await reconcilePings();
  assert.equal(dayIn(rows.tasks.find((row) => row.id === ping.id).due_date), result.dueDay);
  assert.equal(openOf("c1").length, 1);
  const list = await todayList({ viewerId: "u-bohdan" });
  assert.equal(list.blocks.replies.length, 0, "перенесена відповідь — на свій день");
  assert.equal(list.newContactsAllowed, true, "відповідей і прострочених немає — нові контакти можна");
});

test("прийняв запит і ми мовчимо → «Перше повідомлення»; контакт без власника — на того, хто веде більшість", async () => {
  rows.wl_outreach = [{ id: "o2", account_id: "acc-1", crm_contact_id: "c2", person_name: "Lead Two", status: "accepted", created_at: ago(3000) }];
  rows.wl_events.push({ id: `a-${++nextId}`, account_id: "acc-1", type: "invite.accepted", created_at: ago(120), meta: { outreachId: "o2", crmContactId: "c2" } });
  await reconcilePings();
  const [first] = openOf("c2");
  assert.equal(first.title, "Перше повідомлення: Lead Two");
  assert.equal(first.assigned_to, "u-bohdan");
  const list = await todayList({ viewerId: "u-bohdan" });
  assert.equal(list.blocks.first[0]?.contactId, "c2");
});

test("п'ять наших повідомлень поспіль без відповіді → пінг закрито, нового немає (власник 20.10; було три)", async () => {
  rows.wl_events = [message("in", "ok", 600), message("out", "one", 500), message("out", "two", 400), message("out", "three", 350), message("out", "four", 320)];
  await reconcilePings();
  assert.equal(openOf("c1")[0]?.title, "Нагадати: Lead One", "після четвертого — ще нагадати");
  rows.wl_events.push(message("out", "five", 300));
  await reconcilePings();
  assert.equal(openOf("c1").length, 0);
});

test("адміністратор бачить усі пінги, продавець — свої", async () => {
  await reconcilePings();
  assert.equal((await todayList({ viewerId: "u-admin" })).blocks.replies.length, 0);
  assert.equal((await todayList({ viewerId: "u-admin", scope: "all" })).blocks.replies.length, 1);
});

test("акаунт веде лідген → пінги його діалогів у нього, і вже відкриті переходять за позначкою", async () => {
  let leadgens = {};
  setLeadgenStore({ read: () => leadgens, write: async (value) => { leadgens = value; } });
  try {
    await reconcilePings();
    assert.equal(openOf("c1")[0].assigned_to, "u-bohdan", "без позначки — власник контакту");
    leadgens = { "acc-1": "u-leadgen" };
    await reconcilePings();
    assert.equal(openOf("c1")[0].assigned_to, "u-leadgen", "відкритий пінг перейшов за позначкою");
    rows.wl_events.push(outboxQueued("Sure", 1));
    await reconcilePings();
    assert.equal(openOf("c1")[0].assigned_to, "u-leadgen", "новий пінг — одразу лідгенові акаунта");
  } finally {
    setLeadgenStore({ read: () => ({}), write: async () => {} });
  }
});

import { acceptOpenDialogs, openDialogs } from "../triage/open-dialogs.mjs";

test("відкриті діалоги з 01.08: пропозиції → прийняти пачкою → 0 без пінга; повторне прийняття не дублює", async () => {
  rows.contacts.push({ id: "c9", name: "Old Lead", company: "OldBet", lead_status: "responded", owner_id: "u-stepan" });
  rows.activities = [
    { id: "a1", contact_id: "c9", created_at: "2026-09-10T10:00:00Z", direction: "outgoing", content: "LinkedIn · Ми написали з акаунта chloe · …\nHi" },
    { id: "a2", contact_id: "c9", created_at: "2026-09-11T10:00:00Z", direction: "outgoing", content: "LinkedIn · Відповідь на акаунт chloe · …\nInteresting, send details" }
  ];
  rows.contact_status_history = [];
  const before = await openDialogs({ today: dayIn(new Date()) });
  assert.deepEqual(before.items.map((item) => item.contactId), ["c9"]);
  assert.equal(before.items[0].reason, "reply");
  const items = before.items.map(({ contactId, reason, due, why }) => ({ contactId, reason, due, why }));
  assert.deepEqual(await acceptOpenDialogs({ items, assignee: "u-bohdan" }), { created: 1, skipped: 0 });
  const [ping] = openOf("c9");
  assert.equal(ping.title, "Відповісти: Old Lead");
  assert.equal(ping.assigned_to, "u-bohdan");
  assert.equal((await openDialogs({ today: dayIn(new Date()) })).items.length, 0, "жодного відкритого діалогу без пінга");
  assert.deepEqual(await acceptOpenDialogs({ items, assignee: "u-bohdan" }), { created: 0, skipped: 1 });
  assert.equal(tasksOf("c9").length, 1);
  const list = await todayList({ viewerId: "u-bohdan" });
  // У вихідний імпорт ставить пінг на найближчий робочий день — тоді він «Далі за планом» (тест падав у суботу 17.10).
  const imported = [...list.blocks.replies, ...list.later].find((item) => item.contactId === "c9");
  assert.ok(imported, "імпортована відповідь — у «Сьогодні»");
  assert.equal(imported.reason, "reply");
});

test("перенесене «Перше повідомлення» стає ручним пінгом: на свій день — «На сьогодні», після — «Перші повідомлення» (розмови ще немає — не прострочення, Марко 29.10)", async () => {
  rows.wl_events = [];
  rows.contacts.find((row) => row.id === "c2").owner_id = "u-bohdan";
  rows.wl_outreach = [{ id: "o2", account_id: "acc-1", crm_contact_id: "c2", person_name: "Lead Two", status: "accepted", created_at: ago(3000) }];
  rows.wl_events.push({ id: `a-${++nextId}`, account_id: "acc-1", type: "invite.accepted", created_at: ago(120), meta: { outreachId: "o2", crmContactId: "c2" } });
  await reconcilePings();
  const [first] = openOf("c2");
  await setManualPing({ pingId: first.id, when: "+0", viewer: BOHDAN });
  await reconcilePings();
  assert.equal(openOf("c2").length, 1, "звірка не ставить другий пінг поряд з перенесеним");
  let list = await todayList({ viewerId: "u-bohdan" });
  assert.equal(list.blocks.today[0]?.contactId, "c2", "на свій день — «На сьогодні»");
  assert.equal(list.blocks.today[0].reasonTitle, "Перше повідомлення");
  rows.tasks.find((row) => row.id === first.id).due_date = ago(60 * 48);
  list = await todayList({ viewerId: "u-bohdan" });
  assert.equal(list.blocks.overdue.length, 0, "без жодного повідомлення — не «Прострочені»");
  assert.equal(list.blocks.first[0]?.contactId, "c2", "після дати — у «Перших повідомленнях»");
  assert.equal(list.newContactsAllowed, true, "контакт без розмови не стримує нові контакти");
});

import { setLeadCampaignStore } from "../triage/lead-campaigns.mjs";

// Кампанія лідгена — за папкою CRM (WorkSpace, «варіант А», 16.10), не за автозапитами прогріву.
test("кампанія: нагадування за її кроками; після останнього кроку й тиші — статус CRM «Не відповідає»; лід відповів — гілка зупиняється", async () => {
  setLeadCampaignStore({ read: () => [{ id: "camp-1", name: "SiGMA", folderIds: ["f-1"], state: "active", silentSteps: [1] }], write: async () => {} });
  try {
    rows.contact_folder_memberships = [{ contact_id: "c1", folder_id: "f-1" }];
    rows.contacts.find((row) => row.id === "c1").lead_status = "in_progress";
    rows.wl_events = [
      message("out", "first", 60 * 24 * 6)
    ];
    await reconcilePings();
    const [ping] = openOf("c1");
    assert.equal(ping.title, "Нагадати: Lead One");
    // Крок минув — вирівнювання за ємністю (таск cdfe0440) ставить прострочений «мовчить» на сьогодні.
    const step = addWorkingDays(dayIn(new Date(Date.now() - 6 * 86400000 - 60000)), 1);
    assert.equal(dayIn(ping.due_date), step < dayIn(new Date()) ? workday(dayIn(new Date())) : step, "крок кампанії — 1 робочий день");

    rows.wl_events.push(message("out", "follow-up", 60 * 24 * 5));
    await reconcilePings();
    assert.equal(openOf("c1").length, 0, "кроки скінчились — пінгу немає");
    assert.equal(rows.contacts.find((row) => row.id === "c1").lead_status, "no_response", "тиша після останнього кроку — «Не відповідає»");

    rows.contacts.find((row) => row.id === "c1").lead_status = "in_progress";
    rows.wl_events.push(message("in", "Sorry for the delay — tell me more", 10));
    await reconcilePings();
    assert.equal(openOf("c1")[0]?.title, "Відповісти: Lead One", "відповів — «Відповісти», нагадувань більше немає");
    assert.equal(rows.contacts.find((row) => row.id === "c1").lead_status, "responded", "лід відповів — статус CRM «Відповів» (Марко 17.10)");
    const list = await todayList({ viewerId: "u-bohdan" });
    assert.equal(list.blocks.replies[0]?.campaign?.name, "SiGMA", "у «Сьогодні» видно кампанію людини");
  } finally {
    setLeadCampaignStore({ read: () => [], write: async () => {} });
  }
});

test("перепризначений після бану: пінг лишається, на картці «перепризначено з X на Y», відповісти зі старого акаунта не пропонується", async () => {
  await reconcilePings();
  const [ping] = openOf("c1");
  rows.wl_accounts.push({ id: "acc-2", label: "Mary", login: "mary@example.com", status: "warming", health: "ok" });
  rows.wl_events.push({ id: `rs-${++nextId}`, account_id: "acc-2", type: "invite.reassigned", created_at: ago(1), meta: { reason: "account_blocked", crmContactId: "c1", fromAccountId: "acc-1", fromAccount: "chloe@example.com", toAccount: "mary@example.com", accountId: "acc-2" } });
  await reconcilePings();
  assert.deepEqual(openOf("c1").map((row) => row.id), [ping.id], "пінг той самий, не закритий і не задубльований");
  const detail = await todayItem({ pingId: ping.id, viewer: BOHDAN });
  assert.equal(detail.item.channel, "moved");
  assert.deepEqual(detail.item.reassigned && [detail.item.reassigned.from, detail.item.reassigned.to], ["chloe@example.com", "mary@example.com"]);
  assert.deepEqual(detail.messages.map((message) => message.body), ["Hi, tell me more"], "переписка лишається історією");
  assert.notEqual(detail.item.block, "replies", "відповісти зі старого акаунта нема куди — пінг за датою");
});

import { setContactStatus } from "../triage/today.mjs";

test("статус із «Сьогодні» — у CRM: вихід закриває пінги й ставить причину; «Дзвінок» — одна угода з міткою Outbound; пінг, закритий у CRM, зникає з «Сьогодні»", async () => {
  rows.deals = [];
  rows.deal_contacts = [];
  await reconcilePings();
  const [ping] = openOf("c1");
  assert.equal(ping.origin, "outbound", "пінг у CRM — з міткою джерела");

  const call = await setContactStatus({ contactId: "c1", status: "booked_call", viewer: BOHDAN });
  assert.equal(rows.contacts.find((row) => row.id === "c1").lead_status, "booked_call");
  assert.ok(call.dealId);
  assert.equal(rows.deals[0].origin, "outbound");
  assert.deepEqual(rows.deal_contacts.map((row) => row.contact_id), ["c1"]);
  await setContactStatus({ contactId: "c1", status: "booked_call", viewer: BOHDAN });
  assert.equal(rows.deals.length, 1, "друга угода не створюється");

  await assert.rejects(setContactStatus({ contactId: "c1", status: "not_interested", exitReason: "other", viewer: { id: "u-other", role: "seller" } }), /іншого лідгена/);
  const out = await setContactStatus({ contactId: "c1", status: "not_interested", exitReason: "traffic_only", viewer: BOHDAN });
  assert.equal(out.closedPings, 1);
  const contact = rows.contacts.find((row) => row.id === "c1");
  assert.deepEqual([contact.lead_status, contact.exit_reason], ["not_interested", "traffic_only"]);
  assert.equal(openOf("c1").length, 0);

  // Закрито в самій CRM — у «Сьогодні» зникає (Outbound читає задачі CRM наживо).
  rows.contacts.find((row) => row.id === "c1").lead_status = "in_progress";
  rows.wl_events.push(message("in", "Actually, let's talk", 1));
  await reconcilePings();
  const [fresh] = openOf("c1");
  assert.ok((await todayList({ viewerId: "u-bohdan" })).blocks.replies.some((item) => item.pingId === fresh.id));
  fresh.completed = true;
  assert.equal((await todayList({ viewerId: "u-bohdan" })).blocks.replies.some((item) => item.pingId === fresh.id), false);
});

test("звірка: лід відповів — «Новий» стає «Відповів» одним записом; «Дзвінок» лишається", async () => {
  rows.contacts.find((row) => row.id === "c1").lead_status = "new";
  rows.contacts.push({ id: "c3", name: "Lead Three", company: "Casino Three", owner_id: "u-bohdan", lead_status: "booked_call" });
  rows.wl_events.push(message("in", "Sounds good", 30, "c3", "t3"));
  await reconcilePings();
  assert.equal(rows.contacts.find((row) => row.id === "c1").lead_status, "responded");
  assert.equal(rows.contacts.find((row) => row.id === "c3").lead_status, "booked_call", "людський статус не чіпається");
  const statusBefore = rows.contacts.find((row) => row.id === "c1").lead_status;
  await reconcilePings();
  assert.equal(rows.contacts.find((row) => row.id === "c1").lead_status, statusBefore, "повторна звірка нічого не змінює");
});

test("відмова — статус «Не актуально» і людина в папці CRM «Не актуально», у своїх папках лишається (власник 20.10)", async () => {
  const { forgetNotRelevantFolder } = await import("../triage/today.mjs");
  forgetNotRelevantFolder();
  rows.contact_folders = [];
  rows.contact_folder_memberships = [{ contact_id: "c1", folder_id: "f-work" }];
  await reconcilePings();
  const out = await setContactStatus({ contactId: "c1", status: "not_interested", exitReason: "other", viewer: BOHDAN });
  const folder = rows.contact_folders.find((row) => row.name === "Не актуально");
  assert.ok(folder, "папку створено");
  assert.equal(out.folderId, folder.id);
  assert.deepEqual(rows.contact_folder_memberships.map((row) => [row.contact_id, row.folder_id]).sort(), [["c1", "f-work"], ["c1", folder.id]].sort());
  const { LEAD_STATUSES } = await import("../triage/statuses.mjs");
  assert.equal(LEAD_STATUSES.find(([key]) => key === "not_interested")[1], "Не актуально");
  // Друга відмова — та сама папка, без другої.
  await setContactStatus({ contactId: "c2", status: "not_interested", exitReason: "other", viewer: { id: "u-admin", role: "admin" } });
  assert.equal(rows.contact_folders.filter((row) => row.name === "Не актуально").length, 1);
});

test("«Невдалий час» — замість нагадувань один пінг «Повернутись» через місяць від дня статусу; написав сам — «Відповісти» (власник 20.10)", async () => {
  rows.wl_events = [message("out", "Hi Lead", 60 * 24 * 3)];
  const contact = rows.contacts.find((row) => row.id === "c1");
  contact.lead_status = "bad_timing";
  const since = new Date(Date.now() - 2 * 86400000).toISOString();
  rows.contact_status_history = [{ id: "h1", contact_id: "c1", old_status: "responded", new_status: "bad_timing", changed_at: since }];
  await reconcilePings();
  const [later] = openOf("c1");
  assert.equal(later.title, "Повернутись: Lead One");
  assert.equal(dayIn(later.due_date), dayIn(new Date(Date.parse(`${dayIn(since)}T12:00:00Z`) + 30 * 86400000).toISOString()));
  assert.match(taskMarks(later).key, /^later:c1:/);

  rows.wl_events.push(message("in", "Ok, now is a good time", 1));
  await reconcilePings();
  const [reply] = openOf("c1");
  assert.equal(reply.title, "Відповісти: Lead One", "людина написала після статусу — відповісти їй");
});

test("написав прямо в LinkedIn, не через платформу: агент прочитав наше повідомлення — «Відповісти» закрито, далі «Нагадати» (таск a18af9d6)", async () => {
  await reconcilePings();
  const [reply] = openOf("c1");
  assert.equal(reply.title, "Відповісти: Lead One");
  // Нічого не ставилось у чергу платформи — лише повідомлення, яке агент прочитав у розмові.
  rows.wl_events.push(message("out", "Sure, here is what we do", 5));
  await reconcilePings();
  assert.equal(rows.tasks.find((row) => row.id === reply.id).completed, true, "завдання закрито за фактом нашого повідомлення");
  const [next] = openOf("c1");
  assert.equal(next.title, "Нагадати: Lead One");
});

test("власник контакта переходить до лідгена акаунта, лише якщо він за замовчуванням або порожній (таск 9cb73a5f)", async () => {
  const { ownerHandover } = await import("../triage/today.mjs");
  assert.equal(ownerHandover({ owner_id: "stepan" }, "bogdan", "stepan"), "bogdan", "імпорт на Степана — до Богдана");
  assert.equal(ownerHandover({ owner_id: null }, "bogdan", "stepan"), "bogdan", "без власника — до Богдана");
  assert.equal(ownerHandover({ owner_id: "lilia" }, "bogdan", "stepan"), null, "контакт іншої людини не чіпаємо");
  assert.equal(ownerHandover({ owner_id: "bogdan" }, "bogdan", "stepan"), null);
  assert.equal(ownerHandover({ owner_id: "stepan" }, null, "stepan"), null, "акаунт без лідгена — як було");
  assert.equal(ownerHandover({ owner_id: "stepan" }, "bogdan", ""), null, "власника за замовчуванням не задано — не вгадуємо");
});

test("переклад чернетки українською: той самий текст до моделі вдруге не йде; без моделі — чесне 503 (таск 532076ec)", async () => {
  const { translateDraft } = await import("../triage/today.mjs");
  let calls = 0;
  const writer = { translate: async (text) => { calls += 1; return `UA: ${text}`; } };
  const first = await translateDraft({ text: "Hi Lynn, quick question", writer });
  const again = await translateDraft({ text: "  Hi Lynn, quick question ", writer });
  assert.equal(first.text, "UA: Hi Lynn, quick question");
  assert.equal(again.cached, true);
  assert.equal(calls, 1);
  await assert.rejects(translateDraft({ text: "Another text", writer: {} }), (error) => error.statusCode === 503);
  await assert.rejects(translateDraft({ text: "   ", writer }), (error) => error.statusCode === 400);
});

test("суддя 23.10 (таск e06c67c1): статус з Outbound підписано в історії CRM людиною — тригер CRM для сервісного ключа пише changed_by = NULL", async () => {
  const { signStatusChange } = await import("../triage/today.mjs");
  const now = new Date().toISOString();
  rows.contact_status_history = [
    { id: "h-new", contact_id: "c1", old_status: "responded", new_status: "qualified", changed_by: null, changed_at: now },
    { id: "h-crm", contact_id: "c1", old_status: "new", new_status: "qualified", changed_by: "u-crm-user", changed_at: now },
    { id: "h-old", contact_id: "c1", old_status: "new", new_status: "qualified", changed_by: null, changed_at: "2026-01-01T00:00:00.000Z" }
  ];
  const signed = await signStatusChange({ contactId: "c1", status: "qualified", viewer: BOHDAN, since: new Date(Date.now() - 60000).toISOString() });
  assert.equal(signed, 1);
  const by = Object.fromEntries(rows.contact_status_history.map((row) => [row.id, row.changed_by]));
  assert.deepEqual(by, { "h-new": BOHDAN.id, "h-crm": "u-crm-user", "h-old": null }, "лише щойно вписаний і непідписаний рядок");
  assert.equal(await signStatusChange({ contactId: "c1", status: "qualified", viewer: {}, since: now }), 0, "без людини — нічого");
});

// Таск cdfe0440: денна ємність, без вихідних, «Не лід» з підставою, системні відправники.
import { markNotLead, setCapacityStore } from "../triage/today.mjs";

test("звірка тримає денну ємність лідгена й не лишає пінгів на вихідні, крім відповіді ліда; шапка бачить навантаження", async () => {
  rows.wl_events = [];
  const today = dayIn(new Date());
  const saturday = (() => {
    const date = new Date(`${today}T12:00:00Z`);
    date.setUTCDate(date.getUTCDate() + ((6 - date.getUTCDay() + 7) % 7 || 7));
    return date.toISOString().slice(0, 10);
  })();
  rows.tasks = [
    ...Array.from({ length: 25 }, (_, index) => ({ id: `s${index}`, queue: "Outbound", contact_id: `x${index}`, assigned_to: "u-bohdan", owner_id: "u-bohdan", completed: false, task_type: "To-do", ping_key: `silent:x${index}:none:1`, due_date: new Date(Date.now() - 3 * 86400000).toISOString(), created_at: ago(9000 + index) })),
    { id: "sat", queue: "Outbound", contact_id: "y1", assigned_to: "u-bohdan", owner_id: "u-bohdan", completed: false, task_type: "To-do", ping_key: "reply:y1:x", due_date: `${saturday}T07:00:00.000Z`, created_at: ago(100) },
    { id: "sat-manual", queue: "Outbound", contact_id: "y2", assigned_to: "u-bohdan", owner_id: "u-bohdan", completed: false, task_type: "To-do", ping_key: `manual:${ago(90)}`, due_date: `${saturday}T07:00:00.000Z`, created_at: ago(100) }
  ];
  setCapacityStore({ read: () => ({ "bohdan@example.com": 10 }), write: async () => {} });
  try {
    const stats = await reconcilePings();
    assert.ok(stats.moved > 0);
    const counts = new Map();
    for (const task of rows.tasks.filter((row) => !row.completed && !row.id.startsWith("sat"))) counts.set(dayIn(task.due_date), (counts.get(dayIn(task.due_date)) || 0) + 1);
    for (const [day, count] of counts) {
      assert.ok(count <= 10, `${day}: ${count}`);
      assert.ok(![0, 6].includes(new Date(`${day}T12:00:00Z`).getUTCDay()), `${day} — вихідний`);
    }
    // Таск 225e173b (А9): відповідь ліда стоїть на дні, коли прийшла, і в суботу; поставлений людиною пінг іде на понеділок.
    assert.equal(dayIn(rows.tasks.find((row) => row.id === "sat").due_date), saturday, "відповідь із суботи лишається на суботі");
    assert.equal(dayIn(rows.tasks.find((row) => row.id === "sat-manual").due_date), workday(saturday), "ручний пінг із суботи: на понеділок");
    const list = await todayList({ viewerId: "u-bohdan", viewerEmail: "bohdan@example.com" });
    assert.equal(list.load.capacity, 10);
    assert.equal(list.load.days.length, 5);
    assert.ok(list.load.days.every((row) => row.count <= 10 || row.day === workday(saturday)));
  } finally {
    setCapacityStore({ read: () => ({}), write: async () => {} });
  }
});

test("«Не лід» з картки будь-якої відповіді: «Не ICP», підстава в історії CRM, пінги закриті, з «Відповідей» зник", async () => {
  await reconcilePings();
  assert.ok((await todayList({ viewerId: "u-bohdan" })).blocks.replies.some((item) => item.contactId === "c1"));
  const result = await markNotLead({ contactId: "c1", basis: "recruiter", viewer: BOHDAN });
  assert.equal(result.status, "not_icp");
  const contact = rows.contacts.find((row) => row.id === "c1");
  assert.equal(contact.lead_status, "not_icp");
  assert.equal(contact.exit_reason, "not_icp");
  assert.match(rows.activities.at(-1).content, /не лід — рекрутер/);
  assert.equal(openOf("c1").length, 0, "пінги контакту закриті");
  assert.ok(!(await todayList({ viewerId: "u-bohdan" })).blocks.replies.some((item) => item.contactId === "c1"));
  await assert.rejects(markNotLead({ contactId: "c1", basis: "spam", viewer: BOHDAN }), /Оберіть підставу/);
});

test("лист від LinkedIn Team не стає «Відповіддю», а пінг, поставлений за ним раніше, закривається", async () => {
  rows.wl_events = [{ ...message("in", "Welcome to LinkedIn", 30), meta: { threadKey: "t-li", crmContactId: "c1", body: "Welcome to LinkedIn", sentAt: ago(31), participant: { name: "LinkedIn Team" } } }];
  rows.tasks = [{ id: "old", queue: "Outbound", contact_id: "c1", assigned_to: "u-bohdan", owner_id: "u-bohdan", completed: false, task_type: "To-do", ping_key: `reply:c1:${ago(30)}`, due_date: new Date().toISOString(), created_at: ago(29) }];
  await reconcilePings();
  assert.equal(openOf("c1").length, 0, "системний лист — не розмова");
  assert.equal((await todayList({ viewerId: "u-bohdan" })).blocks.replies.length, 0);
});

// Таск ac8b350a: нерозібрана прострочена відповідь займає місце в дні лідгена (варіант А).
import { setReplyHoldStore } from "../triage/today.mjs";

test("прострочені відповіді Богдана тримають місце: звірка лишає на сьогодні лише решту ємності", async () => {
  rows.wl_events = [];
  const today = dayIn(new Date());
  // Прострочена відповідь з робочого дня: відповідь з вихідного лишається на вихідному (А9), і у вівторок тест падав.
  let pastAt = Date.now() - 3 * 86400000;
  while (workday(dayIn(new Date(pastAt))) !== dayIn(new Date(pastAt))) pastAt -= 86400000;
  const past = new Date(pastAt).toISOString();
  const task = (id, key, extra = {}) => ({ id, queue: "Outbound", contact_id: id, assigned_to: "u-bohdan", owner_id: "u-bohdan", completed: false, task_type: "To-do", ping_key: key, due_date: past, created_at: ago(9000), ...extra });
  const build = () => [
    ...Array.from({ length: 4 }, (_, index) => task(`hr${index}`, `reply:hr${index}:x`)),
    ...Array.from({ length: 15 }, (_, index) => task(`hs${index}`, `silent:hs${index}:none:1`))
  ];
  const onToday = () => rows.tasks.filter((row) => !row.ping_key.startsWith("reply:") && dayIn(row.due_date) === workday(today)).length;
  setCapacityStore({ read: () => ({ "bohdan@example.com": 10 }), write: async () => {} });
  try {
    rows.tasks = build();
    setReplyHoldStore({ read: () => ({}), write: async () => {} });
    await reconcilePings();
    assert.equal(onToday(), 10, "без прапорця: як раніше, до ємності");
    rows.tasks = build();
    setReplyHoldStore({ read: () => ({ "bohdan@example.com": true }), write: async () => {} });
    await reconcilePings();
    assert.equal(onToday(), 6, "4 нерозібрані відповіді займають 4 з 10");
    assert.ok(rows.tasks.filter((row) => row.ping_key.startsWith("reply:")).every((row) => dayIn(row.due_date) === workday(dayIn(past))), "відповіді не рухаються (лише з вихідного на понеділок)");
    const list = await todayList({ viewerId: "u-bohdan", viewerEmail: "bohdan@example.com" });
    if (workday(today) === today) assert.equal(list.load.days[0].count, 10, "шапка: 4 відповіді + 6 нагадувань з 10");
    assert.equal(list.blocks.replies.length, 4);
  } finally {
    setCapacityStore({ read: () => ({}), write: async () => {} });
    setReplyHoldStore({ read: () => ({}), write: async () => {} });
  }
});

test("translateDraft: переклад назад мовою ліда, туди й назад збігаються", async () => {
  const { translateDraft } = await import("../triage/today.mjs");
  const seen = [];
  const writer = { translate: async (text, to) => { seen.push(to); return to === "uk" ? "Привіт, Даніелю" : "Hi Daniel"; } };
  const forward = await translateDraft({ text: "Hi Daniel, rev-test", to: "uk", writer });
  assert.equal(forward.text, "Привіт, Даніелю");
  const back = await translateDraft({ text: "Привіт, Даніелю", to: "en", writer });
  assert.equal(back.text, "Hi Daniel, rev-test");
  assert.equal(back.cached, true);
  assert.deepEqual(seen, ["uk"]);
  const ru = await translateDraft({ text: "Привіт, Даніелю", to: "ru", writer });
  assert.equal(ru.cached, false);
  assert.equal(seen.at(-1), "ru");
});

// Таск 225e173b (аудит А5, А8, А9, А10): борг черги, строк життя пінга й архів.
import { ARCHIVE_AUTO_MAX, archiveApply, archiveRestore, archiveView, handleTodayApi, setPingArchiveStore } from "../triage/today.mjs";
import { archiveOf } from "../triage/pings.mjs";

const ADMIN = { id: "u-admin", role: "admin", email: "admin@example.com" };
const daysAgoIso = (days, from = Date.now()) => new Date(from - days * 86400000).toISOString();
const pingTask = (id, contactId, key, over = {}) => ({
  id, queue: "Outbound", contact_id: contactId, assigned_to: "u-bohdan", owner_id: "u-bohdan", completed: false, status: "todo", task_type: "To-do",
  title: `Відповісти: ${contactId}`, description: "Outbound Sales · пінг", ping_key: key, ping_superseded: false, due_date: daysAgoIso(0), created_at: daysAgoIso(2), ...over
});

test("лід відповів у суботу: пінг стоїть на суботі й того ж дня перший у «Відповідях», вище за п'ятничну (А9)", async () => {
  // Найближча минула субота, 15:00 UTC: усе в межах вікна звірки.
  const saturday = (() => {
    const date = new Date();
    date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 1) % 7 || 7));
    return date.toISOString().slice(0, 10);
  })();
  const friday = new Date(Date.parse(`${saturday}T12:00:00Z`) - 86400000).toISOString().slice(0, 10);
  const now = new Date(`${saturday}T15:00:00Z`);
  const inbound = (contactId, threadKey, at) => ({
    id: `m-${++nextId}`, account_id: "acc-1", type: "message.in", created_at: at,
    meta: { threadKey, crmContactId: contactId, body: "Hello", sentAt: at, participant: { name: contactId, slug: contactId } }
  });
  rows.contacts.find((row) => row.id === "c2").owner_id = "u-bohdan";
  rows.wl_events = [inbound("c2", "t2", `${friday}T14:00:00.000Z`), inbound("c1", "t1", `${saturday}T08:00:00.000Z`)];
  // Імпортована відповідь без розмови в інструменті: часу відповіді немає, стоїть за своєю датою.
  rows.contacts.push({ id: "c9", name: "Imported Reply", owner_id: "u-bohdan" });
  rows.tasks = [pingTask("imp", "c9", "import:reply:c9", { due_date: `${friday}T07:00:00.000Z`, created_at: `${friday}T07:00:00.000Z` })];
  await reconcilePings({ now });
  assert.equal(dayIn(openOf("c1")[0].due_date), saturday, "відповідь із суботи: пінг на суботу, не на понеділок");
  assert.equal(dayIn(openOf("c2")[0].due_date), friday);
  const list = await todayList({ viewerId: "u-bohdan", now });
  assert.deepEqual(list.blocks.replies.map((item) => item.contactId), ["c1", "c2", "c9"], "свіжіша відповідь перша");
  assert.equal(list.later.length, 0, "суботня відповідь не чекає понеділка в «пізніше»");
  // У неділю вона так само у «Відповідях».
  const sunday = new Date(now.getTime() + 86400000);
  await reconcilePings({ now: sunday });
  assert.equal(dayIn(openOf("c1")[0].due_date), saturday);
  assert.deepEqual((await todayList({ viewerId: "u-bohdan", now: sunday })).blocks.replies.map((item) => item.contactId), ["c1", "c2", "c9"]);
});

test("пінг, поставлений людиною наперед, наше повідомлення не знімає; пінг, чий день настав, поступається кроку системи (А10)", async () => {
  await reconcilePings();
  const [ping] = openOf("c1");
  // Пів години тому людина поставила «нагадати через 4 дні»; 5 хвилин тому наше повідомлення дійшло.
  const set = await setManualPing({ pingId: ping.id, when: "+4", viewer: BOHDAN, now: new Date(Date.now() - 30 * 60_000) });
  rows.wl_events.push(message("out", "Sent you the deck", 5));
  await reconcilePings();
  assert.equal(openOf("c1").length, 1, "системний «Нагадати» поруч не з'явився");
  assert.equal(openOf("c1")[0].id, ping.id);
  assert.equal(dayIn(openOf("c1")[0].due_date), set.dueDay, "дата людини на місці");
  assert.match(taskMarks(openOf("c1")[0]).key, /^manual:/);
  // Лід відповів: чекати дати вже нема чого, пінг стає «Відповісти».
  rows.wl_events.push(message("in", "Thanks, looks good", 1));
  await reconcilePings();
  assert.equal(openOf("c1").length, 1);
  assert.match(taskMarks(openOf("c1")[0]).key, /^reply:c1:/);

  // Пінг на сьогодні, і людина написала: він відпрацьований, далі «Нагадати» за кроками.
  rows.tasks = [];
  rows.wl_events = [message("in", "Hi, tell me more", 60)];
  await reconcilePings();
  const [second] = openOf("c1");
  await setManualPing({ pingId: second.id, when: "+0", viewer: BOHDAN, now: new Date(Date.now() - 30 * 60_000) });
  rows.wl_events.push(message("out", "Here are the details", 5));
  await reconcilePings();
  assert.equal(openOf("c1").length, 1);
  assert.match(taskMarks(openOf("c1")[0]).key, /^silent:c1:/);
  assert.equal(rows.tasks.find((row) => row.id === second.id).completed, true);
});

test("«Перше повідомлення» не ставиться тому, кому в CRM уже записано наше повідомлення LinkedIn; рядок про запит не рахується (А8)", async () => {
  rows.wl_events = [];
  rows.contacts.push({ id: "c3", name: "Lead Three", position: "UA Lead", company: "Casino Three", owner_id: "u-bohdan" });
  rows.wl_outreach = [
    { id: "o2", account_id: "acc-1", crm_contact_id: "c2", person_name: "Lead Two", status: "accepted", created_at: ago(3000) },
    { id: "o3", account_id: "acc-1", crm_contact_id: "c3", person_name: "Lead Three", status: "accepted", created_at: ago(3000) }
  ];
  rows.wl_events.push(
    { id: `a-${++nextId}`, account_id: "acc-1", type: "invite.accepted", created_at: ago(120), meta: { outreachId: "o2", crmContactId: "c2" } },
    { id: `a-${++nextId}`, account_id: "acc-1", type: "invite.accepted", created_at: ago(110), meta: { outreachId: "o3", crmContactId: "c3" } }
  );
  rows.activities = [
    // Обом запит у друзі записано в CRM вихідною активністю LinkedIn: це ще не повідомлення.
    { id: "act-1", contact_id: "c2", type: "linkedin", direction: "outgoing", content: "LinkedIn · Запит на контакт надіслано з акаунта Chloe Stewart" },
    { id: "act-2", contact_id: "c3", type: "linkedin", direction: "outgoing", content: "LinkedIn · Запит на контакт надіслано з акаунта Chloe Stewart" },
    // Третьому справді написали (з CRM чи прямо в LinkedIn), розмова до контакту не прив'язалась.
    { id: "act-3", contact_id: "c3", type: "linkedin", direction: "outgoing", content: "Hi, thanks for connecting! We run iGaming traffic." }
  ];
  const stats = await reconcilePings();
  assert.equal(openOf("c2")[0]?.title, "Перше повідомлення: Lead Two", "кому не писали, пінг ставиться");
  assert.equal(tasksOf("c3").length, 0, "кому вже писали, пінга немає");
  assert.equal(stats.firstSkipped, 1);
  const list = await todayList({ viewerId: "u-bohdan" });
  assert.deepEqual(list.blocks.first.map((item) => item.contactId), ["c2"]);
});

test("архів: адміністратор бачить, що проситься, і переносить; статус контакту на місці; звірка не повертає; лідген повертає свій пінг", async () => {
  let setting = {};
  setPingArchiveStore({ read: () => setting, write: async (value) => { setting = value; } });
  try {
    const old = daysAgoIso(40);
    rows.contacts = [
      { id: "c1", name: "Old Reply", owner_id: "u-bohdan", lead_status: "responded" },
      { id: "c2", name: "No Dialog", owner_id: "u-bohdan", lead_status: "contacted" },
      { id: "c4", name: "Fresh First", owner_id: "u-bohdan", lead_status: "new" },
      { id: "c5", name: "By Hand", owner_id: "u-bohdan", lead_status: "new" },
      { id: "c6", name: "Imported", owner_id: "u-bohdan", lead_status: "responded" },
      { id: "c7", name: "Fresh Reply", owner_id: "u-bohdan", lead_status: "new" }
    ];
    rows.wl_events = [message("in", "Old hello", 40 * 1440, "c1", "t1"), message("in", "Fresh hello", 60, "c7", "t7")];
    rows.tasks = [
      pingTask("old-reply", "c1", `reply:c1:${old}`, { due_date: old, created_at: old }),
      pingTask("no-dialog", "c2", "silent:c2:none:1", { title: "Нагадати: c2" }),
      pingTask("fresh-first", "c4", "first:c4:o4", { title: "Перше повідомлення: c4" }),
      pingTask("by-hand", "c5", `manual:${daysAgoIso(1)}`, { due_date: daysAgoIso(-5) }),
      pingTask("imported", "c6", "import:reply:c6", { due_date: old, created_at: old })
    ];

    // Поки адміністратор не підтвердив перший перенос, звірка в архів нічого не кладе.
    const before = await reconcilePings();
    assert.equal(before.archived, 0);
    assert.equal(rows.tasks.filter((row) => row.completed).length, 0);
    assert.equal(openOf("c7").length, 1, "свіжа відповідь дала пінг");

    const seen = await archiveView({ viewer: ADMIN, scope: "all" });
    assert.equal(seen.auto.on, false);
    assert.equal(seen.due.total, 3);
    assert.deepEqual(seen.due.byGroup.map((row) => [row.group, row.total, row.expired, row.noDialog]), [["reply", 1, 1, 0], ["silent", 1, 0, 1], ["import", 1, 1, 0]]);
    assert.deepEqual(seen.due.items.map((item) => item.pingId).sort(), ["imported", "no-dialog", "old-reply"]);
    assert.equal(seen.due.items.find((item) => item.pingId === "old-reply").name, "Old Reply");
    assert.equal(seen.archived.length, 0);
    // Лідген бачить лише архів, без списку «проситься».
    assert.equal((await archiveView({ viewer: BOHDAN })).due, null);
    const sellerPost = await callArchive("POST", "/api/today/archive", { ...BOHDAN, email: "bohdan@example.com" }, { pingIds: ["old-reply"] });
    assert.equal(sellerPost.status, 403);
    assert.equal(rows.tasks.find((row) => row.id === "old-reply").completed, false);

    // Переноситься лише те, що й зараз проситься: свіжий «перший» і невідомий id лишаються осторонь.
    const applied = await archiveApply({ pingIds: ["old-reply", "no-dialog", "imported", "fresh-first", "nope"], viewer: ADMIN });
    assert.deepEqual({ ...applied, failed: applied.failed.length }, { archived: 3, expired: 2, noDialog: 1, skipped: 2, failed: 0 });
    assert.equal(setting.on, true, "перший перенос вмикає строк життя");
    assert.equal(setting.by, "admin@example.com");
    for (const id of ["old-reply", "no-dialog", "imported"]) {
      const task = rows.tasks.find((row) => row.id === id);
      assert.equal(task.completed, true);
      assert.equal(task.status, "done");
      assert.ok(archiveOf(task), `${id}: рядок архіву в описі`);
    }
    assert.equal(archiveOf(rows.tasks.find((row) => row.id === "no-dialog")).cause, "no_dialog");
    assert.match(rows.tasks.find((row) => row.id === "old-reply").ping_key, /^reply:c1:/, "ключ лишається: звірка не поставить той самий пінг");
    assert.equal(rows.tasks.find((row) => row.id === "fresh-first").completed, false);
    assert.deepEqual(["c1", "c2", "c6"].map((id) => rows.contacts.find((row) => row.id === id).lead_status), ["responded", "contacted", "responded"], "статуси контактів з архіву не чіпаються");

    // Черга: архівних немає ніде, решта на місці.
    const list = await todayList({ viewerId: "u-bohdan" });
    const shown = [...Object.values(list.blocks).flat(), ...list.later].map((item) => item.contactId).sort();
    assert.deepEqual(shown, ["c4", "c5", "c7"]);
    await reconcilePings();
    for (const contactId of ["c1", "c2", "c6"]) assert.equal(tasksOf(contactId).length, 1, `${contactId}: звірка не ставить пінг заново`);

    // Архів: лідген бачить свої, адміністратор усі; проситься вже нуль.
    const mine = await archiveView({ viewer: BOHDAN });
    assert.deepEqual(mine.archived.map((item) => item.pingId).sort(), ["imported", "no-dialog", "old-reply"]);
    assert.equal(mine.archived.find((item) => item.pingId === "no-dialog").causeText, "немає розмови");
    const all = await archiveView({ viewer: ADMIN, scope: "all" });
    assert.equal(all.due.total, 0);
    assert.equal(all.archived.length, 3);
    assert.equal(all.auto.on, true);

    // Повернення: чужий не може; не архівний не повертається; свій відкривається на сьогодні як поставлений людиною.
    await assert.rejects(archiveRestore({ pingId: "old-reply", viewer: { id: "u-other", role: "seller" } }), (error) => error.statusCode === 403);
    await assert.rejects(archiveRestore({ pingId: "fresh-first", viewer: BOHDAN }), (error) => error.statusCode === 400);
    const back = await archiveRestore({ pingId: "old-reply", viewer: BOHDAN });
    const restored = rows.tasks.find((row) => row.id === "old-reply");
    assert.equal(restored.completed, false);
    assert.equal(restored.status, "todo");
    assert.equal(dayIn(restored.due_date), back.dueDay);
    assert.equal(back.dueDay, workday(dayIn(new Date())));
    assert.match(restored.ping_key, /^manual:/);
    assert.match(restored.description, /Повернуто з архіву/);
    assert.equal(archiveOf(restored), null);
    await reconcilePings();
    assert.equal(rows.tasks.find((row) => row.id === "old-reply").completed, false, "повернутий пінг звірка не закриває і в архів не кладе");
    // У контакту вже є відкритий пінг: архівний поруч не відкриваємо.
    rows.tasks.push(pingTask("c2-new", "c2", `manual:${daysAgoIso(0)}`, { due_date: daysAgoIso(-1) }));
    const refused = await callArchive("POST", "/api/today/archive/restore", { ...BOHDAN, email: "bohdan@example.com" }, { pingId: "no-dialog" });
    assert.equal(refused.status, 409);
    assert.equal(rows.tasks.find((row) => row.id === "no-dialog").completed, true);
  } finally {
    setPingArchiveStore({ read: () => ({}), write: async () => {} });
  }
});

async function callArchive(method, path, viewer, body) {
  let answer = null;
  await handleTodayApi({
    request: { method }, response: {}, url: new URL(`http://x${path}`),
    sendJson: (_, status, payload) => { answer = { status, payload }; },
    readJson: async () => body, viewer
  });
  return answer;
}

test("строк життя після ввімкнення: звірка сама кладе прострочений пінг в архів, а пачку понад межу лишає адміністратору", async () => {
  let setting = { on: true, since: daysAgoIso(1), by: "admin@example.com" };
  setPingArchiveStore({ read: () => setting, write: async (value) => { setting = value; } });
  try {
    const old = daysAgoIso(30);
    rows.contacts = [{ id: "c1", name: "Old Reply", owner_id: "u-bohdan", lead_status: "responded" }];
    rows.wl_events = [message("in", "Old hello", 30 * 1440, "c1", "t1")];
    rows.tasks = [pingTask("old-reply", "c1", `reply:c1:${old}`, { due_date: old, created_at: old })];
    const stats = await reconcilePings();
    assert.equal(stats.archived, 1);
    assert.deepEqual(archiveOf(rows.tasks[0]), { cause: "expired", day: dayIn(new Date()) });
    assert.equal(rows.contacts[0].lead_status, "responded");

    // Раптом у архів проситься пачка (збій читання розмов, зміна правила): сама звірка її не чіпає.
    rows.tasks = Array.from({ length: ARCHIVE_AUTO_MAX + 1 }, (_, index) => pingTask(`p${index}`, `x${index}`, `reply:x${index}:${old}`, { due_date: old, created_at: old }));
    const many = await reconcilePings();
    assert.equal(many.archived, 0);
    assert.equal(rows.tasks.filter((row) => row.completed).length, 0);
    assert.equal((await archiveView({ viewer: ADMIN, scope: "all" })).due.total, ARCHIVE_AUTO_MAX + 1, "адміністратор бачить пачку в «Архіві»");
  } finally {
    setPingArchiveStore({ read: () => ({}), write: async () => {} });
  }
});
