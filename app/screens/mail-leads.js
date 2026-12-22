// Ліди (ESP-UI 5, як екрани Snov 07 і 01). Зліва — папки CRM (лише люди з
// поштою, лічильник — скільки їх), списки з вставки, виключення й запит про
// дані. Праворуч — таблиця списку: хто,
// адреса з крапкою верифікації, країна, джерело, у яких кампаніях. Звідси людей
// додають вставкою з таблиці й відправляють у кампанію — через ті самі перевірки
// перед листом (ESP 6). Клік по імені відкриває картку: деталі зліва, хронологія
// всього, що було з людиною, і нотатки — справа: листи з журналу ESP і LinkedIn —
// запрошення й повідомлення обома боками (прогрів, через контакт CRM з цією
// адресою). Відкриттів і кліків немає.

import { segmentedHtml } from "../controls.js";
import { onCacheReset, recallScreen, rememberScreen } from "../cache.js";
import { HISTORY_EVENT_LABEL, answerTurn, api, escapeAttr, escapeHtml, onScreen, patchHtml, refreshIcons } from "../core.js";
import { onPersonErased, showPrivacyFor } from "../screens/esp-privacy.js";

const EXCLUSIONS = "exclusions";
const PRIVACY = "privacy";
// What the verifier said, in words — the CRM's address check writes valid / invalid / catch_all.
const VERIFICATION_WORD = { valid: "адреса існує", invalid: "адреси немає", catch_all: "домен приймає все (catch-all)", risky: "ризикова", unknown: "невідомо" };
const TONE_WORD = { valid: "перевірена", risky: "ризикова", invalid: "недійсна", unknown: "невідомо", none: "не перевірялась" };
// What each dot means, on hover (власник 16.10: «що це за червона крапка додай розшифровку при наведені»).
const TONE_HINT = {
  valid: "Зелена — скринька існує: поштовий сервер підтвердив адресу. Тільки на такі йдуть листи кампаній.",
  risky: "Жовта — ризикова: домен приймає будь-яку адресу (catch-all), тож чи є саме ця скринька, невідомо.",
  invalid: "Червона — недійсна: такої адреси немає (домену не існує, домен не приймає пошту, опечатка або помилка в адресі). Листа на неї не буде.",
  unknown: "Сіра з обідком — перевірити не вдалося: сервер не відповів. Можна перевірити пізніше.",
  none: "Сіра — скриньку не перевіряли: відомо лише, що домен приймає пошту, або адресу ще не перевіряли зовсім."
};
const ENROLL_WORD = { active: "у ланцюжку", paused: "на паузі", stopped: "зупинено", done: "завершено", uncertain: "невідомо" };
const ENROLL_TONE = { active: "tone-live", paused: "tone-warn", stopped: "tone-muted", done: "tone-done", uncertain: "tone-warn" };
const LABEL_WORD = { positive: "позитивна", negative: "негативна", referral: "переадресація", neutral: "нейтральна" };
// Why a person did not go into the campaign, when it is the campaign's own rule (ESP 5).
const CAMPAIGN_SKIP = {
  already_in_campaign: () => "уже в цій кампанії",
  in_other_campaign: (row) => `уже в іншій кампанії${row.campaign ? ` «${row.campaign}»` : ""} — одна людина пише лише з однієї`
};
// Where an invitation stands (warm-up outreach status), for the card's LinkedIn line.
const INVITE_WORD = { waiting: "чекає в черзі", queued: "у черзі", pending: "надіслано, чекає відповіді", accepted: "прийнято", connected: "у контактах", declined: "відхилено", withdrawn: "відкликано" };
const LABEL_TONE = { positive: "tone-live", negative: "tone-warn", referral: "tone-done", neutral: "tone-muted" };

const blankLeads = () => ({
  view: "",          // "" — усі зі списків; id списку; "crm:<id папки CRM>"; EXCLUSIONS; PRIVACY
  viewName: "",      // її назва з минулого разу — поки списки читаються
  meta: null,        // списки, лічильники, кампанії
  metaError: "",
  page: null,
  pageAt: "",        // на яку адресу читання відповідає `page`
  pageError: "",
  q: "",
  typedQ: "",        // набране в пошуку: у `q` воно переходить за мить після останньої літери
  offset: 0,
  selected: new Set(),
  adding: false,
  addText: "",
  creating: false,
  newListName: "",
  renaming: false,
  renameText: "",
  campaignId: "",     // вибрана в «Надіслати в кампанію»
  notice: "",
  error: "",
  busy: false,
  card: null,        // { email, row, data, events, linkedin, tab, …Error } — кожна частина приходить окремо
  spot: null,        // { email, top, left } — де стояв список, коли відкрили картку
  notes: new Map(),   // ненадіслана нотатка — за адресою людини, щоб не перейшла в чужу картку
  folds: new Map(),   // що людина розгорнула чи згорнула сама
  allInFolder: false, // у папці CRM: вибрано всю папку (або все, що знайшов пошук), а не лише сторінку
  folderTarget: "",   // куди додати вибраних: "" — нова папка, інакше id папки CRM
  folderName: "",
  check: null,       // { run, deep, providers } — перевірка адрес відкритої папки CRM
  checkError: "",
  provider: "",      // фільтр папки CRM за поштовим провайдером; "unchecked" — ще не перевірені
  providersOpen: false, // на телефоні розклад за провайдерами згорнуто під один рядок
  split: null,       // папка за провайдерами з CRM: [{ key, label, total, available, valid, tones }]
  splitTones: null   // точки перевірки для всієї папки (02.11), а не лише сторінки
});

export const leadsState = blankLeads();

// Бачене в цій вкладці: сторінки за адресою читання (папка, фільтр, пошук, зсув) і перевірка
// за папкою. Повторний вхід показує їх одразу, а свіже читання міняє рядки на місці.
const PAGES_KEPT = 24;
const pages = new Map();
const checks = new Map();

function keepPage(address, page) {
  pages.delete(address);
  pages.set(address, page);
  while (pages.size > PAGES_KEPT) pages.delete(pages.keys().next().value);
}

const providerWord = (key) => leadsState.check?.providers?.[key] || key;

const CHECK_STATE_WORD = { running: "іде", done: "завершено", stopped: "зупинено", failed: "не вдалася" };
let checkTimer = null;

onScreen("leads", { open: () => void openLeads(), fresh: () => freshLeads(), warm: () => ["/api/esp/leads/lists"] });

const isListView = () => leadsState.view !== EXCLUSIONS && leadsState.view !== PRIVACY;

// Де людина була минулого разу: папка, фільтр і сторінка. Пошук не лишається.
let placeRead = false;
let placeSaved = "";

function restorePlace() {
  if (placeRead) return;
  placeRead = true;
  const saved = recallScreen("leads")?.value;
  if (leadsState.view || typeof saved?.view !== "string") return;
  Object.assign(leadsState, { view: saved.view, viewName: String(saved.name || ""), provider: String(saved.provider || ""), offset: Math.max(0, Number(saved.offset) || 0) });
}

function rememberPlace() {
  const place = { view: leadsState.view, name: viewTitle(), provider: leadsState.provider, offset: leadsState.offset };
  const text = JSON.stringify(place);
  if (text === placeSaved) return;
  placeSaved = text;
  rememberScreen("leads", place);
}

// Увійшла інша людина: нічого з баченого попередньою не лишається.
onCacheReset(() => {
  window.clearTimeout(checkTimer);
  window.clearTimeout(recountTimer);
  Object.assign(leadsState, blankLeads());
  pages.clear();
  checks.clear();
  placeRead = false;
  placeSaved = "";
});

// Людину видалено на її прохання: у пам'яті вкладки її рядка теж не має бути.
onPersonErased(() => pages.clear());

async function openLeads() {
  if (!document.getElementById("leadsPage")) return;
  restorePlace();
  const place = leadsState.view;
  renderLeads();
  // Папка вже відома — її люди читаються поруч зі списками, а не після них.
  if (place) loadList();
  await loadMeta();
  // Nothing pasted yet: open on the first CRM folder that has people with an address.
  const firstCrm = (leadsState.meta?.crmFolders || []).find((row) => row.withEmail > 0);
  const first = !leadsState.view && !leadsState.meta?.lists.length && firstCrm;
  if (first) openView(`crm:${firstCrm.id}`);
  if (first || !place) loadList();
}

/** Люди відкритої папки й перевірка її адрес. */
function loadList() {
  if (!leadsState.card && isListView()) void loadPage();
  void loadCheck();
}

/** Збережена відповідь виявилась старою: свіже міняє рядки й цифри, вибір і прокрутка лишаються. */
function freshLeads() {
  if (!document.getElementById("leadsPage")) return;
  void loadMeta();
  if (!leadsState.card && isListView()) void loadPage();
  if (leadsState.view.startsWith("crm:") && leadsState.check?.run?.state !== "running") void loadSplit(leadsState.view.slice(4));
}

