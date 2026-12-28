// «Сьогодні» — черга пінгів лідгена (етап 1/6 плану кампаній і пінгів, 16.10.2026).
// Живе у LinkedIn → Вхідні → «В роботі» (Марко 20.10: одна вкладка розмов замість двох):
// фільтри черги — тут, фільтр «Усі розмови» — месенджер (inbox.js). Між ними — переходи:
// пінг → «Уся розмова», розмова з пінгом → «До роботи» (connectInboxWork).
//
// Кожен живий діалог має пінг — задачу CRM з датою наступного дотику. Тут вони в
// тому порядку, в якому їх робити: відповіді → прострочені → на сьогодні →
// перші повідомлення. Нові контакти з папки — у Вхідні → «Нові» (20.10), з правилом
// «спершу розмови».
//
// Робоче місце — один лід за раз: хто це, уся переписка, чернетка, «Погодити й
// надіслати» → наступний. Пінг можна перенести (+1 день, +3, тиждень, дата) чи
// зробити дзвінком. Надсилає не ця сторінка: повідомлення стає в чергу акаунта
// тими самими маршрутами, що й «Усі розмови», а сервер звіряє пінги —
// закриває цей і ставить наступний (через 3 робочі дні).

import { api, escapeAttr, escapeHtml, onScreen, patchHtml, refreshIcons, uaPlural } from "../core.js";
import { getCacheScope, onCacheReset, recallRead, recallScreen, rememberRead, rememberScreen } from "../cache.js";
import { segmentedHtml } from "../controls.js";
import { connectInboxWork, renderWarmupInbox, warmupAccountsNeedingPerson, warmupThreadAiLabel, warmupThreadTotal, showWarmupInboxThread, warmupGoesOutText, warmupMessageHtml, warmupQueueLate, warmupQueueText, warmupProfileUrl } from "./inbox.js";
import { showContactCard } from "./contacts.js";
import { warmupState } from "./warmup-accounts.js";
import { createCampaignFor } from "./lead-campaigns.js";
import { leaveNewContacts, openNewContacts } from "./new-contacts.js";
import { frameUsedHtml } from "./triage-frames.js";

onScreen("inbox", { open: () => applyInboxMode() });

/* ── Workspace (до 22.10 — «Вхідні»; Марко 20.10, таск f50d24e9; перейменовано — таск 485bbc8d;
   внутрішня назва екрана лишилась "inbox"): вкладки «В роботі» і «Нові» ──────────────────
   «В роботі» — одна вкладка розмов: фільтри «Відповіді / Прострочені / На сьогодні /
   Перші» — черга пінгів (цей файл), фільтр «Усі розмови» — месенджер усіх акаунтів
   (inbox.js), зокрема розмови без пінга. «Нові» — конвеєр нових контактів (new-contacts.js).
   Стан: "work" — черга, "all" — усі розмови (обидва — вкладка «В роботі»), "new" — «Нові». */

const MODE_KEY = "outbound.inbox.mode";
const MODES = ["work", "all", "new"];
let inboxMode = readMode();

function readMode() {
  try { const saved = window.localStorage.getItem(MODE_KEY); return MODES.includes(saved) ? saved : "work"; } catch { return "work"; }
}

function setInboxMode(mode) {
  inboxMode = MODES.includes(mode) ? mode : "work";
  try { window.localStorage.setItem(MODE_KEY, inboxMode); } catch {}
}

const onInboxView = () => Boolean(document.getElementById("view-inbox")?.classList.contains("active"));
// Пінги свіжі хвилину: перемикання «Уся розмова» ↔ «До роботи» на тому самому екрані їх не перечитує
// (Марко 22.10, таск de18b7b2: «працює баговано» — кожен перехід тягнув усе заново, картка блимала).
const FRESH_MS = 60000;

/** Показати вибране: черга чи всі розмови (вкладка «В роботі») або «Нові». */
function applyInboxMode({ refresh = true } = {}) {
  const tab = inboxMode === "new" ? "new" : "work";
  for (const button of document.querySelectorAll("[data-inbox-tab]")) {
    const on = button.dataset.inboxTab === tab;
    button.classList.toggle("is-active", on);
    button.setAttribute("aria-selected", String(on));
  }
  for (const pane of document.querySelectorAll("[data-inbox-pane]")) pane.hidden = !pane.dataset.inboxPane.split(" ").includes(inboxMode);
  // «До роботи» і «Усі розмови» — одна панель, різна аудиторія (Марко 20.10): стиль за режимом.
  document.getElementById("view-inbox")?.setAttribute("data-mode", inboxMode);
  // Сайдбар (таск e7e9da44): «Нові ліди» і «Розмови LinkedIn» — два пункти одного екрана; світиться той, що відкрито.
  if (onInboxView()) {
    for (const item of document.querySelectorAll(".nav-item[data-inbox-go]")) item.classList.toggle("active", item.dataset.inboxGo === tab);
    const title = document.getElementById("pageTitle");
    if (title) title.textContent = tab === "new" ? "Нові ліди" : "Розмови LinkedIn";
  }
  if (inboxMode === "new") return void openNewContacts();
  leaveNewContacts();
  // Пінги потрібні й «Усім розмовам»: розмова з пінгом має кнопку «До роботи».
  if (refresh || !today.data || Date.now() - (today.loadedAt || 0) > FRESH_MS) return void openToday({ keepSelection: true });
  render();
  if (inboxMode === "all") return void renderWarmupInbox();
  // В архіві картки ліда немає: за спиною її не відкриваємо (відкриття позначає відповідь прочитаною).
  if (today.blockFilter === "archive") return;
  if (today.selected && today.detail?.item?.pingId !== today.selected) void loadDetail(today.selected);
}

/** Перемкнути «До роботи» ↔ «Усі розмови»: на Workspace — на місці, з іншого екрана — через меню. */
function switchInboxMode(mode) {
  setInboxMode(mode);
  if (onInboxView()) return applyInboxMode({ refresh: false });
  document.querySelector('.nav-item[data-view="inbox"]')?.click();
}

/** «Усі розмови» з inbox.js: на Workspace — на місці; перехід з іншого екрана робить сам inbox.js. */
function showAllConversations() {
  setInboxMode("all");
  if (onInboxView()) applyInboxMode({ refresh: false });
}

function renderModeCounts() {
  const work = document.getElementById("inboxWorkCount");
  if (work) work.textContent = today.data?.configured ? String(allItems().length || "") : "";
  // Ледь помітний коментар біля «Нові» замість рядка під чергою (Марко 20.10).
  const hint = document.getElementById("inboxNewHint");
  if (hint) hint.textContent = today.data?.configured && today.data.newContactsAllowed === false ? "після розмов" : "";
}

// Пункт сайдбару, натиснутий людиною, вибирає режим до того, як core.js відкриє екран (капчур іде першим).
// Кліки з коду (.click() інших екранів) режиму не міняють: вони спершу самі ставлять потрібний.
document.addEventListener("click", (event) => {
  const go = event.isTrusted && event.target.closest?.(".nav-item[data-inbox-go]");
  if (!go) return;
  const wanted = go.dataset.inboxGo === "new" ? "new" : "work";
  if ((wanted === "new") !== (inboxMode === "new")) setInboxMode(wanted);
}, true);

document.addEventListener("click", (event) => {
  const tab = event.target.closest?.("[data-inbox-tab]");
  if (tab) {
    const next = tab.dataset.inboxTab === "new" ? "new" : "work";
    if ((next === "new") === (inboxMode === "new")) return;
    setInboxMode(next);
    return void applyInboxMode();
  }
  const toWork = event.target.closest?.("[data-inbox-to-work]");
  if (toWork) return void openPing(toWork.dataset.inboxToWork);
});

/** Пінг цієї розмови — у черзі або «далі за планом». */
function pingFor(accountId, threadKey) {
  if (!accountId || !threadKey || !today.data) return null;
  return [...allItems(), ...(today.data.later || [])].find((item) => item.accountId === accountId && item.threadKey === threadKey) || null;
}

/** Відкрити пінг у «До роботи» — з розмови в «Усіх розмовах» чи з Головної. */
export function openPing(pingId) {
  if (!pingId) return;
  today.blockFilter = "";
  today.cardOpen = true;
  // Той самий лід, що вже відкритий, — картка лишається як є: без «Оберіть пінг» і «Відкриваю…».
  if (today.detail?.item?.pingId !== pingId) switchTo(pingId);
  else {
    today.selected = pingId;
    markReplyRead(today.detail);
  }
  switchInboxMode("work");
}

/** З Головної-пульту: «Усі розмови» (коли вхідні давно не читались — глянути, що там). */
export function openAllConversations() {
  setInboxMode("all");
  document.querySelector('.nav-item[data-view="inbox"]')?.click();
}

/** З Головної-пульту: «До роботи» з одним блоком (відповіді, прострочені…) або всі — у тих самих «Мої / Усі». */
/** З Головної: Вхідні → «Нові» (кнопка «Нові контакти» під пультом, таск ca978070). */
export function openNewTab() {
  setInboxMode("new");
  document.querySelector('.nav-item[data-view="inbox"]')?.click();
}

export function openTodayBlock(block = "", { scope = "" } = {}) {
  setInboxMode("work");
  today.blockFilter = BLOCKS.some(([key]) => key === block) ? block : "";
  today.selected = "";
  today.cardOpen = false;
  if (scope === "all" || scope === "mine") today.scope = scope;
  document.querySelector('.nav-item[data-view="inbox"]')?.click();
}

connectInboxWork({ showAll: showAllConversations, pingFor, loaded: () => render(), opened: (open) => void openThreadSide(open) });

const SCOPE_KEY = "outbound.today.scope";
const BLOCKS = [
  ["replies", "Відповіді", "Лід написав — відповісти"],
  // Перші повідомлення вище за нагадування (таск ac8b350a, Марко 03.11): порядок за цінністю.
  ["first", "Перші повідомлення", "Прийняли запит: написати першими"],
  ["overdue", "Прострочені", "Дата пінгу минула"],
  ["today", "На сьогодні", "Пінги на сьогодні"]
];

// Фільтри «В роботі» — один список (Марко 22.10, таск 4c945837, варіант A): «Щодня» — по черзі,
// «Перевіряти» — час від часу. Пояснення три: рядок у пункті, підказка при наведенні, «?».
const FILTER_TEXT = {
  "": ["Усе нижче разом", "Усе, що чекає на вас, разом: відповіді, перші повідомлення, прострочені й на сьогодні. Не окремий список, а сума."],
  replies: ["Лід написав — відповісти. Першими", "Лід написав останнім і чекає відповіді — з будь-якого дня, не лише сьогодні. Робити першими."],
  overdue: ["Дата пінга минула: нагадати, написати, подзвонити", "Розмова вже є, дата пінга минула, а ми не написали: нагадати мовчуну чи подзвонити. Хто лише прийняв запит, той у «Перших повідомленнях». Після них."],
  today: ["Нагадування з датою на сьогодні", "Нагадування тим, хто мовчить, з датою на сьогодні."],
  first: ["Прийняв запит: написати першим", "Людина прийняла запит у друзі, розмови ще немає: написати першими, хоч би й дата минула. Друге за пріоритетом, вище за нагадування."],
  backlog: ["Старі відповіді — розібрати пачкою", "Відповіді, що чекають довше за 3 дні: вибрати кілька й позначити «Не лід» з підставою або перенести. Лише адміністратор."],
  archive: ["Пінги, прибрані з черги за строком", "Пінги, які прибрано з черги: 21 день без дії або розмови в інструменті немає. Статус контакту в CRM не змінюється, пінг можна повернути в чергу."],
  silent: ["Ми написали останніми — людина мовчить", "Ми написали останніми, людина мовчить. Нагадування саме прийде в «На сьогодні» в свій день — тут лише перевірити, хто чекає."],
  threads: ["Усі переписки, і без пінга", "Усі переписки акаунтів, і ті, де пінга немає: люди не з CRM, старі, закриті статусом. Перевіряти час від часу."]
};

/** «Без відповіді»: усі «Нагадати» — і ті, що вже настали, і «далі за планом»; ближчі — вище. */
function silentItems() {
  return [...allItems(), ...(today.data?.later || [])].filter((item) => item.reason === "silent")
    .sort((left, right) => String(left.dueDay || "").localeCompare(String(right.dueDay || "")));
}
/** Відповіді, що чекають довше за 3 дні, — бекліг адміністратора (таск cdfe0440). */
function backlogItems() {
  return today.data?.canSeeAll ? (today.data.blocks?.replies || []).filter((item) => item.stale) : [];
}

/** «Не лід ▾»: підстава одним кліком — «Не ICP» у CRM, пінги закриваються. */
function notLeadMenuHtml(act) {
  const bases = today.data?.notLeadBases || [];
  if (!bases.length) return "";
  return `<details class="today-notlead"${openMark(`${act}:${act === "not-lead-basis" ? today.selected : ""}`)}>
    <summary title="Не наш лід: статус «Не ICP», підстава — в історії CRM, пінги закриються"><span>Не лід</span><i data-lucide="chevron-down"></i></summary>
    <div class="today-notlead-menu" role="menu">${bases.map(([key, label]) => `<button type="button" role="menuitem" data-today="${act}" data-basis="${escapeAttr(key)}">${escapeHtml(label)}</button>`).join("")}</div>
  </details>`;
}

/** Навантаження на 5 робочих днів проти ємності (таск cdfe0440): «30 з 30 на сьогодні · решта перенесена». */
function loadHtml() {
  const load = today.data?.load;
  if (!load?.days?.length || !load.capacity) return "";
  const [first] = load.days;
  const isToday = first.day === today.data.today;
  const moved = load.moved ? ` · ${load.moved} перенесено далі` : "";
  const weekday = (day) => new Date(`${day}T12:00:00Z`).toLocaleDateString("uk-UA", { weekday: "short", timeZone: "UTC" });
  return `<div class="today-load" title="Пінги з датою на кожен із 5 робочих днів проти ємності ${load.capacity} на день. Надлишок «перших повідомлень» і нагадувань переходить на наступні дні; відповіді й дзвінки стоять на своєму дні.">
    <span class="today-load-text"><b>${first.count}</b> з ${load.capacity} ${isToday ? "на сьогодні" : `на ${escapeHtml(weekday(first.day))}`}${moved}</span>
    <span class="today-load-days" aria-hidden="true">${load.days.map((row) => `<span class="today-load-day${row.count > load.capacity ? " is-over" : ""}" title="${escapeAttr(`${weekday(row.day)} ${row.day.slice(8)}.${row.day.slice(5, 7)}: ${row.count} з ${load.capacity}`)}"><span class="today-load-bar"><span style="height:${Math.min(100, Math.round((row.count / load.capacity) * 100))}%"></span></span><small>${escapeHtml(weekday(row.day))}</small></span>`).join("")}</span>
  </div>`;
}

/** Бекліг: старі відповіді з галочками й дії пачкою. */
function backlogHtml() {
  const items = visible(backlogItems());
  if (!items.length) return emptyHtml(`<p class="today-empty">Старих відповідей немає, бекліг розібрано.</p>`);
  const picked = items.filter((item) => today.backlogPick.has(item.pingId));
  return `<section class="today-block today-block-backlog">
    <h3 title="${escapeAttr(FILTER_TEXT.backlog[1])}">Бекліг відповідей <span class="today-count">${items.length}</span></h3>
    <div class="today-backlog-bar">
      <label class="today-backlog-all"><input type="checkbox" data-today-backlog-all ${picked.length === items.length ? "checked" : ""}> Усі</label>
      <span class="today-backlog-picked">${picked.length ? `Вибрано ${picked.length}` : "Оберіть кількох"}</span>
      ${picked.length && !today.backlogBusy ? `${notLeadMenuHtml("backlog-not-lead")}
        <button type="button" data-today="backlog-postpone" data-when="+3" title="Перенести вибрані на +3 дні">+3 дні</button>
        <button type="button" data-today="backlog-postpone" data-when="+7" title="Перенести вибрані на тиждень">+7</button>` : today.backlogBusy ? "<span>Розбираю…</span>" : ""}
    </div>
    ${items.map((item) => `<label class="today-backlog-row" data-key="backlog:${escapeAttr(item.pingId)}">
      <input type="checkbox" data-today-backlog="${escapeAttr(item.pingId)}" ${today.backlogPick.has(item.pingId) ? "checked" : ""}>
      <span class="warmup-thread-main">
        <span class="warmup-thread-top"><strong>${escapeHtml(item.name)}</strong><span class="today-due">${escapeHtml(dayLabel(item.dueDay, today.data.today))}</span></span>
        ${item.position || item.company ? `<span class="warmup-thread-headline">${escapeHtml([item.position, item.company].filter(Boolean).join(" · "))}</span>` : ""}
        <span class="warmup-thread-preview">${escapeHtml(String(item.preview?.body || item.reasonTitle).slice(0, 150))}</span>
      </span>
    </label>`).join("")}
  </section>`;
}

/** «Не лід» з картки відповіді: підстава → «Не ICP» у CRM, пінги закриті, лід зникає з «Відповідей». */
async function markNotLead(basis) {
  const item = openItem();
  if (!item?.contactId || today.statusSaving) return;
  today.statusSaving = true;
  render();
  try {
    await api("/api/today/not-lead", { method: "POST", body: JSON.stringify({ contactId: item.contactId, basis }) });
    forgetText(item.pingId);
    const label = (today.data?.notLeadBases || []).find(([key]) => key === basis)?.[1] || "";
    // Поки зберігалось, людина могла відкрити іншу картку — вона лишається.
    await openToday({ keepSelection: today.selected !== item.pingId });
    say(`${item.name}: не лід (${label.toLowerCase()}) — «Не ICP» у CRM, пінги закрито.`);
  } catch (error) {
    if (error?.name !== "AbortError") say(`${item.name}: ${error.message || "не вдалося позначити «Не лід»."}`, "is-error");
  } finally {
    today.statusSaving = false;
  }
  render();
}

/** Пачка з беклогу: «Не лід» з підставою або перенесення — і що вийшло. */
async function backlogAction(path, payload, done) {
  const picked = backlogItems().filter((item) => today.backlogPick.has(item.pingId));
  if (!picked.length || today.backlogBusy) return;
  today.backlogBusy = true;
  render();
  try {
    const result = await api(path, { method: "POST", body: JSON.stringify(payload(picked)) });
    today.backlogPick.clear();
    await openToday({ keepSelection: true });
    say(`${done(result.done.length)}${result.failed.length ? ` Не вийшло: ${result.failed.length} — ${result.failed[0].error}` : ""}`, result.failed.length ? "is-error" : "is-ok");
  } catch (error) {
    if (error?.name !== "AbortError") say(error.message || "Не вдалося.", "is-error");
  } finally {
    today.backlogBusy = false;
  }
  render();
}

