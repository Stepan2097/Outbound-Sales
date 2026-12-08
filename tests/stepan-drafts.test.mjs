import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { STEPAN_MOVES, nearestMoves, topicOf } from "../knowledge/stepan.mjs";
import { checkDraft, promptSummary, replyDraftMessages } from "../triage/draft-prompt.mjs";
import { draftUsageSummary, editShare } from "../state/draft-journal.mjs";
import { DEFAULT_RULES } from "../state/writing-rules.mjs";

// Таск dae44e78: чернетки Outbound пишуться за правилами Степана і найближчими ходами.

test("бібліотека: 27 ходів і 21 заперечення, кожне з результатом дзвінок або продаж", () => {
  assert.equal(STEPAN_MOVES.filter((move) => move.type === "move").length, 27);
  assert.equal(STEPAN_MOVES.filter((move) => move.type === "objection").length, 21);
  for (const move of STEPAN_MOVES) {
    assert.match(move.result, /дзвінок|продаж/, move.id);
    assert.ok(move.situation && move.reply, move.id);
  }
  assert.equal(new Set(STEPAN_MOVES.map((move) => move.id)).size, STEPAN_MOVES.length);
});

test("у бібліотеці немає особистих даних: пошт, посилань, міток знеособлення", () => {
  const text = readFileSync(new URL("../knowledge/stepan/moves.json", import.meta.url), "utf8");
  assert.doesNotMatch(text, /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/);
  assert.doesNotMatch(text, /https?:\/\/|www\.|t\.me\/|linkedin\.com\/in/i);
  assert.doesNotMatch(text, /\[(PERSON|COMPANY|EMAIL|PHONE|LINK|HANDLE)_\d+\]/);
});

test("найближчі ходи: від 3 до 5, на питання про ціну першим іде хід про ціни", () => {
  const conversation = [
    { from: "us", text: "Hey, nice to connect! Do you work with iGaming? What traffic sources are you using?" },
    { from: "them", text: "Mostly Facebook to PWA. Can you send me details and prices?" }
  ];
  const moves = nearestMoves({ conversation, contact: { position: "Head of media buying" }, kind: "reply", limit: 4 });
  assert.equal(moves.length, 4);
  assert.match(moves[0].situation, /ціни/);
  assert.equal(nearestMoves({ conversation, limit: 9 }).length, 5);
  assert.equal(nearestMoves({ conversation, limit: 1 }).length, 3);
});

test("найближчі ходи: лід мовчить, ходи про паузу й повернення", () => {
  const conversation = [
    { from: "them", text: "Sounds interesting, let's talk later" },
    { from: "us", text: "Sure, when would suit you?" }
  ];
  const moves = nearestMoves({ conversation, kind: "follow-up" });
  assert.ok(moves.some((move) => /пауз|загуб|холодний|дотик|зайнят|пізніше/.test(move.situation + move.whatWasReplied)), JSON.stringify(moves.map((m) => m.id)));
});

test("тема розмови визначається за словами", () => {
  assert.equal(topicOf("We run a casino brand, deposits and FTD"), "igaming");
  assert.equal(topicOf("rewarded UA for our mobile games, CPI"), "inapp");
});

test("запит: правила, ходи, картка «Смислів» і персона доходять до моделі", () => {
  const moves = nearestMoves({ conversation: [{ from: "them", text: "what do you do?" }] });
  const product = { id: "fb-training", name: "Blackhat Meta training", pitch: "p", sendInDm: [{ label: "Playbook", url: "https://example.org/playbook" }] };
  const messages = replyDraftMessages({ kind: "reply", rules: DEFAULT_RULES.linkedin, moves, product, writingAs: { name: "Chloe Martin" }, conversation: [{ from: "them", text: "what do you do?" }] });
  const payload = JSON.parse(messages[1].content);
  assert.equal(payload.rules, DEFAULT_RULES.linkedin);
  assert.equal(payload.moves.length, moves.length);
  assert.equal(payload.product.id, "fb-training");
  assert.equal(payload.writingAs.name, "Chloe Martin");
  // Д3: інструкція більше не забороняє посилання, яких дані вимагають: лише з sendInDm.
  assert.match(messages[0].content, /only if it appears in product\.sendInDm/);
  assert.doesNotMatch(messages[0].content, /no links or emoji/);
  const summary = promptSummary({ kind: "reply", rules: DEFAULT_RULES.linkedin, rulesIsDefault: true, moves, product, writingAs: { name: "Chloe" }, conversation: [{}] });
  assert.equal(summary.rules.source, "default:stepan");
  assert.deepEqual(summary.moves, moves.map((move) => move.id));
  assert.equal(summary.product.id, "fb-training");
  assert.equal(summary.writingAs, "set");
});

