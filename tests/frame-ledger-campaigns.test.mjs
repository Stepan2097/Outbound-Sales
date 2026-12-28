// Який варіант першого повідомлення спрацював, окремо за кожною кампанією (таск 1c951bb2).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdir, rename, rmdir } from "node:fs/promises";
import test from "node:test";
import { frameSendEntry, frameTable, recordFrameSend, writtenFrom } from "../triage/frame-ledger.mjs";
import { readSavedState } from "./saved-state.mjs";
import { draftText, seed, stand } from "./first-messages-stand.mjs";

// Екран тягне core.js, якому потрібна сторінка: беремо саму функцію таблиці з її файлу.
const screen = readFileSync(new URL("../app/screens/triage-frames.js", import.meta.url), "utf8").replace(/^import .*$/gm, "");
const { framesTableHtml } = await import(`data:text/javascript,${encodeURIComponent(`const escapeHtml = (value) => String(value ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;"); const escapeAttr = escapeHtml;\n${screen}`)}`);

const brief = (rows) => rows.map((row) => [row.campaign, row.key, row.sent, row.replied, row.refused]);
const total = (table) => table.rows.reduce((sum, row) => sum + row.sent + row.waiting, 0);
/** Агент «надіслав» усе, що стоїть у черзі. */
const deliver = (rows, except = []) => {
  for (const row of rows.wl_events.filter((item) => item.type === "outbox.queued" && !except.includes(item.meta.outreachId))) {
    rows.wl_events.push({ id: `sent-${row.id}`, account_id: row.account_id, type: "outbox.sent", meta: { replyId: row.id }, created_at: new Date().toISOString() });
  }
};

test("дві кампанії, різні варіанти: числа таблиці збігаються з порахованими окремо", async (t) => {
  const made = seed();
  const place = await stand(made);
  t.after(() => place.close());
  const people = Array.from({ length: 20 }, (_, n) => n + 1);
  for (const n of people) {
    // До 10 з «Нових», решта з «Сьогодні» тією самою, трохи підправленою чернеткою.
    const text = draftText(n % 2 ? "A" : "V", `Person ${n}`);
    const answer = await place.send(n, n <= 10 ? text : `${text} Thanks!`, n <= 10 ? "triage" : "");
    assert.equal(answer.status, 201, JSON.stringify(answer.body));
  }
  const queued = await place.table((answer) => total(answer) === 20);
  assert.equal(queued.rows.reduce((sum, row) => sum + row.waiting, 0), 20, "поки в черзі, надісланими не є");

  deliver(made.rows);
  const status = { 1: "responded", 3: "not_interested", 2: "booked_call", 11: "not_interested", 13: "not_interested", 12: "not_icp" };
  for (const [n, value] of Object.entries(status)) made.rows.contacts.find((row) => row.id === `c-${n}`).lead_status = value;
  // Людина 14 відповіла в LinkedIn, а статус їй ще ніхто не поставив.
  made.rows.wl_events.push({ id: "in-14", account_id: made.accountOf(14), type: "message.in", created_at: new Date(Date.now() + 1000).toISOString(),
    meta: { threadKey: "t-14", crmContactId: "c-14", body: "Tell me more", participant: { name: "Person 14", slug: "stand-person-14" } } });

  // Окремий підрахунок: прямо по людях, без коду таблиці.
  const count = (from, odd) => {
    const mine = people.filter((n) => (from === "Агенції" ? n <= 10 : n > 10) && Boolean(n % 2) === odd);
    const refused = mine.filter((n) => status[n] === "not_interested").length;
    return [from, odd ? "A" : "V", mine.length, refused + mine.filter((n) => ["responded", "booked_call"].includes(status[n]) || n === 14).length, refused];
  };
  const expected = [count("Агенції", true), count("Агенції", false), count("SaaS", true), count("SaaS", false)];
  const answer = await place.table((table) => table.rows.some((row) => row.campaign === "SaaS" && row.key === "V" && row.replied === 1));
  const byPlace = (rows) => rows.slice().sort((a, b) => `${a[0]}${a[1]}`.localeCompare(`${b[0]}${b[1]}`));
  assert.deepEqual(byPlace(brief(answer.rows)), byPlace(expected));
  assert.deepEqual(byPlace(expected), byPlace([["Агенції", "A", 5, 2, 1], ["Агенції", "V", 5, 1, 0], ["SaaS", "A", 5, 2, 2], ["SaaS", "V", 5, 1, 0]]), "і з порахованим руками");
  assert.deepEqual([answer.gaps, answer.warnings], [null, []]);

  await place.restart();
  assert.deepEqual(brief((await place.table()).rows), brief(answer.rows), "перезапуск нічого не губить");
});

test("подвійне натискання, повтор і нове повідомлення замість скасованого рахуються раз", async (t) => {
  const made = seed({ people: 4 });
  const place = await stand(made);
  t.after(() => place.close());
  const text = draftText("A", "Person 1");
  const twice = await Promise.all([place.send(1, text, "triage"), place.send(1, text, "triage"), place.send(1, text)]);
  assert.deepEqual(twice.map((answer) => answer.status).sort(), [200, 200, 201]);
  await place.send(1, text);
  await place.send(2, "Totally different words written by hand, no template at all");
  const first = await place.table((table) => total(table) >= 2);
  assert.equal(total(first), 2);
  assert.ok(first.rows.some((row) => row.key === "own" && row.waiting === 1), "свій текст окремим варіантом");
  made.rows.wl_events.push({ id: "draft-3", account_id: "acc-1", type: "first.draft", created_at: new Date().toISOString(), meta: { outreachId: "o-3", text: "Good morning Person 3, which systems does your team keep project notes in" } });
  await place.send(3, "Good morning Person 3, which systems does your team keep project notes in now?");
  const scenario = await place.table((table) => total(table) === 3);
  assert.ok(scenario.rows.some((row) => row.key === "scenario" && row.waiting === 1), "чернетка «Сьогодні» окремим варіантом");

  // Перше скасували, надіслали інше: у таблиці лише воно.
  const queued = made.rows.wl_events.find((row) => row.type === "outbox.queued" && row.meta.outreachId === "o-1");
  made.rows.wl_events.push({ id: "cancel", account_id: queued.account_id, type: "outbox.cancelled", meta: { replyId: queued.id }, created_at: new Date().toISOString() });
  assert.equal(total(await place.table()), 2, "скасоване надісланим не є");
  assert.equal((await place.send(1, "Another opening line typed by the person themselves today")).status, 201);
  const after = await place.table((table) => total(table) === 3);
  assert.deepEqual(after.rows.map((row) => [row.key, row.waiting]).sort(), [["own", 2], ["scenario", 1]]);
});

test("старі записи без кампанії: окремий рядок, жоден не зник", async (t) => {
  const made = seed({ people: 4 });
  const old = (contactId, frame) => ({ at: "2026-12-17T10:00:00.000Z", contactId, name: contactId, channel: "linkedin", productId: "", frame, frameLabel: frame, signal: "", tactic: null });
  made.state.frameLedger = [old("x1", "A"), old("x2", "A"), old("x3", "V")];
  const place = await stand(made);
  t.after(() => place.close());
  await place.send(1, draftText("A", "Person 1"), "triage");
  const table = await place.table((answer) => total(answer) === 4);
  assert.deepEqual(table.rows.filter((row) => !row.campaign).map((row) => [row.key, row.sent]), [["A", 2], ["V", 1]]);
  assert.equal(table.rows.at(-1).campaign, null, "унизу, після кампаній");
  assert.match(framesTableHtml(table), /Без кампанії/);
  const picked = (await place.call("/api/triage/frames?productId=other")).body;
  assert.deepEqual([picked.rows, picked.hidden], [[], 4], "вибраний продукт не ховає записи мовчки");
  assert.match(framesTableHtml(picked), /або без нього: 4/);
});

test("запис в облік не вдався: повідомлення йде, а над таблицею видно, що облік неповний", async (t) => {
  const made = seed({ people: 4 });
  const place = await stand(made);
  t.after(() => place.close());
  place.refuse.contact_folder_memberships = 500;
  const sent = await place.send(1, draftText("A", "Person 1"), "triage");
  assert.equal(sent.status, 201);
  assert.equal(made.rows.wl_events.filter((row) => row.type === "outbox.queued").length, 1, "повідомлення в черзі");
  const table = await place.table((answer) => answer.gaps && answer.rows.length);
  assert.equal(table.gaps.count, 1);
  assert.deepEqual(table.rows.map((row) => [row.campaign, row.waiting]), [[null, 1]], "людина не зникла, лише без кампанії");
  assert.match(framesTableHtml(table), /Облік неповний, випадків: 1\. Повідомлення пішло/);
  let saved;
  for (let turn = 0; turn < 40 && !saved?.frameLedgerGaps; turn += 1) { saved = await readSavedState(place.statePath); await new Promise((resolve) => setTimeout(resolve, 50)); }
  assert.equal(saved.frameLedgerGaps.count, 1, "попередження переживає перезапуск");

  place.refuse.contacts = 500;
  assert.match((await place.table((answer) => answer.warnings.length)).warnings.join(" "), /Статуси CRM не прочитались/);
});

test("диск не прийняв запис: повідомлення йде, таблиця каже про це і до перезапуску, і після", async (t) => {
  const made = seed({ people: 4 });
  const place = await stand(made);
  t.after(() => place.close());
  const onDisk = async () => (await readSavedState(place.statePath)).frameLedger?.length || 0;
  await place.send(1, draftText("A", "Person 1"), "triage");
  for (let turn = 0; turn < 60 && await onDisk() < 1; turn += 1) await new Promise((resolve) => setTimeout(resolve, 50));
  assert.deepEqual((await place.table()).warnings, [], "поки все пишеться, попереджень немає");

  // На місці файлу стану папка: запис не проходить і від root, яким тести йдуть на сервері.
  const kept = `${place.statePath}.kept`;
  await rename(place.statePath, kept);
  await mkdir(place.statePath);
  assert.equal((await place.send(2, draftText("V", "Person 2"), "triage")).status, 201, "повідомлення йде");
  const broken = await place.table((answer) => total(answer) === 2 && answer.warnings.length);
  assert.match(framesTableHtml(broken), /Облік неповний: диск не приймає запис \([A-Z]+\)/);

  // Перезапуск стирає незбережене, а черга LinkedIn його пам'ятає. Минула хвилина.
  await place.restart(async () => { await rmdir(place.statePath); await rename(kept, place.statePath); });
  for (const row of made.rows.wl_events) if (row.type === "outbox.queued" && row.meta.outreachId === "o-2") row.created_at = new Date(Date.now() - 90_000).toISOString();
  const after = await place.table();
  assert.equal(total(after), 1);
  assert.match(framesTableHtml(after), /Облік неповний: 1 перших повідомлень LinkedIn/);

  // Скасоване загубленим не є.
  const lost = made.rows.wl_events.find((row) => row.type === "outbox.queued" && row.meta.outreachId === "o-2");
  made.rows.wl_events.push({ id: "cancel-2", account_id: lost.account_id, type: "outbox.cancelled", meta: { replyId: lost.id }, created_at: new Date().toISOString() });
  assert.deepEqual((await place.table()).warnings, []);
});

test("людина без кампанії лідгена, яку поставила в друзі кампанія запитів, лягає в ту кампанію", async (t) => {
  const made = seed({ people: 4 });
  made.rows.contact_folder_memberships = [];
  made.rows.wl_events.push({ id: "fed", account_id: "acc-1", type: "invite.requested", created_at: "2026-12-20T10:00:00.000Z", meta: { source: "campaign", outreachId: "o-1", campaignId: "w-1", campaignName: "Запити Stelemind" } });
  const place = await stand(made);
  t.after(() => place.close());
  await place.send(1, draftText("A", "Person 1"));
  assert.equal((await place.table((answer) => total(answer) === 1)).rows[0].campaign, "Запити Stelemind");
});

test("другий лист тій самій людині не рахується; у кампанії людина стоїть раз, за першим повідомленням", () => {
  const ledger = [];
  const campaign = { id: "k", name: "Агенції" };
  const drafts = { productId: "p", frame: { id: "A", label: "А" } };
  assert.equal(recordFrameSend(ledger, frameSendEntry({ contactId: "c", channel: "linkedin", campaign, drafts, outreachId: "o", replyId: "r" })), true);
  assert.equal(recordFrameSend(ledger, frameSendEntry({ contactId: "c", channel: "linkedin", campaign, drafts, outreachId: "o", replyId: "r" })), false);
  assert.equal(recordFrameSend(ledger, frameSendEntry({ contactId: "c", channel: "email", campaign, drafts: { ...drafts, frame: { id: "V", label: "В" } } })), true);
  assert.equal(recordFrameSend(ledger, frameSendEntry({ contactId: "c", channel: "email", campaign, drafts })), false);
  assert.deepEqual(frameTable(ledger).map((row) => [row.key, row.sent]), [["A", 1]]);
});

test("чернетку впізнаємо підправленою, чужий текст ні", () => {
  assert.equal(writtenFrom("Hi Ann, saw your post on hiring. Thanks!", "Hi Ann, saw your post on hiring analysts"), true);
  assert.equal(writtenFrom("Good evening, quick question about invoices", "Hi Ann, saw your post on hiring analysts"), false);
  assert.equal(writtenFrom("", ""), false);
});