const readError = (error, fallback) => (error?.status === 403 ? "Лідів бачить команда з правом читати відповіді — його дає адміністратор." : error?.message || fallback);

const metaTurn = answerTurn();

async function loadMeta() {
  const mine = metaTurn.next();
  try {
    const meta = await api("/api/esp/leads/lists", { stale: true });
    if (!metaTurn.is(mine)) return;
    leadsState.meta = meta;
    // CRM не відповіла — папок у відповіді нема, але це не привід закривати відкриту.
    const known = (view) => [EXCLUSIONS, PRIVACY].includes(view) || meta.lists.some((row) => row.id === view) || (view.startsWith("crm:") && Boolean(meta.crmError)) || (meta.crmFolders || []).some((row) => `crm:${row.id}` === view);
    leadsState.metaError = "";
    if (leadsState.view && !known(leadsState.view)) {
      // Відкритої папки вже немає; картка людини, якщо її читають, лишається.
      const { card } = leadsState;
      openView("");
      leadsState.card = card;
      loadList();
    }
  } catch (error) {
    if (!metaTurn.is(mine)) return;
    leadsState.metaError = readError(error, "Списки не прочиталися.");
  }
  renderLeads();
  // Назва папки тепер точна — з нею сторінка відкриється й наступного разу.
  if (leadsState.meta && leadsState.view) rememberPlace();
  recountLater();
}

let recountTimer = null;

/** A company folder the server is still collecting shows «…»; its count comes in by itself (02.11). */
function recountLater() {
  window.clearTimeout(recountTimer);
  if (!(leadsState.meta?.crmFolders || []).some((row) => row.kind === "company" && row.withEmail == null)) return;
  recountTimer = window.setTimeout(() => {
    if (document.getElementById("view-leads")?.classList.contains("active")) void loadMeta();
  }, 5000);
}

async function loadCheck() {
  window.clearTimeout(checkTimer);
  if (!leadsState.view.startsWith("crm:")) { leadsState.check = null; return; }
  const folderId = leadsState.view.slice(4);
  let failed = false;
  try {
    const answer = await api(`/api/esp/leads/crm/check?folder=${encodeURIComponent(folderId)}`);
    if (leadsState.view !== `crm:${folderId}`) return;
    leadsState.check = { run: answer.run, deep: answer.deep, providers: answer.providers || {} };
    leadsState.checkError = "";
    checks.set(folderId, { ...checks.get(folderId), check: leadsState.check });
  } catch (error) {
    if (leadsState.view !== `crm:${folderId}`) return;
    failed = true;
    leadsState.checkError = error?.message || "Перевірка не прочиталася.";
  }
  // Панель папок і назва від перевірки не залежать — їх не чіпаємо.
  renderLeads(["tools", "check", "table"]);
  if (leadsState.check?.run?.state !== "running") void loadSplit(folderId);
  if (leadsState.check?.run?.state === "running") checkTimer = window.setTimeout(async () => {
    const wasRunning = leadsState.check?.run?.state === "running";
    await loadCheck();
    // Finished while the page was open: the dots on the page change too.
    if (wasRunning && leadsState.check?.run?.state !== "running" && !leadsState.card) void loadPage();
  }, failed ? 10_000 : 3000);
}

/** The folder by mail provider, from what the CRM holds — it stays after the check and after a restart (02.11). */
async function loadSplit(folderId) {
  try {
    const answer = await api(`/api/esp/leads/providers?folder=${encodeURIComponent(folderId)}`, { stale: true });
    if (leadsState.view !== `crm:${folderId}`) return;
    leadsState.split = answer.providers || [];
    leadsState.splitTones = answer.verification || null;
    checks.set(folderId, { ...checks.get(folderId), split: leadsState.split, splitTones: leadsState.splitTones });
    renderLeads(["tools", "check"]);
  } catch {
    // The split is extra: the page works without it, and gives its place back.
    if (leadsState.view !== `crm:${folderId}` || leadsState.split) return;
    leadsState.splitFailed = true;
    renderLeads(["check"]);
  }
}

const pageTurn = answerTurn();

/** Адреса читання відкритої сторінки; вона ж — ключ, за яким сторінка лишається в пам'яті. */
function pageAddress() {
  const params = new URLSearchParams({ offset: String(leadsState.offset) });
  if (leadsState.view.startsWith("crm:")) params.set("crm", leadsState.view.slice(4));
  else if (leadsState.view) params.set("list", leadsState.view);
  if (leadsState.q) params.set("q", leadsState.q);
  if (leadsState.provider && leadsState.view.startsWith("crm:")) params.set("provider", leadsState.provider);
  return `/api/esp/leads?${params}`;
}

async function loadPage() {
  const mine = pageTurn.next();
  const address = pageAddress();
  rememberPlace();
  try {
    const page = await api(address, { stale: true });
    // Папку, пошук чи сторінку вже змінили: ця відповідь — на попередній вибір.
    if (!pageTurn.is(mine)) return;
    leadsState.pageError = "";
    // Папка поменшала, і запам'ятованої сторінки в ній уже немає.
    if (!page.rows.length && page.total > 0 && leadsState.offset > 0) {
      leadsState.offset = 0;
      return loadPage();
    }
    // A company folder's people are being gathered on the server: ask again shortly.
    if (page.loading) {
      const view = leadsState.view;
      window.setTimeout(() => { if (leadsState.view === view && !leadsState.card) void loadPage(); }, 4000);
    }
    // Поки сервер збирає папку заново, рядки, які вже видно, лишаються.
    if (!page.loading || leadsState.pageAt !== address || !leadsState.page?.rows.length) {
      leadsState.page = page;
      leadsState.offset = page.offset;
      leadsState.pageAt = pageAddress();
      if (!page.loading) keepPage(leadsState.pageAt, page);
      // Вибраний, якого на сторінці вже немає, не має піти в кампанію непоміченим.
      const here = new Set(page.rows.map((row) => row.id));
      for (const id of [...leadsState.selected]) if (!here.has(id)) leadsState.selected.delete(id);
    }
  } catch (error) {
    if (!pageTurn.is(mine)) return;
    leadsState.pageError = readError(error, "Список не прочитався.");
  }
  rememberPlace();
  renderLeads();
}

/** Інша сторінка, фільтр чи пошук тієї самої папки: бачене — одразу, нове — щойно прийде. */
function turnTo(change) {
  Object.assign(leadsState, change, { allInFolder: false, pageError: "" });
  leadsState.selected.clear();
  const kept = pages.get(pageAddress());
  if (kept) Object.assign(leadsState, { page: kept, pageAt: pageAddress() });
  renderLeads();
  return loadPage();
}

/** Картка: одразу те, що є в рядку, а деталі, листи й LinkedIn — кожне, щойно прийде. */
async function openCard(email) {
  const before = leadsState.card?.email === email ? leadsState.card : null;
  const row = before?.row || leadsState.page?.rows.find((item) => item.email === email) || null;
  // Оновлення починає з того, що вже на екрані; відповіді попереднього читання — вже не наші.
  const card = leadsState.card = { data: null, events: null, linkedin: null, tab: "all", ...before, email, row, dataError: "", eventsError: "", linkedinError: "" };
  leadsState.notice = "";
  renderLeads();
  const part = async (path, take, fail) => {
    try {
      const answer = await api(path);
      if (leadsState.card !== card) return;
      take(answer);
    } catch (error) {
      if (leadsState.card !== card) return;
      fail(error);
    }
    renderLeads();
  };
  await Promise.all([
    part(`/api/esp/leads/card?email=${encodeURIComponent(email)}`, (data) => { card.data = data; }, (error) => {
      const text = error?.message || "Картка не відкрилась.";
      if (card.data || card.row) { card.dataError = text; return; }
      Object.assign(leadsState, { card: null, notice: text, error: text });
    }),
    part(`/api/esp/contacts/timeline?email=${encodeURIComponent(email)}`, (timeline) => { card.events = timeline.events || []; }, (error) => { card.eventsError = error?.message || "Листи не прочиталися."; }),
    // LinkedIn lives in the warm-up, keyed by the CRM contact with this address.
    part(`/api/warmup/history?email=${encodeURIComponent(email)}`, (linkedin) => { card.linkedin = linkedin; }, (error) => { card.linkedinError = error?.message || "LinkedIn-історія не прочиталась."; })
  ]);
}

/** Назад до списку: той самий рядок на тому самому місці екрана. */
function returnToSpot() {
  const spot = leadsState.spot;
  leadsState.spot = null;
  if (!spot) return;
  const wrap = document.querySelector("#leadsTable .leads-table-wrap");
  if (wrap) wrap.scrollLeft = spot.left;
  window.scrollTo(0, spot.top);
  [...document.querySelectorAll("#leadsTable [data-leads-open]")].find((node) => node.dataset.leadsOpen === spot.email)?.focus({ preventScroll: true });
}

