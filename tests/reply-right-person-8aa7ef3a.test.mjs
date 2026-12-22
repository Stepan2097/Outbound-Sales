import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

/**
 * 22.12.2026, таск 8aa7ef3a. Дві розмови відкрили одну за одною: пізня відповідь
 * сервера ставила на екран першу, а лист ішов у другу. І рядок проксі з логіном
 * та паролем приходив у браузер, де лишався у збереженому знімку «Акаунтів».
 */

const source = readFileSync(new URL("../app/screens/mail-inbox.js", import.meta.url), "utf8");
let copies = 0;

async function screen() {
  const handlers = {};
  const node = () => ({ innerHTML: "", hidden: false, addEventListener() {}, insertAdjacentHTML() {}, querySelector: () => null });
  const nodes = { uniboxToolbar: node(), uniboxSide: node(), uniboxMail: node(), uniboxEvents: node() };
  nodes.unibox = { ...node(), addEventListener: (type, handler) => { (handlers[type] ||= []).push(handler); } };
  const asked = [];
  const api = (path, options = {}) => new Promise((resolve, reject) => { asked.push({ path, body: options.body ? JSON.parse(options.body) : null, resolve, reject }); });
  globalThis.window = { localStorage: { getItem: () => null, setItem() {} }, setTimeout, clearTimeout };
  globalThis.document = { activeElement: null, getElementById: (id) => nodes[id] || null, querySelector: () => null };
  const escape = (value) => String(value ?? "").replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;");
  globalThis.__core = { api, escapeAttr: escape, escapeHtml: escape, onScreen() {}, refreshIcons() {}, uaPlural: (count, one, few, many) => many,
    patchHtml: (target, html) => { target.innerHTML = html; },
    answerTurn: () => { let current = 0; return { next: () => (current += 1), is: (mine) => mine === current }; } };
  const code = source.replace(/import (\{[^}]+\}) from "\.\.\/core\.js";/, `const $1 = globalThis.__core; /* ${copies += 1} */`);
  const { unibox } = await import(`data:text/javascript;base64,${Buffer.from(code).toString("base64")}`);
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  const open = (key) => handlers.click[0]({ target: { closest: (selector) => (selector === "[data-unibox-open]" ? { dataset: { uniboxOpen: key } } : null) } });
  // Поле й кому воно пише беруться з того, що справді намальовано.
  const submit = (text) => {
    const form = /<form class="unibox-reply" id="uniboxReply" data-key="([^"]+)" data-contact="([^"]+)"/.exec(nodes.uniboxMail.innerHTML);
    assert.ok(form, "форми відповіді на екрані нема");
    nodes.uniboxReplyText = { value: text };
    return handlers.submit[0]({ preventDefault() {}, target: { id: "uniboxReply", dataset: { key: form[1], contact: form[2] }, querySelector: () => null } });
  };
  const thread = (key) => ({ labels: {}, mode: "live", liveSend: true, thread: { key, contact: `${key}@x.com`, sender: "we@send.com", subject: key, starred: false, unread: false, messages: [] } });
  const last = (part) => asked.filter((row) => row.path.includes(part)).at(-1);
  return { unibox, nodes, asked, open, submit, thread, last, settle };
}

test("пізня відповідь про першу розмову не стає на екран другої, і лист іде тій, хто на екрані", async () => {
  const s = await screen();
  s.open("anna"); s.open("boris");
  const [anna, boris] = s.asked;
  boris.resolve(s.thread("boris")); await s.settle();
  anna.resolve(s.thread("anna")); await s.settle();
  assert.equal(s.unibox.thread.thread.key, "boris");
  s.submit("Для Бориса");
  assert.deepEqual(s.last("reply").body, { key: "boris", contact: "boris@x.com", text: "Для Бориса" });
});

test("поки відкривається друга розмова, поле першої пише першій", async () => {
  const s = await screen();
  s.open("anna"); s.asked[0].resolve(s.thread("anna")); await s.settle();
  s.open("boris"); // відповіді ще нема, на екрані Анна
  s.submit("Для Анни");
  assert.equal(s.last("reply").body.key, "anna");
});

test("відмова першої розмови не закриває другу, а невдалий лист не потрапляє в чуже поле", async () => {
  const s = await screen();
  s.open("anna"); s.asked[0].resolve(s.thread("anna")); await s.settle();
  s.submit("Лише для Анни");
  const reply = s.last("reply");
  s.submit("Лише для Анни");
  assert.equal(s.asked.filter((row) => row.path.includes("reply")).length, 1, "другий клік пішов другим листом");
  s.open("boris"); s.last("thread").resolve(s.thread("boris")); await s.settle();
  reply.reject(new Error("не пішов")); await s.settle();
  assert.equal(s.unibox.openKey, "boris");
  assert.ok(!s.nodes.uniboxMail.innerHTML.includes("Лише для Анни"));
  assert.match(s.unibox.notice, /anna@x\.com: не пішов/);
  s.open("anna"); s.last("thread").resolve(s.thread("anna")); await s.settle();
  assert.ok(s.nodes.uniboxMail.innerHTML.includes("Лише для Анни"), "написане загубилось");
});

test("збережений знімок «Акаунтів» втрачає рядок проксі, лишається «є чи нема»", async () => {
  const { dropSavedProxies } = await import("../app/cache.js");
  const value = { profiles: [{ id: 1, proxy: "http://login:pass@1.2.3.4:80" }, { id: 2, proxy: null }, { id: 3, proxy: true }] };
  assert.equal(dropSavedProxies(value), true);
  assert.deepEqual(value.profiles.map((row) => row.proxy), [true, null, true]);
  assert.equal(dropSavedProxies(value), false);
  assert.equal(dropSavedProxies(undefined), false);
});
