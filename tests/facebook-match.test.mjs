import assert from "node:assert/strict";
import test from "node:test";
import { facebookNick, judgeCandidates, linkedinSlug, nameMatches, scoreCandidate, similarity, skeleton } from "../social/facebook-match.mjs";

const maria = { name: "Maria Shevchyk", slug: "maria-shevchyk-4a1b2c3d", city: "Kyiv, Ukraine", schools: ["Kyiv National Economic University"], employers: ["Digitalbeat"], headline: "Head of UA at Digitalbeat | mobile games" };

test("ім'я збігається будь-якою абеткою і в будь-якому порядку", () => {
  assert.ok(nameMatches("Maria Shevchyk", "Марія Шевчик"));
  assert.ok(nameMatches("Maria Shevchyk", "Shevchyk Maria"));
  assert.ok(nameMatches("Oleksandr Kovalenko", "Alexander Kovalenko"));
  assert.ok(!nameMatches("Maria Shevchyk", "Maria Kovalenko"));
  assert.ok(!nameMatches("Maria Shevchyk", "Maria"));
  assert.ok(similarity("Shevchyk", "Шевчик") > 0.95);
  assert.equal(skeleton("Shevchyk"), skeleton("Шевчик"));
});

test("лише місто — цього мало: «можливо», не «так»", () => {
  const verdict = scoreCandidate(maria, { name: "Марія Шевчик", livesIn: "Kyiv, Ukraine" });
  assert.equal(verdict.verdict, "possible");
  assert.equal(verdict.strong, 0);
});

test("лише освіта — теж мало", () => {
  const verdict = scoreCandidate(maria, { name: "Maria Shevchyk", education: ["Kyiv National Economic University"] });
  assert.equal(verdict.verdict, "possible");
});

test("місто й освіта разом — збіг", () => {
  const verdict = scoreCandidate(maria, { name: "Maria Shevchyk", livesIn: "Kyiv", education: ["Kyiv National Economic University"] });
  assert.equal(verdict.verdict, "match");
  assert.deepEqual(verdict.factors.map((f) => f.kind).sort(), ["city", "education"]);
});

test("роботодавець — сильна ознака", () => {
  const verdict = scoreCandidate(maria, { name: "Maria Shevchyk", works: ["Head of UA at Digitalbeat LTD"] });
  assert.equal(verdict.verdict, "match");
  assert.equal(verdict.strong, 1);
});

test("фото: «та сама» підтверджує, «інша» перекреслює все", () => {
  assert.equal(scoreCandidate({ ...maria, photoSame: "yes" }, { name: "Maria Shevchyk" }).verdict, "match");
  assert.equal(scoreCandidate({ ...maria, photoSame: "no" }, { name: "Maria Shevchyk", livesIn: "Kyiv", education: ["Kyiv National Economic University"], works: ["Digitalbeat"] }).verdict, "no");
});

test("нік в адресі: однаковий нетиповий — сильна ознака, просто ім'я — ні", () => {
  const kv = { name: "Anna Petrenko", slug: "kviringo", city: "Lviv" };
  assert.equal(scoreCandidate(kv, { name: "Anna Petrenko", nick: "kviringo" }).verdict, "match");
  assert.equal(scoreCandidate(maria, { name: "Maria Shevchyk", nick: "maria.shevchyk" }).verdict, "possible");
  assert.equal(facebookNick("https://www.facebook.com/kviringo?ref=x"), "kviringo");
  assert.equal(facebookNick("https://www.facebook.com/profile.php?id=100"), null);
  assert.equal(linkedinSlug("https://www.linkedin.com/in/maria-shevchyk-4a1b2c3d/"), "maria-shevchyk-4a1b2c3d");
});

test("інше прізвище чи лише ім'я — «ні»", () => {
  assert.equal(scoreCandidate(maria, { name: "Maria Kovalenko", livesIn: "Kyiv", works: ["Digitalbeat"] }).verdict, "no");
});

test("judgeCandidates: вибирає сильнішого, не вгадує між двома однаковими", () => {
  const strong = { name: "Maria Shevchyk", url: "https://facebook.com/a", works: ["Digitalbeat"] };
  const weak = { name: "Maria Shevchyk", url: "https://facebook.com/b", livesIn: "Kyiv" };
  const one = judgeCandidates(maria, [weak, strong]);
  assert.equal(one.found.url, "https://facebook.com/a");
  assert.equal(one.possible.length, 1);
  const twins = judgeCandidates(maria, [{ ...strong, url: "u1" }, { ...strong, url: "u2" }]);
  assert.equal(twins.found, null);
  assert.equal(twins.ambiguous, true);
  const none = judgeCandidates(maria, [{ name: "Maria Kovalenko" }]);
  assert.equal(none.found, null);
});

// ── агентські помічники (без мережі) ────────────────────────────────────────────────────────────
import { cleanProfileUrl, parseIntro, troubleOf, worthOpening } from "../agent/lib/facebook.mjs";

test("agent: Intro англійською, українською й російською", () => {
  const intro = parseIntro("Lives in Kyiv, Ukraine\nWorks at Digitalbeat\nStudied at Kyiv National Economic University\nFrom Lviv");
  assert.equal(intro.livesIn, "Kyiv, Ukraine");
  assert.equal(intro.from, "Lviv");
  assert.deepEqual(intro.works, ["Digitalbeat"]);
  assert.deepEqual(intro.education, ["Kyiv National Economic University"]);
  const uk = parseIntro("Живе в Києві\nПрацює в Digitalbeat\nВчилась в КНЕУ");
  assert.equal(uk.livesIn, "Києві");
  assert.deepEqual(uk.works, ["Digitalbeat"]);
  assert.deepEqual(uk.education, ["КНЕУ"]);
  const ru = parseIntro("Живёт в Киеве\nРаботает в Digitalbeat");
  assert.equal(ru.livesIn, "Киеве");
});