/* ── архів пінгів (таск 225e173b) ───────────────────────────────────────── */

const dmy = (day) => (day ? String(day).split("-").reverse().join(".") : "");
const pingWord = (count) => uaPlural(count, "пінг", "пінги", "пінгів");

async function loadArchive() {
  const archive = today.archive;
  archive.loading = true;
  archive.error = "";
  render();
  try {
    archive.data = await api(`/api/today/archive?scope=${today.scope}`);
  } catch (error) {
    if (error?.name === "AbortError") return;
    archive.error = error.message || "Не вдалося прочитати архів.";
  } finally {
    archive.loading = false;
    render();
  }
}

/** Що адміністратор переносить: усе, що проситься. Правило одне для всіх видів пінга, тож і перенос один. */
function archivePicked() {
  return today.archive.data?.due?.items || [];
}

/** Лічильники черги після зміни в архіві; картку ліда не відкриваємо (відкриття позначає відповідь прочитаною). */
async function refreshQueueCounts() {
  const scope = today.scope;
  const ask = today.listAsk = (today.listAsk || 0) + 1;
  try { showQueue(await api(`/api/today?scope=${scope}`), { ask, scope }); } catch {}
}

function archiveRowHtml(item, { restore = false } = {}) {
  const who = [item.position, item.company].filter(Boolean).join(" · ");
  const since = restore ? (item.archivedDay ? `в архіві з ${dmy(item.archivedDay)}` : "") : item.firstDay ? `чекає з ${dmy(item.firstDay)}` : "";
  return `<div class="today-archive-row" data-key="archive:${escapeAttr(item.pingId)}">
    <span class="today-archive-who"><strong>${escapeHtml(item.name)}</strong>${who ? `<small>${escapeHtml(who)}</small>` : ""}</span>
    <span class="today-archive-what">${escapeHtml(item.reasonTitle)}<small>${escapeHtml([item.causeText, since].filter(Boolean).join(" · "))}</small></span>
    <span class="today-archive-owner">${escapeHtml(item.assignee ? item.assignee.split("@")[0] : "")}</span>
    ${restore ? `<button type="button" data-today="archive-restore" data-id="${escapeAttr(item.pingId)}" ${today.archive.busy ? "disabled" : ""} title="Повернути пінг у чергу на сьогодні">Повернути</button>` : "<span></span>"}
  </div>`;
}

/** Адміністратору: що проситься в архів, за видами, і перенос у два кроки. */
function archiveDueHtml(data) {
  const due = data.due;
  const archive = today.archive;
  if (!due) return "";
  const auto = data.auto?.on
    ? `Строк життя працює з ${dmy(String(data.auto.since || "").slice(0, 10))}: звірка сама переносить прострочені пінги, до ${data.autoMax} за раз. Більшу пачку підтверджуєте ви.`
    : "Строк життя ще не ввімкнено. Він запрацює після першого переносу: далі звірка прибиратиме прострочені пінги сама.";
  if (!due.total) return `<section class="today-archive-due"><h3>Проситься в архів <span class="today-count">0</span></h3><p class="today-archive-lead">${escapeHtml(auto)}</p></section>`;
  const picked = archivePicked();
  const sum = (key) => due.byGroup.reduce((total, row) => total + row[key], 0);
  const actions = archive.busy ? `<span>Переношу…</span>` : archive.confirm
    ? `<span>Перенести в архів ${picked.length} ${pingWord(picked.length)}? Статуси контактів не зміняться, кожен пінг можна повернути.</span>
       <button type="button" class="primary-button" data-today="archive-apply">Так, перенести</button>
       <button type="button" data-today="archive-cancel">Скасувати</button>`
    : `<button type="button" class="primary-button" data-today="archive-ask" ${picked.length ? "" : "disabled"}>Перенести в архів ${picked.length}</button>
       <button type="button" data-today="archive-list" aria-expanded="${archive.listOpen}">${archive.listOpen ? "Сховати список" : "Показати список"}</button>`;
  return `<section class="today-archive-due">
    <h3>Проситься в архів <span class="today-count">${due.total}</span></h3>
    <p class="today-archive-lead">Пінг живе ${data.ttlDays} ${uaPlural(data.ttlDays, "день", "дні", "днів")} від дня, на який уперше стояв. Далі він іде в архів, як і пінг, для якого в інструменті немає розмови. Статус контакту в CRM не змінюється.</p>
    <p class="today-archive-lead">${escapeHtml(auto)}</p>
    <div class="table-wrap"><table class="today-archive-table">
      <thead><tr><th>Вид пінга</th><th>Усього</th><th>${data.ttlDays} ${uaPlural(data.ttlDays, "день", "дні", "днів")} без дії</th><th>Немає розмови</th></tr></thead>
      <tbody>${due.byGroup.map((row) => `<tr>
        <td>${escapeHtml(row.title)}</td><td>${row.total}</td><td>${row.expired}</td><td>${row.noDialog}</td>
      </tr>`).join("")}</tbody>
      <tfoot><tr><td>Разом</td><td>${due.total}</td><td>${sum("expired")}</td><td>${sum("noDialog")}</td></tr></tfoot>
    </table></div>
    <div class="today-archive-actions">${actions}</div>
    ${archive.listOpen ? `<div class="today-archive-list">${picked.map((item) => archiveRowHtml(item)).join("")}</div>` : ""}
  </section>`;
}

function archiveHtml() {
  const archive = today.archive;
  const data = archive.data;
  const notice = today.notice ? `<p class="today-notice ${today.tone}" role="status">${escapeHtml(today.notice)}</p>` : "";
  if (!data) {
    return `${notice}<p class="today-empty${archive.error ? " is-error" : ""}">${archive.error ? `${escapeHtml(archive.error)} <button type="button" data-today="archive-reload">Спробувати ще раз</button>` : "Читаю архів…"}</p>`;
  }
  return `${notice}${archive.error ? `<p class="today-empty is-error">${escapeHtml(archive.error)}</p>` : ""}
    ${archiveDueHtml(data)}
    <section class="today-archive-done">
      <h3 title="${escapeAttr(FILTER_TEXT.archive[1])}">В архіві <span class="today-count">${data.archived.length}${data.archivedMore ? "+" : ""}</span></h3>
      ${data.archived.length
        ? data.archived.map((item) => archiveRowHtml(item, { restore: true })).join("")
        : `<p class="today-empty">В архіві порожньо${data.scope === "mine" && today.data?.canSeeAll ? ": це ваші пінги, архів команди в «Усі»" : ""}.</p>`}
      ${data.archivedMore ? `<p class="today-archive-lead">Показано найновіші ${data.archived.length}.</p>` : ""}
    </section>`;
}

async function archiveApply() {
  const archive = today.archive;
  const picked = archivePicked();
  if (!picked.length || archive.busy) return;
  archive.busy = true;
  archive.confirm = false;
  say("");
  render();
  try {
    const result = await api("/api/today/archive", { method: "POST", body: JSON.stringify({ pingIds: picked.map((item) => item.pingId) }) });
    const parts = [result.expired ? `${result.expired} за строком` : "", result.noDialog ? `${result.noDialog} без розмови` : ""].filter(Boolean).join(", ");
    const rest = [result.skipped ? `${result.skipped} лишились у черзі: з ними за цей час попрацювали` : "", result.failed?.length ? `не вийшло ${result.failed.length}: ${result.failed[0].error}` : ""].filter(Boolean).join("; ");
    say(`В архів перенесено ${result.archived} ${pingWord(result.archived)}${parts ? ` (${parts})` : ""}.${rest ? ` ${rest[0].toUpperCase()}${rest.slice(1)}.` : ""}`, result.failed?.length ? "is-error" : "is-ok");
    archive.listOpen = false;
    await Promise.all([loadArchive(), refreshQueueCounts()]);
  } catch (error) {
    if (error?.name !== "AbortError") say(error.message || "Не вдалося перенести в архів.", "is-error");
  } finally {
    archive.busy = false;
    render();
  }
}

async function archiveRestore(pingId) {
  const archive = today.archive;
  const item = archive.data?.archived.find((row) => row.pingId === pingId);
  if (!item || archive.busy) return;
  archive.busy = true;
  say("");
  render();
  try {
    const result = await api("/api/today/archive/restore", { method: "POST", body: JSON.stringify({ pingId }) });
    say(`${item.name}: пінг знову в черзі, на ${dmy(result.done?.[0]?.dueDay)}.`);
    await Promise.all([loadArchive(), refreshQueueCounts()]);
  } catch (error) {
    if (error?.name !== "AbortError") say(error.message || "Не вдалося повернути пінг.", "is-error");
  } finally {
    archive.busy = false;
    render();
  }
}

const DRAFT_LABEL = { reply: "Чернетка відповіді", "follow-up": "Нагадування", first: "Перше повідомлення" };

const today = {
  // Чернетка моделі, яку лідген бачив (таск dae44e78): після відправки порівнюємо з надісланим.
  modelDraft: null,
  data: null, error: "", loading: false,
  scope: readScope(),
  // Чіп блоку в шапці (аудит 16.10): показати лише «Прострочені», «На сьогодні»… — порожньо = усі.
  blockFilter: "", statusSaving: false, filterOpen: false, helpOpen: false,
  // Переклад чернетки українською (таск 532076ec): { open, for, text, loading, error }.
  translation: { open: false, for: "", text: "", loading: false, error: "" },
  // Акаунт і пошук — так само, як в «Усіх розмовах» (19.10, В1). Порожньо — усі акаунти.
  account: "", search: "",
  selected: "", restoreSelected: "", detail: null, detailError: "", detailLoading: false,
  // Чия чернетка пишеться і чиє повідомлення стає в чергу: id пінга, порожньо — нічиї.
  draftLoading: "", draftNote: "", sending: "", notice: "", tone: "", text: "", textFor: "",
  // Ненадіслані тексти по пінгах: перехід до іншого ліда зберігає мовчки, без питання (таск 85ea1e97).
  drafts: new Map(),
  // Кому щойно надіслали: доки сервер не звірив пінги, старий пінг у черзі не з'являється.
  sent: new Map(),
  // Телефон: видно або список, або картку. Кампанія, вибрана й ще не збережена; відкриті «Не лід» і «Далі за планом».
  cardOpen: false, queuePlace: null, campaignPick: { pingId: "", id: "" }, openKeys: new Set(), scrolledFor: "",
  // Бекліг старих відповідей (таск cdfe0440): вибрані пінги й чи йде дія пачкою.
  backlogPick: new Set(), backlogBusy: false,
  // Розмови без контакту CRM (таск bed7dfa3): чи розгорнуто блок і старіші, і яку розмову прив'язуємо.
  unlinkedOpen: false, unlinkedOld: false, tie: { key: "", link: "", ask: false, busy: false, error: "" },
  // Архів пінгів (таск 225e173b): що в архіві й що туди проситься.
  archive: { data: null, loading: false, error: "", busy: false, confirm: false, listOpen: false },
  // Етап 2/6: відкриті діалоги з 01.08 (адмін).
  imports: null, importOpen: false, importError: "", importPick: new Set(), importEdits: new Map(), importAssignee: "", importBusy: false, importTimer: null,
  // Коли нагадувати тим, хто мовчить (власник 20.10: «зробити ці поля редагованими»).
  stepsOpen: false, steps: null, stepsDraft: { cold: [], warm: [] }, canEditSteps: false, stepsLaterDays: 30, stepsSaving: false, stepsError: "", stepsNote: ""
};

const ORDINAL = ["Перший", "Другий", "Третій", "Четвертий", "П'ятий", "Шостий"];

const STEP_SETS = [
  { kind: "cold", title: "Ще не відповідав", lead: "лід не написав нам жодного разу" },
  { kind: "warm", title: "Відповідав", lead: "лід хоч раз відповів, потім замовк" }
];

/** Один набір кроків: поле на кожен, «+» до шести. */
function stepSetHtml({ kind, title, lead }) {
  const draft = today.stepsDraft[kind];
  return `<fieldset class="today-steps-set" data-step-set="${kind}">
    <legend><b>${title}</b> — ${lead}</legend>
    <div class="today-steps-row">
      ${draft.map((days, index) => `<label class="today-step"><span>${ORDINAL[index]} пінг через</span>
        <input type="number" min="1" max="30" step="1" inputmode="numeric" data-today-step="${index}" data-step-kind="${kind}" value="${escapeAttr(days)}" aria-label="${title}: ${ORDINAL[index]} пінг через, робочих днів" />
        <span>дн.</span>${draft.length > 1 ? `<button type="button" class="icon-button" data-today="step-remove" data-kind="${kind}" data-index="${index}" aria-label="Прибрати це нагадування" title="Прибрати"><i data-lucide="x"></i></button>` : ""}</label>`).join("")}
      ${draft.length < 6 ? `<button type="button" data-today="step-add" data-kind="${kind}"><i data-lucide="plus"></i>Нагадування</button>` : ""}
    </div>
    <p class="today-steps-note">Після ${draft.length + 1} наших повідомлень поспіль без відповіді більше не пінгуємо.</p>
  </fieldset>`;
}

/**
 * Кроки нагадувань — два набори (таск fca90a3a): тим, хто ще не відповідав,
 * і тим, хто відповідав; і що буде з «Невдалим часом».
 */
function stepsHtml() {
  if (!today.steps) return `<div class="today-steps"><p class="today-empty">${escapeHtml(today.stepsError || "Читаю…")}</p></div>`;
  return `<form class="today-steps" data-today-steps>
    <p class="today-steps-lead">Лід мовчить після нашого повідомлення — коли нагадати (робочих днів після попереднього):</p>
    ${STEP_SETS.map(stepSetHtml).join("")}
    <p class="today-steps-note">Статус «Невдалий час» — один пінг «Повернутись» через ${escapeHtml(today.stepsLaterDays)} днів. Кампанія зі своїми кроками (не 2, 3, 5, 7) іде за ними — у налаштуваннях кампанії.</p>
    <div class="today-steps-actions">
      ${today.canEditSteps ? `<button type="submit" class="primary-button" ${today.stepsSaving ? "disabled" : ""}>${today.stepsSaving ? "Зберігаю…" : "Зберегти"}</button>` : ""}
      ${today.stepsError ? `<span class="today-notice is-error" role="alert">${escapeHtml(today.stepsError)}</span>` : today.stepsNote ? `<span class="today-notice" role="status">${escapeHtml(today.stepsNote)}</span>` : ""}
    </div>
  </form>`;
}

const stepsOf = (payload) => ({ cold: [...(payload.coldSteps || payload.coldDefaults || [2, 3])], warm: [...payload.steps] });

async function loadSteps() {
  try {
    const payload = await api("/api/today/ping-steps");
    today.steps = stepsOf(payload);
    today.stepsDraft = stepsOf(payload);
    today.canEditSteps = payload.canEdit !== false;
    today.stepsLaterDays = payload.laterDays || 30;
    today.stepsError = "";
  } catch (error) {
    today.stepsError = error.message || "Не вдалося прочитати.";
  }
  render();
}

async function saveSteps() {
  const cold = today.stepsDraft.cold.map(Number);
  const warm = today.stepsDraft.warm.map(Number);
  if (![...cold, ...warm].every((days) => Number.isInteger(days) && days >= 1 && days <= 30)) {
    today.stepsError = "Кожне — ціле число від 1 до 30.";
    return render();
  }
  today.stepsSaving = true;
  today.stepsError = "";
  render();
  try {
    const payload = await api("/api/today/ping-steps", { method: "POST", body: JSON.stringify({ steps: warm, coldSteps: cold }) });
    today.steps = stepsOf(payload);
    today.stepsDraft = stepsOf(payload);
    today.stepsNote = "Збережено. Пінги перерахуються за хвилину.";
  } catch (error) {
    today.stepsError = error.message || "Не вдалося зберегти.";
  } finally {
    today.stepsSaving = false;
    render();
  }
}

// Workspace переживає перезавантаження (Павло 11.12: «не зберігається сторінка … при перезавантажені воно
// не може нічого збиватися особливо текст виправлений»): відкрита розмова, акаунт, фільтр, пошук і всі
// ненадіслані тексти лежать у цьому браузері, поки їх не надіслали чи не стерли.
const WORKSPACE_KEY = "outbound.workspace.v1";
const DRAFT_KEEP_MS = 14 * 24 * 60 * 60 * 1000;

function readWorkspace() {
  try {
    const saved = JSON.parse(window.localStorage.getItem(WORKSPACE_KEY) || "null");
    if (!saved || typeof saved !== "object") return null;
    const fresh = Object.entries(saved.drafts || {}).filter(([, row]) => row && typeof row.text === "string" && row.text.trim() && Date.now() - Number(row.at || 0) < DRAFT_KEEP_MS);
    return {
      scope: String(saved.scope || ""),
      card: Boolean(saved.card), selected: String(saved.selected || ""), account: String(saved.account || ""), search: String(saved.search || ""),
      blockFilter: String(saved.blockFilter || ""), drafts: new Map(fresh.map(([pingId, row]) => [pingId, row.text])),
      draftsAt: new Map(fresh.map(([pingId, row]) => [pingId, Number(row.at)]))
    };
  } catch {
    return null;
  }
}

const savedWorkspace = readWorkspace();
const draftsAt = savedWorkspace?.draftsAt || new Map();

let workspaceApplied = false;

/** Збережене з минулого разу — лише тій самій людині, і лише раз, при першому відкритті екрана. */
function applySavedWorkspace() {
  // Той самий вхід після виходу: тексти, що лежали в цій вкладці, повертаються.
  if (today.keptDrafts?.scope && today.keptDrafts.scope === getCacheScope()) {
    for (const [pingId, text] of today.keptDrafts.drafts) if (!today.drafts.has(pingId)) today.drafts.set(pingId, text);
    today.keptDrafts = null;
  }
  if (workspaceApplied) return;
  workspaceApplied = true;
  if (!savedWorkspace || (savedWorkspace.scope && savedWorkspace.scope !== getCacheScope())) return;
  Object.assign(today, { account: savedWorkspace.account, search: savedWorkspace.search, blockFilter: savedWorkspace.blockFilter, restoreSelected: savedWorkspace.selected });
  today.cardOpen = savedWorkspace.card;
  for (const [pingId, text] of savedWorkspace.drafts) if (!today.drafts.has(pingId)) today.drafts.set(pingId, text);
}

