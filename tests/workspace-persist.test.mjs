import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";

// Павло 11.12: «не зберігається сторінка … при перезавантажені воно не може нічого збиватися особливо текст
// виправлений». Workspace тримає відкриту розмову, акаунт, фільтр, пошук і ненадіслані тексти в браузері.
const source = await readFile(new URL("../app/screens/today.js", import.meta.url), "utf8");

test("текст відповіді пишеться в сховище браузера на кожну правку і повертається після перезавантаження", () => {
  const input = source.slice(source.indexOf('if (event.target?.id === "todayText") {'), source.indexOf('if (event.target?.id === "todayText") {') + 300);
  assert.match(input, /persistWorkspace\(\)/);
  assert.match(source, /window\.localStorage\.setItem\(WORKSPACE_KEY/);
  assert.match(source, /today\.drafts = savedWorkspace\.drafts;/);
  // Відкритий лід бере свій збережений текст раніше за чернетку моделі.
  assert.match(source, /today\.text = today\.drafts\.get\(pingId\) \|\| detail\.draft\?\.text \|\| "";/);
});

test("після перезавантаження відкривається та сама розмова, акаунт, фільтр і пошук", () => {
  assert.match(source, /Object\.assign\(today, \{ account: savedWorkspace\.account, search: savedWorkspace\.search, blockFilter: savedWorkspace\.blockFilter, restoreSelected: savedWorkspace\.selected \}\)/);
  assert.match(source, /if \(today\.restoreSelected && known\.some\(\(item\) => item\.pingId === today\.restoreSelected\)\)/);
  assert.match(source, /function render\(\) \{\n  persistWorkspace\(\);/);
});

test("модуль екрана завантажується: збережене читається вже після оголошень (11.12 прод показав порожню сторінку через TDZ)", () => {
  const read = source.indexOf("const savedWorkspace = readWorkspace();");
  const use = source.indexOf("if (savedWorkspace) {");
  assert.ok(read > 0 && use > read, "if (savedWorkspace) стоїть після const savedWorkspace");
  assert.ok(source.indexOf("const WORKSPACE_KEY") < read && source.indexOf("const DRAFT_KEEP_MS") < read && source.indexOf("const today = {") < use);
});
