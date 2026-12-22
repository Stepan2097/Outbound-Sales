// Пошта → «Вхідні» = Unibox (ESP-UI 4, як екран Snov 02): усі розмови
// пошт-відправників з людьми — у папках, з пошуком і фільтрами, сторінками
// по 50; розмова відкривається на місці списку, з міткою відповіді й відповіддю
// від тієї ж пошти в тому ж треді. Ліва колонка тримає й журнал пошт
// (ESP 7, app/screens/esp-inbox.js). Відповіді LinkedIn — окремий екран
// LinkedIn → «Вхідні» (app/screens/inbox.js; власник 13.10: «розділити»).
//
// Відкриттів і кліків немає: листи без пікселів і переписаних посилань.

import { answerTurn, api, escapeAttr, escapeHtml, onScreen, patchHtml, refreshIcons, uaPlural } from "../core.js";

const CHANNEL_KEY = "unibox:channel";
const LABEL_TONE = { positive: "tone-live", negative: "tone-warn", referral: "tone-done", neutral: "tone-muted" };
/**
 * Not opened yet by anyone on the team — bright; already read — muted (owner 03.11:
 * «я прочитав іконка не змінилася» — a bounce too). A bounce keeps its crossed envelope.
 */
function rowIconHtml(row) {
  if (row.bounced && row.lastDirection === "in") {
    return row.unread
      ? '<span class="unibox-icon is-bounced" title="Не доставлено · ще не прочитано"><i data-lucide="mail-x"></i></span>'
      : '<span class="unibox-icon is-read" title="Не доставлено · прочитано"><i data-lucide="mail-x"></i></span>';
  }
  if (row.unread) return '<span class="unibox-icon is-mail" title="Ще не прочитано"><i data-lucide="mail"></i></span>';
  return '<span class="unibox-icon is-read" title="Прочитано"><i data-lucide="mail-open"></i></span>';
}

const KIND_LABEL = { sent: "Ми написали", replied: "Відповідь", autoreplied: "Автовідповідь", bounced: "Не доставлено", unsubscribed: "Відписка" };
const FOLDER_ICON = { inbox: "inbox", auto: "bot", unsubscribed: "user-x", sent: "send", starred: "star", bounced: "mail-x" };

export const unibox = {
  channel: readChannel(),
  folder: "inbox",
  filters: { label: "", campaign: "", sender: "", q: "" },
  // Те, що зараз у полі пошуку: воно попереду filters.q, поки людина друкує.
  typed: "",
  offset: 0,
  list: null,
  // Для якого вибору (папка, фільтри, сторінка) прочитано `list`.
  listFor: "",
  thread: null,
  openKey: null,
  // Написане, що ще не пішло, — за розмовою: текст однієї людини не потрапляє в поле іншої.
  unsent: new Map(),
  sending: new Set(),
  selected: new Set(),
  notice: "",
  failed: "", // текст невдалої відправки: такий рядок червоний
  error: "",
  // Розмова, яку щойно відкрили: після читання екран стає на її останній лист.
  toLast: "",
  dismissed: new Set()
};

const CHANNELS = ["mail", "events"];

function readChannel() {
  try { const saved = window.localStorage.getItem(CHANNEL_KEY); return CHANNELS.includes(saved) ? saved : "mail"; } catch { return "mail"; }
}

function saveChannel(channel) {
  try { window.localStorage.setItem(CHANNEL_KEY, channel); } catch { /* лише зручність */ }
}

const listTurn = answerTurn();
const threadTurn = answerTurn();

onScreen("mail-inbox", {
  open: () => void openUnibox(),
  // Свіжа відповідь замість збереженої: міняються рядки й цифри, розмова й набране лишаються.
  fresh: () => void loadUniboxList(),
  warm: () => ["/api/esp/unibox?folder=inbox&offset=0", "/api/esp/inbox"]
});

async function openUnibox() {
  if (!document.getElementById("unibox")) return;
  renderUnibox();
  // І біля журналу: цифри папок стоять поруч.
  await loadUniboxList();
}

/** The letters or the mailboxes' journal — the two halves of this screen. */
export function showInboxChannel(channel) {
  unibox.channel = CHANNELS.includes(channel) ? channel : "mail";
  saveChannel(unibox.channel);
  renderUnibox();
}

