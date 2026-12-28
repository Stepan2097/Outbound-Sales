// Головна (власник 12.10): папка CRM — і людина за людиною, кому ще ніхто не
// писав. Спершу ті, хто вже в друзях наших LinkedIn-акаунтів. Про кожного:
// усе з CRM, «Збагатити», у друзях якого акаунта, готовий текст для LinkedIn і
// для листа — і кнопка надіслати через той акаунт або з тієї пошти. Або
// «Не валідний», або «Пропустити».
//
// Надсилає не ця сторінка: повідомлення в LinkedIn стає в чергу акаунта й іде в
// його наступній сесії (/api/warmup/first-messages/send), лист проходить шлюз
// ESP з усіма перевірками (/api/esp/send-one). Сервер: /api/triage/*.

import { answerTurn, api, escapeAttr, escapeHtml, patchHtml, refreshIcons } from "../core.js";
import { getCacheScope, recallScreen, rememberScreen } from "../cache.js";
// Продукт для текстів — картки «Смислів» (16.10), як і в кампаніях.
import { loadPitchProducts, pitchProducts } from "../pitch-products.js";
import { pitchProductChoices } from "../pitch-options.js";
import { dropdownHtml } from "../dropdown.js";
import { segmentedHtml, switchHtml } from "../controls.js";
import { warmupQueueText } from "./inbox.js";
// Stelemind (таск 95ef8e5d): фрейми, «Ця компанія», налаштування збагачення, облік фреймів.
import { cardDraft, sourceGap } from "./first-draft.js";
import { companyBlockHtml, enrichPanelHtml, framePickerHtml, framedProductId, framesTableHtml } from "./triage-frames.js";

// Відкриває її «Сьогодні» (app/screens/today.js) — лише коли відповіді й
// прострочені пінги розібрано (етап 1/6, 16.10): нові контакти не йдуть поперед живих діалогів.

const FOLDER_KEY = "outbound.triage.folder";
const TACTIC_KEY = "outbound.triage.tactic";
const EVENT_KEY = "outbound.triage.event";
const PRODUCT_KEY = "outbound.triage.product";
const LANGUAGE_KEY = "outbound.triage.language";
const PREP_POLL_MS = 2000;
// Тактики листа (triage/tactics.mjs): поки сервер не сказав, які можливі для людини, видно всі.
const TACTIC_LIST = [
  ["auto", "Сама вибере"], ["conference", "Конференція"], ["news", "Свіжа новина компанії"], ["role", "Їхня роль"],
  ["product", "Їхній продукт чи застосунок"], ["market", "Ринок / GEO"], ["proof", "Кейс із цифрою"],
  ["linkedin", "Ми вже на зв'язку"], ["question", "Одне питання"], ["insight", "Спостереження"], ["partnership", "Партнерство"]
];
const STEP_MARK = { done: "✓", skipped: "—", failed: "!", running: "…", pending: "·" };
const LANGUAGES = [["en", "English"], ["uk", "Українською"], ["ru", "Русский"]];
const PENDING_LABEL = { pending: "запит надіслано, ще не прийняв", waiting: "у черзі на запит", queued: "закріплено за акаунтом", declined: "не прийняв", withdrawn: "запит зник" };

const triage = {
  folders: null, foldersError: "", folderId: "",
  // Папки з минулого разу — до свіжих; preview — картка зі знімка, ще не підтверджена сервером.
  shownFolders: null, preview: false,
  item: null, loading: false, error: "", notice: "", tone: "", companyLoading: "", companyError: "",
  cursor: 0, skip: [],
  texts: { linkedin: "", subject: "", body: "" },
  // Facebook людини за її LinkedIn (01.12): { known, lookup } — пошук робить агент, тут лише показ.
  facebook: null, facebookTimer: null,
  enrich: null, enriching: false, enrichingSince: 0, drafting: false, sending: "",
  // The addresses ticked for the letter, and which contacts already had texts written automatically.
  selected: new Set(), autoDrafted: new Set(),
  // Продукт і мова пам'ятаються між перезавантаженнями (власник 30.11); продукт, якого вже нема в каталозі, відсіюється в openTriage.
  productId: readSaved(PRODUCT_KEY), language: LANGUAGES.some(([code]) => code === readSaved(LANGUAGE_KEY)) ? readSaved(LANGUAGE_KEY) : "en",
  // Чим надсилати: null — ще читаємо; не прочиталось — назва поля в unread (таск 8aa7ef3a).
  inviteAccounts: null, mailboxes: null, liveSend: null, unread: new Set(), mailbox: "", inviteAccount: "",
  // Підготовка наперед (15.10): що сервер уже зібрав про людину і чи написав лист.
  prep: null, prepTimer: null, tactic: readSaved(TACTIC_KEY) || "auto", event: readSaved(EVENT_KEY),
  // Поля, які людина вже правила руками: лист від моделі їх не перезапише.
  dirty: new Set(),
  // З якої чернетки текст LinkedIn у полі: джерело поруч лише для неї (таск 603b2de9). `rewriting`: кому попросили переписати.
  basis: "", rewriting: "",
  // Переклад LinkedIn-повідомлення українською під ним: правиш один текст — інший підлаштовується.
  uk: { text: "", for: "", loading: false, error: "", errorFor: "", waiting: false, seq: 0, timer: null, person: "" },
  // «Щойно написали сьогодні»: кому цей логін написав чи надіслав запит сьогодні.
  recent: null,
  // Розгорнуті панелі над карткою (таск 95ef8e5d): налаштування збагачення і облік фреймів.
  panels: { enrich: false, frames: false }, enrichPanel: null, enrichN: 10, framesData: null,
  // Новий вигляд (таск e7e9da44): шухляда налаштувань сторінки, канал повідомлення, розгорнуті деталі.
  drawer: false, channel: "", opened: new Set(["company-block"]), brokenPhotos: new Set(), sendFrom: "",
  // Дрібні списки всередині картки («ще», «Де шукали»…): що людина розгорнула чи згорнула, за ключем цієї людини.
  more: new Map()
};

function readSaved(key) {
  try { return window.localStorage.getItem(key) || ""; } catch { return ""; }
}
function save(key, value) {
  try { window.localStorage.setItem(key, value); } catch {}
}

const rootEl = () => document.getElementById("triageRoot");
const shortDate = (iso) => (iso ? new Date(iso).toLocaleDateString("uk-UA", { day: "2-digit", month: "2-digit", year: "2-digit" }) : "");

// «Головна» переживає перезавантаження (Павло 11.12: «після перезавантаження зникає людина з якою я
// взаємодіяв … дивися ширше»): місце в папці, кого пропустили, і виправлені руками тексти картки.
// Те саме місце в папці дає ту саму людину, доки її не розібрали.
const TRIAGE_KEY = "outbound.triage.v1";
let triageSaved = null;
try { triageSaved = JSON.parse(window.localStorage.getItem(TRIAGE_KEY) || "null"); } catch { triageSaved = null; }
let triageApplied = false;

function applySavedTriage() {
  if (triageApplied) return;
  triageApplied = true;
  const saved = triageSaved;
  if (!saved || typeof saved !== "object" || (saved.scope && saved.scope !== getCacheScope())) { triageSaved = null; return; }
  if (saved.folderId && saved.folderId === triage.folderId) {
    triage.cursor = Number(saved.cursor) || 0;
    triage.skip = Array.isArray(saved.skip) ? saved.skip.map(String).slice(-300) : [];
  }
}

function persistTriage() {
  if (triageSaved && !triageApplied) return;
  try {
    const contactId = triage.item?.contact?.id ? String(triage.item.contact.id) : "";
    // Тексти — лише виправлені руками і лише цієї людини: модельні прийдуть із сервера самі.
    const texts = contactId && triage.dirty.size ? { contactId, basis: triage.basis, fields: Object.fromEntries([...triage.dirty].map((field) => [field, triage.texts[field] || ""])) } : null;
    window.localStorage.setItem(TRIAGE_KEY, JSON.stringify({
      scope: getCacheScope(), folderId: triage.folderId, cursor: triage.cursor, skip: triage.skip.slice(-300),
      // Людини на екрані нема (папка не прочиталась) — її виправлений текст чекає, доки вона повернеться.
      texts: texts || (triageSaved?.texts && (!contactId || triageSaved.texts.contactId === contactId) ? triageSaved.texts : null)
    }));
  } catch { /* без сховища — без збереження */ }
}

/** Виправлене руками до перезавантаження повертається в поля тієї самої людини. */
function restoreSavedTexts(contactId) {
  const texts = triageSaved?.texts;
  if (!texts || texts.contactId !== String(contactId || "")) return;
  for (const [field, value] of Object.entries(texts.fields || {})) {
    if (!["linkedin", "subject", "body"].includes(field)) continue;
    triage.texts[field] = String(value);
    triage.dirty.add(field);
    if (field === "linkedin") triage.basis = texts.basis || "";
  }
  triageSaved = { ...triageSaved, texts: null };
}

function readSavedFolder() {
  try { return window.localStorage.getItem(FOLDER_KEY) || ""; } catch { return ""; }
}

/**
 * Остання картка — одразу після перезавантаження (таск a4b0fdec): поки сервер перечитує людину, сторінка
 * стояла порожня. Знімок лише для показу: доки не прийшла свіжа відповідь, картка не натискається.
 */
function recallTriage() {
  if (triage.folders || triage.item) return;
  const saved = recallScreen("triage")?.value;
  if (!saved?.folders) return;
  const folderId = readSavedFolder();
  if (folderId && (folderId === "all" || saved.folders.some((folder) => folder.id === folderId))) triage.folderId = folderId;
  triage.warmupFolders = saved.warmupFolders || [];
  triage.shownFolders = saved.folders;
  // Папки ще не знаємо — місце в ній застосує openTriage, коли прийдуть свіжі папки.
  if (!triage.folderId) return;
  applySavedTriage();
  const card = saved.card;
  if (!card?.item?.contact || card.key !== cardKey()) return;
  triage.item = card.item;
  triage.preview = true;
  triage.prep = card.item.prep || null;
  triage.facebook = card.item.facebook || null;
  fillTexts(card.item);
  // Виправлене руками видно вже на знімку; у поля свіжої картки його поверне restoreSavedTexts.
  if (triageSaved?.texts?.contactId === String(card.item.contact.id)) {
    Object.assign(triage.texts, triageSaved.texts.fields);
    if (triageSaved.texts.fields?.linkedin !== undefined) triage.basis = triageSaved.texts.basis || "";
  }
}

const cardKey = () => JSON.stringify([triage.folderId, triage.productId || "", triage.language, triage.tactic, triage.event]);

function rememberTriage(item = null) {
  const before = recallScreen("triage")?.value || {};
  rememberScreen("triage", {
    folders: triage.folders || triage.shownFolders || before.folders || null, warmupFolders: triage.warmupFolders || [],
    card: item ? (item.contact && !item.done ? { key: cardKey(), item } : null) : before.card || null
  });
}

export async function openTriage() {
  recallTriage();
  if (triage.folderId || triage.shownFolders) { triage.loading = !triage.item || triage.preview; renderTriage(); }
  else if (!triage.folders) { const root = rootEl(); if (root && !root.innerHTML.trim()) root.innerHTML = '<div class="empty-state" role="status">Відкриваю папки…</div>'; }
  await Promise.all([loadPitchProducts(), readFolders()]);
  if (triage.productId && pitchProducts().length && !pitchProducts().some((product) => String(product.id) === String(triage.productId))) {
    triage.productId = "";
    save(PRODUCT_KEY, "");
  }
  void readSending();
  void loadRecent();
  applySavedTriage();
  if (triage.folderId && (!triage.item || triage.preview)) await loadNext();
  else { triage.loading = false; renderTriage(); }
}

/** What sends: our mailboxes, whether real sending is on, and the accounts that can still send requests. */
const SENDING_READS = {
  // Active mailboxes that may send cold mail — a warm-up-only one never does — by domain A→Z, then address A→Z.
  mailboxes: ["/api/esp/limits", (payload) => {
    triage.mailboxes = (payload.senders || []).filter((sender) => sender.status === "active" && sender.role !== "warmup")
      .sort((left, right) => String(left.domain || left.email.split("@")[1]).localeCompare(String(right.domain || right.email.split("@")[1])) || left.email.localeCompare(right.email));
    if (!triage.mailbox) triage.mailbox = triage.mailboxes[0]?.email || "";
  }],
  liveSend: ["/api/esp/halt", (payload) => { triage.liveSend = Boolean(payload.liveSend) && !payload.halt?.on; }],
  inviteAccounts: ["/api/warmup/invites/accounts", (payload) => {
    triage.inviteAccounts = payload.accounts || [];
    if (!triage.inviteAccount) triage.inviteAccount = triage.inviteAccounts.find((account) => account.canSend)?.id || "";
  }]
};

/** Прочитане раніше збій не стирає; чого ще не знаємо — так і написано в картці. */
async function readSending(parts = Object.keys(SENDING_READS)) {
  for (const part of parts) triage.unread.delete(part);
  await Promise.all(parts.map(async (part) => {
    const [path, take] = SENDING_READS[part];
    try { take(await api(path)); } catch { if (triage[part] === null) triage.unread.add(part); }
    renderTriage();
  }));
}

/** «Ще читаємо» або «не прочитали» з повтором за кліком — на місці того, чого ще не знаємо. */
function unreadHtml(part, what) {
  return triage.unread.has(part)
    ? `Не прочитали ${what}. <button type="button" class="text-button" data-triage="reread">Спробувати ще раз</button>`
    : `Читаємо ${what}…`;
}

async function readFolders() {
  if (triage.folders) return;
  const saved = readSavedFolder();
  try {
    const payload = await api("/api/contacts/folders");
    triage.folders = payload.folders || [];
    triage.foldersError = payload.warning || "";
    rememberTriage();
  } catch (error) {
    triage.folders = [];
    triage.foldersError = error.message;
  }
  triage.folderId = saved && (saved === "all" || triage.folders.some((folder) => folder.id === saved)) ? saved : "";
  if (!triage.folderId && triage.preview) Object.assign(triage, { item: null, preview: false });
}

