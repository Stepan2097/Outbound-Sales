import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { homedir } from "node:os";
import { join } from "node:path";
import test from "node:test";

/**
 * Сторінка «Відповіді на листи» (таск 8aa7ef3a): набране не губиться, шапка розмови стоїть
 * одразу, міняється лише змінене, а після відправки поле порожнє навіть із фокусом у ньому.
 * Справжні екран, patch.js і стилі у справжньому браузері; підставний лише core.js із відповідями.
 */
const app = (path) => readFileSync(new URL(`../app/${path}`, import.meta.url), "utf8");

function browser() {
  const root = [join(homedir(), "Library/Caches/ms-playwright"), join(homedir(), ".cache/ms-playwright")].find((path) => existsSync(path));
  if (!root) return null;
  for (const name of readdirSync(root).filter((entry) => entry.startsWith("chromium_headless_shell")).sort().reverse()) {
    for (const inner of readdirSync(join(root, name))) {
      const path = join(root, name, inner, "chrome-headless-shell");
      if (existsSync(path)) return path;
    }
  }
  return null;
}

const CORE = `
export { patchHtml } from "/patch.js";
export const asked = [];
export const hooks = [];
export const api = (path, options = {}) => new Promise((resolve, reject) => asked.push({ path, method: options.method || "GET", body: options.body ? JSON.parse(options.body) : null, resolve, reject }));
export const onScreen = (view, hook) => hooks.push(hook);
export const answerTurn = () => { let current = 0; return { next: () => (current += 1), is: (mine) => mine === current }; };
export const escapeHtml = (value) => String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
export const escapeAttr = escapeHtml;
export const refreshIcons = () => {};
export const uaPlural = (count, one, few, many) => { const a = count % 10, b = count % 100; return a === 1 && b !== 11 ? one : a >= 2 && a <= 4 && (b < 12 || b > 14) ? few : many; };
`;