function listPath() {
  const params = new URLSearchParams({ folder: unibox.folder, offset: String(unibox.offset) });
  for (const [key, value] of Object.entries(unibox.filters)) if (value) params.set(key, value);
  return `/api/esp/unibox?${params}`;
}

export async function loadUniboxList() {
  const mine = listTurn.next();
  const path = listPath();
  unibox.error = "";
  // Обрали іншу папку чи фільтр: рядки ще попередні, і список каже, що оновлюється.
  if (!unibox.list || unibox.listFor !== path) renderUnibox();
  try {
    const list = await api(path, { stale: true });
    if (!listTurn.is(mine)) return;
    unibox.list = list;
    unibox.offset = list.offset;
    unibox.listFor = listPath();
  } catch (error) {
    if (!listTurn.is(mine)) return;
    unibox.error = error?.status === 403 ? "Пошту бачить команда з правом читати відповіді — його дає адміністратор." : error?.message || "Вхідні листи не прочиталися.";
  }
  renderUnibox();
}

const listRow = (key) => unibox.list?.rows.find((row) => row.key === key);
/** Прочитана розмова, якщо це саме та, що відкрита. */
const shownThread = () => (unibox.thread?.thread.key === unibox.openKey ? unibox.thread : null);

async function openThread(key) {
  if (!key) return;
  if (!unibox.openKey) rememberListPlace();
  Object.assign(unibox, { openKey: key, toLast: key, notice: "" });
  // Хто це й про що, відомо з рядка: шапка стоїть одразу, листи доїжджають.
  if (listRow(key)) renderUnibox();
  await readThread(key);
}

/** Прочитати відкриту розмову (вперше чи ще раз після дії) і змінити на екрані лише нове. */
async function readThread(key) {
  const mine = threadTurn.next();
  let answer;
  try {
    answer = await api(`/api/esp/unibox/thread?key=${encodeURIComponent(key)}`);
  } catch (error) {
    if (!threadTurn.is(mine) || unibox.openKey !== key) return;
    const text = error?.message || "Розмова не відкрилась.";
    // Уже показана розмова лишається, і підсумок дії («Надіслано.») теж.
    if (shownThread()) {
      unibox.notice ||= text;
      return renderUnibox();
    }
    closeThread();
    unibox.notice = text;
    return renderUnibox();
  }
  // Поки розмова читалась, могли відкрити іншу: пізня відповідь на екран не стає.
  if (!threadTurn.is(mine) || unibox.openKey !== key) return;
  unibox.thread = answer;
  renderUnibox();
  if (unibox.toLast === key) {
    unibox.toLast = "";
    showLastLetter();
  }
  if (answer.thread.unread) await markRead(key);
}

async function markRead(key) {
  try {
    await api("/api/esp/unibox/read", { method: "POST", body: JSON.stringify({ key }) });
  } catch { return; }
  const row = listRow(key);
  if (!row?.unread) return;
  row.unread = false;
  // `counts.unread` — лише «Вхідні» (esp/unibox.mjs, inFolder), а розмова могла бути з іншої папки.
  if (row.human && !row.unsubscribed) unibox.list.counts.unread = Math.max(0, unibox.list.counts.unread - 1);
  renderUnibox();
}

function closeThread() {
  Object.assign(unibox, { openKey: null, thread: null, toLast: "", notice: "" });
  renderUnibox();
  restoreListPlace();
}

// ── прокрутка ─────────────────────────────────────────────────────────────

const listPlace = { page: 0, list: 0 };

function rememberListPlace() {
  listPlace.page = document.scrollingElement?.scrollTop || 0;
  listPlace.list = document.querySelector("#uniboxMail .unibox-list")?.scrollTop || 0;
}

function restoreListPlace() {
  const list = document.querySelector("#uniboxMail .unibox-list");
  if (list) list.scrollTop = listPlace.list;
  if (document.scrollingElement) document.scrollingElement.scrollTop = listPlace.page;
}

/** Останній лист і поле відповіді — на екрані; коротку розмову, що й так уміщається, не рухаємо (80 px — меню внизу на телефоні). */
function showLastLetter() {
  const thread = document.querySelector("#uniboxMail .unibox-thread");
  if (!thread || thread.getBoundingClientRect().bottom <= window.innerHeight - 80) return;
  thread.querySelector(".unibox-message:last-child")?.scrollIntoView({ block: "start" });
}

