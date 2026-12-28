import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { postsToSignals } from "../triage/account-signals.mjs";
import { companyProof, currentRoles, ownCompanyResearch, ownCompanySignals, ownPersonPosts, pageNamesCompany, savedRoles } from "../triage/company-proof.mjs";
import { loadPitchBook, publicPitchBook } from "../knowledge/pitch.mjs";
import { ROLE_QUESTIONS, frameData, frameForPrompt, roleQuestion, sourceMismatch } from "../triage/frames.mjs";

// Таск cc376580: у чернетці лише факт про компанію самого ліда. Імена й компанії вигадані.
const day = (n) => new Date(Date.now() - n * 86_400_000).toISOString();
const contact = { company: "Orbita", companyLinkedin: "http://www.linkedin.com/company/orbita-agency", website: "https://www.orbita.example/", email: "ann@orbita.example" };
const works = [{ position: "Founder", companyName: "Orbita", companyLinkedinUrl: "https://www.linkedin.com/company/orbita-agency/", startDate: { text: "Jan 2020" }, endDate: { text: "Present" } }];

test("поточна робота з профілю: «Present» і порожній кінець лишаються, завершена ні", () => {
  const roles = currentRoles([...works, { position: "Chef", companyName: "Old", endDate: { text: "Jan 2019" } }, { title: "Advisor", company: "Open" }]);
  assert.deepEqual(roles.map((row) => row.company), ["Orbita", "Open"]);
});

test("компанію підтверджує сторінка з профілю; інша робота чи порожній профіль ні", () => {
  const proof = companyProof({ contact, roles: currentRoles(works) });
  assert.deepEqual([proof.ok, proof.page, proof.domain], [true, "orbita-agency", "orbita.example"]);
  assert.equal(companyProof({ contact, roles: [{ company: "Nimbus", page: "" }] }).ok, false);
  assert.equal(companyProof({ contact, roles: [] }).ok, false);
});

test("однойменна компанія: сторінка в CRM чужа, тож беремо сторінку з профілю і не віримо сайту з CRM", () => {
  const proof = companyProof({ contact: { ...contact, email: "" }, roles: [{ company: "Orbita Ltd", page: "https://www.linkedin.com/company/orbita-studio" }] });
  assert.deepEqual([proof.ok, proof.page, proof.domain], [true, "orbita-studio", ""]);
});

test("профіль не прочитався: діє робота, записана в CRM при перевірці", () => {
  const role = { title: "Founder", company: "Orbita", page: "https://www.linkedin.com/company/orbita-agency", at: "2026-12-23" };
  assert.equal(companyProof({ contact, roles: savedRoles({ custom_fields: { linkedin_person_role: role } }) }).page, "orbita-agency");
  assert.deepEqual(savedRoles({ custom_fields: null }), []);
  assert.deepEqual(savedRoles({ custom_fields: { linkedin_person_role: "x" } }), []);
});

test("людину знайшли на сайті з картки: це сайт її компанії; на іншому сайті ні (таск 603b2de9)", () => {
  const of = (page) => companyProof({ contact: { company: "Orbita", website: "https://www.orbita.example" }, roles: [{ title: "CEO", company: "Orbita", page }] }).domain;
  assert.equal(of("https://orbita.example/team"), "orbita.example");
  assert.equal(of("https://directory.example/orbita"), "");
});

test("сигнал лишається лише про компанію ліда", async () => {
  const proof = companyProof({ contact, roles: currentRoles(works) });
  const post = (page, extra = {}) => ({ url: `https://www.linkedin.com/feed/update/${page}${extra.reposted ? "r" : ""}`, page: `https://www.linkedin.com/company/${page}/`, reposted: false, ...extra });
  const rows = [
    post("orbita-agency"), post("orbita-agency", { reposted: true }), post("orbita-finance"),
    { url: "https://www.linkedin.com/feed/update/old" },
    { url: "https://blog.orbita.example/news" }, { url: "https://notorbita.example/news" },
    { url: "https://news.example/ours" }, { url: "https://news.example/namesake" }, { url: "https://news.example/down" }
  ];
  const pages = { "https://news.example/ours": '<a href="https://www.orbita.example">Orbita</a>', "https://news.example/namesake": "Orbita raised money, orbita.example.org" };
  const own = await ownCompanySignals(rows, proof, { readPage: async (url) => { if (url.endsWith("down")) throw new Error("x"); return pages[url] || ""; } });
  assert.deepEqual(own.map((row) => row.url), ["https://www.linkedin.com/feed/update/orbita-agency", "https://blog.orbita.example/news", "https://news.example/ours"]);
  assert.deepEqual(await ownCompanySignals(rows, { ok: false }), []);
});

