// Вхідні — the replies from every warm-up account, laid out like a messenger:
// the accounts across the top (one tap narrows to one of them), that account's
// conversations on the left — unread first, then the newest — and on the right
// the whole conversation with the person who is open, without leaving the
// screen. On a phone the same thing is a list and, after a tap, the conversation
// with a way back. The conversation opens the person's card in «Контакти». The
// unread count sits on the menu item.

import { segmentedHtml } from "../controls.js";
import {
  authState, escapeAttr, escapeHtml, onScreen, onWorkspaceEnter, patchHtml, refreshIcons, uaPlural
} from "../core.js";
import { getCacheScope, onCacheReset } from "../cache.js";
import {
  showContactCard
} from "../screens/contacts.js";
import {
  WARMUP_OUTREACH_LABEL, WARMUP_OUTREACH_TONE, recallWarmupInbox, rememberWarmupInbox, renderWarmupProfiles, warmupApi, warmupCount, warmupState
} from "../screens/warmup-accounts.js";

// What is already known is drawn at once — from this page's memory or, after a
// reload, from the tab's (`app/cache.js`) — and the fresh read replaces it.
onScreen("inbox", {
  open: async () => {
    recallWarmupInbox();
    const openAgain = () => {
      const reopen = applySavedInbox();
      if (reopen && !pendingUnreadAccount && warmupState.inbox.openThreadKey === null) openWarmupThread(reopen.accountId, reopen.threadKey);
    };
    if (warmupState.inbox.ready) {
      renderWarmupInbox();
      // Список уже є з пам'яті: відкрита розмова читається поруч зі свіжим, а не після нього.
      openAgain();
      await loadWarmupInbox();
    } else {
      await loadWarmupInbox();
      openAgain();
    }
    rememberWarmupInbox();
    openPendingUnread();
  }
});

// From the «N нові відповіді» badge on «Прогрів»: the account's newest unread
// conversation opens at once, at the top of the page (власник 16.10: «має тут
// зразу відкриватися а не з самого низу» — the page kept the scroll of the
// long accounts table it came from).
let pendingUnreadAccount = null;
function openPendingUnread() {
  const accountId = pendingUnreadAccount;
  if (!accountId) return;
  const first = warmupInboxRows().find((thread) => thread.accountId === accountId && thread.unread);
  if (!first && !warmupState.inbox.ready) return;
  pendingUnreadAccount = null;
  if (first) openWarmupThread(first.accountId, first.threadKey);
  globalThis.scrollTo?.(0, 0);
}

// The count is wanted the moment somebody is inside, on whatever screen they
// landed — not only when this one is opened.
onWorkspaceEnter(() => refreshWarmupBadge());

/**
 * «Вхідні» з 19.10 мають дві частини (Марко: «поточний функціонал вкладки Головна
 * перенести в Вхідні і грамотно поєднати»): «До роботи» — черга пінгів (today.js) і
 * ці «Усі розмови». today.js імпортує цей модуль і підключає сюди свої функції — так
 * немає кола імпортів. Доки не підключив, розмови просто без кнопки «До роботи».
 */
let inboxWork = { showAll: () => {}, pingFor: () => null, loaded: () => {}, opened: () => {} };

/** Скільки розмов на робочих акаунтах — для фільтра «Усі розмови» у «В роботі» (20.10). */
export function warmupThreadTotal() {
  return warmupState.inbox.ready ? inboxThreadsOf(INBOX_ALL_ACCOUNTS).length : null;
}

/** Мітка AI розмови зі списку — картка пропонує за нею статус «Кваліфікований» (таск e06c67c1). */
export function warmupThreadAiLabel(accountId, threadKey) {
  return warmupState.inbox.threads.find((row) => row.accountId === accountId && row.threadKey === threadKey)?.aiLabel || null;
}

/**
 * Акаунти, які агент зараз не може читати: LinkedIn просить увійти або капча (таск b0eb7c3a,
 * Богдан 22.10: «не оновлюється діалоги»). Заблоковані сюди не входять — вони вже поза роботою.
 */
export function warmupAccountsNeedingPerson() {
  return (warmupState.inbox.accounts || []).filter((account) => !account.retired && ["needs_login", "captcha"].includes(account.health));
}

export function connectInboxWork(parts) {
  inboxWork = { ...inboxWork, ...parts };
}

/** A run is roughly daily, so a gap longer than this is a stopped agent. */
const WARMUP_SYNC_STALE_HOURS = 36;

/**
 * The one account the list is narrowed to, set when somebody follows the
 * "new replies" badge on that account's row in «Прогрів». Null is every account,
 * and is what the screen opens on.
 */
let inboxAccountFilter = null;
// Що сервер відповів на «Оновити розмови зараз», по акаунту.
const inboxAskNotes = new Map();

/**
 * «Усі акаунти» (Марко 19.10, В1: вибір акаунта — однаковий у «До роботи» й «Усіх
 * розмовах»): усі розмови робочих акаунтів одним списком, непрочитані зверху.
 */
const INBOX_ALL_ACCOUNTS = "*";

function inboxThreadsOf(accountId) {
  const index = warmupInboxIndex();
  return (accountId === INBOX_ALL_ACCOUNTS ? index.all : index.accounts.get(accountId)) || [];
}

/**
 * Що вписано в пошук над списком — рівно як вписано, з пробілами. Фільтр живе в
 * стані, а не в полі: список перемальовується щоразу, коли приходить відповідь чи
 * прочитано розмову. Обрізати пробіли тут не можна: поле звіряється з цим
 * значенням, і «UA » ставало б «UA», а пробіл, який людина щойно набрала, зникав.
 */
let inboxSearch = "";
// «Відповіли» / «Не відповіли» (власник 16.10): усі розмови акаунта, або лише ті,
// де людина хоч раз написала, або ті, де писали тільки ми.
let inboxReplied = "all";
// Мітка AI (власник 20.10: «у вхідних треба якось сортувати всі повідомлення через
// аі»): "" — усі; ключ мітки; "none" — ще без мітки. Розмови йдуть у порядку міток.
let inboxLabelFilter = "";
const AI_LABEL_TONE = { qualified: "tone-live", other: "tone-muted", traffic_only: "tone-warn", not_icp: "tone-muted", refusal: "tone-warn" };

/**
 * Мітка, яку видно людині. «Кваліфікована» від AI — не мітка й не статус: її ставить лише лідген
 * статусом у CRM, а AI лише пропонує в картці розмови (Марко 23.10, таск e06c67c1: «деякі розмови
 * мають такий статус, хоча наш лідген цього не позначав… треба це відкатити»).
 */
function shownLabel(thread) {
  const label = thread?.aiLabel;
  return label?.label && !(label.label === "qualified" && label.by === "ai") ? label : null;
}

/** The key a conversation is sorted and filtered by: its label, "none" when the person wrote and AI has not looked yet, "" when they never wrote. */
function inboxLabelOf(thread) {
  const label = shownLabel(thread);
  if (label) return label.label;
  return thread?.answered ? "none" : "";
}

function inboxLabelRank(thread) {
  const order = warmupState.inbox.aiLabels?.order || [];
  const key = inboxLabelOf(thread);
  if (!key) return order.length + 2;
  if (key === "none") return Math.min(1, order.length) + 0.5;
  const at = order.indexOf(key);
  return at < 0 ? order.length + 1 : at;
}

function inboxLabelWord(key) {
  if (key === "none") return "без мітки";
  return (warmupState.inbox.aiLabels?.list || []).find(([value]) => value === key)?.[1] || key;
}
const INBOX_REPLIED = [["all", "Усі"], ["answered", "Відповіли"], ["silent", "Не відповіли"]];
const repliedTest = { all: () => true, answered: (thread) => thread.answered === true, silent: (thread) => thread.answered !== true };

// A newly loaded dataset changes the array identity. Sorting and normalising
// once per dataset keeps every keypress proportional to this account's rows,
// rather than sorting all of its conversations again.
let inboxIndexedThreads = null;
let inboxIndexedAccounts = null;
let inboxThreadIndex = null;

function warmupInboxIndex() {
  const inbox = warmupState.inbox;
  if (inboxIndexedThreads === inbox.threads && inboxIndexedAccounts === inbox.accounts && inboxThreadIndex) return inboxThreadIndex;
  const accounts = new Map();
  const searchText = new WeakMap();
  for (const thread of inbox.threads) {
    const rows = accounts.get(thread.accountId) || [];
    rows.push(thread);
    accounts.set(thread.accountId, rows);
    searchText.set(thread, [
      warmupParticipantName(thread.participant || {}),
      thread.participant?.headline,
      warmupPlaceholder(thread.lastMessage?.body) ? "" : thread.lastMessage?.body
    ].join(" ").toLowerCase());
  }
  const sentAt = (thread) => warmupMoment(thread?.lastMessage);
  for (const rows of accounts.values()) rows.sort((left, right) => sentAt(right) - sentAt(left));
  // A blocked or excluded account goes last: it is kept to be read, not worked.
  const order = [...accounts.keys()].filter(Boolean).sort((left, right) =>
    Number(warmupInboxRetired(left)) - Number(warmupInboxRetired(right))
    || sentAt(accounts.get(right)[0]) - sentAt(accounts.get(left)[0])
    || warmupInboxAccountName(left).localeCompare(warmupInboxAccountName(right), "uk"));
  // «Усі акаунти»: робочі акаунти разом, непрочитані зверху, далі найсвіжіші.
  const all = inbox.threads.filter((thread) => thread.accountId && !warmupInboxRetired(thread.accountId))
    .sort((left, right) => Number(Boolean(right.unread)) - Number(Boolean(left.unread)) || sentAt(right) - sentAt(left));
  inboxIndexedThreads = inbox.threads;
  inboxIndexedAccounts = inbox.accounts;
  inboxThreadIndex = { accounts, searchText, order, all };
  return inboxThreadIndex;
}

/** Слова пошуку: порожньо, коли в полі самі пробіли. */
function inboxSearchTerms() {
  return inboxSearch.toLowerCase().split(/\s+/).filter(Boolean);
}