// ── малювання ─────────────────────────────────────────────────────────────

const when = (value, options = { dateStyle: "medium", timeStyle: "short" }) => (value ? new Date(value).toLocaleString("uk-UA", options) : "");
const day = (value) => when(value, { day: "numeric", month: "short", year: "numeric" });

const againHtml = () => '<button type="button" class="text-button" data-leads-again><i data-lucide="refresh-cw"></i><span>Повторити</span></button>';

/** Атрибути <details>, що пам'ятає, як його лишила людина: перемальовування його не згортає. */
const foldAttrs = (key, open = false) => `data-key="${escapeAttr(key)}" data-leads-fold="${escapeAttr(key)}"${leadsState.folds.get(key) ?? open ? " open" : ""}`;

function sideHtml() {
  const meta = leadsState.meta;
  const item = (view, icon, text, count) => {
    const active = !leadsState.card && leadsState.view === view;
    return `<button type="button" class="${active ? "is-active" : ""}" data-key="view-${escapeAttr(view)}" data-leads-view="${escapeAttr(view)}" title="${escapeAttr(text)}"${active ? ' aria-current="page"' : ""}><i data-lucide="${icon}"></i><span>${escapeHtml(text)}</span>${count != null ? `<b>${count}</b>` : ""}</button>`;
  };
  const lists = (meta?.lists || []).map((list) => item(list.id, "folder", list.name, list.count)).join("");
  // The CRM's folders, each counted by the people in it who have an address.
  const crm = (meta?.crmFolders || []).filter((folder) => folder.kind !== "company").map((folder) => item(`crm:${folder.id}`, "folder-open", folder.name, folder.withEmail ?? "—")).join("");
  // Папки компаній CRM (21.10): люди — контакти компаній папки; лічильник — коли їх зібрано.
  const companies = (meta?.crmFolders || []).filter((folder) => folder.kind === "company").map((folder) => item(`crm:${folder.id}`, "building-2", folder.name, folder.withEmail ?? "…")).join("");
  // «Чорний список» — on top, not under forty folders (05.11).
  const waiting = leadsState.metaError ? "" : '<p class="leads-side-empty">Читаємо…</p>';
  return `
    ${leadsState.metaError ? `<div class="leads-again" role="alert"><p class="esp-notice is-bad">${escapeHtml(leadsState.metaError)}</p>${againHtml()}</div>` : ""}
    ${item(EXCLUSIONS, "ban", "Чорний список", meta ? meta.excluded ?? null : "—")}
    <div class="mail-side-sep"></div>
    <div class="mail-side-head"><span class="mail-side-title">Папки CRM</span></div>
    ${crm || (meta ? `<p class="leads-side-empty">${escapeHtml(meta.crmError || "У CRM немає папок.")}</p>` : waiting)}
    ${companies ? `<div class="mail-side-sep"></div><div class="mail-side-head"><span class="mail-side-title">Папки компаній CRM</span></div>${companies}` : ""}
    <div class="mail-side-sep"></div>
    <div class="mail-side-head">
      <span class="mail-side-title">Списки з вставки</span>
      <button type="button" class="icon-button" data-leads-create aria-label="Новий список" title="Новий список"><i data-lucide="folder-plus"></i></button>
    </div>
    ${leadsState.creating ? `<form class="leads-new-list" id="leadsNewList"><input name="name" placeholder="Назва списку" maxlength="80" required value="${escapeAttr(leadsState.newListName)}" /><button type="submit" class="primary-button">Створити</button></form>` : ""}
    ${lists || (meta ? '<p class="leads-side-empty">Списків ще немає — створіть перший.</p>' : waiting)}
    <div class="mail-side-sep"></div>
    ${item("", "users", "Усі зі списків", meta ? meta.total ?? null : "—")}
    ${item(PRIVACY, "shield-check", "Запит про дані", null)}`;
}

function chipsHtml(counts, scope = "") {
  if (!counts) return leadsState.page ? "" : '<div class="leads-chips is-waiting" aria-label="Верифікація адрес"><span class="leads-chip"><i class="leads-dot is-none"></i>—</span></div>';
  return `${scope === "page" ? '<span class="leads-crm-note">перевірка адрес на цій сторінці:</span>' : ""}<div class="leads-chips" aria-label="Верифікація адрес">${["valid", "risky", "invalid", "unknown", "none"].filter((tone) => counts[tone]).map((tone) => `<span class="leads-chip" data-tip="${escapeAttr(TONE_HINT[tone])}" aria-label="${escapeAttr(`${counts[tone]}: ${TONE_HINT[tone]}`)}" tabindex="0"><i class="leads-dot is-${tone}"></i>${counts[tone]}</span>`).join("")}</div>`;
}

function checkHtml(crmFolder) {
  const check = leadsState.check;
  const run = check?.run;
  const running = run?.state === "running";
  const n = (value) => Number(value || 0).toLocaleString("uk-UA");
  const button = running
    ? `<button type="button" class="text-button" data-leads-check-stop><i data-lucide="square"></i><span>Зупинити перевірку</span></button>`
    : `<button type="button" class="text-button" data-leads-check${crmFolder.withEmail ? "" : " disabled"}><i data-lucide="shield-check"></i><span>Перевірити адреси (${crmFolder.withEmail ?? "—"})</span></button>`;
  const providers = !running && leadsState.split
    ? leadsState.split.map((row) => [row.key, row.label, row.total])
    : Object.entries(run?.counts?.providers || {}).sort((left, right) => right[1] - left[1]).map(([key, count]) => [key, providerWord(key), count]);
  // На телефоні розклад згорнуто під цей один рядок: чипи займали весь перший екран.
  const chosen = providers.find(([key]) => key === leadsState.provider)?.[1];
  const fold = providers.length ? `<button type="button" class="text-button leads-providers-fold" data-leads-providers-fold aria-expanded="${leadsState.providersOpen}"><i data-lucide="${leadsState.providersOpen ? "chevron-up" : "chevron-down"}"></i><span>Провайдери: ${chosen ? escapeHtml(chosen) : providers.length}</span></button>` : "";
  const split = providers.length ? `<div class="leads-providers${leadsState.providersOpen ? " is-open" : ""}" aria-label="Пошти за провайдерами">${providers.map(([key, label, count]) => `<button type="button" class="leads-chip leads-provider-chip${leadsState.provider === key ? " is-on" : ""}" data-key="provider-${escapeAttr(key)}" data-leads-provider="${escapeAttr(key)}" title="Показати лише ці">${escapeHtml(label)} <b>${n(count)}</b></button>`).join("")}</div>` : "";
  const line = run ? (() => {
    const c = run.counts;
    const parts = [
      `<span class="leads-chip" title="${TONE_WORD.valid}"><i class="leads-dot is-valid"></i>${n(c.valid)}</span>`,
      `<span class="leads-chip" title="${TONE_WORD.invalid}"><i class="leads-dot is-invalid"></i>${n(c.invalid)}</span>`,
      `<span class="leads-chip" title="catch-all — сервер приймає будь-яку адресу"><i class="leads-dot is-risky"></i>${n(c.catch_all)}</span>`,
      `<span class="leads-chip" title="${TONE_WORD.unknown}"><i class="leads-dot is-unknown"></i>${n(c.unknown)}</span>`
    ].join("");
    const progress = `${n(run.done)} з ${run.total == null ? "…" : n(run.total)}`;
    const extra = [
      c.domainOk ? `домен приймає пошту: ${n(c.domainOk)} (скриньку не перевірено)` : "",
      c.free ? `особисті пошти (gmail.com тощо): ${n(c.free)}` : "",
      c.role ? `загальні адреси (info@, sales@…): ${n(c.role)}` : "",
      c.earlier ? `уже перевірені раніше: ${n(c.earlier)}` : "",
      c.failed ? `не записалось у CRM: ${n(c.failed)}` : "",
      run.credits != null ? `кредитів MillionVerifier лишилось: ${n(run.credits)}` : ""
    ].filter(Boolean).join(" · ");
    return `<div class="leads-check-line"><span>Перевірка ${CHECK_STATE_WORD[run.state] || run.state}: ${progress}</span><div class="leads-chips">${parts}</div>${extra ? `<small>${escapeHtml(extra)}</small>` : ""}${run.error ? `<small class="is-bad">${escapeHtml(run.error)}</small>` : ""}</div>`;
  })() : check ? "" : '<div class="leads-check-line"><span>Перевірка: —</span></div>';
  const failed = leadsState.checkError ? `<div class="leads-again" role="alert"><span class="esp-notice is-bad">${escapeHtml(leadsState.checkError)}</span>${againHtml()}</div>` : "";
  const about = !check ? "" : check.deep ? "Кожну адресу питаємо в її поштового сервера, чи є така скринька, — як MillionVerifier, листів не надсилаємо. Сервери, що відповідають «так» на будь-яку адресу, — жовті (catch-all); що не відповіли — сірі з обідком. По одному запиту на домен, тож велика папка перевіряється кілька годин." : "Перевіряється: формат адреси, опечатки в домені (gmial.com), одноразові пошти, чи існує домен і чи приймає пошту, хто провайдер пошти (Google, Microsoft, Zoho, Private Email, Amazon SES…), особиста чи загальна (info@) адреса. Чи існує сама скринька — не перевіряється: з нашого сервера поштові сервери не питаються.";
  const hint = `<details class="leads-check-hint" ${foldAttrs("check-about")}><summary>Що перевіряємо</summary>${about || "Читаємо…"}</details>`;
  return `${button}${fold}${hint}${line}${failed}${split}`;
}

