import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

/** Те, що браузер уже знає, стоїть у першому кадрі, а не зсуває сторінку за мить (Тестер 22.12, таск 8aa7ef3a). */
const read = (path) => readFileSync(new URL(`../app/${path}`, import.meta.url), "utf8");

test("мітки AI пам'ятаються разом із розмовами: після перезавантаження список не пересортовується", () => {
  const keys = /const WARMUP_INBOX_REMEMBERED = (\[[^\]]*\]);/.exec(read("screens/warmup-accounts.js"))[1];
  assert.ok(JSON.parse(keys).includes("aiLabels"));
});

test("розмова з минулого разу читається поруч зі списком, коли список є з пам'яті", () => {
  const open = /onScreen\("inbox", \{\n  open: async \(\) => \{([\s\S]*?)\n  \}\n\}\);/.exec(read("screens/inbox.js"))[1];
  const ready = open.slice(open.indexOf("renderWarmupInbox();"), open.indexOf("} else {"));
  assert.ok(ready.indexOf("openAgain();") < ready.indexOf("await loadWarmupInbox();"));
  // Без пам'яті збережена розмова чекає список: застосована раніше, вона стерлась би перезавантаженням.
  const cold = open.slice(open.indexOf("} else {"));
  assert.ok(cold.indexOf("await loadWarmupInbox();") < cold.indexOf("openAgain();"));
});

test("«Налаштування»: збережений список акаунтів намальовано ще до відповіді сервера", () => {
  const code = read("account-assign.js").replace(/^import \{[^}]*\} from "[^"]+";\n/gm, "").replace(/^export /gm, "");
  const nodes = new Map();
  const node = (id) => { if (!nodes.has(id)) nodes.set(id, { id, hidden: true, innerHTML: "", classList: { toggle() {} } }); return nodes.get(id); };
  const context = vm.createContext({
    document: { getElementById: node, addEventListener() {} }, localStorage: { getItem: () => null },
    answerTurn: () => ({ next: () => 1, is: () => true }), api: () => new Promise(() => {}),
    escapeAttr: String, escapeHtml: String, patchHtml: (target, html) => { target.innerHTML = html; },
    getCacheEpoch: () => 0, onCacheReset() {}, rememberRead() {}, segmentedHtml: () => "",
    recallRead: () => ({ accounts: [{ id: "a1", name: "Susana", technical: "P1", leadgenId: "" }], people: [] })
  });
  vm.runInContext(code, context);
  context.renderAccountAssignments({ role: "admin" });
  assert.match(node("accountAssignList").innerHTML, /Susana/);
});
