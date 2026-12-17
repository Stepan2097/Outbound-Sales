import test from "node:test";
import assert from "node:assert/strict";
import { contactAsProspect, withPersonLinkedin } from "../contacts/store.mjs";

// Таск f61f7f8b: у базі агенцій linkedin = сторінка компанії; профіль людини в custom_fields.linkedin_person.
test("знайдений профіль людини стає linkedin, сторінка компанії не губиться", () => {
  const row = { id: "x", linkedin: "http://www.linkedin.com/company/acme", custom_fields: { linkedin_person: "https://www.linkedin.com/in/jane-doe" } };
  const mapped = withPersonLinkedin(row);
  assert.equal(mapped.linkedin, "https://www.linkedin.com/in/jane-doe");
  assert.equal(mapped.companyLinkedin, "http://www.linkedin.com/company/acme");
  assert.equal(contactAsProspect(mapped).companyLinkedin, "http://www.linkedin.com/company/acme");
});

test("особистий linkedin у контакта лишається, сміття в полі ігнорується", () => {
  const own = { linkedin: "https://www.linkedin.com/in/own", custom_fields: { linkedin_person: "https://www.linkedin.com/in/other" } };
  assert.equal(withPersonLinkedin(own), own);
  const junk = { linkedin: "", custom_fields: { linkedin_person: "javascript:alert(1)" } };
  assert.equal(withPersonLinkedin(junk), junk);
  assert.equal(withPersonLinkedin(null), null);
});