/** Today's people from this login (/api/work/day): whom we wrote to, and how each one stands now. */
async function loadRecent() {
  try {
    const data = await api("/api/work/day?user=me");
    triage.recent = (data.contacts || []).slice(0, 15);
  } catch {
    triage.recent = triage.recent || [];
  }
  renderTriage();
}

const RECENT_WORD = { invited: "запит у друзі", replied: "відповідь у розмові" };
const recentTime = (iso) => (iso ? new Date(iso).toLocaleTimeString("uk-UA", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Kyiv" }) : "");

/**
 * Under the card: the people just written to, so they do not vanish when the
 * next card opens — what was done, how they stand (answered, accepted, waiting)
 * and «Шлях», their whole way in «По днях».
 */
function recentHtml() {
  const rows = triage.recent || [];
  if (!rows.length) return "";
  return `<section class="triage-recent">
    <header><h3><i data-lucide="history"></i>Щойно написали сьогодні <b>${rows.length}</b></h3><span class="triage-muted">Повна історія й шлях кожного — у «Звіт команди»</span></header>
    <ul>${rows.map((row) => {
      const last = row.actions.at(-1) || {};
      const what = last.action === "wrote" ? (last.channel === "email" ? "лист" : "повідомлення в LinkedIn") : RECENT_WORD[last.action] || last.action;
      const status = row.answer ? '<span class="pill tone-live">відповів</span>'
        : row.bounced ? '<span class="pill tone-bad">лист не дійшов</span>'
          : row.accepted ? '<span class="pill tone-good">прийняв запит</span>'
            : '<span class="pill tone-muted">чекаємо</span>';
      return `<li data-key="recent-${escapeAttr(row.key)}">
        <span class="triage-recent-who"><b>${escapeHtml(row.name)}</b><small>${escapeHtml(what)}${last.accountName || last.mailbox ? ` · ${escapeHtml(last.accountName || last.mailbox)}` : ""} · ${escapeHtml(recentTime(last.at))}</small></span>
        ${status}
        <button type="button" class="text-button" data-triage-path="${escapeAttr(row.key)}"><i data-lucide="route"></i><span>Шлях</span></button>
      </li>`;
    }).join("")}</ul>
  </section>`;
}

const nextTurn = answerTurn();

async function loadNext() {
  if (!triage.folderId) return renderTriage();
  const mine = nextTurn.next();
  triage.loading = true;
  triage.error = "";
  triage.enrich = null;
  triage.channel = "";
  triage.sendFrom = "";
  triage.companyError = "";
  triage.beforeCallError = "";
  renderTriage();
  try {
    const params = new URLSearchParams({
      folderId: triage.folderId, cursor: String(triage.cursor), skip: triage.skip.slice(-300).join(","),
      product: triage.productId || "", language: triage.language, tactic: triage.tactic, event: triage.event
    });
    const item = await api(`/api/triage/next?${params}`);
    // Папку чи людину вже змінили: відповідь на попередній вибір на екран не стає.
    if (!nextTurn.is(mine)) return;
    triage.item = item;
    rememberTriage(item);
    triage.warmupFolders = item.warmupFolders || triage.warmupFolders || [];
    triage.cursor = item.cursor || triage.cursor;
    triage.dirty = new Set();
    triage.prep = item.prep || null;
    triage.facebook = item.facebook || null;
    fillTexts(item);
    restoreSavedTexts(item.contact?.id);
    dropOldTranslation(item.contact?.id);
    // Поки читали, стара картка вже вибрала канал для себе: нова людина вибирає свій.
    triage.channel = "";
    tickConfirmed(true);
  } catch (error) {
    if (!nextTurn.is(mine)) return;
    triage.item = null;
    triage.error = error.message || "Не вдалося прочитати папку.";
  }
  triage.loading = false;
  triage.preview = false;
  renderTriage();
  if (triage.item?.contact) watchPrep(triage.item.contact.id);
  if (triage.item?.contact) watchPhoto(triage.item);
  watchFacebook();
}

/**
 * The preparation the server runs for this person (and the next two): read
 * every two seconds until it is done, and whatever arrived — checked
 * addresses, the company, what enrichment found, the letter — put on the card.
 */
function watchPrep(id) {
  clearTimeout(triage.prepTimer);
  const tick = async () => {
    if (triage.item?.contact?.id !== id) return;
    try {
      const { prep } = await api(`/api/triage/prepare?contactId=${encodeURIComponent(id)}`);
      if (triage.item?.contact?.id !== id) return;
      if (!prep) {
        // Nothing started yet (a server restarted in between): ask for it.
        const started = await api("/api/triage/prepare", { method: "POST", body: JSON.stringify(prepOptions(id)) });
        applyPrep(started.prep);
      } else applyPrep(prep);
    } catch { /* the card stays as it is; the buttons still work */ }
    if (triage.item?.contact?.id === id && triage.prep?.state !== "done") triage.prepTimer = setTimeout(tick, PREP_POLL_MS);
  };
  void tick();
}

function prepOptions(contactId, extra = {}) {
  return { contactId, productId: triage.productId || "", language: triage.language, tactic: triage.tactic, event: triage.event, ...extra };
}

function applyPrep(prep) {
  if (!prep || !triage.item) return;
  triage.prep = prep;
  if (prep.contact) triage.item.contact = { ...triage.item.contact, ...prep.contact };
  if (prep.emails) { mergeAddresses(prep.emails); tickConfirmed(); }
  if (prep.company) triage.item.company = prep.company;
  if (prep.beforeCall) triage.item.beforeCall = prep.beforeCall;
  if (prep.enrich && !triage.enrich) triage.enrich = prep.enrich;
  if (prep.drafts && prep.state === "done") {
    triage.item.drafts = prep.drafts;
    readTexts();
    // Попросили переписати: діє нова чернетка картки, а не збережене перше повідомлення.
    if (triage.rewriting === triage.item.contact?.id) { triage.item.rewritten = true; triage.rewriting = ""; }
    const linkedin = cardDraft(triage.item).text;
    const fresh = { linkedin, subject: prep.drafts.email?.subject || "", body: prep.drafts.email?.body || "" };
    for (const field of Object.keys(fresh)) if (!triage.dirty.has(field)) triage.texts[field] = fresh[field];
    if (!triage.dirty.has("linkedin")) triage.basis = linkedin;
  }
  renderTriage();
  // Тактику, продукт чи мову змінили, поки підготовка ще писала лист зі старими (суддя
  // 19.10: зміна в будь-який момент має закінчитись чернеткою під новий вибір). Один
  // повтор на кожен вибір — щоб розбіжність, яку сервер не може усунути, не крутилась колом.
  if (prep.state !== "done" || triage.drafting || (triage.tactic === "conference" && !triage.event)) return;
  const stale = (prep.tactic && prep.tactic !== triage.tactic)
    || (prep.productId !== undefined && (prep.productId || "") !== (triage.productId || ""))
    || (prep.language && prep.language !== triage.language);
  const wanted = `${prep.contactId}|${triage.tactic}|${triage.productId || ""}|${triage.language}`;
  if (stale && triage.redraftedFor !== wanted) {
    triage.redraftedFor = wanted;
    void draftTexts();
  }
}

/** data-key вузла, що належить людині на екрані: в іншої людини це інший вузол, і набране не переходить. */
const personKey = (part) => `data-key="${part}-${escapeAttr(triage.item?.contact?.id ?? "")}"`;

/** Розгортка всередині картки: лишається, як її залишила людина, скільки б разів картка не оновилась. */
function moreAttrs(part, open = false) {
  const key = `${part}-${triage.item?.contact?.id ?? ""}`;
  return `data-tri-more="${escapeAttr(key)}" ${triage.more.get(key) ?? open ? "open" : ""}`;
}

/** The person's addresses, as the card holds them now. */
const addresses = () => triage.item?.email?.addresses || [];

/** Tick every confirmed address nobody wrote to — all of them, or only the newly confirmed ones. */
function tickConfirmed(reset = false) {
  if (reset) triage.selected = new Set();
  for (const row of addresses()) {
    if (row.check?.status === "valid" && !row.written && !triage.selected.has(row.address) && !row.seen) triage.selected.add(row.address);
    row.seen = true;
  }
}

/** «Про компанію»: researched once per company on the server, a short brief by the connected model. */
async function loadCompany(id, { force = false } = {}) {
  triage.companyLoading = id;
  triage.companyError = "";
  renderTriage();
  try {
    const answer = await api("/api/triage/company", { method: "POST", body: JSON.stringify({ contactId: id, force, productId: triage.productId || "" }) });
    if (triage.item?.contact?.id === id) triage.item.company = answer.company;
  } catch (error) {
    if (triage.item?.contact?.id === id) triage.companyError = error.message || "Не вдалося зібрати відомості про компанію.";
  }
  if (triage.companyLoading === id) triage.companyLoading = "";
  renderTriage();
}

function prepHtml() {
  const prep = triage.prep;
  if (!prep) return '<section class="triage-prep"><h3><i data-lucide="list-checks"></i>Підготовка</h3><p class="triage-muted">Сервер збирає дані про людину й компанію…</p></section>';
  const running = prep.state !== "done";
  return `<section class="triage-prep ${running ? "is-running" : ""}">
    <h3><i data-lucide="list-checks"></i>Підготовка${running ? " · збираємо" : " · готово"}</h3>
    <ol>${prep.steps.map((step) => `<li class="is-${step.state}"><span class="triage-prep-mark">${STEP_MARK[step.state] || "·"}</span><b>${escapeHtml(step.label)}</b>${step.note ? `<small>${escapeHtml(step.note)}</small>` : ""}</li>`).join("")}</ol>
    ${running ? '<p class="triage-muted">Лист пишеться останнім — коли зібрано все. Наступні двоє людей готуються вже зараз.</p>' : ""}
  </section>`;
}

/** The tactic picker: «Сама вибере» and ten angles; the ones this person has no data for are greyed out with the reason. */
function tacticHtml() {
  const known = new Map((triage.prep?.tactics || []).map((row) => [row.id, row]));
  const used = triage.item?.drafts?.tacticUsed;
  const options = TACTIC_LIST.map(([id, label]) => {
    const row = known.get(id);
    const off = row && !row.available && id !== "conference";
    return { value: id, label, disabled: Boolean(off), hint: off ? row.why : "" };
  });
  const hint = known.get(triage.tactic)?.hint || "";
  return `<div class="triage-tactic">
    <div class="triage-field"><span>Тактика листа</span>${dropdownHtml({ id: "triage-tactic", field: "tactic", value: triage.tactic, options, disabled: triage.drafting })}</div>
    ${triage.tactic === "conference" ? `<label class="triage-field"><span>Конференція</span><input data-triage="event" placeholder="напр. SiGMA World, Рим, 2–5 листопада" value="${escapeAttr(triage.event)}" /></label>` : ""}
    <p class="triage-muted">${hint ? `${escapeHtml(hint)}. ` : ""}${used && triage.tactic === "auto" ? `Модель вибрала: <b>${escapeHtml(TACTIC_LIST.find(([id]) => id === used)?.[1] || used)}</b>.` : ""}</p>
  </div>`;
}

/** «Перед розмовою» (таск 92abd9df): факти за 90 днів з джерелом і питання від AI на «Смислах» продукту. */
async function loadBeforeCall(id, { force = false } = {}) {
  triage.beforeCallLoading = id;
  triage.beforeCallError = "";
  renderTriage();
  try {
    const answer = await api("/api/triage/before-call", { method: "POST", body: JSON.stringify({ contactId: id, productId: triage.productId || "", force }) });
    if (triage.item?.contact?.id === id) triage.item.beforeCall = answer.beforeCall;
  } catch (error) {
    if (triage.item?.contact?.id === id) triage.beforeCallError = error.message || "Не вдалося зібрати факти.";
  }
  if (triage.beforeCallLoading === id) triage.beforeCallLoading = "";
  renderTriage();
}

function beforeCallHtml(item) {
  const data = item.beforeCall;
  const loading = triage.beforeCallLoading === item.contact.id;
  const head = '<h3><i data-lucide="message-circle-question"></i>Перед розмовою</h3>';
  if (!data) {
    if (loading) return `<section class="triage-before is-loading">${head}<p class="triage-muted">Шукаємо новини компанії й пости людини за 90 днів…</p></section>`;
    const preparing = triage.prep && triage.prep.state !== "done";
    return `<section class="triage-before">${head}${triage.beforeCallError ? `<p class="esp-notice is-bad">${escapeHtml(triage.beforeCallError)}</p>` : ""}
      <p class="triage-muted">${preparing ? "Збирається разом із підготовкою…" : "Факти про компанію й людину за 90 днів і питання для розмови."}</p>
      ${preparing ? "" : '<button type="button" data-triage="before-call"><i data-lucide="sparkles"></i><span>Підготуватися до розмови</span></button>'}</section>`;
  }
  const source = (row) => `<small>${escapeHtml([row.whose === "person" ? "пост людини" : row.publisher, row.date].filter(Boolean).join(" · "))} · <a href="${escapeAttr(row.url)}" target="_blank" rel="noopener">джерело</a></small>`;
  const searched = data.searched?.length ? `<details class="triage-before-searched" ${moreAttrs("searched")}><summary>Що шукали</summary><ul>${data.searched.map((row) => `<li>${escapeHtml(row)}</li>`).join("")}</ul>${data.gaps?.length ? `<ul class="triage-muted">${data.gaps.map((row) => `<li>${escapeHtml(row)}</li>`).join("")}</ul>` : ""}</details>` : "";
  const body = data.empty
    // Owner 06.11: «якщо сигналів за 90 днів не знайдено то написати що "сигналів за 90 днів не знайдено" буде достатньо».
    ? '<p class="triage-before-empty">Сигналів за 90 днів не знайдено</p>'
    : `<ol class="triage-before-facts">${data.facts.map((row) => `<li><span>${escapeHtml(row.text)}</span>${source(row)}</li>`).join("")}</ol>
       ${data.questions?.length ? `<div class="triage-before-questions"><small class="triage-muted">Питання${data.productName ? ` · ${escapeHtml(data.productName)}` : ""}</small><ul>${data.questions.map((row) => `<li title="${escapeAttr(row.basis || "")}">${escapeHtml(row.text)}</li>`).join("")}</ul></div>` : ""}
       ${searched}`;
  return `<section class="triage-before">
    ${head}
    ${triage.beforeCallError ? `<p class="esp-notice is-bad">${escapeHtml(triage.beforeCallError)}</p>` : ""}
    ${body}
    <footer class="triage-muted">зібрано ${escapeHtml(shortDate(data.checkedAt))}
      <button type="button" class="text-button" data-triage="before-call-refresh" ${loading ? "disabled" : ""}><i data-lucide="refresh-cw"></i><span>${loading ? "Шукаємо…" : "Оновити"}</span></button></footer>
  </section>`;
}

function companyHtml(item) {
  if (!item.contact.company) return "";
  const company = item.company;
  const loading = triage.companyLoading === item.contact.id;
  if (!company) {
    if (loading) return '<section class="triage-company is-loading"><h3><i data-lucide="building-2"></i>Про компанію</h3><p class="triage-muted">Збираємо: сайт, новини, продукти…</p></section>';
    return `<section class="triage-company"><h3><i data-lucide="building-2"></i>Про компанію</h3>${triage.companyError ? `<p class="esp-notice is-bad">${escapeHtml(triage.companyError)}</p>` : ""}<button type="button" data-triage="company"><i data-lucide="search"></i><span>Дізнатися про компанію</span></button></section>`;
  }
  const link = (url, label) => (url ? `<a href="${escapeAttr(/^https?:/.test(url) ? url : `https://${url}`)}" target="_blank" rel="noopener"><i data-lucide="external-link"></i>${label}</a>` : "");
  const facts = [["Галузь", company.industry], ["Розмір", company.size], ["Де", company.headquarters]].filter(([, value]) => value);
  return `<section class="triage-company">
    <header>
      <h3><i data-lucide="building-2"></i>Про компанію${company.name ? ` · ${escapeHtml(company.name)}` : ""}</h3>
      <div class="triage-links">${link(company.website, "Сайт")}${link(company.linkedin, "LinkedIn")}</div>
    </header>
    ${company.summary ? `<p class="triage-company-summary">${escapeHtml(company.summary)}</p>` : '<p class="triage-muted">Опису компанії в публічних джерелах не знайшлося.</p>'}
    ${facts.length ? `<div class="triage-company-facts">${facts.map(([label, value]) => `<span><small>${label}</small>${escapeHtml(value)}</span>`).join("")}</div>` : ""}
    ${company.audience ? `<p><small class="triage-muted">Клієнти:</small> ${escapeHtml(company.audience)}</p>` : ""}
    ${company.products.length ? `<div class="triage-company-chips"><small class="triage-muted">Продукти:</small>${company.products.map((name) => `<span class="pill tone-muted">${escapeHtml(name)}</span>`).join("")}</div>` : ""}
    ${company.apps.length ? `<div class="triage-company-chips"><small class="triage-muted">Застосунки:</small>${company.apps.map((name) => `<span class="pill tone-muted">${escapeHtml(name)}</span>`).join("")}</div>` : ""}
    ${company.signals.length ? `<div class="triage-company-news"><small class="triage-muted">Новини й згадки</small><ul>${company.signals.slice(0, 3).map((row) => `<li><a href="${escapeAttr(row.url)}" target="_blank" rel="noopener">${escapeHtml(row.title)}</a><small>${escapeHtml([row.publisher, row.date].filter(Boolean).join(" · "))}</small></li>`).join("")}</ul></div>` : ""}
    <footer class="triage-muted">${company.researchedAt ? `зібрано ${escapeHtml(shortDate(company.researchedAt))}` : ""}
      <button type="button" class="text-button" data-triage="company-refresh" ${loading ? "disabled" : ""}><i data-lucide="refresh-cw"></i><span>${loading ? "Оновлюємо…" : "Оновити"}</span></button></footer>
  </section>`;
}

/**
 * Фото LinkedIn дозбирується на сервері після показу картки (таск e7e9da44): кілька разів питаємо,
 * чи воно вже є, і ставимо в кружок, лише поки на екрані та сама людина.
 */
async function watchPhoto(item) {
  if (item.photo || !item.contact?.linkedin) return;
  const id = String(item.contact.id);
  for (let attempt = 0; attempt < 5; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 6000));
    if (String(triage.item?.contact?.id || "") !== id || triage.item.photo || triage.prep?.photo) return;
    const { photo, profile } = await api(`/api/triage/photo?contactId=${encodeURIComponent(id)}`).catch(() => ({}));
    if (profile && !triage.item.profile && String(triage.item?.contact?.id || "") === id) {
      triage.item.profile = profile;
      const place = rootEl()?.querySelector(".tri-profile.is-empty");
      if (place) place.outerHTML = profileHtml(profile);
    }
    if (!photo) continue;
    if (String(triage.item?.contact?.id || "") !== id) return;
    triage.item.photo = photo;
    // Лише кружок: повна перемальовка збила б курсор, якщо людина саме править текст.
    const avatar = rootEl()?.querySelector(".tri-avatar");
    if (avatar && !avatar.querySelector("img")) {
      const img = Object.assign(document.createElement("img"), { src: photo, alt: "", loading: "lazy", referrerPolicy: "no-referrer" });
      img.dataset.triPhoto = "";
      avatar.append(img);
    }
    return;
  }
}

/** New addresses and checks from the server, keeping what the card already knew about letters sent. */
function mergeAddresses(fresh = []) {
  const known = new Map(addresses().map((row) => [row.address, row]));
  triage.item.email = {
    ...triage.item.email,
    addresses: fresh.map((row) => ({ written: false, ...known.get(row.address), ...row, seen: known.get(row.address)?.seen }))
  };
}

/** The ready texts: a friend's saved first message, else the model's drafts for this contact, else empty. */
function fillTexts(item) {
  const drafts = item?.drafts;
  triage.basis = cardDraft(item).text;
  triage.texts = {
    linkedin: triage.basis,
    subject: drafts?.email?.subject || "",
    body: drafts?.email?.body || ""
  };
}

// ── малювання ─────────────────────────────────────────────────────────────

function folderName() {
  if (triage.folderId === "all") return "Усі контакти бази";
  return (triage.folders || triage.shownFolders || []).find((folder) => folder.id === triage.folderId)?.name || "папка";
}

function foldersHtml() {
  const folders = triage.folders || triage.shownFolders || [];
  return `<div class="triage-toolbar">
    <div class="triage-field"><span>Папка бази</span>
      ${dropdownHtml({ id: "triage-folder", field: "folder", value: triage.folderId, placeholder: "Оберіть папку…", options: [
        { value: "all", label: "Усі контакти бази" },
        ...folders.map((folder) => ({ value: folder.id, label: `${folder.name || "без назви"}${Number.isFinite(folder.contactCount) ? ` · ${folder.contactCount}` : ""}` }))
      ] })}
    </div>
    <div class="triage-field"><span>Продукт для текстів</span>
      ${dropdownHtml({ id: "triage-product", field: "product", value: triage.productId || "", options: pitchProductChoices(pitchProducts(), triage.productId) })}
    </div>
    <div class="triage-field is-narrow"><span>Мова</span>
      ${dropdownHtml({ id: "triage-language", field: "language", value: triage.language, options: LANGUAGES.map(([code, label]) => ({ value: code, label })) })}
    </div>
  </div>
  ${triage.folderId && triage.folderId !== "all" ? switchHtml({ on: isWarmupFolder(), attrs: "data-triage-warmup-folder", label: "Папка лише для прогріву: її люди не з'являються в «Нових» і не збагачуються" }) : ""}
  ${triage.foldersError ? `<p class="esp-notice is-bad">${escapeHtml(triage.foldersError)}</p>` : ""}`;
}

function crmFieldsHtml(contact) {
  const rows = [
    ["Компанія", contact.company], ["Посада", contact.position], ["Країна", contact.country],
    ["Пошта", contact.email], ["Телефон", contact.phone], ["Telegram", contact.telegram],
    ["Статус ліда", contact.lead_status], ["Стадія", contact.lifecycle_stage], ["Категорія", contact.category],
    ["Додано в базу", shortDate(contact.created_at)]
  ].filter(([, value]) => value);
  const link = (url, label) => (url ? `<a href="${escapeAttr(/^https?:/.test(url) ? url : `https://${url}`)}" target="_blank" rel="noopener"><i data-lucide="external-link"></i>${label}</a>` : "");
  return `<dl class="triage-fields">${rows.map(([label, value]) => `<div><dt>${label}</dt><dd>${escapeHtml(value)}</dd></div>`).join("")}</dl>
    <div class="triage-links">${link(contact.linkedin, "LinkedIn")}${link(contact.website, `Сайт · ${escapeHtml(String(contact.website).replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, ""))}`)}${link(contact.facebook, "Facebook")}</div>
    ${contact.description ? `<div class="triage-note"><strong>Нотатка з бази</strong><p>${escapeHtml(contact.description)}</p></div>` : ""}`;
}

const FIELD_WORD = { email: "пошта", emails: "ще одна пошта", linkedin: "LinkedIn", website: "сайт", phone: "телефон" };

const sameValue = (left, right) => {
  const plain = (value) => {
    const text = String(value ?? "").trim().toLowerCase().replace(/^https?:\/\/(www\.)?/, "").replace(/\/+$/, "");
    return /^[+\d\s().-]+$/.test(text) ? text.replace(/[^\d]/g, "") : text;
  };
  return plain(left) !== "" && plain(left) === plain(right);
};

// Whether a found site, phone or profile is in the base now — the owner asked
// that it go there, and the card says so next to it instead of leaving a guess.
function foundMark(item) {
  const field = { website: "website", phone: "phone", linkedin: "linkedin" }[item.type];
  if (!field) return "";
  const stored = triage.item?.contact?.[field];
  if (sameValue(stored, item.value)) return '<span class="triage-stored" title="Записано в базу">✓ у базі</span>';
  if (stored) return `<span class="triage-muted" title="У базі вже інше значення — його не перезаписано">у базі інше: ${escapeHtml(stored)}</span>`;
  return '<span class="triage-muted" title="Джерело недостатньо впевнене, щоб записати самому">не записано — перевірте</span>';
}

// «Збагатити» (Марко 03.11, таск 10b3bb63: «непомітна… після натискання нічого не відбулось…
// скільки токенів пішло»): основна кнопка, поки шукає — видно що й скільки триває, після —
// завжди явний підсумок, де шукали, що сховано й чому, і дрібно — ціна.
const ENRICH_STATE = { done: "", failed: "збій", off: "не запускався", cache: "з кешу" };

function enrichCostHtml(cost) {
  if (!cost) return "";
  const money = cost.runs
    ? `Apify: ${cost.apifyUsd != null ? `$${Number(cost.apifyUsd).toFixed(3)}` : "ціну Apify не повернув"} за ${cost.runs} ${cost.runs === 1 ? "запуск" : "запуски"}${cost.ceilingUsd ? ` (стеля $${Number(cost.ceilingUsd).toFixed(2)})` : ""}`
    : "Apify: $0 — платних запусків не було";
  const tokens = Number(cost.tokens || 0);
  const ai = tokens
    ? `AI: ${tokens.toLocaleString("uk-UA")} токенів${cost.webSearches ? ` і ${cost.webSearches} вебпошуків` : ""} на сигнали компанії ($${Number(cost.aiUsd || 0).toFixed(3)})`
    : "AI: 0 токенів";
  return `<p class="triage-enrich-cost">${ai} · ${money}${cost.signalRuns ? ` (з них ${cost.signalRuns} — пости LinkedIn)` : ""} · перевірка пошт безкоштовна</p>`;
}

function enrichSummaryHtml(enrich, others) {
  if (enrich.added?.length) return `<p class="triage-added"><i data-lucide="database"></i> Додано в базу: ${enrich.added.map((row) => `${escapeHtml(FIELD_WORD[row.field] || row.field)} <b>${escapeHtml(row.value)}</b>`).join(", ")}</p>`;
  const where = (enrich.searched || []).filter((row) => row.state === "done").map((row) => row.source);
  if (enrich.skipped?.length) return '<p class="triage-enrich-result">Нового не додано: знайдене схоже на іншу компанію — нижче чому.</p>';
  if (others.length) return '<p class="triage-enrich-result">Знайдене вже є в базі — нового не додано.</p>';
  return `<p class="triage-enrich-result">Нічого нового${where.length ? `, шукали в: ${escapeHtml(where.join(", "))}` : ""}${enrich.hidden ? "; знайдені пошти не пройшли перевірку — нижче чому" : ""}.</p>`;
}


// ── Facebook за LinkedIn ───────────────────────────────────────────────────────

const FACEBOOK_STATE = { queued: "у черзі до агента", running: "агент шукає у Facebook" };

function facebookHtml() {
  const info = triage.facebook;
  const contact = triage.item?.contact;
  if (!contact) return "";
  const button = (label, force) => `<button type="button" class="text-button" data-triage="facebook" data-force="${force ? "1" : ""}"><i data-lucide="${force ? "refresh-cw" : "search"}"></i><span>${label}</span></button>`;
  const head = '<i data-lucide="users"></i><b>Facebook</b>';
  if (info?.known) return `<div class="triage-facebook">${head} <a href="${escapeAttr(info.known)}" target="_blank" rel="noreferrer noopener">${escapeHtml(info.known.replace(/^https?:\/\/(www\.)?/, ""))}</a> <span class="triage-muted">· вже в базі</span></div>`;
  const lookup = info?.lookup;
  if (!contact.linkedin) return `<div class="triage-facebook">${head} <span class="triage-muted">Без посилання на LinkedIn шукати Facebook нема від чого.</span></div>`;
  if (!lookup) return `<div class="triage-facebook">${head} <span class="triage-muted">Ще не шукали. «Збагатити» шукає і Facebook; можна окремо:</span> ${button("Знайти Facebook", false)}</div>`;
  if (FACEBOOK_STATE[lookup.state]) return `<div class="triage-facebook" role="status">${head} <span class="triage-muted">${FACEBOOK_STATE[lookup.state]}… зазвичай 1–5 хвилин</span></div>`;
  if (lookup.state === "failed") return `<div class="triage-facebook">${head} <span class="esp-notice is-bad">Не вийшло: ${escapeHtml(lookup.error || "агент не відповів")}</span> ${button("Спробувати ще раз", true)}</div>`;
  const factors = (rows) => (rows || []).map((row) => escapeHtml(row.text)).join("; ");
  if (lookup.found) return `<div class="triage-facebook is-found">${head} <a href="${escapeAttr(lookup.found.url)}" target="_blank" rel="noreferrer noopener">${escapeHtml(lookup.found.name)}</a> <span class="pill tone-good">підтверджено</span><p class="triage-muted">${factors(lookup.found.factors)}. Записано в базу.</p></div>`;
  // «Це та людина» (Павло 11.12): людина сама підтверджує профіль — він іде в базу, і відкривається вікно з текстом.
  const possible = (lookup.possible || []).map((row) => `<li><a href="${escapeAttr(row.url)}" target="_blank" rel="noreferrer noopener">${escapeHtml(row.name)}</a> <span class="triage-muted">— ${escapeHtml(row.why)}${row.factors?.length ? `: ${factors(row.factors)}` : ""}</span> <button type="button" class="text-button" data-triage-fb-pick="${escapeAttr(row.url)}" data-name="${escapeAttr(row.name)}"><i data-lucide="user-check"></i><span>Це та людина</span></button></li>`).join("");
  return `<div class="triage-facebook">${head} <span class="triage-muted">Не знайдено.${lookup.ambiguous ? " Є кілька однаково схожих профілів." : ""} ${escapeHtml(lookup.note || "")}</span> ${button("Шукати ще раз", true)}${possible ? `<details class="triage-enrich-more" ${moreAttrs("fb-possible")}><summary>Можливі, але не підтверджені (${(lookup.possible || []).length})</summary><ul>${possible}</ul></details>` : ""}</div>`;
}

// ── «Це та людина»: профіль Facebook підтверджено, текст для Messenger (Павло 11.12) ──────────────────
// Вікно живе поза карткою: картка перемальовується, а вікно з текстом, який людина правит, лишається.

const fbDraft = { contactId: "", url: "", name: "", text: "", model: "", busy: "", error: "", copied: false };

async function pickFacebook(url, name) {
  const contact = triage.item?.contact;
  if (!contact || fbDraft.busy) return;
  Object.assign(fbDraft, { contactId: String(contact.id), url, name, text: "", model: "", busy: "confirm", error: "", copied: false });
  showFacebookDialog();
  try {
    const answer = await api("/api/triage/facebook-confirm", { method: "POST", body: JSON.stringify({ contactId: contact.id, url }) });
    if (String(triage.item?.contact?.id) === fbDraft.contactId) {
      const known = answer.known || url;
      triage.facebook = { known, lookup: answer.lookup || null };
      triage.item.contact.custom_fields = { ...(triage.item.contact.custom_fields || {}), facebook: known };
      renderTriage();
    }
  } catch (error) {
    Object.assign(fbDraft, { busy: "", error: error.message || "Не вдалося записати профіль." });
    return showFacebookDialog();
  }
  fbDraft.busy = "";
  await writeFacebookText();
}

async function writeFacebookText() {
  if (fbDraft.busy) return;
  Object.assign(fbDraft, { busy: "draft", error: "", copied: false });
  showFacebookDialog();
  try {
    const { draft } = await api("/api/triage/facebook-draft", {
      method: "POST",
      body: JSON.stringify({ contactId: fbDraft.contactId, productId: triage.productId || "", language: triage.language, name: fbDraft.name })
    });
    Object.assign(fbDraft, { text: draft?.text || "", model: draft?.model || "" });
  } catch (error) {
    fbDraft.error = error.message || "Модель не написала текст.";
  }
  fbDraft.busy = "";
  showFacebookDialog();
}

function facebookDialogHtml() {
  const status = fbDraft.busy === "confirm" ? "Записуємо профіль у базу…"
    : fbDraft.busy === "draft" ? "Модель пише текст…"
      : fbDraft.error ? "" : "Профіль записано в базу. Перевірте текст і надішліть у Messenger.";
  return `<form method="dialog" class="acc-dialog-head">
      <div>
        <h2>Повідомлення у Facebook</h2>
        <p class="acc-muted"><a href="${escapeAttr(fbDraft.url)}" target="_blank" rel="noreferrer noopener">${escapeHtml(fbDraft.name || fbDraft.url)}</a></p>
      </div>
      <button class="icon-button" value="close" aria-label="Закрити"><i data-lucide="x"></i></button>
    </form>
    <div class="triage-fb-body">
      ${status ? `<p class="triage-muted" role="status">${status}</p>` : ""}
      ${fbDraft.error ? `<p class="esp-notice is-bad">${escapeHtml(fbDraft.error)}</p>` : ""}
      <textarea id="triageFbText" rows="7" placeholder="Текст з'явиться тут" ${fbDraft.busy ? "disabled" : ""}>${escapeHtml(fbDraft.text)}</textarea>
      <div class="triage-fb-actions">
        <button type="button" class="primary-button" data-fb-dialog="send" ${fbDraft.busy || !fbDraft.text.trim() ? "disabled" : ""}><i data-lucide="${fbDraft.copied ? "check" : "send"}"></i><span>${fbDraft.copied ? "Скопійовано, Facebook відкрито" : "Скопіювати й відкрити Facebook"}</span></button>
        <button type="button" class="text-button" data-fb-dialog="redraft" ${fbDraft.busy ? "disabled" : ""}><i data-lucide="refresh-cw"></i><span>Написати ще раз</span></button>
      </div>
      ${fbDraft.model ? `<p class="triage-muted">Модель: ${escapeHtml(fbDraft.model)}</p>` : ""}
    </div>`;
}

function showFacebookDialog() {
  let dialog = document.getElementById("triageFbDialog");
  if (!dialog) {
    dialog = document.createElement("dialog");
    dialog.id = "triageFbDialog";
    dialog.className = "acc-dialog triage-fb-dialog";
    document.body.append(dialog);
    dialog.addEventListener("input", (event) => {
      if (event.target.id === "triageFbText") fbDraft.text = event.target.value;
      const send = dialog.querySelector('[data-fb-dialog="send"]');
      if (send) send.disabled = Boolean(fbDraft.busy) || !fbDraft.text.trim();
    });
    dialog.addEventListener("click", (event) => {
      const button = event.target.closest("[data-fb-dialog]");
      if (!button) return;
      if (button.dataset.fbDialog === "redraft") return void writeFacebookText();
      if (button.dataset.fbDialog === "send") {
        // Надсилає людина сама: Facebook не дає писати за неї. Текст — у буфері, профіль — у новій вкладці.
        void navigator.clipboard?.writeText(fbDraft.text).catch(() => {});
        window.open(fbDraft.url, "_blank", "noopener");
        fbDraft.copied = true;
        showFacebookDialog();
      }
    });
  }
  dialog.innerHTML = facebookDialogHtml();
  refreshIcons(dialog);
  if (!dialog.open) dialog.showModal();
}

/** Поки агент шукає, раз на 8 секунд питаємо, як іде: без перемальовування всієї картки, коли нічого не змінилось. */
function watchFacebook() {
  clearInterval(triage.facebookTimer);
  triage.facebookTimer = null;
  const contactId = triage.item?.contact?.id;
  const lookup = triage.facebook?.lookup;
  if (!contactId || !lookup || !FACEBOOK_STATE[lookup.state]) return;
  triage.facebookTimer = setInterval(async () => {
    if (triage.item?.contact?.id !== contactId) return watchFacebook();
    try {
      const answer = await api(`/api/facebook/lookup?contactId=${encodeURIComponent(contactId)}`);
      if (triage.item?.contact?.id !== contactId) return;
      triage.facebook = { known: answer.known || null, lookup: answer.lookup || null };
      if (!answer.known && FACEBOOK_STATE[answer.lookup?.state]) return;
      if (answer.known && triage.item.contact) triage.item.contact.custom_fields = { ...(triage.item.contact.custom_fields || {}), facebook: answer.known };
      readTexts();
      renderTriage();
      watchFacebook();
    } catch { /* наступна спроба через 8 с */ }
  }, 8000);
}

async function findFacebook(force) {
  const contact = triage.item?.contact;
  if (!contact) return;
  try {
    const answer = await api("/api/facebook/lookup", { method: "POST", body: JSON.stringify({ contactId: contact.id, force }) });
    triage.facebook = { known: answer.known || null, lookup: answer.lookup || null };
  } catch (error) {
    triage.facebook = { known: null, lookup: { state: "failed", error: error.message } };
  }
  readTexts();
  renderTriage();
  watchFacebook();
}

function enrichHtml() {
  const enrich = triage.enrich;
  const seconds = triage.enrichingSince ? Math.max(0, Math.round((Date.now() - triage.enrichingSince) / 1000)) : 0;
  const button = `<button type="button" class="primary-button triage-enrich-button" data-triage="enrich" ${triage.enriching ? "disabled" : ""}><i data-lucide="${triage.enriching ? "loader" : "sparkles"}"></i><span>${triage.enriching ? "Шукаємо…" : enrich ? "Збагатити ще раз" : "Збагатити"}</span></button>`;
  const running = triage.enriching
    ? `<p class="triage-enrich-progress" role="status" aria-live="polite"><span data-enrich-seconds>${seconds}</span> с · публічний пошук → платні пошуковики → перевірка знайдених пошт. Зазвичай до хвилини.</p>`
    : "";
  if (!enrich) return `<div class="triage-enrich">${button}${running || '<span class="triage-muted">Знайти пошту, телефон і профілі. Знайдена пошта перевіряється на поштовому сервері; що пройшло, і знайдений сайт, телефон, профіль — одразу записуються в базу.</span>'}</div>`;
  if (enrich.error) return `<div class="triage-enrich">${button}${running}<p class="esp-notice is-bad">Пошук не вдався: ${escapeHtml(enrich.error)}</p></div>`;
  const others = enrich.candidates.filter((item) => ["phone", "linkedin", "telegram", "whatsapp", "website"].includes(item.type));
  const searched = enrich.searched || [];
  return `<div class="triage-enrich">${button}${running}
    ${enrichSummaryHtml(enrich, others)}
    ${others.length ? `<ul class="triage-found">${others.map((item) => `<li><span class="pill tone-muted">${escapeHtml(FIELD_WORD[item.type] || item.type)}</span> <b>${escapeHtml(item.value)}</b>
      ${foundMark(item)}
      <span class="triage-muted">${escapeHtml(item.source || "")}${item.confidence != null ? ` · ${escapeHtml(String(item.confidence))}` : ""}</span></li>`).join("")}</ul>` : ""}
    ${(enrich.skipped || []).length ? `<details class="triage-enrich-more" ${moreAttrs("skipped", true)}><summary>Не записано ${enrich.skipped.length} — схоже, інша компанія</summary><ul>${enrich.skipped.map((row) => `<li>${escapeHtml(FIELD_WORD[row.field] || row.field)} <b>${escapeHtml(row.value)}</b> — ${escapeHtml(row.reason)}</li>`).join("")}</ul></details>` : ""}
    ${(enrich.hiddenEmails || []).length ? `<details class="triage-enrich-more" ${moreAttrs("hidden")}><summary>Сховано ${enrich.hiddenEmails.length} ${enrich.hiddenEmails.length === 1 ? "пошту" : "пошти"} — не підтверджено</summary><ul>${enrich.hiddenEmails.map((row) => `<li><b>${escapeHtml(row.value)}</b> — ${escapeHtml(row.reason)}</li>`).join("")}</ul></details>`
      : enrich.hidden ? `<p class="triage-muted">${enrich.hidden === 1 ? "Ще одну знайдену адресу поштовий сервер не підтвердив — її" : `Ще ${enrich.hidden} знайдені адреси поштові сервери не підтвердили — їх`} не показано й не збережено.</p>` : ""}
    ${searched.length ? `<details class="triage-enrich-more" ${moreAttrs("where")}><summary>Де шукали</summary><ul>${searched.map((row) => `<li>${escapeHtml(row.source)}: ${row.state === "done" ? `${row.found || 0} знайдено${row.records != null ? ` (${row.records} записів)` : ""}` : escapeHtml(ENRICH_STATE[row.state] || row.state)}${row.note ? ` — ${escapeHtml(row.note)}` : ""}</li>`).join("")}</ul></details>` : ""}
    ${enrichCostHtml(enrich.cost)}
  </div>`;
}

/** Лише розгортає розділ із кнопкою: пошук платний, його запускає сама кнопка «Збагатити». */
const SHOW_ENRICH = ' <button type="button" class="text-button" data-triage="show-enrich">Показати «Збагатити»</button>';

function linkedinHtml(item) {
  const { friends = [], pending = [] } = item.linkedin || {};
  const writable = friends.filter((friend) => friend.canWrite);
  const status = friends.length
    ? friends.map((friend) => `<li><i data-lucide="user-check"></i> У друзях у <b>${escapeHtml(friend.accountName)}</b>${friend.acceptedAt ? ` · прийняв ${escapeHtml(shortDate(friend.acceptedAt))}` : ""}${friend.why ? ` <span class="triage-muted">— ${escapeHtml(friend.why)}</span>` : ""}${friend.reply ? ` <span class="pill tone-warn">перше повідомлення: ${friend.reply.state === "sent" ? "надіслано" : "чекає відправки"}</span>` : ""}</li>`).join("")
    : '<li><i data-lucide="user-x"></i> Не в друзях жодного нашого акаунта</li>';
  const pendingHtml = pending.map((row) => `<li><i data-lucide="clock"></i> ${escapeHtml(PENDING_LABEL[row.status] || row.status)} — <b>${escapeHtml(row.accountName)}</b>${row.at ? `, ${escapeHtml(shortDate(row.at))}` : ""}</li>`).join("");
  const accounts = (triage.inviteAccounts || []).filter((account) => account.canSend);
  const canInvite = !friends.length && !pending.length && item.contact.linkedin;
  return `<section class="triage-channel" ${personKey("linkedin")} data-tri-channel="linkedin" ${triage.channel === "email" ? "hidden" : ""}>
    <ul class="triage-status">${status}${pendingHtml}</ul>
    <div class="tri-part">${framedProductId(triage.productId) ? framePickerHtml({ tactic: triage.tactic, prep: triage.prep, drafts: item.drafts, drafting: triage.drafting, frame: cardDraft(item).frame, gap: sourceGap(item, triage.texts.linkedin, triage.basis) }) : ""}${writable.length ? "" : '<p class="triage-muted">Чернетка першого повідомлення — надіслати її можна буде, коли людина стане другом одного з акаунтів.</p>'}</div>
    <div class="triage-pair" ${personKey("pair")}>
      <textarea data-triage-text="linkedin" rows="5" placeholder="Текст повідомлення в LinkedIn: пишеться, коли зібрано дані про людину.">\n${escapeHtml(triage.texts.linkedin)}</textarea>
      ${triage.language === "uk" ? "" : `<details class="tri-fold" data-tri-acc="uk" ${triage.opened.has("uk") ? "open" : ""}><summary>Переклад українською<small>для перевірки; правка тут змінює англійський текст</small></summary>${translationHtml()}</details>`}
    </div>
    ${writable.length ? sendFromHtml(writable) : ""}
    ${writable.length ? '<p class="triage-muted">Повідомлення стане в чергу акаунта й піде за кілька хвилин: ручне надсилання вікна сесій не чекає.</p>' : ""}
    ${!writable.length && friends.length ? '<p class="triage-muted">Через ці акаунти звідси не написати.</p>' : ""}
    ${canInvite ? inviteHtml(accounts) : ""}
    ${!friends.length && !pending.length && !item.contact.linkedin ? `<p class="triage-muted">У базі немає посилання на LinkedIn — запит у друзі нікуди надіслати. «Збагатити» може знайти профіль.${SHOW_ENRICH}</p>` : ""}
  </section>`;
}

/** How much an account can still send today, in words: «ще 2 сьогодні», or that it goes tomorrow. */
function inviteRoom(account) {
  return account.connectsLeft > 0 ? `сьогодні ще ${account.connectsLeft}` : "ліміт на сьогодні вичерпано — піде завтра";
}

/**
 * Not a friend yet: a LinkedIn message can only go to a friend, so the step is
 * a request. A request on an account with nothing left today is still taken —
 * it waits in the account's queue and goes out tomorrow — and the line under
 * the button says which of the two it will be.
 */
/**
 * З якого акаунта писати (Марко 16.12, таск e7e9da44). LinkedIn дає написати лише другові, тож
 * вибрати можна акаунти, у яких людина в друзях; решта наших акаунтів у списку сірі з причиною.
 */
function sendFromHtml(writable) {
  const chosen = writable.find((friend) => friend.outreachId === triage.sendFrom) || writable[0];
  const names = new Set(writable.map((friend) => friend.accountName));
  const others = (triage.inviteAccounts || []).filter((account) => account.label && !names.has(account.label));
  const options = [
    ...writable.map((friend) => ({ value: friend.outreachId, label: friend.accountName, hint: "у друзях: можна писати" })),
    ...others.map((account) => ({ value: `off:${account.id}`, label: account.label, disabled: true, hint: "не в друзях: лише запит у друзі" }))
  ];
  return `<div class="tri-send">
    <div class="tri-send-from"><span>Писати з акаунта</span>
      ${dropdownHtml({ id: "triage-send-from", field: "send-from", value: chosen.outreachId, options })}
    </div>
    <button type="button" class="primary-button" data-triage-send-linkedin="${escapeAttr(chosen.outreachId)}" ${triage.sending ? "disabled" : ""}><i data-lucide="send"></i><span>Надіслати через ${escapeHtml(chosen.accountName)}</span></button>
  </div>
  ${writable.length === 1 ? `<p class="triage-muted">${escapeHtml(chosen.accountName)}: єдиний наш акаунт, у якого людина в друзях; LinkedIn дає писати лише друзям.</p>` : ""}`;
}

function inviteHtml(accounts) {
  const chosen = accounts.find((account) => account.id === triage.inviteAccount) || accounts[0];
  const known = Boolean(triage.inviteAccounts);
  if (known && !accounts.length) return '<p class="triage-muted">Написати в LinkedIn можна лише другові, а запит у друзі зараз не надішле жоден акаунт.</p>';
  return `<div class="triage-invite">
    <p class="triage-muted">Написати в LinkedIn можна лише другові — спершу запит у друзі. Коли людина прийме його, вона повернеться сюди першою.</p>
    <div class="triage-invite-row">
      <div class="triage-inline"><span>З акаунта</span>
        ${dropdownHtml({ id: "triage-invite-account", field: "invite-account", value: chosen?.id || "", disabled: !known, placeholder: triage.unread.has("inviteAccounts") ? "Не прочитали" : "Читаємо…", options: accounts.map((account) => ({ value: account.id, label: `${account.label} · ${inviteRoom(account)}` })) })}
      </div>
      <button type="button" data-triage="invite" ${triage.sending || !known ? "disabled" : ""}><i data-lucide="user-plus"></i><span>${!known || chosen.connectsLeft > 0 ? "Надіслати запит у друзі" : "Поставити запит на завтра"}</span></button>
    </div>
    <p class="triage-muted">${!known ? unreadHtml("inviteAccounts", "акаунти для запиту") : chosen.connectsLeft > 0 ? "Запит піде в найближчій сесії акаунта, у вікні прогріву." : `У ${escapeHtml(chosen.label)} денний ліміт запитів уже вичерпано — запит чекатиме в черзі й піде завтра.`}</p>
  </div>`;
}

/** One address as a row: a tick when its mailbox is confirmed, «!» with the reason when it is not. */
function addressRowHtml(row) {
  const status = row.check?.status;
  const ok = status === "valid";
  const why = !row.check ? "перевіряємо на поштовому сервері…" : `${row.check.reason || status}${row.check.checkedAt ? ` · перевірено ${shortDate(row.check.checkedAt)}` : ""}`;
  const mark = !row.check
    ? '<span class="triage-check is-pending" title="перевіряємо на поштовому сервері…">…</span>'
    : ok ? `<span class="triage-check is-ok" title="${escapeAttr(why)}">✓</span>`
      : `<span class="triage-check is-bad" title="${escapeAttr(why)}">!</span>`;
  const sentLine = row.written ? ` <span class="triage-muted">· уже писали${row.writtenAt ? ` ${escapeHtml(shortDate(row.writtenAt))}` : ""}${row.writtenFrom ? ` з ${escapeHtml(row.writtenFrom)}` : ""}</span>` : "";
  return `<li class="${ok ? "" : "is-off"}" data-key="address-${escapeAttr(row.address)}">
    <label class="triage-address" title="${escapeAttr(why)}">
      <input type="checkbox" data-triage-address="${escapeAttr(row.address)}" ${triage.selected.has(row.address) ? "checked" : ""} ${ok && !row.written ? "" : "disabled"} />
      ${mark}<b>${escapeHtml(row.address)}</b>
      <span class="triage-muted">${row.source === "found" ? "знайдено збагаченням" : "з бази"}</span>${sentLine}
    </label>
  </li>`;
}

/**
 * The mailbox to send from — a picker of our own, not the browser's select
 * (owner 13.10): grouped by domain, a small gap between domains, each with
 * today's count against its limit; a full one says so and cannot be picked.
 */
function mailboxPickerHtml(mailboxes) {
  if (!triage.mailboxes) return `<div class="triage-picker is-empty"><i data-lucide="mail"></i><span>${triage.unread.has("mailboxes") ? "Не прочитали пошти" : "Читаємо пошти…"}</span></div>`;
  if (!mailboxes.length) return '<div class="triage-picker is-empty"><i data-lucide="mail-x"></i><span>Немає пошти для розсилки</span></div>';
  const chosen = mailboxes.find((sender) => sender.email === triage.mailbox) || mailboxes[0];
  const room = (sender) => `${sender.today}/${sender.limit}`;
  const groups = new Map();
  for (const sender of mailboxes) {
    const domain = sender.domain || sender.email.split("@")[1];
    if (!groups.has(domain)) groups.set(domain, []);
    groups.get(domain).push(sender);
  }
  return `<div class="triage-picker ${triage.pickerOpen ? "is-open" : ""}">
    <button type="button" class="triage-picker-button" data-triage="picker" aria-haspopup="listbox" aria-expanded="${triage.pickerOpen ? "true" : "false"}">
      <span class="triage-picker-avatar">${escapeHtml(chosen.email.charAt(0).toUpperCase())}</span>
      <span class="triage-picker-text"><b>${escapeHtml(chosen.email)}</b><small>сьогодні ${room(chosen)}</small></span>
      <i data-lucide="chevron-down"></i>
    </button>
    ${triage.pickerOpen ? `<div class="triage-picker-menu" role="listbox">${[...groups.entries()].map(([domain, group]) => `
      <div class="triage-picker-group">
        <div class="triage-picker-domain">${escapeHtml(domain)}</div>
        ${group.map((sender) => {
          const full = sender.today >= sender.limit;
          return `<button type="button" role="option" class="triage-picker-option ${sender.email === chosen.email ? "is-chosen" : ""}" data-triage-pick="${escapeAttr(sender.email)}" aria-selected="${sender.email === chosen.email}" ${full ? "disabled" : ""}>
            <span>${escapeHtml(sender.email.split("@")[0])}<small>@${escapeHtml(domain)}</small></span>
            <span class="triage-picker-room ${full ? "is-full" : ""}">${full ? "ліміт на сьогодні" : room(sender)}</span>
            ${sender.email === chosen.email ? '<i data-lucide="check"></i>' : ""}
          </button>`;
        }).join("")}
      </div>`).join("")}</div>` : ""}
  </div>`;
}

function emailHtml(item) {
  const list = addresses();
  const mailboxes = triage.mailboxes || [];
  const chosen = list.filter((row) => triage.selected.has(row.address));
  const locked = !triage.liveSend;
  const off = "Відправку листів зараз вимкнено для всіх. Увімкнути її може адміністратор.";
  const note = triage.liveSend === null ? unreadHtml("liveSend", "стан відправки листів")
    : locked ? `<i data-lucide="lock"></i> ${off}`
      : !triage.mailboxes ? unreadHtml("mailboxes", "пошти для розсилки")
        : "Лист пройде ті самі перевірки, що й кампанія: виключення, верифікацію, ліміти пошти й робочі години одержувача.";
  const label = chosen.length > 1 ? `Надіслати ${chosen.length} листи з ${triage.mailbox || "пошти"}` : `Надіслати з ${triage.mailbox || "пошти"}`;
  // Адреси немає — листа ні пишемо, ні показуємо (власник 30.11: «чому писати, якщо збагачення нічого не знайшло»).
  // Знайшлась після «Збагатити» — лист пишеться сам (див. enrich → draftTexts).
  if (!list.length) {
    return `<section class="triage-channel" ${personKey("email")} data-tri-channel="email" ${triage.channel === "email" ? "" : "hidden"}>
    <ul class="triage-status"><li><i data-lucide="mail-x"></i> ${triage.enrich && !triage.enrich.error && !(triage.enrich.added || []).length ? "Адреси не знайшлось — листа не пишемо, лише LinkedIn" : `Адреси в базі немає — «Збагатити» може знайти й перевірити; лист напишеться, коли вона з'явиться${SHOW_ENRICH}`}</li></ul>
  </section>`;
  }
  return `<section class="triage-channel" ${personKey("email")} data-tri-channel="email" ${triage.channel === "email" ? "" : "hidden"}>
    <ul class="triage-addresses">${list.map(addressRowHtml).join("")}</ul>
    <div class="tri-part">${list.length > 1 ? '<p class="triage-muted">Позначте, на які адреси писати. Усі листи підуть з однієї пошти — вибраної нижче.</p>' : ""}${framedProductId(triage.productId) ? "" : tacticHtml()}</div>
    <input data-triage-text="subject" placeholder="Тема" value="${escapeAttr(triage.texts.subject)}" />
    <textarea data-triage-text="body" rows="8" placeholder="${triage.drafting || (triage.prep && triage.prep.state !== "done") ? "Лист пишеться, коли зібрано всі дані…" : "Текст листа. Лише простий текст; підпис і відписка додаються самі."}">\n${escapeHtml(triage.texts.body)}</textarea>
    <div class="triage-actions">
      ${mailboxPickerHtml(mailboxes)}
      <button type="button" class="primary-button" data-triage="send-email" ${!chosen.length || !mailboxes.length || locked || triage.sending ? "disabled" : ""} title="${escapeAttr(triage.liveSend === false ? off : "")}"><i data-lucide="send"></i><span>${escapeHtml(label)}</span></button>
    </div>
    <p class="triage-muted">${note}</p>
  </section>`;
}

const initials = (name) => String(name || "?").split(/\s+/).filter(Boolean).slice(0, 2).map((word) => word[0]).join("").toUpperCase();
const linkTo = (url) => (/^https?:/.test(url) ? url : `https://${url}`);

/**
 * Головний сигнал для зони 1 (таск e7e9da44): чому писати саме йому. Спершу сигнал обраного фрейму
 * (Stelemind), далі свіжий факт «Перед розмовою», далі новина компанії. Завжди з джерелом і датою, якщо є.
 */
function mainSignal(item) {
  const frame = item.drafts?.frame;
  if (frame?.signal && !frame.unknownSource) return { text: frame.signal, url: frame.sourceUrl, date: frame.sourceDate, kind: frame.sourceKind };
  const fact = item.beforeCall?.facts?.[0];
  if (fact) return { text: fact.text, url: fact.url, date: fact.date, kind: fact.whose === "person" ? "пост людини" : fact.publisher };
  const news = item.company?.signals?.[0];
  if (news) return { text: news.title, url: news.url, date: news.date, kind: news.publisher };
  return null;
}

/**
 * Що людина сама пише в LinkedIn (таск 88192844): заголовок, нинішня посада зі стажем і «про себе»,
 * згорнуте, якщо довге. Профіль збирає крок «Профіль людини в LinkedIn» і приходить пізніше за картку:
 * місце під нього стоїть одразу, щоб поле повідомлення не їхало вниз (таск 8aa7ef3a). Без LinkedIn блоку немає.
 */
function profileHtml(profile) {
  if (!profile) {
    if (!triage.item?.contact?.linkedin) return "";
    const reading = !triage.prep || triage.prep.state !== "done";
    return `<div class="tri-profile is-empty">
    <span class="tri-k">LinkedIn</span>
    <div><p class="triage-muted">${reading ? "Читаємо профіль…" : "З профілю ще нічого не зібрано."}</p></div>
  </div>`;
  }
  const job = profile.current || {};
  const since = [job.since && `з ${job.since}`, job.duration].filter(Boolean).join(", ");
  const role = [job.title, job.company].filter(Boolean).join(" · ");
  const about = String(profile.about || "");
  return `<div class="tri-profile">
    <span class="tri-k">LinkedIn</span>
    <div>
      ${profile.headline ? `<p class="tri-profile-headline" title="${escapeAttr(profile.headline)}">${escapeHtml(profile.headline)}</p>` : ""}
      ${role ? `<p class="tri-profile-job" title="${escapeAttr(role)}">${escapeHtml(role)}${since ? ` <span class="triage-muted">(${escapeHtml(since)})</span>` : ""}</p>` : ""}
      ${about ? (about.length > 90
        ? `<details class="tri-profile-about" ${moreAttrs("about")}><summary><b>${escapeHtml(about.slice(0, 160))}…</b> <span>ще</span></summary><p>${escapeHtml(about)}</p></details>`
        : `<p class="tri-profile-about">${escapeHtml(about)}</p>`) : ""}
    </div>
  </div>`;
}

/** Зона 1: хто це і чому саме він. */
function whoHtml(item) {
  const contact = item.contact;
  const { friends = [], pending = [] } = item.linkedin || {};
  const valid = addresses().filter((row) => row.check?.status === "valid").length;
  const block = item.companyBlock || triage.prep?.companyBlock;
  const signal = mainSignal(item);
  // Фото з профілю LinkedIn (крок «Профіль людини»); не відкрилось, то лишаються ініціали.
  const photo = triage.brokenPhotos.has(item.photo || triage.prep?.photo) ? "" : item.photo || triage.prep?.photo || "";
  const preparing = triage.prep && triage.prep.state !== "done";
  const tags = [
    contact.lead_status ? `<span class="tri-tag">статус: ${escapeHtml(contact.lead_status)}</span>` : "",
    `<span class="tri-tag ${friends.length ? "is-ok" : ""}">${friends.length ? `LinkedIn: у друзях ${escapeHtml(friends[0].accountName)}` : pending.length ? "LinkedIn: запит чекає" : contact.linkedin ? "LinkedIn: не в друзях" : "LinkedIn: профілю немає"}</span>`,
    `<span class="tri-tag ${valid ? "is-ok" : ""}">${addresses().length ? `Пошта: ${valid} з ${addresses().length} підтверджено` : "Пошти немає"}</span>`
  ].join("");
  const where = [contact.position && escapeHtml(contact.position), contact.company && `<b>${escapeHtml(contact.company)}</b>`, contact.country && escapeHtml(contact.country)].filter(Boolean).join(" · ");
  const links = [
    contact.linkedin ? `<a href="${escapeAttr(linkTo(contact.linkedin))}" target="_blank" rel="noopener"><i data-lucide="linkedin"></i>LinkedIn</a>` : "",
    contact.website ? `<a href="${escapeAttr(linkTo(contact.website))}" target="_blank" rel="noopener"><i data-lucide="globe"></i>${escapeHtml(String(contact.website).replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, ""))}</a>` : ""
  ].join("");
  return `<section class="tri-zone tri-who" ${personKey("who")}>
    <div class="tri-zone-label"><i>1</i>Хто це і чому він</div>
    <div class="tri-person">
      <div class="tri-avatar">${escapeHtml(initials(contact.name))}${photo ? `<img src="${escapeAttr(photo)}" alt="" loading="lazy" referrerpolicy="no-referrer" data-tri-photo>` : ""}</div>
      <div class="tri-person-text">
        <h2>${escapeHtml(contact.name || "без імені")}</h2>
        <p class="tri-role">${where}</p>
        <div class="tri-tags">${tags}</div>
        ${links ? `<div class="tri-links">${links}</div>` : ""}
      </div>
    </div>
    ${profileHtml(item.profile || triage.prep?.profile)}
    <div class="tri-signal">
      <span class="tri-k">Сигнал</span>
      <span>${signal ? escapeHtml(signal.text) : preparing ? '<span class="triage-muted">шукаємо: пости, новини, зміни в компанії…</span>' : '<span class="triage-muted">свіжого сигналу не знайдено: пишемо від ролі й ринку</span>'}</span>
      ${signal ? `<span class="tri-k">Джерело</span><span>${signal.url ? `<a href="${escapeAttr(signal.url)}" target="_blank" rel="noopener">${escapeHtml(signal.kind || "джерело")}</a>` : escapeHtml(signal.kind || "без посилання")}${signal.date ? ` · ${escapeHtml(/^\d{4}-\d{2}-\d{2}/.test(signal.date) ? signal.date.slice(0, 10).split("-").reverse().join(".") : signal.date)}` : ""}</span>` : ""}
    </div>
    ${block?.conversation?.going ? `<p class="tri-warn"><i data-lucide="triangle-alert"></i>Розмова з компанією вже йде: ${escapeHtml((block.conversation.with || []).join(", "))}${block.conversation.by?.length ? `, веде ${escapeHtml(block.conversation.by.join(", "))}` : ""}. Холодно не пишемо: узгодьте з тим, хто веде.</p>` : ""}
  </section>`;
}

/** Зона 2: повідомлення. Канал вкладками, текст, згорнутий переклад, дії. */
function messageHtml(item) {
  const list = addresses();
  if (!triage.channel) triage.channel = !item.contact.linkedin && list.length ? "email" : "linkedin";
  const { friends = [] } = item.linkedin || {};
  return `<section class="tri-zone tri-message" ${personKey("message")}>
    <div class="tri-zone-label"><i>2</i>Повідомлення</div>
    ${segmentedHtml([
      ["linkedin", "LinkedIn", friends.length ? "у друзях" : "запит у друзі"],
      ["email", "Пошта", list.length ? `${list.length} ${list.length === 1 ? "адреса" : "адреси"}` : "адреси немає"]
    ], triage.channel, 'data-triage="channel" data-channel', { tabs: true, className: "tri-tabs" })}
    ${linkedinHtml(item)}
    ${emailHtml(item)}
    <div class="tri-actions">
      <button type="button" data-triage="draft" ${triage.drafting ? "disabled" : ""} title="Написати повідомлення й лист заново за правилами й даними про людину"><i data-lucide="refresh-cw"></i><span>${triage.drafting ? "Пишемо…" : item.drafts ? "Переписати" : "Написати"}</span></button>
      <span class="tri-spacer"></span>
      <button type="button" class="tri-ghost" data-triage="skip"><i data-lucide="skip-forward"></i><span>Пропустити</span></button>
      <button type="button" class="tri-ghost" data-triage="warmup-only" title="Людина в друзях лише для прогріву акаунта: більше не з'явиться в «Нових», і на неї нічого не витрачаємо"><i data-lucide="flame"></i><span>Лише прогрів</span></button>
      <button type="button" class="tri-ghost is-danger" data-triage="invalid"><i data-lucide="ban"></i><span>Не валідний</span></button>
    </div>
  </section>`;
}

/** Один розділ зони 3: згорнутий, з коротким підсумком праворуч; розгорнуте пам'ятається. */
function detailHtml(key, icon, title, summary, body) {
  if (!body) return "";
  return `<details class="tri-acc" data-key="acc-${key}" data-tri-acc="${key}" ${triage.opened.has(key) ? "open" : ""}>
    <summary><i data-lucide="${icon}"></i><span>${title}</span><small>${summary || ""}</small></summary>
    <div class="tri-acc-body">${body}</div>
  </details>`;
}

function prepSummary() {
  const prep = triage.prep;
  if (!prep) return "збираємо…";
  const done = prep.steps.filter((step) => step.state !== "pending" && step.state !== "running").length;
  return prep.state === "done" ? "готово" : `${done} з ${prep.steps.length}`;
}

/** Зона 3: деталі, згорнуті. */
function detailsHtml(item) {
  const block = item.companyBlock || triage.prep?.companyBlock;
  const company = item.company;
  const facts = item.beforeCall?.facts?.length;
  const enrich = triage.enrich;
  const fb = triage.facebook;
  return `<aside class="tri-zone tri-details">
    <div class="tri-zone-label"><i>3</i>Деталі</div>
    ${[
      detailHtml("company-block", "users-round", "Ця компанія", block ? ((block.people || []).length ? `ще ${(block.people || []).length} у базі, писали ${block.written || 0}` : "більше нікого в базі") : "", block ? companyBlockHtml(block) : ""),
      detailHtml("company", "building-2", "Про компанію", company?.researchedAt ? `досьє ${escapeHtml(shortDate(company.researchedAt))}` : triage.companyLoading ? "збираємо…" : "", companyHtml(item)),
      detailHtml("before", "message-circle-question", "Перед розмовою", item.beforeCall ? (item.beforeCall.empty ? "сигналів немає" : `${facts || 0} фактів`) : "", beforeCallHtml(item)),
      detailHtml("enrich", "search", "Знайдені контакти", triage.enriching ? "шукаємо…" : enrich ? ((enrich.added || []).length ? `+${enrich.added.length} у базі` : "нового немає") : "", enrichHtml()),
      detailHtml("facebook", "users", "Facebook", fb?.known ? "знайдено" : fb?.lookup?.state === "queued" || fb?.lookup?.state === "running" ? "шукає, 1-5 хв" : "", facebookHtml()),
      detailHtml("crm", "database", "Поля CRM", item.contact.lead_status ? `статус: ${escapeHtml(item.contact.lead_status)}` : "", crmFieldsHtml(item.contact)),
      detailHtml("prep", "list-checks", "Підготовка картки", prepSummary(), prepHtml())
    ].join("")}
  </aside>`;
}

function cardHtml(item) {
  return `<article class="tri-card" ${personKey("lead")}>
    <div class="tri-col">${whoHtml(item)}${messageHtml(item)}</div>
    ${detailsHtml(item)}
  </article>`;
}

/** Верх сторінки: де працюємо (папка, продукт, мова) і скільки лишилось; усе налаштування в шухляді. */
function topHtml(item) {
  const product = pitchProducts().find((row) => String(row.id) === String(triage.productId || ""));
  const language = LANGUAGES.find(([code]) => code === triage.language)?.[1] || triage.language;
  const where = item?.contact && !item.done
    ? item.phase === "friends" ? `друзів, яким ще не писали: ${item.friendsLeft}` : `${(item.cursor || 0) + 1}${item.total ? ` з ${item.total.toLocaleString("uk-UA")}` : ""}`
    : "";
  const chip = (label, value) => `<button type="button" class="tri-chip" data-triage="drawer-open"><span>${label}</span><b>${escapeHtml(value)}</b></button>`;
  return `<div class="tri-top">
    <div class="tri-chips">
      ${chip("Папка", triage.folderId ? folderName() : "не вибрано")}
      ${chip("Продукт", product?.name || "AI підбере")}
      ${chip("Мова", language)}
    </div>
    <span class="tri-spacer"></span>
    ${where ? `<span class="tri-count">${where}</span>` : ""}
    <button type="button" data-triage="drawer-open"><i data-lucide="sliders-horizontal"></i><span>Налаштування</span></button>
  </div>`;
}

/** Шухляда «Налаштування «Нових»»: папка, продукт, мова, збагачення з витратами, облік фреймів. */
function drawerHtml() {
  const open = triage.drawer || !triage.folderId;
  return `<div class="tri-veil" ${open && triage.folderId ? "" : "hidden"}></div>
  <aside class="tri-drawer ${open ? "is-open" : ""} ${triage.drawerEnter ? "is-entering" : ""} ${triage.folderId ? "" : "is-inline"}" aria-label="Налаштування «Нових»" ${open ? "" : "hidden"}>
    <header><h3>Налаштування «Нових»</h3>${triage.folderId ? '<button type="button" class="tri-ghost" data-triage="drawer-close" aria-label="Закрити"><i data-lucide="x"></i></button>' : ""}</header>
    <p class="triage-muted">Звідки люди, про що й якою мовою пише AI, що платно шукаємо. Робочий екран не займає.</p>
    ${foldersHtml()}
    ${panelsHtml()}
  </aside>`;
}

/** Над карткою: налаштування збагачення з витратами і облік фреймів (таск 95ef8e5d). Розгортаються за кліком. */
function panelsHtml() {
  const product = pitchProducts().find((row) => String(row.id) === String(triage.productId || ""));
  return `<div class="triage-panels">
    <details class="triage-panel" data-triage-panel="enrich" ${triage.panels.enrich ? "open" : ""}>
      <summary><i data-lucide="sliders-horizontal"></i>Збагачення: налаштування і витрати</summary>
      ${triage.panels.enrich ? enrichPanelHtml(triage.enrichPanel, { productId: triage.productId || "", productName: product?.name || "" }) : ""}
    </details>
    <details class="triage-panel" data-triage-panel="frames" ${triage.panels.frames ? "open" : ""}>
      <summary><i data-lucide="table-2"></i>Перші повідомлення: що спрацювало${product ? ` · ${escapeHtml(product.name)}` : ""}</summary>
      ${triage.panels.frames ? framesTableHtml(triage.framesData) : ""}
    </details>
  </div>`;
}

async function loadEnrichPanel(body = null) {
  try {
    const query = new URLSearchParams({ productId: triage.productId || "", n: String(triage.enrichN || 10) });
    const data = body
      ? await api(`/api/triage/enrich-settings?${query}`, { method: "POST", body: JSON.stringify({ productId: triage.productId || "", ...body }) })
      : await api(`/api/triage/enrich-settings?${query}`);
    triage.enrichPanel = { data };
  } catch (error) {
    triage.enrichPanel = { ...(triage.enrichPanel || {}), error: error.message || "Не вдалося прочитати налаштування." };
    if (body) say(error.message || "Не збережено.", "is-bad");
  }
  renderTriage();
}

/** Інший продукт: розгорнуті панелі показують його налаштування й облік. */
function refreshPanels() {
  if (triage.panels.enrich) void loadEnrichPanel();
  if (triage.panels.frames) void loadFrames();
}

async function loadFrames() {
  try {
    triage.framesData = await api(`/api/triage/frames?${new URLSearchParams({ productId: triage.productId || "" })}`);
  } catch (error) {
    triage.framesData = { error: error.message || "Не вдалося прочитати облік." };
  }
  renderTriage();
}

/** Картка заходить під inert і виходить з-під нього тим самим вузлом, а не малюється наново. */
function moveCard(root, inert) {
  const card = root.querySelector(".tri-card");
  const shell = card?.closest(".tri-preview");
  if (!card || Boolean(shell) === inert) return;
  if (shell) return void shell.replaceWith(card);
  const box = document.createElement("div");
  box.className = "tri-preview";
  card.replaceWith(box);
  box.append(card);
}

export function renderTriage() {
  persistTriage();
  const root = rootEl();
  if (!root) return;
  const item = triage.item;
  let body;
  // Що це і що буде після вибору (Марко 19.10: «не дуже розумію призначення цього»).
  if (!triage.folderId) body = '<div class="triage-empty"><i data-lucide="folder-open"></i><strong>Оберіть папку бази — і тут з\'явиться перша людина</strong><p>Люди з папки CRM, яким ще ніхто не писав, по одному: спершу ті, хто вже в друзях наших LinkedIn-акаунтів. Про кожного сервер сам збере пошти, компанію й напише лист; ви надсилаєте повідомлення в LinkedIn, запит у друзі чи лист — або «Не валідний», «Пропустити». «Продукт» і «Мова» — про що й якою мовою AI пише текст.</p></div>';
  else if (triage.loading && !item) body = `<div class="empty-state triage-searching" role="status">Шукаю ${triage.cursor ? "наступну" : "першу"} людину в папці «${escapeHtml(folderName())}»… У великій папці це може тривати до хвилини.</div>`;
  else if (triage.error) body = `<div class="triage-empty"><i data-lucide="circle-alert"></i><strong>Не вдалося прочитати папку</strong><p>${escapeHtml(triage.error)}</p><button type="button" data-triage="retry">Спробувати ще раз</button></div>`;
  else if (item?.warmupFolder) body = '<div class="triage-empty"><i data-lucide="flame"></i><strong>Ця папка лише для прогріву</strong><p>Її люди додаються в друзі заради прогріву акаунтів: у «Нових» їх немає, і на них нічого не витрачаємо. Зняти позначку можна в налаштуваннях «Нових».</p><button type="button" data-triage="warmup-folder-off">Зняти позначку з папки</button></div>';
  else if (item?.done || !item?.contact) body = '<div class="triage-empty"><i data-lucide="party-popper"></i><strong>У цій папці всіх уже опрацьовано</strong><p>Кожному або вже писали, або його позначено невалідним. Пропущених знову покаже «Почати папку спочатку».</p><button type="button" data-triage="restart">Почати папку спочатку</button></div>';
  // З цією людиною щойно закінчили: поки читається наступна, діяти над нею вже не можна.
  else if (triage.loading && !triage.preview) body = `<p class="esp-notice" role="status">Відкриваю наступну людину…</p><div class="tri-preview" inert aria-busy="true">${cardHtml(item)}</div>`;
  // Знімок до свіжої відповіді: видно, але ще не натискається.
  else body = triage.preview ? `<div class="tri-preview" inert aria-busy="true">${cardHtml(item)}</div>` : cardHtml(item);
  // Шухляда перемальовується разом з усім: прокрутка в ній не має скакати вгору після кожного перемикача.
  const drawerScroll = root.querySelector(".tri-drawer")?.scrollTop || 0;
  // Список, відкритий угору (dropdown.js ставить клас сам), від оновлення картки не перевертається.
  const upward = root.querySelector(".dd.is-open.is-up")?.dataset.dd;
  moveCard(root, body.includes('<div class="tri-preview"'));
  // Міняється лише змінене: набране, курсор, фото й розгорнуте лишаються (таск 8aa7ef3a).
  patchHtml(root, `${topHtml(item)}${drawerHtml()}<div class="tri-part">${triage.notice ? `<p class="esp-notice ${triage.tone}" role="status">${escapeHtml(triage.notice)}</p>` : ""}</div>${body}${recentHtml()}`);
  if (upward) root.querySelector(`.dd.is-open[data-dd="${upward}"]`)?.classList.add("is-up");
  const drawer = root.querySelector(".tri-drawer");
  if (drawer && drawerScroll) drawer.scrollTop = drawerScroll;
  triage.drawerEnter = false;
  refreshIcons(root);
  if (!triage.preview) ensureTranslation();
}

// ── переклад під повідомленням ────────────────────────────────────────────────

/** Українська версія LinkedIn-повідомлення — тьмяним кольором у тому ж вікні. Для української мови не потрібна. */
function translationHtml() {
  if (triage.language === "uk") return "";
  const uk = triage.uk;
  const note = uk.error ? `<p class="triage-pair-note is-bad">${escapeHtml(uk.error)}</p>` : uk.loading ? '<p class="triage-pair-note">Перекладаю…</p>' : "";
  return `<textarea class="triage-translation" data-triage-uk rows="4" placeholder="Тут з'явиться переклад українською — його можна правити, і англійський текст підлаштується.">\n${escapeHtml(uk.text)}</textarea>${note}`;
}

function ukEl() { return rootEl()?.querySelector("[data-triage-uk]"); }
function enEl() { return rootEl()?.querySelector('[data-triage-text="linkedin"]'); }
function setNote(text, bad = false) {
  const box = ukEl()?.closest(".triage-pair");
  if (!box) return;
  let note = box.querySelector(".triage-pair-note");
  if (!text) return void note?.remove();
  if (!note) { note = document.createElement("p"); box.append(note); }
  note.className = `triage-pair-note${bad ? " is-bad" : ""}`;
  note.textContent = text;
}

/** Переклад однієї сторони в іншу; застарілу відповідь (текст уже змінили) відкидаємо. */
async function translateSide(from) {
  const uk = triage.uk;
  const source = (from === "uk" ? uk.text : triage.texts.linkedin).trim();
  if (!source) {
    if (from === "en") { uk.text = ""; uk.for = ""; const box = ukEl(); if (box) box.value = ""; setNote(""); }
    return;
  }
  const seq = ++uk.seq;
  uk.loading = true; uk.error = "";
  setNote("Перекладаю…");
  try {
    const { text } = await api("/api/today/translate", { method: "POST", body: JSON.stringify({ text: source, to: from === "uk" ? triage.language : "uk" }) });
    if (seq !== uk.seq) return;
    if (from === "uk") {
      triage.texts.linkedin = text; triage.dirty.add("linkedin");
      uk.for = text;
      const box = enEl(); if (box) box.value = text;
    } else {
      uk.text = text; uk.for = source;
      const box = ukEl(); if (box) box.value = text;
    }
    setNote("");
  } catch (error) {
    if (seq !== uk.seq) return;
    uk.error = error?.message || "Не вдалося перекласти.";
    uk.errorFor = triage.texts.linkedin.trim();
    setNote(uk.error, true);
  } finally {
    if (seq === uk.seq) uk.loading = false;
  }
}

function scheduleTranslation(from) {
  clearTimeout(triage.uk.timer);
  triage.uk.seq += 1;
  triage.uk.errorFor = "";
  triage.uk.waiting = true;
  triage.uk.timer = setTimeout(() => { triage.uk.waiting = false; translateSide(from); }, 900);
}

/** Нова людина: переклад попередньої (і той, що ще йде) у її повідомлення не потрапляє. */
function dropOldTranslation(contactId) {
  const uk = triage.uk;
  const person = String(contactId || "");
  if (uk.person === person) return;
  clearTimeout(uk.timer);
  Object.assign(uk, { person, seq: uk.seq + 1, loading: false, waiting: false, error: "", errorFor: "" });
  if (!uk.for || uk.for !== triage.texts.linkedin.trim()) Object.assign(uk, { text: "", for: "" });
}

/** Після малювання: з'явився чи змінився англійський текст без перекладу — перекласти. */
function ensureTranslation() {
  const uk = triage.uk;
  if (triage.language === "uk" || uk.loading || uk.waiting) return;
  const text = triage.texts.linkedin.trim();
  if (uk.errorFor === text) return;
  if (text && uk.for !== text) translateSide("en");
  else if (!text && triage.uk.text) translateSide("en");
}

// ── дії ───────────────────────────────────────────────────────────────────

function readTexts() {
  const root = rootEl();
  for (const field of ["linkedin", "subject", "body"]) {
    const input = root?.querySelector(`[data-triage-text="${field}"]`);
    if (input) triage.texts[field] = input.value;
  }
}

function say(text, tone = "is-ok") {
  triage.notice = text;
  triage.tone = tone;
}

const isWarmupFolder = () => (triage.warmupFolders || []).includes(String(triage.folderId || ""));

/** Чи та сама людина ще на екрані: поки дія йшла, могли натиснути «Пропустити», і картка вже чужа. */
const stillOn = (contact) => !triage.loading && triage.item?.contact?.id === contact.id;

/** Дію завершено: далі наступна людина, а якщо до неї вже перейшли, її картка й текст лишаються. */
function nextAfter(contact) {
  if (stillOn(contact)) return loadNext();
  readTexts();
  renderTriage();
}

/** Підсумок про людину, якої на екрані вже немає, каже, про кого він. */
const about = (contact, text) => (stillOn(contact) ? text : `${contact.name || "Попередній контакт"}: ${text}`);

/** «Лише прогрів» (таск 88192844): людина в друзях заради прогріву, не лід; пошук Facebook для неї знімається. */
async function decideWarmup() {
  const contact = triage.item?.contact;
  if (!contact) return;
  try {
    await api("/api/triage/decide", { method: "POST", body: JSON.stringify({ contactId: contact.id, decision: "warmup" }) });
    say(`${contact.name || "Контакт"}: лише для прогріву, у «Нових» більше не з'явиться і не збагачується.`);
  } catch (error) {
    return say(about(contact, error.message), "is-bad"), readTexts(), renderTriage();
  }
  await nextAfter(contact);
}

async function setWarmupFolder(on) {
  try {
    const answer = await api("/api/triage/warmup-folder", { method: "POST", body: JSON.stringify({ folderId: triage.folderId, on }) });
    triage.warmupFolders = answer.warmupFolders || [];
    say(on ? "Папку позначено «лише для прогріву»." : "Позначку «лише для прогріву» з папки знято.");
  } catch (error) {
    return say(error.message, "is-bad"), renderTriage();
  }
  Object.assign(triage, { cursor: 0, skip: [], item: null, preview: false });
  await loadNext();
}

async function decideInvalid() {
  const contact = triage.item?.contact;
  if (!contact) return;
  try {
    await api("/api/triage/decide", { method: "POST", body: JSON.stringify({ contactId: contact.id, decision: "invalid" }) });
    say(`${contact.name || "Контакт"} — не валідний, більше не з'явиться.`);
  } catch (error) {
    return say(about(contact, error.message), "is-bad"), readTexts(), renderTriage();
  }
  await nextAfter(contact);
}

async function skip() {
  const contact = triage.item?.contact;
  if (contact) {
    triage.skip.push(String(contact.id));
    // Counted for «По днях»; the queue itself is this page's.
    api("/api/triage/skip", { method: "POST", body: JSON.stringify({ contactId: contact.id, name: contact.name }) }).catch(() => {});
  }
  triage.notice = "";
  await loadNext();
}

/**
 * «Переписати лист» and a new tactic: the server writes the letter again from
 * the data it already gathered — nothing is researched twice.
 */
async function draftTexts() {
  const contact = triage.item?.contact;
  if (!contact || triage.drafting) return;
  readTexts();
  triage.drafting = true;
  triage.dirty = new Set();
  renderTriage();
  try {
    const { prep } = await api("/api/triage/prepare", { method: "POST", body: JSON.stringify(prepOptions(contact.id, { redraft: true })) });
    // Відкрили іншу людину: лист не її, але кнопка «Пишемо…» має відпустити.
    if (triage.item?.contact?.id === contact.id) {
      triage.prep = prep;
      if (framedProductId(triage.productId)) triage.rewriting = contact.id;
      watchPrep(contact.id);
    }
  } catch (error) {
    if (triage.item?.contact?.id === contact.id) say(error.message || "Модель не написала лист.", "is-bad");
  }
  triage.drafting = false;
  renderTriage();
}

async function enrich() {
  const contact = triage.item?.contact;
  if (!contact) return;
  triage.enriching = true;
  triage.enrichingSince = Date.now();
  renderTriage();
  // Лічильник секунд — лише цифра, без перемальовування картки.
  const ticker = setInterval(() => {
    const node = document.querySelector("[data-enrich-seconds]");
    if (node) node.textContent = String(Math.round((Date.now() - triage.enrichingSince) / 1000));
  }, 1000);
  let moved = false;
  try {
    const answer = await api("/api/triage/enrich", { method: "POST", body: JSON.stringify({ contactId: contact.id, productId: triage.productId || "" }) });
    moved = triage.item?.contact?.id !== contact.id;
    if (!moved) {
      triage.enrich = answer;
      if (answer.contact) triage.item.contact = { ...triage.item.contact, ...answer.contact };
      mergeAddresses(answer.emails);
      tickConfirmed();
      if (answer.facebook?.lookup || answer.facebook?.facebook) triage.facebook = { known: answer.facebook.facebook || null, lookup: answer.facebook.lookup || null };
    }
  } catch (error) {
    moved = triage.item?.contact?.id !== contact.id;
    if (!moved) triage.enrich = { error: error.message || "Не вдалося збагатити.", candidates: [] };
  }
  // Перейшли на іншу картку під час пошуку — лічильник і «Шукаємо…» знімаються однаково.
  clearInterval(ticker);
  triage.enriching = false;
  triage.enrichingSince = 0;
  renderTriage();
  if (moved) return;
  watchFacebook();
  // Something new went into the base: the letter is written again with it.
  if (triage.enrich?.added?.length && triage.item?.contact?.id === contact.id && !triage.dirty.has("body")) await draftTexts();
}

/**
 * Людину взято в роботу (запит, перше повідомлення чи лист). WorkSpace перечитує
 * ворота: у лідгена з денною нормою нових контактів лічильник росте, а на нормі
 * конвеєр знову поступається розмовам (налаштування 19.10).
 */
function tookNewContact() {
  document.dispatchEvent(new CustomEvent("triage:outreach"));
}

async function sendLinkedin(outreachId) {
  readTexts();
  const { contact } = triage.item;
  const friend = triage.item.linkedin.friends.find((row) => row.outreachId === outreachId);
  if (!triage.texts.linkedin.trim()) return say("Порожнє повідомлення — напишіть або згенеруйте текст.", "is-bad"), renderTriage();
  triage.sending = "linkedin";
  renderTriage();
  try {
    const answer = await api("/api/warmup/first-messages/send", { method: "POST", body: JSON.stringify({ outreachId, text: triage.texts.linkedin, source: "triage" }) });
    tookNewContact();
    void loadRecent();
    const when = (iso) => new Date(iso).toLocaleString("uk-UA", { weekday: "short", hour: "2-digit", minute: "2-digit" });
    say(about(contact, answer.queue
      ? `Повідомлення стало в чергу ${friend?.accountName || "акаунта"}: ${warmupQueueText(answer.queue)}.`
      : answer.goesOutNow
      ? `Повідомлення піде з ${friend?.accountName || "акаунта"} за кілька хвилин — окремою короткою сесією.`
      : answer.limitReached
        ? `Денний ліміт повідомлень ${friend?.accountName || "акаунта"}${answer.perDay ? ` (${answer.perDay})` : ""} вичерпано — повідомлення піде ${answer.goesOutAt ? when(answer.goesOutAt) : "у наступну сесію"}.`
        : `Повідомлення стало в чергу ${friend?.accountName || "акаунта"}${answer.goesOutAt ? ` — піде ${when(answer.goesOutAt)}` : ""}: акаунт зараз не можна відкрити (пауза чи потрібен вхід).`));
    triage.sending = "";
    await nextAfter(contact);
  } catch (error) {
    triage.sending = "";
    say(about(contact, error.message || "Не вдалося поставити повідомлення в чергу."), "is-bad");
    readTexts();
    renderTriage();
  }
}

async function sendEmail() {
  readTexts();
  const contact = triage.item.contact;
  // Скринька й текст — ті, що на екрані зараз: поки листи йдуть, картка може стати іншою людиною.
  const { mailbox } = triage;
  const { subject, body } = triage.texts;
  triage.sending = "email";
  renderTriage();
  // One letter per ticked address, all from the one mailbox chosen.
  const chosen = addresses().filter((row) => triage.selected.has(row.address));
  const went = [];
  const failed = [];
  for (const row of chosen) {
    try {
      const lead = { email: row.address, crmContactId: contact.id, name: contact.name, company: contact.company, country: contact.country, position: contact.position, source: "CRM", sourceDate: contact.created_at, verification: row.check?.status, verifiedAt: row.check?.checkedAt };
      const answer = await api("/api/esp/send-one", { method: "POST", body: JSON.stringify({ lead, mailbox, subject, body, source: "triage" }) });
      if (answer.ok) went.push(row.address); else failed.push(`${row.address}: ${answer.error || "не пішов"}`);
    } catch (error) {
      failed.push(`${row.address}: ${error.message || "не пішов"}`);
    }
  }
  triage.sending = "";
  if (went.length) tookNewContact();
  if (failed.length) {
    say(about(contact, `${went.length ? `Надіслано з ${mailbox}: ${went.join(", ")}. ` : ""}Не пішло — ${failed.join("; ")}`), "is-bad");
    readTexts();
    return renderTriage();
  }
  say(about(contact, `Надіслано з ${mailbox}: ${went.join(", ")}.`));
  void loadRecent();
  await nextAfter(contact);
}

async function invite() {
  const contact = triage.item?.contact;
  if (!contact || !triage.inviteAccount) return;
  triage.sending = "invite";
  renderTriage();
  try {
    await api("/api/warmup/invites", { method: "POST", body: JSON.stringify({ crmContactId: contact.id, accountId: triage.inviteAccount, source: "triage" }) });
    tookNewContact();
    const account = triage.inviteAccounts.find((row) => row.id === triage.inviteAccount);
    void loadRecent();
    say(about(contact, `Запит у друзі від ${account?.label || "акаунта"} стоїть у черзі — після прийняття людина повернеться сюди першою.`));
    triage.sending = "";
    triage.skip.push(String(contact.id));
    await nextAfter(contact);
  } catch (error) {
    triage.sending = "";
    say(about(contact, error.message || "Запит не поставлено."), "is-bad");
    readTexts();
    renderTriage();
  }
}

const root = document.getElementById("triageRoot");
// Панелі над карткою: стан «розгорнуто» живе в triage, з нього картка й малюється.
// Фото LinkedIn протухло чи не відкрилось: ховаємо його, і далі в цій сесії ініціали.
root?.addEventListener("error", (event) => {
  const img = event.target;
  if (!img?.matches?.("img[data-tri-photo]")) return;
  triage.brokenPhotos.add(img.getAttribute("src"));
  img.remove();
}, true);
// Розгорнуті розділи деталей і переклад пам'ятаються між перемальовуваннями (таск e7e9da44).
root?.addEventListener("toggle", (event) => {
  const key = event.target?.dataset?.triAcc;
  if (!key) return;
  if (event.target.open) triage.opened.add(key); else triage.opened.delete(key);
}, true);
root?.addEventListener("toggle", (event) => {
  const key = event.target?.dataset?.triMore;
  if (key) triage.more.set(key, event.target.open);
}, true);
root?.addEventListener("toggle", (event) => {
  const name = event.target?.dataset?.triagePanel;
  if (!name || Boolean(triage.panels[name]) === event.target.open) return;
  triage.panels[name] = event.target.open;
  if (event.target.open && name === "enrich") void loadEnrichPanel();
  if (event.target.open && name === "frames") void loadFrames();
  renderTriage();
}, true);
root?.addEventListener("change", (event) => {
  if (event.target.matches?.("[data-triage-warmup-folder]")) return void setWarmupFolder(event.target.checked);
  const step = event.target.dataset?.enrichStep;
  if (step) return void loadEnrichPanel({ steps: { [step]: event.target.checked } });
  const limit = event.target.dataset?.enrichLimit;
  if (limit) return void loadEnrichPanel({ limits: { [limit]: Number(event.target.value) || 0 } });
  if (event.target.matches?.("[data-enrich-n]")) {
    triage.enrichN = Math.max(1, Math.min(500, Math.round(Number(event.target.value) || 10)));
    return void loadEnrichPanel();
  }
});
root?.addEventListener("change", (event) => {
  const field = event.target.dataset?.triage;
  if (field === "folder") {
    triage.folderId = event.target.value;
    try { window.localStorage.setItem(FOLDER_KEY, triage.folderId); } catch {}
    Object.assign(triage, { cursor: 0, skip: [], item: null, preview: false, notice: "" });
    // Відповідь великої папки йде довго: рядок «Шукаю…» і картка — одразу в полі зору.
    void loadNext().then(() => rootEl()?.querySelector(".triage-progress, .triage-empty, .esp-notice")?.scrollIntoView?.({ block: "nearest", behavior: "smooth" }));
    rootEl()?.querySelector(".triage-searching")?.scrollIntoView?.({ block: "nearest", behavior: "smooth" });
  } else if (field === "tactic") {
    triage.tactic = event.target.value;
    save(TACTIC_KEY, triage.tactic);
    if (triage.tactic !== "conference" || triage.event.trim()) void draftTexts(); else renderTriage();
  } else if (field === "event") {
    triage.event = event.target.value.trim();
    save(EVENT_KEY, triage.event);
    if (triage.tactic === "conference" && triage.event) void draftTexts();
  } else if (field === "product" || field === "language") {
    // Людина вже на екрані — її текст переписується під новий продукт чи мову (19.10);
    // без людини вибір просто запам'ятовується для наступної.
    if (field === "product") { triage.productId = event.target.value; save(PRODUCT_KEY, triage.productId); refreshPanels(); }
    else { triage.language = event.target.value; save(LANGUAGE_KEY, triage.language); }
    if (triage.item?.contact) {
      say(field === "product" ? "Пишу текст під новий продукт — з'явиться в полях нижче за кілька секунд." : "Пишу текст іншою мовою — з'явиться в полях нижче за кілька секунд.");
      void draftTexts();
    }
  }
  else if (field === "mailbox") { readTexts(); triage.mailbox = event.target.value; renderTriage(); }
  else if (field === "invite-account") { readTexts(); triage.inviteAccount = event.target.value; renderTriage(); }
  else if (field === "send-from") { readTexts(); triage.sendFrom = event.target.value; renderTriage(); }
});
root?.addEventListener("change", (event) => {
  const address = event.target.dataset?.triageAddress;
  if (!address) return;
  readTexts();
  if (event.target.checked) triage.selected.add(address); else triage.selected.delete(address);
  renderTriage();
});
root?.addEventListener("input", (event) => {
  if (event.target.matches?.("[data-triage-uk]")) {
    triage.uk.text = event.target.value;
    triage.uk.for = "";
    return scheduleTranslation("uk");
  }
  const field = event.target.dataset?.triageText;
  if (field) {
    triage.texts[field] = event.target.value; triage.dirty.add(field);
    persistTriage();
    if (field === "linkedin") { triage.uk.for = ""; scheduleTranslation("en"); }
  }
});
root?.addEventListener("click", (event) => {
  // Клік повз шухляду (по затемненню) закриває її.
  if (event.target.classList?.contains("tri-veil")) { readTexts(); triage.drawer = false; return void renderTriage(); }
  const button = event.target.closest("button");
  if (!button) return;
  if (button.dataset.triageSendLinkedin) return void sendLinkedin(button.dataset.triageSendLinkedin);
  if (button.dataset.triageFbPick) return void pickFacebook(button.dataset.triageFbPick, button.dataset.name || "");
  if (button.dataset.triagePath) {
    const key = button.dataset.triagePath;
    return void import("./work.js").then((module) => module.openWorkContact(key));
  }
  if (button.dataset.triagePick) {
    readTexts();
    Object.assign(triage, { mailbox: button.dataset.triagePick, pickerOpen: false });
    return renderTriage();
  }
  switch (button.dataset.triage) {
    case "picker": readTexts(); triage.pickerOpen = !triage.pickerOpen; return renderTriage();
    case "drawer-open": readTexts(); triage.drawerEnter = !triage.drawer; triage.drawer = true; return renderTriage();
    case "drawer-close": readTexts(); triage.drawer = false; return renderTriage();
    case "channel": readTexts(); triage.channel = button.dataset.channel === "email" ? "email" : "linkedin"; return renderTriage();
    case "invalid": return void decideInvalid();
    case "warmup-only": return void decideWarmup();
    case "warmup-folder-off": return void setWarmupFolder(false);
    case "skip": return void skip();
    case "draft": return void draftTexts();
    case "enrich": return void enrich();
    case "facebook": return void findFacebook(button.dataset.force === "1");
    case "company": return void loadCompany(triage.item.contact.id);
    case "company-refresh": return void loadCompany(triage.item.contact.id, { force: true });
    case "before-call": return void loadBeforeCall(triage.item.contact.id);
    case "before-call-refresh": return void loadBeforeCall(triage.item.contact.id, { force: true });
    case "send-email": return void sendEmail();
    case "invite": return void invite();
    case "retry": return void loadNext();
    case "reread": {
      readTexts();
      void readSending([...triage.unread]);
      return renderTriage();
    }
    case "show-enrich": {
      readTexts();
      triage.opened.add("enrich");
      renderTriage();
      return void rootEl()?.querySelector('[data-tri-acc="enrich"]')?.scrollIntoView?.({ block: "nearest", behavior: "smooth" });
    }
    case "restart": Object.assign(triage, { cursor: 0, skip: [], notice: "" }); return void loadNext();
    default: return undefined;
  }
});

// The mailbox picker closes on a click elsewhere and on Escape.
document.addEventListener("click", (event) => {
  if (!triage.pickerOpen || event.target.closest?.(".triage-picker")) return;
  readTexts();
  triage.pickerOpen = false;
  renderTriage();
});
document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape" || !triage.pickerOpen) return;
  readTexts();
  triage.pickerOpen = false;
  renderTriage();
});

// Esc закриває шухляду налаштувань (таск e7e9da44).
document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape" || !triage.drawer || !rootEl()?.isConnected) return;
  triage.drawer = false;
  readTexts();
  renderTriage();
});