/** How long ago, said the way a person would say it. */
function warmupAgo(iso) {
  if (!iso) return "";
  const then = Date.parse(iso);
  if (!Number.isFinite(then)) return "";
  const minutes = Math.round((Date.now() - then) / 60000);
  if (minutes < 0) return new Date(then).toLocaleString();
  if (minutes < 1) return "щойно";
  if (minutes < 60) return `${minutes} хв тому`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} год тому`;
  const days = Math.round(hours / 24);
  if (days === 1) return "вчора";
  if (days < 30) return `${days} дн тому`;
  return new Date(then).toLocaleDateString([], { day: "numeric", month: "short", year: "numeric" });
}

const KYIV_DAY = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Kyiv", year: "numeric", month: "2-digit", day: "2-digit" });
const kyivDay = (ms) => KYIV_DAY.format(new Date(ms));

/**
 * Коли повідомлення прийшло в LinkedIn, а не коли агент його прочитав (власник
 * 16.10: «став там дату коли це повідомлення приходить в лінкедин»): сьогодні —
 * годинник, учора — «вчора», раніше — дата, як у самому LinkedIn. Де LinkedIn
 * назвав лише день — лише день. Нічого не назвав — як було, від прочитання.
 */
function warmupWhen(message) {
  const at = Date.parse(message?.linkedinAt || "");
  const day = message?.linkedinDay || (Number.isFinite(at) ? kyivDay(at) : "");
  if (!day) {
    return { text: warmupAgo(message?.sentAt) || "—", title: warmupStamp(message?.sentAt), datetime: message?.sentAt || "" };
  }
  const today = kyivDay(Date.now());
  const yesterday = kyivDay(Date.now() - 86_400_000);
  const noon = Date.parse(`${day}T12:00:00Z`);
  const date = new Date(noon).toLocaleDateString("uk-UA", { day: "numeric", month: "short", ...(day.slice(0, 4) !== today.slice(0, 4) ? { year: "numeric" } : {}), timeZone: "UTC" });
  const clock = Number.isFinite(at) ? new Date(at).toLocaleTimeString("uk-UA", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Kyiv" }) : "";
  // Час — і в давніх днях, коли він відомий (власник 20.10: «тут не вистарчає
  // часу відправки повідомлення»): «8 жовт., 14:32», «вчора, 09:15».
  const dayWord = day === today ? "" : day === yesterday ? "вчора" : date;
  const text = dayWord ? (clock ? `${dayWord}, ${clock}` : dayWord) : (clock || "сьогодні");
  const full = new Date(noon).toLocaleDateString("uk-UA", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
  const source = message?.sentByAccountAt ? "Надіслано акаунтом" : "У LinkedIn";
  return { text, title: `${source}: ${full}${clock ? `, ${clock}` : ""}`, datetime: Number.isFinite(at) ? message.linkedinAt : day };
}

function warmupTimeHtml(message) {
  const when = warmupWhen(message);
  return `<time datetime="${escapeAttr(when.datetime)}" title="${escapeAttr(when.title)}">${escapeHtml(when.text)}</time>`;
}

/** The moment a thread is ordered by: LinkedIn's time, its day, else when it was read. */
function warmupMoment(message) {
  return Date.parse(message?.linkedinAt || "") || Date.parse(message?.linkedinDay ? `${message.linkedinDay}T12:00:00Z` : "") || Date.parse(message?.sentAt || "") || 0;
}

/** The same moment in full, for the tooltip behind the short version. */
function warmupStamp(iso) {
  if (!iso) return "";
  const then = Date.parse(iso);
  return Number.isFinite(then) ? new Date(then).toLocaleString() : "";
}

function warmupHoursSince(iso) {
  const then = Date.parse(iso || "");
  if (!Number.isFinite(then)) return null;
  return (Date.now() - then) / 3600000;
}

/**
 * Не текст, а мітка агента: повідомлення без тексту (картка профілю, службова
 * плашка, вкладення) він зберігає як «[no text]» чи «[attachment]». У списку й у
 * розмові це читається як мітка в дужках, а не як те, що написала людина.
 */
const WARMUP_PLACEHOLDERS = { "[no text]": "без тексту", "[attachment]": "вкладення без тексту" };

function warmupPlaceholder(body) {
  return WARMUP_PLACEHOLDERS[String(body ?? "").trim().toLowerCase()] || null;
}

/**
 * A stranger's message, escaped. The return value is HTML, so there is no
 * version of this text that reaches the DOM unescaped: newlines survive
 * because `.warmup-message-body` is `white-space: pre-wrap`, not because
 * anything here builds tags out of what was typed.
 */
function warmupBodyHtml(body) {
  const placeholder = warmupPlaceholder(body);
  if (placeholder) return `<em class="warmup-subtle">(${placeholder})</em>`;
  return escapeHtml(String(body ?? ""));
}

/** The first line of a message, for a list row that has two lines to spend. */
function warmupPreviewHtml(body, limit = 150) {
  const placeholder = warmupPlaceholder(body);
  if (placeholder) return `<em class="warmup-subtle">(${placeholder})</em>`;
  const text = String(body ?? "").replace(/\s+/g, " ").trim();
  if (!text) return '<em class="warmup-subtle">(без тексту)</em>';
  const chars = Array.from(text);
  return escapeHtml(chars.length > limit ? `${chars.slice(0, limit - 1).join("")}…` : text);
}

/**
 * A LinkedIn link built from a slug somebody else supplied. Anything that is
 * not plainly a slug or an http(s) URL gets no link at all — a person's own
 * profile is not worth inventing a destination for.
 */
export function warmupProfileUrl(slug) {
  const value = String(slug || "").trim();
  if (!value) return null;
  if (/^https?:\/\//i.test(value)) return value;
  if (!/^[A-Za-z0-9._-]+$/.test(value)) return null;
  return `https://www.linkedin.com/in/${value}`;
}

/**
 * The strings that are not names. The server folds all of these to "Unknown"
 * before they reach here and its matcher refuses that sentinel from both sides,
 * which is where the rule with teeth lives — a thread that cannot name somebody
 * must never be filed against a CRM contact. This list is the display half of
 * the same idea, kept because an older server, or one whose normaliser is
 * bypassed, would otherwise have "LinkedIn Member" printed as a surname on ten
 * rows that are ten different people. Whole string, trimmed, case-insensitive:
 * "Linda Memberly" is a person.
 */
const WARMUP_UNNAMED = new Set([
  "unknown",
  "linkedin member",
  "linkedin user",
  "deleted member",
  "deleted user",
  "member"
]);

/**
 * The name as the agent read it, minus the words LinkedIn puts in front of it
 * for screen readers: a profile card is labelled "Переглянути профіль Sinan",
 * and without this the list shows ten rows that all begin with the same three
 * words and differ only at the end.
 */
const WARMUP_NAME_NOISE = /^(?:переглянути\s+профіль|view\s+profile\s+of|view\s+profile)(?:\s+|$)/i;

function warmupCleanName(participant) {
  // Runs of whitespace are collapsed before anything is compared: the agent
  // reads these strings out of the DOM, where "LinkedIn Member" can arrive as
  // "LinkedIn\n      Member". Collapsing cannot swallow a real name — "Linda
  // Memberly" is still not in the set however it was spaced.
  const name = String(participant?.name || "").replace(/\s+/g, " ").trim().replace(WARMUP_NAME_NOISE, "").trim();
  // LinkedIn's «Ким переглянуто: X о 23:25.» stored as a name before 16.10 — the person is X.
  const seen = /^(?:ким\s+)?переглянуто:\s*(.+?)\s+о\s+\d{1,2}:\d{2}\.?$/i.exec(name) || /^(?:seen|viewed|read)\s+by\s+(.+?)\s+at\s+\d{1,2}:\d{2}(?:\s*[ap]\.?m\.?)?\.?$/i.exec(name);
  return seen ? seen[1].trim() : name;
}

function warmupParticipantUnnamed(participant) {
  const name = warmupCleanName(participant);
  return !name || WARMUP_UNNAMED.has(name.toLowerCase());
}

/** Who wrote, or an honest admission that nobody here knows. */
function warmupParticipantName(participant) {
  if (warmupParticipantUnnamed(participant)) return "Без імені";
  return warmupCleanName(participant);
}

/**
 * Why there is no name: LinkedIn withholds it on a restricted or out-of-network
 * profile, or the agent failed to read it. Worth saying, because only the
 * second one is a fault — and that this thread is deliberately not matched to
 * anybody in the CRM.
 */
function warmupParticipantNameAttr(participant) {
  return warmupParticipantUnnamed(participant)
    ? ' title="LinkedIn не показав імені: зазвичай це закритий профіль, іноді невдале зчитування. Цей тред навмисно не зіставлено ні з ким у CRM."'
    : "";
}

/**
 * Which account a thread arrived on, by the person the browser is signed in as
 * rather than by the label somebody typed into Anty. When only the label is
 * known the row says that, because "arrived on Profile 7" and "arrived on Anna
 * Kovalenko" are not the same claim.
 */
function warmupThreadAccount(thread) {
  const identity = thread?.accountIdentity;
  const name = typeof identity === "string" ? identity.trim() : String(identity?.name || "").trim();
  if (name) return { name, exact: true };
  const label = String(thread?.accountLabel || "").trim();
  if (label) return { name: label, exact: false };
  return { name: "акаунт, який цей портал не може назвати", exact: false };
}

function warmupAccountTitle(account) {
  return account.exact
    ? "Особа, під якою залогінений цей акаунт"
    : "Назва профілю в Anty — цей портал не знає, під ким залогінений цей акаунт";
}

/**
 * What is known about syncing, from wherever it landed. The server carries the
 * summary at the top level — the only place it can be read when there are no
 * threads at all — and the contract also puts `lastSyncedAt` on each thread.
 * Read both, so the two halves of this phase can land in either order.
 */
function warmupInboxSync(accountId = null) {
  const inbox = warmupState.inbox;
  const sync = inbox.sync && typeof inbox.sync === "object" ? inbox.sync : null;
  const byAccount = sync?.byAccount && typeof sync.byAccount === "object" ? sync.byAccount : null;

  // With an account given it is that account's own reading that counts: the
  // screen opens one account at a time, and «читали 6 год тому» about another
  // login is not an answer about this one.
  let lastSyncedAt = accountId ? (byAccount?.[accountId] || null) : (sync?.lastSyncedAt || null);
  let fromThreads = false;
  for (const thread of inbox.threads) {
    if (accountId && thread?.accountId !== accountId) continue;
    const seen = thread?.lastSyncedAt;
    if (!seen) continue;
    if (!lastSyncedAt || Date.parse(seen) > Date.parse(lastSyncedAt)) {
      lastSyncedAt = seen;
      fromThreads = true;
    }
  }

  // "Never synced" is a claim, and it can only be made when the server actually
  // reports on syncing. Without that, the honest answer is that this is not
  // known — which is itself worth saying rather than dressing up as calm.
  const known = accountId ? Boolean(byAccount) || fromThreads : Boolean(sync) || fromThreads;
  const hours = warmupHoursSince(lastSyncedAt);

  return {
    known,
    lastSyncedAt,
    window: typeof sync?.window === "string" ? sync.window : "",
    stale: Number.isFinite(hours) && hours > WARMUP_SYNC_STALE_HOURS
  };
}

/**
 * The one thing about the reading that a seller has to know, or nothing. The
 * list is only as good as the last time somebody read the inboxes, so the two
 * ways it can be wrong — never read, read long ago — are one sentence each, and
 * at most one of them is shown.
 *
 * "N of M accounts have not been read" used to be a third. It counted every
 * account the server knew, not the ones on the warm-up, and so said five where
 * the warm-up has three; it is gone rather than corrected, because the accounts
 * that matter are the ones across the top of the screen, and those are the ones
 * that have replies.
 */
function warmupInboxNoteHtml(sync) {
  if (sync.known && !sync.lastSyncedAt) {
    return `<div class="warmup-inbox-note is-bad">
      <strong>Розмови LinkedIn ще жодного разу не читали.</strong>
      <span>Перевір, що агент працює і його токен заданий.</span>
    </div>`;
  }
  if (sync.stale) {
    return `<div class="warmup-inbox-note is-warn">
      <strong>Розмови LinkedIn не читали ${escapeHtml(warmupAgo(sync.lastSyncedAt))} — схоже, агент зупинився.</strong>
    </div>`;
  }
  return "";
}

/** The empty inbox, which says which of its two empties this is. */
function warmupInboxEmptyHtml(sync) {
  const note = warmupInboxNoteHtml(sync);
  if (note) return note;
  if (!sync.known) {
    return `<div class="warmup-inbox-note is-warn">
      <strong>Відповідей немає, але невідомо, коли розмови LinkedIn читали востаннє.</strong>
    </div>`;
  }
  return `<div class="warmup-inbox-note is-calm">
    <strong>Відповідей поки немає.</strong>
    <span>Читали ${escapeHtml(warmupAgo(sync.lastSyncedAt))}.</span>
  </div>`;
}

