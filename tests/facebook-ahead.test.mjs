import assert from "node:assert/strict";
import test from "node:test";

import { walkAhead } from "../triage/ahead.mjs";
import { emptyLookups, facebookSearchProfiles, queueLookup } from "../social/facebook-lookups.mjs";

/**
 * Власник 08.12: «має перевірятися автоматично і 5 наперед, і потім я по одному пройшовся, перейшов до
 * наступного, і воно по 6 вже шукай фб». Черга з десяти людей, справжня черга пошуків.
 */
const people = Array.from({ length: 10 }, (_, index) => ({ id: `c${index}`, name: `Person ${index}`, linkedin: `https://www.linkedin.com/in/person-${index}` }));
const queue = (cursor, skip) => {
  const found = people.find((person, index) => index >= cursor && !skip.includes(person.id));
  return Promise.resolve(found ? { contact: found, cursor: people.indexOf(found) + 1 } : { contact: null });
};

test("картка відкрилась: Facebook шукається для неї й п'ятьох наступних; наступна картка додає шосту", async () => {
  const store = emptyLookups();
  const prepared = [];
  const facebook = async (contact) => !queueLookup(store, { contactId: contact.id, person: { name: contact.name } }).reused;
  // Перша картка: сервер сам ставить для неї, далі п'ять наперед.
  await facebook(people[0]);
  const first = await walkAhead({ answer: { contact: people[0], cursor: 1 }, next: queue, prepare: (contact) => prepared.push(contact.id), facebook });
  assert.equal(first.queued, true);
  assert.deepEqual(store.items.map((row) => row.contactId).sort(), ["c0", "c1", "c2", "c3", "c4", "c5"]);
  assert.deepEqual(prepared, ["c1", "c2"], "листи й адреси готуються лише на двох наступних, як і раніше");

  // Перейшов до наступного (c0 пропущено): у черзі з'являється рівно одна нова людина, c6.
  await facebook(people[1]);
  const second = await walkAhead({ answer: { contact: people[1], cursor: 2 }, skip: ["c0"], next: queue, prepare: () => {}, facebook });
  assert.equal(second.queued, true);
  assert.equal(store.items.length, 7);
  assert.equal(store.items[0].contactId, "c6", "новий пошук — шостий наперед");
});

test("кінець папки: скільки є, стільки й шукаємо, без помилки", async () => {
  const store = emptyLookups();
  const facebook = async (contact) => !queueLookup(store, { contactId: contact.id, person: { name: contact.name } }).reused;
  const result = await walkAhead({ answer: { contact: people[7], cursor: 8 }, next: queue, prepare: () => {}, facebook });
  assert.equal(result.queued, true);
  assert.deepEqual(store.items.map((row) => row.contactId).sort(), ["c8", "c9"]);
});

test("агент шукає лише з профілів, які дав власник, а не з рекламних акаунтів колег", () => {
  const rows = [
    { id: "e56b2be8-c244-4fbb-bce9-73ca4f94f08b", name: "fb 1" },
    { id: "2f9096ea-3c00-443d-8458-f9f998715130", name: "fb 2" },
    { id: "23754c1c-9938-47cb-82d2-d199dad22a29", name: "BC - BetBeast 1" },
    { id: "dde9b895-c619-45a9-8f37-f875fc73606a", name: "BLCloud_SD - 100037303445023 |23.09|" }
  ];
  rows.push({ id: "85733ab5-06de-4473-a78d-eeba52e23a61", name: "Fb3 gulajpoleamis@gmail.com stelemind" });
  assert.deepEqual(facebookSearchProfiles(rows).map((row) => row.name), ["fb 1", "fb 2", "Fb3 gulajpoleamis@gmail.com stelemind"]);
  assert.deepEqual(facebookSearchProfiles(rows, "").map((row) => row.name), ["fb 1", "fb 2", "Fb3 gulajpoleamis@gmail.com stelemind"], "порожнє налаштування — ті самі три");
  assert.deepEqual(facebookSearchProfiles(rows, "23754C1C-9938-47cb-82d2-d199dad22a29, fb 2").map((row) => row.name), ["fb 2", "BC - BetBeast 1"]);
});

test("картка «Головної» не чекає запису стану на диск через пошук Facebook (суддя 11.12)", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(new URL("../server.mjs", import.meta.url), "utf8");
  const route = source.slice(source.indexOf("пошук ставиться сам, без кнопки, для цієї людини першою"), source.indexOf("void prepareAhead({ folderId, answer"));
  assert.ok(route.includes("queueTriageFacebook"), "пошук для відкритої картки ставиться");
  assert.doesNotMatch(route, /await\s+(queueTriageFacebook|writePersistentWorkspaceState)/, "відповідь картки не чекає ні черги, ні запису стану");
});