function persistWorkspace() {
  // Доки збережене не застосовано (до першого відкриття екрана), не переписуємо його порожнім.
  if (savedWorkspace && !workspaceApplied) return;
  // Вихід: збережене цією людиною лишається їй, порожнім його не переписуємо.
  if (!getCacheScope()) return;
  try {
    const drafts = new Map(today.drafts);
    if (today.textFor) {
      if (untouchedFirst()) { drafts.delete(today.textFor); draftsAt.delete(today.textFor); }
      else if (today.text.trim()) drafts.set(today.textFor, today.text);
      else drafts.delete(today.textFor);
    }
    const rows = {};
    for (const [pingId, text] of [...drafts].slice(-200)) {
      if (!draftsAt.has(pingId)) draftsAt.set(pingId, Date.now());
      rows[pingId] = { text, at: draftsAt.get(pingId) };
    }
    window.localStorage.setItem(WORKSPACE_KEY, JSON.stringify({
      // Чия це робота: інший вхід у тому ж браузері чужих текстів і розмови не отримує.
      scope: getCacheScope(),
      card: today.cardOpen, selected: today.selected || today.restoreSelected, account: today.account, search: today.search, blockFilter: today.blockFilter, drafts: rows
    }));
  } catch { /* повне сховище чи приватний режим — працюємо без збереження */ }
}

function readScope() {
  try { return window.localStorage.getItem(SCOPE_KEY) === "all" ? "all" : "mine"; } catch { return "mine"; }
}

const root = () => document.getElementById("todayRoot");

function dayLabel(day, todayDay) {
  if (!day) return "";
  if (day === todayDay) return "сьогодні";
  const [y, m, d] = day.split("-");
  return day < todayDay ? `з ${d}.${m}` : `${d}.${m}.${y.slice(2)}`;
}

function allItems() {
  const blocks = today.data?.blocks || {};
  return BLOCKS.flatMap(([key]) => blocks[key] || []);
}

// Черга з'являється одразу з останнього знімка цієї вкладки, свіжа — за мить (власник 17.11:
// «весь інтерфейс має літати»). Знімок — лише для показу; дії йдуть уже по свіжих даних.
onCacheReset(() => {
  // Інший вхід: ні розмови, ні текстів попередньої людини тут не лишається.
  if (workspaceApplied) {
    keepDraft();
    if (getCacheScope()) today.keptDrafts = { scope: getCacheScope(), drafts: new Map(today.drafts) };
    today.drafts.clear();
  }
  Object.assign(today, { data: null, selected: "", detail: null, detailFor: "", text: "", textFor: "", modelDraft: null, sending: "", draftLoading: "", cardOpen: false });
  today.sent.clear();
  say("");
});

/* ── хто на екрані (таск 8aa7ef3a) ────────────────────────────────────────
   Відповідь іде справжнім людям, тож картка, текст і дії завжди про вибрану людину (`today.selected`).
   Усе, що приходить із сервера пізніше, спершу звіряється, чи та людина ще відкрита. */

/** Розмова вибраної людини; поки її не прочитано — null, хай яка була на екрані до неї. */
const openDetail = () => (today.selected && today.detail?.item?.pingId === today.selected ? today.detail : null);
const openItem = () => openDetail()?.item || null;
/** Рядок черги про цю людину — з нього каркас картки. */
const knownItem = (pingId) => [...allItems(), ...(today.data?.later || [])].find((item) => item.pingId === pingId) || null;

/** Вибрати людину: текст попередньої — у пам'ять, її переклад, примітки й режим дзвінка не переходять. */
function switchTo(pingId) {
  keepDraft();
  Object.assign(today, {
    selected: pingId, detail: today.detail?.item?.pingId === pingId ? today.detail : null, detailError: "", detailLoading: Boolean(pingId),
    text: "", textFor: "", draftNote: "", callMode: false,
    translation: { open: false, for: "", text: "", loading: false, error: "" }
  });
}

/** Текст цієї людини більше не потрібен (надіслано, «Не лід», нова кампанія); чужий не чіпаємо. */
function forgetText(pingId) {
  today.drafts.delete(pingId);
  if (today.textFor === pingId) Object.assign(today, { text: "", textFor: "", draftNote: "" });
}

const onPhone = () => Boolean(globalThis.matchMedia?.("(max-width: 900px)")?.matches);

function openFromList(pingId) {
  const queue = document.querySelector("#todayRoot .today-queue");
  today.queuePlace = { list: queue?.scrollTop || 0, page: window.scrollY || 0 };
  today.cardOpen = true;
  const ready = today.selected === pingId && openDetail();
  if (!ready) switchTo(pingId);
  say("");
  render();
  // На телефоні картка стає на місце списку — показуємо її початок.
  if (onPhone()) document.querySelector("#todayRoot .today-work")?.scrollIntoView({ block: "start" });
  if (ready) markReplyRead(today.detail);
  else void loadDetail(pingId);
}

function backToList() {
  today.cardOpen = false;
  render();
  const queue = document.querySelector("#todayRoot .today-queue");
  if (queue && today.queuePlace) queue.scrollTop = today.queuePlace.list;
  if (today.queuePlace) window.scrollTo?.(0, today.queuePlace.page);
}

/** Відповідь, яку відкрили тут, прочитана — як у «Вхідних». На телефоні — лише коли картку справді видно. */
function markReplyRead(detail) {
  const item = detail.item;
  if (item.channel !== "thread" || item.block !== "replies" || detail.readSent || (onPhone() && !today.cardOpen)) return;
  detail.readSent = true;
  void api("/api/warmup/inbox/read", { method: "POST", body: JSON.stringify({ accountId: item.accountId, threadKey: item.threadKey }) }).catch(() => {});
}

/* Сервер закриває пінг під час звірки, а вона тепер іде у фоні. До неї черга ще може повернути старий
   пінг людини, якій щойно написали: такий рядок (той самий день і та сама остання репліка) не показуємо. */
const SENT_HIDE_MS = 10 * 60_000;
const pingMark = (item) => JSON.stringify([item.block, item.dueDay, item.preview?.direction, item.preview?.body]);

function withoutSent(data) {
  for (const [pingId, row] of [...(today.sent || [])]) if (Date.now() - row.at > SENT_HIDE_MS) today.sent.delete(pingId);
  if (!data?.blocks || !today.sent?.size) return data;
  const keep = (items) => (items || []).filter((item) => today.sent.get(item.pingId)?.mark !== pingMark(item));
  return { ...data, blocks: Object.fromEntries(Object.entries(data.blocks).map(([key, items]) => [key, keep(items)])), later: keep(data.later) };
}

/** Показати чергу, якщо вона новіша за показану і про ті самі «Мої / Усі». */
function showQueue(data, { ask, scope }) {
  if (scope !== today.scope || ask < (today.listShown || 0)) return false;
  today.listShown = ask;
  today.data = withoutSent(data);
  return true;
}

/** Перша в черзі з урахуванням вибраного блоку. */
function firstInQueue() {
  return (today.blockFilter === "silent" ? silentItems()[0] : today.blockFilter && today.data?.blocks?.[today.blockFilter]?.[0]) || allItems()[0] || null;
}

async function openToday({ keepSelection = false } = {}) {
  applySavedWorkspace();
  // Під тим, що попросили, а не тим, що показали: адміна без власних пінгів перемикає на «Усі»
  // нижче, і знімок, збережений під «Усі», після перезавантаження шукали під «Мої».
  const asked = today.scope;
  if (!today.data) {
    const saved = recallScreen(`today:${asked}`)?.value;
    if (saved) {
      today.data = saved;
      if (saved.scope === "all" || saved.scope === "mine") today.scope = saved.scope;
    }
  }
  today.loading = true;
  // Після перезавантаження відкрита розмова читається разом зі списком, а не після нього: список уже
  // видно зі знімка, а замість розмови до 4 с стояло «Оберіть пінг ліворуч» (Тестер 22.12).
  const early = Boolean(today.data && today.restoreSelected && inboxMode === "work" && today.blockFilter !== "archive");
  if (early) {
    today.selected = today.restoreSelected;
    today.restoreSelected = "";
    today.restoreFallback = allItems()[0]?.pingId || "";
    void loadDetail(today.selected);
  }
  const was = today.selected;
  let scope = today.scope;
  const ask = today.listAsk = (today.listAsk || 0) + 1;
  render();
  try {
    let data = await api(`/api/today?scope=${scope}`);
    // Частка чернеток без правок за 30 днів (таск dae44e78): лідгену своя, адміну команди.
    void api(DRAFT_USAGE).then((payload) => { today.draftUsage = payload.usage || null; rememberRead(DRAFT_USAGE, today.draftUsage); render(); }).catch(() => {});
    // Поки читалось, перемкнули «Мої / Усі»: ту чергу вже читає інший виклик.
    if (scope !== today.scope) return;
    showQueue(data, { ask, scope });
    // Адмін без власних пінгів (власник 03.11: «тут чомусь по нулях» — усі пінги в лідгенів): одразу
    // пінги команди, доки сам не вибрав «Мої» на цьому екрані.
    if (today.data?.canSeeAll && today.scope === "mine" && !today.scopeChosen && !allItems().length && !(today.data.later || []).length) {
      today.scope = scope = "all";
      data = await api(`/api/today?scope=all`);
      if (scope !== today.scope) return;
      showQueue(data, { ask, scope });
    }
    today.loadedAt = Date.now();
    today.error = "";
    today.snapshotKey = `today:${asked}`;
    rememberScreen(today.snapshotKey, today.data);
  } catch (error) {
    if (error?.name === "AbortError" || scope !== today.scope) return;
    today.error = error.message || "Не вдалося завантажити пінги.";
  } finally {
    if (scope === today.scope) today.loading = false;
  }
  const items = allItems();
  // Вибраним лишається пінг, відкритий з розмови чи з Головної, — навіть «далі за планом».
  const known = [...items, ...(today.data?.later || [])];
  const first = firstInQueue();
  // Після перезавантаження — та сама людина, з якою працювали (Павло 11.12: «після перезавантаження зникає
  // людина з якою я взаємодіяв»): навіть коли після дії вона вже вийшла з черги — пінг читається за id,
  // а в списку вона стоїть угорі «Відкрита зараз». Не відкрилась (пінг видалено, чужий) — перша в черзі.
  const restoring = today.restoreSelected;
  today.restoreSelected = "";
  // Поки черга читалась, людина сама відкрила когось — лишається її вибір.
  const chosen = Boolean(today.selected) && today.selected !== was;
  if ((early && today.selected) || chosen) { /* Уже відкрито — чи людина тим часом вибрала іншу. */ }
  else {
    let next = today.selected;
    if (restoring) next = restoring;
    else if (!keepSelection || !known.some((item) => item.pingId === next)) next = first?.pingId || "";
    if (next !== today.selected) switchTo(next);
  }
  if (!early) today.restoreFallback = restoring ? first?.pingId || "" : "";
  render();
  // «Усі розмови» читають пінги лише заради кнопки «До роботи»: картку не відкриваємо —
  // відкриття відповіді позначає її прочитаною.
  // Повернулись на екран, а відкритий «Архів»: читаємо його, картку ліда не відкриваємо.
  if (inboxMode === "work" && today.blockFilter === "archive") return void loadArchive();
  if (early && today.selected && (today.detailLoading || today.detail?.item?.pingId === today.selected)) return;
  if (inboxMode !== "work") return void renderWarmupInbox();
  if (today.selected) void loadDetail(today.selected, { again: false });
  else today.detail = null;
}

/** Перше повідомлення, якого людина не торкалась: воно лежить на сервері, тож у браузері його не тримаємо (таск 603b2de9). */
function untouchedFirst() {
  return Boolean(today.modelDraft?.first && today.modelDraft.pingId === today.textFor && today.modelDraft.text === today.text);
}

/** У полі текст, збережений у браузері раніше, ніж AI написав нову чернетку: її джерело не про нього. */
function olderText(pingId) {
  const draft = today.modelDraft;
  return Boolean(draft?.first && draft.pingId === pingId && today.textFor === pingId && today.text.trim() && draft.text !== today.text && draftsAt.get(pingId) < Date.parse(draft.at || ""));
}

/** Текст відкритого ліда — у пам'ять: повернення до ліда покаже його на місці. */
function keepDraft() {
  if (!today.textFor) return;
  if (untouchedFirst()) { today.drafts.delete(today.textFor); draftsAt.delete(today.textFor); }
  else if (today.text.trim()) today.drafts.set(today.textFor, today.text);
  else today.drafts.delete(today.textFor);
}

/** Прочитати розмову вибраної людини. `again: false` — не вдруге, якщо саме її вже читаємо. */
async function loadDetail(pingId, { again = true } = {}) {
  if (!pingId || today.selected !== pingId || (!again && today.detailFor === pingId)) return;
  const ask = today.detailAsk = (today.detailAsk || 0) + 1;
  const latest = () => ask === today.detailAsk;
  today.detailFor = pingId;
  today.detailLoading = true;
  today.detailError = "";
  render();
  try {
    const detail = await api(`/api/today/item?pingId=${encodeURIComponent(pingId)}`);
    // Пізня відповідь про попередню людину — не для тієї, що на екрані.
    if (!latest() || today.selected !== pingId) return;
    today.detail = detail;
    // Попередній текст ховаємо, доки ще видно, чия чернетка біля нього стояла.
    if (today.textFor !== pingId) keepDraft();
    if (detail.draft?.text) today.modelDraft = { pingId, text: detail.draft.text, model: detail.draft.model || detail.draft.kind || null, frame: detail.draft.frame || null, first: detail.draft.kind === "first", at: detail.draft.at || null };
    if (today.textFor !== pingId) {
      today.text = today.drafts.get(pingId) || detail.draft?.text || "";
      today.textFor = pingId;
      today.draftNote = "";
      // Чернетка з ChatGPT чи Claude (02.12): видно, звідки текст і що його ще не надіслано.
      if (detail.draft?.kind === "mcp" && today.text === detail.draft.text) {
        today.draftNote = `Чернетка з ChatGPT чи Claude${detail.draft.by ? ` (${detail.draft.by})` : ""}, ще не надіслана: перевірте й надішліть.`;
      }
    }
    const item = detail.item;
    markReplyRead(detail);
    if (!today.text && (item.channel === "thread" || item.channel === "first")) void writeDraft(false);
  } catch (error) {
    if (error?.name === "AbortError" || !latest() || today.selected !== pingId) return;
    // Збережена з минулого разу людина вже не відкривається — перша в черзі, без помилки.
    if (today.restoreFallback && today.restoreFallback !== pingId) {
      const next = today.restoreFallback;
      today.restoreFallback = "";
      today.selected = next;
      // Після finally цього виклику: інакше він погасив би «завантажую» наступного.
      return void queueMicrotask(() => void loadDetail(next));
    }
    today.detailError = error.message || "Не вдалося відкрити пінг.";
  } finally {
    if (latest()) {
      today.restoreFallback = "";
      today.detailLoading = false;
      today.detailFor = "";
      render();
    }
  }
}

/** Чернетка моделі для людини на екрані; `only` — лише якщо це досі вона. */
async function writeDraft(force, only = "") {
  const item = openItem();
  if (!item || (only && item.pingId !== only)) return;
  const pingId = item.pingId;
  const ask = today.draftAsk = (today.draftAsk || 0) + 1;
  const typed = today.typed || 0;
  // Чернетка лягає лише в поле тієї самої людини і не під час надсилання її тексту.
  const here = () => today.selected === pingId && today.textFor === pingId && today.sending !== pingId;
  today.draftLoading = pingId;
  render();
  try {
    const payload = item.channel === "first"
      ? await api("/api/warmup/first-messages/draft", { method: "POST", body: JSON.stringify({ outreachId: item.outreachId, force }) })
      : await api("/api/today/draft", { method: "POST", body: JSON.stringify({ pingId, force }) });
    const text = payload.draft?.text || "";
    if (here()) {
      if (text) today.modelDraft = { pingId, text, model: payload.draft?.model || null, frame: payload.draft?.frame || null, first: item.channel === "first", at: payload.draft?.generatedAt || null };
      // Поки модель писала, людина почала свій текст — він головніший.
      if (today.text && (!force || typed !== (today.typed || 0))) { if (force) today.draftNote = "Ваш текст лишився. Щоб узяти варіант AI, натисніть «Переписати AI» ще раз."; }
      // Біля поля, а не в загальному рядку: там може стояти «погоджено, піде…» про попереднього ліда.
      else if (text) Object.assign(today, { text, draftNote: "" });
      else today.draftNote = "Модель зараз не написала чернетку — напишіть самі.";
    }
  } catch (error) {
    if (error?.name !== "AbortError" && here()) today.draftNote = error.message || "Чернетка не вийшла — напишіть самі.";
  } finally {
    if (ask === today.draftAsk) today.draftLoading = "";
    render();
  }
}

function say(text, tone = "is-ok") {
  today.notice = text;
  today.tone = tone;
}

/** Надіслати текст із картки `pingId` — і лише якщо саме ця картка й цей текст зараз на екрані. */
async function send(pingId) {
  const detail = openDetail();
  const item = detail?.item;
  const text = today.text.trim();
  if (!item || !text || today.sending || item.pingId !== pingId || today.textFor !== pingId) return;
  today.sending = pingId;
  say("");
  render();
  const followUp = detail.messages.at(-1)?.direction !== "in";
  const kind = item.channel === "first" ? "first" : followUp ? "follow-up" : "reply";
  const shown = today.modelDraft?.pingId === pingId ? today.modelDraft : null;
  let reply;
  try {
    reply = item.channel === "first"
      ? await api("/api/warmup/first-messages/send", { method: "POST", body: JSON.stringify({ outreachId: item.outreachId, text }) })
      : await api("/api/warmup/inbox/reply", { method: "POST", body: JSON.stringify({ accountId: item.accountId, threadKey: item.threadKey, text, followUp }) });
  } catch (error) {
    if (today.sending === pingId) today.sending = "";
    // Інший вхід: ні тексту, ні помилки попередньої людини тут бути не може.
    if (error?.name === "AbortError") return render();
    // Текст лишається в цієї людини, а помилка каже, чия вона: на екрані вже може бути інша.
    if (today.textFor !== pingId && !today.drafts.has(pingId)) today.drafts.set(pingId, text);
    const why = error.message || "Не вдалося поставити в чергу.";
    say(today.selected === pingId ? `${item.name}: ${why}` : `${item.name}: повідомлення не надіслано. ${why} Текст збережено в цій розмові.`, "is-error");
    return render();
  }
  // Що лідген зробив з чернеткою: надіслав як є, підправив чи написав сам (таск dae44e78).
  void api("/api/drafts/sent", { method: "POST", body: JSON.stringify({ pingId, kind, accountId: item.accountId || null, model: shown?.model || null, draftText: shown?.text || "", sentText: text }) }).catch(() => {});
  if (today.modelDraft?.pingId === pingId) today.modelDraft = null;
  today.sending = "";
  forgetText(pingId);
  const row = knownItem(pingId) || item;
  today.sent.set(pingId, { at: Date.now(), mark: pingMark(row) });
  today.data = withoutSent(today.data);
  if (today.snapshotKey) rememberScreen(today.snapshotKey, today.data);
  say(`${item.name}: погоджено, піде ${warmupGoesOutText(reply)}. Наступний пінг — через 3 робочі дні.`);
  // Одразу наступна людина; якщо тим часом відкрили іншу — вона лишається.
  if (today.selected === pingId) openNext();
  else render();
  void settleSent();
}

