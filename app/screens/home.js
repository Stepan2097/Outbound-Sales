// Головна — для адміна й менеджера (Марко 20.10, таск f50d24e9: «Головна все таки більше
// для адмінів і менеджерів, щоб слідкувати за робочим процесом лідгенів»).
//
//   · «До роботи сьогодні»: смуга дня з чотирьох частин (відповісти, перші повідомлення,
//     прострочені, нагадати) — кожна частина й підпис відкривають Вхідні → «В роботі» з цим
//     фільтром, — і кнопка «Почати з відповідей». Адмін бачить команду, лідген — себе.
//   · «Потребує уваги» — лише справжні проблеми, рядками на м'якому тлі.
//   · «По лідгенах — зараз» (адмін): у кого скільки відповідей чекає, прострочених, кому
//     сьогодні написав і скільки відповів у розмовах.
//
// Каркас стоїть одразу, з «—» замість ще не прочитаного; кожна з чотирьох відповідей міняє
// свої числа й рядки, щойно прийшла (таск 8aa7ef3a).
//
// Нові контакти — у Вхідні → «Нові»; історія за дні й тижні — у «Звіт команди».

import { answerTurn, api, authState, escapeAttr, escapeHtml, onScreen, patchHtml, refreshIcons, uaPlural } from "../core.js";
import { onCacheReset, recallScreen, rememberScreen } from "../cache.js";
import { openNewTab, openTodayBlock } from "./today.js";
import { warmupApi } from "./warmup-accounts.js";
// Сповіщення про акаунти у верхньому куті — на кожному екрані; вантажиться разом із Головною (таск 4e97fa87).
import "./account-alerts.js";

onScreen("home", { open: () => void openHome() });

const SYNC_STALE_HOURS = 36;
const OLD_PING_WORKING_DAYS = 2;
// Порядок — порядок роботи, той самий, що у «Розмовах» (BLOCKS у today.js; Марко 03.11).
const PLAN = [
  ["replies", "відповісти", "var(--accent)"],
  ["first", "перші повідомлення", "var(--muted)"],
  ["overdue", "прострочені", "var(--state-warn)"],
  ["today", "нагадати", "var(--state-run)"]
];
const START_LABEL = { replies: "Почати з відповідей", overdue: "Почати з прострочених", today: "Почати з нагадувань", first: "Почати з перших повідомлень" };

const isAdmin = () => authState?.user?.role === "admin";
const scope = () => (isAdmin() ? "all" : "mine");

// Чотири незалежні відповіді: що прочитати, як назвати збій і що з відповіді лишити у знімку.
// Від пінгів там — лише показане тут: блоки з датою й лідгеном кожного.
const HOME_PARTS = {
  today: {
    what: "пінги",
    read: () => api(`/api/today?scope=${scope()}`),
    slim: (today) => ({
      ...today,
      blocks: Object.fromEntries(Object.entries(today.blocks || {}).map(([key, items]) => [key, (items || []).map((item) => ({ dueDay: item.dueDay, assignee: item.assignee }))])),
      later: []
    })
  },
  warmup: { what: "прогрів", read: () => warmupApi("/home"), slim: (warmup) => ({ attention: warmup.attention, inbox: { lastSyncedAt: warmup.inbox?.lastSyncedAt } }) },
  day: { what: "робота команди", adminOnly: true, read: () => api("/api/work/day?user=all&part=team"), slim: (day) => ({ byUser: day.byUser }) },
  gate: { what: "нові контакти", read: () => api("/api/today/gate"), slim: (gate) => gate }
};
const homeParts = () => Object.keys(HOME_PARTS).filter((key) => !HOME_PARTS[key].adminOnly || isAdmin());

const emptyHome = () => ({ today: null, warmup: null, day: null, gate: null, errors: {}, loading: {} });
const home = emptyHome();
const homeTurns = Object.fromEntries(Object.keys(HOME_PARTS).map((key) => [key, answerTurn()]));
let homeSaving = 0;

onCacheReset(() => {
  clearTimeout(homeSaving);
  for (const turn of Object.values(homeTurns)) turn.next();
  Object.assign(home, emptyHome());
});