/**
 * The list as it is drawn: the conversations of the one account that is open,
 * the freshest first. Only the date orders it — an unread one is marked, not
 * moved, so the list does not rearrange itself under a hand that is about to
 * click. Which account is open is `warmupInboxAccountId`.
 */
function warmupInboxRows() {
  const terms = inboxSearchTerms();
  let rows = inboxThreadsOf(warmupInboxAccountId()).filter(repliedTest[inboxReplied] || repliedTest.all);
  if (inboxLabelFilter) rows = rows.filter((thread) => inboxLabelOf(thread) === inboxLabelFilter);
  // With AI's labels: the conversations worth working first, refusals last; same label — as before.
  if (warmupState.inbox.aiLabels) rows = rows.map((thread, index) => ({ thread, index })).sort((left, right) => inboxLabelRank(left.thread) - inboxLabelRank(right.thread) || left.index - right.index).map((item) => item.thread);
  return terms.length ? rows.filter((thread) => warmupInboxMatches(thread, terms)) : rows;
}

/** AI's labels over the list: each with how many of this account's conversations carry it; a click filters. */
function warmupInboxLabelsHtml() {
  const meta = warmupState.inbox.aiLabels;
  if (!meta) return "";
  const all = inboxThreadsOf(warmupInboxAccountId()).filter(repliedTest[inboxReplied] || repliedTest.all);
  const keys = [...(meta.order || []), "none"];
  const chips = keys.map((key) => [key, all.filter((thread) => inboxLabelOf(thread) === key).length]).filter(([, count]) => count);
  if (!chips.length) return "";
  return `<div class="warmup-inbox-replied warmup-inbox-labels" role="tablist" aria-label="Мітки AI">
    <button type="button" role="tab" class="${inboxLabelFilter ? "" : "is-active"}" data-warmup-inbox-label="">Усі мітки</button>
    ${chips.map(([key, count]) => `<button type="button" role="tab" class="${inboxLabelFilter === key ? "is-active" : ""}" aria-selected="${inboxLabelFilter === key}" data-warmup-inbox-label="${escapeAttr(key)}">${escapeHtml(inboxLabelWord(key))} <b>${count}</b></button>`).join("")}
  </div>`;
}

/** The three tabs over the list, each with how many of this account's conversations it holds. */
function warmupInboxRepliedHtml() {
  const all = inboxThreadsOf(warmupInboxAccountId());
  return segmentedHtml(INBOX_REPLIED.map(([key, label]) => [key, label, String(all.filter(repliedTest[key]).length)]), inboxReplied, "data-warmup-inbox-replied", { tabs: true, label: "Хто відповів", className: "warmup-inbox-answered" });
}

/**
 * Чи підходить розмова під пошук: кожне слово запиту має знайтись серед імені,
 * посади чи компанії людини і тексту останньої відповіді. Шукається те, що видно
 * в рядку, — нічого прихованого. Акаунт не шукається: він уже вибраний зверху.
 */
function warmupInboxMatches(thread, terms) {
  if (!terms.length) return true;
  const haystack = warmupInboxIndex().searchText.get(thread) || "";
  return terms.every((term) => haystack.includes(term));
}

function warmupThreadRowHtml(thread) {
  const participant = thread.participant || {};
  const name = warmupParticipantName(participant);
  const last = thread.lastMessage || {};
  const mine = last.direction === "out";
  const open = warmupThreadIsOpen(thread.accountId, thread.threadKey);
  return `
    <button class="warmup-thread ${thread.unread ? "is-unread" : ""} ${open ? "is-open" : ""}" type="button" data-key="${escapeAttr(`${thread.accountId}|${thread.threadKey}`)}"
      data-warmup-thread="${escapeAttr(thread.threadKey || "")}"
      data-warmup-thread-account="${escapeAttr(thread.accountId || "")}"${open ? ' aria-current="true"' : ""}
      aria-label="${escapeAttr(`Розмова з ${name}${thread.unread ? ", непрочитане" : ""}`)}">
      <span class="warmup-thread-mark" aria-hidden="true"></span>
      <span class="warmup-thread-main">
        <span class="warmup-thread-top">
          <strong${warmupParticipantNameAttr(participant)}>${escapeHtml(name)}</strong>
          ${shownLabel(thread) ? `<span class="warmup-thread-label is-${escapeAttr(shownLabel(thread).label)}" title="${escapeAttr(shownLabel(thread).by === "ai" ? "Мітку поставив AI" : "Мітку поставила людина")}">${escapeHtml(inboxLabelWord(shownLabel(thread).label))}</span>` : ""}
          ${warmupTimeHtml(last)}
        </span>
        ${participant.headline ? `<span class="warmup-thread-headline">${escapeHtml(participant.headline)}</span>` : ""}
        <span class="warmup-thread-preview">${mine ? '<span class="warmup-thread-from">Ви:</span> ' : ""}${warmupPreviewHtml(last.body)}</span>
        ${inboxAccountFilter === INBOX_ALL_ACCOUNTS ? `<span class="warmup-thread-account">${escapeHtml(warmupInboxAccountName(thread.accountId))}</span>` : ""}
      </span>
    </button>`;
}

/**
 * The account's new replies, for its card under its row in «Прогрів» (власник
 * 16.10: «воно має розгортатися під аккаунтом при відкритті»). Each opens its
 * conversation in «Вхідні», where it is answered. Empty when nothing is unread.
 */
export function warmupAccountRepliesHtml(accountId) {
  const unread = warmupState.inbox.threads.filter((thread) => thread.accountId === accountId && thread.unread)
    .sort((left, right) => String(right.lastMessage?.sentAt || "").localeCompare(String(left.lastMessage?.sentAt || "")));
  if (!unread.length) return "";
  return `<section class="wa-section warmup-account-replies">
    <h3>Нові відповіді (${unread.length})</h3>
    <div class="inbox-list">${unread.map((thread) => warmupThreadRowHtml(thread)).join("")}</div>
  </section>`;
}

/** Blocked by LinkedIn or excluded from the warm-up — put away by a person (12.10). */
function warmupInboxRetired(accountId) {
  return Boolean(warmupState.inbox.accounts.find((account) => account.accountId === accountId)?.retired);
}

/** Whether the «Заблоковані» group across the top is open. Closed by default: nothing there asks for anybody. */
let inboxRetiredOpen = false;

/** The name an account goes by on this screen, from the server's summary or a thread of its own. */
function warmupInboxAccountName(accountId) {
  const inbox = warmupState.inbox;
  const summary = inbox.accounts.find((account) => account.accountId === accountId);
  if (summary?.identity) return summary.identity;
  if (summary?.label) return summary.label;
  const thread = inbox.threads.find((row) => row.accountId === accountId);
  return thread ? warmupThreadAccount(thread).name : "цей акаунт";
}

/** How many of this account's threads are unread — the number on its row in «Прогрів». */
export function warmupInboxUnreadFor(accountId) {
  const summary = warmupState.inbox.accounts.find((account) => account.accountId === accountId);
  if (summary) return Number(summary.unread) || 0;
  return warmupState.inbox.threads.filter((thread) => thread.accountId === accountId && thread.unread).length;
}

/**
 * Said while a search narrows the list: how many of this account's conversations
 * are shown, and the way back to all of them. The count is what tells a seller
 * that the list is short because of the search, not because nobody wrote.
 */
function warmupInboxFilterHtml(shown) {
  if (!inboxSearchTerms().length) return "";
  const total = inboxThreadsOf(warmupInboxAccountId()).length;
  return `<div class="warmup-inbox-filter">
    <span>Знайдено: <strong>${warmupCount(shown)}</strong> з ${warmupCount(total)}</span>
    <button class="warmup-inbox-link" type="button" data-warmup-inbox-reset>Скинути пошук</button>
  </div>`;
}

/**
 * The accounts that have a thread here, for the buttons across the top: how many
 * threads each holds, how many of them are waiting and when the newest was
 * written, freshest first. The account that is open is always among them, even
 * when it holds none, so the buttons can say what is open.
 */
function warmupInboxAccountOptions() {
  const sentAt = (thread) => warmupMoment(thread?.lastMessage);
  const found = new Map();
  for (const thread of warmupState.inbox.threads) {
    if (!thread.accountId) continue;
    const entry = found.get(thread.accountId) || { accountId: thread.accountId, count: 0, unread: 0, newest: 0 };
    entry.count += 1;
    if (thread.unread) entry.unread += 1;
    entry.newest = Math.max(entry.newest, sentAt(thread));
    found.set(thread.accountId, entry);
  }
  // A working account with no conversation yet keeps its chip: the server lists it with nothing held.
  for (const summary of warmupState.inbox.accounts) {
    if (summary?.accountId && !found.has(summary.accountId)) {
      found.set(summary.accountId, { accountId: summary.accountId, count: 0, unread: 0, newest: 0 });
    }
  }
  if (inboxAccountFilter && !found.has(inboxAccountFilter)) {
    found.set(inboxAccountFilter, { accountId: inboxAccountFilter, count: 0, unread: 0, newest: 0 });
  }
  return [...found.values()]
    .map((entry) => ({ ...entry, name: warmupInboxAccountName(entry.accountId) }))
    .sort((left, right) => right.newest - left.newest || left.name.localeCompare(right.name, "uk"));
}

/**
 * The account that is open. There is no «all accounts»: one account at a time is
 * the whole idea of the screen, so when nothing was chosen — or what was chosen
 * has gone — it is the one with the freshest reply.
 */
function warmupInboxAccountId() {
  return inboxAccountFilter || warmupInboxIndex().order[0] || null;
}

/**
 * The accounts across the top, one button each, freshest first, with the number
 * of replies waiting on it. One tap opens that account and only it, which is the
 * whole of "open just one account".
 */
function warmupInboxChipsHtml() {
  const all = warmupInboxAccountOptions();
  const open = warmupInboxAccountId();
  const retired = all.filter((entry) => warmupInboxRetired(entry.accountId));
  const options = all.filter((entry) => !warmupInboxRetired(entry.accountId));
  // The put-away accounts: one quiet button, and their chips only when asked
  // for (or when one of them is the account that is open).
  const showRetired = inboxRetiredOpen || retired.some((entry) => entry.accountId === open);
  const retiredHtml = retired.length
    ? `<button class="inbox-chip inbox-chip-retired-toggle" type="button" data-warmup-retired-toggle aria-expanded="${showRetired}">
        <span class="inbox-chip-name">Заблоковані · ${retired.length} ${showRetired ? "▴" : "▾"}</span>
      </button>${showRetired ? retired.map((entry) => `<button class="inbox-chip is-retired ${entry.accountId === open ? "is-active" : ""}" type="button" data-warmup-account="${escapeAttr(entry.accountId)}" aria-pressed="${entry.accountId === open}" title="Заблоковано або виключено — нових листів не буде">
        <span class="inbox-chip-name">${escapeHtml(entry.name)}</span></button>`).join("") : ""}`
    : "";
  const unreadAll = options.reduce((sum, entry) => sum + (entry.unread || 0), 0);
  const allChip = `<button class="inbox-chip ${open === INBOX_ALL_ACCOUNTS ? "is-active" : ""}" type="button" data-warmup-account="${INBOX_ALL_ACCOUNTS}" aria-pressed="${open === INBOX_ALL_ACCOUNTS}" title="Розмови всіх робочих акаунтів разом, непрочитані зверху">
      <span class="inbox-chip-name">Усі акаунти</span>${unreadAll ? `<span class="inbox-chip-count" aria-label="непрочитаних: ${unreadAll}">${warmupCount(unreadAll)}</span>` : ""}
    </button>`;
  return allChip + options.map((entry) => {
    const active = entry.accountId === open;
    const read = warmupInboxSync(entry.accountId);
    const title = read.lastSyncedAt
      ? `Листи оновлено ${warmupAgo(read.lastSyncedAt)} (${warmupStamp(read.lastSyncedAt)})`
      : (read.known ? "Листи цього акаунта ще не читали" : "");
    return `<button class="inbox-chip ${active ? "is-active" : ""}" type="button" data-warmup-account="${escapeAttr(entry.accountId)}" aria-pressed="${active}" title="${escapeAttr(title)}">
      <span class="inbox-chip-name">${escapeHtml(entry.name)}</span>${entry.unread ? `<span class="inbox-chip-count" aria-label="непрочитаних: ${entry.unread}">${warmupCount(entry.unread)}</span>` : ""}
    </button>`;
  }).join("") + retiredHtml;
}

