import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { draftsPromptPayload, normalizeDrafts, buildFallbackDrafts } from "../contacts/drafts.mjs";
import { AUTO_TACTIC, TACTICS, tacticData, tacticForPrompt, tacticOptions } from "../triage/tactics.mjs";

/**
 * Головна (власник 15.10): лист пишеться після того, як зібрано всі дані, і на
 * їхній основі; тактику листа можна вибрати — десять варіантів і «Сама вибере».
 * Тактика, для якої немає даних, недоступна з причиною: новина без новини —
 * вигадана подія.
 */

const research = {
  company: { summary: "Sportsbook in Brazil", products: ["Receba.bet"], apps: [], news: [{ title: "Receba launches casino", date: "2026-09-30" }], headquarters: "São Paulo" },
  linkedin: { friendOf: ["Chloe Stewart"], pendingWith: [] }
};
const product = { brief: { proof: "CPA down 32% for a LATAM operator", firstStep: "a two-week test on one GEO" } };

test("десять тактик, у кожної своя причина писати й своя умова", () => {
  assert.equal(TACTICS.length, 10);
  assert.equal(new Set(TACTICS.map((tactic) => tactic.id)).size, 10);
  for (const tactic of TACTICS) assert.ok(tactic.label && tactic.hint && tactic.instruction.length > 60, tactic.id);
});

test("що можна для цієї людини, а що ні — і чому", () => {
  const rich = tacticOptions(tacticData({ contact: { position: "CMO", country: "Brazil" }, research, product, event: "SiGMA World" }));
  assert.ok(rich.every((option) => option.available), JSON.stringify(rich.filter((option) => !option.available)));
  const bare = Object.fromEntries(tacticOptions(tacticData({ contact: {}, research: {}, product: {} })).map((option) => [option.id, option]));
  assert.equal(bare.question.available, true, "одне питання можна завжди");
  assert.equal(bare.news.available, false);
  assert.match(bare.news.why, /новин/);
  assert.match(bare.conference.why, /конференція/);
  assert.match(bare.linkedin.why, /друзях/);
});

test("вибрана тактика йде в промпт; неможлива — падає на «Сама вибере» з лише можливими", () => {
  const data = tacticData({ contact: { position: "CMO" }, research, product, event: "SiGMA World, Rome" });
  const conference = tacticForPrompt("conference", data);
  assert.equal(conference.id, "conference");
  assert.match(conference.instruction, /SiGMA World, Rome/);
  const noNews = tacticForPrompt("news", tacticData({ contact: {}, research: {}, product: {} }));
  assert.equal(noNews.id, AUTO_TACTIC);
  assert.ok(noNews.tactics.every((tactic) => tactic.id !== "news"));
  assert.ok(noNews.tactics.some((tactic) => tactic.id === "question"));
});

test("модель отримує зібрані дані й тактику; «Сама вибере» — каже, яку взяла", () => {
  const tactic = tacticForPrompt(AUTO_TACTIC, tacticData({ contact: {}, research, product }));
  const payload = draftsPromptPayload({ contact: { name: "Rodrigo", company: "Receba.bet" }, product: {}, language: "en", research, tactic });
  assert.deepEqual(payload.research.company.news[0].title, "Receba launches casino");
  assert.ok(payload.tactics.length > 3);
  assert.ok(payload.requiredJsonShape.tacticUsed);
  assert.match(payload.instruction, /research/);
  const plain = draftsPromptPayload({ contact: { name: "Rodrigo" }, product: {}, language: "en" });
  assert.equal(plain.research, undefined, "без даних — як раніше");
  const fallback = buildFallbackDrafts({ contact: {}, product: {} });
  assert.equal(normalizeDrafts({ tacticUsed: "news" }, fallback).tacticUsed, "news");
  assert.equal(normalizeDrafts({}, fallback).tacticUsed, undefined);
});