/** Відкрити першу в черзі; у «Усіх розмовах» і в архіві — лише вибрати, картку відкриє повернення. */
function openNext() {
  const next = firstInQueue()?.pingId || "";
  switchTo(next);
  render();
  if (next && today.cardOpen && onPhone()) document.querySelector("#todayRoot .today-work")?.scrollIntoView({ block: "start" });
  if (next && inboxMode === "work" && today.blockFilter !== "archive") void loadDetail(next);
}

/** Пінг закривається, наступний ставиться — звірка на сервері; черга оновлюється, картка не чіпається. */
async function settleSent() {
  await api("/api/today/refresh", { method: "POST", body: "{}" }).catch(() => {});
  const scope = today.scope;
  const ask = today.listAsk = (today.listAsk || 0) + 1;
  try {
    const data = await api(`/api/today?scope=${scope}`);
    if (!showQueue(data, { ask, scope })) return;
    today.loadedAt = Date.now();
    today.error = "";
    if (today.snapshotKey) rememberScreen(today.snapshotKey, today.data);
  } catch (error) {
    if (error?.name === "AbortError" || scope !== today.scope) return;
    today.error = error.message || "Не вдалося завантажити пінги.";
  }
  // Черга була порожня, а після звірки хтось з'явився.
  if (!today.selected && firstInQueue()) return openNext();
  render();
}

/** «Скасувати» повідомлення, що ще чекає відправки (той самий маршрут, що в «Усіх розмовах»). */
async function cancelReply(replyId) {
  const item = openItem();
  if (!item || !replyId) return;
  try {
    await api("/api/warmup/inbox/reply/cancel", { method: "POST", body: JSON.stringify({ accountId: item.accountId, replyId }) });
    today.sent.delete(item.pingId);
    say(`${item.name}: скасовано — повідомлення не піде.`);
    await loadDetail(item.pingId);
  } catch (error) {
    if (error?.name !== "AbortError") say(`${item.name}: ${error.message || "не вдалося скасувати."}`, "is-error");
  }
  render();
}

async function movePing(when, call = false) {
  const item = openItem();
  if (!item) return;
  try {
    const result = await api("/api/today/ping", { method: "POST", body: JSON.stringify({ pingId: item.pingId, when, call }) });
    const name = item.name;
    await openToday({ keepSelection: true });
    say(`${name}: ${call ? "дзвінок" : "пінг"} на ${dayLabel(result.dueDay, today.data?.today)}.`);
    render();
  } catch (error) {
    if (error?.name !== "AbortError") say(`${item.name}: ${error.message || "не вдалося перенести."}`, "is-error");
    render();
  }
}

/* ── відкриті діалоги з 01.08 (етап 2/6) ───────────────────────────────── */

const STEP = { reply: "Відповісти", silent: "Нагадати", call: "Дзвінок" };
const PRIORITY_LABEL = { high: "високий", normal: "звичайний", low: "низький" };

async function loadImports() {
  try {
    today.imports = await api("/api/today/open-dialogs");
    today.importError = "";
    if (!today.importAssignee) today.importAssignee = today.imports.defaultAssignee || "";
    // Нові кандидати вибрані одразу; зняте людиною лишається знятим.
    for (const item of today.imports.items) if (!today.importEdits.has(item.contactId) && !today.importPick.has(`x:${item.contactId}`)) today.importPick.add(item.contactId);
  } catch (error) {
    if (error?.name !== "AbortError") today.importError = error.message || "Не вдалося прочитати відкриті діалоги.";
  }
  clearTimeout(today.importTimer);
  if (today.importOpen && today.imports?.job?.running) today.importTimer = setTimeout(() => void loadImports(), 3000);
  render();
}

function importValue(item, field) {
  return today.importEdits.get(item.contactId)?.[field] ?? item[field];
}

function importHtml() {
  const data = today.imports;
  if (today.importError) return `<p class="today-empty is-error">${escapeHtml(today.importError)}</p>`;
  if (!data) return `<p class="today-empty">Збираю відкриті діалоги з CRM…</p>`;
  const picked = data.items.filter((item) => today.importPick.has(item.contactId));
  const job = data.job;
  const ai = job?.running ? `AI думає: ${job.done} з ${job.total}…` : job ? `AI переглянув ${job.done}${job.failed ? `, без відповіді ${job.failed} — за правилом` : ""}` : "";
  return `
    <div class="today-import-bar">
      <p>${data.items.length ? `${data.items.length} відкритих діалогів без пінга. Дати розкладено до ${data.perDay} на робочий день, важливіші — раніше.` : "Відкритих діалогів без пінга немає."}</p>
      <div class="today-import-actions">
        <button type="button" data-today="import-ai" ${job?.running || !data.items.length ? "disabled" : ""}><i data-lucide="sparkles"></i><span>${job ? "Спитати AI ще раз" : "Спитати AI про кожного"}</span></button>
        ${ai ? `<span class="today-hint">${escapeHtml(ai)}</span>` : ""}
      </div>
    </div>
    ${data.items.length ? `<div class="today-import-accept">
      <label><span>Кому пінги</span><select data-today-import="assignee">
        <option value="">— оберіть —</option>
        ${(data.people || []).map((person) => `<option value="${escapeAttr(person.id)}"${person.id === today.importAssignee ? " selected" : ""}>${escapeHtml(person.email)}</option>`).join("")}
      </select></label>
      <button type="button" data-today="import-all">${picked.length === data.items.length ? "Зняти всі" : "Вибрати всі"}</button>
      <button type="button" class="primary-button" data-today="import-accept" ${!picked.length || !today.importAssignee || today.importBusy ? "disabled" : ""}><i data-lucide="check"></i><span>${today.importBusy ? "Ставлю пінги…" : `Прийняти вибрані (${picked.length})`}</span></button>
    </div>
    <div class="table-wrap today-import-table"><table>
      <thead><tr><th></th><th>Хто</th><th>Останній дотик</th><th>Крок</th><th>Дата</th><th>Чому</th></tr></thead>
      <tbody>${data.items.map((item) => {
        const last = item.timeline.at(-1);
        return `<tr data-key="import:${escapeAttr(item.contactId)}">
          <td><input type="checkbox" data-today-import="pick" data-id="${escapeAttr(item.contactId)}" ${today.importPick.has(item.contactId) ? "checked" : ""} aria-label="Вибрати"></td>
          <td><strong>${escapeHtml(item.name)}</strong><span>${escapeHtml([item.position, item.company].filter(Boolean).join(" · "))}</span><span class="pill tone-muted">${escapeHtml(item.status)}</span></td>
          <td><span>${escapeHtml(item.lastBy === "them" ? "Лід" : "Ми")} · ${escapeHtml(item.lastAt ? new Date(item.lastAt).toLocaleDateString("uk-UA") : "")}</span><span class="today-import-snippet">${escapeHtml(String(last?.text || "").replace(/^LinkedIn · [^\n]*\n/, "").slice(0, 160))}</span></td>
          <td><select data-today-import="reason" data-id="${escapeAttr(item.contactId)}">${Object.entries(STEP).map(([value, label]) => `<option value="${value}"${importValue(item, "reason") === value ? " selected" : ""}>${label}</option>`).join("")}</select></td>
          <td><input type="date" data-today-import="due" data-id="${escapeAttr(item.contactId)}" value="${escapeAttr(importValue(item, "due"))}"></td>
          <td><span>${escapeHtml(item.why || "")}</span><span class="today-hint">${item.by === "ai" ? "AI" : "правило"} · пріоритет ${escapeHtml(PRIORITY_LABEL[item.priority] || item.priority)}</span></td>
        </tr>`;
      }).join("")}</tbody>
    </table></div>` : ""}`;
}

async function acceptImports() {
  const data = today.imports;
  const items = data.items.filter((item) => today.importPick.has(item.contactId)).map((item) => ({
    contactId: item.contactId, reason: importValue(item, "reason"), due: importValue(item, "due"), why: item.why, priority: item.priority
  }));
  today.importBusy = true;
  render();
  try {
    const result = await api("/api/today/open-dialogs/accept", { method: "POST", body: JSON.stringify({ items, assignee: today.importAssignee }) });
    say(`Пінги поставлено: ${result.created}${result.skipped ? `, пропущено (уже мали пінг): ${result.skipped}` : ""}.`);
    today.importEdits.clear();
    await loadImports();
    await openToday({ keepSelection: true });
  } catch (error) {
    if (error?.name !== "AbortError") say(error.message || "Не вдалося поставити пінги.", "is-error");
  } finally {
    today.importBusy = false;
    render();
  }
}

/* ── малювання ──────────────────────────────────────────────────────────── */

// Розвантаження (аудит 16.10, D1): лідген під кожним пінгом — лише коли в списку їх кілька, і коротко.
const shortName = (email) => String(email || "").split("@")[0];
function mixedAssignees() {
  return new Set(allItems().map((item) => item.assignee).filter(Boolean)).size > 1;
}

/** Рядок черги — той самий, що в «Усіх розмовах» (warmup-thread): ім'я, дата, посада, прев'ю. */
function queueItem(item) {
  const mine = item.preview?.body && item.preview.direction !== "in";
  const preview = item.preview?.body || item.reasonTitle;
  const active = item.pingId === today.selected;
  return `<button type="button" data-key="ping:${escapeAttr(item.pingId)}" class="warmup-thread today-item${item.block === "replies" ? " is-unread" : ""}${active ? " is-open active" : ""}" data-today="select" data-id="${escapeAttr(item.pingId)}"${active ? ' aria-current="true"' : ""}>
    <span class="warmup-thread-mark" aria-hidden="true"></span>
    <span class="warmup-thread-main">
      <span class="warmup-thread-top"><strong>${escapeHtml(item.name)}</strong><span class="today-due">${escapeHtml(dayLabel(item.dueDay, today.data.today))}</span></span>
      ${item.position || item.company ? `<span class="warmup-thread-headline">${escapeHtml([item.position, item.company].filter(Boolean).join(" · "))}</span>` : ""}
      <span class="warmup-thread-preview">${mine ? '<span class="warmup-thread-from">Ви:</span> ' : ""}${escapeHtml(String(preview).slice(0, 150))}</span>
      ${!today.account && item.accountName ? `<span class="warmup-thread-account">${escapeHtml(item.accountName)}${today.scope === "all" && item.assignee && mixedAssignees() ? ` · ${escapeHtml(shortName(item.assignee))}` : ""}</span>` : ""}
    </span>
  </button>`;
}

/** Акаунт і пошук (19.10, В1): що з черги лишається видно. */
function visible(items) {
  const terms = today.search.toLowerCase().split(/\s+/).filter(Boolean);
  return items.filter((item) => (!today.account || item.accountId === today.account)
    && terms.every((term) => [item.name, item.position, item.company, item.preview?.body, item.accountName].join(" ").toLowerCase().includes(term)));
}

/** Список вибраного фільтра до акаунта й пошуку. З нього ж рахуються числа біля акаунтів. */
function filterItems() {
  if (today.blockFilter === "silent") return silentItems();
  if (today.blockFilter === "backlog") return backlogItems();
  return today.blockFilter ? today.data?.blocks?.[today.blockFilter] || [] : allItems();
}

/**
 * Кнопки акаунтів: «Усі акаунти» і кожен акаунт з числом людей у вибраному фільтрі (таск 0376e817, Марко 28.12:
 * біля акаунта стояло 2, а під «На сьогодні» було порожньо). Акаунт без людей у цьому фільтрі лишається з нулем,
 * і порядок кнопок від фільтра не залежить: вони не стрибають.
 */
function accountChipsHtml() {
  const shown = filterItems();
  const counts = new Map();
  const add = (items, field) => {
    for (const item of items) {
      if (!item.accountId) continue;
      if (!counts.has(item.accountId)) counts.set(item.accountId, { name: item.accountName || "акаунт", total: 0, count: 0, elsewhere: 0 });
      counts.get(item.accountId)[field] += 1;
    }
  };
  add(allItems(), "total");
  add(shown, "count");
  // Люди акаунта вже лише в «Без відповіді» чи «Далі за планом»: кнопка лишається, інакше не видно, чим обмежено список.
  add([...(today.data?.later || []), ...(today.data?.unlinked || [])], "elsewhere");
  if (today.account && !counts.has(today.account)) counts.set(today.account, { name: "Вибраний акаунт", total: 0, count: 0 });
  if (counts.size < 2 && !today.account) return "";
  const chip = (id, name, count) => `<button class="inbox-chip${today.account === id ? " is-active" : ""}" type="button" data-today="account" data-account="${escapeAttr(id)}" aria-pressed="${today.account === id}"><span class="inbox-chip-name">${escapeHtml(name)}</span><span class="inbox-chip-count">${count}</span></button>`;
  return `<div class="inbox-accounts today-accounts">${chip("", "Усі акаунти", shown.length)}${[...counts.entries()].sort((a, b) => b[1].total - a[1].total).map(([id, entry]) => chip(id, entry.name, entry.count)).join("")}</div>`;
}

/**
 * Порожній список. Порожньо через акаунт чи пошук: кажемо, у якому фільтрі ці люди є і скільки, і ведемо туди
 * одним кліком. Черга не прочиталась: так і кажемо, бо «нікого» тоді неправда. Решта: `plain`.
 */
function emptyHtml(plain) {
  if (today.error) return `<p class="today-empty is-error">Черга не прочиталась, тому невідомо, чи є тут люди.</p>`;
  if (!narrowed()) return plain;
  const titles = Object.fromEntries([["", "До роботи"], ...BLOCKS, ["silent", "Без відповіді"], ["backlog", "Бекліг"]]);
  const found = (keys) => keys.filter((key) => key !== today.blockFilter)
    .map((key) => [key, visible(key === "silent" ? silentItems() : today.data.blocks[key] || []).length]).filter(([, count]) => count);
  // «Без відповіді» повторює людей з інших фільтрів, тож її називаємо, лише коли більше ніде нікого.
  const blocks = found(BLOCKS.map(([key]) => key));
  const elsewhere = blocks.length ? blocks : found(["silent"]);
  // Далі за планом і без контакту CRM стоять під «До роботи»: з іншого фільтра ведемо туди, у самому «До роботи» вони нижче.
  const under = elsewhere.length ? 0 : visible(laterItems()).length + visibleUnlinked().length;
  if (under && today.blockFilter) elsewhere.push(["", under]);
  if (!elsewhere.length && !under && !allItems().length) return plain;
  const who = !today.account ? "За цим пошуком" : today.search.trim() ? "За цим пошуком у цього акаунта" : "У цього акаунта";
  return `<p class="today-empty">${who} у фільтрі «${escapeHtml(titles[today.blockFilter])}» нікого. ${elsewhere.length
    ? `<span class="today-empty-where">Є тут: ${elsewhere.map(([key, count]) => `<button type="button" data-today="block" data-block="${key}">${escapeHtml(titles[key])}: ${count}</button>`).join("")}</span>`
    : under ? "Є нижче, з пізнішою датою або без контакту CRM."
    : `<button type="button" data-today="clear-filter">Показати всіх</button>`}</p>`;
}

/** Список звужено акаунтом чи пошуком. */
const narrowed = () => Boolean(today.search.trim() || today.account);

/** «Далі за планом» вибраного акаунта. */
const laterItems = () => (today.data?.later || []).filter((item) => !today.account || item.accountId === today.account);

function queueHtml() {
  const data = today.data;
  if (today.blockFilter === "backlog") return backlogHtml();
  if (today.blockFilter === "silent") {
    const items = visible(silentItems());
    return items.length
      ? `<section class="today-block today-block-silent" data-key="block:silent"><h3 title="${escapeAttr(FILTER_TEXT.silent[1])}">Без відповіді</h3>${items.map(queueItem).join("")}</section>`
      : emptyHtml(`<p class="today-empty">Тих, хто мовчить після нашого повідомлення, зараз немає.</p>`);
  }
  const blocks = BLOCKS.map(([key, title, hint]) => {
    const items = visible(data.blocks[key] || []);
    if (!items.length || (today.blockFilter && today.blockFilter !== key)) return "";
    return `<section class="today-block today-block-${key}" data-key="block:${key}">
      <h3 title="${escapeAttr(hint)}">${escapeHtml(title)}${data.blocks && Object.values(data.blocks).filter((list) => list.length).length > 1 ? "" : ` <span class="today-count">${items.length}</span>`}</h3>
      ${items.map(queueItem).join("")}
    </section>`;
  }).join("");
  const laterList = laterItems();
  const later = laterList.length && !today.blockFilter
    ? `<details class="today-later"${openMark("later")}><summary>Далі за планом <span class="today-count">${laterList.length}</span></summary>
        ${laterList.map((item) => `<div class="today-later-row"><span>${escapeHtml(item.name)}</span><span>${escapeHtml(item.reasonTitle)} · ${escapeHtml(dayLabel(item.dueDay, data.today))}</span></div>`).join("")}
      </details>`
    : "";
  const unlinked = unlinkedHtml();
  // Відкрита людина, якої вже немає в черзі (після дії чи перезавантаження), видна вгорі — не «зникає».
  const person = openItem();
  const listed = !person || [...allItems(), ...silentItems()].some((item) => item.pingId === person.pingId);
  const pinned = listed ? "" : `<section class="today-block today-block-open" data-key="block:open"><h3 title="Ця людина вже не в черзі на сьогодні: з нею вже попрацювали">Відкрита зараз</h3>${queueItem(person)}</section>`;
  // Ні «Відкрита зараз», ні «Далі за планом» не пояснюють, чому за акаунтом чи пошуком порожньо: кажемо, де люди.
  if (blocks || later || unlinked || pinned) return `${pinned}${blocks || !narrowed() ? "" : emptyHtml("")}${blocks}${later}${unlinked}`;
  // Адмін у «Мої» з порожнім списком — пінги команди лежать в «Усі» (аудит 16.10, P2).
  if (data.canSeeAll && today.scope === "mine") {
    return emptyHtml(`<p class="today-empty">Ваших пінгів сьогодні немає. Пінги лідгенів — у «Усі». <button type="button" data-today="scope" data-scope="all">Показати пінги команди</button></p>`);
  }
  return emptyHtml(`<p class="today-empty">Сьогодні все розібрано.</p>`);
}