/** Where the conversation goes while none is open: what to do, and the shortest way to start. */
function warmupThreadPlaceholderHtml() {
  return `<div class="inbox-thread-empty">
    <i data-lucide="message-square"></i>
    <strong>Оберіть розмову зі списку</strong>
    <span>Тут буде вся переписка з цією людиною, від найстарішого.</span>
    ${warmupInboxNextHtml(true)}
  </div>`;
}

/** The first unread thread in the list as it is drawn, other than the one that is open. */
function warmupNextUnread() {
  const inbox = warmupState.inbox;
  return warmupInboxRows().find((thread) => thread.unread
    && !(thread.accountId === inbox.openAccountId && thread.threadKey === inbox.openThreadKey)) || null;
}

export function warmupMessageHtml(message, participantName, accountName) {
  const inbound = message.direction !== "out";
  const who = inbound ? (participantName || "Вони") : accountName;
  return `<li class="warmup-message ${inbound ? "is-in" : "is-out"}">
    <div class="warmup-message-head">
      <strong>${escapeHtml(who)}</strong>
      ${warmupTimeHtml(message)}
    </div>
    <div class="warmup-message-body">${warmupBodyHtml(message.body)}</div>
  </li>`;
}

/**
 * Коли піде відповідь, яку щойно написали. З 15.10 (власник: «треба одразу
 * відправляти») — за кілька хвилин окремою короткою сесією акаунта; пізніше,
 * лише коли денний ліміт повідомлень вичерпано або акаунт зараз не відкрити.
 */
const clockOf = (iso) => {
  const at = new Date(iso || "");
  return Number.isFinite(at.getTime()) ? at.toLocaleTimeString("uk", { hour: "2-digit", minute: "2-digit" }) : "";
};

/** Місце в черзі акаунта й приблизний час (таск fdabe6af): «3-тє в черзі, приблизно сьогодні о 14:40». */
export function warmupQueueText(queue) {
  if (!queue) return "";
  const place = `${queue.place}-${queue.place % 10 === 3 && queue.place % 100 !== 13 ? "тє" : "е"} в черзі`;
  const at = new Date(queue.at || "");
  if (!queue.at || !Number.isFinite(at.getTime())) return `${place}, час невідомий: акаунт зараз не відкрити`;
  const days = Math.round((new Date(at).setHours(0, 0, 0, 0) - new Date().setHours(0, 0, 0, 0)) / 86_400_000);
  const day = days <= 0 ? "сьогодні" : days === 1 ? "завтра" : at.toLocaleDateString("uk", { day: "numeric", month: "long" });
  return `${place}, приблизно ${day} о ${clockOf(queue.at)}`;
}

/** Чому повідомлення, що чекає, може не піти: черга не встигає за три доби. */
export const warmupQueueLate = (queue) => (queue?.late ? " Черга не встигає: за три доби воно вже не піде. Скасуйте зайві перед ним або напишіть пізніше." : "");

export function warmupGoesOutText(reply) {
  if (reply?.queue) return warmupQueueText(reply.queue);
  if (reply?.agentOff) return "коли для акаунта ввімкнуть синхронізацію повідомлень («Прогрів» → таблиця акаунтів)";
  if (reply?.goesOutNow) return reply.goesOutAt && clockOf(reply.goesOutAt) ? `за кілька хвилин — близько ${clockOf(reply.goesOutAt)}` : "за кілька хвилин";
  if (!reply?.goesOutAt) return "у наступну сесію акаунта";
  if (reply.limitReached) {
    const next = new Date(reply.goesOutAt);
    return `денний ліміт повідомлень${reply.perDay ? ` (${reply.perDay})` : ""} вичерпано — ${reply.goesOutToday ? "сьогодні" : "завтра"} близько ${next.toLocaleTimeString("uk", { hour: "2-digit", minute: "2-digit" })}`;
  }
  if (reply.goesOutSoon) return "найближчим часом, у вікні сесій";
  const at = new Date(reply.goesOutAt);
  if (!Number.isFinite(at.getTime())) return "у наступну сесію акаунта";
  const time = at.toLocaleTimeString("uk", { hour: "2-digit", minute: "2-digit" });
  return `${reply.goesOutToday ? "сьогодні" : "завтра"} близько ${time}`;
}

const WARMUP_REPLY_STATE = {
  waiting: "чекає відправки",
  sent: "надіслано",
  failed: "не пішло",
  expired: "не надіслано — минуло три доби"
};

/**
 * Відповіді, які ще не стали повідомленнями в розмові: ті, що чекають акаунта,
 * ті, що не пішли, і надіслані, поки агент не перечитав розмову. Під самою
 * перепискою, бо це наступні рядки в ній.
 */
function warmupOutboxHtml(accountName) {
  const open = warmupState.inbox.open;
  const replies = Array.isArray(open?.outbox) ? open.outbox : [];
  if (!replies.length) return "";
  const items = replies.map((reply) => {
    const state = WARMUP_REPLY_STATE[reply.state] ? reply.state : "waiting";
    let line = "";
    if (state === "waiting" && reply.queue) line = `Піде з акаунта ${escapeHtml(accountName)} по черзі, між повідомленнями щонайменше 5 хвилин. До того часу його можна скасувати.${reply.reason ? ` ${escapeHtml(reply.reason)}` : ""}${warmupQueueLate(reply.queue)}`;
    else if (state === "waiting") line = `Піде з акаунта ${escapeHtml(accountName)} ${escapeHtml(warmupGoesOutText(open.reply))}. До того часу її можна скасувати.`;
    else if (state === "sent") line = "Акаунт надіслав її; тут вона стане повідомленням після наступного читання листів.";
    else if (state === "failed") line = escapeHtml(reply.reason || "Агент не зміг надіслати.");
    else line = "Розмова за цей час пішла далі, тож акаунт її не надсилав. Напишіть знову, якщо ще актуально.";
    const actions = state === "waiting"
      ? `<button class="text-button" type="button" data-warmup-reply-cancel="${escapeAttr(reply.id)}"><i data-lucide="x"></i><span>Скасувати</span></button>`
      : (state === "failed" || state === "expired"
        ? `<button class="text-button" type="button" data-warmup-reply-retry="${escapeAttr(reply.id)}"><i data-lucide="pencil"></i><span>Написати знову</span></button>
           <button class="text-button" type="button" data-warmup-reply-cancel="${escapeAttr(reply.id)}"><i data-lucide="x"></i><span>Прибрати</span></button>`
        : "");
    return `<li class="warmup-message is-out is-reply is-reply-${state}" data-warmup-reply="${escapeAttr(reply.id)}">
      <div class="warmup-message-head">
        <strong>${escapeHtml(accountName)}</strong>
        <span class="warmup-reply-state">${escapeHtml(WARMUP_REPLY_STATE[state])}${state === "waiting" && reply.queue ? ` · ${escapeHtml(warmupQueueText(reply.queue))}` : state === "waiting" && open.reply?.goesOutAt && clockOf(open.reply.goesOutAt) ? ` · піде близько ${escapeHtml(clockOf(open.reply.goesOutAt))}` : state === "sent" && reply.at ? ` · ${escapeHtml(clockOf(reply.at))}` : ""}</span>
      </div>
      <div class="warmup-message-body">${escapeHtml(reply.body || "")}</div>
      <p class="warmup-reply-note">${line}</p>
      ${actions ? `<div class="warmup-reply-actions">${actions}</div>` : ""}
    </li>`;
  }).join("");
  return `<ol class="warmup-messages warmup-outbox">${items}</ol>`;
}

/** The open conversation's label — AI's or a person's — and the way to change it. */
function warmupThreadLabelHtml(thread) {
  const meta = warmupState.inbox.aiLabels;
  if (!meta) return "";
  const listed = warmupState.inbox.threads.find((row) => row.accountId === (thread.accountId || warmupState.inbox.openAccountId) && row.threadKey === (thread.threadKey || warmupState.inbox.openThreadKey));
  if (!listed?.answered) return "";
  const current = shownLabel(listed)?.label || "";
  // «Кваліфікований» — статус у CRM у колонці дій, а не мітка (таск e06c67c1).
  const options = meta.list.filter(([key]) => key !== "qualified" || current === "qualified");
  return `<label class="warmup-thread-label-pick" title="${escapeAttr(shownLabel(listed)?.by === "ai" ? "Мітку поставив AI — змініть, якщо не так" : current ? "Мітку поставила людина" : "Без мітки")}"><span>Мітка</span>
    <select data-warmup-label-set>${current ? "" : '<option value="" selected>без мітки</option>'}${options.map(([key, word]) => `<option value="${escapeAttr(key)}"${current === key ? " selected" : ""}>${escapeHtml(word)}</option>`).join("")}</select></label>`;
}

/**
 * One conversation, oldest first. Above it the things that make a reply
 * actionable: who wrote, the card of that person in «Контакти», where to find
 * them on LinkedIn, which account holds the thread, and where that person stands
 * in the outreach they were part of.
 */