test("проводка: сервер готує наперед і пише лист останнім; картка показує підготовку й тактику", async () => {
  const server = await readFile(new URL("../server.mjs", import.meta.url), "utf8");
  assert.match(server, /void prepareAhead\(/);
  assert.match(server, /url\.pathname === "\/api\/triage\/prepare"/);
  // The drafts step runs after emails, enrichment and the company.
  const pipeline = server.slice(server.indexOf("job.promise = prepSlot"), server.indexOf("function trimContactDrafts"));
  assert.ok(pipeline.indexOf('step("company"') < pipeline.indexOf('step("drafts"'));
  assert.ok(pipeline.indexOf('step("enrich"') < pipeline.indexOf('step("drafts"'));
  const page = await readFile(new URL("../app/screens/home-triage.js", import.meta.url), "utf8");
  // Тактика — власний випадний список (30.11): приховане поле з тим самим data-triage слухає екран.
  assert.match(page, /dropdownHtml\(\{ id: "triage-tactic", field: "tactic"/);
  assert.doesNotMatch(page, /<select data-triage="(folder|product|language|tactic|invite-account)"/);
  assert.match(page, /Усі контакти бази/);
  assert.match(page, /function watchPrep/);
  assert.doesNotMatch(page, /async function afterOpen/);
});

// Власник 30.11 (Daniel Ugalde, BAI Capital): адреси немає, «Збагатити» нічого не знайшло — а лист написано.
test("канал без адреси не пишеться: ні в запиті до моделі, ні в запасній чернетці", () => {
  const payload = draftsPromptPayload({ contact: { name: "Daniel" }, product: {}, language: "en", channels: { email: false, telegram: false } });
  assert.deepEqual(Object.keys(payload.requiredJsonShape).filter((key) => ["email", "telegram", "linkedin"].includes(key)), ["linkedin"]);
  assert.deepEqual(Object.keys(payload.channelRules), ["linkedin"]);
  assert.match(payload.instruction, /no email address/);
  const fallback = buildFallbackDrafts({ contact: { name: "Daniel" }, product: {}, language: "en" });
  const drafts = normalizeDrafts({ email: { subject: "x", body: "y" }, linkedin: { body: "Hi" } }, fallback, { email: false, telegram: false });
  assert.equal(drafts.email, null);
  assert.equal(drafts.telegram, null);
  assert.equal(drafts.linkedin.body, "Hi");
  // З адресою — як було.
  assert.equal(normalizeDrafts({ email: { subject: "x", body: "y" } }, fallback).email.subject, "x");
});

test("перше LinkedIn-повідомлення: до 55 слів, без назви компанії продавця й без «може бути нерелевантно»", () => {
  const rules = draftsPromptPayload({ contact: {}, product: {}, language: "en" }).channelRules.linkedin.join(" ");
  assert.match(rules, /at most 55 words/);
  assert.match(rules, /do not name the seller's company/);
  assert.match(rules, /may not be relevant/);
});

test("власний випадний список: html, вибраний пункт, вимкнені пункти з підказкою; без document — не падає", async () => {
  const { dropdownHtml } = await import("../app/dropdown.js");
  const html = dropdownHtml({ id: "x", field: "tactic", value: "news", options: [
    { value: "auto", label: "Сама вибере" }, { value: "news", label: "Свіжа новина" }, { value: "conf", label: "Конференція", disabled: true, hint: "немає події" }
  ] });
  assert.match(html, /<input type="hidden" data-triage="tactic" value="news" \/>/);
  assert.match(html, /<span class="dd-label">Свіжа новина<\/span>/);
  assert.match(html, /data-dd-value="conf" disabled><span>Конференція<small>немає події<\/small>/);
  assert.doesNotMatch(html, /is-open/);
  assert.match(dropdownHtml({ id: "y", field: "folder", value: "", options: [] }), /dd-label is-placeholder">Оберіть…/);
  assert.match(dropdownHtml({ id: "z", field: "a", dataAttr: "data-x", value: "1", options: [{ value: "1", label: "A" }], disabled: true }), /is-disabled/);
});

test("dropdown.js: кожен рідний <select> підсилюється власним списком", async () => {
  const source = await (await import("node:fs/promises")).readFile(new URL("../app/dropdown.js", import.meta.url), "utf8");
  assert.match(source, /export function enhanceSelects/);
  assert.match(source, /new MutationObserver/);
  assert.match(source, /dispatchEvent\(new Event\("change", \{ bubbles: true \}\)\)/);
});

test("чернетка: winningOpeners (живі приклади, що спрацювали) ідуть у запит і в інструкцію", () => {
  const payload = draftsPromptPayload({ contact: { name: "Ann" }, product: {}, language: "en", winningOpeners: [{ text: "Hi Ann, quick one about your UA mix?", theyWroteBack: 2 }] });
  assert.equal(payload.winningOpeners.length, 1);
  assert.match(payload.instruction, /winningOpeners/);
  const none = draftsPromptPayload({ contact: { name: "Ann" }, product: {}, language: "en" });
  assert.equal(none.winningOpeners, undefined);
  assert.doesNotMatch(none.instruction, /winningOpeners/);
});