function folderAddHtml(crmFolder, count) {
  const others = (leadsState.meta?.crmFolders || []).filter((row) => row.id !== crmFolder.id && row.kind !== "company");
  return `
    <form class="leads-send" id="leadsToFolder">
      <select name="folderId" aria-label="Папка CRM"${count ? "" : " disabled"}>
        <option value=""${leadsState.folderTarget ? "" : " selected"}>Нова папка…</option>
        ${others.map((row) => `<option value="${escapeAttr(row.id)}"${leadsState.folderTarget === row.id ? " selected" : ""}>${escapeHtml(row.name)}</option>`).join("")}
      </select>
      ${leadsState.folderTarget ? "" : `<input name="name" placeholder="Назва нової папки" maxlength="80" value="${escapeAttr(leadsState.folderName)}"${count ? "" : " disabled"} />`}
      <button type="submit" class="primary-button"${count && !leadsState.busy ? "" : " disabled"}><i data-lucide="folder-input"></i><span>${leadsState.busy ? "Додаю..." : `Додати в папку${count ? ` (${count.toLocaleString("uk-UA")})` : ""}`}</span></button>
    </form>`;
}

/** Відкрита папка CRM. Поки папки не прочитались — її назва з минулого разу й «—» замість чисел. */
function openFolder() {
  if (!leadsState.view.startsWith("crm:")) return null;
  const id = leadsState.view.slice(4);
  return (leadsState.meta?.crmFolders || []).find((row) => row.id === id)
    || { id, name: leadsState.page?.folder?.name || leadsState.viewName || "Папка CRM", kind: id.startsWith("c:") ? "company" : "", withEmail: null, contacts: null };
}

const openList = () => leadsState.meta?.lists.find((row) => row.id === leadsState.view) || null;

function viewTitle() {
  if (!leadsState.view) return leadsState.meta ? "Усі зі списків" : "Ліди";
  return (openFolder() || openList())?.name || leadsState.viewName || "Список";
}

const pickedRows = () => (leadsState.page?.rows || []).filter((row) => leadsState.selected.has(row.id));
const allPicked = () => Boolean(leadsState.page?.rows.length) && leadsState.page.rows.every((row) => leadsState.selected.has(row.id));
/** На екрані ще рядки попереднього вибору: новий читається або не прочитався. */
const pageIsOld = () => Boolean(leadsState.page) && leadsState.pageAt !== pageAddress();

function headHtml() {
  const list = openList();
  const crmFolder = openFolder();
  const page = leadsState.page;
  return `
    <div class="leads-head">
      ${leadsState.renaming && list
        ? `<form class="leads-rename" id="leadsRename"><input name="name" value="${escapeAttr(leadsState.renameText)}" maxlength="80" required /><button type="submit" class="primary-button">Зберегти</button><button type="button" class="text-button" data-leads-rename-cancel>Скасувати</button></form>`
        : `<h2>${escapeHtml(viewTitle())}</h2>${crmFolder ? `<span class="leads-crm-note">${crmFolder.kind === "company" ? `папка компаній CRM · контактів цих компаній з поштою ${page?.total ?? crmFolder.withEmail ?? "…"}` : `папка CRM · з поштою ${crmFolder.withEmail ?? "—"} із ${crmFolder.contacts ?? "—"} контактів`}</span>` : ""}${list ? `<button type="button" class="icon-button" data-leads-rename aria-label="Перейменувати" title="Перейменувати"><i data-lucide="pencil"></i></button><button type="button" class="icon-button" data-leads-delete aria-label="Видалити список" title="Видалити список"><i data-lucide="trash-2"></i></button>` : ""}`}
    </div>`;
}

function toolsHtml() {
  const list = openList();
  const crmFolder = openFolder();
  const page = leadsState.page;
  const picked = pickedRows();
  if (!crmFolder) {
    const campaigns = leadsState.meta?.campaigns || [];
    const ready = picked.length && campaigns.length;
    return `
    <div class="leads-toolbar">
      <button type="button" class="primary-button" data-leads-add${list ? "" : ' disabled title="Спершу виберіть або створіть список"'}><i data-lucide="user-plus"></i><span>Додати лідів</span></button>
      <form class="leads-send" id="leadsSend">
        <select name="campaignId" aria-label="Кампанія"${ready ? "" : " disabled"}>${campaigns.length ? campaigns.map((row) => `<option value="${escapeAttr(row.id)}"${leadsState.campaignId === row.id ? " selected" : ""}>${escapeHtml(row.name)}</option>`).join("") : `<option>${leadsState.meta ? "Кампаній немає" : "Кампанії —"}</option>`}</select>
        <button type="submit" class="text-button"${ready ? "" : " disabled"}><i data-lucide="send"></i><span>Надіслати в кампанію${picked.length ? ` (${picked.length})` : ""}</span></button>
      </form>
      ${list ? `<button type="button" class="text-button" data-leads-remove${picked.length ? "" : " disabled"}><i data-lucide="user-minus"></i><span>Прибрати зі списку</span></button>` : ""}
      ${chipsHtml(page?.verification, page?.verificationScope)}
    </div>`;
  }
  // Фільтр стоїть одразу; назви провайдерів приходять разом із перевіркою.
  const options = Object.entries(leadsState.check?.providers || {}).filter(([key]) => key !== "unknown");
  const provider = leadsState.provider;
  if (provider && !["unknown", "unchecked"].includes(provider) && !options.some(([key]) => key === provider)) options.push([provider, leadsState.split?.find((row) => row.key === provider)?.label || provider]);
  // The dots for the whole folder (or its provider), not this page's 50 (02.11); a search counts its page.
  const folderDots = !leadsState.q && leadsState.splitTones
    ? (provider ? leadsState.split?.find((row) => row.key === provider)?.tones : leadsState.splitTones) || null : null;
  return `
    <div class="leads-toolbar">
      <select id="leadsProvider" aria-label="Провайдер пошти">
        <option value="">Усі провайдери</option>
        ${options.map(([key, label]) => `<option value="${escapeAttr(key)}"${provider === key ? " selected" : ""}>${escapeHtml(label)}</option>`).join("")}
        <option value="unknown"${provider === "unknown" ? " selected" : ""}>Не визначено</option>
        <option value="unchecked"${provider === "unchecked" ? " selected" : ""}>Ще не перевірені</option>
      </select>
      ${folderAddHtml(crmFolder, leadsState.allInFolder ? page?.total || 0 : picked.length)}
      ${folderDots ? chipsHtml(folderDots) : chipsHtml(page?.verification, page?.verificationScope)}
    </div>`;
}

/** Рядок перевірки — у своєму сталому місці над таблицею. */
function checkPaneHtml() {
  const crmFolder = openFolder();
  // Списків ще нема чи зараз відкриється перша папка CRM: місце її перевірки стоїть одразу.
  const soon = !leadsState.view && (!leadsState.meta || (!leadsState.meta.lists.length && (leadsState.meta.crmFolders || []).some((row) => row.withEmail > 0)));
  if (!crmFolder) return soon ? '<div class="leads-toolbar leads-check is-waiting"></div>' : "";
  // Розклад за провайдерами рахується на сервері кілька секунд: його місце стоїть, доки він не прийде.
  const waiting = !leadsState.split && !leadsState.splitFailed && leadsState.check?.run?.state !== "running";
  return `<div class="leads-toolbar leads-check${waiting ? " is-waiting" : ""}">${checkHtml(crmFolder)}</div>`;
}