// Головна з'являється одразу з останнього знімка, свіжа — за мить (власник 17.11: «весь інтерфейс
// має літати»).
async function openHome() {
  const saved = recallScreen("home")?.value;
  for (const key of homeParts()) home[key] ??= saved?.[key] ?? null;
  await loadHome(homeParts());
}

async function loadHome(keys) {
  for (const key of keys) home.loading[key] = true;
  const reads = keys.map(readHomePart);
  render();
  await Promise.all(reads);
}

/** Одна відповідь малює свою частину, не чекаючи інших. */
async function readHomePart(key) {
  const mine = homeTurns[key].next();
  let answer = null;
  let failure = "";
  try { answer = await HOME_PARTS[key].read(); }
  catch (error) { if (error?.name !== "AbortError") failure = error?.message || "не прочиталось"; }
  if (!homeTurns[key].is(mine)) return;
  home.loading[key] = false;
  home.errors[key] = failure;
  // Не прочиталось — лишається останнє відоме, а не нуль: збій не має виглядати як «усе розібрано».
  if (answer) {
    home[key] = answer;
    saveHomeSoon();
  }
  render();
}

/** Знімок — з усього, що вже відоме; відповіді, що прийшли поруч, пишуться одним записом. */
function saveHomeSoon() {
  clearTimeout(homeSaving);
  homeSaving = setTimeout(() => {
    rememberScreen("home", Object.fromEntries(homeParts().map((key) => [key, home[key] && HOME_PARTS[key].slim(home[key])])));
  }, 300);
}

/* ── пульт: смуга дня й головна кнопка ─────────────────────────────────── */

function planHtml() {
  const data = home.today;
  if (data?.configured === false) return "";
  // Ще не прочитане — «—»: нуль означав би «роботи нема».
  const failed = !data && (home.errors.today || !home.loading.today);
  const counts = PLAN.map(([key, label, color]) => ({ key, label, color, count: (data?.blocks?.[key] || []).length }));
  const total = counts.reduce((sum, part) => sum + part.count, 0);
  const first = counts.find((part) => part.count);
  const bar = total
    ? `<div class="home-bar" role="group" aria-label="З чого складається робота дня">${counts.filter((part) => part.count).map((part) => `<button type="button" class="home-bar-part" data-home-go="${part.key}" style="flex-grow:${part.count};--part:${part.color}" title="${escapeAttr(`${part.count} — ${part.label}`)}" aria-label="${escapeAttr(`${part.label}: ${part.count}`)}"></button>`).join("")}</div>`
    : `<div class="home-bar is-empty"></div>`;
  const legend = counts.map((part) => `<button type="button" class="home-legend-item${data && !part.count ? " is-zero" : ""}" data-home-go="${part.key}" style="--part:${part.color}"><b>${data ? part.count : "—"}</b> ${escapeHtml(part.label)}</button>`).join("");
  return `<section class="panel blk-metrics home-plan" data-key="plan">
    <div class="home-plan-head">
      <div><h2>До роботи сьогодні <b>${data ? total : "—"}</b></h2><p>${failed ? "Пінги не прочитались, тож скільки їх, зараз не видно." : `${isAdmin() ? "Уся команда" : "Ваші пінги"} · натисніть частину, щоб відкрити саме її`}</p></div>
      ${failed ? `<button type="button" class="primary-button" data-home-go="again"${home.loading.today ? " disabled" : ""}><i data-lucide="refresh-cw"></i><span>Повторити</span></button>` : !data ? `<button type="button" class="primary-button" disabled><span>${START_LABEL.replies}</span><i data-lucide="arrow-right"></i></button>` : first ? `<button type="button" class="primary-button" data-home-go="${first.key}"><span>${START_LABEL[first.key]}</span><i data-lucide="arrow-right"></i></button>` : `<span class="home-plan-done">Усе розібрано</span>`}
    </div>
    ${bar}
    <div class="home-legend">${legend}</div>
    ${newContactsHtml()}
  </section>`;
}

/**
 * «Нові контакти» — окрема кнопка під смугою дня, а не плитка (Марко 19.10, таск ca978070).
 * Веде у Вхідні → «Нові»; поруч — стан своїх воріт: відкрито, норма чи «після розмов».
 */
