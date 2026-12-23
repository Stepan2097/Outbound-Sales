import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";

import { noteWrite } from "../state/answer-cache.mjs";
import { crmStopOf } from "../esp/filters.mjs";
import { nextContact } from "../triage/queue.mjs";
import { STOP_UNREAD, forgetStops, stopFor } from "../triage/stops.mjs";
import { ageTriageKept, crmSides, forgetTriageKept } from "../warmup/first-messages.mjs";

/**
 * Головна (власник 12.10): «вибираю папку і отримую послідовність контактів
 * (до яких ніхто ще не писав)… впершу чергу показувати людей які вже є в
 * друзях лінкедин акаунтів».
 */

const FOLDER = "11111111-1111-4111-8111-111111111111";
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const rows = {};
// Скільки запитів прийшло на таблицю, скільки з них було в дорозі одночасно, і затримка відповіді.
const hits = {};
const peak = {};
const flying = {};
const slow = {};
// Запити, що несуть одну з цих людей: читання, яке минулий тест лишив за спиною, сюди не рахується.
let watched = null;
let refuseContacts = false;
let stub;
let previous;

function matches(row, params) {
  for (let [column, expression] of params.entries()) {
    if (["select", "limit", "offset", "order"].includes(column)) continue;
    // In a folder by membership (contact_folder_memberships): here a row's folder_id is its one membership,
    // unless the row lists several in `folders` (таск 88192844: людина буває в кількох папках).
    if (column === "fm.folder_id" && Array.isArray(row.folders)) {
      const list = expression.startsWith("in.(") ? expression.slice(4, -1).split(",").map((item) => item.replace(/^"|"$/g, "")) : [expression.slice(3)];
      if (!row.folders.some((folder) => list.includes(folder))) return false;
      continue;
    }
    if (column === "fm.folder_id") column = "folder_id";
    const value = column.includes("->>") ? (row[column.split("->>")[0]] || {})[column.split("->>")[1]] : row[column];
    if (expression.startsWith("eq.") && String(value) !== expression.slice(3)) return false;
    if (expression.startsWith("in.(")) {
      const list = expression.slice(4, -1).split(",").map((item) => item.replace(/^"|"$/g, ""));
      if (!list.includes(String(value))) return false;
    }
    if (expression.startsWith("not.in.(")) {
      const list = expression.slice(8, -1).split(",").map((item) => item.replace(/^"|"$/g, ""));
      if (list.includes(String(value))) return false;
    }
  }
  return true;
}

test.before(async () => {
  stub = createServer((request, response) => {
    const [route, query] = request.url.split("?");
    const table = route.replace("/rest/v1/", "");
    const params = new URLSearchParams(query || "");
    hits[table] = (hits[table] || 0) + 1;
    // Читання розмов скриньки: самі повідомлення й позначки до них.
    const watch = watched?.people.some((person) => (query || "").includes(person)) ? watched : null;
    if (watch) {
      watch.hits += 1;
      watch.flying += 1;
      watch.peak = Math.max(watch.peak, watch.flying);
    }
    const inbox = table === "wl_events" && /message\.in|eq\.inbox\./.test(decodeURIComponent(query || ""));
    if (inbox) hits.inbox = (hits.inbox || 0) + 1;
    flying[table] = (flying[table] || 0) + 1;
    peak[table] = Math.max(peak[table] || 0, flying[table]);
    if (refuseContacts && table === "contacts" && (params.get("lead_status") || "").startsWith("in.")) {
      flying[table] -= 1;
      response.writeHead(503, { "Content-Type": "application/json" });
      return response.end(JSON.stringify({ message: "the CRM is not answering" }));
    }
    let found = (rows[table] || []).filter((row) => matches(row, params));
    const order = params.get("order");
    if (order) {
      const [column, direction] = order.split(",")[0].split(".");
      found = found.slice().sort((a, b) => (String(a[column]) < String(b[column]) ? -1 : 1) * (direction === "desc" ? -1 : 1));
    }
    const offset = Number(params.get("offset")) || 0;
    const limit = params.has("limit") ? Number(params.get("limit")) : Infinity;
    const page = found.slice(offset, offset + limit);
    const answer = () => {
      flying[table] -= 1;
      if (watch) watch.flying -= 1;
      response.writeHead(200, { "Content-Type": "application/json", "Content-Range": `0-${Math.max(0, page.length - 1)}/${found.length}` });
      response.end(JSON.stringify(request.headers.prefer?.includes("count=exact") ? [] : page));
    };
    if (slow[table] || (inbox && slow.inbox)) setTimeout(answer, slow[table] || slow.inbox);
    else answer();
  });
  await new Promise((resolve) => stub.listen(0, "127.0.0.1", resolve));
  const address = `http://127.0.0.1:${stub.address().port}`;
  previous = { ...process.env };
  Object.assign(process.env, { ANTY_SUPABASE_URL: address, ANTY_SERVICE_ROLE_KEY: "stub", WARMUP_CRM_SUPABASE_URL: address, WARMUP_CRM_SERVICE_ROLE_KEY: "stub" });
});

