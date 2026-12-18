import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";

// Таск 71e65fa0: «Запити в друзі» як перший крок на «Нових ліди».
const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

test("the new-leads screen has the invites step above the conveyor", () => {
  const html = read("app/index.html");
  assert.ok(html.indexOf('id="invitesStep"') > 0 && html.indexOf('id="invitesStep"') < html.indexOf('id="triageGate"'));
  assert.match(read("app/screens/new-contacts.js"), /openInvitesStep/);
});

test("the step shows quota and every state a request can be in", () => {
  const screen = read("app/screens/invites-step.js");
  for (const word of ["у черзі", "надіслано", "прийнято", "відхилено", "протерміновано"]) assert.ok(screen.includes(word), word);
  assert.match(screen, /connectsLeft/);
  assert.match(screen, /\/api\/warmup\/invites\/batch/);
});

test("the folder page with states only reads: no enrichment, no send, no write", () => {
  const server = read("server.mjs");
  const start = server.indexOf('url.pathname === "/api/contacts/invite-step"');
  const route = server.slice(start, server.indexOf('url.pathname === "/api/contacts")', start));
  assert.ok(start > 0);
  for (const paid of ["enrich", "prepareTriageContact", "requestFacebookLookup", ".insert(", ".update(", "requestInvite"]) {
    assert.equal(route.includes(paid), false, `${paid} must not be on the read-only page`);
  }
  for (const [status, state] of [["waiting", "queued"], ["queued", "queued"], ["pending", "sent"], ["accepted", "accepted"], ["connected", "accepted"], ["declined", "declined"], ["withdrawn", "expired"]]) {
    assert.match(server, new RegExp(`"${status}"[^\\n]*return "${state}"`), `${status} → ${state}`);
  }
});
