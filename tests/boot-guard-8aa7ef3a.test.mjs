import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

/** Відкрив портал саме під час викатки: сторінка перезапускається сама, але не крутиться колом (таск 8aa7ef3a). */
const page = readFileSync(new URL("../app/index.html", import.meta.url), "utf8");
const code = /<script id="bootGuard">([\s\S]*?)<\/script>/.exec(page)[1];

function open(memory) {
  const seen = { reloads: 0, wait: 0 };
  let handler;
  const window = {};
  vm.runInNewContext(code, {
    window, addEventListener: (type, fn) => { handler = fn; }, location: { reload: () => { seen.reloads += 1; } },
    setTimeout: (fn, wait) => { seen.wait = wait; fn(); return 1; },
    sessionStorage: { getItem: (key) => memory[key] ?? null, setItem: (key, value) => { memory[key] = value; } }
  });
  return { seen, window, fail: (event) => handler({ target: window, ...event }) };
}

test("файли різних версій — перезавантаження, не більше п'яти разів", () => {
  const memory = {};
  for (let turn = 0; turn < 7; turn += 1) {
    const tab = open(memory);
    tab.fail({ message: "Uncaught SyntaxError: The requested module './core.js' does not provide an export named 'patchHtml'" });
    tab.fail({ target: { id: "mainScript" } });
    assert.equal(tab.seen.reloads, turn < 5 ? 1 : 0, `спроба ${turn + 1}`);
  }
});

test("помилка в уже запущеній сторінці чи чужого файла її не перезавантажує", () => {
  const tab = open({});
  tab.fail({ target: { id: "lucideScript" } });
  tab.fail({ message: "x is undefined" });
  tab.window.outboundStarted = true;
  tab.fail({ message: "module export" });
  assert.equal(tab.seen.reloads, 0);
});

test("захист стоїть перед main.js і знімається після запуску", () => {
  assert.ok(page.indexOf('id="bootGuard"') < page.indexOf('id="mainScript"'));
  assert.match(readFileSync(new URL("../app/core.js", import.meta.url), "utf8"), /bootApplication\([^)]*\) \{[\s\S]{0,200}outboundStarted = true[\s\S]*removeItem\("outboundBootTries"\)/);
});
