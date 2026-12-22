// «Нові ліди» відкриваються одразу (таск a4b0fdec): минулі ворота, папки й картка — до свіжої відповіді.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const source = (path) => readFile(new URL(`../app/${path}`, import.meta.url), "utf8");

test("картка зі знімка видна, але не натискається і нічого не надсилає", async () => {
  const triage = await source("screens/home-triage.js");
  assert.match(triage, /triage\.preview \? `<div class="tri-preview" inert aria-busy="true">\$\{cardHtml\(item\)\}<\/div>` : cardHtml\(item\)/);
  // Переклад — платний виклик моделі: зі знімка він не йде.
  assert.match(triage, /if \(!triage\.preview\) ensureTranslation\(\);/);
  // Знімок — лише тієї самої папки, продукту, мови й тактики.
  assert.match(triage, /card\.key !== cardKey\(\)\) return;/);
  const next = triage.slice(triage.indexOf("async function loadNext()"));
  assert.ok(next.indexOf("triage.preview = false;") < next.indexOf("watchPrep(triage.item.contact.id)"), "підготовку просить лише свіжа картка");
});

test("папки, продукти й ворота читаються разом, а не по черзі", async () => {
  assert.match(await source("screens/home-triage.js"), /await Promise\.all\(\[loadPitchProducts\(\), readFolders\(\)\]\);/);
  const gate = await source("screens/new-contacts.js");
  assert.ok(gate.indexOf("opening = openTriage()") < gate.indexOf('await api("/api/today/gate")'), "конвеєр не чекає на ворота");
  assert.match(gate, /rememberScreen\("newContactsGate", gate\)/);
});
