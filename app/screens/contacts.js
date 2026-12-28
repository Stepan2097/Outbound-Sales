// Контакти — the CRM and one helper: pick a folder, find a person in it, open
// their card. The card is what the CRM says about them, what the warm-up has done
// with them on LinkedIn (where their request stands, and the conversation), and
// a small form that has the model write them three drafts: LinkedIn, email and
// Telegram.

import {
  HISTORY_EVENT_LABEL, answerTurn, api, escapeAttr, escapeHtml, linkIfUrl, onScreen, patchHtml, refreshIcons, relativeTime, setText, uaPlural
} from "../core.js";
import { cachedRead, onCacheReset, onReadsInvalidated, recallScreen, rememberScreen } from "../cache.js";
import { loadPitchProducts, pitchProducts } from "../pitch-products.js";
import { pitchProductOptions } from "../pitch-options.js";
import { frameUsedHtml } from "./triage-frames.js";
import {
  WARMUP_OUTREACH_LABEL, WARMUP_OUTREACH_TONE, warmupApi
} from "../screens/warmup-accounts.js";

// CRM опитується, коли на неї дивляться, але не частіше за раз на хвилину: кнопки
// «Оновити» тут нема, тож нова папка чи нова людина з'являється, коли повертаєшся
// на екран, а не коли пам'ятаєш, що її треба шукати.
// Продукт чернеток — картки «Смислів» (16.10), той самий список, що в кампаніях.
onScreen("contacts", { open: () => {
  // Картка вже може стояти (збережена людина), тож продукти стають у форму, щойно прийшли.
  void loadPitchProducts().then(() => { if (selectedContactId) renderContactCard(); });
  void openContactsScreen();
} });

const CONTACTS_STALE_MS = 60_000;

