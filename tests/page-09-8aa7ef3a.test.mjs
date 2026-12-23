import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

// Сторінка «Що продаємо» (таск 8aa7ef3a): фраза й посилання для DM під шапкою, «Зберегти» під рукою,
// вибір продукту й свіжі дані не чіпають решти. Виконується весь модуль екрана; підроблені сторінка й
// мережа (сам patchHtml, зокрема data-key, у справжньому браузері перевіряє patch-html.test.mjs).

const SOURCE = readFileSync(new URL("../app/screens/pitch.js", import.meta.url), "utf8").replace(/^import \{[^}]*\} from "[^"]+";\n/gm, "");
const CSS = readFileSync(new URL("../app/styles/pitch.css", import.meta.url), "utf8");

const product = (id, more = {}) => ({
  id, name: `Продукт ${id}`, badgeLabel: "", badgeTone: "muted", price: "$100", pitch: "", oneLiner: `line ${id}`, company: "", linkedinRules: "",
  updatedAt: "2026-12-01T10:00:00Z", updatedBy: "", sections: [{ id: "s", title: "Кому", text: "усім" }],
  links: [{ id: "l1", label: "Кейс", url: "https://x.test/1" }], files: [], updates: [], ...more
});
const bookOf = (products, canEdit = true) => ({ canEdit, intro: "вступ", products });

function screen({ hash = "" } = {}) {
  const asked = [];
  const on = {};
  const drawn = [];
  const page = { html: "", set innerHTML(value) { this.html = value; } };
  let hooks;
  let reset;
  const context = vm.createContext({
    console, Date, setTimeout,
    window: { location: { hash }, history: { replaceState() {} }, confirm: () => true, localStorage: { getItem: () => null, setItem() {} }, matchMedia: () => ({ matches: false }) },
    document: { getElementById: (id) => (id === "pitchRoot" ? page : null), querySelector: () => null, addEventListener: (type, run) => { on[type] = run; } },
    answerTurn: () => { let current = 0; return { next: () => (current += 1), is: (mine) => mine === current }; },
    api: (path, options) => new Promise((resolve, reject) => asked.push({ path, options, resolve, reject })),
    escapeHtml: String, escapeAttr: String, refreshIcons() {},
    onScreen: (view, given) => { hooks = given; },
    onCacheReset: (run) => { reset = run; },
    patchHtml: (target, html) => { target.html = html; drawn.push(html); }
  });
  vm.runInContext(SOURCE, context);
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  const within = (id) => ({ dataset: { key: id } });
  const click = (act, { id = "", card = "" } = {}) => {
    const target = { dataset: { act, id }, closest: (what) => (what.startsWith("#pitchRoot") ? target : card ? within(card) : null) };
    on.click({ target });
  };
  const form = (kind, { card = "", draft = "", values = {} } = {}) => {
    const node = {
      dataset: { form: kind, draft }, wasReset: false, reset() { this.wasReset = true; },
      closest: (what) => (what.startsWith("#pitchRoot") ? node : card ? within(card) : null),
      querySelector: (what) => ({ value: values[/name="(\w+)"/.exec(what)?.[1]] ?? "" }), querySelectorAll: () => []
    };
    return node;
  };
  return {
    page, asked, drawn, click, form, reset: () => reset(), hooks,
    type: (node, name, value) => on.input({ target: { name, value, closest: () => node } }),
    submit: (node) => on.submit({ target: node, preventDefault() {} }),
    async answer(index, data) { asked[index].resolve(data); await settle(); },
    async fail(index, message) { asked[index].reject(new Error(message)); await settle(); }
  };
}

async function opened(book = bookOf([product("a"), product("b")]), options) {
  const ui = screen(options);
  ui.hooks.open();
  await ui.answer(0, book);
  return ui;
}

const card = (html) => /<article[\s\S]*<\/article>/.exec(html)[0];
const side = (html) => /<aside[\s\S]*<\/aside>/.exec(html)[0];

test("перше відкриття: до відповіді один рядок, а не розкладка, яку вступ потім зсуне", async () => {
  const ui = screen();
  ui.hooks.open();
  assert.match(ui.page.html, /Завантажую смисли…/);
  assert.doesNotMatch(ui.page.html, /pitch-layout/);
  assert.equal(ui.asked[0].path, "/api/pitch");
  assert.equal(ui.asked[0].options.stale, true);
});

test("фраза й посилання для DM — одразу під шапкою, до розділів", async () => {
  const html = card((await opened()).page.html);
  const at = (text) => { const index = html.indexOf(text); assert.ok(index >= 0, text); return index; };
  assert.ok(at("</header>") < at("DM one-liner") && at("DM one-liner") < at("Що слати в DM") && at("Що слати в DM") < at(">Кому<"));
});