test.after(async () => {
  for (const key of ["ANTY_SUPABASE_URL", "ANTY_SERVICE_ROLE_KEY", "WARMUP_CRM_SUPABASE_URL", "WARMUP_CRM_SERVICE_ROLE_KEY"]) process.env[key] = previous[key] ?? "";
  await new Promise((resolve) => stub.close(resolve));
});

test.beforeEach(() => {
  forgetStops();
  refuseContacts = false;
  for (const tally of [hits, peak, flying, slow]) for (const key of Object.keys(tally)) delete tally[key];
  rows.activities = [];
  const contact = (n, extra = {}) => ({ id: id(n), folder_id: FOLDER, name: `Person ${n}`, company: "Acme", created_at: `2026-01-0${n}T00:00:00Z`, ...extra });
  rows.contacts = [
    contact(1),                                                              // nobody wrote: first in the folder
    contact(2, { linkedin: "https://www.linkedin.com/in/friend-two" }),      // a friend of a working account, silent
    contact(3, { email: "three@acme.com" }),                                 // a cold email already went
    contact(4),                                                              // marked «не валідний»
    contact(5, { linkedin: "https://www.linkedin.com/in/talking-five" }),   // a LinkedIn conversation exists
    contact(6, { linkedin: "https://www.linkedin.com/in/six" })              // a friend only of a blocked account
  ];
  rows.wl_accounts = [
    { id: "acc-1", label: "Profile 48", login: "", status: "warming", health: "ok" },
    { id: "acc-2", label: "Profile 47", login: "", status: "warming", health: "blocked" }
  ];
  rows.wl_outreach = [
    { id: "o-2", account_id: "acc-1", crm_contact_id: id(2), status: "accepted", person_linkedin: "https://www.linkedin.com/in/friend-two", created_at: "2026-10-08T00:00:00Z", responded_at: "2026-10-09T00:00:00Z" },
    { id: "o-6", account_id: "acc-2", crm_contact_id: id(6), status: "accepted", person_linkedin: "https://www.linkedin.com/in/six", created_at: "2026-10-08T00:00:00Z", responded_at: "2026-10-09T00:00:00Z" }
  ];
  rows.wl_events = [
    { id: "e-1", account_id: "acc-1", type: "message.in", created_at: "2026-10-10T00:00:00Z", meta: { threadKey: "t-5", body: "Hi", participant: { slug: "talking-five" } } }
  ];
});

const emailed = new Map([["three@acme.com", { at: "2026-10-05T00:00:00Z", from: "anna@advantage-mail.com" }]]);
const decisions = { [id(4)]: { decision: "invalid" } };
const ask = (skip = []) => nextContact({ folderId: FOLDER, cursor: 0, skip, decisions, emailed });

