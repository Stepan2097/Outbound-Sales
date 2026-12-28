import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { draftsPromptPayload } from "../contacts/drafts.mjs";
import { checkedFrame, frameData, frameForPrompt, framedProblems, plainFramed, strongestFrame, withoutFacts } from "../triage/frames.mjs";
import { frameSendEntry, frameTable } from "../triage/frame-ledger.mjs";
import { siteFacts, siteUrl } from "../triage/site-facts.mjs";
import { cardDraft, sourceGap } from "../app/screens/first-draft.js";
import { seed, stand } from "./first-messages-stand.mjs";

// Таск 603b2de9: перше повідомлення Stelemind стоїть на факті з джерелом і каже, чому ми пишемо; немає факту,
// то чесний фрейм В і видно чому. Люди, компанії й сайти вигадані.

const ago = (days) => new Date(Date.now() - days * 86_400_000).toISOString();
const paragraph = "<p>Most handovers fail because the notes exist but nobody on the next team ever reads them before the call.</p>";
const article = (date, { author = "Jane Fields", title = "Why Client Handovers Fail" } = {}) => `<html><head><title>${title}</title>
  <meta property="article:published_time" content="${date}"/><script type="application/ld+json">{"@type":"Article","author":{"@type":"Person","name":"${author}"}}</script></head>
  <body><nav><a href="/blog">Blog</a></nav><article><h1>${title}</h1>${paragraph.repeat(4)}</article></body></html>`;
const home = (page = "northbeam-studio") => `<html><head><title>Northbeam Studio</title><meta name="description" content="Paid social for e-commerce brands"></head>
  <body><a href="/blog">Blog</a><a href="https://www.linkedin.com/company/${page}/">LinkedIn</a></body></html>`;
const blog = '<a href="/blog/why-client-handovers-fail">Why</a><a href="/blog/tag/ops">ops</a><a href="https://other.example/blog/some-other-long-post">x</a>';
const URL_ = "https://northbeam.example/blog/why-client-handovers-fail";
const site = (over = {}) => ({ "https://northbeam.example/": home(), "https://northbeam.example/blog": blog, [URL_]: article(ago(20)), ...over });
const reader = (pages) => async (url) => (pages[url] ? { url: pages[url].to || url, html: pages[url].html ?? pages[url] } : null);
const proof = { ok: true, page: "northbeam-studio", domain: "" };
const contact = { name: "Alex Moor", company: "Northbeam Studio", position: "Founder", website: "https://northbeam.example" };

test("сайт компанії: свіжа стаття з автором, датою і текстом; чужий, мертвий чи старий сайт дає причину, а не факт", async () => {
  const facts = await siteFacts({ contact, proof, readPage: reader(site()) });
  assert.equal(facts.gap, "");
  assert.deepEqual(facts.articles.map((row) => [row.url, row.author, row.date, row.title]), [[URL_, "Jane Fields", ago(20).slice(0, 10), "Why Client Handovers Fail"]]);
  assert.match(facts.articles[0].text, /nobody on the next team/);
  assert.match(facts.about, /e-commerce/);

  const gapOf = async (pages, over = {}) => { const got = await siteFacts({ contact, proof, readPage: reader(pages), ...over }); assert.deepEqual(got.articles, []); return got.gap; };
  assert.match(await gapOf({}), /не відкрився/);
  assert.match(await gapOf(site({ "https://northbeam.example/": home("northbeam-hotels") })), /Не підтверджено, що northbeam\.example/);
  assert.match(await gapOf(site({ "https://northbeam.example/": home("northbeam-hotels") }), { proof: { ...proof, domain: "northbeam.example" } }), /Не підтверджено/, "домен з картки, а сайт веде на іншу компанію");
  assert.match(await gapOf(site({ [URL_]: article(ago(500)) })), /старші за рік/);
  assert.match(await gapOf(site({ "https://northbeam.example/blog": "" })), /статей не знайдено/);
  assert.match(await gapOf(site(), { proof: { ok: false, page: "", domain: "" } }), /Не підтверджено, що людина/);
  assert.match(await gapOf(site(), { contact: { ...contact, website: "" } }), /немає сайту/);

  // Підтверджений домен привів на чужий сайт: домену вже не віримо, вірить лише посилання на LinkedIn компанії.
  const moved = { "https://northbeam.example/": { to: "https://parked.example/", html: "<title>Buy this domain</title>" } };
  assert.match(await gapOf(moved, { proof: { ...proof, domain: "northbeam.example" } }), /Не підтверджено, що parked\.example/);
  for (const bad of ["http://127.0.0.1/", "http://localhost", "server.internal", "https://www.linkedin.com/company/x", ""]) assert.equal(siteUrl(bad), "", bad);
});

