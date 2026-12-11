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
