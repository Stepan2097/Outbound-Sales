import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";

// Павло 11.12: «не зберігається сторінка … при перезавантажені воно не може нічого збиватися особливо текст
// виправлений». Workspace тримає відкриту розмову, акаунт, фільтр, пошук і ненадіслані тексти в браузері.
const source = await readFile(new URL("../app/screens/today.js", import.meta.url), "utf8");

test("текст відповіді пишеться в сховище браузера на кожну правку і повертається після перезавантаження", () => {
  const input = source.slice(source.indexOf('if (event.target?.id === "todayText") {'), source.indexOf('if (event.target?.id === "todayText") {') + 700);
  assert.match(input, /persistWorkspace\(\)/);
  assert.match(source, /window\.localStorage\.setItem\(WORKSPACE_KEY/);
  assert.match(source, /for \(const \[pingId, text\] of savedWorkspace\.drafts\) if \(!today\.drafts\.has\(pingId\)\) today\.drafts\.set\(pingId, text\);/);
  // Відкритий лід бере свій збережений текст раніше за чернетку моделі.
  assert.match(source, /today\.text = today\.drafts\.get\(pingId\) \|\| detail\.draft\?\.text \|\| "";/);
});

test("після перезавантаження відкривається та сама розмова, акаунт, фільтр і пошук", () => {
  assert.match(source, /Object\.assign\(today, \{ account: savedWorkspace\.account, search: savedWorkspace\.search, blockFilter: savedWorkspace\.blockFilter, restoreSelected: savedWorkspace\.selected \}\)/);
  // Навіть коли після дії людина вже вийшла з черги: пінг читається за id, у списку — «Відкрита зараз».
  assert.match(source, /if \(restoring\) next = restoring;[\s\S]{0,200}if \(next !== today\.selected\) switchTo\(next\);/);
  assert.match(source, /Відкрита зараз/);
  assert.match(source, /function render\(\) \{\n  persistWorkspace\(\);/);
});

test("модуль екрана завантажується: збережене читається вже після оголошень (11.12 прод показав порожню сторінку через TDZ)", () => {
  const read = source.indexOf("const savedWorkspace = readWorkspace();");
  const use = source.indexOf("function applySavedWorkspace()");
  assert.ok(read > 0 && use > read, "застосування збереженого стоїть після const savedWorkspace");
  assert.ok(source.indexOf("const WORKSPACE_KEY") < read && source.indexOf("const DRAFT_KEEP_MS") < read && source.indexOf("const today = {") < use);
});

test("збережене належить тому, хто увійшов: інший вхід у тому ж браузері його не отримує", () => {
  assert.match(source, /scope: getCacheScope\(\),/);
  assert.match(source, /savedWorkspace\.scope && savedWorkspace\.scope !== getCacheScope\(\)\)\) return;/);
});

test("«Усі розмови»: відкрита розмова і ненадіслані відповіді теж переживають перезавантаження", async () => {
  const inbox = await readFile(new URL("../app/screens/inbox.js", import.meta.url), "utf8");
  assert.match(inbox, /const INBOX_KEY = "outbound\.inbox\.v1";/);
  assert.match(inbox, /const reopen = applySavedInbox\(\);\n      if \(reopen && !pendingUnreadAccount && warmupState\.inbox\.openThreadKey === null\) openWarmupThread\(reopen\.accountId, reopen\.threadKey\);/);
  const input = inbox.slice(inbox.indexOf('getElementById("warmupInboxReplyText")?.addEventListener("input"'));
  assert.match(input.slice(0, 500), /persistInbox\(\)/);
  assert.match(inbox, /saved\.scope && saved\.scope !== getCacheScope\(\)/);
});

test("«Головна»: місце в папці, пропущені й виправлені руками тексти картки переживають перезавантаження", async () => {
  const triage = await readFile(new URL("../app/screens/home-triage.js", import.meta.url), "utf8");
  assert.match(triage, /const TRIAGE_KEY = "outbound\.triage\.v1";/);
  assert.match(triage, /applySavedTriage\(\);\n  if \(triage\.folderId && \(!triage\.item \|\| triage\.preview\)\) await loadNext\(\);/);
  assert.match(triage, /fillTexts\(item\);\n    restoreSavedTexts\(item\.contact\?\.id\);/);
  assert.match(triage, /export function renderTriage\(\) \{\n  persistTriage\(\);/);
  // Лише для тієї самої папки і того самого входу.
  assert.match(triage, /saved\.folderId && saved\.folderId === triage\.folderId/);
  assert.match(triage, /saved\.scope && saved\.scope !== getCacheScope\(\)/);
});