test("типові правила LinkedIn: манера Степана, роль персони і чого не пишемо", () => {
  const rules = DEFAULT_RULES.linkedin;
  assert.match(rules, /persona/);
  assert.match(rules, /Never write: prices or product names that are not in the product card/);
  assert.match(rules, /promised results/);
  assert.match(rules, /names of our clients/);
  assert.ok(rules.length < 6000);
});

test("перевірка чернетки: чуже посилання, заповнювач, чужий підпис", () => {
  const product = { sendInDm: [{ url: "https://example.org/playbook" }] };
  assert.deepEqual(checkDraft("Here is the playbook: https://example.org/playbook", { kind: "reply", product }), []);
  assert.equal(checkDraft("See https://other.site/x", { kind: "reply", product }).length, 1);
  assert.equal(checkDraft("Here is the playbook: https://example.org/playbook", { kind: "follow-up", product }).length, 1);
  assert.equal(checkDraft("Hey {name}, how is the week going?", { kind: "follow-up" }).length, 1);
  assert.equal(checkDraft("Hey Tom, how is the week going?\nAnna", { kind: "follow-up", writingAs: { name: "Chloe Martin" } }).length, 1);
  assert.deepEqual(checkDraft("Hey Tom, how is the week going?\nChloe", { kind: "follow-up", writingAs: { name: "Chloe Martin" } }), []);
  assert.deepEqual(checkDraft("", {}), ["The text is empty."]);
});

test("частка чернеток без правок", () => {
  const now = Date.parse("2026-12-07T12:00:00Z");
  const at = "2026-12-06T10:00:00Z";
  const rows = [
    { type: "sent", at, hadDraft: true, unchanged: true, changedShare: 0, kind: "reply" },
    { type: "sent", at, hadDraft: true, unchanged: false, changedShare: 0.1, kind: "reply" },
    { type: "sent", at, hadDraft: true, unchanged: false, changedShare: 0.6, kind: "follow-up" },
    { type: "sent", at, hadDraft: false, unchanged: false, changedShare: 1 },
    { type: "sent", at: "2026-10-01T10:00:00Z", hadDraft: true, unchanged: true, changedShare: 0 }
  ];
  const usage = draftUsageSummary(rows, { days: 30, now });
  assert.equal(usage.sent, 4);
  assert.equal(usage.withDraft, 3);
  assert.equal(usage.unchanged, 1);
  assert.equal(usage.minorEdits, 1);
  assert.equal(usage.rewritten, 1);
  assert.equal(usage.unchangedShare, 0.33);
  assert.equal(editShare("a b c d", "a b c d"), 0);
  assert.equal(editShare("a b c d", "a b x d"), 0.25);
});

test("облік відправки нічого не надсилає: маршрут лише пише журнал", () => {
  const server = readFileSync(new URL("../server.mjs", import.meta.url), "utf8");
  const route = server.slice(server.indexOf('url.pathname === "/api/drafts/sent"'), server.indexOf('url.pathname === "/api/drafts/usage"'));
  assert.match(route, /logDraftSent/);
  assert.doesNotMatch(route, /queueReply|first-messages\/send|inbox\/reply|outbox/);
  const writer = server.slice(server.indexOf("async function writeTodayDraft"), server.indexOf("/** The workspace lead that came from this CRM contact"));
  assert.match(writer, /nearestMoves\(/);
  assert.match(writer, /replyProductForPrompt\(/);
  assert.match(writer, /logDraftPrompt\(/);
  assert.doesNotMatch(writer, /queueReply|sendMessage/);
});

test("чернетка лише про ADvantage: AdAction і ZM Apps ловить перевірка, у ходах їх немає", () => {
  for (const text of ["We also run AdAction value exchange for apps.", "ZM Apps could help with that.", "Our ZM-Apps team"]) {
    assert.ok(checkDraft(text, { kind: "reply" }).some((issue) => issue.includes("AdAction")), text);
  }
  assert.deepEqual(checkDraft("Got it, thanks. Which traffic sources do you run now?", { kind: "reply" }), []);
  assert.ok(!/adaction|zm ?-?apps/i.test(JSON.stringify(STEPAN_MOVES)));
  assert.match(replyDraftMessages({})[0].content, /Never name or offer AdAction or ZM Apps/);
});