function warmupThreadViewHtml() {
  const inbox = warmupState.inbox;
  const back = '<button class="text-button warmup-thread-back" type="button" data-warmup-inbox-back><i data-lucide="arrow-left"></i><span>Назад до списку</span></button>';

  if (inbox.openError) {
    return `${back}<div class="warmup-inbox-note is-bad">
      <strong>${escapeHtml(inbox.openError)}</strong>
      <span>Розмову не вдалося прочитати. У списку — останнє, що цьому порталу про неї сказали.</span>
    </div>`;
  }
  // Поки розмова читається, хто це — уже відомо з рядка списку: шапка стоїть одразу.
  const thread = inbox.open ? inbox.open.thread || {} : openThreadRow();
  if (!thread) return `${back}<div class="empty-state" data-screen-pending>Відкриваємо розмову...</div>`;
  const key = escapeAttr(`${inbox.openAccountId}|${inbox.openThreadKey}`);
  const participant = thread.participant || {};
  const name = warmupParticipantName(participant);
  const account = warmupThreadAccount(thread);
  const link = warmupProfileUrl(participant.slug);
  const status = String(thread.outreachStatus || "").trim();
  const contactId = thread.crmContactId ? String(thread.crmContactId) : "";
  const messages = Array.isArray(inbox.open?.messages) ? inbox.open.messages : [];
  // Розмова з пінгом — шлях у «До роботи»: там чернетка, статус CRM, перенесення (19.10).
  const ping = inboxWork.pingFor(thread.accountId || inbox.openAccountId, thread.threadKey || inbox.openThreadKey);

  const head = `${back}
    <div class="warmup-thread-head" data-key="head:${key}">
      <div class="warmup-thread-head-who">
        <strong${warmupParticipantNameAttr(participant)}>${escapeHtml(name)}</strong>
        ${participant.headline ? `<span class="warmup-subtle">${escapeHtml(participant.headline)}</span>` : ""}
        <div class="warmup-thread-head-links">
        ${contactId
          ? `<button class="text-button" type="button" data-warmup-contact="${escapeAttr(contactId)}"><i data-lucide="contact"></i><span>Картка контакту</span></button>`
          : '<span class="warmup-subtle">цієї людини ще нема в CRM</span>'}
        ${link
          ? `<a href="${escapeAttr(link)}" target="_blank" rel="noreferrer noopener"><i data-lucide="external-link"></i><span>LinkedIn</span></a>`
          : ""}
        </div>
        ${warmupThreadLabelHtml(thread)}
        ${ping
          ? `<button class="text-button" type="button" data-inbox-to-work="${escapeAttr(ping.pingId)}" title="Пінг цієї розмови: чернетка, статус CRM, перенесення"><i data-lucide="list-checks"></i><span>До роботи · ${escapeHtml(ping.reasonTitle || "пінг")}</span></button>`
          : ""}
      </div>
      <div class="warmup-thread-head-meta">
        <span class="warmup-identity" title="${escapeAttr(warmupAccountTitle(account))}">
          <i data-lucide="${account.exact ? "badge-check" : "circle-help"}"></i>
          <span>надійшло на ${escapeHtml(account.name)}</span>
        </span>
        ${status
          ? `<span class="pill ${WARMUP_OUTREACH_TONE[status] || "tone-muted"}">${escapeHtml(WARMUP_OUTREACH_LABEL[status] || status)}</span>`
          : ""}
      </div>
    </div>`;

  if (!inbox.open) return `${head}<div class="empty-state" data-screen-pending>Відкриваємо розмову...</div>`;
  const stale = inbox.staleOpen ? `<p class="warmup-inbox-stale" role="alert">Розмова не оновилась: ${escapeHtml(inbox.staleOpen)} <button class="warmup-inbox-link" type="button" data-warmup-thread-again>Спробувати ще раз</button></p>` : "";

  if (!messages.length) {
    return `${head}${stale}<div class="warmup-inbox-note is-warn">
      <strong>У цьому треді не збережено жодного повідомлення.</strong>
      <span>Розмову побачили, але нічого в ній не прочитали — на боці агента так виглядає протухлий селектор.</span>
    </div>`;
  }

  // The end of a conversation is where somebody who is working through the
  // replies stops reading, so that is where the way to the next one is.
  return `${head}
    <ol class="warmup-messages" data-key="messages:${key}">${messages.map((message) => warmupMessageHtml(message, name, account.name)).join("")}</ol>
    ${warmupOutboxHtml(account.name)}
    ${stale}
    ${warmupInboxNextHtml(false)}`;
}

/** Рядок списку про відкриту розмову: з нього каркас, поки сама розмова читається. */
function openThreadRow() {
  const inbox = warmupState.inbox;
  return inbox.threads.find((row) => row.accountId === inbox.openAccountId && row.threadKey === inbox.openThreadKey) || null;
}

/** What the conversation pane showed last, so a redraw that changes nothing leaves its scroll alone. */
let inboxPaneKey = "";

// Compare the source we assigned, never innerHTML: browser normalisation and
// Lucide replace that markup even when none of the conversation data changed.
let inboxRenderedMarkup = new WeakMap();

function setInboxMarkup(element, html) {
  if (!element || inboxRenderedMarkup.get(element) === html) return false;
  const scrolled = element.scrollTop;
  patchHtml(element, html);
  inboxRenderedMarkup.set(element, html);
  if (typeof scrolled === "number") element.scrollTop = scrolled;
  return true;
}

function warmupInboxNextHtml(placeholder) {
  const next = warmupNextUnread();
  // In an open conversation there is no «Наступна непрочитана» (owner 16.10); the empty pane still offers where to start.
  const button = next && placeholder ? `<button class="primary-button${placeholder ? "" : " warmup-thread-next"}" type="button" data-warmup-inbox-next><span>${placeholder ? "Почати з непрочитаної" : "Наступна непрочитана"}: ${escapeHtml(warmupParticipantName(next.participant || {}))}</span><i data-lucide="arrow-right"></i></button>` : "";
  return `<div id="warmupInboxNext" data-placeholder="${placeholder}">${button}</div>`;
}

function renderWarmupInboxNext() {
  const slot = document.getElementById("warmupInboxNext");
  if (!slot) return;
  const placeholder = warmupState.inbox.openThreadKey === null;
  const html = warmupInboxNextHtml(placeholder);
  const content = html.slice(html.indexOf(">") + 1, -6);
  if (!setInboxMarkup(slot, content)) return;
  // Keep the parent's source signature in step with this small update.
  const pane = document.getElementById("warmupInboxThread");
  const source = pane && inboxRenderedMarkup.get(pane);
  if (source) inboxRenderedMarkup.set(pane, source.replace(/<div id="warmupInboxNext"[^>]*>[\s\S]*?<\/div>/, html));
  refreshIcons(slot);
}

function renderWarmupInboxList() {
  const body = document.getElementById("warmupInboxBody");
  const search = document.getElementById("warmupInboxSearch");
  if (!body) return;
  if (search && search.value !== inboxSearch) search.value = inboxSearch;
  const inbox = warmupState.inbox;
  if (!inbox.ready || !inbox.available || (inbox.error && !inbox.kept) || !inbox.threads.length) return;
  const rows = warmupInboxRows();
  const filterLine = `${warmupInboxRepliedHtml()}${warmupInboxLabelsHtml()}${warmupInboxFilterHtml(rows.length)}`;
  const html = rows.length
    ? `${filterLine}<div class="warmup-threads">${rows.map((thread) => warmupThreadRowHtml(thread)).join("")}</div>`
    : `${filterLine}${inboxReplied !== "all" && !inboxSearchTerms().length
      ? `<div class="warmup-inbox-note is-calm"><strong>${inboxReplied === "answered" ? "Тут ще ніхто не відповів." : "Усі, кому писали, відповіли."}</strong></div>`
      : inboxSearchTerms().length
      ? '<div class="warmup-inbox-note is-calm"><strong>За цим запитом нічого не знайшлось.</strong><span>Шукається в імені, посаді й тексті останньої відповіді.</span></div>'
      : '<div class="warmup-inbox-note is-calm"><strong>Від цього акаунта відповідей немає.</strong></div>'}`;
  setInboxMarkup(body, html);
}

export function renderWarmupInbox() {
  const title = document.getElementById("warmupInboxTitle");
  const subtitle = document.getElementById("warmupInboxSubtitle");
  const pill = document.getElementById("warmupInboxPill");
  const body = document.getElementById("warmupInboxBody");
  const notice = document.getElementById("warmupInboxNotice");
  const chips = document.getElementById("warmupInboxAccounts");
  const layout = document.getElementById("warmupInboxLayout");
  const pane = document.getElementById("warmupInboxThread");
  const search = document.getElementById("warmupInboxSearch");
  if (!body || !title || !subtitle) return;

  const inbox = warmupState.inbox;
  renderWarmupNavBadge();
  title.textContent = "Workspace";

  if (pill) {
    if (!inbox.available) {
      pill.className = "pill tone-muted";
      pill.textContent = "немає на цьому сервері";
    } else if (inbox.error) {
      pill.className = "pill tone-bad";
      pill.textContent = "недоступно";
    } else if (!inbox.ready) {
      pill.className = "pill tone-muted";
      pill.textContent = "завантаження";
    } else if (inbox.unread > 0) {
      pill.className = "pill tone-live";
      pill.textContent = `${warmupCount(inbox.unread)} ${uaPlural(inbox.unread, "непрочитана", "непрочитані", "непрочитаних")}`;
    } else {
      pill.className = "pill tone-muted";
      pill.textContent = inbox.threads.length ? "усе прочитано" : "поки нічого";
    }
    // Розвантаження (аудит 16.10, D7): кількість непрочитаних уже на бейджі меню —
    // пігулка лишається лише для проблем і завантаження.
    pill.hidden = Boolean(inbox.ready && !inbox.error && inbox.available !== false);
  }

  // Nothing to pick from: one message across the whole panel, no accounts, no panes.
  const alone = (html, line) => {
    subtitle.textContent = line;
    if (notice) { setInboxMarkup(notice, html); notice.hidden = !html; }
    if (chips) chips.hidden = true;
    if (layout) layout.hidden = true;
  };

  if (!inbox.available) {
    alone(`<div class="warmup-inbox-note is-warn">
      <strong>На цьому сервері немає ендпоїнта розмов LinkedIn.</strong>
      <span>З акаунтами все гаразд — просто цей портал старший за розмови LinkedIn. Нічия відповідь не губиться, але й ніхто її не читає.</span>
    </div>`, "Розмов LinkedIn на цьому сервері ще немає");
    return;
  }

  if (inbox.error && !inbox.kept) {
    alone(`<div class="warmup-inbox-note is-bad">
      <strong>${escapeHtml(inbox.error)}</strong>
      <span>«Розмови не читаються» і «ніхто не написав» — це різні відповіді; тут перша.</span>
    </div>`, "Розмови LinkedIn не вдалося прочитати");
    return;
  }

  if (!inbox.ready) {
    alone('<div class="empty-state">Завантажуємо розмови...</div>', "Читаємо, що прийшло");
    return;
  }

  // Three answers, not two: read at a time, never read, and not reported. The
  // subtitle must not turn the third into the second.
  if (!inbox.threads.length) {
    const all = warmupInboxSync();
    alone(warmupInboxEmptyHtml(all), all.lastSyncedAt ? `читали ${warmupAgo(all.lastSyncedAt)}` : (all.known ? "ще не читали" : ""));
    return;
  }

  // For the account that is open, and how often that happens: the answer to
  // «коли це востаннє оновлювалось» is a time and a rhythm, not a time alone.
  const openId = warmupInboxAccountId();
  const allAccounts = openId === INBOX_ALL_ACCOUNTS;
  const sync = warmupInboxSync(allAccounts ? null : openId);
  const openName = allAccounts ? "Усі акаунти" : warmupInboxAccountName(openId);
  subtitle.textContent = sync.lastSyncedAt
    ? `${openName}: листи оновлено ${warmupAgo(sync.lastSyncedAt)} · агент заглядає кожні 12–20 хв${sync.window ? `, у вікні ${sync.window}` : ""}`
    : (sync.known ? `${openName}: листи ще не читали` : "");
  subtitle.title = sync.lastSyncedAt ? warmupStamp(sync.lastSyncedAt) : "";
  // Рядок стану оновлення — у підказці кнопки «Оновити» (аудит 16.10, D7).
  const refresh = document.getElementById("warmupInboxRefreshBtn");
  if (refresh) refresh.title = subtitle.textContent || "Оновити розмови";
  // «Оновити розмови зараз» (18.12, таск 0559f441): лише для одного живого акаунта.
  const ask = document.getElementById("warmupInboxAskBtn");
  if (ask) ask.hidden = allAccounts || !openId || warmupInboxRetired(openId);
  const askNote = document.getElementById("warmupInboxAskNote");
  if (askNote) {
    const said = inboxAskNotes.get(openId);
    askNote.textContent = allAccounts ? "" : (said || "");
    askNote.hidden = allAccounts || !said;
  }
  // A put-away account is not read any more, and saying «агент зупинився» about
  // it is a yellow alarm about something nobody needs to fix.
  const note = warmupInboxRetired(openId)
    ? `<div class="warmup-inbox-note is-calm"><strong>Акаунт заблоковано або виключено з прогріву.</strong><span>Агент його не відкриває — тут лише старі розмови, для перегляду.</span></div>`
    : warmupInboxNoteHtml(sync);
  // Збій фонового читання нічого не ховає: рядок над тим, що вже прочитано.
  const stale = inbox.error ? `<p class="warmup-inbox-stale" role="alert">Розмови не оновились: ${escapeHtml(inbox.error)} <button class="warmup-inbox-link" type="button" data-warmup-inbox-again>Спробувати ще раз</button></p>` : "";
  // Відповідь, що не пішла, коли розмову вже закрили: поля з підказкою на екрані нема.
  const failed = inboxReplyFailed && inbox.openThreadKey === null ? `<p class="warmup-inbox-stale" role="alert">${escapeHtml(inboxReplyFailed.text)}</p>` : "";
  const lines = `${failed}${stale}${note}`;
  if (notice) { setInboxMarkup(notice, lines); notice.hidden = !lines; }

  const chipsHtml = warmupInboxChipsHtml();
  if (chips) {
    setInboxMarkup(chips, chipsHtml);
    chips.hidden = !chipsHtml;
  }

  // The search field stands outside what is redrawn, so what is being typed
  // survives; it is only kept in step with the state, and not rewritten while
  // it already says the same (a rewrite would move the caret).
  if (search && search.value !== inboxSearch) search.value = inboxSearch;

  const open = inbox.openThreadKey !== null;
  if (layout) {
    layout.hidden = false;
    layout.classList?.toggle("has-thread", open);
  }
  // On a phone the open conversation has the screen to itself: the note and the
  // accounts above it are hidden by this class and come back with the list.
  document.getElementById("view-inbox")?.classList?.toggle?.("inbox-has-thread", open);

  renderWarmupInboxList();

  // The conversation, drawn only when it changed: the same one keeps the place
  // it is read from, a different one opens at its last message (22.12).
  if (pane) {
    const paneHtml = open ? warmupThreadViewHtml() : warmupThreadPlaceholderHtml();
    if (setInboxMarkup(pane, paneHtml)) refreshIcons(pane);
    // Колонка дій праворуч (таск 4c945837) — та сама, що в картці «До роботи»; малює today.js.
    const row = open && !inbox.openError ? inbox.open?.thread || openThreadRow() : null;
    inboxWork.opened?.(row ? { thread: row, accountId: inbox.openAccountId, threadKey: inbox.openThreadKey, loading: !inbox.open } : null);
  }
  renderWarmupReply();
  if (pane) showLastWarmupMessage(pane);
}