/** Вставка лідів і підсумок останньої дії. */
function sayHtml() {
  const list = openList();
  const adding = leadsState.adding && list ? `
    <form class="leads-add" id="leadsAdd" data-key="add-${escapeAttr(list.id)}">
      <label for="leadsAddText">Вставте рядки з таблиці — перший рядок може бути заголовком: <code>email, name, company, position, country, source, source_date, verification, verified_at</code></label>
      <textarea id="leadsAddText" name="text" rows="6" placeholder="email,name,company,country,source,source_date,verification,verified_at&#10;olena@northwind.co.uk,Olena Kovalenko,Northwind,UK,Apollo,2026-10-01,valid,2026-10-05">${escapeHtml(leadsState.addText)}</textarea>
      <div class="leads-add-bar"><button type="submit" class="primary-button"${leadsState.busy ? " disabled" : ""}><i data-lucide="plus"></i><span>${leadsState.busy ? "Додаю..." : `Додати в «${escapeHtml(list.name)}»`}</span></button><button type="button" class="text-button" data-leads-add-cancel>Скасувати</button></div>
    </form>` : "";
  const notice = leadsState.notice ? `<p class="esp-notice ${leadsState.error ? "is-bad" : ""}">${escapeHtml(leadsState.notice)}</p>` : "";
  return adding + notice;
}

function tableHtml() {
  const meta = leadsState.meta;
  const list = openList();
  const crmFolder = openFolder();
  const page = leadsState.page;
  const rows = page?.rows || [];
  const allChecked = allPicked();
  const old = pageIsOld();
  const from = page?.total ? page.offset + 1 : 0;
  const to = (page?.offset || 0) + rows.length;
  // «Вибрати всіх у папці» — у тому ж рядку, що пошук і сторінки (02.11: «ці 2 рядки можна обєднати в один»).
  // Під рядками попереднього фільтра її нема: «усі» означало б уже інших людей.
  const more = crmFolder && allChecked && !old && page.total > rows.length
    ? `<div class="leads-select-all">${leadsState.allInFolder
      ? `Вибрано всіх ${page.total.toLocaleString("uk-UA")}${leadsState.q ? " знайдених" : ""} · <button type="button" class="text-button" data-leads-all-folder="0">Лише цю сторінку</button>`
      : `Вибрано ${rows.length} · <button type="button" class="text-button" data-leads-all-folder="1">Вибрати всіх ${page.total.toLocaleString("uk-UA")}${leadsState.q ? " знайдених" : " у папці"}</button>`}</div>` : "";
  const bar = `
    <div class="mail-list-bar">
      <input type="checkbox" id="leadsAll" aria-label="Вибрати всіх на сторінці"${allChecked ? " checked" : ""}${rows.length ? "" : " disabled"} />
      <label class="mail-search leads-search"><i data-lucide="search"></i><input type="search" id="leadsSearch" placeholder="Ім'я, адреса, компанія, країна, джерело" value="${escapeAttr(leadsState.typedQ)}" autocomplete="off" /></label>
      ${more}
      <div class="mail-pager">
        <span>${page && !page.loading ? `${from}–${to} з ${page.total ?? 0}` : "—"}</span>
        <button type="button" class="icon-button" data-leads-page="-1" aria-label="Попередня сторінка"${page?.offset > 0 ? "" : " disabled"}><i data-lucide="chevron-left"></i></button>
        <button type="button" class="icon-button" data-leads-page="1" aria-label="Наступна сторінка"${page && to < page.total ? "" : " disabled"}><i data-lucide="chevron-right"></i></button>
      </div>
    </div>`;
  const failed = leadsState.pageError ? `<div class="leads-again" role="alert"><p class="esp-notice is-bad">${escapeHtml(rows.length ? `${leadsState.pageError.replace(/[.\s]+$/, "")}. Нижче — ${old ? "попередній список" : "те, що прочиталося раніше"}.` : leadsState.pageError)}</p>${againHtml()}</div>` : "";
  const empty = failed && !rows.length ? ""
    : !page ? '<div class="empty-state" data-screen-pending>Читаємо список...</div>'
    : page.loading ? '<div class="empty-state">Збираю контакти компаній цієї папки — до хвилини, сторінка оновиться сама.</div>'
    : !rows.length ? `<div class="empty-state">${leadsState.q ? "Нікого не знайдено." : leadsState.provider ? "З таким провайдером у папці нікого немає." : crmFolder ? "У цій папці CRM немає людей з поштою." : list ? "У списку нікого немає — «Додати лідів»." : meta?.lists.length ? "Лідів ще немає." : "Виберіть папку CRM ліворуч — або створіть список і вставте лідів."}</div>` : "";
  const table = rows.length ? `
    <div class="table-wrap leads-table-wrap"${old ? ' aria-busy="true"' : ""}><table class="leads-table">
      <thead><tr><th></th><th>Лід (${page.total})</th><th>Адреса</th><th>Провайдер</th><th>Країна</th><th>Джерело</th><th>Кампанії</th><th>Додано</th></tr></thead>
      <tbody>${rows.map((row) => `
        <tr data-key="${escapeAttr(row.id)}" class="${leadsState.selected.has(row.id) ? "is-picked" : ""}">
          <td><input type="checkbox" data-leads-pick="${escapeAttr(row.id)}" aria-label="Вибрати ${escapeAttr(row.name || row.email)}"${leadsState.selected.has(row.id) ? " checked" : ""} /></td>
          <td class="leads-who"><button type="button" class="leads-name" data-leads-open="${escapeAttr(row.email)}">${escapeHtml(row.name || row.email.split("@")[0])}</button><small>${escapeHtml([row.company, row.position].filter(Boolean).join(" · "))}</small></td>
          <td class="leads-email"><i class="leads-dot is-${row.tone}" title="${escapeAttr(TONE_HINT[row.tone])}${row.verifiedAt ? ` Перевірено ${escapeAttr(String(row.verifiedAt).slice(0, 10))}.` : ""}"></i>${escapeHtml(row.email).replace("@", "<wbr>@")}${row.excluded ? ` <span class="pill tone-warn" title="${escapeAttr(row.excluded.note || "")}">виключено</span>` : ""}</td>
          <td class="leads-provider">${row.provider ? `<span class="pill tone-muted">${escapeHtml(providerWord(row.provider))}</span>` : "—"}${row.free ? '<small>особиста</small>' : ""}${row.role ? '<small>загальна</small>' : ""}${row.suggestion ? `<small title="Опечатка в домені">мабуть, ${escapeHtml(row.suggestion)}</small>` : ""}</td>
          <td>${escapeHtml(row.country || "—")}</td>
          <td>${escapeHtml(row.crmId ? "CRM" : row.source || "—")}${row.sourceDate ? `<small>${escapeHtml(row.sourceDate)}</small>` : ""}</td>
          <td>${row.campaigns.length ? `<div class="leads-campaigns">${row.campaigns.map((item) => `<span class="pill ${ENROLL_TONE[item.status] || "tone-muted"}" title="${escapeAttr(item.name)}: ${escapeAttr(ENROLL_WORD[item.status] || item.status)}">${escapeHtml(item.name)}</span>`).join("")}</div>` : "—"}</td>
          <td class="leads-date">${escapeHtml(day(row.addedAt))}</td>
        </tr>`).join("")}</tbody>
    </table></div>` : "";
  return `<div class="mail-main">${bar}${failed}${empty}${table}</div>`;
}

