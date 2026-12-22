import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

/**
 * Марко 19.10 (таск 02cb2276): «назву сторінки зверху можна забрати, це звільнить місце»
 * і «деякі списки дуже розтягуються донизу, замість робочого скролу».
 */

const grammar = readFileSync(new URL("../app/styles/grammar.css", import.meta.url), "utf8");
const work = readFileSync(new URL("../app/screens/work.js", import.meta.url), "utf8");
const leads = readFileSync(new URL("../app/screens/mail-leads.js", import.meta.url), "utf8");

test("the page title is gone on a computer; the bar shows only when there is a status line", () => {
  // З 20.10 — на будь-якій ширині, і на телефоні теж (Марко: «ок»).
  assert.match(grammar, /\n\.topbar h1 \{ display: none; \}\n\.topbar:has\(#workspaceMeta\[hidden\]\) \{ display: none; \}/);
});

test("long lists scroll inside their block instead of stretching the page", () => {
  const rule = grammar.slice(grammar.indexOf(".scroll-list,"), grammar.indexOf("}", grammar.indexOf(".scroll-list,")));
  for (const selector of [".work-plan-list", ".work-rows", ".warmup-list-panel .table-wrap", ".leads-table-wrap", ".unibox-list", ".pitch-list"]) assert.ok(rule.includes(selector), selector);
  assert.match(rule, /max-height: min\(560px, 62vh\);\n  overflow-y: auto;/);
  assert.match(work, /<div class="work-rows scroll-list"/);
  assert.match(leads, /class="table-wrap leads-table-wrap"/);
});

// Суддя 19.10 (коло 1): позиція прокрутки не губиться після дій і автооновлення;
// на телефоні черга «До роботи» й список розмов теж гортаються всередині себе.
import { loadMain } from "./app-main-excerpt.mjs";

test("a list that is redrawn keeps where it was scrolled to", () => {
  const { get } = loadMain(["keepScroll"]);
  const elements = { ".work-rows": { scrollTop: 840 }, ".work-plan-list": { scrollTop: 0 } };
  const root = { querySelector: (selector) => elements[selector] || null };
  const restore = get("keepScroll")(root, [".work-rows", ".work-plan-list"]);
  // Перемальовано: нові елементи стартують з нуля.
  elements[".work-rows"] = { scrollTop: 0 };
  elements[".work-plan-list"] = { scrollTop: 0 };
  restore();
  assert.equal(elements[".work-rows"].scrollTop, 840);
  assert.equal(elements[".work-plan-list"].scrollTop, 0);
});

test("По днях, ліди пошти і черга «До роботи» перемальовуються з keepScroll; на телефоні списки мають свою висоту", () => {
  // «Звіт команди» з 22.12 міняє лише змінене (patchHtml): список той самий вузол, доки той самий день, людина й фільтр.
  assert.match(work, /patchHtml\(root, /);
  assert.doesNotMatch(work, /\.innerHTML = /);
  assert.match(work, /const key = \[viewDate\(\), work\.user, work\.filter\]\.join\("\|"\);/);
  // «Ліди» таблицю не перестворюють: patchHtml міняє рядки на місці, і прокрутка лишається сама.
  assert.match(leads, /patchHtml\(document\.getElementById\(id\), html\(\)\)/);
  assert.doesNotMatch(leads, /document\.getElementById\(id\)\.innerHTML/);
  const today = readFileSync(new URL("../app/screens/today.js", import.meta.url), "utf8");
  // «До роботи» з 22.12 теж міняє лише змінене: список і розмова — ті самі вузли з тією самою прокруткою.
  assert.match(today, /patchHtml\(host, screenHtml\(\)\);/);
  assert.doesNotMatch(today, /\.innerHTML = /);
  const todayCss = readFileSync(new URL("../app/styles/today.css", import.meta.url), "utf8");
  const inboxCss = readFileSync(new URL("../app/styles/inbox.css", import.meta.url), "utf8");
  assert.match(todayCss, /@media \(max-width: 900px\) \{\n  \.today-queue \{ max-height: 60vh; overflow-y: auto; \}/);
  assert.match(inboxCss, /@media \(max-width: 900px\) \{\n  \.inbox-list \{ max-height: 65vh; overflow-y: auto; \}\n\}/);
});

test("the cold-mail list on «Вхідні» scrolls inside itself and reaches the bottom of the screen (owner 03.11)", () => {
  const inbox = readFileSync(new URL("../app/styles/mail-inbox.css", import.meta.url), "utf8");
  assert.match(inbox, /#unibox \.unibox-list \{\n  max-height: max\(320px, calc\(100dvh - 150px\)\);\n  overflow-y: auto;/);
});

test("a conversation somebody on the team already read has an open, muted envelope; unread — the closed one (owner 03.11)", () => {
  const screen = readFileSync(new URL("../app/screens/mail-inbox.js", import.meta.url), "utf8");
  const inbox = readFileSync(new URL("../app/styles/mail-inbox.css", import.meta.url), "utf8");
  assert.match(screen, /if \(row\.unread\) return '<span class="unibox-icon is-mail"[^']*><i data-lucide="mail"><\/i><\/span>';/);
  assert.match(screen, /return '<span class="unibox-icon is-read"[^']*><i data-lucide="mail-open"><\/i><\/span>';/);
  assert.match(inbox, /\.unibox-icon\.is-read \{/);
  // A bounce read by somebody is muted too, with its crossed envelope.
  assert.match(screen, /: '<span class="unibox-icon is-read" title="Не доставлено · прочитано"><i data-lucide="mail-x"><\/i><\/span>';/);
});