/** Після поля відповіді: воно теж забирає висоту, і останнє повідомлення сховалось би під ним. */
function showLastWarmupMessage(pane) {
  const inbox = warmupState.inbox;
  const read = inbox.openThreadKey !== null && Boolean(inbox.open);
  const key = read ? `${inbox.openAccountId}|${inbox.openThreadKey}` : "";
  // Схована панель висоти не має — догорнемо, коли її покажуть.
  if (key === inboxPaneKey || (key && pane.offsetParent === null)) return;
  inboxPaneKey = key;
  pane.scrollTop = key ? pane.scrollHeight : 0;
  // Телефон: гортається сторінка, а не панель.
  if (key && globalThis.matchMedia?.("(max-width: 900px)")?.matches) [...(pane.querySelectorAll?.(".warmup-message") || [])].at(-1)?.scrollIntoView({ block: "center" });
}

// ── Відповідь ──────────────────────────────────────────────────────────────
//
// Поле під розмовою. Стоїть поза тим, що перемальовується, тож текст, який
// пишуть, не зникає, коли список оновився; чернетка кожної розмови лишається, поки
// не надіслана чи не скасована. Надсилання лише просить: відповідь іде з самого
// акаунта в його наступну сесію, і сторінка каже коли.

/** Чернетки: що почали писати в кожній розмові і не надіслали. Ключ — акаунт і розмова. */
const inboxDrafts = new Map();

// «Усі розмови» переживають перезавантаження так само, як «До роботи» (Павло 11.12: «після перезавантаження
// зникає людина з якою я взаємодіяв»): відкрита розмова і ненадіслані відповіді лежать у браузері,
// прив'язані до того, хто увійшов.
const INBOX_KEY = "outbound.inbox.v1";
const INBOX_DRAFT_KEEP_MS = 14 * 24 * 60 * 60 * 1000;
let inboxSaved = null;
try { inboxSaved = JSON.parse(globalThis.localStorage?.getItem(INBOX_KEY) || "null"); } catch { inboxSaved = null; }
let inboxApplied = false;
const inboxDraftsAt = new Map();

function applySavedInbox() {
  if (inboxApplied) return null;
  inboxApplied = true;
  const saved = inboxSaved;
  if (!saved || typeof saved !== "object" || (saved.scope && saved.scope !== getCacheScope())) return null;
  for (const [key, row] of Object.entries(saved.drafts || {})) {
    if (!row || typeof row.text !== "string" || !row.text.trim() || Date.now() - Number(row.at || 0) > INBOX_DRAFT_KEEP_MS) continue;
    if (!inboxDrafts.has(key)) inboxDrafts.set(key, row.text);
    inboxDraftsAt.set(key, Number(row.at));
  }
  return saved.open && saved.open.accountId && saved.open.threadKey ? saved.open : null;
}

function persistInbox() {
  if (inboxSaved && !inboxApplied) return;
  try {
    const inbox = warmupState.inbox;
    const drafts = {};
    for (const [key, text] of [...inboxDrafts].slice(-200)) {
      if (!inboxDraftsAt.has(key)) inboxDraftsAt.set(key, Date.now());
      drafts[key] = { text, at: inboxDraftsAt.get(key) };
    }
    globalThis.localStorage?.setItem(INBOX_KEY, JSON.stringify({
      scope: getCacheScope(),
      open: inbox.openThreadKey !== null ? { accountId: inbox.openAccountId, threadKey: inbox.openThreadKey } : null,
      drafts
    }));
  } catch { /* сховище повне чи вимкнене — без збереження */ }
}
/** Розмова, для якої поле зараз показано, — щоб не перезаписувати чернетку, коли перемальовується та сама. */
let inboxReplyKey = "";
/** Розмова, відповідь у яку зараз стає в чергу; порожньо — ніяка. */
let inboxReplyBusy = "";
let inboxReplyError = "";
/** Відповідь, що не пішла, коли на екрані була вже інша розмова: { key, text }. */
let inboxReplyFailed = null;

function renderWarmupReply() {
  const form = document.getElementById("warmupInboxReply");
  const area = document.getElementById("warmupInboxReplyText");
  if (!form || !area) return;
  const hint = document.getElementById("warmupInboxReplyHint");
  const button = document.getElementById("warmupInboxReplySend");
  const count = document.getElementById("warmupInboxReplyCount");

  const inbox = warmupState.inbox;
  const key = inbox.openThreadKey !== null ? `${inbox.openAccountId}|${inbox.openThreadKey}` : "";
  // Розмова ще читається: поле стоїть на своєму місці, але порожнє й закрите.
  const opening = Boolean(key) && !inbox.open && !inbox.openError && Boolean(openThreadRow());
  const shown = Boolean(key) && Boolean(inbox.open) && !inbox.openError;
  form.hidden = !shown && !opening;
  if (!shown) {
    inboxReplyKey = "";
    if (opening) {
      area.value = "";
      area.disabled = true;
      area.placeholder = "Відкриваємо розмову...";
      if (button) button.disabled = true;
      if (count) count.textContent = "";
      if (hint) { hint.textContent = inboxReplyFailed?.text || ""; hint.className = `inbox-reply-hint${inboxReplyFailed ? " is-bad" : ""}`; }
    }
    return;
  }

  const reply = inbox.open.reply || null;
  if (key !== inboxReplyKey) {
    area.value = inboxDrafts.get(key) || inbox.open.draft?.text || "";
    inboxReplyKey = key;
    inboxReplyError = "";
    if (inboxReplyFailed?.key === key) { inboxReplyError = inboxReplyFailed.text; inboxReplyFailed = null; }
  }

  const can = Boolean(reply?.canWrite);
  const limit = Number(reply?.limit) > 0 ? Number(reply.limit) : 2000;
  const length = area.value.trim().length;
  const over = length > limit;
  const account = warmupThreadAccount(inbox.open.thread || {});

  area.disabled = !can || inboxReplyBusy === key;
  area.placeholder = can
    ? `Відповісти — ${warmupParticipantName(inbox.open.thread?.participant || {})}`
    : "Відповісти звідси не можна";
  if (count) {
    count.textContent = can && length ? `${length} / ${limit}` : "";
    count.className = `inbox-reply-count${over ? " is-over" : ""}`;
  }
  if (button) button.disabled = !can || Boolean(inboxReplyBusy) || !length || over;

  if (hint) {
    let text;
    if (inboxReplyError) text = inboxReplyError;
    else if (inboxReplyFailed) text = inboxReplyFailed.text;
    else if (!can) text = reply?.reason || "Відповісти звідси не можна.";
    else {
      // Коротко (аудит 16.10, D8): коли піде і що до того можна скасувати.
      text = `Піде ${warmupGoesOutText(reply)} з ${account.name}${reply.window ? ` (вікно ${reply.window})` : ""}; до того — можна скасувати.`;
      const draft = inbox.open.draft;
      if (draft && area.value.trim() === draft.text.trim()) {
        text = `Чернетка з ChatGPT чи Claude${draft.by ? ` (${draft.by})` : ""}, ще не надіслана: перевірте й натисніть «Надіслати». ${text}`;
      }
    }
    hint.textContent = text;
    hint.className = `inbox-reply-hint${inboxReplyError || inboxReplyFailed ? " is-bad" : (can ? "" : " is-muted")}`;
  }
}

async function submitWarmupReply() {
  const inbox = warmupState.inbox;
  const area = document.getElementById("warmupInboxReplyText");
  if (!area || inboxReplyBusy || inbox.openThreadKey === null) return;
  const accountId = inbox.openAccountId;
  const threadKey = inbox.openThreadKey;
  const key = `${accountId}|${threadKey}`;
  // Лише коли на екрані саме ця розмова і поле — її: поки вона відкривається, надсилати нема кому.
  if (!inbox.open || inboxReplyKey !== key) return;
  const text = area.value.trim();
  if (!text) return;
  const name = warmupParticipantName(inbox.open.thread?.participant || {});

  const session = inboxSessionVersion;
  inboxReplyBusy = key;
  inboxReplyError = "";
  renderWarmupReply();
  try {
    await warmupApi("/inbox/reply", { method: "POST", body: JSON.stringify({ accountId, threadKey, text }) });
  } catch (error) {
    if (session !== inboxSessionVersion) return;
    inboxReplyBusy = "";
    const why = error?.message || "Не вдалося поставити відповідь у чергу.";
    if (warmupThreadIsOpen(accountId, threadKey) && inboxReplyKey === key) inboxReplyError = why;
    else {
      // На екрані вже інша розмова: рядок називає людину, а текст чекає в її полі.
      if (!inboxDrafts.has(key)) inboxDrafts.set(key, text);
      inboxReplyFailed = { key, text: `${name}: відповідь не надіслано. ${why} Текст збережено в цій розмові.` };
      persistInbox();
      renderWarmupInbox();
    }
    renderWarmupReply();
    return;
  }
  if (session !== inboxSessionVersion) return;
  inboxDrafts.delete(key);
  if (inboxReplyFailed?.key === key) inboxReplyFailed = null;
  inboxReplyBusy = "";
  persistInbox();
  // Тим часом відкрили іншу: її поле й текст не чіпаємо, лише кнопка знову працює.
  if (!warmupThreadIsOpen(accountId, threadKey)) return renderWarmupReply();
  area.value = "";
  // Розмова перечитується: відповідь у ній з'являється як рядок, що чекає.
  await openWarmupThread(accountId, threadKey, { refresh: true });
  if (session !== inboxSessionVersion || !warmupThreadIsOpen(accountId, threadKey)) return;
  const pane = document.getElementById("warmupInboxThread");
  if (pane && typeof pane.scrollHeight === "number") pane.scrollTop = pane.scrollHeight;
}

