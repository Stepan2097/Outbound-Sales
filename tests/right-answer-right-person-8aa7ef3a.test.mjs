import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

import { declaration, loadMain, mainSource } from "./app-main-excerpt.mjs";

/**
 * 22.12.2026, таск 8aa7ef3a: запізніла відповідь не лягає під новий вибір, нотатка й дія
 * лишаються за своєю людиною, а збій читання не показує «0».
 */

const settle = async () => { for (let round = 0; round < 5; round += 1) await new Promise((resolve) => setImmediate(resolve)); };

function questions() {
  const asked = [];
  const api = (path, options = {}) => new Promise((resolve, reject) => { asked.push({ path, body: options.body ? JSON.parse(options.body) : null, resolve, reject }); });
  return { asked, api };
}

test("«Ліди»: пізня відповідь попередньої папки не стає під назву нової, і картка — лише відкритої людини", async () => {
  const { asked, api } = questions();
  const leadsState = { view: "crm:1", offset: 0, q: "", provider: "", page: null, pageAt: "", selected: new Set(), card: null, notice: "", notes: new Map() };
  // `loadPage` є і в іншого екрана, тож береться саме з файлу «Лідів».
  const leads = readFileSync(new URL("../app/screens/mail-leads.js", import.meta.url), "utf8");
  const context = vm.createContext({ leadsState, api, renderLeads: () => {}, rememberPlace: () => {}, keepPage: () => {}, URLSearchParams, window: { setTimeout: () => 0 } });
  vm.runInContext([declaration(mainSource(), "answerTurn"), ...["pageTurn", "readError", "pageAddress", "loadPage", "openCard"].map((name) => declaration(leads, name))].join("\n"), context);
  const main = { get: (name) => vm.runInContext(name, context) };
  void main.get("loadPage")();
  leadsState.view = "crm:2";
  void main.get("loadPage")();
  asked[1].resolve({ rows: ["нова"], offset: 0 }); await settle();
  asked[0].resolve({ rows: ["стара"], offset: 50 }); await settle();
  assert.deepEqual(leadsState.page.rows, ["нова"]);
  assert.equal(leadsState.offset, 0);

  asked.length = 0;
  void main.get("openCard")("anna@x.com");
  void main.get("openCard")("boris@x.com");
  for (const row of asked.slice(0, 3)) row.resolve({ lead: "anna", events: [] });
  await settle();
  assert.equal(leadsState.card.email, "boris@x.com");
  assert.equal(leadsState.card.data, null);
  asked[3].reject(new Error("ні")); await settle();
  assert.equal(leadsState.card, null, "своя помилка картку закриває");
});

test("«Ліди»: нотатка тримається за адресою людини й пишеться тій, чия форма на екрані", () => {
  const source = mainSource();
  assert.match(source, /id="leadsNote" data-email="\$\{escapeAttr\(email\)\}"/);
  assert.match(source, /leadsState\.notes\.set\(event\.target\.form\.dataset\.email, event\.target\.value\)/);
  assert.match(source, /const email = form\.dataset\.email;/);
  assert.doesNotMatch(source, /leadsState\.noteText/);
});

test("«Нові ліди»: поки читається наступна людина, картка попередньої не натискається", () => {
  assert.match(declaration(mainSource(), "renderTriage"), /else if \(triage\.loading && !triage\.preview\) body = .*inert aria-busy="true"/);
});

test("«Звіт команди»: сьогодні не закріплюється, а цифри попереднього дня під новою датою не стоять", async () => {
  const { asked, api } = questions();
  const work = { period: "day", date: "", picked: "", switching: false, user: "", data: null, report: null, loading: false, error: "" };
  const main = loadMain(["answerTurn", "loadTurn", "workToday", "workPaths", "answerHolds", "seenWork", "workFlights", "readWork", "showSeen", "load", "pickDate"], { work, api, render: () => {}, recallRead: () => undefined, rememberRead: () => {}, URLSearchParams }, [], { first: "screens/work.js" });
  void main.get("load")();
  asked[0].resolve({ from: "2026-12-21", period: "day" }); asked[1].resolve({ date: "2026-12-21", today: "2026-12-21", user: "all" }); await settle();
  assert.equal(work.date, "2026-12-21");
  // Наступного ранку те саме читання просить не вчорашній день, а поточний.
  asked.length = 0;
  void main.get("load")({ quiet: true });
  assert.ok(asked.every((row) => !row.path.includes("date=")), asked.map((row) => row.path).join());
  main.get("pickDate")("2026-12-18");
  assert.equal(work.switching, true);
  asked[0].resolve({ from: "2026-12-22" }); asked[1].resolve({ date: "2026-12-22", today: "2026-12-22" }); await settle();
  assert.equal(work.date, "2026-12-18", "відповідь на попередній вибір");
  assert.ok(asked[2].path.includes("date=2026-12-18"));
  asked[2].resolve({ from: "2026-12-18" }); asked[3].resolve({ date: "2026-12-18", today: "2026-12-22" }); await settle();
  assert.equal(work.switching, false);
  assert.equal(work.data.date, "2026-12-18");
});

test("«Головна»: пінги не прочитались — «—» і «Повторити», а не «0» й «Усе розібрано»", () => {
  const home = { today: null, gate: null, errors: { today: "збій" }, loading: {} };
  const main = loadMain(["PLAN", "START_LABEL", "planHtml", "newContactsHtml"], { home, isAdmin: () => true, escapeAttr: String, escapeHtml: String });
  const failed = main.get("planHtml")();
  assert.match(failed, /<b>—<\/b>/);
  assert.match(failed, /data-home-go="again"/);
  assert.doesNotMatch(failed, /Усе розібрано/);
  home.today = { blocks: {} };
  assert.match(main.get("planHtml")(), /Усе розібрано/);
});

test("невдале збереження кампанії й невдале прибирання продукту лишають форму, якою вона була", () => {
  const source = mainSource();
  assert.match(declaration(source, "saveWarmupCampaignForm"), /renderWarmupCampaigns\(\{ resetForm: saved \}\)/);
  assert.match(source, /\/archive`, \{\}, "Продукт прибрано\."\)\.then\(\(result\) => \{\n\s+if \(!result\) return;\n\s+editing = false;\n\s+selectedId = "";/);
});
