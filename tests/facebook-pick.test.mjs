import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";

// Павло 11.12: «тут треба додати кнопку це та людина або щось таке щоб зявилося вікно і згенерувався
// текст для цієї людини» — під «Можливі, але не підтверджені» профілями Facebook у «Головній».
const read = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");

test("кожен можливий профіль Facebook має «Це та людина», яка підтверджує і відкриває вікно з текстом", async () => {
  const screen = await read("app/screens/home-triage.js");
  assert.match(screen, /data-triage-fb-pick="\$\{escapeAttr\(row\.url\)\}"[^`]*Це та людина/);
  assert.match(screen, /button\.dataset\.triageFbPick\) return void pickFacebook/);
  assert.match(screen, /"\/api\/triage\/facebook-confirm"/);
  assert.match(screen, /"\/api\/triage\/facebook-draft"/);
  // Вікно поза карткою: перемальовування картки не закриває його і не стирає правлений текст.
  assert.match(screen, /document\.body\.append\(dialog\)/);
  assert.match(screen, /showModal\(\)/);
});

test("сервер: підтвердження бере лише профіль із можливих і пише його в базу; текст пише модель, без неї — помилка", async () => {
  const server = await read("server.mjs");
  const confirm = server.slice(server.indexOf('url.pathname === "/api/triage/facebook-confirm"'), server.indexOf('url.pathname === "/api/triage/facebook-draft"'));
  assert.match(confirm, /result\?\.possible \|\| \[\]\)\.find\(\(row\) => row\.url === /);
  assert.match(confirm, /saveFacebookToCrm\(contact\.id, picked\)/);
  assert.match(confirm, /writePersistentWorkspaceState\(\)/);
  // Маршрути всередині блоку /api/triage/ — інакше до них не дійти.
  assert.ok(server.indexOf('if (url.pathname.startsWith("/api/triage/"))') < server.indexOf('"/api/triage/facebook-confirm"'));
  const draft = server.slice(server.indexOf("async function facebookDraft("), server.indexOf("/** A workspace does not need last year's drafts"));
  assert.match(draft, /if \(!liveAiReady\(\)\) throw new Error/);
  assert.match(draft, /linkedinDraftForReference/);
});