// ── малювання ─────────────────────────────────────────────────────────────

function shortDate(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const today = new Date();
  if (date.toDateString() === today.toDateString()) return date.toLocaleTimeString("uk-UA", { hour: "2-digit", minute: "2-digit" });
  return date.toLocaleDateString("uk-UA", { day: "numeric", month: "short", ...(date.getFullYear() === today.getFullYear() ? {} : { year: "numeric" }) });
}

function who(row) {
  return row.name || String(row.contact).split("@")[0];
}

function toolbarHtml() {
  if (unibox.channel !== "mail") return "";
  const list = unibox.list;
  const labels = list?.labels || {};
  const option = (value, text, current) => `<option value="${escapeAttr(value)}"${current === value ? " selected" : ""}>${escapeHtml(text)}</option>`;
  return `
    <label class="mail-search"><i data-lucide="search"></i><input type="search" id="uniboxSearch" placeholder="Пошук у листах: адреса, ім'я, компанія, тема, текст" value="${escapeAttr(unibox.typed)}" autocomplete="off" /></label>
    <select id="uniboxLabel" aria-label="Які листи">${option("", "Усі листи", unibox.filters.label)}${option("unread", "Непрочитані", unibox.filters.label)}${Object.entries(labels).map(([key, text]) => option(key, `Відповідь: ${text}`, unibox.filters.label)).join("")}</select>
    <select id="uniboxCampaign" aria-label="Кампанія">${option("", "Усі кампанії", unibox.filters.campaign)}${(list?.campaigns || []).map((row) => option(row.id, row.name, unibox.filters.campaign)).join("")}</select>
    <select id="uniboxSender" aria-label="Пошта">${option("", "Усі пошти", unibox.filters.sender)}${(list?.senders || []).map((email) => option(email, email, unibox.filters.sender)).join("")}</select>`;
}

function sideHtml() {
  const counts = unibox.list?.counts;
  const folders = unibox.list?.folders || { inbox: "Вхідні", auto: "Автовідповіді", unsubscribed: "Відписки", bounced: "Bounce", starred: "Із зірочкою", sent: "Надіслані" };
  const mail = Object.entries(folders).map(([key, text]) => {
    // Every folder says how many it holds (05.11: «не пише кількість вхідних із зірочкою і надісланих»).
    // Поки не прочитано — «—»: нуль означав би, що листів нема.
    const count = counts?.[key] ?? "—";
    const fresh = key === "inbox" && counts?.unread ? `<span class="unibox-new">${counts.unread} ${uaPlural(counts.unread, "новий", "нові", "нових")}</span> / ` : "";
    const active = unibox.channel === "mail" && unibox.folder === key;
    return `<button type="button" class="unibox-folder${active ? " is-active" : ""}" data-unibox-folder="${key}"${active ? ' aria-current="page"' : ""}><i data-lucide="${FOLDER_ICON[key]}"></i><span>${escapeHtml(text)}</span><b>${fresh}${count}</b></button>`;
  }).join("");
  return `
    <div class="mail-side-title">Пошта</div>
    ${mail}
    <button type="button" class="unibox-folder${unibox.channel === "events" ? " is-active" : ""}" data-unibox-events><i data-lucide="list-checks"></i><span>Журнал пошт</span></button>`;
}

function bannerHtml() {
  const problems = (unibox.list?.problems || []).filter((row) => !unibox.dismissed.has(row.code));
  return problems.map((row) => `
    <div class="mail-banner" role="status" data-key="problem:${escapeAttr(row.code)}">
      <i data-lucide="circle-alert"></i>
      <p>${escapeHtml(row.text)}</p>
      <button type="button" class="icon-button" data-unibox-dismiss="${escapeAttr(row.code)}" aria-label="Сховати" title="Сховати"><i data-lucide="x"></i></button>
    </div>`).join("");
}

function labelPill(label) {
  const labels = unibox.list?.labels || unibox.thread?.labels || {};
  return label ? `<span class="pill ${LABEL_TONE[label] || "tone-muted"}">${escapeHtml(labels[label] || label)}</span>` : "";
}