function newContactsHtml() {
  const gate = home.gate;
  const state = !gate ? "—" : gate.allowed === false ? "після розмов" : gate.busy && gate.mode === "limit" ? `нових сьогодні ${gate.used} з ${gate.limit}` : "відкрито";
  return `<div class="home-new">
    <button type="button" class="home-new-button" data-home-go="new"><i data-lucide="user-plus"></i><span>Нові контакти</span><i data-lucide="arrow-right"></i></button>
    ${state ? `<span class="home-new-state">${escapeHtml(state)}</span>` : ""}
  </div>`;
}

/* ── потребує уваги ─────────────────────────────────────────────────────── */

/** Скільки робочих днів (пн–пт) минуло від `from` до `to` (обидва — YYYY-MM-DD). */
export function workingDaysBetween(from, to) {
  if (!from || !to || from >= to) return 0;
  let days = 0;
  const day = new Date(`${from}T12:00:00Z`);
  const end = new Date(`${to}T12:00:00Z`);
  while (day < end) {
    day.setUTCDate(day.getUTCDate() + 1);
    if (day.getUTCDay() !== 0 && day.getUTCDay() !== 6) days += 1;
  }
  return days;
}

export function attentionItems({ today, warmup, now = Date.now() }) {
  const items = [];
  for (const entry of warmup?.attention || []) items.push({ text: entry.text, go: entry.kind === "account" || entry.kind === "campaign" ? "warmup" : "" });
  const synced = Date.parse(warmup?.inbox?.lastSyncedAt || "");
  if (Number.isFinite(synced) && (now - synced) / 3600000 > SYNC_STALE_HOURS) {
    items.push({ text: `Розмови LinkedIn не оновлювались ${Math.floor((now - synced) / 3600000)} год — агент не читає акаунти.`, go: "warmup" });
  }
  const old = (today?.blocks?.overdue || []).filter((item) => workingDaysBetween(item.dueDay, today.today) > OLD_PING_WORKING_DAYS);
  if (old.length) items.push({ text: `${old.length} ${uaPlural(old.length, "пінг прострочено", "пінги прострочено", "пінгів прострочено")} понад ${OLD_PING_WORKING_DAYS} робочі дні.`, go: "overdue" });
  return items;
}

/** Блок стоїть завжди, щоб сторінка не стрибала; «проблем нема» — лише коли прочитано обидва джерела. */
function attentionHtml() {
  const items = attentionItems(home);
  const known = home.today && home.warmup;
  return `<section class="panel home-attention${items.length ? "" : " is-quiet"}" data-key="attention" aria-label="Потребує уваги">
    <h2>Потребує уваги</h2>
    <div class="home-attention-list">${items.map((item) => item.go
      ? `<button type="button" class="home-attention-item" data-key="${escapeAttr(item.text)}" data-home-go="${escapeAttr(item.go)}"><i data-lucide="circle-alert"></i><span>${escapeHtml(item.text)}</span></button>`
      : `<p class="home-attention-item" data-key="${escapeAttr(item.text)}"><i data-lucide="circle-alert"></i><span>${escapeHtml(item.text)}</span></p>`).join("") || `<p class="home-attention-none">${known ? "Зараз проблем нема." : "—"}</p>`}</div>
  </section>`;
}

/* ── по лідгенах — зараз (адмін) ───────────────────────────────────────── */

/**
 * Пінги команди по виконавцях і що кожен зробив сьогодні: журнал роботи разом із тим, що
 * агент прочитав у скриньках LinkedIn (triage/work-log.mjs, leadgenDay; таск 18778c2c).
 */
export function teamRows(today, day) {
  const rows = new Map();
  const row = (email) => {
    const key = String(email || "").toLowerCase();
    if (!rows.has(key)) rows.set(key, { email: key, name: "", replies: 0, overdue: 0, people: 0, answered: 0 });
    return rows.get(key);
  };
  for (const block of ["replies", "overdue"]) for (const item of today?.blocks?.[block] || []) if (item.assignee) row(item.assignee)[block] += 1;
  for (const person of day?.byUser || []) {
    const entry = row(person.user);
    entry.name = person.name || "";
    entry.people = Number(person.counts?.contacts) || 0;
    entry.answered = Number(person.counts?.replied) || 0;
  }
  return [...rows.values()].filter((entry) => entry.email)
    .sort((left, right) => (right.replies + right.overdue) - (left.replies + left.overdue) || left.email.localeCompare(right.email));
}