async function inPage() {
  const out = {};
  const check = (name, value) => { out[name] = value; };
  const { asked, hooks } = await import("/core.js");
  const { unibox } = await import("/screens/mail-inbox.js");
  await import("/screens/esp-inbox.js");
  const $ = (selector) => document.querySelector(selector);
  const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
  const last = (part, method = "GET") => asked.filter((row) => row.path.includes(part) && row.method === method).at(-1);
  const count = (part, method = "GET") => asked.filter((row) => row.path.includes(part) && row.method === method).length;
  const type = (text) => { const field = $("#uniboxReplyText"); field.focus(); field.value = text; field.dispatchEvent(new Event("input", { bubbles: true })); };
  const send = () => $("#uniboxReply").dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  const row = (key, extra = {}) => ({ key, contact: `${key}@x.com`, name: `Ім'я ${key}`, company: `Фірма ${key}`, sender: "we@send.com", subject: `Тема ${key}`, snippet: "s", count: 2, label: null, lastAt: "2026-12-20T10:00:00Z", lastDirection: "in", human: true, unsubscribed: false, starred: false, unread: false, ...extra });
  const page = (rows, counts = {}) => ({ folder: "inbox", total: rows.length, offset: 0, limit: 50, rows, senders: [], campaigns: [], problems: [], labels: { positive: "Зацікавлений" }, counts: { inbox: 37, unread: 3, auto: 1, unsubscribed: 0, sent: 90, starred: 0, bounced: 0, ...counts } });
  const letters = (many) => Array.from({ length: many }, (_, index) => ({ direction: index % 2 ? "in" : "out", kind: index % 2 ? "replied" : "sent", gmailId: `g${index}`, at: "2026-12-20T10:00:00Z", text: `лист ${index}\n`.repeat(12), label: null }));
  const thread = (key, many = 2, extra = {}) => ({ labels: { positive: "Зацікавлений", negative: "Ні" }, mode: "gmail", liveSend: true, thread: { ...row(key), messages: letters(many), ...extra } });
  const inboxCount = () => $('[data-unibox-folder="inbox"] b').textContent;

  // Перше відкриття: «—», а не нулі.
  for (const hook of hooks) hook.open();
  check("dashBeforeAnswer", [...document.querySelectorAll("#uniboxSide b")].every((node) => node.textContent === "—"));
  const many = Array.from({ length: 60 }, (_, index) => row(`p${index}`));
  const rows = [row("anna", { unread: true, label: "positive" }), row("boris"), ...many];
  last("/unibox?").resolve(page(rows));
  await settle();
  check("howManyNew", inboxCount() === "3 нові / 37" || inboxCount());
  check("company", $('[data-key="anna"] .unibox-company').textContent === "Фірма anna");

  // Свіжа відповідь: рядки ті самі вузли, прокрутка на місці.
  const list = $(".unibox-list");
  const borisRow = $('li[data-key="boris"]');
  list.scrollTop = 200;
  check("listScrolls", list.scrollTop === 200);
  hooks[0].fresh();
  last("/unibox?").resolve(page([row("clara"), ...rows], { inbox: 38, unread: 4 }));
  await settle();
  check("freshInPlace", $(".unibox-list") === list && $('li[data-key="boris"]') === borisRow && list.scrollTop > 0 && inboxCount() === "4 нові / 38");

  // Набране в пошуку новіше за запит — відповідь його не затирає.
  const search = $("#uniboxSearch");
  search.focus(); search.value = "ac"; search.dispatchEvent(new Event("input", { bubbles: true }));
  hooks[0].fresh();
  search.value = "acm "; search.dispatchEvent(new Event("input", { bubbles: true }));
  last("/unibox?").resolve(page(rows));
  await settle();
  check("searchKept", $("#uniboxSearch") === search && search.value === "acm " && document.activeElement === search);
  search.value = ""; search.dispatchEvent(new Event("input", { bubbles: true }));
  await new Promise((resolve) => setTimeout(resolve, 350));
  last("/unibox?").resolve(page(rows));
  await settle();

  // Шапка з рядка одразу; листи доїжджають у той самий вузол, екран — на останньому.
  const place = $(".unibox-list").scrollTop = 150;
  $('[data-unibox-open="anna"]').click();
  const head = $(".unibox-thread");
  check("headAtOnce", head.dataset.key === "anna" && head.querySelector("h2").textContent === "Тема anna" && !$("#uniboxReply"));
  last("/thread").resolve(thread("anna", 6, { unread: true }));
  await settle();
  const lastLetter = [...document.querySelectorAll(".unibox-message")].at(-1).getBoundingClientRect();
  check("sameHead", $(".unibox-thread") === head);
  check("onLastLetter", (window.scrollY > 0 && lastLetter.top >= 0 && lastLetter.top < window.innerHeight) || [window.scrollY, lastLetter.top]);
  last("/unibox/read", "POST").resolve({});
  await settle();
  check("readCounted", inboxCount() === "2 нові / 37" || inboxCount());

  // Чернетка переживає мітку, зірочку, свіжу відповідь і відхід до списку.
  type("\nЧернетка для Анни");
  const field = $("#uniboxReplyText");
  $('[data-unibox-label="positive"]').click();
  last("/label", "POST").resolve({}); await settle();
  last("/thread").resolve(thread("anna", 6)); await settle();
  check("draftAfterLabel", $("#uniboxReplyText") === field && field.value === "\nЧернетка для Анни");
  const reads = count("/thread");
  $(".mail-list-bar [data-unibox-star]").click();
  last("/star", "POST").resolve({}); await settle();
  check("starOnly", count("/thread") === reads && $(".mail-list-bar [data-unibox-star]").getAttribute("aria-pressed") === "true");
  hooks[0].fresh(); last("/unibox?").resolve(page(rows)); await settle();
  check("draftAfterFresh", field.isConnected && field.value === "\nЧернетка для Анни");
  $("[data-unibox-back]").click();
  check("backToPlace", $(".unibox-list").scrollTop === place || $(".unibox-list").scrollTop);
  last("/unibox?").resolve(page(rows)); await settle();
  $('[data-unibox-open="boris"]').click(); last("/thread").resolve(thread("boris")); await settle();
  check("notInOther", $("#uniboxReplyText").value === "");
  $("[data-unibox-back]").click(); last("/unibox?").resolve(page(rows)); await settle();
  $('[data-unibox-open="anna"]').click(); last("/thread").resolve(thread("anna")); await settle();
  check("draftComesBack", $("#uniboxReplyText").value === "\nЧернетка для Анни");

  // Відмова: текст лишається.
  type("Лист"); send();
  check("lockedWhileSending", $("#uniboxReplyText").readOnly && $("#uniboxReply button").disabled);
  send();
  check("oneLetter", count("/reply", "POST") === 1);
  last("/reply", "POST").reject(new Error("не пішов")); await settle();
  check("keptOnFailure", $("#uniboxReplyText").value === "Лист" && !$("#uniboxReplyText").readOnly && $(".esp-notice").textContent === "не пішов");

  // Успіх: поле порожнє одразу, з фокусом у ньому, ще до перечитування розмови.
  // Поле намальоване порожнім і відтоді не перемальовувалось — саме тут patchHtml лишив би набране.
  $("[data-unibox-back]").click(); last("/unibox?").resolve(page(rows)); await settle();
  $('[data-unibox-open="boris"]').click(); last("/thread").resolve(thread("boris")); await settle();
  const sentField = $("#uniboxReplyText");
  type("Лист, набраний із фокусом"); send();
  check("body", JSON.stringify(last("/reply", "POST").body) === JSON.stringify({ key: "boris", contact: "boris@x.com", text: "Лист, набраний із фокусом" }));
  last("/reply", "POST").resolve({}); await settle();
  check("emptyWithFocus", $("#uniboxReplyText") === sentField && document.activeElement === sentField && sentField.value === "");
  check("saysSent", $(".esp-notice").textContent === "Надіслано.");
  last("/thread").reject(new Error("збій")); await settle();
  check("staysAfterFailedReread", sentField.isConnected && sentField.value === "" && $(".esp-notice").textContent === "Надіслано.");

  // Помилка списку не стирає рядків; пізня відповідь іншої папки не лягає під нову.
  $("[data-unibox-back]").click(); last("/unibox?").reject(new Error("збій")); await settle();
  check("rowsStay", Boolean($('li[data-key="boris"]')) && $("#uniboxMail .mail-banner").textContent.includes("Повторити"));
  $('[data-unibox-folder="sent"]').click(); const sentPage = last("/unibox?");
  check("saysUpdating", $(".mail-pager span").textContent === "Оновлюємо…");
  $('[data-unibox-folder="inbox"]').click(); last("/unibox?").resolve(page(rows)); await settle();
  sentPage.resolve(page([row("other")])); await settle();
  check("lateFolder", !$('li[data-key="other"]') && unibox.folder === "inbox");

  // Телефон: мітка видна, рядок не ширший за екран.
  const phone = document.createElement("iframe");
  phone.style.cssText = "width:390px;height:800px;border:0";
  document.body.append(phone);
  const ready = new Promise((resolve) => { phone.onload = resolve; });
  phone.srcdoc = `<!doctype html>${document.head.innerHTML}<div class="mail-page unibox" id="unibox">${$("#unibox").innerHTML}</div>`;
  await ready;
  const pill = phone.contentDocument.querySelector('li[data-key="anna"] .unibox-meta .pill').getBoundingClientRect();
  check("labelOnPhone", (pill.width > 0 && pill.height > 0 && pill.right <= 390) || [pill.width, pill.right]);
  check("phoneFits", phone.contentDocument.querySelector(".unibox-list").scrollWidth <= 390);

  // Журнал: помилка не стирає показаного.
  last("/esp/inbox").resolve({ polling: true, events: [{ at: "2026-12-20T10:00:00Z", type: "message.replied", contact: "a@x.com", sender: "we@send.com", text: "ok" }] });
  await settle();
  hooks[1].fresh(); last("/esp/inbox").reject(new Error("збій")); await settle();
  check("journalStays", $("#espInboxBody").textContent.includes("a@x.com") && Boolean($("[data-esp-inbox-retry]")));
  return out;
}