function listHtml() {
  const list = unibox.list;
  const retry = '<button type="button" class="text-button" data-unibox-refresh><i data-lucide="refresh-cw"></i><span>Повторити</span></button>';
  if (unibox.error && !list) return `<div class="empty-state"><span>${escapeHtml(unibox.error)}</span>${retry}</div>`;
  if (!list) return '<div class="mail-list-bar"><div class="mail-pager"><span>—</span></div></div><div class="empty-state" data-screen-pending>Читаємо вхідні листи...</div>';
  const rows = list.rows;
  const waiting = unibox.listFor !== listPath() && !unibox.error;
  const allChecked = rows.length > 0 && rows.every((row) => unibox.selected.has(row.key));
  const from = list.total ? list.offset + 1 : 0;
  const to = list.offset + rows.length;
  const picked = [...unibox.selected].filter((key) => rows.some((row) => row.key === key));
  const bar = `
    <div class="mail-list-bar">
      <input type="checkbox" id="uniboxAll" aria-label="Вибрати всі на сторінці"${allChecked ? " checked" : ""}${rows.length ? "" : " disabled"} />
      ${picked.length ? `
        <span class="unibox-picked">Вибрано: ${picked.length}</span>
        <button type="button" class="text-button" data-unibox-bulk="star"><i data-lucide="star"></i><span>Із зірочкою</span></button>
        <button type="button" class="text-button" data-unibox-bulk="unstar"><i data-lucide="star-off"></i><span>Зняти зірочку</span></button>
        <button type="button" class="text-button" data-unibox-bulk="read"><i data-lucide="mail-open"></i><span>Прочитано</span></button>`
        : `<button type="button" class="icon-button" data-unibox-refresh aria-label="Оновити" title="Оновити"><i data-lucide="refresh-cw"></i></button>`}
      <div class="mail-pager">
        <span>${waiting ? "Оновлюємо…" : `${from}–${to} з ${list.total}`}</span>
        <button type="button" class="icon-button" data-unibox-page="-1" aria-label="Попередня сторінка"${list.offset > 0 ? "" : " disabled"}><i data-lucide="chevron-left"></i></button>
        <button type="button" class="icon-button" data-unibox-page="1" aria-label="Наступна сторінка"${to < list.total ? "" : " disabled"}><i data-lucide="chevron-right"></i></button>
      </div>
    </div>`;
  const notice = `${unibox.error ? `<div class="mail-banner" role="status"><i data-lucide="circle-alert"></i><p>${escapeHtml(unibox.error)} Нижче — те, що прочитали раніше.</p>${retry}</div>` : ""}${noticeHtml()}`;
  if (!rows.length) {
    const filtered = Object.values(unibox.filters).some(Boolean);
    const empty = filtered ? "Під ці фільтри листів немає." : unibox.folder === "inbox" ? "Відповідей на холодні листи ще немає." : unibox.folder === "starred" ? "Зірочкою ще нічого не позначено." : unibox.folder === "bounced" ? "Недоставлених листів немає." : unibox.folder === "auto" ? "Автовідповідей немає." : unibox.folder === "unsubscribed" ? "Ніхто не відписався." : "Холодних листів ще не надсилали.";
    return `${bar}${notice}<div class="empty-state">${empty}</div>`;
  }
  return `${bar}${notice}<ul class="unibox-list" data-key="${escapeAttr(unibox.listFor)}">${rows.map((row) => `
    <li class="unibox-row${row.unread ? " is-unread" : ""}${unibox.selected.has(row.key) ? " is-picked" : ""}" data-key="${escapeAttr(row.key)}">
      <input type="checkbox" data-unibox-pick="${escapeAttr(row.key)}" aria-label="Вибрати розмову з ${escapeAttr(who(row))}"${unibox.selected.has(row.key) ? " checked" : ""} />
      <button type="button" class="unibox-star${row.starred ? " is-on" : ""}" data-unibox-star="${escapeAttr(row.key)}" aria-pressed="${row.starred}" aria-label="${row.starred ? "Зняти зірочку" : "Позначити зірочкою"}"><i data-lucide="star"></i></button>
      <button type="button" class="unibox-open" data-unibox-open="${escapeAttr(row.key)}">
        ${rowIconHtml(row)}
        <span class="unibox-who" title="${escapeAttr(row.company ? `${row.contact} · ${row.company}` : row.contact)}">${escapeHtml(who(row))}<small>${row.count}</small>${row.company ? `<span class="unibox-company">${escapeHtml(row.company)}</span>` : ""}</span>
        <span class="unibox-text"><span class="unibox-subject">${escapeHtml(row.subject || "(без теми)")}</span>${row.snippet ? `<span class="unibox-dot">•</span><span class="unibox-snippet">${escapeHtml(row.snippet)}</span>` : ""}</span>
        <span class="unibox-meta">${labelPill(row.label)}</span>
        <span class="unibox-date" title="${escapeAttr(new Date(row.lastAt).toLocaleString("uk-UA"))}">${escapeHtml(shortDate(row.lastAt))}</span>
      </button>
    </li>`).join("")}</ul>`;
}