/* ── розмови без контакту CRM (таск bed7dfa3, аудит А6) ─────────────────────
   Лід написав останнім, а людини немає в CRM: пінг живе на контакті, тож такої розмови в
   черзі не було зовсім. Тут вона стоїть окремим блоком; «Прив'язати» шукає чи створює
   контакт, і розмова одразу стає у «Відповіді» звичайним пінгом. Це стосується відповідей за останні
   14 днів (WINDOW_DAYS у triage/pings.mjs): на старішу пінг не ставиться (рішення Марка 04.12). */

const UNLINKED_FRESH_DAYS = 30;
const unlinkedKey = (row) => `${row.accountId}|${row.threadKey}`;

function visibleUnlinked() {
  const terms = today.search.toLowerCase().split(/\s+/).filter(Boolean);
  return (today.data?.unlinked || []).filter((row) => (!today.account || row.accountId === today.account)
    && terms.every((term) => [row.name, row.headline, row.preview, row.accountName].join(" ").toLowerCase().includes(term)));
}

function unlinkedRowHtml(row) {
  const key = unlinkedKey(row);
  const mine = today.tie.key === key;
  const when = row.lastAt ? new Date(row.lastAt).toLocaleDateString("uk-UA", { day: "2-digit", month: "2-digit", year: "2-digit" }) : "";
  const ids = `data-account="${escapeAttr(row.accountId)}" data-thread="${escapeAttr(row.threadKey)}"`;
  return `<div class="today-unlinked-row" data-key="unlinked:${escapeAttr(key)}">
    <div class="today-unlinked-who">
      <span class="today-unlinked-top"><strong>${escapeHtml(row.name || "Без імені")}</strong><span>${escapeHtml(when)}</span></span>
      ${row.headline ? `<span class="today-unlinked-headline">${escapeHtml(row.headline)}</span>` : ""}
      <span class="today-unlinked-preview">${escapeHtml(row.preview)}</span>
      ${!today.account && row.accountName ? `<span class="warmup-thread-account">${escapeHtml(row.accountName)}</span>` : ""}
    </div>
    <div class="today-unlinked-acts">
      <button type="button" class="text-button" data-today="unlinked-open" ${ids}>Розмова</button>
      <button type="button" data-today="unlinked-tie" ${ids} data-profile="${row.hasProfile ? "1" : ""}" ${mine && today.tie.busy ? "disabled" : ""} title="${row.hasProfile ? "Знайти цю людину в CRM за її профілем LinkedIn або створити контакт" : "Потрібне посилання на профіль LinkedIn цієї людини"}">${mine && today.tie.busy ? "Прив'язую…" : row.hasProfile ? "Додати в CRM" : "Прив'язати"}</button>
    </div>
    ${mine && today.tie.ask ? `<form class="today-unlinked-form" data-today-tie ${ids}>
      <input type="url" data-today-tie-link value="${escapeAttr(today.tie.link)}" placeholder="https://www.linkedin.com/in/…" aria-label="Посилання на профіль LinkedIn цієї людини" required />
      <button type="submit" class="primary-button" ${today.tie.busy ? "disabled" : ""}>Прив'язати</button>
    </form>` : ""}
    ${mine && today.tie.error ? `<p class="today-unlinked-error">${escapeHtml(today.tie.error)}</p>` : ""}
  </div>`;
}

function unlinkedHtml() {
  if (today.blockFilter) return "";
  const rows = visibleUnlinked();
  if (!rows.length) return "";
  const freshAfter = Date.now() - UNLINKED_FRESH_DAYS * 86400000;
  const fresh = rows.filter((row) => Date.parse(row.lastAt || "") >= freshAfter);
  const old = rows.filter((row) => !fresh.includes(row));
  const body = today.unlinkedOpen
    ? `<p class="today-unlinked-note">Лід написав останнім, але людини немає в CRM, тому нагадування тут не ставиться. Прив'яжіть контакт: розмова, де лід писав за останні 14 днів, стане у «Відповіді». На старішу нагадування не ставиться, відповідайте з самої розмови.</p>
      ${fresh.map(unlinkedRowHtml).join("")}
      ${old.length && !today.unlinkedOld
        ? `<button type="button" class="text-button today-unlinked-more" data-today="unlinked-old">Показати старіші за ${UNLINKED_FRESH_DAYS} днів (${old.length})</button>`
        : old.map(unlinkedRowHtml).join("")}`
    : "";
  return `<section class="today-unlinked">
    <button type="button" class="today-unlinked-head" data-today="unlinked-toggle" aria-expanded="${today.unlinkedOpen}">Без контакту CRM <span class="today-count">${rows.length}</span></button>
    ${body}
  </section>`;
}

async function tieUnlinked(accountId, threadKey, link = "") {
  const key = `${accountId}|${threadKey}`;
  today.tie = { key, link, ask: Boolean(link) || today.tie.ask, busy: true, error: "" };
  render();
  try {
    await api("/api/today/tie", { method: "POST", body: JSON.stringify({ accountId, threadKey, link }) });
    today.tie = { key: "", link: "", ask: false, busy: false, error: "" };
    // Розмова тепер має контакт: черга перечитується, і вона стоїть у «Відповідях».
    await openToday({ keepSelection: true });
  } catch (error) {
    if (error?.name === "AbortError") return;
    today.tie = { key, link, ask: true, busy: false, error: error.message || "Не вдалося прив'язати контакт." };
    render();
  }
}

/** Уся розмова тими самими бульбашками, що в «Усіх розмовах» (19.10, В1). */
function messagesHtml(messages, name, accountName, pingId) {
  if (!messages.length) return "";
  return `<ol class="warmup-messages today-thread" data-key="thread:${escapeAttr(pingId)}">${messages.map((message) => warmupMessageHtml(message, name, accountName || "Ми")).join("")}</ol>`;
}

/* ── лід без кампанії (таск 207ffbc1, Марко 20.10, К1) ─────────────────────
   Лід, якого взяли прямо з LinkedIn повз базу, кампанії не має. Перед відповіддю його
   обов'язково відносять до кампанії (людина додається в папку CRM кампанії) — або
   позначають «Не лід». Кампанії на паузі теж у списку: людина в них уже віднесена. */

function needsCampaign(detail = openDetail()) {
  return Boolean(detail && !detail.campaignAny && (detail.campaigns || []).length && detail.item?.contactId && !skipActive(detail.campaignSkippedUntil));
}

/* ── Кампанія: створити з картки або пропустити на 3 дні (Марко 22.10, таск a0c0820f) ── */

const skipActive = (until) => Boolean(until && Date.parse(until) > Date.now());
const skipDate = (until) => new Date(until).toLocaleDateString("uk-UA", { day: "2-digit", month: "2-digit" });

/** Блок «Кампанія» без кампанії: обрати, створити, пропустити — і що з пропуском зараз. */
function campaignChoiceHtml({ campaigns, skippedUntil, attr, busy, picked = "" }) {
  const active = skipActive(skippedUntil);
  const note = active
    ? `<p class="today-side-text is-muted">Пропущено до ${escapeHtml(skipDate(skippedUntil))} — тоді нагадаю обрати.</p>`
    : skippedUntil ? `<p class="today-side-text today-side-remind">Нагадування: кампанію пропускали до ${escapeHtml(skipDate(skippedUntil))}. Оберіть, створіть або пропустіть ще раз.</p>` : "";
  const pick = campaigns.length ? `<select id="${attr === "side" ? "inboxSideCampaign" : "todayCampaignPick"}" aria-label="Кампанія" title="AI писатиме за продуктом і сценарієм кампанії, нагадування підуть за її кроками">
        <option value="">— обрати —</option>
        ${campaigns.map((entry) => `<option value="${escapeAttr(entry.id)}"${String(entry.id) === String(picked) ? " selected" : ""}>${escapeHtml(entry.name || "без назви")}${entry.state === "paused" ? " (на паузі)" : ""}</option>`).join("")}
      </select>` : "";
  const act = (value) => (attr === "side" ? `data-side="${value}"` : `data-today="${value}"`);
  return `${note}${pick}
      <div class="today-side-row">
        ${campaigns.length ? `<button type="button" class="primary-button" ${act(attr === "side" ? "campaign" : "campaign-assign")} ${busy ? "disabled" : ""}>Віднести</button>` : ""}
        <button type="button" ${act("campaign-create")} title="Нова кампанія; після збереження — назад до цієї людини, її буде віднесено до кампанії"><i data-lucide="plus"></i><span>Створити</span></button>
      </div>
      <div class="today-side-row">
        ${active ? "" : `<button type="button" class="text-button" ${act("campaign-skip")} title="Відповісти без кампанії; через 3 дні картка знову попросить обрати">Пропустити на 3 дні</button>`}
        <button type="button" class="text-button" ${act("not-lead")} title="Знайомий, рекрутер, не наш ICP — статус «Не ICP», пінги закриються">Не лід</button>
      </div>`;
}

/** AI лише пропонує «Кваліфікований» (Марко 23.10, таск e06c67c1): ставить статус сам лідген, кнопкою. */
function qualifiedHintHtml(aiLabel, status, attr) {
  if (aiLabel?.label !== "qualified" || status === "qualified") return "";
  const act = attr === "side" ? 'data-side="set-qualified"' : 'data-today="set-qualified"';
  return `<p class="today-side-suggest"><i data-lucide="sparkles"></i><span>AI: схоже на кваліфікованого — відповів на кілька запитань, час дзвінка ще не погоджено. Статус ставиш ти.</span></p>
    <button type="button" class="today-side-wide" ${act} title="Поставити статус «Кваліфікований» у CRM">Поставити «Кваліфікований»</button>`;
}

/* ── Переклад чернетки українською (Марко 22.10, таск 532076ec) ─────────────────────────
   Компактно: до двох рядків під полем, своя прокрутка; поле на цей час нижче, тож розмова не
   зменшується. Лише прочитати. */

function translationHtml() {
  const tr = today.translation;
  if (!tr.open) return "";
  const stale = tr.for && tr.for !== today.text.trim();
  const body = tr.loading ? "Перекладаю…" : tr.error ? tr.error : tr.text;
  return `<div class="today-translation${tr.error ? " is-error" : ""}" role="note" aria-live="polite">
    <span class="today-translation-tag">UA</span>
    <p>${escapeHtml(body)}</p>
    ${stale && !tr.loading ? `<button type="button" class="text-button" data-today="translate-refresh" title="Текст змінено — перекласти ще раз">Оновити</button>` : ""}
  </div>`;
}

async function translateDraft() {
  const source = today.text.trim();
  const tr = today.translation;
  if (!source) return;
  if (tr.for === source && tr.text && !tr.error) return render();
  Object.assign(tr, { loading: true, error: "", for: source });
  render();
  try {
    const { text } = await api("/api/today/translate", { method: "POST", body: JSON.stringify({ text: source }) });
    if (tr.for === source) tr.text = text;
  } catch (error) {
    if (error?.name !== "AbortError" && tr.for === source) tr.error = error.message || "Не вдалося перекласти.";
  } finally {
    if (tr.for === source) tr.loading = false;
    render();
  }
}

/** З картки «До роботи» у форму нової кампанії — і назад до цього ж пінга. */
function createCampaignFromWork() {
  const item = openItem();
  if (!item?.contactId) return;
  const pingId = item.pingId;
  createCampaignFor({
    name: item.name,
    contactId: item.contactId,
    back: (campaign) => {
      setInboxMode("work");
      switchTo(pingId);
      today.cardOpen = true;
      if (campaign) say(campaign.assignError ? `Кампанію «${campaign.name}» створено, але: ${campaign.assignError}` : `${item.name}: тепер у новій кампанії «${campaign.name}».`, campaign.assignError ? "is-warn" : "");
      document.querySelector('.nav-item[data-view="inbox"]')?.click();
      void openToday({ keepSelection: true }).then(() => loadDetail(pingId)).then(() => { if (campaign && !campaign.assignError) void writeDraft(true, pingId); });
    }
  });
}

async function skipCampaignForWork() {
  const item = openItem();
  if (!item?.contactId) return;
  try {
    const { until } = await api("/api/lead-campaigns/skip", { method: "POST", body: JSON.stringify({ contactId: item.contactId }) });
    say(`${item.name}: кампанію пропущено до ${skipDate(until)} — можна відповідати.`);
    await loadDetail(item.pingId);
  } catch (error) {
    if (error?.name !== "AbortError") { say(`${item.name}: ${error.message || "не вдалося пропустити."}`, "is-error"); render(); }
  }
}

function canSend() {
  // Кампанія не обов'язкова (Марко 17.12, таск 0559f441): поки кампанії сирі, їх обирали навмання.
  return !today.sending && Boolean(today.text.trim());
}

async function assignCampaign() {
  const item = openItem();
  const campaignId = document.getElementById("todayCampaignPick")?.value || "";
  if (!item?.contactId) return;
  if (!campaignId) { say("Оберіть кампанію зі списку.", "is-error"); return render(); }
  today.assigning = true;
  render();
  try {
    const { campaign } = await api("/api/lead-campaigns/assign", { method: "POST", body: JSON.stringify({ contactId: item.contactId, campaignId }) });
    // Кампанію людини сервер бачить після звірки; потім — чернетка під її продукт і сценарій.
    await api("/api/today/refresh", { method: "POST", body: "{}" }).catch(() => {});
    say(`${item.name}: тепер у кампанії «${campaign.name}». Чернетку переписую під неї.`);
    forgetText(item.pingId);
    await loadDetail(item.pingId);
    void writeDraft(true, item.pingId);
  } catch (error) {
    if (error?.name !== "AbortError") say(`${item.name}: ${error.message || "не вдалося віднести до кампанії."}`, "is-error");
  } finally {
    today.assigning = false;
    render();
  }
}

/** Що стоїть у черзі на відправку — як в «Усіх розмовах», зі «Скасувати». */
function pendingHtml(detail) {
  const waiting = (detail.pending || []).filter((entry) => entry.state === "waiting");
  if (!waiting.length) return "";
  const who = detail.item.accountName || "акаунт";
  return `<ol class="warmup-messages warmup-outbox">${waiting.map((entry) => `<li class="warmup-message is-out is-reply is-reply-waiting">
      <div class="warmup-message-head"><strong>${escapeHtml(who)}</strong><span class="warmup-reply-state">чекає відправки${entry.queue ? ` · ${escapeHtml(warmupQueueText(entry.queue))}` : ""}</span></div>
      <div class="warmup-message-body">${escapeHtml(entry.body || "")}</div>
      <p class="warmup-reply-note">Піде з акаунта ${escapeHtml(who)} ${entry.queue ? "по черзі" : "у найближчу сесію"}. До того її можна скасувати.${warmupQueueLate(entry.queue)}</p>
      <div class="warmup-reply-actions"><button class="text-button" type="button" data-today="cancel-reply" data-reply="${escapeAttr(entry.id)}"><i data-lucide="x"></i><span>Скасувати</span></button></div>
    </li>`).join("")}</ol>`;
}

/** Шапка картки: з розмови або, поки вона читається, з рядка списку. */
function headHtml(item) {
  return `<div class="warmup-thread-head today-work-head">
      <div class="warmup-thread-head-who">
        <strong>${escapeHtml(item?.name || "—")}</strong>
        ${item?.position || item?.company ? `<span class="warmup-subtle">${escapeHtml([item.position, item.company].filter(Boolean).join(" · "))}</span>` : ""}
      </div>
      ${item ? `<div class="warmup-thread-head-meta">
        <span class="warmup-identity" title="Акаунт LinkedIn, з якого йде розмова"><i data-lucide="badge-check"></i><span>${item.accountName ? `через ${escapeHtml(item.accountName)}` : "LinkedIn"}</span></span>
        ${item.campaign ? `<span class="warmup-subtle">${escapeHtml(item.campaign.name || "кампанія без назви")}</span>` : ""}
        ${item.assignee && today.scope === "all" && mixedAssignees() ? `<span class="warmup-subtle">${escapeHtml(shortName(item.assignee))}</span>` : ""}
        <span class="pill today-reason today-reason-${escapeAttr(item.block)}">${escapeHtml(item.reasonTitle)} · ${escapeHtml(dayLabel(item.dueDay, today.data?.today))}</span>
      </div>` : ""}
    </div>`;
}

const noticeHtml = (extra = "") => (today.notice ? `<p class="today-notice ${today.tone}${extra}" role="status">${escapeHtml(today.notice)}</p>` : "");
/** Телефон: список і картка по черзі, звідси — назад до списку (на широкому екрані кнопки не видно). */
// Поле в каркасі й у готовій картці — той самий вузол: розмова його відкриває, а не ставить нове.
const TEXT_ID = "todayText";
const BACK_HTML = `<button type="button" class="text-button today-back" data-today="back"><i data-lucide="arrow-left"></i><span>Назад до списку</span></button>`;

/** Каркас людини, яку щойно вибрали: хто це — уже з рядка, розмова й текст — коли прийдуть. */
function openingHtml(pingId) {
  const item = knownItem(pingId);
  const id = escapeAttr(pingId);
  const empty = `<p class="today-side-text is-muted">—</p>`;
  const writes = !item || ["thread", "first"].includes(item.channel);
  // data-screen-pending: минулий вигляд екрана (app/boot-preview.js) стоїть, доки тут не буде самої розмови.
  // На телефоні, де видно лише список, схованої картки не чекаємо.
  return `<div class="today-main" data-key="main:${id}"${today.detailError || (onPhone() && !today.cardOpen) ? "" : " data-screen-pending"}>
    ${BACK_HTML}
    ${headHtml(item)}
    ${today.detailError
      ? `<p class="today-empty is-error" role="alert">${escapeHtml(today.detailError)} <button type="button" data-today="detail-retry">Спробувати ще раз</button></p>`
      : `<ol class="warmup-messages today-thread" data-key="thread:${id}"><li class="today-empty">Відкриваю розмову…</li></ol>`}
    ${noticeHtml()}
    ${writes && !today.detailError ? `<div class="today-draft">
        <div class="today-draft-head"><span>Повідомлення</span></div>
        <textarea id="${TEXT_ID}" rows="6" data-ping="${id}" placeholder="Відкриваю розмову…" disabled></textarea>
        <div class="today-actions"><button type="button" class="primary-button" data-today="send" data-ping="${id}" disabled><i data-lucide="send"></i><span>Погодити й надіслати</span></button></div>
      </div>` : ""}
    </div>
    <aside class="today-side" data-key="side:${id}" aria-label="Дії з лідом">${["Статус у CRM", "Наступний пінг", "Кампанія", "Посилання"].map((title) => sideBox(title, empty)).join("")}</aside>`;
}