const research = { articles: [{ title: "Why Client Handovers Fail", text: "nobody on the next team reads the notes", url: URL_, date: ago(20).slice(0, 10), author: "Jane Fields" }] };
const GOOD = "Hi Alex, thanks for connecting. I read Jane's piece on why handovers fail, and the point about notes nobody reads stuck with me. We build one shared base that an agency's team and its AI work from, so I'm curious: what keeps your team on the same picture of a client?";
const GUESSING = "Hi Alex, thanks for connecting. Your profile says you help companies grow, so I am guessing Northbeam works with several clients at once. When your team uses AI chats for client work, how does the client context get into them?";

test("перевірка чернетки: здогадка, чуже як «your piece», чужий автор, без причини, без джерела, обсяг", () => {
  const frame = checkedFrame({ id: "E", signal: "article", sourceUrl: URL_ }, { research });
  assert.match(frame.sourceKind, /стаття на сайті компанії: Why/);
  const of = (text, on = frame) => framedProblems(text, on, { research, contact }).join(" | ");
  assert.equal(of(GOOD), "");
  assert.match(of(GUESSING), /I am guessing/);
  assert.match(of(GOOD.replace("Jane's piece", "your piece")), /lead wrote it/);
  assert.match(of(GOOD.replace("Jane's piece", "Robert's piece")), /by Robert/);
  assert.match(of(GOOD.replace("We build one shared base that an agency's team and its AI work from, so ", "")), /no reason sentence/);
  assert.match(of(GOOD, checkedFrame({ id: "E", sourceUrl: "https://made.up/x" }, { research })), /not one of the URLs/);
  assert.match(of("Hi Alex, we build a base. How are you?"), /words/);
  assert.match(of(`${GOOD} Shall we talk?`), /2 questions/);
  const own = { articles: [{ ...research.articles[0], byLead: true }] };
  assert.deepEqual(framedProblems(GOOD.replace("Jane's piece", "your piece"), checkedFrame({ id: "E", sourceUrl: URL_ }, { research: own }), { research: own, contact }), []);
  assert.deepEqual(framedProblems(plainFramed(contact), checkedFrame({ id: "V" }), { contact }), [], "чернетка без моделі сама тримається правил");
});

test("фрейм Е: сильніший за В, слабший за пост ліда; у запиті є причина і немає дозволу на здогадку, а в ADvantage як було", () => {
  const data = frameData({ contact, research });
  assert.equal(strongestFrame(data), "E");
  const payload = draftsPromptPayload({ contact, product: {}, research, tactic: frameForPrompt("auto", data) });
  assert.doesNotMatch(JSON.stringify(payload), /A guess is allowed|hedged problem guess|say plainly that it is a guess/);
  assert.match(payload.instruction, /reason sentence/);
  assert.match(draftsPromptPayload({ contact, product: {} }).instruction, /A guess is allowed when it is written as a guess/);
  assert.deepEqual(withoutFacts({ ...research, company: { name: "N", news: [1] }, person: { name: "A", posts: [1] }, signals: [1] }), { person: { name: "A" }, company: { name: "N" } });
});

