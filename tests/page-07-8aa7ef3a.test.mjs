import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { homedir } from "node:os";
import { join } from "node:path";
import test from "node:test";

/**
 * «Кампанії LinkedIn» (таск 8aa7ef3a): список не чекає папок, набране не губиться, пауза й запуск
 * зачіпають лише свою кампанію, мітка міняється одразу й вертається при відмові, таймер AI один.
 * Справжні екрани, patch.js, dropdown.js і стилі у справжньому браузері; підставний лише core.js.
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
export const api = (path, options = {}) => new Promise((resolve, reject) => asked.push({ path, stale: Boolean(options.stale), method: options.method || "GET", body: options.body ? JSON.parse(options.body) : null, resolve, reject }));
export const onScreen = (view, hook) => hooks.push(hook);
export const answerTurn = () => { let current = 0; return { next: () => (current += 1), is: (mine) => mine === current }; };
export const escapeHtml = (value) => String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
export const escapeAttr = escapeHtml;
export const refreshIcons = () => {};
`;

async function inPage() {
  const out = {};
  window.addEventListener("error", (event) => { out.pageError = event.message; });
  window.addEventListener("unhandledrejection", (event) => { out.rejection = String(event.reason?.stack || event.reason); });
  const check = (name, value) => { out[name] = value; };
  // Таймер AI (4 с) ведемо руками.
  const timers = new Map();
  const realSet = window.setTimeout.bind(window);
  const realClear = window.clearTimeout.bind(window);
  window.setTimeout = (run, ms, ...rest) => { const id = realSet(ms === 4000 ? () => {} : run, ms === 4000 ? 1e8 : ms, ...rest); if (ms === 4000) timers.set(id, run); return id; };
  window.clearTimeout = (id) => { timers.delete(id); realClear(id); };
  const tick = () => { const [[id, run]] = timers; timers.delete(id); run(); };

  const { asked, hooks } = await import("/core.js");
  const { createCampaignFor } = await import("/screens/lead-campaigns.js");
  await import("/screens/workspace.js");
  const $ = (selector) => document.querySelector(selector);
  const settle = () => new Promise((resolve) => realSet(resolve, 20));
  const all = (path, method = "GET") => asked.filter((row) => row.path === path && row.method === method);
  const last = (path, method = "GET") => all(path, method).at(-1);
  const LEAD = "/api/lead-campaigns", REPORT = "/api/campaign-report";
  const row = (id) => $(`[data-lead-campaign="${id}"]`);
  const type = (selector, text) => { const field = $(selector); field.focus(); field.value = text; field.dispatchEvent(new Event("input", { bubbles: true })); return field; };
  const submit = () => $("#leadCampaignForm").dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  let confirms = 0;
  window.confirm = () => { confirms += 1; return true; };

  const plan = { template: "t1", signal: "", hypothesis: "", goal: "Дзвінок", steps: [{ label: "Опенер", text: "Hi" }], branches: "", personalize: "" };
  const campaign = (id, extra = {}) => ({ id, name: `Кампанія ${id}`, folderIds: [`f-${id}`], folderNames: { [`f-${id}`]: `Стара назва ${id}` }, productId: "p1", approach: "", silentSteps: [2, 3], plan, state: "active", ...extra });
  const numbers = (id, extra = {}) => ({ id, name: `Кампанія ${id}`, state: "active", people: 10, written: 8, accepted: 9, replied: 2, qualified: 0, qualifiedPer100: 0, calls: 1, unlabeled: 1, ...extra });
  const labels = [["qualified", "Кваліфікована"], ["refusal", "Відмова"]];
  const report = (campaigns, job = null) => ({ campaigns, labels, job });
  const NONE = { people: 0, written: 0, accepted: 0, replied: 0, qualified: 0, qualifiedPer100: null, calls: 0, unlabeled: 0 };

  // Перше відкриття: заголовки, кнопка й шапка таблиці стоять, замість цифр «—».
  for (const hook of hooks) hook.open();
  check("frameAtOnce", Boolean($("[data-lead-new]")) && document.querySelectorAll("#campaignReportRoot th").length === 8 && [...document.querySelectorAll("#campaignReportRoot td b")].every((node) => node.textContent === "—"));

  // Список показано за кампаніями, без папок, продуктів і шаблонів.
  last(LEAD).resolve({ campaigns: [campaign("a"), campaign("b", { state: "paused" })] });
  await settle();
  check("listBeforeFolders", row("a").textContent.includes("Стара назва a") && !row("a").textContent.includes("p1"));

  // Форма відкрита раніше, ніж дочитались папки: набране, фокус і сценарій переживають усі відповіді.
  row("a").querySelector("[data-lead-edit]").click();
  const form = $("#leadCampaignForm");
  check("formKey", form.dataset.key.startsWith("a:"));
  check("folderKeptWhileReading", $('[data-lead-folder][value="f-a"]').checked);
  type('[data-plan-field="goal"]', "Моя ціль");
  $("#leadCampaignSteps").value = "4, 6";
  const name = type("#leadCampaignName", "Набране");
  last("/api/warmup/folders").reject(new Error("CRM спить")); await settle();
  check("foldersFailed", $("#leadCampaignFolders").textContent.includes("CRM спить") && !$("#leadCampaignFolders").textContent.includes("Таких папок немає"));
  $("[data-lead-folders-again]").click();
  last("/api/warmup/folders").resolve({ folders: [{ id: "f-a", name: "Папка А", contactCount: 5 }, { id: "f-b", name: "Папка Б", contactCount: 7 }] });
  last("/api/pitch").resolve({ products: [{ id: "p1", name: "Навчання" }] });
  last("/api/scenarios").resolve({ templates: [{ id: "t1", name: "Шаблон 1", plan }], spine: { ladder: "Крок", routes: "", rules: "" }, canEditSpine: true });
  await settle();
  hooks.find((hook) => hook.fresh && !hook.warm).fresh();
  last(LEAD).resolve({ campaigns: [campaign("a", { name: "Свіжа" }), campaign("b", { state: "paused" })] });
  await settle();
  check("typedSurvives", $("#leadCampaignForm") === form && $("#leadCampaignName") === name && document.activeElement === name && name.value === "Набране" && $("#leadCampaignSteps").value === "4, 6" && $('[data-plan-field="goal"]').value === "Моя ціль");
  check("lateNames", $("#leadCampaignFolders").textContent.includes("Папка А") && $("#leadCampaignProduct").selectedOptions[0].textContent === "Навчання" && $("[data-plan-template]").value === "t1");
  type("#leadCampaignFolderQuery", "Б");
  check("folderSearch", document.querySelectorAll(".lead-folder").length === 2 && $("#leadCampaignName").value === "Набране");
  type("#leadCampaignFolderQuery", "");

  // Без назви й без папки: нічого не стерто й нічого не пішло.
  type("#leadCampaignName", ""); submit();
  check("noName", $("#leadCampaignForm").textContent.includes("Дайте кампанії назву") && $('[data-plan-field="goal"]').value === "Моя ціль" && document.activeElement === $("#leadCampaignName"));
  type("#leadCampaignName", "Набране");
  $('[data-lead-folder][value="f-a"]').click(); submit();
  check("noFolder", $("#leadCampaignForm").textContent.includes("хоча б одну папку") && $("#leadCampaignSteps").value === "4, 6" && all(LEAD, "PATCH").length === 0);
  $('[data-lead-folder][value="f-a"]').click();

  // Запис: кнопка заблокована, другий submit не йде, відмова лишає набране.
  submit(); submit();
  check("oneWrite", all(LEAD, "PATCH").length === 1 && $("#leadCampaignSaveBtn").disabled);
  const sent = last(LEAD, "PATCH").body;
  check("body", JSON.stringify(sent) === JSON.stringify({ id: "a", name: "Набране", productId: "p1", folderIds: ["f-a"], folderNames: { "f-a": "Папка А" }, plan: { ...plan, goal: "Моя ціль" }, silentSteps: [4, 6], approach: "" }) || sent);
  last(LEAD, "PATCH").reject(new Error("збій")); await settle();
  check("keptOnFailure", $("#leadCampaignName").value === "Набране" && !$("#leadCampaignSaveBtn").disabled && $("#leadCampaignForm").textContent.includes("збій"));
  submit(); last(LEAD, "PATCH").resolve({ campaign: campaign("a", { name: "Набране" }) }); await settle();
  check("savedAtOnce", !$("#leadCampaignForm") && row("a").textContent.includes("Набране") && !last(LEAD).stale);
  last(LEAD).resolve({ campaigns: [campaign("a", { name: "Набране" }), campaign("b", { state: "paused" })] }); await settle();

  // «Скасувати» питає і про нагадування; без змін — не питає.
  row("a").querySelector("[data-lead-edit]").click();
  $("[data-lead-cancel]").click();
  check("cleanCancel", confirms === 0);
  row("a").querySelector("[data-lead-edit]").click();
  $("#leadCampaignSteps").value = "9"; $("[data-lead-cancel]").click();
  check("dirtyCancel", confirms === 1 && !$("#leadCampaignForm"));

  // Пауза й запуск: лише своя кампанія, один запит, помилка — у своєму рядку.
  const before = row("a").outerHTML;
  const patches = all(LEAD, "PATCH").length;
  const nodeB = row("b");
  row("b").querySelector("[data-lead-state]").click();
  row("b").querySelector("[data-lead-state]").click();
  check("startsOnlyOwn", all(LEAD, "PATCH").length === patches + 1 && JSON.stringify(last(LEAD, "PATCH").body) === '{"id":"b","state":"active"}' && row("a").outerHTML === before);
  last(LEAD, "PATCH").reject(new Error("відмова")); await settle();
  check("errorInOwnRow", row("b").textContent.includes("відмова") && row("b").textContent.includes("пауза") && !row("a").textContent.includes("відмова"));
  last(LEAD).resolve({ campaigns: [campaign("a"), campaign("b", { state: "paused" })] }); await settle();
  check("errorStays", row("b") === nodeB && row("b").textContent.includes("відмова"));
  row("a").querySelector("[data-lead-state]").click();
  check("pauseBody", JSON.stringify(last(LEAD, "PATCH").body) === '{"id":"a","state":"paused"}');
  last(LEAD, "PATCH").resolve({ campaign: campaign("a", { state: "paused" }) }); await settle();
  check("pausedNow", row("a").textContent.includes("пауза") && Boolean(row("a").querySelector('[data-lead-state="active"]')));
  last(LEAD).reject(new Error("мережа")); await settle();
  check("listStays", Boolean(row("a") && row("b")) && Boolean($("[data-lead-again]")));

  // «Сценарій» відкриває свій рядок, вузли решти ті самі.
  const other = row("b");
  row("a").querySelector("[data-lead-open]").click();
  check("ownScenario", Boolean(row("a").querySelector(".lead-campaign-body")) && !row("b").querySelector(".lead-campaign-body") && row("b") === other);

  // Видалення не вдалось: форма ціла, причина видна й у рядку.
  row("b").querySelector("[data-lead-edit]").click();
  type("#leadCampaignApproach", "Привід");
  $("[data-lead-delete]").click();
  last(`${LEAD}?id=b`, "DELETE").reject(new Error("не можна")); await settle();
  check("deleteFailed", $("#leadCampaignApproach").value === "Привід" && $("#leadCampaignForm").textContent.includes("не можна"));
  $("[data-lead-cancel]").click();
  check("deleteInRow", row("b").textContent.includes("не можна"));

  // З картки ліда: форма одразу, після збереження людину віднесено й повернуто.
  let back = null;
  createCampaignFor({ name: "Анна", contactId: "c1", back: (value) => { back = value; } });
  check("emptyNewForm", $("#leadCampaignName").value === "" && $("#leadCampaignApproach").value === "" && $("#leadCampaignForm").dataset.key.startsWith("new:"));
  type("#leadCampaignName", "Нова"); $('[data-lead-folder][value="f-b"]').click(); submit();
  last(LEAD, "POST").resolve({ campaign: campaign("n", { name: "Нова" }) }); await settle();
  check("assign", JSON.stringify(last(`${LEAD}/assign`, "POST").body) === '{"contactId":"c1","campaignId":"n"}' && $("#leadCampaignSaveBtn").disabled);
  last(`${LEAD}/assign`, "POST").resolve({ campaign: { id: "n", name: "Нова" } }); await settle();
  last("/api/today/refresh", "POST").resolve({}); await settle();
  check("backToLead", back?.id === "n" && !$("#leadCampaignForm"));

  // Звіт не прочитався: у рядках «—», далі причина, і жодного нуля (таск fb4eaec9).
  const cells = (id) => [...document.querySelectorAll(`tr[data-key="${id}"] td b`)].map((node) => node.textContent);
  check("waitingDash", cells("b").length === 7 && cells("b").every((text) => text === "—"));
  last(REPORT).reject(new Error("CRM спить")); await settle();
  check("failNoZeros", $("#campaignReportRoot").textContent.includes("Звіт не прочитався: CRM спить") && ![...document.querySelectorAll("#campaignReportRoot td b")].some((node) => /\d/.test(node.textContent)));
  $("[data-campaign-report-again]").click(); await settle();
  // На паузі ті самі цифри, що й у живій; нуль, який порахували, стоїть нулем.
  last(REPORT).resolve(report([numbers("a"), numbers("b", { state: "paused" })], { running: true, done: 1, total: 3, failed: 0 }));
  await settle();
  check("pausedNumbers", (cells("b").join() === "10,8,9,2,0,0,1" && $('tr[data-key="b"]').textContent.includes("Пауза") && !$('tr[data-key="b"]').textContent.includes("не рахується")) || cells("b"));
  check("liveZero", cells("a").join() === "10,8,9,2,0,0,1" || cells("a"));

  // Один таймер AI; на закритому екрані мовчить, при поверненні йде далі.
  check("oneTimer", timers.size === 1);
  const reopen = () => hooks.find((hook) => hook.warm).open();
  reopen(); reopen();
  for (const read of all(REPORT).slice(-2)) read.resolve(report([numbers("a"), numbers("b", { ...NONE, state: "paused" })], { running: true, done: 2, total: 3, failed: 0 }));
  await settle();
  check("pausedZero", cells("b").join() === "0,0,0,0,0,—,0" || cells("b"));
  check("stillOneTimer", timers.size === 1 && $(".campaign-report-job").textContent.includes("2 з 3"));
  $("#view-workspace").classList.remove("active");
  let reads = all(REPORT).length;
  tick();
  check("silentWhenClosed", all(REPORT).length === reads && timers.size === 0);
  $("#view-workspace").classList.add("active");
  reopen(); last(REPORT).resolve(report([numbers("a"), numbers("b", { ...NONE, state: "paused" })])); await settle();
  check("timerEnds", timers.size === 0);

  // Мітка — одразу; відмова вертає попередню; інша мітка тим часом не губиться.
  const REPLIES = `${REPORT}/replies?campaignId=a`;
  $('tr[data-key="a"] button').click();
  const item = (contactId, label = null) => ({ contactId, name: contactId, reply: "ok", label, labelBy: label ? "ai" : null });
  last(REPLIES).resolve({ replies: [item("c1", "refusal"), item("c2")] }); await settle();
  const button = (contact, key) => $(`li[data-key="${contact}"] [data-reply-label="${key}"]`);
  const on = (contact, key) => button(contact, key).classList.contains("is-on");
  const li = $('li[data-key="c1"]');
  reads = all(REPORT).length;
  hooks.find((hook) => hook.warm).fresh();
  const early = last(REPLIES);
  last(REPORT).resolve(report([numbers("a"), numbers("b", { ...NONE, state: "paused" })])); await settle();
  button("c1", "qualified").focus(); button("c1", "qualified").click();
  check("labelAtOnce", on("c1", "qualified") && !on("c1", "refusal") && document.activeElement === button("c1", "qualified"));
  button("c1", "refusal").click();
  button("c2", "refusal").click();
  const posts = all(`${REPORT}/label`, "POST");
  check("oneLabelWrite", posts.length === 2);
  posts[0].reject(new Error("немає прав")); await settle();
  check("labelReturns", on("c1", "refusal") && !on("c1", "qualified") && li.textContent.includes("немає прав") && li.textContent.includes("мітка AI"));
  reads = all(REPORT).length;
  posts[1].resolve({}); await settle();
  early.resolve({ replies: [item("c1", "refusal"), item("c2")] }); await settle();
  check("labelStays", on("c2", "refusal") && $('li[data-key="c2"]').textContent.includes("мітка людини"));
  check("oneRecount", all(REPORT).length === reads + 1 && !last(REPORT).stale);
  last(REPORT).reject(new Error("збій")); await settle();
  check("numbersStay", cells("a")[0] === "10" && Boolean($("[data-campaign-report-again]")) && $('li[data-key="c1"]') === li);

  // Хребет: набране лишається під час запису й після відмови.
  $("[data-spine-toggle]").click(); $("[data-spine-edit]").click();
  type('[data-spine-field="rules"]', "Моє правило"); $("[data-spine-field=ladder]").focus();
  document.dispatchEvent(new Event("scenarios:fresh"));
  $("[data-spine-form]").dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  check("spineBody", JSON.stringify(last("/api/scenarios/spine", "PUT").body) === '{"ladder":"Крок","routes":"","rules":"Моє правило"}');
  last("/api/scenarios/spine", "PUT").reject(new Error("збій")); await settle();
  check("spineKept", $('[data-spine-field="rules"]').value === "Моє правило" && $("[data-spine-form]").textContent.includes("збій"));

  // Телефон 390 px: порівняння картками, головне число видно, нічого не виходить за край.
  const phone = document.createElement("iframe");
  phone.style.cssText = "width:390px;height:800px;border:0";
  document.body.append(phone);
  const ready = new Promise((resolve) => { phone.onload = resolve; });
  phone.srcdoc = `<!doctype html>${document.head.innerHTML}<section class="view active">${$("#view-workspace").innerHTML}</section>`;
  await ready;
  const inside = phone.contentDocument;
  const key = inside.querySelector('tr[data-key="a"] .campaign-report-key').getBoundingClientRect();
  const people = inside.querySelector('tr[data-key="a"] td[data-label="Людей"]').getBoundingClientRect();
  check("cards", (key.width > 200 && key.right <= 390 && key.bottom <= people.top) || [key.width, key.right, key.bottom, people.top]);
  const scroll = inside.querySelector(".campaign-report-scroll");
  check("phoneFits", (scroll.scrollWidth <= scroll.clientWidth && inside.documentElement.scrollWidth <= 390) || [scroll.scrollWidth, scroll.clientWidth, inside.documentElement.scrollWidth]);
  check("repliesFit", inside.querySelector(".campaign-report-list").getBoundingClientRect().right <= 390);
  return out;
}

test("«Кампанії LinkedIn»: міняється лише своє, набране ціле, телефон картками", { skip: browser() ? false : "браузера для перевірки на цій машині нема" }, async (t) => {
  const markup = /<section class="view" id="view-workspace">[\s\S]*?<\/section>\s*<\/div>\s*<\/section>/.exec(app("index.html"))[0].replace('class="view"', 'class="view active"');
  const styles = [...app("index.html").matchAll(/<link rel="stylesheet" href="(\/styles\/[^"]+)"/g)].map((match) => `<link rel="stylesheet" href="${match[1]}">`).join("");
  const page = `<!doctype html><html><head><meta charset="utf-8">${styles}</head><body>${markup}<script type="module">(${inPage})().then((r)=>r,(e)=>({error:String(e.stack)})).then((r)=>fetch("/done",{method:"POST",body:JSON.stringify(r)}));</script></body></html>`;
  let done;
  const result = new Promise((resolve) => { done = resolve; });
  const server = createServer((request, response) => {
    if (request.url === "/done") { let body = ""; request.on("data", (part) => { body += part; }).on("end", () => { response.end(); done(JSON.parse(body)); }); return; }
    const file = /^\/((?:screens\/(?:workspace|lead-campaigns|campaign-report|campaign-plan)|patch|dropdown|core|cache|pitch-products|pitch-options)\.js|styles\/[\w-]+\.css)$/.exec(request.url)?.[1];
    response.setHeader("Content-Type", file?.endsWith(".js") ? "text/javascript" : file ? "text/css" : "text/html; charset=utf-8");
    response.end(file === "core.js" ? CORE : file ? app(file) : request.url === "/" ? page : "");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const child = execFile(browser(), ["--no-sandbox", "--disable-gpu", "--window-size=1280,800", "--remote-debugging-port=0", `http://127.0.0.1:${server.address().port}/`], () => {});
  t.after(() => { child.kill(); server.closeAllConnections(); server.close(); });
  const answer = await Promise.race([result, new Promise((_, reject) => setTimeout(() => reject(new Error("браузер не відповів за 40 с")), 40_000).unref())]);
  const bad = Object.entries(answer).filter(([, value]) => value !== true);
  assert.deepEqual(bad, []);
  assert.equal(Object.keys(answer).length, 48);
});
