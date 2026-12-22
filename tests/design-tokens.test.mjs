// Кольори — лише константи з app/styles/tokens.css, перемикачі — лише app/controls.js
// (Павло 22.12: «зробити їх всі константами … і навіть кожен перемикач має перевикористовувати той самий код»).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";

const APP = new URL("../app/", import.meta.url);
const read = (path) => readFileSync(new URL(path, APP), "utf8");
const stripComments = (text) => text.replace(/\/\*[\s\S]*?\*\//g, "");
const sheets = readdirSync(new URL("styles/", APP)).filter((file) => file.endsWith(".css"));
const scripts = [
  ...readdirSync(APP).filter((file) => file.endsWith(".js")),
  ...readdirSync(new URL("screens/", APP)).filter((file) => file.endsWith(".js")).map((file) => `screens/${file}`)
];

const COLOR_LITERAL = /(?<![&\w])#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch)\(|:\s*(?:white|black)\b/;

test("кольори в стилях — лише в tokens.css", () => {
  for (const file of sheets.filter((name) => name !== "tokens.css")) {
    stripComments(read(`styles/${file}`)).split("\n").forEach((line, index) => {
      assert.doesNotMatch(line, COLOR_LITERAL, `${file}:${index + 1} пише колір сам: ${line.trim()}`);
    });
  }
});

test("у розмітці з JS кольори теж лише через var(--…)", () => {
  for (const file of scripts) {
    read(file).split("\n").forEach((line, index) => {
      // Логотип Google — їхні кольори бренду, не наша палітра.
      if (/^const GOOGLE_G = /.test(line)) return;
      assert.doesNotMatch(line.replace(/\/\/.*$/, ""), COLOR_LITERAL, `${file}:${index + 1} пише колір сам`);
    });
  }
});

test("кожна var(--…) веде на оголошену константу", () => {
  const css = sheets.map((file) => read(`styles/${file}`)).join("\n");
  const js = scripts.map((file) => read(file)).join("\n");
  const declared = new Set([...`${css}\n${js}`.matchAll(/(--[\w-]+)\s*:/g)].map((match) => match[1]));
  for (const [source, text] of [["css", css], ["js", js]]) {
    for (const [, name] of text.matchAll(/var\((--[\w-]+)/g)) {
      assert.ok(declared.has(name), `${source}: var(${name}) ніде не оголошено`);
    }
  }
});

test("палітра одна: :root з кольорами є лише в tokens.css", () => {
  for (const file of sheets.filter((name) => name !== "tokens.css")) {
    for (const [block] of stripComments(read(`styles/${file}`)).matchAll(/:root\s*\{[^}]*\}/g)) {
      assert.doesNotMatch(block, /--(bg|ink|accent|surface|line|sm-[\w-]+)\s*:/, `${file} заводить свою палітру`);
    }
  }
  assert.ok(read("index.html").indexOf("/styles/tokens.css") < read("index.html").indexOf("/styles/base.css"), "tokens.css підключено першим");
});

test("перемикачі малює лише app/controls.js", async () => {
  for (const file of scripts.filter((name) => name !== "controls.js")) {
    const code = read(file);
    assert.doesNotMatch(code, /role="switch"/, `${file} малює свій перемикач — візьміть switchHtml`);
    assert.doesNotMatch(code, /class="segmented/, `${file} малює свій вибір варіантів — візьміть segmentedHtml`);
    assert.doesNotMatch(code, /class="[^"]*(toggle-track|toggle-thumb|-switch\b)/, `${file} малює свою доріжку перемикача`);
  }
  const css = sheets.filter((file) => file !== "controls.css").map((file) => stripComments(read(`styles/${file}`))).join("\n");
  assert.doesNotMatch(css, /\.(segmented|switch)\b[^{,]*\b(input|button)\b[^{]*\{/, "вигляд перемикача живе лише в controls.css");
  assert.doesNotMatch(css, /\.(warmup-toggle|settings-toggle|triage-switch|today-scope|esp-report-tabs|reports-tabs|tri-tab)\b/, "старий перемикач повернувся");
  assert.doesNotMatch(css, /input\[type="checkbox"\][^{]*\{[^}]*appearance:\s*none/, "свій вигляд прапорця поза controls.css");

  const { switchHtml, segmentedHtml } = await import("../app/controls.js");
  const on = switchHtml({ on: true, label: "Запити <в друзі>", attrs: 'data-x="1"', aria: "A" });
  assert.match(on, /^<label class="switch"><input type="checkbox" role="switch" data-x="1" checked aria-label="A" \/><span class="switch-label">Запити &lt;в друзі&gt;<\/span><\/label>$/);
  assert.match(switchHtml({ disabled: true }), / disabled \/>/);
  const group = segmentedHtml([["mine", "Мої"], ["all", "Усі", "команда"]], "all", "data-scope", { label: "Чиї" });
  assert.match(group, /^<div class="segmented" role="group" aria-label="Чиї">/);
  assert.match(group, /<button type="button" class="" data-scope="mine" aria-pressed="false">Мої<\/button>/);
  assert.match(group, /<button type="button" class="is-on" data-scope="all" aria-pressed="true">Усі<small>команда<\/small><\/button>/);
  assert.match(segmentedHtml([["a", "A"]], "a", "data-t", { tabs: true }), /role="tablist".*role="tab" aria-selected="true"/);
});

test("вибір одного з кількох — теж лише segmentedHtml: жоден екран не верстає власних вкладок із data-…", () => {
  for (const [file, name] of [["work.js", "data-work-period"], ["mail-leads.js", "data-leads-tab"], ["inbox.js", "data-warmup-inbox-replied"], ["warmup-accounts.js", "data-warmup-people-filter"]]) {
    const source = readFileSync(new URL(`../app/screens/${file}`, import.meta.url), "utf8");
    assert.match(source, new RegExp(`segmentedHtml\\([\\s\\S]{0,420}"${name}"`), file);
    assert.doesNotMatch(source, new RegExp(`<button[^>]*${name}=`), file);
  }
});

test("панелі всіх екранів — кольором «Нових лідів»; меню й вікна суцільні (Павло 22.12)", () => {
  const css = (name) => readFileSync(new URL(`../app/styles/${name}.css`, import.meta.url), "utf8");
  assert.match(css("tokens"), /--surface: color-mix\(in srgb, var\(--sm-ground\) \d+%, transparent\);/);
  assert.match(css("tokens"), /--surface-pop: var\(--sm-paper2\);/);
  for (const [name, selector] of [["dropdown", ".dd-menu"], ["contacts", ".folder-picker-menu"], ["home-triage", ".triage-picker-menu"], ["mail-campaigns", ".mc-modal"], ["base", "dialog"], ["stats", ".stats-tip"]]) {
    const rules = css(name).split("}").filter((rule) => rule.split("{")[0].trim().endsWith(selector));
    assert.ok(rules.some((rule) => /background: var\(--surface-pop\)/.test(rule)), selector);
  }
});