test("agent: які профілі варто відкривати і які посилання беремо", () => {
  assert.ok(worthOpening("Maria Shevchyk", "Марія Шевчик"));
  assert.ok(worthOpening("Maria Shevchyk", "Shevchyk Maria"));
  assert.ok(!worthOpening("Maria Shevchyk", "Maria Kovalenko"));
  assert.equal(cleanProfileUrl("https://www.facebook.com/maria.shevchyk?ref=search"), "https://www.facebook.com/maria.shevchyk");
  assert.equal(cleanProfileUrl("https://www.facebook.com/profile.php?id=1000123&sk=about"), "https://www.facebook.com/profile.php?id=1000123");
  assert.equal(cleanProfileUrl("https://www.facebook.com/groups/abc123/"), null);
  assert.equal(cleanProfileUrl("https://www.facebook.com/search/people/?q=x"), null);
});

test("agent: перевірка й вихід з акаунта розпізнаються", () => {
  assert.match(troubleOf({ url: "https://www.facebook.com/checkpoint/123" }), /перевірка/);
  assert.match(troubleOf({ text: "Your account is restricted" }), /перевірка/);
  assert.match(troubleOf({ hasLogin: true }), /не залогінений/);
  assert.equal(troubleOf({ url: "https://www.facebook.com/", text: "Home" }), "");
});

// ── черга пошуків ───────────────────────────────────────────────────────────────────────────────
import { claimNext, emptyLookups, finishLookup, knownFacebook, lookupView, personFromContact, queueLookup, STALE_RUNNING_MS } from "../social/facebook-lookups.mjs";

const contact = { id: "c1", name: "Maria Shevchyk", company: "Digitalbeat", position: "Head of UA", country: "Ukraine", linkedin: "https://www.linkedin.com/in/maria-shevchyk-4a1b2c3d/", custom_fields: { city: "Kyiv" } };

test("черга: одна людина — один активний пошук; свіжий готовий не повторюється без force", () => {
  const store = emptyLookups();
  const first = queueLookup(store, { contactId: "c1", person: personFromContact(contact) });
  assert.equal(first.reused, false);
  assert.equal(queueLookup(store, { contactId: "c1", person: personFromContact(contact) }).reused, true);
  const job = claimNext(store);
  assert.equal(job.id, first.item.id);
  assert.equal(job.state, "running");
  assert.equal(claimNext(store), null);
  finishLookup(store, job.id, { result: { found: null, possible: [], ambiguous: false, searched: { candidates: 0, via: "apify" }, note: "" } });
  assert.equal(queueLookup(store, { contactId: "c1", person: {} }).reused, true);
  const again = queueLookup(store, { contactId: "c1", person: personFromContact(contact), force: true });
  assert.equal(again.reused, false);
});

test("черга: готовий результат з наших акаунтів Facebook (не Apify) не береться, пошук ставиться заново", () => {
  const store = emptyLookups();
  const { item } = queueLookup(store, { contactId: "c3", person: {} });
  claimNext(store);
  finishLookup(store, item.id, { result: { found: null, possible: [], ambiguous: false, searched: { profile: "fb 1", candidates: 8 }, note: "Збігів за іменем нема." }, profile: "fb 1" });
  const again = queueLookup(store, { contactId: "c3", person: {} });
  assert.equal(again.reused, false);
  assert.notEqual(again.item.id, item.id);
});

test("черга: завислий пошук повертається вдруге, а далі стає «не вийшло»", () => {
  const store = emptyLookups();
  const { item } = queueLookup(store, { contactId: "c2", person: {} });
  const t0 = new Date("2026-12-01T10:00:00Z");
  claimNext(store, t0);
  assert.equal(claimNext(store, new Date(t0.getTime() + STALE_RUNNING_MS + 1000)).id, item.id);
  assert.equal(item.attempts, 2);
  assert.equal(claimNext(store, new Date(t0.getTime() + 3 * STALE_RUNNING_MS)), null);
  assert.equal(item.state, "failed");
});

test("людина з CRM → вхід пошуку; відомий Facebook не шукаємо; у виді немає внутрішнього", () => {
  const person = personFromContact(contact);
  assert.equal(person.slug, "maria-shevchyk-4a1b2c3d");
  assert.equal(person.city, "Kyiv");
  assert.deepEqual(person.employers, ["Digitalbeat"]);
  assert.equal(knownFacebook({ custom_fields: { facebook: "https://www.facebook.com/maria.s" } }), "https://www.facebook.com/maria.s");
  assert.equal(knownFacebook(contact), "");
  const store = emptyLookups();
  const { item } = queueLookup(store, { contactId: "c1", person });
  finishLookup(store, item.id, { result: { found: { name: "Maria Shevchyk", url: "https://www.facebook.com/m", factors: [{ text: "x" }], avatar: "SECRET" }, possible: [], ambiguous: false, searched: null, note: "" } });
  const view = lookupView(item);
  assert.equal(view.state, "done");
  assert.equal(view.found.url, "https://www.facebook.com/m");
  assert.ok(!JSON.stringify(view).includes("SECRET"));
});
