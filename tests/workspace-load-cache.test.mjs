import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";

// Павло 11.12: «сторінка Workspace довго завантажується після перезавантаження». Workspace при відкритті
// сам просить чернетку (POST), і сервер вважав це зміною людини: кеш усіх екранів викидався, список
// розмов складався заново до 3 с на кожне відкриття.
test("чернетка від моделі, яку Workspace просить сам при відкритті, не викидає кеш екранів", async () => {
  const source = await readFile(new URL("../server.mjs", import.meta.url), "utf8");
  const line = source.split("\n").find((row) => row.startsWith("const NOT_A_CHANGE = new Set("));
  assert.ok(line, "список запитів, що не є зміною, є");
  for (const path of ["/api/today/draft", "/api/warmup/first-messages/draft"]) assert.ok(line.includes(`"${path}"`), path);
  const today = await readFile(new URL("../app/screens/today.js", import.meta.url), "utf8");
  assert.ok(today.includes('"/api/today/draft"') && today.includes('"/api/warmup/first-messages/draft"'), "клієнт просить саме ці адреси");
});

test("список розмов Workspace не викидає чужий запис: його старить, а свою зміну розмов видно одразу", async () => {
  process.env.ANSWER_CACHE_IN_TESTS = "1";
  const { cachedAnswer, noteWrite, forgetAnswers } = await import(`../state/answer-cache.mjs?t=${Date.now()}`);
  let made = 0;
  const make = async () => { made += 1; return made; };
  assert.equal(await cachedAnswer("threads|*", make, { everyWrite: false }), 1);
  noteWrite(); // чиясь чернетка чи позначка в іншій картці
  assert.equal(await cachedAnswer("threads|*", make, { everyWrite: false }), 1, "відповідь одразу, з кешу, а не 2–3 с нового складання");
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(made, 2, "за нею список складено заново у фоні");
  assert.equal(await cachedAnswer("threads|*", make, { everyWrite: false }), 2, "наступний погляд уже з чужою зміною");
  forgetAnswers("threads|"); // своя зміна розмов: прочитано, прив'язка
  assert.equal(await cachedAnswer("threads|*", make, { everyWrite: false }), 3, "своя зміна не відповідається старим списком");
  // Решта екранів, як і раніше: запис людини викидає їх одразу.
  let other = 0;
  const makeOther = async () => { other += 1; return other; };
  assert.equal(await cachedAnswer("screen", makeOther), 1);
  noteWrite();
  assert.equal(await cachedAnswer("screen", makeOther), 2);
  delete process.env.ANSWER_CACHE_IN_TESTS;
});

test("позначка «прочитано» й прив'язка контакту викидають кешований список розмов самі", async () => {
  const source = await readFile(new URL("../warmup/inbox.mjs", import.meta.url), "utf8");
  const body = (name) => source.slice(source.indexOf(`function ${name}(`), source.indexOf("\n}\n", source.indexOf(`function ${name}(`)));
  assert.match(body("markRead"), /reviseAnswers\("threads\|", seen\)[\s\S]*reviseAnswers\("inbox-view\|"/);
  assert.match(body("markContact"), /forgetThreadList\(\)/);
  assert.match(source, /cachedAnswer\(`threads\|\$\{accountId \|\| "\*"\}`[\s\S]{0,400}\{ everyWrite: false, wait \}\)/);
});

test("сторінка бере легкий /api/state: без лідів і рядків витрат, яких інтерфейс не читає (3,5 МБ із 3,9)", async () => {
  const core = await readFile(new URL("../app/core.js", import.meta.url), "utf8");
  assert.doesNotMatch(core, /api\("\/api\/state"\)/);
  const server = await readFile(new URL("../server.mjs", import.meta.url), "utf8");
  assert.match(server, /publicState\(\{ lite: url\.searchParams\.get\("lite"\) === "1" \}\)/);
  assert.match(server, /prospects: lite \? \[\] : state\.prospects\.map/);
  assert.match(server, /usage: lite \? \[\] : state\.usage,/);
  // Інтерфейс справді не читає їх зі стану.
  const { readdir } = await import("node:fs/promises");
  const files = ["app/core.js", "app/main.js", ...(await readdir(new URL("../app/screens/", import.meta.url))).filter((name) => name.endsWith(".js")).map((name) => `app/screens/${name}`)];
  for (const file of files) {
    const text = await readFile(new URL(`../${file}`, import.meta.url), "utf8");
    assert.doesNotMatch(text, /state\??\.(prospects|usage)\b/, file);
  }
});

test("готовий список розмов складається зі свіжих частин: застаріла частина чекається, а не береться як є", async () => {
  const { allTableWrites } = await import("../warmup/rest.mjs");
  assert.equal(typeof allTableWrites(), "number");
  process.env.ANSWER_CACHE_IN_TESTS = "1";
  try {
    const { cachedAnswer: kept } = await import("../state/answer-cache.mjs");
    let made = 0;
    const make = async () => ++made;
    assert.equal(await kept("part|wait", make, { ttlMs: 0, everyWrite: false }), 1);
    await new Promise((resolve) => setTimeout(resolve, 5));
    assert.equal(await kept("part|wait", make, { ttlMs: 0, everyWrite: false, wait: true }), 2);
  } finally { delete process.env.ANSWER_CACHE_IN_TESTS; }
});

test("«прочитано» видно в готовому списку одразу, а складання, почате до позначки, її не стирає", async () => {
  process.env.ANSWER_CACHE_IN_TESTS = "1";
  try {
    const { cachedAnswer, reviseAnswers } = await import(`../state/answer-cache.mjs?revise=${Date.now()}`);
    const tick = () => new Promise((resolve) => setTimeout(resolve, 5));
    let read = false;
    let release = null;
    const ask = (make) => cachedAnswer("threads|*", make, { ttlMs: 0, everyWrite: false });
    assert.deepEqual(await ask(async () => [{ unread: true }]), [{ unread: true }]);
    await tick();
    await ask(() => new Promise((resolve) => { release = () => resolve([{ unread: true }]); }));
    await tick();
    read = true;
    reviseAnswers("threads|", (list) => { list[0].unread = false; });
    release();
    await tick();
    assert.deepEqual(await ask(async () => [{ unread: !read, fresh: true }]), [{ unread: false }], "одразу з позначкою");
    await tick();
    assert.deepEqual(await ask(async () => []), [{ unread: false, fresh: true }], "за нею список складено заново");
  } finally { delete process.env.ANSWER_CACHE_IN_TESTS; }
});