function timelineItem(event, card) {
  const data = event.data || {};
  const lead = card.data?.lead || card.row || {};
  const name = lead.name || card.email;
  const campaigns = new Map((card.data?.campaigns || []).map((row) => [row.id, row.name]));
  const campaign = data.campaignId ? campaigns.get(data.campaignId) || "" : "";
  const meta = (text) => `<div class="leads-event-meta">${escapeHtml(when(event.at))}${text ? ` · ${text}` : ""}</div>`;
  const body = (text) => (text ? `<details class="leads-event-body" ${foldAttrs(`letter ${card.email} ${event.seq ?? event.at}`, event.type === "message.replied")}><summary>${escapeHtml(String(text).split("\n")[0].slice(0, 120))}</summary><pre>${escapeHtml(text)}</pre></details>` : "");
  if (event.type === "message.sending") {
    return { kind: "email", icon: "mail", html: `<div class="leads-event-card">
      <p><strong>${escapeHtml(data.from || "")}</strong> надіслав лист: <strong>${escapeHtml(data.subject || "")}</strong></p>
      ${meta(`Від: ${escapeHtml(data.from || "")} → Кому: ${escapeHtml(card.email)}`)}
      ${data.redacted ? '<p class="esp-subtle">Текст прибрано: людину знеособлено за строком зберігання.</p>' : body(data.text)}
      ${campaign || data.step != null ? `<div class="leads-event-foot">${campaign ? `Кампанія: <b>${escapeHtml(campaign)}</b>` : ""}${data.step != null ? ` · лист ${Number(data.step) + 1}` : ""}${event.failed ? ' · <span class="pill tone-warn">не пішов</span>' : ""}</div>` : ""}
    </div>` };
  }
  if (event.type === "message.replied") {
    return { kind: "email", icon: "mail-check", html: `<div class="leads-event-card is-in">
      <p><strong>${escapeHtml(name)}</strong> відповів(ла)${data.subject ? `: <strong>${escapeHtml(data.subject)}</strong>` : ""} ${data.label ? `<span class="pill ${LABEL_TONE[data.label] || "tone-muted"}">${escapeHtml(LABEL_WORD[data.label] || data.label)}</span>` : ""}</p>
      ${meta(`Від: ${escapeHtml(card.email)} → Кому: ${escapeHtml(data.sender || "")}`)}
      ${data.redacted ? '<p class="esp-subtle">Текст прибрано: людину знеособлено за строком зберігання.</p>' : body(data.text)}
    </div>` };
  }
  if (event.type === "contact.note") {
    return { kind: "note", icon: "sticky-note", html: `<div class="leads-event-card is-note"><pre>${escapeHtml(data.text || "")}</pre>${meta(escapeHtml(event.actor || ""))}</div>` };
  }
  const line = {
    "message.autoreplied": `Автовідповідь${data.returnDate ? ` — повернеться ${escapeHtml(data.returnDate)}` : ""}: крок перенесено`,
    "message.bounced": `Лист не доставлено — код ${escapeHtml(data.code || "?")}`,
    "contact.unsubscribed": "Відписалась(вся) — більше не пишемо",
    "contact.skipped": `Лист не пішов: ${escapeHtml(data.label || data.reason || "перевірка перед відправкою")}`,
    "message.failed": `Помилка відправки: ${escapeHtml(String(data.error || "").slice(0, 160))}`
  }[event.type];
  if (!line) return null;
  return { kind: event.type === "message.bounced" || event.type === "message.autoreplied" ? "email" : "other", icon: event.type === "message.bounced" ? "mail-x" : "circle-dot", html: `<div class="leads-event-line"><p>${line}</p>${meta(escapeHtml(event.actor && event.actor !== "system" ? event.actor : ""))}</div>` };
}

function linkedinItem(entry, card) {
  const name = card.data?.lead?.name || card.row?.name || card.email;
  const meta = (text) => `<div class="leads-event-meta">${escapeHtml(when(entry.at))}${text ? ` · ${text}` : ""}</div>`;
  if (entry.kind === "invite") {
    const by = entry.meta?.by === "agent" ? "надіслав агент" : entry.meta?.by ? "надіслано вручну" : "";
    return { kind: "linkedin", icon: entry.event === "invite.accepted" ? "user-check" : "user-plus", at: entry.at, html: `<div class="leads-event-line is-linkedin">
      <p><span class="pill tone-done">LinkedIn</span> ${escapeHtml(HISTORY_EVENT_LABEL[entry.event] || entry.event)}</p>
      ${entry.meta?.note ? `<pre>${escapeHtml(entry.meta.note)}</pre>` : ""}
      ${meta(escapeHtml([entry.accountLabel ? `з акаунта ${entry.accountLabel}` : "", by, entry.meta?.outcome].filter(Boolean).join(" · ")))}
    </div>` };
  }
  const mine = entry.direction === "out";
  return { kind: "linkedin", icon: mine ? "message-square" : "message-square-reply", at: entry.at, html: `<div class="leads-event-card is-linkedin${mine ? "" : " is-in"}">
    <p><span class="pill tone-done">LinkedIn</span> <strong>${mine ? escapeHtml(entry.accountLabel || "Ми") : escapeHtml(name)}</strong> ${mine ? "написав(ла)" : "відповів(ла)"}</p>
    ${meta(escapeHtml([entry.accountLabel ? `${mine ? "з" : "на"} ${entry.accountLabel}` : "", entry.truncated ? "обрізано" : "", entry.matchedBy === "name_or_slug" ? "збіг за ім'ям" : ""].filter(Boolean).join(" · ")))}
    ${entry.body ? `<pre>${escapeHtml(entry.body)}</pre>` : ""}
  </div>` };
}

function linkedinLine({ linkedin, linkedinError }) {
  if (!linkedin) return linkedinError ? escapeHtml(linkedinError) : "—";
  if (linkedin.notInCrm) return "у CRM немає контакту з цією адресою";
  const invite = linkedin.invite;
  if (!invite) return linkedin.entries?.length ? "є листування" : "не писали";
  return escapeHtml([`запрошення ${INVITE_WORD[invite.status] || invite.status}`, invite.sentAt ? `надіслано ${day(invite.sentAt)}` : ""].filter(Boolean).join(", "));
}

function cardHtml() {
  const card = leadsState.card;
  const { email } = card;
  // Доки деталі читаються — те, що вже було в рядку таблиці.
  const { lead, lists, campaigns, excluded } = card.data || { lead: card.row || {}, lists: null, campaigns: card.row?.campaigns || null, excluded: card.row?.excluded || null };
  const failed = new Set((card.events || []).filter((event) => event.type === "message.failed").map((event) => event.data?.sendingSeq));
  const items = [
    ...(card.events || [])
      .filter((event) => event.type !== "message.sent")
      .map((event) => {
        const item = timelineItem(event.type === "message.sending" ? { ...event, failed: failed.has(event.seq) } : event, card);
        return item ? { ...item, at: event.at, key: `mail ${event.seq ?? `${event.type} ${event.at}`}` } : null;
      }),
    ...(card.linkedin?.entries || []).map((entry) => ({ ...linkedinItem(entry, card), key: `linkedin ${entry.id ?? `${entry.kind} ${entry.event || entry.direction || ""} ${entry.at}`}` }))
  ].filter(Boolean).sort((left, right) => String(right.at || "").localeCompare(String(left.at || "")));
  // Поки частина історії читається, її лічильник — «—», а не 0.
  const ready = { all: card.events && card.linkedin, email: card.events, linkedin: card.linkedin, note: card.events };
  const count = (kind) => (ready[kind] ? String(kind === "all" ? items.length : items.filter((item) => item.kind === kind).length) : "—");
  const shown = card.tab === "all" ? items : items.filter((item) => item.kind === card.tab);
  const parts = [["linkedin", card.linkedin, card.linkedinError, "LinkedIn"], ["email", card.events, card.eventsError, "листи й нотатки"]]
    .filter(([kind]) => card.tab === "all" || kind === (card.tab === "linkedin" ? "linkedin" : "email"));
  const waiting = parts.filter(([, got, error]) => !got && !error).map(([, , , name]) => name);
  const broken = [...new Set([card.dataError, ...parts.map(([, , error]) => error)].filter(Boolean))];
  const state = `${broken.length ? `<div class="leads-again" role="alert"><p class="esp-notice is-bad">${escapeHtml(broken.join(" "))}</p><button type="button" class="text-button" data-leads-reload><i data-lucide="refresh-cw"></i><span>Повторити</span></button></div>` : ""}${waiting.length ? `<p class="esp-subtle leads-card-waiting">Читаємо ${waiting.join(" та ")}…</p>` : ""}`;
  const detail = (label, value) => `<div class="leads-detail"><span>${label}</span><b>${value || "—"}</b></div>`;
  return `
    <div class="mail-list-bar leads-card-bar">
      <button type="button" class="text-button" data-leads-back><i data-lucide="arrow-left"></i><span>До списку</span></button>
    </div>
    <div class="leads-card" data-key="card-${escapeAttr(email)}">
      <aside class="leads-card-side">
        <h2>${escapeHtml(lead.name || email)}</h2>
        <p class="leads-card-sub">${escapeHtml([lead.position, lead.company].filter(Boolean).join(" · "))}</p>
        ${excluded ? `<p class="mail-banner"><i data-lucide="ban"></i><span>У виключеннях назавжди: ${escapeHtml(excluded.category)}${excluded.note ? ` — ${escapeHtml(excluded.note)}` : ""}. Листів не буде.</span></p>` : ""}
        <div class="leads-details">
          ${detail("Email", `<i class="leads-dot is-${escapeAttr(lead.verification ? (lead.verification === "valid" ? "valid" : lead.verification === "invalid" ? "invalid" : "risky") : "none")}"></i>${escapeHtml(email)}`)}
          ${detail("Верифікація", escapeHtml([VERIFICATION_WORD[lead.verification] || lead.verification, lead.verifiedAt ? String(lead.verifiedAt).slice(0, 10) : ""].filter(Boolean).join(", ")))}
          ${detail("Компанія", escapeHtml(lead.company || ""))}
          ${detail("Посада", escapeHtml(lead.position || ""))}
          ${detail("Країна", escapeHtml(lead.country || ""))}
          ${detail("Часовий пояс", escapeHtml(lead.timezone || ""))}
          ${detail("Джерело", escapeHtml([lead.source, lead.sourceDate].filter(Boolean).join(", ")))}
          ${detail("Списки", (lists || []).map((row) => `<span class="pill tone-muted">${escapeHtml(row.name)}</span>`).join(" "))}
          ${detail("LinkedIn", linkedinLine(card))}
        </div>
        <h3 class="leads-card-title">Кампанії</h3>
        ${!campaigns ? '<p class="esp-subtle">—</p>' : campaigns.length ? campaigns.map((row) => `<div class="leads-detail"><span>${escapeHtml(row.name)}</span><b><span class="pill ${ENROLL_TONE[row.status] || "tone-muted"}">${escapeHtml(ENROLL_WORD[row.status] || row.status)}</span> лист ${Number(row.step || 0) + 1}${card.data ? ` · з ${escapeHtml(row.sender || "")}` : ""}</b></div>`).join("") : '<p class="esp-subtle">Ще в жодній кампанії.</p>'}
        <button type="button" class="text-button" data-leads-privacy="${escapeAttr(email)}"><i data-lucide="shield-check"></i><span>Дані людини: файл або видалення</span></button>
      </aside>
      <section class="leads-card-main">
        <form class="leads-note" id="leadsNote" data-email="${escapeAttr(email)}">
          <textarea name="text" rows="2" placeholder="Нотатка про людину: дзвінок, домовленість, що врахувати">${escapeHtml(leadsState.notes.get(email) || "")}</textarea>
          <button type="submit" class="primary-button"><i data-lucide="sticky-note"></i><span>Додати нотатку</span></button>
        </form>
        <div class="leads-tabs">
          ${segmentedHtml([["all", "Усе"], ["email", "Листи"], ["linkedin", "LinkedIn"], ["note", "Нотатки"]].map(([key, text]) => [key, text, count(key)]), card.tab, "data-leads-tab", { tabs: true, label: "Що показати" })}
          <button type="button" class="icon-button" data-leads-reload aria-label="Оновити" title="Оновити"><i data-lucide="refresh-cw"></i></button>
        </div>
        ${state}
        ${leadsState.notice ? `<p class="esp-notice ${leadsState.error ? "is-bad" : ""}">${escapeHtml(leadsState.notice)}</p>` : ""}
        ${shown.length ? `<ol class="leads-timeline">${shown.map((item) => `<li class="is-${item.kind}" data-key="${escapeAttr(item.key)}"><span class="leads-timeline-icon"><i data-lucide="${item.icon}"></i></span>${item.html}</li>`).join("")}</ol>` : !ready[card.tab] ? "" : `<div class="empty-state">${card.tab === "note" ? "Нотаток ще немає." : card.tab === "linkedin" ? (card.linkedin?.notInCrm ? "У LinkedIn нічого: у CRM немає контакту з цією адресою, тож прогрів цієї людини не знає." : "У LinkedIn цій людині ще не писали.") : "Листів цій людині ще не було."}</div>`}
      </section>
    </div>`;
}