async function openContactsScreen() {
  // After a reload the last folder, page and person are drawn at once from this
  // tab's memory (`app/cache.js`); being as old as they are, they are also stale,
  // so the CRM is read again right behind them.
  // «…/#contacts/<id>» — одна людина відкривається одразу (таск 92abd9df: показати збережене без підготовки);
  // вона сильніша за збережену, тож адреса читається до пам'яті.
  const linked = String(globalThis.location?.hash || "").match(/^#contacts\/([\w-]+)/)?.[1];
  const recalled = recallContacts();
  const stale = Date.now() - contactsLoadedAt > CONTACTS_STALE_MS;
  if (linked) takeContact(linked);
  if (recalled || linked) renderContacts();
  // Картка не чекає на папки. Мить паузи — для showContactCard: він відкриває екран і
  // тут-таки свою людину, і попередню тоді читати ні до чого.
  const before = contactReads.cardMine;
  const card = Promise.resolve().then(() => (selectedContactId && !contactDraftsBusy && contactReads.cardMine === before ? openContact(selectedContactId) : null));
  try {
    await loadContactFolders({ force: stale });
  } catch {
    // Помилку CRM уже видно в самому списку (contactsError).
  }
  await card;
}

// Контакти CRM. Папка на двадцять дві тисячі людей не їздить у /api/state, тож
// сторінка тримає свою сторінку списку й вибрану людину.
let contactFolders = [];

let contactFoldersLoaded = false;

let contactFolderId = null;

// Власний випадаючий список папок (власник 16.10: «отут кастомний дроп давн»):
// відкритий він чи ні, що набрано в його пошуку, і який рядок підсвічено стрілками.
let contactFolderMenuOpen = false;

let contactFolderQuery = "";

let contactFolderActive = 0;

// What the folder button shows: redrawn only when it changes, so a click on its
// text does not lose the element it landed on.
let contactFolderButtonHtml = "";

let crmContactRows = [];

let contactTotal = 0;

let contactOffset = 0;

let contactSearch = "";

let selectedContactId = null;

let contactRecord = null;

// Чия картка зараз у стані (запис, чернетки, форма). Та сама людина відкривається ще
// раз — показане лишається до нової відповіді; інша — починає з чистого.
let contactOpenId = "";

// Рядок списку цієї людини: картка стоїть із нього, поки CRM віддає повний запис.
let contactPreview = null;

let contactCardError = "";

// «Додаткові поля CRM» відкриті: перемальовування їх не закриває.
let contactCustomOpen = false;

// Запит, наші повідомлення і відповіді. Читається з прогріву окремо від картки,
// бо картка — з CRM, і одна не має чекати на другу.
let contactHistory = null;

let contactHistoryFor = "";

let contactHistoryNotice = "";

// Де ця людина в запрошеннях LinkedIn: рядок підходу, який віддає історія. Null —
// запитів із цього простору їй не було.
let contactOutreach = null;
/** Хронологія пошти (ESP) цієї людини: спроби з точним текстом, відповіді, відписки. Ключ — адреса. */
let contactMail = null;
let contactMailFor = "";
let contactMailNotice = "";

// Повідомлення, які модель написала цій людині: лист, Telegram і два тексти для
// LinkedIn. Сервер зберігає їх на людину, тож вони чекають на картці, поки їх
// не напишуть наново.
let contactDrafts = null;
// «Перед розмовою», зібране на Головній, — картка контакту лише показує (таск 92abd9df).
let contactBeforeCall = null;

let contactDraftsBusy = false;

let contactDraftsError = "";

// Що вибрано у формі чернеток для відкритої людини. Картка перемальовується, коли
// приходить листування чи статус запиту, тож значення полів тримаються тут, а не
// в елементах: інакше напівнаписане «що врахувати» зникало б посеред речення.
// Порожнє поле означає «ще не вибирали» — тоді діє значення за замовчуванням.
let contactDraftForm = { productId: "", language: "", instruction: "" };

// Коли CRM читали востаннє; нуль — ще ні.
let contactsLoadedAt = 0;

let contactsRecalled = false;

// Остання прочитана сторінка списку разом із запитом, на який вона відповідь: за
// ним видно, чи рядки на екрані ще ті, що просять, і лише таку пару запам'ятовують.
let contactListShown = null;

/** Папки, сторінка списку й вибрана людина, як їх востаннє показали, — щоб після перезавантаження екран не стояв порожній. */
function rememberContacts() {
  if (contactsError || !contactFoldersLoaded || !contactListShown) return;
  const { path, ...list } = contactListShown;
  rememberScreen("contacts", {
    folders: contactFolders, foldersAt: contactsLoadedAt, ...list, selectedId: selectedContactId,
    card: contactRecord ? { contact: contactRecord, drafts: contactDrafts, beforeCall: contactBeforeCall } : null
  });
}

function recallContacts() {
  if (contactsRecalled) return false;
  contactsRecalled = true;
  if (contactFoldersLoaded) return false;
  const saved = recallScreen("contacts")?.value;
  if (!Array.isArray(saved?.folders) || !saved.folders.length) return false;
  contactFolders = saved.folders;
  contactFoldersLoaded = true;
  contactFolderId = saved.folderId || null;
  crmContactRows = Array.isArray(saved.rows) ? saved.rows : [];
  contactTotal = Number(saved.total) || 0;
  contactOffset = Number(saved.offset) || 0;
  contactSearch = String(saved.search || "");
  contactsLoadedAt = Number(saved.foldersAt) || 0;
  contactListShown = { path: contactPagePath(), folderId: contactFolderId, rows: crmContactRows, total: contactTotal, offset: contactOffset, search: contactSearch };
  if (saved.selectedId && !selectedContactId) {
    takeContact(saved.selectedId);
    if (String(saved.card?.contact?.id ?? "") === selectedContactId) {
      contactRecord = saved.card.contact;
      contactDrafts = saved.card.drafts || null;
      contactBeforeCall = saved.card.beforeCall || null;
      takeDraftForm();
    }
  }
  // Пошук, з яким цю сторінку читали, стоїть і в полі — інакше список і поле
  // говорили б різне.
  const input = document.getElementById("contactSearchInput");
  if (input) input.value = contactSearch;
  return true;
}

let contactsLoading = false;

let contactsError = "";

// A request belongs to a selection and an authenticated session, not merely
// to a contact ID: A → B → A must not accept the first A's late answer.
const contactReads = {
  session: 0, folders: null, pageController: null, pageKey: "", pagePromise: null,
  pageTurn: answerTurn(), cardController: null, cardTurn: answerTurn(), cardMine: 0, historyGeneration: 0,
  mailGeneration: 0
};

onCacheReset(resetContacts);
onReadsInvalidated((prefix) => {
  if (!prefix || prefix.startsWith("contacts:")) contactsLoadedAt = 0;
});

function resetContacts() {
  contactReads.session += 1;
  contactReads.pageTurn.next();
  contactReads.cardMine = contactReads.cardTurn.next();
  contactReads.historyGeneration += 1;
  contactReads.mailGeneration += 1;
  contactReads.pageController?.abort();
  contactReads.cardController?.abort();
  contactReads.folders = null;
  contactReads.pagePromise = null;
  contactReads.pageKey = "";
  window.clearTimeout(contactSearchTimer);
  contactFolders = [];
  contactFoldersLoaded = false;
  contactFolderId = null;
  contactFolderMenuOpen = false;
  contactFolderQuery = "";
  crmContactRows = [];
  contactTotal = 0;
  contactOffset = 0;
  contactSearch = "";
  contactListShown = null;
  selectedContactId = null;
  contactOpenId = "";
  contactPreview = null;
  contactCardError = "";
  contactCustomOpen = false;
  contactRecord = null;
  contactBeforeCall = null;
  contactHistory = null;
  contactHistoryFor = "";
  contactHistoryNotice = "";
  contactOutreach = null;
  contactMail = null;
  contactMailFor = "";
  contactMailNotice = "";
  contactDrafts = null;
  contactDraftsBusy = false;
  contactDraftsError = "";
  contactDraftForm = { productId: "", language: "", instruction: "" };
  contactsLoadedAt = 0;
  contactsRecalled = false;
  contactsLoading = false;
  contactsError = "";
  const input = document.getElementById("contactSearchInput");
  if (input) input.value = "";
}

function historyEntryHtml(entry) {
  const when = entry.at ? relativeTime(entry.at) : "";
  const exact = entry.at ? new Date(entry.at).toLocaleString("uk-UA", { dateStyle: "short", timeStyle: "short" }) : "";

  if (entry.kind === "invite") {
    return `
      <li class="history-entry is-invite">
        <div class="history-when" title="${escapeAttr(when)}">${escapeHtml(exact || when)}</div>
        <div class="history-body">
          <strong>${escapeHtml(HISTORY_EVENT_LABEL[entry.event] || entry.event)}</strong>
          ${entry.accountLabel ? `<small class="is-muted">${entry.event === "invite.accepted" ? "на" : "з"} акаунта ${escapeHtml(entry.accountLabel)}</small>` : ""}
          ${entry.meta?.note ? `<pre>${escapeHtml(entry.meta.note)}</pre>` : ""}
        </div>
      </li>
    `;
  }

  const mine = entry.direction === "out";
  return `
    <li class="history-entry ${mine ? "is-out" : "is-in"}">
      <div class="history-when" title="${escapeAttr(exact)}">${escapeHtml(when)}</div>
      <div class="history-body">
        <strong>${mine ? "Ми написали" : "Прийшло у відповідь"}</strong>
        <pre>${escapeHtml(entry.body || "")}</pre>
        <small class="is-muted">${[
          entry.accountLabel ? `${mine ? "з" : "на"} ${escapeHtml(entry.accountLabel)}` : "",
          entry.truncated ? "обрізано" : "",
          entry.matchedBy === "name_or_slug" ? "збіг за імʼям" : ""
        ].filter(Boolean).join(" · ")}</small>
      </div>
    </li>
  `;
}

function contactLinkedInLink(value) {
  const text = String(value || "").trim();
  try {
    const url = new URL(/^https?:\/\//i.test(text) ? text : `https://${text.replace(/^\/\//, "")}`);
    if (!["http:", "https:"].includes(url.protocol) || !(url.hostname === "linkedin.com" || url.hostname.endsWith(".linkedin.com"))) return "—";
    return `<a href="${escapeAttr(url.href)}" target="_blank" rel="noopener noreferrer">Відкрити LinkedIn</a>`;
  } catch { return "—"; }
}

/**
 * Контакти: папка CRM, людина в ній, її картка.
 *
 * CRM — чужа база, тож сторінка нічого в ній не змінює: читає папку й картку.
 * Стан тримається тут, а не в /api/state: папка на двадцять дві тисячі людей не
 * має їздити в кожній відповіді сервера.
 */
const CONTACT_PAGE_SIZE = 25;

const CONTACT_FOLDER_SYSTEM_HINT = {
  friends: "усі друзі наших LinkedIn-акаунтів — і ті, хто вже є в інших папках",
  inbox: "ті, хто написав нашим LinkedIn-акаунтам"
};

/**
 * Папки в тому порядку, в якому їх показує список: спершу ті, що наповнює сама
 * система (друзі LinkedIn-акаунтів, вхідні розмови), далі решта, як віддала CRM
 * (найбільші першими). Пошук — за частиною назви, без огляду на регістр.
 */
function contactFolderGroups() {
  const terms = contactFolderQuery.toLowerCase().split(/\s+/).filter(Boolean);
  const shown = contactFolders.filter((folder) => {
    const name = String(folder.name || "").toLowerCase();
    return terms.every((term) => name.includes(term));
  });
  const order = { friends: 0, inbox: 1 };
  const system = shown.filter((folder) => folder.system).sort((left, right) => (order[left.system] ?? 9) - (order[right.system] ?? 9));
  const rest = shown.filter((folder) => !folder.system);
  return [
    ...(system.length ? [{ label: "Наповнює система", folders: system }] : []),
    ...(rest.length ? [{ label: system.length ? "Папки CRM" : "", folders: rest }] : [])
  ];
}

function contactFolderOptionHtml(folder, index) {
  const chosen = folder.id === contactFolderId;
  const count = Number(folder.contactCount) || 0;
  return `<button type="button" class="folder-picker-option ${chosen ? "is-chosen" : ""} ${index === contactFolderActive ? "is-active" : ""}" role="option" aria-selected="${chosen}" data-folder="${escapeAttr(folder.id)}">
    <span class="folder-picker-option-main">
      <span class="folder-picker-option-name">${escapeHtml(folder.name || "Без назви")}</span>
      ${folder.system ? `<span class="folder-picker-option-hint">${escapeHtml(CONTACT_FOLDER_SYSTEM_HINT[folder.system] || "")}</span>` : ""}
    </span>
    <span class="folder-picker-option-count">${count.toLocaleString("uk-UA")}</span>
  </button>`;
}

/** Кнопка з вибраною папкою і, коли відкрито, список із пошуком. */
function renderContactFolderPicker() {
  const button = document.getElementById("contactFolderButton");
  const menu = document.getElementById("contactFolderMenu");
  const options = document.getElementById("contactFolderOptions");
  if (!button || !menu || !options) return;
  const folder = contactFolders.find((item) => item.id === contactFolderId);
  const count = Number(folder?.contactCount) || 0;
  button.disabled = !contactFolders.length;
  button.setAttribute?.("aria-expanded", String(contactFolderMenuOpen && contactFolders.length > 0));
  const buttonHtml = folder
    ? `<span class="folder-picker-name">${escapeHtml(folder.name || "Без назви")}</span><span class="folder-picker-count">${count.toLocaleString("uk-UA")} ${uaPlural(count, "контакт", "контакти", "контактів")}</span><i data-lucide="chevron-down"></i>`
    : `<span class="folder-picker-name is-placeholder">${contactFolders.length ? "Вибери папку" : contactsLoading ? "Читаємо CRM..." : "Папок не знайдено"}</span><i data-lucide="chevron-down"></i>`;
  if (buttonHtml !== contactFolderButtonHtml || !button.innerHTML) {
    contactFolderButtonHtml = buttonHtml;
    button.innerHTML = buttonHtml;
    refreshIcons(button);
  }
  menu.hidden = !(contactFolderMenuOpen && contactFolders.length);
  if (menu.hidden) return;
  const groups = contactFolderGroups();
  const total = groups.reduce((sum, group) => sum + group.folders.length, 0);
  contactFolderActive = Math.min(Math.max(contactFolderActive, 0), Math.max(total - 1, 0));
  let index = 0;
  patchHtml(options, total
    ? groups.map((group) => `${group.label ? `<div class="folder-picker-group">${escapeHtml(group.label)}</div>` : ""}${group.folders.map((item) => contactFolderOptionHtml(item, index++)).join("")}`).join("")
    : `<div class="folder-picker-empty">Немає папки «${escapeHtml(contactFolderQuery.trim())}»</div>`);
}

function contactFolderShown() {
  return contactFolderGroups().flatMap((group) => group.folders);
}

function setContactFolderMenu(open) {
  contactFolderMenuOpen = open && contactFolders.length > 0;
  contactFolderQuery = "";
  const query = document.getElementById("contactFolderQuery");
  if (query) query.value = "";
  // Відкритий — підсвічено вибрану папку, щоб Enter нічого не міняв.
  contactFolderActive = Math.max(0, contactFolderShown().findIndex((folder) => folder.id === contactFolderId));
  renderContactFolderPicker();
  if (contactFolderMenuOpen) {
    refreshIcons(document.getElementById("contactFolderMenu"));
    query?.focus?.();
    // The chosen folder in view, however far down the list it is.
    document.querySelector?.("#contactFolderOptions .is-chosen")?.scrollIntoView?.({ block: "nearest" });
  }
}

async function chooseContactFolder(folderId) {
  setContactFolderMenu(false);
  document.getElementById("contactFolderButton")?.focus?.();
  if (!folderId || folderId === contactFolderId) return;
  await selectContactFolder(folderId);
}

function renderContacts() {
  const folderSelect = document.getElementById("contactFolderSelect");
  if (!folderSelect) return;

  // Папка — випадаючий список із кількістю людей; поки CRM мовчить, у ньому
  // стоїть підказка, а не порожній прямокутник.
  folderSelect.innerHTML = contactFolders.length
    ? contactFolders.map((folder) =>
      `<option value="${escapeAttr(folder.id)}"${folder.id === contactFolderId ? " selected" : ""}>${escapeHtml(folder.name || "Без назви")} · ${folder.contactCount} ${uaPlural(folder.contactCount, "контакт", "контакти", "контактів")}</option>`).join("")
    : `<option value="">${contactsLoading ? "Читаємо CRM..." : "Папок не знайдено"}</option>`;
  folderSelect.disabled = !contactFolders.length;
  renderContactFolderPicker();

  const folder = contactFolders.find((item) => item.id === contactFolderId);
  setText(
    "contactListSubtitle",
    folder
      ? `${contactTotal} ${uaPlural(contactTotal, "контакт", "контакти", "контактів")}${contactSearch ? ` за запитом «${contactSearch}»` : ""}`
      : "Вибери папку, щоб побачити людей"
  );

  // Невдале оновлення не ховає людей, яких уже показано: пояснення стає над ними.
  const problem = contactsError ? contactProblemHtml(contactsError, "data-contacts-again") : "";
  patchHtml(document.getElementById("crmContactList"), crmContactRows.length
    ? problem + crmContactRows.map((contact) => `
        <article class="contact-row ${String(contact.id) === String(selectedContactId) ? "active" : ""}" data-key="${escapeAttr(contact.id)}" data-contact="${escapeAttr(contact.id)}">
          <strong>${escapeHtml(contact.name || "Без імені")}</strong>
          <span>${escapeHtml([contact.position, contact.company].filter(Boolean).join(" · ") || "посада і компанія невідомі")}</span>
          <small>${escapeHtml([contact.country, contact.lead_status].filter(Boolean).join(" · "))}${contactChannelHint(contact)}</small>
        </article>
      `).join("")
    : `<div class="empty-state">${problem || (contactsLoading ? "Читаємо контакти..." : contactFolderId ? "У цій папці нічого не знайшлося" : "Папку не вибрано")}</div>`);

  const from = contactTotal ? contactOffset + 1 : 0;
  const to = Math.min(contactOffset + CONTACT_PAGE_SIZE, contactTotal);
  patchHtml(document.getElementById("contactPager"), contactTotal > CONTACT_PAGE_SIZE
    ? `
      <button type="button" id="contactPrevBtn" ${contactOffset === 0 ? "disabled" : ""}><i data-lucide="chevron-left"></i><span>Назад</span></button>
      <span>${from}–${to} з ${contactTotal}</span>
      <button type="button" id="contactNextBtn" ${to >= contactTotal ? "disabled" : ""}><span>Далі</span><i data-lucide="chevron-right"></i></button>
    `
    : "");

  renderContactCard();
  refreshIcons();
}

/** Що не прочиталось, одним реченням, і кнопка, яка читає саме це ще раз. */
function contactProblemHtml(text, again) {
  return `<p class="contact-problem" role="status"><span>${escapeHtml(text)}</span> <button type="button" class="text-button" ${again}>Повторити</button></p>`;
}

/** Якими каналами до цієї людини взагалі можна дотягнутися. */
function contactChannelHint(contact = {}) {
  const channels = [
    contact.email ? "пошта" : "",
    contact.linkedin ? "LinkedIn" : "",
    contact.telegram ? "Telegram" : "",
    contact.phone ? "телефон" : ""
  ].filter(Boolean);
  return channels.length ? ` · ${escapeHtml(channels.join(", "))}` : "";
}

const contactFieldLabels = {
  company: "Компанія",
  position: "Посада",
  country: "Країна",
  category: "Категорія",
  lead_status: "Статус ліда",
  lifecycle_stage: "Стадія",
  email: "Пошта",
  phone: "Телефон",
  telegram: "Telegram",
  linkedin: "LinkedIn",
  facebook: "Facebook",
  instagram: "Instagram",
  twitter: "Twitter",
  website: "Сайт",
  created_at: "Доданий у CRM"
};

/**
 * Де людина в запрошеннях LinkedIn, одним словом на картці. Це відповідь
 * прогріву, не CRM, тому поки вона йде — «…», а коли прогрів мовчить — «—»:
 * «запиту не було» є твердженням, і його не можна вимовити, не знаючи.
 */
function contactRequestPill() {
  if (contactHistoryNotice && !contactHistory) {
    return { text: "—", tone: "tone-muted", title: "Прогрів не відповів, тож про запит нічого не відомо" };
  }
  if (!contactHistory) {
    return { text: "…", tone: "tone-muted", title: "Читаємо листування" };
  }
  const status = contactOutreach?.status;
  if (!status) {
    return { text: "запиту не було", tone: "tone-muted", title: "З цього простору цій людині запитів у LinkedIn не ставили" };
  }
  return { text: WARMUP_OUTREACH_LABEL[status] || status, tone: WARMUP_OUTREACH_TONE[status] || "tone-muted", title: "Де ця людина в запрошеннях LinkedIn" };
}

function renderContactPill() {
  const pill = document.getElementById("contactCardPill");
  if (!pill) return;
  const { text, tone, title } = contactRequestPill();
  pill.className = `pill ${tone}`;
  pill.textContent = text;
  pill.title = title;
}

/** Людина на картці: повний запис, а доки його нема — те, що є в рядку списку. */
function contactShown() {
  if (contactRecord) return contactRecord;
  if (!selectedContactId) return null;
  contactPreview ||= crmContactRows.find((row) => String(row.id) === selectedContactId) || null;
  return contactPreview || { id: selectedContactId };
}

// Поля, під які місце стоїть одразу, коли про людину ще нічого не прочитано.
const CONTACT_FIRST_FIELDS = ["company", "position", "country", "email", "phone", "linkedin"];

function contactFieldsHtml(contact) {
  const partial = !contactRecord;
  const rows = Object.entries(contactFieldLabels).map(([key, label]) => {
    // У рядку списку LinkedIn може бути сторінкою компанії: профіль людини знає лише повний запис.
    const value = partial && key === "linkedin" ? "" : contact[key];
    const awaited = partial && (contactPreview ? key === "linkedin" && contactPreview.linkedin : CONTACT_FIRST_FIELDS.includes(key));
    if (!value) return awaited ? `<div><dt>${escapeHtml(label)}</dt><dd>—</dd></div>` : "";
    const text = key === "created_at" ? new Date(value).toLocaleDateString([], { dateStyle: "medium" }) : String(value);
    return `<div><dt>${escapeHtml(label)}</dt><dd>${key === "linkedin" ? contactLinkedInLink(text) : linkIfUrl(text)}</dd></div>`;
  }).join("");
  if (rows) return rows;
  return partial ? "" : "<div><dt>Порожньо</dt><dd>CRM не знає про цю людину нічого, крім імені</dd></div>";
}

function renderContactCard() {
  const body = document.getElementById("contactCardBody");
  const contact = contactShown();
  if (!contact) {
    setText("contactCardTitle", "Контакт не вибрано");
    setText("contactCardSubtitle", "");
    const pill = document.getElementById("contactCardPill");
    if (pill) { pill.className = "pill tone-muted"; pill.textContent = "—"; }
    patchHtml(body, `<div class="empty-state">Контакт не вибрано.</div>`);
    return;
  }

  const known = Boolean(contactRecord || contactPreview);
  setText("contactCardTitle", known ? contact.name || "Без імені" : contactCardError ? "Контакт не прочитався" : "Читаємо контакт...");
  setText("contactCardSubtitle", known ? [contact.position, contact.company].filter(Boolean).join(" · ") || "посада і компанія невідомі" : "");
  renderContactPill();

  const custom = contact.custom_fields && typeof contact.custom_fields === "object" && Object.keys(contact.custom_fields).length
    ? `<details class="contact-custom"${contactCustomOpen ? " open" : ""}><summary>Додаткові поля CRM</summary><pre>${escapeHtml(JSON.stringify(contact.custom_fields, null, 2))}</pre></details>`
    : "";

  // Спершу хто це й що вже писали, а чернетки — після листування. Ключ — людина:
  // набране для однієї не може лишитись у полі іншої.
  patchHtml(body, `<div class="contact-card" data-key="contact-${escapeAttr(contact.id)}">
    ${contactCardError ? contactProblemHtml(contactCardError, 'data-contact-again="card"') : ""}
    <dl class="contact-fields">${contactFieldsHtml(contact)}</dl>
    ${contactRecord || contactCardError ? "" : `<p class="contact-card-wait">Читаємо решту картки...</p>`}
    ${contact.description ? `<div class="contact-note"><strong>Нотатка з CRM</strong><p>${escapeHtml(contact.description)}</p></div>` : ""}
    ${custom}
    ${contactBeforeCallHtml()}
    ${contactHistoryFor && contactHistoryFor === String(contact.id) ? contactConversationHtml() : ""}
    ${contact.email ? contactMailHtml(contact.email) : ""}
    ${contactMessagesHtml(contact)}
  </div>`);
  refreshIcons();
}

/**
 * «Перед розмовою» (таск 92abd9df) як уже зібрано для цієї людини на Головній —
 * лише читання: картка контакту нічого не шукає й не платить.
 */
function contactBeforeCallHtml() {
  const data = contactBeforeCall;
  if (!data) return "";
  const body = data.empty
    ? "<p>Сигналів за 90 днів не знайдено</p>"
    : `<ol>${(data.facts || []).map((row) => `<li>${escapeHtml(row.text)} <small>${escapeHtml([row.whose === "person" ? "пост людини" : row.publisher, row.date].filter(Boolean).join(" · "))} · <a href="${escapeAttr(row.url)}" target="_blank" rel="noopener">джерело</a></small></li>`).join("")}</ol>
       ${(data.questions || []).length ? `<strong>Питання${data.productName ? ` · ${escapeHtml(data.productName)}` : ""}</strong><ul>${data.questions.map((row) => `<li title="${escapeAttr(row.basis || "")}">${escapeHtml(row.text)}</li>`).join("")}</ul>` : ""}`;
  return `<section class="contact-history contact-before-call" data-key="before-call"><strong>Перед розмовою</strong>${body}<small>зібрано ${escapeHtml(new Date(data.checkedAt).toLocaleDateString([], { dateStyle: "medium" }))}</small></section>`;
}

const MAIL_EVENT_LABEL = {
  "message.sending": "Відправка",
  "message.sent": "Надіслано",
  "message.failed": "Не пішло",
  "message.replied": "Відповідь",
  "message.bounced": "Повернувся (bounce)",
  "contact.unsubscribed": "Відписка",
  "contact.skipped": "Не надіслано — перевірка",
  "contact.note": "Нотатка"
};

/**
 * Пошта цієї людини, від найстарішого: кожна спроба з точним текстом, що пішов
 * (тема, текст, від кого), і все, що було потім. Журнал ESP — окремо від CRM;
 * якщо він не відповів, картка лишається, а тут одне речення.
 */
function contactMailHtml(email) {
  const key = String(email).trim().toLowerCase();
  if (contactMailFor !== key) {
    void loadContactMail(key);
    return '<section class="contact-history" data-key="mail"><strong>Пошта</strong><p>Читаємо журнал пошти...</p></section>';
  }
  const problem = contactMailNotice ? contactProblemHtml(`Журнал пошти не прочитався: ${contactMailNotice}`, 'data-contact-again="mail"') : "";
  const body = !contactMail
    ? problem ? "" : "<p>Читаємо журнал пошти...</p>"
      : !contactMail.length
        ? "<p>Холодних листів цій людині ще не було.</p>"
        : `<ol class="mail-feed">${contactMail.map((event) => {
          const data = event.data || {};
          const when = new Date(event.at).toLocaleString();
          const label = MAIL_EVENT_LABEL[event.type] || event.type;
          const bad = ["message.failed", "message.bounced", "contact.unsubscribed"].includes(event.type);
          const detail = event.type === "message.sending"
            ? `<span>${escapeHtml(data.from || "")} → ${escapeHtml(data.to || "")}${data.campaignId ? ` · кампанія ${escapeHtml(data.campaignId)}${data.step ? `, крок ${escapeHtml(data.step)}` : ""}` : ""}</span>
               ${data.subject ? `<strong>Тема: ${escapeHtml(data.subject)}</strong>` : ""}
               <pre>${escapeHtml(data.text || "")}</pre>`
            : event.type === "message.sent"
              ? `<span>id ${escapeHtml(data.messageId || "")} · відбиток ${escapeHtml(String(data.hash || "").slice(0, 12))}</span>`
              : (data.error || data.reason || data.snippet || data.text || data.via)
                ? `<span>${escapeHtml(data.error || data.reason || data.snippet || data.text || data.via)}</span>`
                : "";
          return `<li class="mail-event${bad ? " is-bad" : ""}">
            <div class="mail-event-head"><strong>${escapeHtml(label)}</strong><span title="${escapeAttr(event.actor || "")}">${escapeHtml(when)}</span></div>
            ${detail}
          </li>`;
        }).join("")}</ol>`;
  return `<section class="contact-history" data-key="mail"><strong>Пошта</strong>${problem}${body}</section>`;
}

async function loadContactMail(key) {
  const generation = ++contactReads.mailGeneration;
  // Та сама адреса — прочитане лишається на місці до нової відповіді.
  if (contactMailFor !== key) contactMail = null;
  contactMailFor = key;
  contactMailNotice = "";
  try {
    const payload = await api(`/api/esp/contacts/timeline?email=${encodeURIComponent(key)}`);
    if (contactMailFor !== key || generation !== contactReads.mailGeneration) return;
    contactMail = Array.isArray(payload.events) ? payload.events : [];
  } catch (error) {
    if (contactMailFor !== key || generation !== contactReads.mailGeneration) return;
    contactMailNotice = error?.message || "Журнал пошти не відповів.";
  }
  renderContactCard();
}

/**
 * Мова за замовчуванням: українською, коли людина з України, і англійською в
 * решті випадків. Це лише початкове значення в списку мов — його можна змінити, а
 * коли людині вже писали, форма бере те, що було вибрано тоді.
 */
function contactDraftLanguage(contact) {
  return /^(ua|ukr|україн|украин)/i.test(String(contact?.country || "").trim()) ? "uk" : "en";
}

const CONTACT_DRAFT_LANGUAGES = [["en", "English"], ["uk", "Українською"], ["ru", "Русский"]];

const CONTACT_DRAFT_LANGUAGE_LABEL = { uk: "українською", en: "English", ru: "російською" };

// Продукт, який людина вибрала востаннє в цьому браузері. Продукт, обраний у
// просторі, ставила шапка, якої вже нема, тож він застиг на одному значенні, а лід
// кампанії може бути для іншого продукту: без пам'яті кожна нова картка починалась
// би з нього. Сховище може бути закрите (приватне вікно) — тоді просто без пам'яті.
const CONTACT_PRODUCT_KEY = "outbound.contact.product";

function rememberedContactProduct() {
  try { return window.localStorage.getItem(CONTACT_PRODUCT_KEY) || ""; } catch { return ""; }
}

function rememberContactProduct(productId) {
  try { window.localStorage.setItem(CONTACT_PRODUCT_KEY, productId); } catch { /* без пам'яті */ }
}

/**
 * Продукт, мова й «що врахувати», з якими піде запит: вибране у формі, а де не
 * вибрано — продукт, який людина вибирала востаннє тут, потім обраний у просторі,
 * і мова за країною людини.
 */
function contactDraftChoice(contact) {
  const products = pitchProducts();
  const has = (id) => products.some((product) => product.id === id);
  // Не вибрано — продукт, який людина вибирала тут востаннє, інакше без продукту: AI підбере з каталогу.
  const productId = has(contactDraftForm.productId)
    ? contactDraftForm.productId
    : has(rememberedContactProduct()) ? rememberedContactProduct() : "";
  const language = CONTACT_DRAFT_LANGUAGES.some(([code]) => code === contactDraftForm.language)
    ? contactDraftForm.language
    : contactDraftLanguage(contact);
  return { productId, language, instruction: contactDraftForm.instruction };
}

function wordCountLabel(value) {
  const words = String(value || "").trim().split(/\s+/).filter(Boolean).length;
  return `${words} ${uaPlural(words, "слово", "слова", "слів")}`;
}

function contactDraftHtml({ title, hint, text, copyText, count, label, frame = null }) {
  return `
    <article class="contact-draft">
      <header>
        <div><strong>${escapeHtml(title)}</strong><span>${escapeHtml(hint)}</span></div>
        <button type="button" data-copy-text="${escapeAttr(copyText ?? text)}" data-copy-label="${escapeAttr(label)}"><i data-lucide="copy"></i><span>Копіювати</span></button>
      </header>
      <pre>${escapeHtml(text)}</pre>
      ${frameUsedHtml(frame)}
      <small>${escapeHtml(count)}</small>
    </article>`;
}

/**
 * Повідомлення людині: форма з продуктом, мовою й «що врахувати», кнопка «Згенерувати
 * три чернетки» і те, що з неї вийшло. Зміст тримається на картці й описі продукту —
 * про це сервер, а тут лише показ. Текст ніколи не йде сам: він копіюється, а
 * надсилає його людина.
 */
function contactMessagesHtml(contact) {
  const drafts = contactDrafts;
  const choice = contactDraftChoice(contact);
  const products = pitchProducts();
  const productOptions = pitchProductOptions(products, choice.productId, escapeAttr, escapeHtml);
  const languageOptions = CONTACT_DRAFT_LANGUAGES
    .map(([code, label]) => `<option value="${code}"${code === choice.language ? " selected" : ""}>${escapeHtml(label)}</option>`)
    .join("");
  const pill = drafts ? (drafts.provider === "local" ? "чернетка з брифу" : "AI") : contactRecord ? "немає" : "—";
  const form = `
    <form class="contact-draft-form" id="contactDraftForm" data-contact-draft-form data-key="draft-${escapeAttr(contact.id)}">
      <div class="split-fields">
        <label>
          <span>Продукт</span>
          <select id="contactProductSelect" data-draft-field="productId">${productOptions}</select>
        </label>
        <label>
          <span>Мова</span>
          <select id="contactLanguageSelect" data-draft-field="language">${languageOptions}</select>
        </label>
      </div>
      <label>
        <span>Що врахувати (необов'язково)</span>
        <input id="contactInstructionInput" type="text" data-draft-field="instruction" value="${escapeAttr(choice.instruction)}" placeholder="Наприклад: коротше, без згадки ціни, зайти через їхній новий застосунок" />
      </label>
      <div class="button-row">
        <button class="primary-button" type="submit" id="contactGenerateBtn"${contactDraftsBusy || !contactRecord ? " disabled" : ""}><i data-lucide="sparkles"></i><span>${contactDraftsBusy ? "Пишемо..." : "Згенерувати три чернетки"}</span></button>
      </div>
    </form>`;
  const problem = contactDraftsError ? `<p class="contact-messages-problem">${escapeHtml(contactDraftsError)}</p>` : "";
  const head = `<div class="contact-messages-head"><strong>Повідомлення</strong><span class="pill tone-muted" id="contactDraftsPill">${pill}</span></div>`;

  // Чи є вже чернетки, знає лише повний запис: до нього «немає» було б вигадкою.
  if (!drafts && !contactRecord) {
    return `<section class="contact-messages" data-key="messages">${head}${form}${contactCardError ? "" : `<p class="contact-messages-hint">Читаємо чернетки...</p>`}</section>`;
  }

  if (!drafts) {
    return `<section class="contact-messages" data-key="messages">
      ${head}
      ${form}
      ${problem}
      <p class="contact-messages-hint">Модель прочитає цю картку й опис продукту та напише чернетки: лист, повідомлення в Telegram і два тексти для LinkedIn — запрошення й перше повідомлення. Нічого не надсилається саме.</p>
    </section>`;
  }

  const emailText = [drafts.email?.subject ? `Тема: ${drafts.email.subject}` : "", drafts.email?.body || ""].filter(Boolean).join("\n\n");
  // Назва береться зі списку продуктів за id, щоб і чернетки, написані раніше,
  // казали, для чого вони; а продукт, якого вже нема в списку, лишає свою назву.
  const productName = products.find((product) => product.id === drafts.productId)?.name || drafts.productName || "";
  const made = [
    productName,
    CONTACT_DRAFT_LANGUAGE_LABEL[drafts.language] || drafts.language || "",
    drafts.provider === "local" ? "складено без моделі, за описом продукту" : (drafts.modelUsed || ""),
    drafts.generatedAt ? relativeTime(drafts.generatedAt) : ""
  ].filter(Boolean).join(" · ");
  const grounding = (drafts.grounding || []).length
    ? `<div><strong>На чому тримається</strong><ul>${drafts.grounding.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ul></div>`
    : "";
  const verify = (drafts.verifyBeforeSending || []).length
    ? `<div class="contact-draft-warning"><strong>Перевір перед відправкою</strong><ul>${drafts.verifyBeforeSending.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ul></div>`
    : "";

  return `<section class="contact-messages" data-key="messages">
    ${head}
    ${form}
    ${problem}
    <div class="contact-draft-list">
      ${contactDraftHtml({ title: "Пошта", hint: drafts.email?.subject || "без теми", text: drafts.email?.body || "", copyText: emailText, count: wordCountLabel(drafts.email?.body), label: "Лист" })}
      ${contactDraftHtml({ title: "Telegram", hint: contactRecord?.telegram || "юзернейм невідомий", text: drafts.telegram?.body || "", count: wordCountLabel(drafts.telegram?.body), label: "Telegram" })}
      ${contactDraftHtml({ title: "LinkedIn · запрошення", hint: "до 300 символів, без пропозиції", text: drafts.linkedin?.invite || "", count: `${String(drafts.linkedin?.invite || "").length} символів`, label: "Запрошення в LinkedIn" })}
      ${contactDraftHtml({ title: "LinkedIn · перше повідомлення", hint: "після прийняття запрошення", text: drafts.linkedin?.body || "", count: wordCountLabel(drafts.linkedin?.body), label: "Повідомлення в LinkedIn", frame: drafts.frame || null })}
    </div>
    <div class="contact-draft-meta"><span>${escapeHtml(made)}</span>${grounding}${verify}</div>
  </section>`;
}

async function generateContactMessages() {
  const contactId = selectedContactId;
  const mine = contactReads.cardMine;
  if (!contactId || !contactRecord || contactDraftsBusy) return;
  contactDraftsBusy = true;
  contactDraftsError = "";
  renderContactCard();
  try {
    const payload = await api(`/api/contacts/${encodeURIComponent(contactId)}/messages`, {
      method: "POST",
      body: JSON.stringify(contactDraftChoice(contactRecord))
    });
    // Людину могли перемкнути, поки модель писала: чужі тексти на чужій картці
    // гірші за відсутні.
    if (selectedContactId !== contactId || !contactReads.cardTurn.is(mine)) return;
    contactDrafts = payload.drafts || null;
    rememberContacts();
  } catch (error) {
    if (selectedContactId === contactId && contactReads.cardTurn.is(mine)) contactDraftsError = error.message || "Не вдалося написати повідомлення.";
  } finally {
    if (contactReads.cardTurn.is(mine)) contactDraftsBusy = false;
    if (selectedContactId === contactId && contactReads.cardTurn.is(mine)) {
      renderContactCard();
    }
  }
}

/**
 * Папки CRM, прочитані раз на хвилину, а не при кожному поверненні на екран:
 * це та сама відповідь, і заново питати її щоразу означало б лише блимання списку.
 */
async function fetchContactFolders({ force = false } = {}) {
  if (contactFoldersLoaded && !force) return contactFolders;
  const session = contactReads.session;
  const payload = await cachedRead("contacts:folders", ({ signal }) => api("/api/contacts/folders", { signal }), { ttlMs: CONTACTS_STALE_MS });
  if (session !== contactReads.session) return [];
  contactFolders = payload.folders || [];
  contactFoldersLoaded = true;
  contactsLoadedAt = Date.now();
  if (contactFolderId && !contactFolders.some((folder) => folder.id === contactFolderId)) {
    contactFolderId = null;
    contactOffset = 0;
  }
  contactsError = contactFolders.length ? "" : payload.warning || "";
  return contactFolders;
}

export async function loadContactFolders({ force = false } = {}) {
  if (contactReads.folders) return contactReads.folders;
  if (contactFoldersLoaded && !force) {
    if (!contactFolderId && contactFolders.length) await selectContactFolder(contactFolders[0].id);
    else renderContacts();
    return;
  }
  const session = contactReads.session;
  const loading = (async () => {
    contactsLoading = true;
    contactsError = "";
    renderContacts();
    try {
      await fetchContactFolders({ force });
      if (session !== contactReads.session) return;
      if (!contactFolderId && contactFolders.length) await selectContactFolder(contactFolders[0].id);
      else if (contactFolderId) await loadContactPage();
    } catch (error) {
      if (session === contactReads.session && error.name !== "AbortError") contactsError = error.message || "CRM не відповіла.";
    } finally {
      if (session === contactReads.session) {
        contactsLoading = false;
        renderContacts();
      }
    }
  })();
  contactReads.folders = loading;
  try { await loading; } finally { if (contactReads.folders === loading) contactReads.folders = null; }
}

/** Запит, на який список на екрані має бути відповіддю: папка, сторінка, пошук. */
function contactPagePath() {
  const params = new URLSearchParams({
    folderId: contactFolderId,
    limit: String(CONTACT_PAGE_SIZE),
    offset: String(contactOffset)
  });
  if (contactSearch) params.set("search", contactSearch);
  return `/api/contacts?${params}`;
}

function loadContactPage() {
  if (!contactFolderId) return Promise.resolve();
  const path = contactPagePath();
  if (contactReads.pageKey === path && contactReads.pagePromise) return contactReads.pagePromise;
  contactReads.pageController?.abort();
  const controller = new AbortController();
  contactReads.pageController = controller;
  const mine = contactReads.pageTurn.next();
  contactReads.pageKey = path;
  contactsLoading = true;
  renderContacts();
  const loading = (async () => {
    try {
      const page = await cachedRead(`contacts:page:${path}`, ({ signal }) => api(path, { signal }), { ttlMs: CONTACTS_STALE_MS, signal: controller.signal });
      if (!contactReads.pageTurn.is(mine)) return;
      crmContactRows = page.contacts || [];
      contactTotal = page.total || 0;
      contactsError = "";
      contactListShown = { path, folderId: contactFolderId, rows: crmContactRows, total: contactTotal, offset: contactOffset, search: contactSearch };
      rememberContacts();
    } catch (error) {
      if (!contactReads.pageTurn.is(mine) || error.name === "AbortError") return;
      // Ті самі папка, сторінка й пошук — показане лишається; під іншими воно було б чужим.
      if (contactListShown?.path !== path) {
        crmContactRows = [];
        contactTotal = 0;
      }
      contactsError = error.message || "CRM не відповіла.";
    } finally {
      if (contactReads.pageTurn.is(mine)) {
        contactsLoading = false;
        contactReads.pagePromise = null;
        renderContacts();
      }
    }
  })();
  contactReads.pagePromise = loading;
  return loading;
}

async function selectContactFolder(folderId) {
  // Folder changes cancel the previous query immediately, including its debounce.
  window.clearTimeout(contactSearchTimer);
  contactFolderId = folderId;
  contactOffset = 0;
  const input = document.getElementById("contactSearchInput");
  if (input) contactSearch = input.value.trim();
  await loadContactPage();
}

/**
 * A person's card from another screen — the conversation in «Вхідні» names who
 * wrote, and the card is where that person's history and status already are.
 * Goes through the menu item so the shell does what it always does on a switch.
 */
export function showContactCard(contactId) {
  document.querySelector('.nav-item[data-view="contacts"]')?.click();
  const opening = openContact(String(contactId));
  revealContactCard();
  return opening;
}

/** В одну колонку картка стоїть під списком: вибір людини переводить до неї. */
function revealContactCard() {
  if (!window.matchMedia?.("(max-width: 900px)").matches) return;
  document.querySelector(".contact-card-panel")?.scrollIntoView?.({ block: "start", behavior: "smooth" });
}

/** Вибрати людину. Інша, ніж була, — стан картки починається з чистого; та сама — лишається. */
function takeContact(contactId) {
  const id = String(contactId);
  selectedContactId = id;
  // Адреса «#contacts/<id>» іде за вибором, інакше перезавантаження повертало б до людини з посилання.
  const hash = String(globalThis.location?.hash || "");
  if (/^#contacts\/[\w-]+/.test(hash) && hash !== `#contacts/${id}`) window.history.replaceState(null, "", `#contacts/${id}`);
  if (contactOpenId === id) return;
  contactOpenId = id;
  contactPreview = null;
  contactRecord = null;
  contactDrafts = null;
  contactBeforeCall = null;
  contactDraftsBusy = false;
  contactDraftsError = "";
  contactDraftForm = { productId: "", language: "", instruction: "" };
  contactCardError = "";
  contactCustomOpen = false;
}

/**
 * Продукт, мова й побажання беруться з того, що вже писали цій людині, щоб повтор не
 * починався з чужих налаштувань. Вибране, поки картка вантажилась, сильніше.
 */
function takeDraftForm() {
  if (!contactDrafts) return;
  contactDraftForm = {
    productId: contactDraftForm.productId || contactDrafts.productId || "",
    language: contactDraftForm.language || contactDrafts.language || "",
    instruction: contactDraftForm.instruction || contactDrafts.instruction || ""
  };
}

async function openContact(contactId) {
  const id = String(contactId);
  // Модель саме пише цій людині: нове читання викинуло б її відповідь.
  if (contactDraftsBusy && contactOpenId === id) return;
  contactReads.cardController?.abort();
  const controller = new AbortController();
  contactReads.cardController = controller;
  const mine = contactReads.cardTurn.next();
  contactReads.cardMine = mine;
  takeContact(id);
  contactCardError = "";
  void loadContactHistory(id);
  if (contactRecord?.email) void loadContactMail(String(contactRecord.email).trim().toLowerCase());
  rememberContacts();
  renderContacts();
  try {
    const payload = await cachedRead(`contacts:card:${id}`, ({ signal }) => api(`/api/contacts/${encodeURIComponent(id)}`, { signal }), { ttlMs: 30_000, signal: controller.signal });
    // Людину могли перемкнути, поки відповідь ішла: чужа картка з чужими текстами
    // гірша за порожню.
    if (selectedContactId !== id || !contactReads.cardTurn.is(mine)) return;
    const first = !contactRecord;
    contactRecord = payload.contact;
    contactDrafts = payload.drafts || null;
    contactBeforeCall = payload.beforeCall || null;
    if (first) takeDraftForm();
    rememberContacts();
  } catch (error) {
    if (error.name === "AbortError") return;
    if (selectedContactId !== id || !contactReads.cardTurn.is(mine)) return;
    // Не прочиталась одна людина — список лишається, пояснення стоїть на її картці.
    contactCardError = error.message || "Не вдалося прочитати контакт.";
  }
  renderContactCard();
}

/**
 * Листування з людиною для картки контакту — той самий маршрут, що й вкладка
 * «Історія». Прогрів — окрема база: якщо він не відповів, картка з CRM
 * лишається на місці, а замість стрічки — одне речення чому.
 */
async function loadContactHistory(contactId) {
  const generation = ++contactReads.historyGeneration;
  // Та сама людина — прочитане лишається на місці до нової відповіді.
  if (contactHistoryFor !== contactId) {
    contactHistory = null;
    contactOutreach = null;
  }
  contactHistoryFor = contactId;
  contactHistoryNotice = "";
  try {
    const payload = await warmupApi(`/history?crmContactId=${encodeURIComponent(contactId)}`);
    // Людину могли перемкнути, поки відповідь ішла.
    if (contactHistoryFor !== contactId || generation !== contactReads.historyGeneration) return;
    contactHistory = payload.entries || [];
    contactOutreach = payload.outreach || null;
  } catch (error) {
    if (contactHistoryFor !== contactId || generation !== contactReads.historyGeneration) return;
    contactHistoryNotice = error.message || "Прогрів не відповів.";
  }
  renderContactCard();
}

function contactConversationHtml() {
  const problem = contactHistoryNotice ? contactProblemHtml(`Листування не прочиталося: ${contactHistoryNotice}`, 'data-contact-again="history"') : "";
  const body = !contactHistory
    ? problem ? "" : `<p>Читаємо листування...</p>`
      : !contactHistory.length
        ? `<p>Ще нічого.</p>`
        : `<ol class="history-feed">${contactHistory.map(historyEntryHtml).join("")}</ol>`;
  return `
    <section class="contact-history" data-key="linkedin">
      <strong>Листування в LinkedIn</strong>
      ${problem}
      ${body}
    </section>
  `;
}

document.getElementById("contactFolderSelect").addEventListener("change", async (event) => {
  const folderId = event.target.value;
  if (!folderId || folderId === contactFolderId) return;
  await selectContactFolder(folderId);
});

document.getElementById("contactFolderButton").addEventListener("click", () => {
  setContactFolderMenu(!contactFolderMenuOpen);
});

document.getElementById("contactFolderOptions").addEventListener("click", async (event) => {
  const option = event.target.closest("[data-folder]");
  if (option) await chooseContactFolder(option.dataset.folder);
});

document.getElementById("contactFolderQuery").addEventListener("input", (event) => {
  contactFolderQuery = event.target.value;
  contactFolderActive = 0;
  renderContactFolderPicker();
});

document.getElementById("contactFolderPicker").addEventListener("keydown", async (event) => {
  if (!contactFolderMenuOpen) return;
  const shown = contactFolderShown();
  if (event.key === "Escape") {
    event.preventDefault();
    setContactFolderMenu(false);
    document.getElementById("contactFolderButton")?.focus?.();
  } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    event.preventDefault();
    if (!shown.length) return;
    contactFolderActive = (contactFolderActive + (event.key === "ArrowDown" ? 1 : -1) + shown.length) % shown.length;
    renderContactFolderPicker();
    document.querySelector?.("#contactFolderOptions .is-active")?.scrollIntoView?.({ block: "nearest" });
  } else if (event.key === "Enter" && event.target.id === "contactFolderQuery") {
    event.preventDefault();
    const folder = shown[contactFolderActive];
    if (folder) await chooseContactFolder(folder.id);
  }
});

// Клік поза списком закриває його. Шлях події, а не closest: елемент, на який
// клікнули, міг уже бути перемальований і вийти зі сторінки, і тоді closest не
// знаходить список, хоча клік був у ньому (власник 16.10: «погано відкривається»).
document.addEventListener("click", (event) => {
  if (!contactFolderMenuOpen) return;
  const path = event.composedPath?.() || [];
  const inside = path.length ? path.some((node) => node?.id === "contactFolderPicker") : event.target.closest?.("#contactFolderPicker");
  if (!inside) setContactFolderMenu(false);
});

document.getElementById("crmContactList").addEventListener("click", async (event) => {
  if (event.target.closest("[data-contacts-again]")) return void (await loadContactFolders({ force: true }));
  const row = event.target.closest("[data-contact]");
  if (!row) return;
  const opening = openContact(row.dataset.contact);
  revealContactCard();
  await opening;
});

document.getElementById("contactPager").addEventListener("click", async (event) => {
  const button = event.target.closest("button");
  if (!button || button.disabled) return;
  contactOffset = button.id === "contactPrevBtn"
    ? Math.max(0, contactOffset - CONTACT_PAGE_SIZE)
    : contactOffset + CONTACT_PAGE_SIZE;
  await loadContactPage();
});

// Пошук чекає, поки людина допише: кожна літера — це запит у CRM.
let contactSearchTimer = null;

document.getElementById("contactSearchInput").addEventListener("input", (event) => {
  const value = event.target.value.trim();
  window.clearTimeout(contactSearchTimer);
  contactReads.pageTurn.next();
  contactReads.pageController?.abort();
  contactReads.pagePromise = null;
  contactSearchTimer = window.setTimeout(async () => {
    contactSearch = value;
    contactOffset = 0;
    await loadContactPage();
  }, 350);
});

// Форма чернеток і «Копіювати» живуть на самій картці, яка перемальовується, тож
// слухачі стоять на її контейнері, а не на елементах.
document.getElementById("contactCardBody").addEventListener("submit", async (event) => {
  if (!event.target.closest("[data-contact-draft-form]")) return;
  event.preventDefault();
  await generateContactMessages();
});

function rememberContactDraftField(event) {
  const field = event.target.closest?.("[data-draft-field]");
  if (!field) return;
  contactDraftForm = { ...contactDraftForm, [field.dataset.draftField]: field.value };
  if (field.dataset.draftField === "productId" && field.value) rememberContactProduct(field.value);
}

document.getElementById("contactCardBody").addEventListener("input", rememberContactDraftField);

document.getElementById("contactCardBody").addEventListener("change", rememberContactDraftField);

// «toggle» не спливає, тож ловиться на шляху вниз.
document.getElementById("contactCardBody").addEventListener("toggle", (event) => {
  if (event.target.matches?.(".contact-custom")) contactCustomOpen = event.target.open;
}, true);

document.getElementById("contactCardBody").addEventListener("click", async (event) => {
  const again = event.target.closest("[data-contact-again]")?.dataset.contactAgain;
  if (again === "card") return void (await openContact(selectedContactId));
  if (again) {
    const reading = again === "mail" ? loadContactMail(contactMailFor) : loadContactHistory(selectedContactId);
    renderContactCard();
    return void (await reading);
  }
  const copy = event.target.closest("[data-copy-text]");
  if (!copy) return;
  const label = copy.querySelector("span");
  try {
    await navigator.clipboard.writeText(copy.dataset.copyText);
    if (label) {
      label.textContent = "Скопійовано";
      window.setTimeout(() => { label.textContent = "Копіювати"; }, 1500);
    }
  } catch {
    if (label) label.textContent = "Не вдалося скопіювати";
  }
});
