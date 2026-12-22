import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";

/** Без однієї дужки в esp.css стилі «Звітів кампаній» мовчки не діяли (таск 8aa7ef3a). */
test("у стилях кожна дужка закрита на своєму місці", () => {
  const folder = new URL("../app/styles/", import.meta.url);
  for (const name of readdirSync(folder).filter((file) => file.endsWith(".css"))) {
    const text = readFileSync(new URL(name, folder), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    const open = [];
    for (const part of text.matchAll(/([^{};]*)\{|\}/g)) {
      if (part[0] === "}") { assert.ok(open.length, `${name}: зайва «}»`); open.pop(); continue; }
      const selector = part[1].trim();
      assert.ok(open.every((outer) => outer.startsWith("@")), `${name}: «${selector}» усередині «${open.at(-1)}»`);
      open.push(selector);
    }
    assert.equal(open.length, 0, `${name}: не закрито «${open.at(-1)}»`);
  }
});