test("екран: джерело одним кліком, а без факту причина словами", async () => {
  // Модуль екрана тягне браузер: беремо саму функцію.
  const source = await readFile(new URL("../app/screens/triage-frames.js", import.meta.url), "utf8");
  const escape = (value) => String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const frameUsedHtml = new Function("escapeHtml", "escapeAttr", `${source.match(/const shortDay = .*/)[0]}\n${source.match(/export function (frameUsedHtml[\s\S]*?\n\})/)[1].replace(/^/, "function ")}\nreturn frameUsedHtml;`)(escape, escape);
  const html = frameUsedHtml({ id: "E", label: "Е: матеріал компанії", signal: "s", sourceUrl: URL_, sourceKind: "стаття <x>", sourceDate: "2026-12-15" });
  assert.match(html, new RegExp(`<a href="${URL_}" target="_blank" rel="noopener">стаття &lt;x&gt; · 15\\.12\\.2026</a>`));
  assert.match(frameUsedHtml({ id: "V", label: "В", noFact: "Сайт x не відкрився." }), /Без факту: Сайт x не відкрився\./);
  assert.equal(frameUsedHtml(null), "");
});

test("екран: старий текст із браузера не стоїть під джерелом нової чернетки, а неторкану чернетку браузер не тримає", async () => {
  const source = await readFile(new URL("../app/screens/today.js", import.meta.url), "utf8");
  const fn = (name) => source.match(new RegExp(`function ${name}\\([\\s\\S]*?\\n\\}`))[0];
  const on = (today, at) => {
    const draftsAt = new Map(at ? [["p", at]] : []);
    const run = new Function("today", "draftsAt", `${fn("untouchedFirst")}\n${fn("olderText")}\n${fn("keepDraft")}\nreturn { older: olderText("p"), untouched: untouchedFirst(), keep: keepDraft };`)(today, draftsAt);
    return { ...run, draftsAt };
  };
  const written = Date.parse("2026-12-28T14:00:00Z");
  const state = (text, first = true) => ({ textFor: "p", text, drafts: new Map([["p", "old"]]), modelDraft: { pingId: "p", text: "new", first, at: "2026-12-28T14:00:00Z" } });
  assert.equal(on(state("old"), written - 1000).older, true);
  assert.equal(on(state("new, edited"), written + 1000).older, false, "правка нової чернетки лишається при її джерелі");
  assert.equal(on(state("new"), written - 1000).older, false);
  const clean = state("new");
  const kept = on(clean, written - 1000);
  kept.keep();
  assert.equal(clean.drafts.has("p"), false);
  assert.equal(kept.draftsAt.has("p"), false);
  const edited = state("mine");
  on(edited, written + 1000).keep();
  assert.equal(edited.drafts.get("p"), "mine", "правку людини не губимо");
  const thread = state("new", false);
  on(thread).keep();
  assert.equal(thread.drafts.get("p"), "new", "розмови працюють як раніше");
});

test("облік: повідомлення за v1.1 і v1.2 стоять окремо", () => {
  const row = (contactId, version) => frameSendEntry({ contactId, channel: "linkedin", drafts: { productId: "stelemind", frame: { id: "V", label: "В: роль і ринок", ...(version ? { version } : {}) } } });
  assert.deepEqual(frameTable([row("a"), row("b", "1.2")]).map((line) => [line.label, line.sent]), [["В: роль і ринок", 1], ["В: роль і ринок · v1.2", 1]]);
});

const FOLDER = "22222222-2222-4222-8222-222222222222";
const ID = "11111111-1111-4111-8111-111111111111";
async function draft(t, { sites = site(), answers, env = {}, productId = "stelemind" }) {
  const { rows, state } = seed({ people: 1 });
  Object.assign(rows.wl_outreach[0], { crm_contact_id: ID, person_name: contact.name, person_company: contact.company });
  Object.assign(rows.contacts[0], { ...contact, id: ID, linkedin: "https://www.linkedin.com/company/northbeam-studio", custom_fields: { linkedin_person: "https://www.linkedin.com/in/alex-moor", linkedin_person_role: { title: "Founder", company: "Northbeam Studio", page: "https://www.linkedin.com/company/northbeam-studio/" } } });
  // Підставна база не знає вкладених таблиць: папка лежить колонкою, як її питає фільтр.
  rows.contacts[0]["fm.folder_id"] = FOLDER;
  state.contactDrafts = {};
  const dir = await mkdtemp(join(tmpdir(), "first-fact-"));
  const log = join(dir, "log");
  const app = await stand({ rows, state, env: { NODE_OPTIONS: `--import=${new URL("./stub-network.mjs", import.meta.url).href}`, STUB_NETWORK_LOG: log, STUB_SITES: JSON.stringify(sites), STUB_ANTHROPIC_SEQUENCE: JSON.stringify(answers), ANTHROPIC_API_KEY: "test", ...env } });
  t.after(async () => { await app.close(); await rm(dir, { recursive: true, force: true }); });
  const answer = await app.call("/api/warmup/first-messages/draft", { outreachId: "o-1", productId, language: "en" });
  assert.equal(answer.status, 200, JSON.stringify(answer.body));
  return { app, draft: answer.body.draft, log: await readFile(log, "utf8").catch(() => "") };
}
const says = (body, frame) => ({ linkedin: { invite: "Hi", body }, ...(frame ? { frame } : {}) });