test("a friend of a working account comes first, with the account that can write to them", async () => {
  const answer = await ask();
  assert.equal(answer.phase, "friends");
  assert.equal(answer.contact.id, id(2));
  assert.equal(answer.friendsLeft, 1);
  assert.deepEqual(answer.linkedin.friends.map((friend) => [friend.accountName, friend.canWrite]), [["Profile 48", true]]);
});

test("then the folder oldest first, past whoever was written to, marked not valid or skipped", async () => {
  const first = await ask([id(2)]);
  assert.equal(first.phase, "folder");
  assert.equal(first.contact.id, id(1), "nobody wrote to person 1");
  assert.equal(first.cursor, 0);

  const next = await ask([id(2), id(1)]);
  assert.equal(next.contact.id, id(6), "3 was emailed, 4 is not valid, 5 has a LinkedIn conversation");
  const friend = next.linkedin.friends[0];
  assert.equal(friend.canWrite, false, "a blocked account does not write");
  assert.match(friend.why, /заблоковано/);

  const done = await ask([id(2), id(1), id(6)]);
  assert.equal(done.contact, null);
  assert.equal(done.done, true);
});

test("an emailed address says when and from which mailbox", async () => {
  rows.contacts = rows.contacts.filter((row) => row.id === id(3));
  rows.wl_outreach = [];
  // Asked about directly: the queue never offers them, the card still says why.
  const { channelsFor } = await import("../triage/queue.mjs");
  const channels = await channelsFor(rows.contacts[0], { emailed });
  assert.equal(channels.email.written, true);
  assert.equal(channels.email.writtenFrom, "anna@advantage-mail.com");
});

test("«Усі контакти бази»: та сама черга без папки — друзі з будь-якої папки, потім уся база", async () => {
  const OTHER = "22222222-2222-4222-8222-222222222222";
  rows.contacts.push({ id: id(7), folder_id: OTHER, name: "Person 7", company: "Beta", created_at: "2026-01-00T00:00:00Z", linkedin: "https://www.linkedin.com/in/seven" });
  rows.wl_outreach.push({ id: "o-7", account_id: "acc-1", crm_contact_id: id(7), status: "accepted", person_linkedin: "https://www.linkedin.com/in/seven", created_at: "2026-10-08T00:00:00Z", responded_at: "2026-10-10T00:00:00Z" });
  const all = (skip = []) => nextContact({ folderId: "all", cursor: 0, skip, decisions, emailed });
  const friends = await all();
  assert.equal(friends.phase, "friends");
  assert.equal(friends.friendsLeft, 2, "друг з іншої папки теж у черзі");
  const inFolder = await nextContact({ folderId: FOLDER, cursor: 0, skip: [], decisions, emailed });
  assert.equal(inFolder.friendsLeft, 1, "у звичайній папці — лише її друзі");
  const base = await all([id(2), id(7)]);
  assert.equal(base.phase, "folder");
  assert.equal(base.contact.id, id(1));
});

test("таск 88192844, правка судді: папка «лише для прогріву» відсіюється за членством, навіть коли вона в людини не перша, і понад 25 таких людей не ховають справжніх лідів", async () => {
  const WARM = "33333333-3333-4333-8333-333333333333";
  // Друг акаунта: перша папка звичайна, друга папка прогріву.
  rows.contacts.find((row) => row.id === id(2)).folders = [FOLDER, WARM];
  // 30 людей лише з папки прогріву стоять у базі раніше за всіх.
  for (let n = 100; n < 130; n += 1) rows.contacts.push({ id: id(n), folder_id: WARM, folders: [WARM], name: `Warm ${n}`, company: "Warm", created_at: "2025-12-01T00:00:00Z" });
  const seen = [];
  let skip = [];
  for (let step = 0; step < 6; step += 1) {
    const answer = await nextContact({ folderId: "all", cursor: 0, skip, decisions, emailed, excludeFolders: [WARM] });
    if (!answer.contact) break;
    seen.push(answer.contact.id);
    skip = [...skip, answer.contact.id];
  }
  assert.ok(!seen.includes(id(2)), "друг, що є в папці прогріву, у «Нових» не з'являється");
  assert.ok(seen.every((contactId) => Number(contactId.slice(-12)) < 100), "жодного з папки прогріву");
  assert.ok(seen.includes(id(1)), "до справжнього ліда черга доходить, попри 30 людей прогріву попереду");
  // Без позначки той самий друг іде першим, тож відсів робить саме членство.
  const plain = await nextContact({ folderId: "all", cursor: 0, skip: [], decisions, emailed });
  assert.equal(plain.contact.id, id(2));
});