function workHtml() {
  if (!today.selected) {
    return today.loading && !today.loadedAt ? `<p class="today-empty" data-screen-pending>Відкриваю…</p>` : `<p class="today-empty">Оберіть пінг ліворуч.</p>`;
  }
  // Картка завжди про вибрану людину: розмова попередньої під новим вибором не показується.
  const detail = openDetail();
  if (!detail) return openingHtml(today.selected);
  const item = detail.item;
  const id = escapeAttr(item.pingId);
  const kind = item.channel === "first" ? "first" : detail.messages.at(-1)?.direction === "in" ? "reply" : "follow-up";
  const canWrite = item.channel === "thread" || item.channel === "first";
  const writing = today.draftLoading === item.pingId;
  const sending = today.sending === item.pingId;
  return `<div class="today-main" data-key="main:${id}">
    ${BACK_HTML}
    ${headHtml(item)}
    ${item.reassigned ? `<p class="today-note today-note-moved">Перепризначено з ${escapeHtml(item.reassigned.from)} на ${escapeHtml(item.reassigned.to)} (${escapeHtml(new Date(item.reassigned.at).toLocaleDateString("uk-UA"))}): старий акаунт заблоковано${item.channel === "moved" ? `; запит у друзі піде з ${escapeHtml(item.reassigned.to)}, і коли прийме — тут буде «Перше повідомлення»` : ""}.</p>` : ""}
    ${item.channel === "first" ? `<p class="today-note">Прийняв запит${detail.acceptedAt ? ` ${escapeHtml(new Date(detail.acceptedAt).toLocaleDateString("uk-UA"))}` : ""} — розмови ще немає, це перше повідомлення.</p>` : ""}
    ${messagesHtml(detail.messages, item.name, item.accountName, item.pingId)}
    ${pendingHtml(detail)}
    ${today.detailError ? `<p class="today-notice is-error" role="alert">Розмова не оновилась: ${escapeHtml(today.detailError)} <button type="button" class="text-button" data-today="detail-retry">Спробувати ще раз</button></p>` : ""}
    ${noticeHtml()}
    ${canWrite ? `
      <div class="today-draft">
        <div class="today-draft-head">
          <span>${DRAFT_LABEL[kind]} — AI написав, можна правити</span>
          <span class="today-draft-tools">
            <button type="button" data-today="rewrite" ${writing || sending ? "disabled" : ""} title="Попросити AI написати інакше"><i data-lucide="refresh-cw"></i><span>${writing ? "Пишу…" : "Переписати AI"}</span></button>
            <button type="button" data-today="own-text" ${today.text && !sending ? "" : "disabled"} title="Стерти чернетку й написати свій текст"><i data-lucide="eraser"></i><span>Напишу сам</span></button>
            <button type="button" class="${today.translation.open ? "active" : ""}" data-today="translate" aria-pressed="${today.translation.open}" ${today.text.trim() ? "" : "disabled"} title="Переклад українською — лише щоб прочитати; надсилається текст як є"><i data-lucide="languages"></i><span>Переклад</span></button>
          </span>
        </div>
        ${today.draftNote ? `<p class="today-draft-note">${escapeHtml(today.draftNote)}</p>` : ""}
        ${needsCampaign(detail) ? `<p class="today-draft-note">Кампанію можна обрати праворуч, але не обов'язково: без неї чернетка бере типові налаштування продукту.</p>` : ""}
        ${kind !== "first" || writing || today.modelDraft?.pingId !== item.pingId ? "" : olderText(item.pingId)
          ? `<p class="today-draft-note">У полі ваш попередній текст, а AI відтоді написав нову чернетку. <button type="button" class="text-button" data-today="take-draft">Взяти нову замість нього</button></p>`
          : frameUsedHtml(today.modelDraft.frame)}
        <textarea id="${TEXT_ID}" rows="6" data-ping="${id}" placeholder="${writing ? "Модель пише чернетку…" : "Текст повідомлення"}"${sending ? " readonly" : ""}>${escapeHtml(today.text)}</textarea>
        ${translationHtml()}
        <div class="today-actions">
          <button type="button" class="primary-button" data-today="send" data-ping="${id}" title="Піде з цього акаунта в найближчу сесію. Наступний пінг — через 3 робочі дні." ${canSend() ? "" : "disabled"}><i data-lucide="send"></i><span>${sending ? "Ставлю в чергу…" : "Погодити й надіслати"}</span></button>
          ${kind === "reply" && item.contactId ? notLeadMenuHtml("not-lead-basis") : ""}
        </div>
      </div>` : item.channel === "moved" ? "" : `<p class="today-note">Переписки з цим контактом тут немає — відкрийте його в CRM або перенесіть пінг.</p>`}
    </div>
    ${sideHtml(item, detail)}`;
}

/* ── колонка дій (Марко 22.10, таск 4c945837: «так виглядає більш компактно») ──────────
   Статус у CRM, наступний пінг, кампанія, посилання — праворуч від розмови, завжди на виду:
   Богдан не бачив статусу й перенесення під полем відповіді і йшов ставити їх у CRM. */

function sideBox(title, body, key = "") {
  return body ? `<section class="today-side-box"${key ? ` data-key="${escapeAttr(`${title}:${key}`)}"` : ""}><h4>${escapeHtml(title)}</h4>${body}</section>` : "";
}

function sideHtml(item, detail) {
  const linkedin = warmupProfileUrl(detail.participant?.slug);
  const campaignName = item.campaign?.name || detail.campaignAny?.name || "";
  const campaign = campaignName
    ? `<p class="today-side-text">${escapeHtml(campaignName)}</p>`
    : campaignChoiceHtml({ campaigns: detail.campaigns || [], skippedUntil: detail.campaignSkippedUntil, attr: "today", busy: today.assigning, picked: today.campaignPick.pingId === item.pingId ? today.campaignPick.id : "" });
  const ping = item.pingId ? `
      <div class="today-side-row">
        <button type="button" data-today="move" data-when="+1" title="На завтра (робочий день)">+1</button>
        <button type="button" data-today="move" data-when="+3" title="Через 3 робочі дні">+3</button>
        <button type="button" data-today="move" data-when="+7" title="Через тиждень">+7</button>
        <input type="date" id="todayMoveDate" aria-label="Перенести на дату" title="Вибір дати одразу переносить пінг" min="${escapeAttr(today.data?.today || "")}" />
      </div>
      <button type="button" class="today-side-wide ${today.callMode ? "active" : ""}" data-today="call" aria-pressed="${Boolean(today.callMode)}" title="Дзвінок: натисніть і оберіть дату"><i data-lucide="phone"></i><span>${today.callMode ? "Дзвінок — оберіть дату" : "Дзвінок"}</span></button>
      ${item.contactId ? `<button type="button" class="today-side-wide today-later-button" data-today="bad-timing" title="Статус «Невдалий час»: пінги закриються, через місяць прийде пінг «Повернутись»">Невдалий час · через місяць</button>` : ""}` : "";
  const links = [
    linkedin ? `<a href="${escapeAttr(linkedin)}" target="_blank" rel="noreferrer noopener">LinkedIn <i data-lucide="arrow-up-right"></i></a>` : "",
    item.crmUrl ? `<a href="${escapeAttr(item.crmUrl)}" target="_blank" rel="noreferrer noopener" title="Контакт у CRM — нова вкладка">CRM <i data-lucide="arrow-up-right"></i></a>` : "",
    item.contactId ? `<button type="button" class="text-button" data-today="contact" title="Картка людини в «Контактах» порталу">Картка контакту</button>` : ""
  ].filter(Boolean).join("");
  return `<aside class="today-side" data-key="side:${escapeAttr(item.pingId)}" aria-label="Дії з лідом">
    ${sideBox("Статус у CRM", `${statusHtml(item)}${qualifiedHintHtml(detail.aiLabel, item.status, "today")}`)}
    ${sideBox("Наступний пінг", ping)}
    ${sideBox("Кампанія", item.contactId ? campaign : "")}
    ${sideBox("Посилання", links ? `<div class="today-side-links">${links}</div>` : "")}
  </aside>`;
}

