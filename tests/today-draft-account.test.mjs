import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";

// 11.12: чернетка відповіді у Workspace падала «loadAccount is not defined» — server.mjs кликав його без імпорту.
test("server.mjs імпортує loadAccount, яким чернетка відповіді бере персону акаунта", async () => {
  const source = await readFile(new URL("../server.mjs", import.meta.url), "utf8");
  assert.match(source, /loadAccount\(/);
  assert.match(source, /^import \{[^}]*\bloadAccount\b[^}]*\} from "\.\/warmup\/store\.mjs";$/m);
});
