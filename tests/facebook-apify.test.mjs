import assert from "node:assert/strict";
import test from "node:test";

import { candidatesFromResults, factsFromSnippet, nameFromTitle, profileUrl, searchInput, searchQueries } from "../social/facebook-apify.mjs";

/** Таск c25283f7: видача Google (Apify) → кандидати Facebook. Лише профілі людей, без пошуку в мережі. */
test("адреси: профілі людей так, групи, сторінки й пости ні", () => {
  assert.equal(profileUrl("http://www.facebook.com/people/Ryan-Bayless/61591454176144/"), "https://www.facebook.com/people/Ryan-Bayless/61591454176144/");
  assert.equal(profileUrl("https://www.facebook.com/profile.php?id=100012345678&sk=photos"), "https://www.facebook.com/profile.php?id=100012345678");
  assert.equal(profileUrl("https://facebook.com/john.doe.12/posts/99"), "https://www.facebook.com/john.doe.12");
  for (const bad of ["https://www.facebook.com/groups/x", "https://www.facebook.com/watch/?v=1", "https://example.com/john", "https://www.facebook.com/", "https://www.facebook.com/pages/Acme/123", "not a url"]) {
    assert.equal(profileUrl(bad), "", bad);
  }
});

test("заголовок і уривок: імʼя, де живе, де вчився, де працює", () => {
  assert.equal(nameFromTitle("Maria Shevchyk - Head of UA | Facebook"), "Maria Shevchyk");
  assert.equal(nameFromTitle("Ryan Bayless"), "Ryan Bayless");
  assert.deepEqual(factsFromSnippet("Lives in Kyiv · Works at AdAction · Studied at KNU. From Lviv"), { livesIn: "Kyiv", from: "Lviv", education: ["KNU"], works: ["AdAction"] });
  assert.deepEqual(factsFromSnippet(""), { livesIn: "", from: "", education: [], works: [] });
});

test("кандидати: без дублів і без не-профілів, уривок лишається в about", () => {
  const page = { organicResults: [
    { url: "https://www.facebook.com/maria.s", title: "Maria S | Facebook", description: "Works at Digitalbeat" },
    { url: "https://www.facebook.com/maria.s/photos", title: "Maria S photos", description: "Lives in Kyiv" },
    { url: "https://www.facebook.com/groups/g", title: "Group", description: "" }
  ] };
  const rows = candidatesFromResults([page, { organicResults: [] }, null]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].nick, "maria.s");
  assert.match(rows[0].about, /Digitalbeat/);
  assert.match(rows[0].about, /Lives in Kyiv/);
  assert.deepEqual(rows[0].works, ["Digitalbeat"]);
});

test("запити: не більше трьох, компанія й місто враховані", () => {
  const queries = searchQueries({ name: "Maria Shevchyk", company: "Digitalbeat", city: "Kyiv" });
  assert.equal(queries.length, 3);
  assert.match(queries[0], /"Maria Shevchyk" "Digitalbeat"/);
  assert.match(queries[1], /"Kyiv"/);
  assert.match(queries[2], /facebook\.com\/people/);
  assert.deepEqual(searchQueries({ name: "" }), []);
  assert.equal(searchInput(queries).queries.split("\n").length, 3);
  assert.equal(searchInput(queries).maxPagesPerQuery, 1);
});