function threadHtml() {
  const answer = shownThread();
  const row = answer?.thread || listRow(unibox.openKey);
  if (!row) return '<div class="empty-state">Відкриваємо розмову...</div>';
  return `
    <div class="mail-list-bar">
      <button type="button" class="text-button" data-unibox-back><i data-lucide="arrow-left"></i><span>До списку</span></button>
      <button type="button" class="unibox-star${row.starred ? " is-on" : ""}" data-unibox-star="${escapeAttr(row.key)}" aria-pressed="${row.starred}" aria-label="${row.starred ? "Зняти зірочку" : "Позначити зірочкою"}"><i data-lucide="star"></i></button>
    </div>
    <div class="unibox-thread" data-key="${escapeAttr(row.key)}">
      <header>
        <h2>${escapeHtml(row.subject || "(без теми)")}</h2>
        <p>${escapeHtml(row.name || row.contact)}${row.company ? ` · ${escapeHtml(row.company)}` : ""} · ${escapeHtml(row.contact)} · пише ${escapeHtml(row.sender)}${row.campaignName ? ` · кампанія «${escapeHtml(row.campaignName)}»` : ""}</p>
      </header>
      ${answer ? lettersHtml(answer) : `<div class="empty-state">Читаємо листи...</div>${noticeHtml()}`}
    </div>`;
}

/** Підсумок дії: у розмові над полем відповіді, бо під кнопкою його не видно без прокрутки. */
function noticeHtml() {
  if (!unibox.notice) return "";
  const bad = unibox.notice === unibox.failed;
  return `<p class="esp-notice${bad ? " is-bad" : ""}" data-key="notice" role="${bad ? "alert" : "status"}">${escapeHtml(unibox.notice)}</p>`;
}

function lettersHtml(answer) {
  const row = answer.thread;
  const labels = answer.labels || {};
  const sending = unibox.sending.has(row.key);
  const messages = row.messages.map((message) => `
    <li class="unibox-message is-${message.direction}">
      <div class="unibox-message-head">
        <strong>${message.direction === "out" ? escapeHtml(row.sender) : escapeHtml(row.name ? `${row.name} <${row.contact}>` : row.contact)}</strong>
        <span>${escapeHtml(KIND_LABEL[message.kind] || message.kind)}${message.code ? ` · ${escapeHtml(message.code)}` : ""}${message.step != null ? ` · лист ${message.step + 1}` : ""}</span>
        <time>${escapeHtml(new Date(message.at).toLocaleString("uk-UA", { dateStyle: "medium", timeStyle: "short" }))}</time>
      </div>
      ${message.subject && message.subject !== row.subject ? `<p class="unibox-message-subject">${escapeHtml(message.subject)}</p>` : ""}
      ${message.text ? `<pre>${escapeHtml(message.text)}</pre>` : ""}
      ${message.kind === "replied" && message.gmailId ? `<div class="unibox-labels"><span>Мітка:</span>${Object.entries(labels).map(([key, text]) => `<button type="button" class="pill ${message.label === key ? LABEL_TONE[key] : "tone-muted"}" data-unibox-label="${escapeAttr(key)}" data-gmail="${escapeAttr(message.gmailId)}" aria-pressed="${message.label === key}">${escapeHtml(text)}</button>`).join("")}${message.labelBy && message.labelBy !== "rule" ? `<small>виправив ${escapeHtml(message.labelBy)}</small>` : ""}</div>` : ""}
    </li>`).join("");
  const hint = answer.mode === "stub"
    ? (answer.replyOnStub ? "Тестовий цикл на заглушці: відповідь запишеться, у мережу не піде." : "Пошту ще не підключено — відповідь не піде.")
    : answer.liveSend ? `Піде справжній лист із ${row.sender} у цьому ж треді.` : "Відправка вимкнена до приймання ESP 11 — шлюз відповідь відхилить.";
  return `
      <ul class="unibox-messages">${messages}</ul>
      ${noticeHtml()}
      ${row.unsubscribed ? '<p class="mail-banner"><i data-lucide="ban"></i><span>Людина відписалась — відповідати не можна.</span></p>' : `
      <form class="unibox-reply" id="uniboxReply" data-key="${escapeAttr(row.key)}" data-contact="${escapeAttr(row.contact)}">
        <textarea id="uniboxReplyText" rows="5" placeholder="Відповідь піде з ${escapeAttr(row.sender)} у цьому ж треді, простим текстом із підписом."${sending ? " readonly" : ""}>\n${escapeHtml(unibox.unsent.get(row.key) || "")}</textarea>
        <div class="unibox-reply-bar">
          <small>${escapeHtml(hint)}</small>
          <button class="primary-button" type="submit"${sending ? " disabled" : ""}><i data-lucide="send"></i><span>Відповісти</span></button>
        </div>
      </form>`}`;
}