/** Статус і причина виходу — ті самі, що в CRM, і записуються в CRM (етап 5/6). */
function statusHtml(item) {
  const data = today.data;
  if (!data?.statuses || !item.contactId) return "";
  const current = today.statusDraft?.pingId === item.pingId ? today.statusDraft : { status: item.status || "new", exitReason: item.exitReason || "" };
  const closing = (data.closing || []).includes(current.status);
  return `<div class="today-status">
    <label title="Зберігається в CRM одразу при виборі"><select data-today-status="status" aria-label="Статус у CRM">${data.statuses.map(([key, label]) => `<option value="${escapeAttr(key)}"${key === current.status ? " selected" : ""}>${escapeHtml(label)}</option>`).join("")}</select></label>
    ${closing ? `<label><span>Причина виходу</span><select data-today-status="exit"><option value="">— оберіть —</option>${data.exitReasons.map(([key, label]) => `<option value="${escapeAttr(key)}"${key === current.exitReason ? " selected" : ""}>${escapeHtml(label)}</option>`).join("")}</select></label>` : ""}
    ${today.statusSaving ? `<span class="today-hint">Зберігаю в CRM…</span>` : closing && !current.exitReason ? `<span class="today-hint">Оберіть причину — статус збережеться одразу, пінги контакту закриються.</span>` : closing ? `<span class="today-hint">Вихід із воронки — пінги цього контакту закриються.</span>` : current.status === "booked_call" ? `<span class="today-hint">«Дзвінок» — у CRM з'явиться угода, якщо її ще немає.</span>` : ""}
  </div>`;
}

async function saveStatus() {
  const item = openItem();
  const draft = today.statusDraft;
  if (!item || draft?.pingId !== item.pingId || today.statusSaving) return;
  today.statusSaving = true;
  render();
  try {
    const result = await api("/api/today/status", { method: "POST", body: JSON.stringify({ contactId: item.contactId, status: draft.status, exitReason: draft.exitReason }) });
    const label = today.data.statuses.find(([key]) => key === result.status)?.[1] || result.status;
    if (today.statusDraft === draft) today.statusDraft = null;
    const name = item.name;
    await openToday({ keepSelection: true });
    say(`${name}: статус «${label}» у CRM${result.closedPings ? `, пінгів закрито: ${result.closedPings}` : ""}${result.dealId ? ", угоду створено" : ""}.`);
  } catch (error) {
    if (error?.name !== "AbortError") say(`${item.name}: ${error.message || "не вдалося змінити статус."}`, "is-error");
  } finally {
    today.statusSaving = false;
  }
  render();
}

/** «Без правок 4 з 10»: скільки чернеток моделі пішло слово в слово за 30 днів. */
const DRAFT_USAGE = "/api/drafts/usage?days=30";
function draftUsageHtml() {
  // Минулі числа одразу: пізній напис переносив кнопки шапки на новий рядок і зсував список на телефоні.
  const usage = today.draftUsage === undefined ? recallRead(DRAFT_USAGE) : today.draftUsage;
  if (!usage || !usage.withDraft) return "";
  const share = Math.round((usage.unchanged / usage.withDraft) * 100);
  const title = `За ${usage.days} днів надіслано з чернеткою моделі ${usage.withDraft}: без правок ${usage.unchanged}, дрібні правки ${usage.minorEdits}, переписано ${usage.rewritten}. Без чернетки ${usage.withoutDraft}.`;
  return `<span class="today-usage" title="${escapeAttr(title)}">Чернетки без правок: ${usage.unchanged} з ${usage.withDraft} (${share}%)</span>`;
}

/** Що людина розгорнула («Не лід», «Далі за планом»), лишається розгорнутим після малювання. */
function readOpen() {
  today.openKeys = new Set([...(root()?.querySelectorAll("details[data-open-key][open]") || [])].map((node) => node.dataset.openKey));
}
const openMark = (key) => ` data-open-key="${escapeAttr(key)}"${today.openKeys.has(key) ? " open" : ""}`;

/** Черга; на телефоні, де картки поруч немає, над нею й те, чим скінчилась дія. */
const queuePaneHtml = () => `${noticeHtml(" today-queue-notice")}${queueHtml()}`;

/** Поки черги ще не було жодного разу: шапка й місце під список і картку вже стоять. */
function frameHtml() {
  return `<section class="panel blk-queue today">
      <header class="today-head"><div class="today-head-main"><div class="today-filter"><button type="button" class="today-filter-button" disabled><span>${inboxMode === "all" ? "Усі розмови" : "До роботи"}</span><b>—</b></button></div></div></header>
      ${inboxMode === "all" ? "" : `<div class="today-toolbar">
        <label class="warmup-inbox-search today-search"><i data-lucide="search"></i><input type="search" aria-label="Пошук у черзі" placeholder="Ім'я, компанія або слово з повідомлення" disabled /></label>
      </div>
      <div class="today-layout">
        <aside class="today-queue"><p class="today-empty" data-screen-pending>Збираю пінги…</p></aside>
        <article class="today-work"><p class="today-empty">—</p></article>
      </div>`}
    </section>`;
}

/** Поля показують рівно те, що в стані: надіслане чи стерте не лишається в полі з фокусом. */
function syncFields(host) {
  const area = host.querySelector("#todayText");
  const text = today.textFor && today.textFor === today.selected ? today.text : "";
  if (area && area.value !== text) area.value = text;
  const search = host.querySelector("#todaySearch");
  if (search && search.value !== today.search) search.value = today.search;
}

/** Нова людина відкривається з останнього повідомлення; далі місце читання не чіпаємо. */
function showLastMessage(host) {
  const thread = host.querySelector(".today-thread");
  if (!thread) { today.scrolledFor = ""; return; }
  // Схована картка (телефон, інший екран) висоти не має — догорнемо, коли її покажуть.
  if (!openDetail() || today.scrolledFor === today.selected || thread.offsetParent === null) return;
  thread.scrollTop = thread.scrollHeight;
  today.scrolledFor = today.selected;
}

function render() {
  persistWorkspace();
  renderModeCounts();
  const host = root();
  if (!host) return;
  readOpen();
  patchHtml(host, screenHtml());
  syncFields(host);
  showLastMessage(host);
  refreshIcons(host);
}

function screenHtml() {
  if (today.loading && !today.data) return frameHtml();
  if (today.error && !today.data) {
    return `<section class="panel blk-queue today"><p class="today-empty is-error">${escapeHtml(today.error)} <button type="button" data-today="reload">Спробувати ще раз</button></p></section>`;
  }
  const data = today.data;
  if (!data || data.configured === false) return "";
  const counts = BLOCKS.map(([key, title]) => [key, title, (data.blocks[key] || []).length]).filter(([, , count]) => count);
  if (today.blockFilter && !["silent", "backlog", "archive"].includes(today.blockFilter) && !counts.some(([key]) => key === today.blockFilter)) today.blockFilter = "";
  const threads = inboxMode === "all";
  // Лічильники — це й фільтри: клік показує лише цей блок (аудит 16.10, P2). Останній —
  // «Усі розмови»: усі переписки акаунтів, і ті, де пінга немає (Марко 20.10).
  const unread = document.getElementById("warmupNavBadge");
  const unreadCount = unread && !unread.hidden ? unread.textContent : "";
  // «Усі розмови» — скільки їх усього (Марко 20.10: «чому всіх розмов менше ніж в до роботи?»
  // — бо раніше тут стояло число непрочитаних, а не розмов).
  const totalThreads = warmupThreadTotal();
  const chips = filterHtml(counts, threads, totalThreads, unreadCount);
  return `
    <section class="panel blk-queue today">
      <header class="today-head">
        <div class="today-head-main">
          ${chips}
          ${threads ? "" : loadHtml()}
        </div>
        <div class="today-head-actions">
          ${data.canSeeAll && !threads ? segmentedHtml([["mine", "Мої"], ["all", "Усі"]], today.scope, 'data-today="scope" data-scope', { label: "Чиї пінги" }) : ""}
          ${data.canSeeAll ? `<button type="button" class="icon-button ${today.stepsOpen ? "active" : ""}" data-today="steps-toggle" title="Коли нагадувати тим, хто мовчить" aria-label="Коли нагадувати тим, хто мовчить" aria-expanded="${today.stepsOpen}"><i data-lucide="alarm-clock"></i></button>` : ""}
          ${data.canSeeAll ? (today.importOpen
            ? `<button type="button" data-today="import-toggle">До пінгів</button>`
            : `<button type="button" class="icon-button" data-today="import-toggle" title="Відкриті діалоги з 01.08 — підтягнути в пінги" aria-label="Відкриті діалоги з 01.08"><i data-lucide="history"></i></button>`) : ""}
          ${draftUsageHtml()}
          ${threads ? "" : `<button type="button" class="icon-button ${today.askOpen ? "active" : ""}" data-today="ask-toggle" title="Оновити розмови зараз: агент прочитає нові повідомлення акаунта, навіть увечері" aria-label="Оновити розмови зараз" aria-expanded="${Boolean(today.askOpen)}"><i data-lucide="inbox"></i></button>`}
          <button type="button" class="icon-button" data-today="reload" title="Оновити" aria-label="Оновити"><i data-lucide="refresh-cw"></i></button>
        </div>
      </header>
      ${today.error ? `<div class="today-stale"><p class="today-notice is-error" role="alert">Черга не оновилась: ${escapeHtml(today.error)} <button type="button" class="text-button" data-today="reload">Спробувати ще раз</button></p></div>` : ""}
      ${threads ? "" : askHtml()}
      ${accountAlertsHtml()}
      ${today.helpOpen ? helpHtml() : ""}
      ${today.stepsOpen ? stepsHtml() : ""}
      ${threads ? "" : `${today.importOpen || today.blockFilter === "archive" || !(allItems().length || narrowed()) ? "" : `<div class="today-toolbar">
        ${accountChipsHtml()}
        <label class="warmup-inbox-search today-search"><i data-lucide="search"></i><input id="todaySearch" type="search" autocomplete="off" aria-label="Пошук у черзі" placeholder="Ім'я, компанія або слово з повідомлення" value="${escapeAttr(today.search)}" /></label>
      </div>`}
      ${today.importOpen ? `${noticeHtml()}<div class="today-import">${importHtml()}</div>` : today.blockFilter === "archive" ? `<div class="today-archive">${archiveHtml()}</div>` : allItems().length || filterItems().length ? `<div class="today-layout${today.cardOpen && today.selected ? " has-card" : ""}">
        <aside class="today-queue">${queuePaneHtml()}</aside>
        <article class="today-work">${workHtml()}</article>
      </div>` : `${noticeHtml()}<div class="today-queue today-queue-solo">${queueHtml()}</div>`}
`}
    </section>`;
}

/** Один список фільтрів: кнопка з назвою й числом, під нею — «Щодня» і «Перевіряти». */
function filterHtml(counts, threads, totalThreads, unreadCount) {
  const total = counts.reduce((sum, [, , count]) => sum + count, 0);
  const silent = silentItems().length;
  const key = threads ? "threads" : today.blockFilter;
  const backlog = backlogItems().length;
  // Адміністратор у «Усі» бачить, скільки пінгів проситься в архів; далі число вже з самого архіву.
  const archiveCount = (today.archive.data?.due ? today.archive.data.due.total : today.data?.archiveDue) || null;
  const label = { "": "До роботи", silent: "Без відповіді", backlog: "Бекліг", archive: "Архів", threads: "Усі розмови" }[key] ?? BLOCKS.find(([block]) => block === key)?.[1] ?? "До роботи";
  const count = { "": total, silent, backlog, archive: archiveCount, threads: totalThreads }[key] ?? counts.find(([block]) => block === key)?.[2];
  const item = (value, title, number, act = "block") => `<button type="button" role="menuitemradio" aria-checked="${key === value}" class="today-filter-item${key === value ? " is-on" : ""}${["replies", "overdue"].includes(value) && number ? " is-hot" : ""}" data-today="${act}" data-block="${escapeAttr(value)}" title="${escapeAttr(FILTER_TEXT[value][1])}">
      <span>${escapeHtml(title)}</span><b>${number ?? ""}</b><small>${escapeHtml(FILTER_TEXT[value][0])}</small>
    </button>`;
  return `<div class="today-filter">
    <button type="button" class="today-filter-button" data-today="filter-toggle" aria-haspopup="menu" aria-expanded="${today.filterOpen}" title="${escapeAttr(FILTER_TEXT[key]?.[1] || "")}">
      <span>${escapeHtml(label)}</span>${count != null ? `<b>${count}</b>` : ""}<i data-lucide="chevron-down"></i>
    </button>
    <button type="button" class="today-help-button${today.helpOpen ? " active" : ""}" data-today="help-toggle" aria-expanded="${today.helpOpen}" title="Як працювати з фільтрами" aria-label="Як працювати з фільтрами">?</button>
    ${today.filterOpen ? `<div class="today-filter-menu" role="menu" aria-label="Що показати">
      <p class="today-filter-group">Щодня — по черзі${today.data?.canSeeAll ? (today.scope === "all" ? " · пінги команди" : " · мої пінги") : ""}</p>
      ${item("", "До роботи", total)}
      ${counts.map(([block, title, number]) => item(block, title, number)).join("")}
      <p class="today-filter-group">Перевіряти час від часу</p>
      ${item("silent", "Без відповіді", silent)}
      ${today.data?.canSeeAll ? item("backlog", "Бекліг", backlog) : ""}
      ${item("archive", "Архів", archiveCount ?? "")}
      ${item("threads", "Усі розмови", totalThreads, "threads")}
      ${unreadCount ? `<p class="today-filter-foot">Непрочитаних у розмовах: ${escapeHtml(unreadCount)}</p>` : ""}
    </div>` : ""}
  </div>`;
}

/** Акаунт не читається (потрібен вхід чи капча) — лідген бачить це тут, а не лише адмін на Головній. */
function accountAlertsHtml() {
  const stuck = warmupAccountsNeedingPerson();
  if (!stuck.length) return "";
  return `<div class="today-account-alerts" role="alert">${stuck.map((account) => {
    const name = account.identity || account.label || "акаунт";
    const since = account.healthSince ? ` з ${new Date(account.healthSince).toLocaleDateString("uk-UA", { day: "2-digit", month: "2-digit" })}` : "";
    const why = account.health === "captcha" ? "LinkedIn показав капчу" : "LinkedIn просить увійти";
    return `<p><i data-lucide="triangle-alert"></i><span><b>${escapeHtml(name)}</b>${escapeHtml(account.label && account.identity ? ` (${account.label})` : "")} не читається${escapeHtml(since)}: ${why}. Нові повідомлення з нього не підтягуються, відповіді з нього не підуть, доки хтось не увійде в LinkedIn у профілі AnyBrowser цього акаунта.</span></p>`;
  }).join("")}</div>`;
}

/** «?» — коротко, де працювати щодня, а що лише перевіряти (Марко 22.10: «лідгенам потрібне пояснення»). */
function helpHtml() {
  const rows = [["До роботи", ""], ["Відповіді", "replies"], ["Перші повідомлення", "first"], ["Прострочені", "overdue"], ["На сьогодні", "today"], ["Без відповіді", "silent"], ["Архів", "archive"], ["Усі розмови", "threads"]];
  return `<section class="today-help" aria-label="Як працювати з фільтрами">
    <p><b>Порядок дня:</b> Відповіді → Перші повідомлення → Прострочені → На сьогодні. «Без відповіді» й «Усі розмови» перевіряти час від часу.</p>
    <dl>${rows.map(([title, key]) => `<dt>${escapeHtml(title)}</dt><dd>${escapeHtml(FILTER_TEXT[key][1])}</dd>`).join("")}</dl>
    <p><b>Статуси:</b> «Відповів» — лід написав у відповідь. «Кваліфікований» — відповів на кілька наших запитань, можливо, вже говорили про дзвінок, але час не погодили. «Дзвінок» — чітко домовились про дату й час дзвінка. Статус ставиш ти; AI лише підказує «Кваліфікований» у колонці дій.</p>
    <p>Праворуч від розмови — дії з лідом: статус у CRM, наступний пінг (+1 і +3 — робочі дні, +7 — тиждень, дата, дзвінок), «Невдалий час» — пінг «Повернутись» через місяць, і кампанія. У CRM для цього заходити не треба.</p>
  </section>`;
}

/* ── дії ─────────────────────────────────────────────────────────────────── */

document.addEventListener("input", (event) => {
  if (event.target?.dataset?.todayStep !== undefined && event.target.closest?.("#todayRoot")) {
    today.stepsDraft[event.target.dataset.stepKind === "cold" ? "cold" : "warm"][Number(event.target.dataset.todayStep)] = event.target.value;
    today.stepsNote = "";
    return;
  }
  if (event.target?.dataset?.todayTieLink !== undefined && event.target.closest?.("#todayRoot")) {
    today.tie.link = event.target.value;
    return;
  }
  if (event.target?.id === "todaySearch") {
    today.search = event.target.value;
    persistWorkspace();
    // Лише список: поле пошуку не перемальовується, курсор лишається на місці.
    const queue = document.querySelector("#todayRoot .today-queue");
    if (queue) { readOpen(); patchHtml(queue, queuePaneHtml()); refreshIcons(queue); }
    return;
  }
  if (event.target?.id === "todayText") {
    // Набране належить людині, чия це картка, хто б не був вибраний у цю мить.
    const pingId = event.target.dataset.ping || "";
    if (pingId !== today.textFor) {
      if (pingId) today.drafts.set(pingId, event.target.value);
      return persistWorkspace();
    }
    today.text = event.target.value;
    today.typed = (today.typed || 0) + 1;
    if (today.textFor) draftsAt.set(today.textFor, Date.now());
    persistWorkspace();
    // Поле стерли: чернетка з ChatGPT чи Claude теж прибирається, інакше повернеться наступного разу.
    const saved = openDetail()?.draft;
    if (!today.text && saved?.kind === "mcp") {
      today.detail.draft = null;
      const { accountId, threadKey } = today.detail.item;
      void api("/api/warmup/inbox/draft", { method: "POST", body: JSON.stringify({ accountId, threadKey, text: "" }) }).catch(() => {});
    }
    const sendButton = document.querySelector('#todayRoot [data-today="send"]');
    if (sendButton) sendButton.disabled = !canSend();
    // Переклад відкритий — лише його блок: «Оновити», коли текст змінено (поле не перемальовується).
    const block = document.querySelector("#todayRoot .today-translation");
    if (block) block.outerHTML = translationHtml();
  }
});

// «Оновити розмови зараз» (Марко 18.12, таск 0559f441): скриньку акаунтів агент читає
// лише у вікні 08:00–20:00, тож вечірня відповідь ліда до ранку тут не з'являлась.
// Людина просить прочитати скриньку одного акаунта зараз; сесія коротка, лише читає й
// надсилає погоджене, з тими самими запобіжниками, що й позачергова.
const ASK_RELOAD_MS = 6 * 60_000;
let askAccountRows = [];

function askAccounts() {
  const rows = askAccountRows.length ? askAccountRows : (warmupState.inbox?.accounts || []);
  return rows.filter((row) => row.accountId && !row.retired);
}

async function loadAskAccounts() {
  try {
    const payload = await api("/api/warmup/inbox");
    askAccountRows = Array.isArray(payload?.accounts) ? payload.accounts : [];
  } catch {
    askAccountRows = [];
  }
}

function askHtml() {
  if (!today.askOpen) return "";
  const rows = askAccounts();
  const list = rows.length
    ? rows.map((row) => `<button type="button" class="inbox-chip" data-today="ask" data-account="${escapeAttr(row.accountId)}" ${today.askBusy ? "disabled" : ""}><span class="inbox-chip-name">${escapeHtml(row.identity || row.label || "акаунт")}</span></button>`).join("")
    : `<span class="today-ask-empty">Акаунтів, з яких ти пишеш, тут немає.</span>`;
  return `<div class="today-ask" role="group" aria-label="Оновити розмови зараз">
    <p class="today-ask-lead">Оновити розмови зараз: агент відкриє акаунт, прочитає нові повідомлення й надішле погоджене. Працює й увечері, не частіше ніж раз на 5 хвилин.</p>
    <div class="inbox-accounts">${list}</div>
    ${today.askNote ? `<p class="today-notice ${today.askTone || ""}" role="status">${escapeHtml(today.askNote)}</p>` : ""}
  </div>`;
}

async function askRefresh(accountId) {
  if (!accountId || today.askBusy) return;
  const name = askAccounts().find((row) => row.accountId === accountId);
  const label = name?.identity || name?.label || "акаунт";
  today.askBusy = true;
  render();
  try {
    const answer = await api("/api/warmup/inbox/refresh", { method: "POST", body: JSON.stringify({ accountId }) });
    const at = answer?.expectedAt ? new Date(answer.expectedAt).toLocaleTimeString("uk-UA", { hour: "2-digit", minute: "2-digit" }) : "";
    today.askNote = answer?.already
      ? `${label}: уже попросили, агент відкриє акаунт найближчим часом.`
      : `${label}: агент відкриє акаунт${answer?.behind ? ` після ${answer.behind}` : ""}${at ? ` приблизно до ${at}` : " за кілька хвилин"}. Нові повідомлення з'являться тут самі.`;
    today.askTone = "is-ok";
    setTimeout(() => openToday({ keepSelection: true }), ASK_RELOAD_MS);
  } catch (error) {
    today.askNote = `${label}: ${error?.message || "не вдалося попросити оновлення."}`;
    today.askTone = "is-error";
  } finally {
    today.askBusy = false;
    render();
  }
}

document.addEventListener("click", (event) => {
  const target = event.target.closest?.("#todayRoot [data-today]");
  if (!target) return;
  const act = target.dataset.today;
  if (act === "reload" && today.blockFilter === "archive" && inboxMode === "work") return void Promise.all([loadArchive(), refreshQueueCounts()]).then(render);
  if (act === "reload") {
    if (inboxMode === "all") document.getElementById("warmupInboxRefreshBtn")?.click();
    return void openToday({ keepSelection: true });
  }
  if (act === "ask-toggle") {
    today.askOpen = !today.askOpen;
    if (today.askOpen && !askAccounts().length) return void loadAskAccounts().then(render);
    return render();
  }
  if (act === "ask") return void askRefresh(target.dataset.account || "");
  if (act === "account") {
    today.account = target.dataset.account || "";
    return render();
  }
  if (act === "clear-filter") {
    today.account = "";
    today.search = "";
    return render();
  }
  if (act === "contact") {
    const contactId = openItem()?.contactId;
    return void (contactId && showContactCard(contactId));
  }
  if (act === "cancel-reply") return void cancelReply(target.dataset.reply);
  if (act === "unlinked-toggle") {
    today.unlinkedOpen = !today.unlinkedOpen;
    return render();
  }
  if (act === "unlinked-old") {
    today.unlinkedOld = true;
    return render();
  }
  if (act === "unlinked-open") return void showWarmupInboxThread(target.dataset.account, target.dataset.thread);
  if (act === "unlinked-tie") {
    // Посилання на профіль у розмові є: один натиск. Немає: спершу поле для посилання.
    if (target.dataset.profile) return void tieUnlinked(target.dataset.account, target.dataset.thread);
    today.tie = { key: `${target.dataset.account}|${target.dataset.thread}`, link: "", ask: true, busy: false, error: "" };
    return render();
  }
  if (act === "filter-toggle") {
    today.filterOpen = !today.filterOpen;
    return render();
  }
  if (act === "help-toggle") {
    today.helpOpen = !today.helpOpen;
    today.filterOpen = false;
    return render();
  }
  if (act === "set-qualified") {
    const item = openItem();
    if (!item?.contactId) return;
    today.statusDraft = { pingId: item.pingId, status: "qualified", exitReason: "" };
    return void saveStatus();
  }
  if (act === "bad-timing") {
    const item = openItem();
    if (!item?.contactId) return;
    today.statusDraft = { pingId: item.pingId, status: "bad_timing", exitReason: today.data?.defaultExit?.bad_timing || "not_now" };
    return void saveStatus();
  }
  if (act === "block") {
    const wasArchive = today.blockFilter === "archive";
    today.filterOpen = false;
    today.blockFilter = target.dataset.block || "";
    if (today.blockFilter === "archive") {
      Object.assign(today.archive, { confirm: false, listOpen: false });
      say("");
      if (inboxMode !== "work") { setInboxMode("work"); applyInboxMode({ refresh: false }); }
      return void loadArchive();
    }
    if (inboxMode !== "work") { setInboxMode("work"); return void applyInboxMode(); }
    // З архіву назад у чергу: вона могла змінитись (перенос, повернення).
    if (wasArchive) { say(""); return void openToday({ keepSelection: true }); }
    return render();
  }
  if (act === "archive-ask" || act === "archive-cancel") {
    today.archive.confirm = act === "archive-ask";
    return render();
  }
  if (act === "archive-list") {
    today.archive.listOpen = !today.archive.listOpen;
    return render();
  }
  if (act === "archive-apply") return void archiveApply();
  if (act === "archive-restore") return void archiveRestore(target.dataset.id);
  if (act === "archive-reload") return void loadArchive();
  if (act === "threads") {
    today.filterOpen = false;
    if (inboxMode === "all") return render();
    return switchInboxMode("all");
  }
  if (act === "scope") {
    today.scope = target.dataset.scope === "all" ? "all" : "mine";
    today.scopeChosen = true;
    try { window.localStorage.setItem(SCOPE_KEY, today.scope); } catch {}
    if (today.blockFilter === "archive") return void Promise.all([loadArchive(), refreshQueueCounts()]).then(render);
    return void openToday();
  }
  if (act === "select") return openFromList(target.dataset.id);
  if (act === "back") return backToList();
  if (act === "detail-retry") return void loadDetail(today.selected);
  if (act === "steps-toggle") {
    today.stepsOpen = !today.stepsOpen;
    today.stepsNote = "";
    render();
    if (today.stepsOpen) void loadSteps();
    return;
  }
  if (act === "step-add") {
    const list = today.stepsDraft[target.dataset.kind === "cold" ? "cold" : "warm"];
    if (list.length < 6) list.push(list.at(-1) || 3);
    return render();
  }
  if (act === "step-remove") {
    today.stepsDraft[target.dataset.kind === "cold" ? "cold" : "warm"].splice(Number(target.dataset.index), 1);
    return render();
  }
  if (act === "import-toggle") {
    today.importOpen = !today.importOpen;
    say("");
    render();
    if (today.importOpen) void loadImports();
    return;
  }
  if (act === "import-ai") {
    return void api("/api/today/open-dialogs/suggest", { method: "POST", body: "{}" })
      .then(() => loadImports())
      .catch((error) => { say(error.message || "AI зараз недоступний.", "is-warn"); render(); });
  }
  if (act === "import-all") {
    const all = today.imports?.items || [];
    const everyPicked = all.every((item) => today.importPick.has(item.contactId));
    for (const item of all) {
      if (everyPicked) { today.importPick.delete(item.contactId); today.importPick.add(`x:${item.contactId}`); }
      else { today.importPick.add(item.contactId); today.importPick.delete(`x:${item.contactId}`); }
    }
    return render();
  }
  if (act === "import-accept") return void acceptImports();
  if (act === "rewrite") return void writeDraft(true);
  if (act === "take-draft") {
    if (today.modelDraft?.pingId === today.textFor && today.sending !== today.textFor) Object.assign(today, { text: today.modelDraft.text, draftNote: "" });
    return render();
  }
  if (act === "campaign-assign") return void assignCampaign();
  if (act === "campaign-create") return createCampaignFromWork();
  if (act === "campaign-skip") return void skipCampaignForWork();
  if (act === "not-lead-basis") {
    target.closest("details")?.removeAttribute("open");
    return void markNotLead(target.dataset.basis);
  }
  if (act === "backlog-not-lead") {
    target.closest("details")?.removeAttribute("open");
    const basis = target.dataset.basis;
    const label = (today.data?.notLeadBases || []).find(([key]) => key === basis)?.[1] || "";
    return void backlogAction("/api/today/not-lead", (picked) => ({ contactIds: picked.map((item) => item.contactId), basis }),
      (count) => `Не лід (${label.toLowerCase()}): ${count} — «Не ICP» у CRM, пінги закрито.`);
  }
  if (act === "backlog-postpone") {
    const when = target.dataset.when;
    return void backlogAction("/api/today/postpone", (picked) => ({ pingIds: picked.map((item) => item.pingId), when }),
      (count) => `Перенесено ${count} на ${when === "+7" ? "тиждень" : "+3 дні"}.`);
  }
  if (act === "not-lead") {
    const item = openItem();
    if (!item) return;
    today.statusDraft = { pingId: item.pingId, status: "not_icp", exitReason: today.data?.defaultExit?.not_icp || "not_icp" };
    return void saveStatus();
  }
  // Свій текст замість чернетки (Марко 20.10: «як взяти згенеровану відповідь, так і написати свою»).
  if (act === "own-text") {
    today.typed = (today.typed || 0) + 1;
    today.text = "";
    today.draftNote = "";
    render();
    return void document.getElementById("todayText")?.focus();
  }
  if (act === "translate") {
    today.translation.open = !today.translation.open;
    return today.translation.open ? void translateDraft() : render();
  }
  if (act === "translate-refresh") return void translateDraft();
  if (act === "send") return void send(target.dataset.ping);
  if (act === "move") return void movePing(target.dataset.when);
  if (act === "call") {
    // «Дзвінок» вмикає режим: наступний вибір дати ставить дзвінок, а не просто переносить пінг.
    today.callMode = !today.callMode;
    render();
    const input = document.getElementById("todayMoveDate");
    input?.focus();
    try { if (today.callMode) input?.showPicker?.(); } catch {}
    return;
  }
});