test("сервер: здогадку не показує, переписує на факт зі статті; джерело лежить біля чернетки, нічого не надіслано", async (t) => {
  const { app, draft: got, log } = await draft(t, { answers: [says(GUESSING, { id: "V" }), says(GOOD.replace(", so I'm", " \u2014 so I'm"), { id: "E", signal: "article on handovers", sourceUrl: URL_ })] });
  assert.equal(got.text, GOOD);
  assert.equal(got.frame.id, "E");
  assert.equal(got.frame.sourceUrl, URL_);
  assert.equal(got.frame.version, "1.2");
  assert.equal((log.match(/anthropic messages/g) || []).length, 2);
  assert.doesNotMatch(log, /apify|web_search|НЕОЧІКУВАНА/);
  const held = await app.call("/api/warmup/first-messages/draft", { outreachId: "o-1" });
  assert.equal(held.body.reused, true);
  assert.equal(held.body.draft.frame.sourceUrl, URL_, "джерело переживає перечитування");
  assert.deepEqual(app.rows.wl_events.map((row) => row.type), ["first.draft"]);
});

test("сервер, збій: сайт чужої компанії і модель уперто пише про факт: лишається фрейм В, чужого факту в тексті немає", async (t) => {
  const honest = plainFramed(contact);
  const { draft: got } = await draft(t, { sites: site({ "https://northbeam.example/": home("northbeam-hotels") }), answers: [says(GOOD, { id: "E", sourceUrl: URL_ }), says(GOOD, { id: "E", sourceUrl: URL_ }), says(honest, { id: "V" })] });
  assert.equal(got.text, honest);
  assert.equal(got.frame.id, "V");
  assert.equal(got.frame.sourceUrl, null);
  assert.ok(got.frame.noFact);
});

test("сервер, збій: сайт не відкрився, причина стоїть біля чернетки; денний ліміт AI вибрано, то проста чернетка без здогадок", async (t) => {
  const { draft: got } = await draft(t, { sites: {}, answers: [says(plainFramed(contact), { id: "V" })] });
  assert.match(got.frame.noFact, /northbeam\.example не відкрився/);
  const silent = await draft(t, { answers: [], env: { STUB_ANTHROPIC_STATUS: "500" } });
  assert.equal(silent.draft.text, plainFramed(contact));
  assert.match(silent.draft.frame.noFact, /Модель зараз не пише/);
});

test("сервер: чернетка іншого продукту сайту не читає й фрейму не має", async (t) => {
  const { draft: got, log } = await draft(t, { productId: "", answers: [says(GUESSING)] });
  assert.equal(got.text, GUESSING);
  assert.equal(got.frame, null);
  assert.doesNotMatch(log, /^site /m);
});

test("сервер: чернетка зі сторінки контакту пишеться тим самим фреймворком і лягає так, як її чекають «Нові»", async (t) => {
  const { app } = await draft(t, { answers: [says(GOOD, { id: "E", signal: "article", sourceUrl: URL_ })] });
  const answer = await app.call(`/api/contacts/${ID}/messages`, { productId: "stelemind", language: "en" });
  assert.equal(answer.status, 200, JSON.stringify(answer.body));
  const { frame, framed, tactic, linkedin } = answer.body.drafts;
  assert.deepEqual([frame.id, frame.sourceUrl, framed, tactic, linkedin.body], ["E", URL_, true, "auto", GOOD]);
});