export function renderUnibox() {
  const toolbar = document.getElementById("uniboxToolbar");
  const side = document.getElementById("uniboxSide");
  const mail = document.getElementById("uniboxMail");
  const events = document.getElementById("uniboxEvents");
  if (!toolbar || !side || !mail) return;
  const onMail = unibox.channel === "mail";
  toolbar.hidden = !onMail;
  patchHtml(toolbar, toolbarHtml());
  patchHtml(side, sideHtml());
  if (events) events.hidden = unibox.channel !== "events";
  mail.hidden = !onMail;
  if (onMail) patchHtml(mail, `${bannerHtml()}<div class="mail-main" data-key="${escapeAttr(unibox.openKey || "list")}">${unibox.openKey ? threadHtml() : listHtml()}</div>`);
  refreshIcons(document.getElementById("unibox"));
}

// ── дії ───────────────────────────────────────────────────────────────────

async function mark(path, keys, extra = {}) {
  try {
    await api(`/api/esp/unibox/${path}`, { method: "POST", body: JSON.stringify({ keys, ...extra }) });
    unibox.notice = "";
    return true;
  } catch (error) {
    unibox.notice = error?.status === 403 ? "Зірочки ставить той, хто має право відповідати на листи." : error?.message || "Не вдалося.";
    return false;
  }
}

const root = () => document.getElementById("unibox");

root()?.addEventListener("click", async (event) => {
  const target = event.target;
  const folder = target.closest("[data-unibox-folder]")?.dataset.uniboxFolder;
  if (folder) {
    Object.assign(unibox, { channel: "mail", folder, offset: 0, openKey: null, thread: null });
    unibox.selected.clear();
    saveChannel("mail");
    renderUnibox();
    return loadUniboxList();
  }
  if (target.closest("[data-unibox-events]")) return showInboxChannel("events");
  const dismiss = target.closest("[data-unibox-dismiss]")?.dataset.uniboxDismiss;
  if (dismiss) { unibox.dismissed.add(dismiss); return renderUnibox(); }
  if (target.closest("[data-unibox-refresh]")) return loadUniboxList();
  const page = target.closest("[data-unibox-page]")?.dataset.uniboxPage;
  if (page) {
    unibox.offset = Math.max(0, unibox.offset + Number(page) * (unibox.list?.limit || 50));
    unibox.selected.clear();
    return loadUniboxList();
  }
  const star = target.closest("[data-unibox-star]");
  if (star) {
    const on = star.getAttribute("aria-pressed") !== "true";
    const key = star.dataset.uniboxStar;
    if (await mark("star", [key], { on })) {
      // Лише зірочка: розмова з набраною відповіддю стоїть, як стояла.
      for (const row of [listRow(key), unibox.thread?.thread]) if (row?.key === key) row.starred = on;
    }
    renderUnibox();
    return loadUniboxList();
  }
  const bulk = target.closest("[data-unibox-bulk]")?.dataset.uniboxBulk;
  if (bulk) {
    const keys = [...unibox.selected];
    if (bulk === "read") await mark("read", keys);
    else await mark("star", keys, { on: bulk === "star" });
    unibox.selected.clear();
    return loadUniboxList();
  }
  const open = target.closest("[data-unibox-open]")?.dataset.uniboxOpen;
  if (open) return openThread(open);
  if (target.closest("[data-unibox-back]")) { closeThread(); return loadUniboxList(); }
  const label = target.closest("[data-unibox-label]");
  if (label) {
    const key = unibox.openKey;
    let notice = "";
    try {
      await api("/api/esp/conversations/label", { method: "POST", body: JSON.stringify({ gmailId: label.dataset.gmail, label: label.dataset.uniboxLabel }) });
    } catch (error) {
      notice = error?.status === 403 ? "Мітку виправляє той, хто має право відповідати на листи." : error?.message || "Мітка не змінилась.";
    }
    // За цей час могли відкрити іншу розмову — її не чіпаємо.
    if (!key || unibox.openKey !== key) return;
    unibox.notice = notice;
    renderUnibox();
    return readThread(key);
  }
});