// Список фільтрів закривається кліком повз нього й клавішею Escape.
document.addEventListener("click", (event) => {
  if (!today.filterOpen || event.target.closest?.(".today-filter")) return;
  today.filterOpen = false;
  render();
});
document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape" || !today.filterOpen) return;
  today.filterOpen = false;
  render();
});

// D5: вибір дати сам переносить пінг — без окремої кнопки «На дату».
document.addEventListener("change", (event) => {
  if (event.target?.id !== "todayMoveDate" || !event.target.value) return;
  // З клавіатури браузер шле change на кожній цифрі року (0002-10-19): переносимо лише
  // повну дату від сьогодні до року вперед; вибір у календарі — як і був, в один крок.
  const value = event.target.value;
  const first = today.data?.today || "";
  const year = Number(value.slice(0, 4));
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || (first && value < first) || year > Number(first.slice(0, 4) || year) + 1) return;
  const call = Boolean(today.callMode);
  today.callMode = false;
  void movePing(event.target.value, call);
});

// Вибрана, але ще не збережена кампанія переживає малювання картки.
document.addEventListener("change", (event) => {
  if (event.target?.id === "todayCampaignPick") today.campaignPick = { pingId: today.selected, id: event.target.value };
  if (event.target?.id === "inboxSideCampaign") side.campaignId = event.target.value;
});

// Галочки беклогу (таск cdfe0440): одна — один пінг, «Усі» — усі видимі.
document.addEventListener("change", (event) => {
  const box = event.target.closest?.("#todayRoot [data-today-backlog], #todayRoot [data-today-backlog-all]");
  if (!box) return;
  if (box.dataset.todayBacklogAll !== undefined) {
    const items = visible(backlogItems());
    if (box.checked) for (const item of items) today.backlogPick.add(item.pingId);
    else today.backlogPick.clear();
  } else if (box.checked) today.backlogPick.add(box.dataset.todayBacklog);
  else today.backlogPick.delete(box.dataset.todayBacklog);
  render();
});

document.addEventListener("change", (event) => {
  const field = event.target.closest?.("#todayRoot [data-today-import]");
  if (!field) return;
  const kind = field.dataset.todayImport;
  const id = field.dataset.id;
  if (kind === "assignee") today.importAssignee = field.value;
  if (kind === "pick") {
    if (field.checked) { today.importPick.add(id); today.importPick.delete(`x:${id}`); }
    else { today.importPick.delete(id); today.importPick.add(`x:${id}`); }
  }
  if (kind === "reason" || kind === "due") today.importEdits.set(id, { ...(today.importEdits.get(id) || {}), [kind]: field.value });
  render();
});

document.addEventListener("change", (event) => {
  const field = event.target.closest?.("#todayRoot [data-today-status]");
  const item = openItem();
  if (!field || !item) return;
  const base = today.statusDraft?.pingId === item.pingId ? today.statusDraft : { pingId: item.pingId, status: item.status || "new", exitReason: item.exitReason || "" };
  const draft = { ...base, [field.dataset.todayStatus === "exit" ? "exitReason" : "status"]: field.value };
  // Закриваючий статус без причини бере причину за замовчуванням (Не ICP → не ICP, Без відповіді → не відповідає).
  if (field.dataset.todayStatus === "status") draft.exitReason = (today.data?.closing || []).includes(draft.status) ? (today.data?.defaultExit?.[draft.status] || "") : "";
  today.statusDraft = draft;
  // Зберігається одразу при виборі (аудит 16.10, P2): окремої кнопки «Зберегти статус» більше немає.
  // Закриваючий статус — коли є причина виходу.
  const closing = (today.data?.closing || []).includes(draft.status);
  const changed = draft.status !== (item.status || "new") || (draft.exitReason || "") !== (item.exitReason || "");
  if (changed && (!closing || draft.exitReason)) return void saveStatus();
  render();
});

document.addEventListener("submit", (event) => {
  if (event.target?.matches?.("#todayRoot [data-today-tie]")) {
    event.preventDefault();
    const link = String(today.tie.link || "").trim();
    if (link) void tieUnlinked(event.target.dataset.account, event.target.dataset.thread, link);
    return;
  }
  if (!event.target?.matches?.("#todayRoot [data-today-steps]")) return;
  event.preventDefault();
  void saveSteps();
});

/* ── Колонка дій у «Усіх розмовах» (Марко 22.10, таск 4c945837) ──────────────────────────
   Та сама, що в картці «До роботи»: статус у CRM, наступний пінг, кампанія, посилання. Пінга
   в розмови може й не бути — тоді «+1 / +3 / +7 / дата» ставлять новий (/api/today/ping за контактом). */

const side = { key: "", contactId: "", thread: null, opening: false, data: null, loading: false, error: "", saving: false, callMode: false, notice: "", pendingStatus: "", campaignId: "", carry: "" };
const sideRoot = () => document.getElementById("warmupInboxSide");

async function openThreadSide(open) {
  const host = sideRoot();
  if (!host) return;
  const key = open ? `${open.accountId}|${open.threadKey}` : "";
  const contactId = open?.thread?.crmContactId ? String(open.thread.crmContactId) : "";
  if (open && key === side.key && contactId === side.contactId) {
    // Та сама людина: із рядка списку колонка вже стоїть, доїхала сама розмова.
    const arrived = side.opening && !open.loading;
    Object.assign(side, { thread: open.thread, opening: Boolean(open.loading) });
    if (arrived) renderThreadSide();
    return;
  }
  Object.assign(side, { key, thread: open?.thread || null, contactId, opening: Boolean(open?.loading), data: null, error: "", notice: open ? side.carry || "" : "", carry: open ? "" : side.carry, callMode: false, pendingStatus: "", campaignId: "" });
  host.hidden = !open;
  document.getElementById("warmupInboxLayout")?.classList.toggle("has-side", Boolean(open));
  if (!open) return;
  await loadThreadSide();
}

async function loadThreadSide() {
  if (!side.contactId) return renderThreadSide();
  side.loading = true;
  renderThreadSide();
  const asked = `${side.key} ${side.contactId}`;
  const current = () => asked === `${side.key} ${side.contactId}`;
  try {
    const data = await api(`/api/today/contact?contactId=${encodeURIComponent(side.contactId)}`);
    if (current()) { side.data = data; side.error = ""; }
  } catch (error) {
    if (current() && error?.name !== "AbortError") side.error = error.message || "Не вдалося прочитати контакт у CRM.";
  }
  // Пізня відповідь про попередню людину нової не торкається.
  if (!current()) return;
  side.loading = false;
  renderThreadSide();
}

function renderThreadSide() {
  const host = sideRoot();
  if (!host || !side.key) return;
  const linkedin = warmupProfileUrl(side.thread?.participant?.slug);
  const linkedinLink = linkedin ? `<a href="${escapeAttr(linkedin)}" target="_blank" rel="noreferrer noopener">LinkedIn <i data-lucide="arrow-up-right"></i></a>` : "";
  if (!side.data && !side.error && (side.opening || side.contactId)) {
    patchHtml(host, ["Статус у CRM", "Наступний пінг", "Кампанія"].map((title) => sideBox(title, `<p class="today-side-text is-muted">—</p>`, side.key)).join("") + sideBox("Посилання", linkedinLink ? `<div class="today-side-links">${linkedinLink}</div>` : `<p class="today-side-text is-muted">—</p>`, side.key));
    return refreshIcons(host);
  }
  if (!side.contactId) {
    patchHtml(host, `${sideBox("У CRM", `<p class="today-side-text is-muted">Цієї людини ще немає в CRM — статус і пінг з'являться, щойно її додадуть (сама додається, коли напише).</p>`, side.key)}${sideBox("Посилання", linkedinLink ? `<div class="today-side-links">${linkedinLink}</div>` : "", side.key)}`);
    return refreshIcons(host);
  }
  const failed = side.error ? `<p class="today-notice is-error" role="alert">CRM не прочиталась: ${escapeHtml(side.error)} <button type="button" class="text-button" data-side="retry">Спробувати ще раз</button></p>` : "";
  if (!side.data) return patchHtml(host, failed);
  const data = side.data;
  const statuses = today.data?.statuses || [];
  const shownStatus = side.pendingStatus || data.status;
  const status = statuses.length ? `<select data-side-status aria-label="Статус у CRM" title="Зберігається в CRM одразу при виборі" ${side.saving ? "disabled" : ""}>${statuses.map(([key, label]) => `<option value="${escapeAttr(key)}"${key === shownStatus ? " selected" : ""}>${escapeHtml(label)}</option>`).join("")}</select>
      ${side.pendingStatus ? `<select data-side-exit aria-label="Причина виходу"><option value="">— причина виходу —</option>${(today.data?.exitReasons || []).map(([key, label]) => `<option value="${escapeAttr(key)}">${escapeHtml(label)}</option>`).join("")}</select>
      <span class="today-hint">Оберіть причину — статус збережеться, пінги контакту закриються.</span>` : ""}` : `<p class="today-side-text">${escapeHtml(data.status)}</p>`;
  const due = data.ping?.dueDay ? `<p class="today-side-text is-muted">Зараз: ${escapeHtml(data.ping.title || "пінг")} · ${escapeHtml(dayLabel(data.ping.dueDay, today.data?.today || data.ping.dueDay))}</p>` : `<p class="today-side-text is-muted">Пінга немає — кнопка поставить новий.</p>`;
  const ping = `${due}
      <div class="today-side-row">
        <button type="button" data-side-when="+1" title="На завтра (робочий день)">+1</button>
        <button type="button" data-side-when="+3" title="Через 3 робочі дні">+3</button>
        <button type="button" data-side-when="+7" title="Через тиждень">+7</button>
        <input type="date" id="inboxSideDate" aria-label="Пінг на дату" title="Вибір дати одразу ставить пінг" min="${escapeAttr(today.data?.today || "")}" />
      </div>
      <button type="button" class="today-side-wide ${side.callMode ? "active" : ""}" data-side="call" aria-pressed="${side.callMode}" title="Дзвінок: натисніть і оберіть дату"><i data-lucide="phone"></i><span>${side.callMode ? "Дзвінок — оберіть дату" : "Дзвінок"}</span></button>
      <button type="button" class="today-side-wide today-later-button" data-side="bad-timing" title="Статус «Невдалий час»: пінги закриються, через місяць прийде пінг «Повернутись»">Невдалий час · через місяць</button>`;
  const campaign = data.campaignAny
    ? `<p class="today-side-text">${escapeHtml(data.campaignAny.name || "кампанія без назви")}</p>`
    : campaignChoiceHtml({ campaigns: data.campaigns || [], skippedUntil: data.campaignSkippedUntil, attr: "side", busy: side.saving, picked: side.campaignId });
  const links = [linkedinLink, `<a href="${escapeAttr(data.crmUrl)}" target="_blank" rel="noreferrer noopener" title="Контакт у CRM — нова вкладка">CRM <i data-lucide="arrow-up-right"></i></a>`,
    `<button type="button" class="text-button" data-side="card" title="Картка людини в «Контактах» порталу">Картка контакту</button>`].filter(Boolean).join("");
  patchHtml(host, `${side.notice ? `<p class="today-notice" role="status">${escapeHtml(side.notice)}</p>` : ""}${failed}
    ${sideBox("Статус у CRM", `${status}${qualifiedHintHtml(warmupThreadAiLabel(side.thread?.accountId, side.thread?.threadKey), data.status, "side")}`, side.key)}
    ${sideBox("Наступний пінг", ping, side.key)}
    ${sideBox("Кампанія", campaign, side.key)}
    ${sideBox("Посилання", `<div class="today-side-links">${links}</div>`, side.key)}`);
  refreshIcons(host);
}

async function sideAction(label, work) {
  if (side.saving) return;
  side.saving = true;
  side.notice = "";
  const { key } = side;
  const name = side.thread?.participant?.name || "Попередня розмова";
  // Поки зберігалось, могли відкрити іншу розмову: тоді рядок називає, кого він стосується.
  const tell = (text) => {
    if (side.key === key) side.notice = text;
    else if (side.key) side.notice = `${name}: ${text}`;
    else side.carry = `${name}: ${text}`;
  };
  renderThreadSide();
  try {
    tell(await work());
    // Пінги й черга «До роботи» — з тих самих даних: перечитати.
    void openToday({ keepSelection: true });
  } catch (error) {
    if (error?.name !== "AbortError") tell(error.message || `Не вдалося: ${label}.`);
  } finally {
    side.saving = false;
  }
  await loadThreadSide();
}

/** Закриваючий статус без причини за замовчуванням («Не актуально») спершу питає причину. */
function pickSideStatus(status) {
  const closing = (today.data?.closing || []).includes(status);
  if (closing && !today.data?.defaultExit?.[status]) { side.pendingStatus = status; return renderThreadSide(); }
  side.pendingStatus = "";
  return void sideStatus(status);
}

const sideStatus = (status, chosenExit = "") => sideAction("змінити статус", async () => {
  side.pendingStatus = "";
  const exitReason = chosenExit || ((today.data?.closing || []).includes(status) ? (today.data?.defaultExit?.[status] || "") : "");
  const result = await api("/api/today/status", { method: "POST", body: JSON.stringify({ contactId: side.contactId, status, exitReason }) });
  const label = (today.data?.statuses || []).find(([key]) => key === result.status)?.[1] || result.status;
  return `Статус «${label}» у CRM${result.closedPings ? `, пінгів закрито: ${result.closedPings}` : ""}.`;
});

const sidePing = (when, call = false) => sideAction("поставити пінг", async () => {
  const result = await api("/api/today/ping", { method: "POST", body: JSON.stringify({ pingId: side.data?.ping?.mine ? side.data.ping.pingId : "", contactId: side.contactId, when, call }) });
  return `${call ? "Дзвінок" : "Пінг"} на ${dayLabel(result.dueDay, today.data?.today || result.dueDay)}.`;
});

document.addEventListener("click", (event) => {
  const target = event.target.closest?.("#warmupInboxSide [data-side], #warmupInboxSide [data-side-when]");
  if (!target) return;
  if (target.dataset.sideWhen) return void sidePing(target.dataset.sideWhen);
  const act = target.dataset.side;
  if (act === "retry") { side.error = ""; return void loadThreadSide(); }
  if (act === "card") return void (side.contactId && showContactCard(side.contactId));
  if (act === "bad-timing") return void sideStatus("bad_timing");
  if (act === "set-qualified") return void sideStatus("qualified");
  if (act === "not-lead") return void sideStatus("not_icp");
  if (act === "call") {
    side.callMode = !side.callMode;
    renderThreadSide();
    const input = document.getElementById("inboxSideDate");
    input?.focus();
    try { if (side.callMode) input?.showPicker?.(); } catch {}
    return;
  }
  if (act === "campaign-skip") {
    return void sideAction("пропустити кампанію", async () => {
      const { until } = await api("/api/lead-campaigns/skip", { method: "POST", body: JSON.stringify({ contactId: side.contactId }) });
      return `Кампанію пропущено до ${skipDate(until)}.`;
    });
  }
  if (act === "campaign-create") {
    const open = { accountId: side.thread?.accountId, threadKey: side.thread?.threadKey, contactId: side.contactId };
    const name = side.thread?.participant?.name || "контакта";
    return createCampaignFor({
      name,
      contactId: side.contactId,
      back: (campaign) => {
        setInboxMode("all");
        side.key = "";
        if (campaign) side.carry = campaign.assignError ? `Кампанію «${campaign.name}» створено, але: ${campaign.assignError}` : `Тепер у новій кампанії «${campaign.name}».`;
        document.querySelector('.nav-item[data-view="inbox"]')?.click();
        if (open.accountId && open.threadKey) void showWarmupInboxThread(open.accountId, open.threadKey);
      }
    });
  }
  if (act === "campaign") {
    const campaignId = document.getElementById("inboxSideCampaign")?.value || "";
    if (!campaignId) { side.notice = "Оберіть кампанію зі списку."; return renderThreadSide(); }
    return void sideAction("віднести до кампанії", async () => {
      const { campaign } = await api("/api/lead-campaigns/assign", { method: "POST", body: JSON.stringify({ contactId: side.contactId, campaignId }) });
      await api("/api/today/refresh", { method: "POST", body: "{}" }).catch(() => {});
      return `Тепер у кампанії «${campaign.name}».`;
    });
  }
});

document.addEventListener("change", (event) => {
  if (event.target?.matches?.("#warmupInboxSide [data-side-status]")) return void pickSideStatus(event.target.value);
  if (event.target?.matches?.("#warmupInboxSide [data-side-exit]") && event.target.value && side.pendingStatus) return void sideStatus(side.pendingStatus, event.target.value);
  if (event.target?.id !== "inboxSideDate" || !event.target.value) return;
  const value = event.target.value;
  const first = today.data?.today || "";
  const year = Number(value.slice(0, 4));
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || (first && value < first) || year > Number(first.slice(0, 4) || year) + 1) return;
  const call = side.callMode;
  side.callMode = false;
  void sidePing(value, call);
});