test("вибір продукту: картка під іншим ключем, рядки списку ті самі, крім виділення", async () => {
  const ui = await opened();
  const before = ui.page.html;
  assert.match(card(before), /class="pitch-view" data-key="a"/);
  ui.click("select", { id: "b" });
  assert.match(card(ui.page.html), /class="pitch-view" data-key="b"/);
  assert.match(side(ui.page.html), /pitch-list-item active" data-key="b"/);
  assert.equal(side(ui.page.html).replace(" active", ""), side(before).replace(" active", ""));
  assert.equal(ui.asked.length, 1, "без нового читання");
});

test("свіжі дані при відкритому редакторі: форма та сама й недоторкана, навіть коли продукт зник", async () => {
  const ui = await opened();
  ui.click("select", { id: "b" });
  ui.click("edit", { card: "b" });
  assert.match(card(ui.page.html), /<form class="pitch-editor"[^>]*data-key="b" data-patch-skip>/);
  ui.hooks.fresh();
  await ui.answer(1, bookOf([product("a", { price: "$200" })]));
  assert.match(card(ui.page.html), /data-key="b" data-patch-skip>/);
  ui.submit(ui.form("product", { card: "b", values: { name: "B" } }));
  assert.equal(ui.asked[2].path, "/api/pitch/products/b", "запис іде у свій продукт, а не в перший зі списку");
});

test("свіжі дані без відкритої форми: нова ціна на місці, вибір лишається", async () => {
  const ui = await opened();
  ui.click("select", { id: "b" });
  ui.hooks.fresh();
  await ui.answer(1, bookOf([product("a"), product("b", { price: "$777" })]));
  assert.match(card(ui.page.html), /data-key="b"[\s\S]*\$777/);
});

test("форма вступу теж переживає свіжі дані", async () => {
  const ui = await opened();
  ui.click("edit-intro");
  ui.hooks.fresh();
  await ui.answer(1, bookOf([product("a")]));
  assert.match(ui.page.html, /data-form="intro" data-key="intro-form" data-patch-skip>/);
});

test("набране в «+ Апдейт» переживає свіжі дані й сусідню дію, не переходить до іншого продукту", async () => {
  const ui = await opened();
  const update = ui.form("update", { card: "a", draft: "update:a", values: { text: "знижка до січня" } });
  ui.type(update, "text", "знижка до січня");
  ui.hooks.fresh();
  await ui.answer(1, bookOf([product("a"), product("b")]));
  const open = /data-form="update">\s*<textarea[^>]*>знижка до січня</;
  assert.match(ui.page.html, open);
  const link = ui.form("link", { card: "a", draft: "link:a", values: { url: "https://x.test/2" } });
  ui.submit(link);
  await ui.answer(2, { book: bookOf([product("a"), product("b")]) });
  assert.match(ui.page.html, open);
  assert.ok(link.wasReset);
  ui.click("select", { id: "b" });
  assert.doesNotMatch(ui.page.html, /знижка до січня/);
  ui.click("select", { id: "a" });
  ui.submit(update);
  await ui.answer(3, { book: bookOf([product("a"), product("b")]) });
  assert.doesNotMatch(ui.page.html, /знижка до січня/, "додане вдруге не пропонується");
  assert.match(ui.page.html, /data-form="update" hidden>/);
});

test("читання, почате до запису, не повертає старого", async () => {
  const ui = await opened();
  ui.hooks.open();
  ui.click("delete-link", { id: "l1", card: "a" });
  assert.equal(ui.asked[2].path, "/api/pitch/products/a/links/l1/delete");
  await ui.answer(2, { book: bookOf([product("a", { links: [] })]) });
  await ui.answer(1, bookOf([product("a")]));
  assert.doesNotMatch(ui.page.html, /x\.test\/1/);
  ui.hooks.fresh();
  assert.equal(ui.asked[3].options.stale, undefined, "після запису свіже читається з сервера");
});

test("збереження, що дійшло після переходу, не закриває форму іншого продукту", async () => {
  const ui = await opened();
  ui.click("edit", { card: "a" });
  ui.submit(ui.form("product", { card: "a", values: { name: "A" } }));
  ui.click("select", { id: "b" });
  ui.click("edit", { card: "b" });
  await ui.answer(1, { book: bookOf([product("a"), product("b")]) });
  assert.match(card(ui.page.html), /class="pitch-editor"[^>]*data-key="b"/);
});

test("помилка оновлення: показане лишається, поруч «Повторити»", async () => {
  const ui = await opened();
  ui.hooks.open();
  await ui.fail(1, "збій");
  assert.match(ui.page.html, /Не вдалося оновити[\s\S]*data-act="reload">Повторити/);
  assert.match(ui.page.html, /Продукт a/);
  ui.click("reload");
  await ui.answer(2, bookOf([product("a")]));
  assert.doesNotMatch(ui.page.html, /Не вдалося оновити/);
});

test("увійшов хтось інший: ні чужої книги, ні чужого редактора", async () => {
  const ui = await opened();
  ui.click("edit", { card: "a" });
  ui.reset();
  assert.equal(ui.page.html, "");
  ui.hooks.open();
  assert.doesNotMatch(ui.page.html, /Продукт a|pitch-editor/);
});

test("лідген без права правити не бачить форм", async () => {
  const ui = await opened(bookOf([product("a")], false));
  assert.doesNotMatch(ui.page.html, /<form|data-act="(edit|reveal|delete-link)"/);
});

test("шапка редактора липка, і картка їй не заважає", () => {
  const rule = (selector) => new RegExp(`\\n${selector.replace(".", "\\.")} \\{([^}]*)\\}`).exec(CSS)[1];
  assert.match(rule(".pitch-editor-head"), /position: sticky;\s*top: 0;/);
  assert.match(rule(".pitch-card"), /overflow: clip;/);
  assert.doesNotMatch(rule(".pitch-card"), /overflow(-[xy])?: (hidden|auto|scroll)/);
});
