import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

/** Таск 88192844: профіль LinkedIn на картці, «Ця компанія» словами, люди лише для прогріву. */
const server = readFileSync(new URL("../server.mjs", import.meta.url), "utf8");
const card = readFileSync(new URL("../app/screens/home-triage.js", import.meta.url), "utf8");
const frames = readFileSync(new URL("../app/screens/triage-frames.js", import.meta.url), "utf8");

test("профіль LinkedIn (заголовок, посада зі стажем, «про себе») іде на картку", () => {
  assert.match(server, /profile: answer\.contact \? contactProfile\(answer\.contact\.id\) : null,/);
  assert.match(server, /return \{ headline: profile\.headline \|\| "", about: profile\.about \|\| "", current: profile\.current \|\| null/);
  assert.match(card, /\$\{profileHtml\(item\.profile \|\| triage\.prep\?\.profile\)\}/);
  assert.match(card, /about\.length > 90\s*\? `<details class="tri-profile-about" \$\{moreAttrs\("about"\)\}>/);
});

test("людина чи папка «лише для прогріву» не йде в «Нові» і не отримує платних кроків", () => {
  assert.match(server, /\["invalid", "warmup", "clear"\]\.includes\(decision\)/);
  assert.match(server, /const warmupOnly = \(contactId\) => state\.triageDecisions\[String\(contactId \|\| ""\)\]\?\.decision === "warmup";/);
  assert.match(server, /if \(warmupFolder\(args\.folderId\)\) return \{ contact: null/);
  assert.match(server, /return nextTriageContact\(\{ \.\.\.args, excludeFolders: state\.triageWarmupFolders \}\);/);
  // Кожен платний крок, що стартує сам: підготовка наперед, Facebook, фото й профіль.
  assert.match(server, /prepare: \(contact\) => \(warmupOnly\(contact\.id\) \? null : prepareTriageContact/);
  assert.match(server, /\|\| warmupOnly\(contact\.id\)\) return false;/);
  assert.match(server, /if \(!id \|\| warmupOnly\(id\) \|\| photoFetches\.has\(id\)/);
  assert.match(server, /if \(lookup\?\.state === "queued"\) Object\.assign\(lookup, \{ state: "failed", error: "Лише для прогріву: пошук знято\."/);
  assert.match(server, /triageWarmupFolders: state\.triageWarmupFolders,/);
  assert.match(card, /data-triage="warmup-only"/);
  assert.match(card, /data-triage-warmup-folder/);
});

test("«Ця компанія»: цифри без самої людини, дотики словами з акаунтом і датою, черга окремо від надісланого", () => {
  assert.match(server, /const people = everyone\.filter\(\(row\) => row\.id !== id\);/);
  assert.match(server, /queued: "запит у друзі стоїть у черзі, ще не надіслано"/);
  assert.match(server, /pending: "запит у друзі надіслано, чекає відповіді"/);
  assert.match(server, /by: `з акаунта \$\{accounts\.get\(out\.account_id\) \|\| "LinkedIn"\}`/);
  assert.match(frames, /Більше нікого з цієї компанії в нашій базі немає\./);
  assert.match(frames, /<b>Цій людині вже:<\/b>/);
  assert.doesNotMatch(frames, /з них уже писали/);
});

test("ручне надсилання з «Нових» не чекає вікна прогріву", () => {
  assert.doesNotMatch(card, /у вікні прогріву\.<\/p>' : ""/);
  assert.match(card, /ручне надсилання вікна сесій не чекає/);
});

test("правка судді: папка прогріву звіряється за членством у папках, а не за першою папкою, і без 25 обходів", async () => {
  const queue = readFileSync(new URL("../triage/queue.mjs", import.meta.url), "utf8");
  assert.match(queue, /\.in\(IN_FOLDER, folderIds\)\.in\("id", ids\.slice\(at, at \+ 100\)\)/);
  assert.match(queue, /!decided\(id\) && !warmupFriends\.has\(id\)/);
  assert.match(queue, /\|\| warmupRows\.has\(id\)\) continue;/);
  assert.doesNotMatch(server, /round < 25/);
  const { inAnyFolder } = await import("../triage/queue.mjs");
  assert.equal((await inAnyFolder([], ["f"])).size, 0);
  assert.equal((await inAnyFolder(["a"], [])).size, 0);
});
