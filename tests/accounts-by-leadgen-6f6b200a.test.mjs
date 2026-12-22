// Таск 6f6b200a: акаунти LinkedIn закріплені за лідгенами, назва «Ім'я профілю · лідген».
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { accountLabel, setAccountNamer, standardName, technicalName } from "../warmup/account-names.mjs";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

test("назва за стандартом: ім'я профілю LinkedIn · лідген; без лідгена зрозуміла позначка", () => {
  assert.equal(standardName({ profileName: "Susana Alvarez", base: "Profile 42", leadgen: "Марко" }), "Susana Alvarez · Марко");
  assert.equal(standardName({ profileName: "Luisa Sanchez", base: "Luisa Sanchez", leadgen: "" }), "Luisa Sanchez · без лідгена");
  assert.equal(standardName({ profileName: "", base: "Profile 48- linkedin", leadgen: "Богдан" }), "Profile 48- linkedin · Богдан", "ім'я ще не прочитане: технічна назва");
  assert.equal(standardName({ profileName: "Ver la imagen de empresa de Servicio Nacional de Empleo", base: "Susana Alvarez", leadgen: "Марко" }), "Susana Alvarez · Марко", "підпис картинки замість імені не береться");
});

test("accountLabel: без іменувальника як раніше, з ним за стандартом; технічна назва окремо", () => {
  const row = { id: "a1", label: "Profile 42 - Linked", login: "" };
  setAccountNamer(null);
  assert.equal(accountLabel(row), "Profile 42 - Linked");
  setAccountNamer((account, base) => standardName({ profileName: account.id === "a1" ? "Lourdes Garibay" : "", base, leadgen: "Богдан" }));
  assert.equal(accountLabel(row), "Lourdes Garibay · Богдан");
  assert.equal(technicalName(row), "Profile 42 - Linked");
  setAccountNamer(() => { throw new Error("boom"); });
  assert.equal(accountLabel(row), "Profile 42 - Linked", "збій іменувальника не ламає список");
  setAccountNamer(null);
});

test("сервер: лідген бачить лише свої акаунти, адмін усі або «Мої» з перемикачем", () => {
  const server = read("server.mjs");
  const seer = server.slice(server.indexOf("function accountSeer("), server.indexOf("/** Акаунт LinkedIn → логін лідгена"));
  assert.match(seer, /if \(!profile\?\.id\) return null;/);
  assert.match(seer, /admin && String\(request\.headers\?\.\["x-accounts-scope"\] \|\| ""\) !== "mine"\) return null/);
  assert.match(seer, /state\.accountLeadgens \|\| \{\}\)\[String\(accountId \|\| ""\)\] === id/);
  assert.match(server, /seesAccount: accountSeer\(request\),/);
  assert.match(server, /cacheScope,\n\s+accountVisible\n/);
  assert.match(server, /nextForTriage\(\{ folderId, cursor, skip: passed, decisions, emailed, cacheScope, accountVisible \}\)/);
  // Налаштування: лише адмін.
  const route = server.slice(server.indexOf('url.pathname === "/api/accounts/assignments"'));
  assert.match(route.slice(0, 400), /profile\?\.role !== "admin"\) \{ sendJson\(response, 403/);
});

test("прогрів: Розмови, Прогрів, список акаунтів і вибір акаунта для запиту фільтруються за seesAccount", () => {
  const api = read("warmup/api.mjs");
  assert.match(api, /const held = view\.threads\.filter\(\(thread\) => sees\(thread\.accountId\)\);/);
  // Готовий список спільний для всіх, тож чиї акаунти — вирішується вже на відповіді кожному.
  assert.match(api, /const accounts = view\.accounts\.filter\(\(account\) => sees\(account\.id\)\);/);
  assert.match(api, /\.filter\(\(profile\) => \(seesAccount \? Boolean\(profile\.account && sees\(profile\.account\.id\)\) : true\)\)/);
  assert.match(api, /\.order\("created_at", \{ ascending: false \}\)\.rows\(\)\)\.filter\(\(row\) => sees\(row\.id\)\);/);
  assert.match(api, /\.neq\("status", "excluded"\)\.rows\(\)\)\.filter\(\(account\) => sees\(account\.id\)\);/);
  assert.match(api, /label: accountLabel\(account, "", account\.label\),\n\s+antyLabel: account\.label,/);
});

test("клієнт: перемикач «Мої / Усі» шле заголовок, панель у Налаштуваннях є", () => {
  const core = read("app/core.js");
  assert.ok(core.includes('getItem("outbound.accounts.scope") === "mine"') && core.includes('{ "x-accounts-scope": "mine" }'));
  const html = read("app/index.html");
  assert.match(html, /id="accountAssignPanel" hidden/);
  assert.match(html, /id="accountsScope" hidden/);
  const assign = read("app/account-assign.js");
  assert.match(assign, /node\.hidden = user\?\.role !== "admin";/);
  assert.match(assign, /\/api\/today\/leadgens/);
});

test("the first request after a restart waits for the account names, so no screen caches «login · лідген»", async () => {
  const { readFileSync } = await import("node:fs");
  const server = readFileSync(new URL("../server.mjs", import.meta.url), "utf8");
  const wait = server.indexOf("await accountNamesReady()");
  assert.ok(wait > 0, "awaited in the request handler");
  for (const route of ['url.pathname === "/api/warmup" ||', 'url.pathname === "/api/today" ||', 'url.pathname.startsWith("/api/triage/")']) {
    assert.ok(server.indexOf(route) > wait, `${route} comes after the wait`);
  }
});