// Кожна частина екрана — свій сталий контейнер: відповідь міняє лише те, чого вона стосується.
const PARTS = { head: ["leadsHead", headHtml], tools: ["leadsTools", toolsHtml], check: ["leadsCheck", checkPaneHtml], say: ["leadsSay", sayHtml], table: ["leadsTable", tableHtml] };

export function renderLeads(parts = ["side", ...Object.keys(PARTS)]) {
  const side = document.getElementById("leadsSide");
  const main = document.getElementById("leadsMain");
  const exclusions = document.getElementById("leadsExclusions");
  const privacyPane = document.getElementById("leadsPrivacy");
  if (!side || !main || !exclusions || !privacyPane) return;
  if (!document.getElementById("leadsList")) main.innerHTML = `<div id="leadsList">${Object.values(PARTS).map(([id]) => `<div id="${id}"></div>`).join("")}</div><div id="leadsCard" hidden></div>`;
  if (parts.includes("side")) patchHtml(side, sideHtml());
  const pane = leadsState.card ? "card" : leadsState.view === EXCLUSIONS ? EXCLUSIONS : leadsState.view === PRIVACY ? PRIVACY : "list";
  exclusions.hidden = pane !== EXCLUSIONS;
  privacyPane.hidden = pane !== PRIVACY;
  main.hidden = pane === EXCLUSIONS || pane === PRIVACY;
  // Список під карткою не зникає, а ховається: назад — на той самий рядок.
  document.getElementById("leadsList").hidden = pane !== "list";
  document.getElementById("leadsCard").hidden = pane !== "card";
  if (pane === "card") patchHtml(document.getElementById("leadsCard"), cardHtml());
  if (pane === "list") for (const [part, [id, html]] of Object.entries(PARTS)) if (parts.includes(part)) patchHtml(document.getElementById(id), html());
  refreshIcons(document.getElementById("leadsPage"));
}

// ── дії ───────────────────────────────────────────────────────────────────

async function act(work) {
  leadsState.busy = true;
  renderLeads();
  try {
    leadsState.notice = (await work()) || "";
    leadsState.error = "";
  } catch (error) {
    leadsState.error = error?.status === 403 ? "На це потрібне право «Запускати кампанії» — його дає адміністратор." : error?.message || "Не вдалося.";
    leadsState.notice = leadsState.error;
  } finally {
    leadsState.busy = false;
  }
  renderLeads();
}

/** Стан іншої папки: бачене раніше — одразу, решта порожня, щоб чужі рядки не стояли під новою назвою. */
function openView(view) {
  Object.assign(leadsState, { view, viewName: "", card: null, spot: null, offset: 0, adding: false, renaming: false, notice: "", error: "", page: null, pageAt: "", pageError: "", allInFolder: false, check: null, checkError: "", provider: "", split: null, splitFailed: false, splitTones: null });
  leadsState.selected.clear();
  if (view.startsWith("crm:")) Object.assign(leadsState, checks.get(view.slice(4)));
  const kept = pages.get(pageAddress());
  if (kept) Object.assign(leadsState, { page: kept, pageAt: pageAddress() });
}

function showView(view) {
  openView(view);
  rememberPlace();
  renderLeads();
  loadList();
}

/** «Повторити»: перечитати те, що не прочиталося; показане лишається. */
function readAgain() {
  if (leadsState.metaError) void loadMeta();
  if (leadsState.pageError) void loadPage();
  if (leadsState.checkError) void loadCheck();
  Object.assign(leadsState, { metaError: "", pageError: "", checkError: "" });
  renderLeads();
}

const root = () => document.getElementById("leadsPage");

root()?.addEventListener("click", async (event) => {
  const target = event.target;
  const view = target.closest("[data-leads-view]");
  if (view) return showView(view.dataset.leadsView);
  if (target.closest("[data-leads-create]")) {
    Object.assign(leadsState, { creating: !leadsState.creating, newListName: "" });
    renderLeads();
    document.querySelector("#leadsNewList input")?.focus();
    return;
  }
  if (target.closest("[data-leads-again]")) return readAgain();
  if (target.closest("[data-leads-providers-fold]")) { leadsState.providersOpen = !leadsState.providersOpen; return renderLeads(["check"]); }
  if (target.closest("[data-leads-add]")) { leadsState.adding = true; renderLeads(); document.getElementById("leadsAddText")?.focus(); return; }
  if (target.closest("[data-leads-add-cancel]")) { leadsState.adding = false; return renderLeads(); }
  if (target.closest("[data-leads-rename]")) {
    Object.assign(leadsState, { renaming: true, renameText: openList()?.name || "" });
    renderLeads();
    document.querySelector("#leadsRename input")?.focus();
    return;
  }
  if (target.closest("[data-leads-rename-cancel]")) { leadsState.renaming = false; return renderLeads(); }
  if (target.closest("[data-leads-delete]")) {
    const list = leadsState.meta?.lists.find((row) => row.id === leadsState.view);
    if (!list || !window.confirm(`Видалити список «${list.name}» і ${list.count} людей у ньому? У кампаніях вони лишаться.`)) return;
    return act(async () => {
      const { removed } = await api("/api/esp/leads/lists/delete", { method: "POST", body: JSON.stringify({ id: list.id }) });
      openView("");
      pages.clear();
      leadsState.page = null;
      await loadMeta();
      await loadPage();
      return `Список «${list.name}» видалено разом із ${removed} людьми.`;
    });
  }
  if (target.closest("[data-leads-remove]")) {
    const ids = [...leadsState.selected];
    return act(async () => {
      const { removed } = await api("/api/esp/leads/remove", { method: "POST", body: JSON.stringify({ ids }) });
      leadsState.selected.clear();
      pages.clear();
      await loadMeta();
      await loadPage();
      return `Прибрано зі списку: ${removed}.`;
    });
  }
  const page = target.closest("[data-leads-page]")?.dataset.leadsPage;
  if (page) {
    return turnTo({ offset: Math.max(0, leadsState.offset + Number(page) * (leadsState.page?.limit || 50)) });
  }
  const providerChip = target.closest("[data-leads-provider]")?.dataset.leadsProvider;
  if (providerChip) return turnTo({ provider: leadsState.provider === providerChip ? "" : providerChip, offset: 0 });
  const allFolder = target.closest("[data-leads-all-folder]")?.dataset.leadsAllFolder;
  if (allFolder) { leadsState.allInFolder = allFolder === "1"; return renderLeads(); }
  if (target.closest("[data-leads-check]") || target.closest("[data-leads-check-stop]")) {
    const stop = Boolean(target.closest("[data-leads-check-stop]"));
    const folderId = leadsState.view.slice(4);
    return act(async () => {
      await api("/api/esp/leads/crm/check", { method: "POST", body: JSON.stringify({ folderId, stop }) });
      await loadCheck();
      return stop ? "Перевірку зупинено — що встигла, записано в CRM. Наступний запуск продовжить з того місця." : "";
    });
  }
  const open = target.closest("[data-leads-open]")?.dataset.leadsOpen;
  if (open) {
    leadsState.spot = { email: open, top: window.scrollY, left: target.closest(".leads-table-wrap")?.scrollLeft || 0 };
    void openCard(open);
    window.scrollTo(0, 0);
    return;
  }
  if (target.closest("[data-leads-back]")) {
    Object.assign(leadsState, { card: null, notice: "", error: "" });
    renderLeads();
    returnToSpot();
    return loadPage();
  }
  const tab = target.closest("[data-leads-tab]")?.dataset.leadsTab;
  if (tab && leadsState.card) { leadsState.card.tab = tab; return renderLeads(); }
  if (target.closest("[data-leads-reload]") && leadsState.card) return openCard(leadsState.card.email);
  const privacy = target.closest("[data-leads-privacy]")?.dataset.leadsPrivacy;
  if (privacy) {
    showView(PRIVACY);
    return showPrivacyFor(privacy);
  }
});