test("таск 6f6b200a: лідген бачить у «Нових» лише друзів своїх акаунтів; друг чужого акаунта не з'являється і в папці", async () => {
  const mineOnly = (accountId) => accountId === "acc-other";
  const seen = [];
  let skip = [];
  for (let step = 0; step < 6; step += 1) {
    const answer = await nextContact({ folderId: FOLDER, cursor: 0, skip, decisions, emailed, accountVisible: mineOnly });
    if (!answer.contact) break;
    assert.notEqual(answer.phase, "friends", "своїх друзів у цього лідгена немає");
    seen.push(answer.contact.id);
    skip = [...skip, answer.contact.id];
  }
  assert.ok(!seen.includes(id(2)), "друг акаунта Profile 48 (не його) не показується");
  assert.ok(seen.includes(id(1)), "звичайні люди папки лишаються");
  const owner = await nextContact({ folderId: FOLDER, cursor: 0, skip: [], decisions, emailed, accountVisible: (accountId) => accountId === "acc-1" });
  assert.equal(owner.phase, "friends");
  assert.equal(owner.contact.id, id(2), "лідген акаунта бачить свого друга першим");
});

test("таск 6f6b200a, правка судді: на картці людини «Писати з акаунта» і запити лише з акаунтів лідгена", async () => {
  // Людина в друзях і в акаунта лідгена (acc-1), і в чужого (acc-2); чужий рядок стоїть першим.
  rows.wl_outreach.push(
    { id: "o-card-foreign", account_id: "acc-2", crm_contact_id: id(2), status: "accepted", person_linkedin: "https://www.linkedin.com/in/card", created_at: "2026-10-01T00:00:00Z", responded_at: "2026-10-02T00:00:00Z" },
    { id: "o-card-pending", account_id: "acc-2", crm_contact_id: id(2), status: "pending", person_linkedin: "https://www.linkedin.com/in/card", created_at: "2026-10-03T00:00:00Z", responded_at: null }
  );
  rows.wl_outreach.sort((left, right) => (left.id.startsWith("o-card") ? -1 : 0) - (right.id.startsWith("o-card") ? -1 : 0));
  try {
    const lead = await nextContact({ folderId: FOLDER, cursor: 0, skip: [], decisions, emailed, accountVisible: (accountId) => accountId === "acc-1" });
    assert.equal(lead.contact.id, id(2));
    const accounts = [...lead.linkedin.friends, ...lead.linkedin.pending].map((row) => row.accountId);
    assert.ok(accounts.length > 0, "свій акаунт на картці є");
    assert.ok(accounts.every((accountId) => accountId === "acc-1"), `чужих акаунтів на картці немає: ${accounts.join(",")}`);
    assert.ok(lead.linkedin.friends.every((row) => !row.canWrite || row.accountId === "acc-1"), "надіслати можна лише зі свого");

    const admin = await nextContact({ folderId: FOLDER, cursor: 0, skip: [], decisions, emailed });
    assert.ok([...admin.linkedin.friends, ...admin.linkedin.pending].some((row) => row.accountId === "acc-2"), "адмін бачить усі акаунти");
  } finally {
    rows.wl_outreach = rows.wl_outreach.filter((row) => !row.id.startsWith("o-card"));
  }
});