/** Скасувати відповідь, що чекає, або прибрати ту, що не пішла; «Написати знову» ще й повертає її текст у поле. */
async function removeWarmupReply(replyId, { rewrite = false } = {}) {
  const inbox = warmupState.inbox;
  if (inbox.openThreadKey === null || !replyId) return;
  const accountId = inbox.openAccountId;
  const threadKey = inbox.openThreadKey;
  const reply = (inbox.open?.outbox || []).find((row) => row.id === replyId);
  const session = inboxSessionVersion;
  try {
    await warmupApi("/inbox/reply/cancel", { method: "POST", body: JSON.stringify({ accountId, replyId }) });
    if (session !== inboxSessionVersion) return;
  } catch (error) {
    if (session !== inboxSessionVersion) return;
    if (warmupThreadIsOpen(accountId, threadKey)) {
      inboxReplyError = error?.message || "Не вдалося скасувати.";
      renderWarmupReply();
    }
    return;
  }
  if (rewrite && reply?.body) {
    // Текст повертається тій розмові, де його писали, навіть коли на екрані вже інша.
    const key = `${accountId}|${threadKey}`;
    const area = document.getElementById("warmupInboxReplyText");
    const here = Boolean(area) && inboxReplyKey === key;
    const held = ((here ? area.value : inboxDrafts.get(key)) ?? "").trim();
    const next = held ? `${held}\n\n${reply.body}` : reply.body;
    inboxDrafts.set(key, next);
    persistInbox();
    if (here) area.value = next;
  }
  if (!warmupThreadIsOpen(accountId, threadKey)) return;
  await openWarmupThread(accountId, threadKey, { refresh: true });
}

const WARMUP_BADGE_POLL_MS = 120000;

let warmupBadgeTimer = null;

function renderWarmupNavBadge() {
  const badge = document.getElementById("warmupNavBadge");
  if (!badge) return;
  const count = warmupState.unreadReplies;
  if (!Number.isFinite(count) || count <= 0) {
    badge.hidden = true;
    badge.textContent = "";
    return;
  }
  badge.hidden = false;
  badge.textContent = count > 99 ? "99+" : String(count);
  badge.title = `${count} ${uaPlural(count, "непрочитана відповідь", "непрочитані відповіді", "непрочитаних відповідей")}`;
  badge.setAttribute("aria-label", badge.title);
}

export function setWarmupUnread(count) {
  warmupState.unreadReplies = Number.isFinite(count) ? Math.max(0, count) : null;
  renderWarmupNavBadge();
}

function stopWarmupBadgePoll() {
  if (warmupBadgeTimer) clearInterval(warmupBadgeTimer);
  warmupBadgeTimer = null;
}

async function refreshWarmupBadge() {
  if (!authState?.authenticated) return;
  if (document.visibilityState === "hidden") return;
  const session = inboxSessionVersion;
  try {
    const config = await warmupApi("/config");
    if (session !== inboxSessionVersion) return;
    // A server with no warm-up will never have an unread reply, and should not
    // be asked again for the rest of the session.
    if (config && config.configured === false) {
      setWarmupUnread(0);
      stopWarmupBadgePoll();
      return;
    }
    if (Number.isFinite(config?.unreadReplies)) {
      const before = warmupState.unreadReplies;
      setWarmupUnread(config.unreadReplies);
      // Хтось відповів, поки екран відкритий: список не чекає, поки його
      // оновлять руками. Розмова, яку читають, не перемальовується з-під очей.
      if (Number.isFinite(before) && before !== config.unreadReplies && warmupInboxListOnScreen()) void loadWarmupInbox();
    }
  } catch (error) {
    if (session !== inboxSessionVersion) return;
    // A portal without the count is not a portal with a wrong count: leave the
    // badge as it was, and stop pestering a server that has no such route.
    if (error?.status === 404) stopWarmupBadgePoll();
  }
}

/** Чи видно зараз вхідні: розмова праворуч від списку не заважає, список оновлюється поруч. */
function warmupInboxListOnScreen() {
  const inbox = warmupState.inbox;
  return Boolean(document.getElementById("view-inbox")?.classList.contains("active"))
    && inbox.ready && inbox.available;
}

export function startWarmupBadge() {
  stopWarmupBadgePoll();
  warmupBadgeTimer = setInterval(() => refreshWarmupBadge(), WARMUP_BADGE_POLL_MS);
  refreshWarmupBadge();
}

let inboxLoadPromise = null;
let inboxSessionVersion = 0;
let inboxOpenRequest = 0;

function resetWarmupInboxSession() {
  inboxSessionVersion += 1;
  inboxOpenRequest += 1;
  inboxLoadPromise = null;
  inboxAccountFilter = null;
  inboxSearch = "";
  inboxPaneKey = "";
  inboxIndexedThreads = null;
  inboxIndexedAccounts = null;
  inboxThreadIndex = null;
  inboxRenderedMarkup = new WeakMap();
  inboxDrafts.clear();
  inboxReplyKey = "";
  inboxReplyBusy = "";
  inboxReplyError = "";
  inboxReplyFailed = null;
  Object.assign(warmupState.inbox, {
    threads: [], accounts: [], unread: 0, sync: null, ready: false,
    available: true, error: "", openAccountId: null, openThreadKey: null,
    open: null, openError: "", openBusy: false, kept: false, staleOpen: ""
  });
  const area = document.getElementById("warmupInboxReplyText");
  if (area) area.value = "";
  const search = document.getElementById("warmupInboxSearch");
  if (search) search.value = "";
  setWarmupUnread(null);
  renderWarmupInbox();
}

onCacheReset(resetWarmupInboxSession);

export async function loadWarmupInbox() {
  // Opening the screen and a badge refresh can ask together. They share only
  // an in-flight read, never a timed cache: unread and permission data stay fresh.
  if (inboxLoadPromise) return inboxLoadPromise;
  const inbox = warmupState.inbox;
  const session = inboxSessionVersion;
  const request = (async () => {
    try {
      const payload = await warmupApi("/inbox");
      if (session !== inboxSessionVersion) return;
      inbox.threads = Array.isArray(payload.threads) ? payload.threads : [];
      inbox.accounts = Array.isArray(payload.accounts) ? payload.accounts : [];
      inbox.unread = Number.isFinite(payload.unread) ? payload.unread : 0;
      inbox.aiLabels = payload.aiLabels || null;
      inbox.sync = payload.sync && typeof payload.sync === "object" ? payload.sync : null;
      inbox.available = true;
      inbox.ready = true;
      inbox.error = "";
      inbox.kept = false;
      setWarmupUnread(inbox.unread);
      rememberWarmupInbox();
    } catch (error) {
      if (session !== inboxSessionVersion) return;
      // Уже прочитане лишається на екрані, поруч — рядок «не оновились».
      inbox.kept = error?.status !== 404 && inbox.ready && inbox.threads.length > 0;
      if (!inbox.kept) {
        inbox.threads = [];
        inbox.accounts = [];
        inbox.sync = null;
      }
      if (error?.status === 404) {
        inbox.available = false;
        inbox.ready = false;
        inbox.error = "";
      } else {
        inbox.available = true;
        inbox.ready = true;
        inbox.error = error.message || "Розмови LinkedIn не вдалося прочитати.";
      }
    }
    renderWarmupInbox();
    inboxWork.loaded?.();
    if (warmupState.profiles.length) renderWarmupProfiles();
  })();
  inboxLoadPromise = request;
  try {
    return await request;
  } finally {
    if (inboxLoadPromise === request) inboxLoadPromise = null;
  }
}

function warmupThreadIsOpen(accountId, threadKey) {
  const inbox = warmupState.inbox;
  return inbox.openAccountId === accountId && inbox.openThreadKey === threadKey;
}

/** Opening a thread marks it read — that is what opening it means. */
async function markWarmupThreadRead(accountId, threadKey) {
  const thread = warmupState.inbox.threads.find(
    (row) => row.threadKey === threadKey && row.accountId === accountId
  );
  if (thread && !thread.unread) return;

  const session = inboxSessionVersion;
  let payload = null;
  try {
    payload = await warmupApi("/inbox/read", {
      method: "POST",
      body: JSON.stringify({ threadKey, accountId })
    });
  } catch (error) {
    // Failing to mark it read leaves it unread, which is the safe direction: a
    // reply shown twice costs a glance, a reply hidden costs the reply.
    return;
  }

  if (session !== inboxSessionVersion) return;
  if (thread) thread.unread = false;
  warmupState.inbox.unread = Math.max(0, (warmupState.inbox.unread || 0) - 1);
  // The account this thread arrived on is one reply less busy, on the accounts
  // table's row as well as here.
  const summary = warmupState.inbox.accounts.find((account) => account.accountId === accountId);
  if (summary) summary.unread = Math.max(0, (Number(summary.unread) || 0) - 1);
  if (warmupState.profiles.length) renderWarmupProfiles();
  // The mark comes back with the new global count, so the badge is the server's
  // number rather than this screen's arithmetic about it.
  if (Number.isFinite(payload?.unread)) {
    setWarmupUnread(payload.unread);
  } else if (Number.isFinite(warmupState.unreadReplies)) {
    setWarmupUnread(warmupState.unreadReplies - 1);
  }
  rememberWarmupInbox();
}