// Повний заголовок і короткий для телефона.
const TEAM_HEADS = [
  ["Відповісти", "Чекають", "Лід написав і чекає відповіді"],
  ["Прострочені", "Простр.", "Дата пінгу минула"],
  ["Людям сьогодні", "Людям", "Люди, яким сьогодні написав чи надіслав запит: кнопками порталу або в самому LinkedIn з акаунтів, які веде"],
  ["Відповів у розмовах", "Відповів", "Розмови, де сьогодні відповів на повідомлення людини: у порталі або в самому LinkedIn"]
];

function teamRowsHtml() {
  const { today, day } = home;
  const rows = teamRows(today, day);
  if (!rows.length && today && day) return `<tr data-key="none"><td colspan="5">Сьогодні ще ні пінгів, ні дій.</td></tr>`;
  // Місце під таблицю, поки не відомо, хто в ній.
  if (!rows.length) return [1, 2, 3].map((index) => `<tr data-key="wait-${index}"><td><b>—</b><small>&nbsp;</small></td><td>—</td><td>—</td><td>—</td><td>—</td></tr>`).join("");
  return rows.map((entry) => `<tr data-key="${escapeAttr(entry.email)}">
        <td><b title="${escapeAttr(entry.name || entry.email)}">${escapeHtml(entry.name || entry.email.split("@")[0])}</b><small title="${escapeAttr(entry.email)}">${escapeHtml(entry.email)}</small></td>
        <td class="${entry.replies ? "is-hot" : ""}">${today ? entry.replies : "—"}</td><td class="${entry.overdue ? "is-warn" : ""}">${today ? entry.overdue : "—"}</td><td>${day ? entry.people : "—"}</td><td>${day ? entry.answered : "—"}</td>
      </tr>`).join("");
}

function teamHtml() {
  if (!isAdmin()) return "";
  return `<section class="panel blk-list home-team" data-key="team">
    <div class="panel-heading"><div><h2>По лідгенах — зараз</h2><p>Що чекає на кожного і що він зробив сьогодні. Результат за день і тиждень — у «Звіт команди».</p></div></div>
    <div class="table-wrap"><table>
      <thead><tr><th>Хто</th>${TEAM_HEADS.map(([full, short, title]) => `<th title="${escapeAttr(title)}"><span class="home-th-full">${full}</span><span class="home-th-short">${short}</span></th>`).join("")}</tr></thead>
      <tbody>${teamRowsHtml()}</tbody>
    </table></div>
  </section>`;
}

const homeFailed = () => homeParts().filter((key) => home.errors[key]);

function errorsHtml() {
  const failed = homeFailed();
  if (!failed.length) return "";
  // Коли нема самих пінгів, «Повторити» вже стоїть угорі.
  const again = home.today ? ` <button type="button" class="text-button" data-home-go="again"${failed.some((key) => home.loading[key]) ? " disabled" : ""}>Повторити</button>` : "";
  return `<p class="home-subtle" data-key="errors" role="status">Не все прочиталось: ${escapeHtml(failed.map((key) => `${HOME_PARTS[key].what}: ${home.errors[key]}`).join("; "))}.${again}</p>`;
}

function render() {
  const root = document.getElementById("homeRoot");
  if (!root) return;
  patchHtml(root, `${planHtml()}${attentionHtml()}${teamHtml()}${errorsHtml()}`);
  refreshIcons(root);
}

document.getElementById("homeRoot")?.addEventListener("click", (event) => {
  const go = event.target.closest("[data-home-go]")?.dataset.homeGo;
  if (!go) return;
  if (PLAN.some(([key]) => key === go)) return void openTodayBlock(go, { scope: scope() });
  if (go === "again") return void loadHome(homeParts().filter((key) => !home.loading[key] && (home.errors[key] || !home[key])));
  if (go === "new") return void openNewTab();
  if (go === "warmup") document.querySelector('.nav-item[data-view="warmup"]')?.click();
});