test("таск 71e65fa0, правка судді: людину із запитом у друзі в черзі чи надісланим конвеєр «Нових» не бере, доки не прийме", async () => {
  const seen = async () => {
    const ids = [];
    let skip = [];
    for (let step = 0; step < 8; step += 1) {
      const answer = await nextContact({ folderId: FOLDER, cursor: 0, skip, decisions, emailed });
      if (!answer.contact) break;
      ids.push(answer.contact.id);
      skip = [...skip, answer.contact.id];
    }
    return ids;
  };
  assert.ok((await seen()).includes(id(1)), "до запиту людина в конвеєрі");
  for (const status of ["waiting", "queued", "pending"]) {
    rows.wl_outreach.push({ id: `o-out-${status}`, account_id: "acc-1", crm_contact_id: id(1), status, person_linkedin: "https://www.linkedin.com/in/out", created_at: "2026-12-18T00:00:00Z", responded_at: null });
    try {
      assert.ok(!(await seen()).includes(id(1)), `запит «${status}»: картки, а з нею підготовки й платних кроків, немає`);
    } finally {
      rows.wl_outreach = rows.wl_outreach.filter((row) => row.id !== `o-out-${status}`);
    }
  }
});

/* Правка судді 04.12 (таск 18778c2c): наступна картка не чекає на перечитування розмов і історії CRM. */

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test("рішення продавця скинуло кеш відповідей: наступна картка не перечитує розмови скриньки й історію CRM, скільки б не було прийнятих", async () => {
  // 300 прийнятих запрошень: історія CRM про них це шість запитів, якби картка її питала.
  for (let n = 0; n < 300; n += 1) {
    rows.wl_outreach.push({ id: `o-many-${n}`, account_id: "acc-2", crm_contact_id: id(5000 + n), status: "accepted", person_linkedin: `https://www.linkedin.com/in/many-${n}`, created_at: "2026-10-08T00:00:00Z", responded_at: "2026-10-09T00:00:00Z" });
  }
  process.env.ANSWER_CACHE_IN_TESTS = "1";
  try {
    forgetTriageKept();
    noteWrite();
    assert.equal((await ask()).contact.id, id(2));
    const first = { inbox: hits.inbox || 0, activities: hits.activities || 0 };
    assert.ok(first.inbox > 0, "перша картка читає розмови");
    assert.ok(first.activities >= 6, "перша картка питає історію CRM про всіх прийнятих");

    noteWrite(); // рішення продавця це запис: кеш відповідей порожній
    assert.equal((await ask()).contact.id, id(2));
    assert.equal(hits.inbox, first.inbox, "розмови не перечитано");
    assert.equal(hits.activities, first.activities, "історію CRM не перепитано");

    // Минуло дві хвилини, розмови й CRM відповідають по 3 с: картка на них не чекає, оновлення йде за спиною.
    // Час не міряємо: на завантаженому сервері 760 мс замість 500 зупинили викатку ca2dbb9. Доказ: картка є, а повільні відповіді ще в дорозі.
    ageTriageKept(2 * 60_000);
    slow.inbox = 3000;
    slow.activities = 3000;
    noteWrite();
    assert.equal((await ask()).contact.id, id(2));
    assert.ok(flying.wl_events > 0 && flying.activities > 0, `картка не чекає на повільні розмови й CRM, ще в дорозі: ${JSON.stringify(flying)}`);
    for (let spent = 0; spent < 10_000 && !(hits.inbox > first.inbox && hits.activities >= first.activities + 6); spent += 50) await pause(50);
    assert.ok(hits.inbox > first.inbox, "розмови оновлено за спиною");
    assert.ok(hits.activities >= first.activities + 6, "історію CRM оновлено за спиною");
    while (Object.values(flying).some((count) => count > 0)) await pause(50);
    await pause(50);
  } finally {
    delete process.env.ANSWER_CACHE_IN_TESTS;
    forgetTriageKept();
    noteWrite();
  }
});