async function openWarmupThread(accountId, threadKey, { refresh = false } = {}) {
  const inbox = warmupState.inbox;
  const session = inboxSessionVersion;
  const request = ++inboxOpenRequest;
  const isCurrent = () => session === inboxSessionVersion && request === inboxOpenRequest && warmupThreadIsOpen(accountId, threadKey);
  inbox.openAccountId = accountId;
  inbox.openThreadKey = threadKey;
  persistInbox();
  // Reloading the conversation that is already on the screen keeps showing it
  // until the new answer comes, instead of flashing «Відкриваємо розмову...».
  if (!refresh) inbox.open = null;
  inbox.openError = "";
  inbox.staleOpen = "";
  inbox.openBusy = true;
  renderWarmupInbox();

  try {
    const payload = await warmupApi(
      `/inbox/thread?threadKey=${encodeURIComponent(threadKey)}&accountId=${encodeURIComponent(accountId)}`
    );
    // The reader may have gone back, or opened something else, while this was
    // in flight. Whatever is open now wins.
    if (!isCurrent()) return;
    inbox.open = {
      thread: payload.thread || {},
      messages: payload.messages || [],
      outbox: Array.isArray(payload.outbox) ? payload.outbox : [],
      reply: payload.reply && typeof payload.reply === "object" ? payload.reply : null,
      // Чернетка з ChatGPT чи Claude (02.12): лише текст у полі, у черзі її немає.
      draft: payload.draft?.text ? payload.draft : null
    };
    inbox.openError = "";
  } catch (error) {
    if (!isCurrent()) return;
    // Розмова вже на екрані: збій перечитування її не ховає.
    if (inbox.open && error?.status !== 404) {
      inbox.staleOpen = error.message || "сервер не відповів.";
      return;
    }
    // A 404 here means the thread, not the route — a row can be listed and then
    // be gone by the time somebody clicks it. Unless the list never answered
    // either, in which case it is the route after all.
    inbox.openError = error?.status === 404
      ? (inbox.available
        ? "Цієї розмови вже немає на сервері."
        : "Цей сервер ще не вміє відкривати окремий тред.")
      : (error.message || "Розмову не вдалося прочитати.");
  } finally {
    if (isCurrent()) {
      inbox.openBusy = false;
      renderWarmupInbox();
    }
  }

  if (isCurrent() && !inbox.openError && !inbox.staleOpen) {
    await markWarmupThreadRead(accountId, threadKey);
    if (isCurrent()) renderWarmupInbox();
  }
}

function closeWarmupThread() {
  inboxOpenRequest += 1;
  const inbox = warmupState.inbox;
  inbox.openAccountId = null;
  inbox.openThreadKey = null;
  inbox.open = null;
  inbox.openError = "";
  inbox.openBusy = false;
  persistInbox();
  renderWarmupInbox();
}

/**
 * Show one account's replies, from the badge on its row in «Прогрів».
 *
 * The badge says "2 нові відповіді" for that account; following it lands on this
 * screen narrowed to that account, with a line saying so and the way back to all
 * of them. Opening the screen loads the list, and the narrowing is applied to it.
 */
/**
 * Через меню — лише з іншого екрана. На Workspace повторне натискання меню перечитувало весь
 * список розмов і пінги, і картка блимала (Марко 22.10, таск de18b7b2: «працює баговано»).
 */
function goToWorkspace() {
  if (document.getElementById("view-inbox")?.classList?.contains("active")) return;
  document.querySelector('.nav-item[data-view="inbox"]')?.click();
}

export function showWarmupInboxAccount(accountId) {
  if (!accountId) return;
  pendingUnreadAccount = accountId;
  openWarmupInboxAccount(accountId);
  inboxWork.showAll();
  goToWorkspace();
  renderWarmupInbox();
  globalThis.scrollTo?.(0, 0);
  // Already read before: no need to wait for the screen's own read.
  if (warmupState.inbox.threads.length) openPendingUnread();
}

/**
 * Відкрити одну розмову з іншого екрана (з «Головної»): «Вхідні», той акаунт і
 * ця розмова праворуч. Список читається, коли екран відкривається.
 */
export function showWarmupInboxThread(accountId, threadKey) {
  if (!accountId || !threadKey) return;
  openWarmupInboxAccount(accountId);
  inboxWork.showAll();
  goToWorkspace();
  // Та сама розмова вже відкрита — лишається на екрані, поки перечитується (без порожньої панелі).
  const inbox = warmupState.inbox;
  const same = Boolean(inbox.open) && inbox.openAccountId === accountId && inbox.openThreadKey === threadKey;
  openWarmupThread(accountId, threadKey, { refresh: same });
  globalThis.scrollTo?.(0, 0);
}

/**
 * Open one account. A search made in another account would answer a question
 * nobody is asking here, and a conversation of another account would stand
 * beside a list that is not its own — both are let go.
 */
function openWarmupInboxAccount(accountId) {
  const inbox = warmupState.inbox;
  inboxAccountFilter = accountId;
  inboxSearch = "";
  // «Усі акаунти» містять і відкриту розмову — вона лишається.
  if (inbox.openThreadKey !== null && accountId !== INBOX_ALL_ACCOUNTS && inbox.openAccountId !== accountId) closeWarmupThread();
  else renderWarmupInbox();
}

// «Оновити розмови зараз»: просить агента прочитати скриньку відкритого акаунта
// поза чергою, у будь-яку годину. Відповідь сервера — рядок поруч із кнопкою.
const INBOX_ASK_RELOAD_MS = 6 * 60_000;
document.getElementById("warmupInboxAskBtn")?.addEventListener("click", async (event) => {
  const button = event.currentTarget;
  const accountId = warmupInboxAccountId();
  if (!accountId || accountId === INBOX_ALL_ACCOUNTS || button.disabled) return;
  button.disabled = true;
  try {
    const answer = await warmupApi("/inbox/refresh", { method: "POST", body: JSON.stringify({ accountId }) });
    const at = answer?.expectedAt ? new Date(answer.expectedAt).toLocaleTimeString("uk-UA", { hour: "2-digit", minute: "2-digit" }) : "";
    inboxAskNotes.set(accountId, answer?.already
      ? "Уже попросили, агент відкриє акаунт найближчим часом."
      : `Агент відкриє акаунт${answer?.behind ? ` після ${answer.behind}` : ""}${at ? ` приблизно до ${at}` : " за кілька хвилин"}; нові повідомлення з'являться тут.`);
    setTimeout(() => { if (warmupInboxAccountId() === accountId) loadWarmupInbox(); }, INBOX_ASK_RELOAD_MS);
  } catch (error) {
    inboxAskNotes.set(accountId, error?.message || "Не вдалося попросити оновлення.");
  } finally {
    button.disabled = false;
    renderWarmupInbox();
  }
});

// «Оновити» перечитує список, а коли відкрита розмова — і її: інакше кнопка
// оновила б лише те, що збоку.
document.getElementById("warmupInboxRefreshBtn")?.addEventListener("click", async () => {
  const inbox = warmupState.inbox;
  await loadWarmupInbox();
  if (inbox.openThreadKey !== null) openWarmupThread(inbox.openAccountId, inbox.openThreadKey, { refresh: true });
});

document.getElementById("warmupInboxNotice")?.addEventListener("click", (event) => {
  if (event.target.closest("[data-warmup-inbox-again]")) void loadWarmupInbox();
});

// Акаунти зверху: один дотик — і список лише цього акаунта.
document.getElementById("warmupInboxAccounts")?.addEventListener("click", (event) => {
  if (event.target.closest("[data-warmup-retired-toggle]")?.dataset?.warmupRetiredToggle !== undefined) {
    inboxRetiredOpen = !inboxRetiredOpen;
    renderWarmupInbox();
    return;
  }
  const chip = event.target.closest("[data-warmup-account]");
  if (!chip?.dataset.warmupAccount) return;
  openWarmupInboxAccount(chip.dataset.warmupAccount);
});

// Список і розмова — обидві живуть у цьому контейнері, тож клік обробляється тут.
document.getElementById("warmupInboxLayout")?.addEventListener("click", (event) => {
  if (event.target.closest("[data-warmup-inbox-back]")) {
    closeWarmupThread();
    return;
  }
  if (event.target.closest("[data-warmup-thread-again]")) {
    const { openAccountId, openThreadKey } = warmupState.inbox;
    void openWarmupThread(openAccountId, openThreadKey, { refresh: true });
    return;
  }
  const label = event.target.closest("[data-warmup-inbox-label]");
  if (label) {
    inboxLabelFilter = label.dataset.warmupInboxLabel || "";
    renderWarmupInboxList();
    return;
  }
  const replied = event.target.closest("[data-warmup-inbox-replied]");
  if (replied) {
    inboxReplied = replied.dataset.warmupInboxReplied;
    renderWarmupInboxList();
    return;
  }
  if (event.target.closest("[data-warmup-inbox-reset]")) {
    inboxSearch = "";
    renderWarmupInboxList();
    renderWarmupInboxNext();
    return;
  }
  if (event.target.closest("[data-warmup-inbox-next]")) {
    const next = warmupNextUnread();
    if (!next) return;
    openWarmupThread(next.accountId, next.threadKey);
    // Кнопка стоїть унизу розмови, а наступна починається зверху.
    globalThis.scrollTo?.(0, 0);
    return;
  }
  const retry = event.target.closest("[data-warmup-reply-retry]");
  if (retry) {
    removeWarmupReply(retry.dataset.warmupReplyRetry, { rewrite: true });
    return;
  }
  const cancel = event.target.closest("[data-warmup-reply-cancel]");
  if (cancel) {
    removeWarmupReply(cancel.dataset.warmupReplyCancel);
    return;
  }
  const contact = event.target.closest("[data-warmup-contact]");
  if (contact) {
    showContactCard(contact.dataset.warmupContact);
    return;
  }
  // A link inside a row is the link, not the row.
  if (event.target.closest("a")) return;
  const row = event.target.closest("[data-warmup-thread]");
  if (!row) return;
  openWarmupThread(row.dataset.warmupThreadAccount, row.dataset.warmupThread);
});

document.getElementById("warmupInboxReply")?.addEventListener("submit", (event) => {
  event.preventDefault();
  submitWarmupReply();
});

document.getElementById("warmupInboxReplyText")?.addEventListener("input", (event) => {
  const inbox = warmupState.inbox;
  if (inbox.openThreadKey === null) return;
  const key = `${inbox.openAccountId}|${inbox.openThreadKey}`;
  if (event.target.value) inboxDrafts.set(key, event.target.value);
  else inboxDrafts.delete(key);
  inboxDraftsAt.set(key, Date.now());
  persistInbox();
  // Поле стерли: чернетка з ChatGPT чи Claude теж прибирається, інакше повернеться наступного разу.
  if (!event.target.value && inbox.open?.draft) {
    const { openAccountId: accountId, openThreadKey: threadKey } = inbox;
    inbox.open.draft = null;
    warmupApi("/inbox/draft", { method: "POST", body: JSON.stringify({ accountId, threadKey, text: "" }) }).catch(() => {});
  }
  renderWarmupReply();
});

// Ctrl/⌘ + Enter — надіслати; просто Enter — новий рядок, як у будь-якому листі.
document.getElementById("warmupInboxReplyText")?.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
    event.preventDefault();
    submitWarmupReply();
  }
});

document.getElementById("warmupInboxSearch")?.addEventListener("input", (event) => {
  inboxSearch = event.target.value;
  renderWarmupInboxList();
  renderWarmupInboxNext();
});

// Вкладка, що довго була прихована, не опитувала лічильник: при поверненні він
// береться одразу, а не за дві хвилини. Приховану вкладку refreshWarmupBadge
// сама не питає.
document.addEventListener("visibilitychange", () => refreshWarmupBadge());


// Мітку розмови міняє людина: AI її вже не переписує (warmup/inbox-labels.mjs).
document.getElementById("warmupInboxThread")?.addEventListener("change", async (event) => {
  const select = event.target.closest?.("[data-warmup-label-set]");
  if (!select || !select.value) return;
  const inbox = warmupState.inbox;
  const accountId = inbox.openAccountId;
  const threadKey = inbox.openThreadKey;
  select.disabled = true;
  try {
    const { label } = await warmupApi("/inbox/label", { method: "POST", body: JSON.stringify({ accountId, threadKey, label: select.value }) });
    const row = inbox.threads.find((thread) => thread.accountId === accountId && thread.threadKey === threadKey);
    if (row) row.aiLabel = label;
    inboxIndexedThreads = null;
    renderWarmupInboxList();
  } catch (error) {
    window.alert(error?.message || "Мітка не збереглась.");
  } finally {
    select.disabled = false;
  }
});