// Правка судді, коло 1: у «Нових» поруч із першим повідомленням друга стояло джерело іншої чернетки.
const own = { id: "E", label: "Е", sourceUrl: URL_ };
const other = { id: "A", label: "А", sourceUrl: "https://www.linkedin.com/posts/other-1" };
const friendItem = (over = {}) => ({ contact: { id: "c" }, linkedin: { friends: [{ outreachId: "o", draft: "first text", draftFrame: own }] }, drafts: { framed: true, linkedin: { body: "card text" }, frame: other }, ...over });

test("«Нові»: текст і джерело завжди з одного запису; без свого джерела чужого не показуємо", () => {
  assert.deepEqual(cardDraft(friendItem()), { text: "first text", frame: own, first: true });
  assert.deepEqual(cardDraft(friendItem({ rewritten: true })), { text: "card text", frame: other, first: false });
  assert.deepEqual(cardDraft(friendItem({ linkedin: { friends: [] } })), { text: "card text", frame: other, first: false });
  const plain = friendItem({ linkedin: { friends: [{ draft: "first text" }] } });
  assert.equal(cardDraft(plain).frame, null);
  assert.match(sourceGap(plain, "first text", "first text"), /без перевіреного джерела/);
  assert.equal(sourceGap(friendItem(), "first text", "first text"), "");
  assert.equal(sourceGap(friendItem(), "first text, edited", "first text"), "", "правка чернетки лишається при її джерелі");
  assert.match(sourceGap(friendItem(), "saved long ago", ""), /не з останньої чернетки/);
  assert.equal(sourceGap(friendItem(), "", ""), "");
});

test("«Нові»: поля картки наповнює та сама чернетка, що дає джерело, і після підготовки, і після «переписати»", async () => {
  const source = await readFile(new URL("../app/screens/home-triage.js", import.meta.url), "utf8");
  const fn = (name) => source.match(new RegExp(`function ${name}\\([\\s\\S]*?\\n\\}`))[0];
  const triage = { item: friendItem(), texts: {}, dirty: new Set(), basis: "", rewriting: "", tactic: "auto", language: "en", drafting: false };
  const run = new Function("triage", "cardDraft", "readTexts", "renderTriage", "draftTexts", `${fn("fillTexts")}\n${fn("applyPrep")}\nreturn { fillTexts, applyPrep };`)(triage, cardDraft, () => {}, () => {}, () => {});
  const shown = () => [triage.texts.linkedin, cardDraft(triage.item).frame?.id, sourceGap(triage.item, triage.texts.linkedin, triage.basis)];
  const prep = { state: "done", contactId: "c", drafts: friendItem().drafts };
  run.fillTexts(triage.item);
  assert.deepEqual(shown(), ["first text", "E", ""]);
  run.applyPrep(prep);
  assert.deepEqual(shown(), ["first text", "E", ""]);
  triage.rewriting = "c";
  run.applyPrep(prep);
  assert.deepEqual(shown(), ["card text", "A", ""]);
  triage.item = friendItem(); run.fillTexts(triage.item);
  triage.texts.linkedin = "mine"; triage.dirty.add("linkedin"); triage.rewriting = "c";
  run.applyPrep(prep);
  assert.equal(triage.texts.linkedin, "mine", "набране людиною не затираємо");
  assert.match(shown()[2], /джерело сховано/);
  assert.match(source, /frame: cardDraft\(item\)\.frame, gap: sourceGap\(item/);
});

test("сервер: «Нові» віддають джерело саме першого повідомлення, а картка контакту показує джерело своєї чернетки", async (t) => {
  const { app } = await draft(t, { answers: [says(GOOD, { id: "E", signal: "article", sourceUrl: URL_ })] });
  const next = await app.call(`/api/triage/next?folderId=${FOLDER}&product=stelemind&language=en`);
  assert.equal(next.status, 200, JSON.stringify(next.body));
  assert.equal(next.body.contact?.id, ID);
  const [friend] = next.body.linkedin.friends;
  assert.equal(friend.draft, GOOD);
  assert.equal(friend.draftFrame.sourceUrl, URL_);
  assert.match(await readFile(new URL("../app/screens/contacts.js", import.meta.url), "utf8"), /label: "Повідомлення в LinkedIn", frame: drafts\.frame/);
});