test("посилання на схожу сторінку LinkedIn не підтверджує", () => {
  const proof = { ok: true, page: "orbita", domain: "" };
  assert.equal(pageNamesCompany('href="https://www.linkedin.com/company/orbita/"', proof), true);
  assert.equal(pageNamesCompany('href="https://www.linkedin.com/company/orbita-finance/"', proof), false);
});

test("репост чужого не стає словами ліда; пост знає, з чиєї він стрічки", () => {
  const url = "https://www.linkedin.com/in/ann-orbita";
  const rows = postsToSignals([
    { linkedinUrl: "https://www.linkedin.com/posts/a1", content: "Mine", postedAt: { date: day(3) }, query: { targetUrl: url } },
    { linkedinUrl: "https://www.linkedin.com/posts/a2", content: "Someone else's", postedAt: { date: day(2) }, repostedBy: { name: "Ann" }, query: { targetUrl: url } }
  ], { kind: "person" });
  assert.equal(rows.length, 2, "ADvantage бачить ті самі пости, що й раніше");
  assert.deepEqual(ownPersonPosts(rows, url).map((row) => row.title), ["Mine"]);
  assert.deepEqual(ownPersonPosts(rows, "https://www.linkedin.com/in/other"), []);
});

test("без підтвердження про компанію відома лише назва", () => {
  assert.deepEqual(ownCompanyResearch("Orbita", { ok: false }, { about: "чуже", own: [{ title: "x" }] }), { name: "Orbita" });
});

test("фрейм В: різним лідам різні питання, одному те саме; зразки не копіюються", () => {
  const asked = new Set(Array.from({ length: 200 }, (_, index) => roleQuestion(`lead-${index}`)));
  assert.equal(asked.size, ROLE_QUESTIONS.length);
  const data = frameData({ contact: { id: "lead-1", position: "CEO" } });
  assert.ok(frameForPrompt("V", data).instruction.includes(roleQuestion("lead-1")));
  const auto = frameForPrompt("auto", data);
  assert.ok(auto.tactics.find((row) => row.id === "V").instruction.includes(roleQuestion("lead-1")));
  assert.match(auto.instruction, /never copy a sample question/);
  assert.match(auto.instruction, /In frames A, B, G and E the one question continues that very post/);
});

test("тимчасові правила картки замінює фреймворк, а правку людини ні", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "pitch-proof-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const seed = JSON.parse(await readFile(new URL("../knowledge/seed/pitch-company-cards.json", import.meta.url), "utf8")).products[0];
  assert.doesNotMatch(seed.linkedinRules, /whole pieces of work|ТИМЧАСОВО|[—–]/);
  await mkdir(join(dir, "pitch"), { recursive: true });
  for (const [updatedBy, expected] of [["", seed.linkedinRules], ["marko", null]]) {
    // Версію 1.1 фреймворку замінює 1.2 (таск 603b2de9).
    for (const old of ["ТИМЧАСОВО, моя правка", "Framework v1.1, node stelemind"]) {
      await writeFile(join(dir, "pitch", "index.json"), JSON.stringify({ version: 1, products: [{ ...seed, linkedinRules: old, updatedBy }] }));
      await loadPitchBook(join(dir, "state.json"));
      assert.equal(publicPitchBook().products[0].linkedinRules, expected || old);
    }
  }
});

test("текст має збігатись зі своїм джерелом: «ваш пост» лише про пост ліда, число лише з того ж поста", () => {
  const research = {
    person: { posts: [{ url: "https://www.linkedin.com/posts/ann_1", title: "Quarter", text: "committed $750,000+ to creators", date: "2026-12-21" }] },
    signals: [{ url: "https://www.linkedin.com/posts/orbita_2", title: "Review", text: "spend behind each asset was about $40", date: "2026-12-21" }]
  };
  const of = (sourceUrl) => ({ sourceUrl });
  const post = "https://www.linkedin.com/posts/ann_1";
  const company = "https://www.linkedin.com/posts/orbita_2";
  assert.match(sourceMismatch("Your post mentioned about $40 behind each asset.", of(post), { research }), /number 40/);
  assert.match(sourceMismatch("Your last post was about $40 per asset.", of(company), { research }), /not one of research\.person\.posts/);
  assert.match(sourceMismatch("You wrote about AI.", of(null), { research }), /not one of/);
  assert.equal(sourceMismatch("Your post on $750,000 for creators stuck with me.", of(post + "/?utm=1"), { research }), "");
  assert.equal(sourceMismatch("I saw Orbita posted about $40 per asset.", of(company), { research }), "");
  assert.equal(sourceMismatch("I see you run Studio 54.", of(null), { research, contact: { company: "Studio 54" } }), "");
});