test("«Відповіді на листи»: міняється лише змінене, чернетка ціла, після відправки поле порожнє", { skip: browser() ? false : "браузера для перевірки на цій машині нема" }, async (t) => {
  const markup = /<div class="mail-page unibox" id="unibox">[\s\S]*?<\/section>\s*<\/div>\s*<\/div>\s*<\/div>/.exec(app("index.html"))[0];
  const styles = [...app("index.html").matchAll(/<link rel="stylesheet" href="(\/styles\/[^"]+)"/g)].map((match) => `<link rel="stylesheet" href="${match[1]}">`).join("");
  const page = `<!doctype html><html><head><meta charset="utf-8">${styles}</head><body>${markup}<script type="module">(${inPage})().then((r)=>r,(e)=>({error:String(e.stack)})).then((r)=>fetch("/done",{method:"POST",body:JSON.stringify(r)}));</script></body></html>`;
  let done;
  const result = new Promise((resolve) => { done = resolve; });
  const server = createServer((request, response) => {
    if (request.url === "/done") { let body = ""; request.on("data", (part) => { body += part; }).on("end", () => { response.end(); done(JSON.parse(body)); }); return; }
    const file = /^\/((?:screens\/(?:mail|esp)-inbox|patch|dropdown|core)\.js|styles\/[\w-]+\.css)$/.exec(request.url)?.[1];
    response.setHeader("Content-Type", file?.endsWith(".js") ? "text/javascript" : file ? "text/css" : "text/html; charset=utf-8");
    response.end(file === "core.js" ? CORE : file ? app(file) : request.url === "/" ? page : "");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const child = execFile(browser(), ["--no-sandbox", "--disable-gpu", "--window-size=1280,800", "--remote-debugging-port=0", `http://127.0.0.1:${server.address().port}/`], () => {});
  t.after(() => { child.kill(); server.closeAllConnections(); server.close(); });
  const answer = await Promise.race([result, new Promise((_, reject) => setTimeout(() => reject(new Error("браузер не відповів за 40 с")), 40_000).unref())]);
  assert.equal(answer.error, undefined);
  for (const [name, value] of Object.entries(answer)) assert.equal(value, true, `${name}: ${JSON.stringify(value)}`);
  assert.equal(Object.keys(answer).length, 29);
});
