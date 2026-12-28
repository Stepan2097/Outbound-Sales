import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

// Таск 0376e817 (Марко 28.12): біля акаунта 2, а під «На сьогодні» нікого: ці двоє лежали в «Перших повідомленнях».
// Справжні функції екрана виконуються на вигаданій черзі.
const source = readFileSync(new URL("../app/screens/today.js", import.meta.url), "utf8");
const cut = (start) => {
  const from = source.indexOf(start);
  assert.ok(from >= 0, start);
  return source.slice(from, source.indexOf("\n}\n", from) + 3);
};
const line = (name) => source.match(new RegExp(`^const ${name} = .*;$`, "m"))[0];
const names = ["silentItems", "backlogItems", "allItems", "visible", "filterItems", "visibleUnlinked", "accountChipsHtml", "emptyHtml", "queueHtml", "backlogHtml"];

const person = (pingId, accountId, reason, more = {}) => ({ pingId, accountId, accountName: `Акаунт ${accountId}`, name: `Людина ${pingId}`, reason, reasonTitle: "", ...more });
function screen(over = {}) {
  const today = {
    account: "", search: "", blockFilter: "", error: "", scope: "all", backlogPick: new Set(),
    data: {
      today: "2026-12-28", canSeeAll: true,
      blocks: {
        replies: [person("r1", "a", "reply", { stale: true }), person("r2", "b", "reply")],
        first: [person("f1", "c", "first"), person("f2", "c", "first")],
        overdue: [],
        today: [person("t1", "a", "silent"), person("t2", "a", "silent")]
      },
      later: [person("l1", "b", "silent")]
    },
    ...over
  };
  const blocks = source.slice(source.indexOf("const BLOCKS = ["), source.indexOf("/** «Без відповіді»: усі"));
  const context = vm.createContext({
    today, escapeHtml: String, escapeAttr: String, openMark: () => "", dayLabel: () => "", unlinkedHtml: () => (over.unlinkedBlock || ""), notLeadMenuHtml: () => "",
    openItem: () => over.open || null, queueItem: (item) => `<i data-ping="${item.pingId}"></i>`
  });
  vm.runInContext(`${blocks}\n${names.map((name) => cut(`function ${name}(`)).join("\n")}\n${["narrowed", "laterItems"].map(line).join("\n")}\nthis.api = { accountChipsHtml, queueHtml };`, context);
  const chips = () => Object.fromEntries([...context.api.accountChipsHtml().matchAll(/data-account="([^"]*)".*?inbox-chip-count">(\d+)</g)].map((m) => [m[1], Number(m[2])]));
  const rows = () => (context.api.queueHtml().replace(/<details[\s\S]*?<\/details>/g, "").match(/data-ping=|data-key="backlog:/g) || []).length;
  return { today, chips, rows, html: () => context.api.queueHtml() };
}

test("у кожному фільтрі число біля акаунта дорівнює кількості людей у списку", () => {
  const { today, chips, rows } = screen();
  for (const filter of ["", "replies", "first", "today", "silent", "backlog"]) {
    today.blockFilter = filter;
    today.account = "";
    assert.deepEqual(Object.keys(chips()).sort(), ["", "a", "b", "c"], `${filter}: акаунт не зникає, навіть коли в нього нуль`);
    for (const account of ["", "a", "b", "c"]) {
      today.account = account;
      assert.equal(chips()[account], rows(), `фільтр «${filter}», акаунт «${account}»`);
    }
  }
});

test("порядок кнопок акаунтів однаковий у всіх фільтрах", () => {
  const { today, chips } = screen();
  const order = Object.keys(chips());
  for (const filter of ["replies", "first", "today", "silent"]) { today.blockFilter = filter; assert.deepEqual(Object.keys(chips()), order); }
});

test("порожньо через фільтр: сказано, де ці люди і скільки, і кнопка веде туди", () => {
  const { today, html } = screen({ blockFilter: "today", account: "c" });
  assert.match(html(), /у фільтрі «На сьогодні» нікого/);
  assert.match(html(), /data-today="block" data-block="first">Перші повідомлення: 2</);
  today.blockFilter = "silent";
  assert.match(html(), /data-block="first">Перші повідомлення: 2</, "«Без відповіді» теж");
  today.blockFilter = "backlog";
  assert.match(html(), /data-block="first">Перші повідомлення: 2</, "«Бекліг» теж");
  // Пошук враховано: показано лише тих, кого він знайде.
  Object.assign(today, { blockFilter: "today", account: "", search: "Людина f1" });
  assert.match(html(), /Перші повідомлення: 1</);
  // Ніде нікого: кнопка, що була.
  today.search = "немає такого";
  assert.match(html(), /data-today="clear-filter"/);
});

test("відкрита людина поза чергою не ховає пояснення порожнього фільтра", () => {
  const { html } = screen({ blockFilter: "today", account: "c", open: person("x", "a", "first") });
  assert.match(html(), /Відкрита зараз/);
  assert.match(html(), /Перші повідомлення: 2</);
});

test("черга не прочиталась: помилка, а не «нікого» і не «все розібрано»", () => {
  const { today, html } = screen({ error: "CRM не відповідає", blockFilter: "today", account: "c" });
  assert.match(html(), /is-error">Черга не прочиталась/);
  assert.doesNotMatch(html(), /нікого/);
  Object.assign(today, { blockFilter: "", account: "" });
  today.data.blocks = { replies: [], first: [], overdue: [], today: [] };
  today.data.later = [];
  for (const canSeeAll of [true, false]) {
    Object.assign(today, { scope: "mine" });
    today.data.canSeeAll = canSeeAll;
    assert.match(html(), /Черга не прочиталась/);
    assert.doesNotMatch(html(), /розібрано|немає/);
  }
  today.error = "";
  assert.match(html(), /Сьогодні все розібрано/);
});

// Правка судді 28.12: усіх людей акаунта вже опрацьовано, вони лише в «Без відповіді».
test("«До роботи»: люди акаунта лише в «Без відповіді», тож сказано, де вони, є кнопка туди й кнопка акаунта", () => {
  const { today, html, chips, rows } = screen({ account: "d" });
  today.data.later = [person("l1", "b", "silent"), person("d1", "d", "silent"), person("d2", "d", "silent")];
  assert.match(html(), /У цього акаунта у фільтрі «До роботи» нікого/);
  assert.match(html(), /data-today="block" data-block="silent">Без відповіді: 2</);
  assert.match(html(), /Далі за планом <span class="today-count">2</, "чужих людей під вибраним акаунтом немає");
  assert.doesNotMatch(html(), /Людина l1/);
  assert.equal(chips().d, 0, "кнопка акаунта лишилась");
  today.blockFilter = "silent";
  assert.equal(chips().d, 2);
  assert.equal(rows(), 2);
  // Уся черга розібрана: те саме, а не «Сьогодні все розібрано».
  Object.assign(today, { blockFilter: "" });
  today.data.blocks = { replies: [], first: [], overdue: [], today: [] };
  assert.match(html(), /Без відповіді: 2</);
  assert.equal(chips().d, 0);
  // Без вибраного акаунта пояснювати нічого.
  today.account = "";
  assert.doesNotMatch(html(), /today-empty/);
  assert.match(html(), /today-count">3</);
});

test("людина акаунта лише з пізнішою датою: з фільтра ведемо в «До роботи», а там сказано, що вона нижче", () => {
  const { today, html, chips } = screen({ account: "d", blockFilter: "today" });
  today.data.later = [person("d1", "d", "manual")];
  assert.match(html(), /data-block="">До роботи: 1</);
  today.blockFilter = "";
  assert.match(html(), /Є нижче/);
  assert.match(html(), /Людина d1/);
  assert.equal(chips().d, 0);
});

test("акаунт, якого в черзі вже немає зовсім, все одно видно вибраним", () => {
  assert.equal(screen({ account: "zz" }).chips().zz, 0);
});

test("панель акаунтів і картка людини є й тоді, коли в черзі лишились самі «Без відповіді»", () => {
  assert.match(source, /!\(allItems\(\)\.length \|\| narrowed\(\)\) \? "" : `<div class="today-toolbar">/);
  assert.match(source, /allItems\(\)\.length \|\| filterItems\(\)\.length \? `<div class="today-layout/);
});