test("історію CRM про 130 прийнятих питаємо трьома запитами поруч, а не один за одним", async () => {
  const contacts = Array.from({ length: 130 }, (_, n) => id(1000 + n));
  rows.activities = [
    { id: "a-1", contact_id: contacts[0], type: "linkedin", direction: "outgoing", content: "LinkedIn · Запит на контакт надіслано з акаунта Profile 48" },
    { id: "a-2", contact_id: contacts[60], type: "linkedin", direction: "outgoing", content: "Добрий день" },
    { id: "a-3", contact_id: contacts[129], type: "linkedin", direction: "incoming", content: "Вітаю" }
  ];
  slow.activities = 30;
  const answered = new Set();
  const asked = watched = { people: contacts, hits: 0, flying: 0, peak: 0 };
  const sides = await crmSides(contacts, { answered });
  watched = null;
  assert.equal(asked.hits, 3);
  assert.equal(asked.peak, 3, "усі три запити були в дорозі одночасно");
  assert.equal(answered.size, 130);
  assert.deepEqual(sides.get(contacts[0]), { ours: false, theirs: false }, "рядок запиту на контакт повідомленням не є");
  assert.deepEqual(sides.get(contacts[60]), { ours: true, theirs: false });
  assert.deepEqual(sides.get(contacts[129]), { ours: false, theirs: true });
});

// ── Один стоп на всі канали (таск 37e029cb) ───────────────────────────────

const STOPPED = ["not_interested", "not_icp", "booked_call"];
const mark = (n, status) => {
  rows.contacts = rows.contacts.map((row) => (row.id === id(n) ? { ...row, lead_status: status } : row));
  noteWrite("contacts");
  forgetStops();
};

test("37e029cb: людини під стопом немає в «Нових» ні серед друзів, ні в папці; зняли стоп, вона знову є", async () => {
  for (const status of STOPPED) {
    mark(2, status);
    mark(1, status);
    const seen = [];
    for (let at = 0; at < 6; at += 1) {
      const answer = await ask(seen);
      if (!answer.contact) break;
      seen.push(answer.contact.id);
    }
    assert.deepEqual(seen, [id(6)], `${status}: лишилась тільки людина без стопу`);
    mark(2, "new");
    mark(1, "new");
    assert.equal((await ask()).contact.id, id(2), `${status} знято: друг знову перший`);
    assert.equal((await ask([id(2)])).contact.id, id(1));
  }
});

test("37e029cb: стоп на другому записі тієї самої людини теж стоп", async () => {
  rows.contacts.push({ id: id(9), folder_id: "other", name: "Person 2 again", linkedin: "https://linkedin.com/in/Friend-Two/", lead_status: "not_interested", created_at: "2026-01-09T00:00:00Z" });
  noteWrite("contacts");
  assert.equal((await ask()).contact.id, id(1));
});

test("37e029cb: статуси не прочитались: помилка, а не людина без перевірки", async () => {
  refuseContacts = true;
  await assert.rejects(ask());
  assert.equal(await stopFor({ id: id(1) }), STOP_UNREAD);
  assert.equal((await crmStopOf({ email: "one@acme.com" })).reason, "crm_unread");
});

test("37e029cb: пошта впізнає людину за будь-якою її адресою в CRM", async () => {
  rows.contacts.push({ id: id(8), folder_id: FOLDER, name: "Person 8", email: "Eight@Acme.com", lead_status: "not_icp",
    emails: [{ email: "eight@home.example" }], created_at: "2026-01-08T00:00:00Z" });
  for (const email of ["eight@acme.com", "eight@home.example"]) {
    const stop = await crmStopOf({ email });
    assert.equal(stop.reason, "crm_not_icp", email);
    assert.match(stop.detail, /не наш клієнт/);
  }
  assert.equal(await crmStopOf({ email: "three@acme.com" }), null);
});