root()?.addEventListener("change", (event) => {
  const target = event.target;
  if (target.id === "leadsAll") {
    for (const row of leadsState.page?.rows || []) target.checked ? leadsState.selected.add(row.id) : leadsState.selected.delete(row.id);
    if (!target.checked) leadsState.allInFolder = false;
    return renderLeads();
  }
  if (target.name === "folderId" && target.closest("#leadsToFolder")) { leadsState.folderTarget = target.value; return renderLeads(); }
  if (target.id === "leadsProvider") return void turnTo({ provider: target.value, offset: 0 });
  if (target.name === "campaignId" && target.closest("#leadsSend")) { leadsState.campaignId = target.value; return; }
  const pick = target.dataset?.leadsPick;
  if (pick) {
    leadsState.allInFolder = false;
    target.checked ? leadsState.selected.add(pick) : leadsState.selected.delete(pick);
    renderLeads();
  }
});

// `toggle` не спливає — слухаємо на шляху вниз.
root()?.addEventListener("toggle", (event) => {
  const key = event.target.dataset?.leadsFold;
  if (key) leadsState.folds.set(key, event.target.open);
}, true);

let searchTimer = null;
root()?.addEventListener("input", (event) => {
  if (event.target.id === "leadsAddText") { leadsState.addText = event.target.value; return; }
  if (event.target.name === "name" && event.target.closest("#leadsToFolder")) { leadsState.folderName = event.target.value; return; }
  if (event.target.name === "name" && event.target.closest("#leadsNewList")) { leadsState.newListName = event.target.value; return; }
  if (event.target.name === "name" && event.target.closest("#leadsRename")) { leadsState.renameText = event.target.value; return; }
  if (event.target.name === "text" && event.target.closest("#leadsNote")) { leadsState.notes.set(event.target.form.dataset.email, event.target.value); return; }
  if (event.target.id !== "leadsSearch") return;
  window.clearTimeout(searchTimer);
  leadsState.typedQ = event.target.value;
  searchTimer = window.setTimeout(() => {
    const q = leadsState.typedQ.trim();
    if (q !== leadsState.q) void turnTo({ q, offset: 0 });
  }, 300);
});

root()?.addEventListener("submit", async (event) => {
  const form = event.target;
  if (!["leadsNewList", "leadsRename", "leadsAdd", "leadsSend", "leadsNote", "leadsToFolder"].includes(form.id)) return;
  event.preventDefault();
  const values = Object.fromEntries(new FormData(form).entries());
  if (form.id === "leadsToFolder") {
    const fromFolderId = leadsState.view.slice(4);
    const all = leadsState.allInFolder;
    const ids = [...leadsState.selected];
    const name = String(values.name || "").trim();
    if (!values.folderId && !name) { leadsState.notice = "Дайте новій папці назву або виберіть наявну."; return renderLeads(); }
    return act(async () => {
      const result = await api("/api/esp/leads/crm/folder", { method: "POST", body: JSON.stringify({ fromFolderId, all, q: leadsState.q, provider: leadsState.provider, ids, folderId: values.folderId || "", name }) });
      leadsState.selected.clear();
      Object.assign(leadsState, { allInFolder: false, folderName: "", folderTarget: result.folder.id });
      await loadMeta();
      renderLeads();
      return `У папку CRM «${result.folder.name}» додано: ${result.added.toLocaleString("uk-UA")}. У «${leadsState.meta?.crmFolders?.find((row) => row.id === fromFolderId)?.name || "попередній папці"}» вони теж лишились. Папка — ліворуч; там можна запустити перевірку адрес.`;
    });
  }
  if (form.id === "leadsNewList") {
    return act(async () => {
      const { list } = await api("/api/esp/leads/lists", { method: "POST", body: JSON.stringify({ name: values.name }) });
      openView(list.id);
      Object.assign(leadsState, { creating: false, newListName: "", viewName: list.name, adding: true });
      await loadMeta();
      await loadPage();
      return `Список «${list.name}» створено — додайте в нього лідів.`;
    });
  }
  if (form.id === "leadsRename") {
    return act(async () => {
      await api("/api/esp/leads/lists/rename", { method: "POST", body: JSON.stringify({ id: leadsState.view, name: values.name }) });
      leadsState.renaming = false;
      await loadMeta();
      return "";
    });
  }
  if (form.id === "leadsAdd") {
    return act(async () => {
      const result = await api("/api/esp/leads/add", { method: "POST", body: JSON.stringify({ listId: leadsState.view, text: values.text }) });
      Object.assign(leadsState, { adding: false, addText: "" });
      await loadMeta();
      await loadPage();
      return `Додано: ${result.added}${result.updated ? `, доповнено: ${result.updated}` : ""}${result.rejected.length ? `; рядків без адреси: ${result.rejected.length} (рядки ${result.rejected.map((row) => row.line).join(", ")})` : ""}.`;
    });
  }
  if (form.id === "leadsSend") {
    const ids = [...leadsState.selected];
    const name = leadsState.meta?.campaigns.find((row) => row.id === values.campaignId)?.name || "";
    return act(async () => {
      const result = await api("/api/esp/leads/to-campaign", { method: "POST", body: JSON.stringify({ ids, campaignId: values.campaignId }) });
      leadsState.selected.clear();
      await loadPage();
      const skipped = result.skipped.map((row) => `${row.email} — ${CAMPAIGN_SKIP[row.reason] ? CAMPAIGN_SKIP[row.reason](row) : result.labels[row.email] || row.reason}`);
      return `У «${name}» додано: ${result.added}.${skipped.length ? ` Не додано: ${skipped.join("; ")}.` : ""}${result.waiting.length ? ` Чекають даних (не підуть, доки їх не доповнять): ${result.waiting.map((row) => `${row.email} — ${row.label}`).join("; ")}.` : ""}`;
    });
  }
  if (form.id === "leadsNote") {
    const email = form.dataset.email;
    if (!email || !String(values.text || "").trim()) return;
    try {
      await api("/api/esp/leads/note", { method: "POST", body: JSON.stringify({ email, text: values.text }) });
    } catch (error) {
      leadsState.notice = error?.status === 403 ? "Нотатки пише той, хто має право відповідати на листи." : error?.message || "Нотатка не збереглась.";
      leadsState.error = leadsState.notice;
      return renderLeads();
    }
    // Дописане, поки нотатка зберігалась, лишається в полі.
    if ((leadsState.notes.get(email) ?? values.text) === values.text) {
      leadsState.notes.delete(email);
      form.elements.text.value = "";
    }
    // Поки нотатка писалась, могли відкрити іншу людину: її картку не чіпаємо.
    if (leadsState.card?.email !== email) return;
    leadsState.card.tab = "note";
    leadsState.error = "";
    await openCard(email);
  }
});