root()?.addEventListener("change", (event) => {
  const target = event.target;
  const filter = { uniboxLabel: "label", uniboxCampaign: "campaign", uniboxSender: "sender" }[target.id];
  if (filter) {
    unibox.filters[filter] = target.value;
    Object.assign(unibox, { offset: 0, openKey: null, thread: null });
    return loadUniboxList();
  }
  if (target.id === "uniboxAll") {
    for (const row of unibox.list?.rows || []) target.checked ? unibox.selected.add(row.key) : unibox.selected.delete(row.key);
    return renderUnibox();
  }
  const pick = target.dataset?.uniboxPick;
  if (pick) {
    target.checked ? unibox.selected.add(pick) : unibox.selected.delete(pick);
    renderUnibox();
  }
});

let searchTimer = null;
root()?.addEventListener("input", (event) => {
  if (event.target.id !== "uniboxSearch") return;
  unibox.typed = event.target.value;
  window.clearTimeout(searchTimer);
  searchTimer = window.setTimeout(() => {
    unibox.filters.q = unibox.typed.trim();
    Object.assign(unibox, { offset: 0, openKey: null, thread: null });
    void loadUniboxList();
  }, 300);
});

root()?.addEventListener("submit", async (event) => {
  if (event.target.id !== "uniboxReply") return;
  event.preventDefault();
  // Лист іде людині, чия розмова на екрані з цим полем, а не тій, яку саме відкривають.
  const { key, contact } = event.target.dataset;
  const text = document.getElementById("uniboxReplyText")?.value || "";
  if (!key || unibox.sending.has(key)) return;
  unibox.sending.add(key);
  unibox.unsent.set(key, text);
  // Поле й кнопка замкнені, доки лист іде. Це малювання ще й дає полю надісланий текст «від екрана»:
  // тоді порожнє значення після відправки для patchHtml нове, і поле очищається навіть із фокусом.
  renderUnibox();
  let notice;
  let sent = false;
  try {
    const answer = await api("/api/esp/conversations/reply", { method: "POST", body: JSON.stringify({ key, contact, text }) });
    unibox.unsent.delete(key);
    sent = true;
    notice = answer.stub ? "Записано як надіслане через заглушку — у мережу не пішло." : "Надіслано.";
  } catch (error) {
    notice = error?.message || "Відповідь не пішла.";
  }
  unibox.sending.delete(key);
  // За цей час могли перейти до іншої людини: тоді рядок каже, про кого він, і її поле не чіпає.
  const here = unibox.openKey === key;
  unibox.notice = here ? notice : `${contact}: ${notice}`;
  unibox.failed = sent ? "" : unibox.notice;
  // Поле порожнє одразу після відправки, а не коли перечитається розмова.
  renderUnibox();
  if (sent && here) await readThread(key);
});

// Набране лишається за своєю розмовою, коли екран перемальовується чи відкривають іншу.
root()?.addEventListener("input", (event) => {
  if (event.target.id !== "uniboxReplyText") return;
  const key = event.target.form?.dataset.key;
  if (key) unibox.unsent.set(key, event.target.value);
});
