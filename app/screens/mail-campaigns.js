// «Кампанії» — холодна пошта як окрема сторінка (ESP-UI 1–3, власник 12.10):
// список кампаній зі створенням (скріни Snov 04, 03), конструктор у чотири
// кроки Послідовність → Одержувачі → Параметри відправки → Перевірка (05) і
// редактор листа (08). Структура — як у Snov, вигляд — Outbound, а де Snov
// розходиться з чеклістом ESP, правий чекліст: немає відкриттів, кліків, HTML,
// пікселів і переписаних посилань — лише простий текст.
//
// Усе на готовому бекенді ESP: /api/esp/campaigns, /templates, /preview,
// /limits, /alerts, /halt. Звідси лист нікому не йде: відправку веде
// ланцюжок на сервері, і лише після приймання ESP 11.

import { recallRead, rememberRead } from "../cache.js";
import { answerTurn, api, authState, escapeAttr, escapeHtml, onScreen, patchHtml, refreshIcons } from "../core.js";
import { openAddMailbox } from "./mail-accounts.js";

onScreen("campaigns", { open: () => void openCampaignsPage(), fresh: () => void takeFresh(), warm: () => ["/api/esp/campaigns", "/api/esp/halt", "/api/esp/templates", "/api/esp/limits", "/api/esp/alerts"] });

const STATE_LABEL = { draft: "Чернетка", running: "Працює", paused: "Пауза", done: "Завершена" };
const STATE_TONE = { draft: "tone-muted", running: "tone-live", paused: "tone-warn", done: "tone-muted" };
const FOLDERS = [["all", "Усі кампанії", "folder"], ["draft", "Чернетки", "file-pen"], ["running", "Працюють", "play"], ["paused", "На паузі", "pause"], ["done", "Завершені", "flag"], ["archived", "Архів", "archive"]];
const STEPS = [["sequence", "Послідовність"], ["recipients", "Одержувачі"], ["sending", "Параметри відправки"], ["review", "Перевірка"]];
const PERSON_STATE = { active: "у ланцюжку", done: "отримав усі", stopped: "зупинено", uncertain: "невідомо, чи пішов", paused: "пауза" };
const STOP_REASON = {
  replied: "відповів", bounced: "bounce", unsubscribed: "відписався", campaign_done: "кампанію завершено", company_replied: "відповів колега з компанії",
  unknown_timezone: "невідомий часовий пояс", empty_variable: "порожня змінна", us_address_missing: "немає адреси для США",
  no_answer_from_provider: "Gmail не відповів — перевір «Надіслані»",
  foreign_address: "пошта чужа — не збігається ні з ім'ям, ні з компанією",
  domain_refused: "компанія відхиляє наші листи (5.7.x)",
  domain_guess_bounced: "у компанії вже відбилась вгадана адреса",
  another_person: "адреса іншої людини, не підтверджена"
};
const SKIP_REASON = {
  not_due: "ще не день", sender_daily_limit: "ліміт пошти", domain_daily_limit: "ліміт домену", outside_window: "поза вікном одержувача",
  weekend: "вихідний", holiday: "свято в країні одержувача", too_soon: "інтервал між листами", sender_unavailable: "пошта не надсилає",
  sender_paused: "пошта на паузі", already_sent: "уже надіслано", provider_refused: "Gmail відмовив", company_daily_limit: "2 нових з компанії на день"
};
// Пояс відправки кампанії (таск 956d368f): порожньо, тоді як усі, за Europe/Berlin. Угорі
// часті, далі всі пояси IANA за регіонами (Марко 17.11: «щоб ми мали можливість вибирати будь яку»).
const COMMON_ZONES = [["", "Європа (Берлін), як усі"], ["Europe/London", "Велика Британія (Лондон)"], ["America/New_York", "США, схід (Нью-Йорк)"], ["America/Chicago", "США, центр (Чикаго)"], ["America/Denver", "США, гори (Денвер)"], ["America/Los_Angeles", "США, захід (Лос-Анджелес)"], ["Europe/Kyiv", "Україна (Київ)"], ["Europe/Warsaw", "Польща (Варшава)"], ["Asia/Dubai", "ОАЕ (Дубай)"], ["Asia/Singapore", "Сінгапур"], ["Australia/Sydney", "Австралія (Сідней)"]];
const ZONE_REGIONS = { Europe: "Європа", America: "Америка", Asia: "Азія", Africa: "Африка", Australia: "Австралія", Pacific: "Тихий океан", Atlantic: "Атлантика", Indian: "Індійський океан", Antarctica: "Антарктида", Arctic: "Арктика", Etc: "Інше" };
let allZonesCache = null;
function allZones() {
  if (allZonesCache) return allZonesCache;
  let zones = [];
  try { zones = Intl.supportedValuesOf("timeZone"); } catch { zones = []; }
  allZonesCache = zones.filter((zone) => zone.includes("/")).sort();
  return allZonesCache;
}
/** «UTC+05:30» для пояса зараз: зсув влітку й узимку різний, тож показуємо поточний. Рахується раз на день. */
const zoneOffsets = new Map();
function zoneOffset(zone) {
  const key = `${new Date().toDateString()}|${zone}`;
  if (!zoneOffsets.has(key)) zoneOffsets.set(key, readZoneOffset(zone));
  return zoneOffsets.get(key);
}
function readZoneOffset(zone) {
  try {
    const part = new Intl.DateTimeFormat("en-US", { timeZone: zone, timeZoneName: "longOffset" }).formatToParts(new Date()).find((item) => item.type === "timeZoneName")?.value || "";
    return part.replace("GMT", "UTC") === "UTC" ? "UTC+00:00" : part.replace("GMT", "UTC");
  } catch { return ""; }
}
const zoneCity = (zone) => zone.split("/").slice(1).join(" / ").replace(/_/g, " ");
const zoneLabel = (zone) => COMMON_ZONES.find(([value]) => value === (zone || ""))?.[1] || (zone ? `${zoneCity(zone)} (${zone.split("/")[0]})` : "");
function zoneOptionsHtml(selected = "") {
  const option = (value, label) => `<option value="${escapeAttr(value)}" ${selected === value ? "selected" : ""}>${escapeHtml(label)}</option>`;
  const common = COMMON_ZONES.map(([value, label]) => option(value, value ? `${label} · ${zoneOffset(value)}` : label)).join("");
  const byRegion = new Map();
  for (const zone of allZones()) {
    const region = zone.split("/")[0];
    byRegion.set(region, [...(byRegion.get(region) || []), zone]);
  }
  // Пояс, якого браузер не знає (старий псевдонім), усе одно видно вибраним.
  const known = new Set(allZones());
  const extra = selected && !known.has(selected) && !COMMON_ZONES.some(([value]) => value === selected) ? option(selected, selected) : "";
  const groups = [...byRegion].map(([region, zones]) => `<optgroup label="${escapeAttr(ZONE_REGIONS[region] || region)}">${zones.map((zone) => option(zone, `${zoneCity(zone)} · ${zoneOffset(zone)}`)).join("")}</optgroup>`).join("");
  // Частий пояс стоїть і в «Часті», і в своєму регіоні: вибраним позначаємо лише перший.
  const html = `<optgroup label="Часті">${common}</optgroup>${extra}${groups}`;
  const first = html.indexOf(" selected>");
  return first < 0 ? html : html.slice(0, first + 9) + html.slice(first + 9).replaceAll(" selected>", ">");
}
const SPIN_MODES = [["all", "Усім", "кожен отримує свої варіанти речень і тем"], ["half", "A/B — половині", "половина бачить базовий текст: видно, чи варіанти кращі"], ["off", "Нікому", "завжди перший варіант"]];
const SKIP_CHOOSER_KEY = "outbound.campaigns.skipChooser";
const MAX_LETTERS = 6;

const page = {
  // Що вже прочитано: про непрочитане екран каже «—» чи «читаю», а не «нема».
  known: { campaigns: false, halt: false, templates: false, limits: false }, error: "", denied: false, peopleError: "", wrote: false, freshMissed: false, notice: "", noticeTone: "",
  campaigns: [], templates: [], variables: [], signature: null, limits: null, halt: null, sequenceOn: false, alerts: [], alertIndex: 0,
  folder: "all", search: "", selected: new Set(), menuFor: null,
  // Кампанії, розгорнуті до своїх пошт-відправників (таск 5283abdd).
  expanded: new Set(),
  // Конструктор: відкрита кампанія і крок.
  // wantedId — кампанія з посилання: збережений список міг її ще не знати.
  openId: null, wantedId: null, step: "sequence", peopleOf: new Map(), peopleResult: null, plan: null, previews: {}, previewKey: "", previewLead: "", previewing: false, sampleEmail: "",
  // Набране й не збережене — за id кампанії: фонова відповідь його не стирає, в іншу кампанію воно не потрапляє.
  drafts: new Map(),
  chooser: null, editor: null, busy: 0,
  // «Одержувачі» з папки «Лідів» за провайдерами пошти (02.11): папки, обрана, її розбивка, вписані кількості.
  pick: { folders: null, foldersAsked: false, foldersError: "", folder: "", providers: null, loading: false, error: "", quotas: {}, split: new Set() },
  // Фільтр пошт за тегом у «Параметрах відправки»; null — ще не обрано (тоді «Розсилка», якщо така є).
  senderTag: null
};

const byId = (id) => page.campaigns.find((campaign) => campaign.id === id) || null;
const current = () => byId(page.openId);
const libraryTemplates = () => page.templates.filter((template) => !template.campaignId);
const templateOf = (id) => page.templates.find((template) => template.id === id) || null;
const percent = (part, whole) => (whole ? Math.round((part / whole) * 100) : 0);
const when = (iso) => (iso ? new Date(iso).toLocaleString("uk-UA", { dateStyle: "short", timeStyle: "short" }) : "");
/** Люди відкритої кампанії — і лише її. */
const people = () => page.peopleOf.get(page.openId) || [];
const peopleLoaded = () => page.peopleOf.has(page.openId);
/** Чи ланцюжок уже почався. Поки одержувачі читаються, каже список кампаній (надіслано): рядки стоять одразу. */
const started = () => (peopleLoaded() ? people().some((person) => person.step > 0) : current()?.sent > 0);
const rootEl = () => document.getElementById("mailCampaignsRoot");
const turn = answerTurn();
const peopleTurn = answerTurn();
const previewTurn = answerTurn();
const pickTurn = answerTurn();

// ── незбережене ─────────────────────────────────────────────────────────────

function draftOf(id) {
  if (!page.drafts.has(id)) page.drafts.set(id, { name: null, sending: null, signature: null, delays: {}, peopleText: "" });
  return page.drafts.get(id);
}

const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);
const SIGNATURE_FIELDS = ["name", "title", "company", "site", "usPostalAddress"];

/** Параметри відправки, як їх показує форма: пошт поза реєстром у ній нема. */
function savedSending(campaign) {
  const listed = new Set((page.limits?.senders || []).map((sender) => sender.email));
  return { senders: campaign.senders.filter((email) => listed.has(email)).sort(), spinMode: campaign.spinMode || "all", zone: campaign.zone || "" };
}

function sendingOf(form, campaign) {
  const data = new FormData(form);
  return { senders: data.getAll("sender").sort(), spinMode: data.get("spinMode") || campaign.spinMode || "all", zone: data.get("zone") ?? (campaign.zone || "") };
}

const signatureFrom = (values) => Object.fromEntries(SIGNATURE_FIELDS.map((field) => [field, String(values?.[field] || "")]));

/** Поле форми змінилось — форма вся йде в чернетку, а повернута до збереженого — ні. */
function keepForm(input) {
  const form = input.closest?.("[data-mc-form]");
  const campaign = current();
  if (!form || !campaign || campaign.state === "done") return;
  const draft = draftOf(campaign.id);
  const before = unsaved().length;
  if (form.dataset.mcForm === "sending" && page.limits) {
    const now = sendingOf(form, campaign);
    draft.sending = same(now, savedSending(campaign)) ? null : now;
  }
  if (form.dataset.mcForm === "campaign-signature") {
    const now = signatureFrom(Object.fromEntries(new FormData(form).entries()));
    draft.signature = same(now, signatureFrom(campaign.signature)) ? null : now;
  }
  // «Є незбережені зміни» з'являється й зникає одразу.
  if (unsaved().length !== before) drawSoon();
}

/** Тема наступного листа — тема першого, тож її тут не набирають. */
const editorText = (editor) => ({ name: editor.library ? editor.name : "", subject: editor.followUp ? "" : editor.subject, body: editor.body });
const editorDirty = () => Boolean(page.editor) && !same(editorText(page.editor), page.editor.saved);

function unsaved() {
  const draft = page.openId ? page.drafts.get(page.openId) : null;
  return [editorDirty() && "текст листа", draft?.sending && "параметри відправки", draft?.signature && "підпис кампанії"].filter(Boolean);
}

/** Перш ніж піти від незбереженого — питання; «Скасувати» лишає все, як є. */
function mayLeave() {
  const what = unsaved();
  if (!what.length) return true;
  if (!window.confirm(`Не збережено: ${what.join(", ")}. Піти без збереження?`)) return false;
  page.editor = null;
  if (page.openId) Object.assign(draftOf(page.openId), { sending: null, signature: null });
  return true;
}

function closeEditor() {
  if (editorDirty() && !window.confirm("Текст листа не збережено. Закрити без збереження?")) return;
  page.editor = null;
  renderCampaignsPage();
}

// ── дані ────────────────────────────────────────────────────────────────────

async function openCampaignsPage() {
  readRoute();
  renderCampaignsPage();
  await loadCampaignsPage();
}

/** Свіжа відповідь прийшла за збереженою: міняються рядки й цифри, вибір і набране лишаються. */
async function takeFresh() {
  // Дія, що саме йде, сама перечитає все після себе.
  if (page.busy) { page.freshMissed = true; return; }
  if (page.pick.folders && page.step === "recipients" && current()) void loadPickFolders();
  await loadCampaignsPage();
}

const TAKE = {
  campaigns(answer) {
    page.campaigns = answer.campaigns || [];
    if (page.openId && !current()) {
      // Кампанії вже нема. Незбережений текст листа лишається відкритим — його можна забрати в шаблони.
      if (page.editor && !page.editor.library) {
        if (editorDirty()) Object.assign(page.editor, { notice: "Цю кампанію видалено. Текст можна зберегти як шаблон.", tone: "is-bad" });
        else page.editor = null;
      }
      page.openId = null;
    } else if (!page.openId && page.wantedId && byId(page.wantedId)) {
      page.openId = page.wantedId;
      void loadPeople();
    }
    if (page.openId) page.wantedId = null;
  },
  halt(answer) {
    page.halt = answer.halt;
    page.sequenceOn = Boolean(answer.sequenceOn);
    page.liveSend = Boolean(answer.liveSend);
  },
  templates(answer) {
    page.templates = answer.templates || [];
    page.variables = answer.variables || [];
    page.signature = answer.signature || null;
  },
  limits(answer) { page.limits = answer; },
  // A mailbox's pause is shown on «Прогрів пошт» only (owner 05.11).
  alerts(answer) { page.alerts = (answer.alerts || []).filter((alert) => alert.kind !== "pause_sender"); }
};

/** Кожна відповідь лягає на своє місце, щойно прийшла; помилка показаного не стирає. */
export async function loadCampaignsPage() {
  if (!rootEl()) return;
  const mine = turn.next();
  // Після запису — лише з сервера: читання, почате до нього, показало б стан, якого вже нема.
  const how = { stale: !page.wrote };
  const reads = {
    campaigns: api("/api/esp/campaigns", how),
    halt: api("/api/esp/halt", how),
    templates: api("/api/esp/templates", how),
    limits: api("/api/esp/limits", how),
    alerts: api("/api/esp/alerts", how)
  };
  const peopleRead = loadPeople();
  let failed = false;
  await Promise.all(Object.entries(reads).map(async ([name, reading]) => {
    try {
      const answer = await reading;
      if (!turn.is(mine)) return;
      if (!how.stale) rememberRead(`/api/esp/${name}`, answer);
      TAKE[name](answer);
      page.known[name] = true;
      if (name === "campaigns") page.denied = false;
    } catch (error) {
      if (!turn.is(mine) || name === "alerts") return;
      failed = true;
      page.error = error.message || "Не прочиталось.";
      if (name === "campaigns" && error.status === 403) {
        page.error = "Кампанії веде адміністратор або той, кому він дав право «Запускати кампанії».";
        page.denied = true;
        page.campaigns = [];
        page.known.campaigns = false;
        page.peopleOf.clear();
      }
    }
    drawSoon();
  }));
  if (turn.is(mine) && !failed && page.error) { page.error = ""; drawSoon(); }
  await peopleRead;
}

async function loadPeople() {
  const id = page.openId;
  if (!id) return;
  const mine = peopleTurn.next();
  try {
    const answer = await api(`/api/esp/campaigns/people?id=${encodeURIComponent(id)}`);
    if (!peopleTurn.is(mine)) return;
    page.peopleOf.set(id, answer.people || []);
    page.peopleError = "";
  } catch (error) {
    if (!peopleTurn.is(mine)) return;
    page.peopleError = error.message || "Одержувачі не прочитались.";
  }
  drawSoon();
}

let drawTimer = null;
/** Кілька відповідей поспіль — одне малювання. */
function drawSoon() {
  drawTimer ??= window.setTimeout(renderCampaignsPage, 0);
}

/** Адреса сторінки: #campaigns — список, #campaigns/<id>/<крок> — конструктор. Посилання можна дати людині. */
function readRoute() {
  const [view, id, step] = window.location.hash.replace(/^#/, "").split("/");
  if (view !== "campaigns") return;
  const at = STEPS.some(([key]) => key === step) ? step : "sequence";
  if ((id || null) === page.openId && (!id || at === page.step)) return;
  if (!mayLeave()) return writeRoute();
  if ((id || null) !== page.openId) enter(id || null, at);
  else page.step = at;
}

function writeRoute() {
  // Дія могла закінчитись, коли людина вже на іншому екрані: адреса там не наша.
  if (!rootEl()?.offsetParent) return;
  const hash = page.openId ? `#campaigns/${page.openId}/${page.step}` : "#campaigns";
  if (window.location.hash !== hash) window.history.replaceState(null, "", hash);
}

/** Інша кампанія на екрані (або список): усе, що належало попередній, лишається за нею. */
function enter(id, step = "sequence") {
  if (page.openId) draftOf(page.openId).name = null;
  Object.assign(page, { openId: id, wantedId: id, step, menuFor: null, editor: null, notice: "", peopleError: "", peopleResult: null, plan: null, previews: {}, previewKey: "", previewLead: "", previewing: false, sampleEmail: "" });
  peopleTurn.next();
  previewTurn.next();
  pickTurn.next();
  Object.assign(page.pick, { folder: "", providers: null, loading: false, error: "", quotas: {}, split: new Set() });
}

function goStep(step) {
  if (step === page.step) return;
  if (!mayLeave()) return;
  page.step = step;
  page.notice = "";
  writeRoute();
  renderCampaignsPage();
}

async function act(work, { success = "", reload = true } = {}) {
  const about = page.openId;
  const name = byId(about)?.name;
  page.busy += 1;
  if (reload) { page.wrote = true; turn.next(); }
  renderCampaignsPage();
  let text = success;
  let tone = "is-ok";
  try {
    await work();
  } catch (error) {
    text = error.message || "Не вдалося.";
    tone = "is-bad";
  } finally {
    page.busy -= 1;
  }
  // Людина вже в іншій кампанії: підсумок каже, про яку він.
  page.notice = text && about && page.openId !== about ? `«${name}»: ${text}` : text;
  page.noticeTone = tone;
  renderCampaignsPage();
  if (!reload && !page.freshMissed) return;
  page.freshMissed = false;
  await loadCampaignsPage();
}

/** Запис у названу кампанію — ту, що була на екрані, коли натиснули, а не ту, що на ньому тепер. */
async function saveCampaign(id, patch) {
  const answer = await api("/api/esp/campaigns", { method: "PATCH", body: JSON.stringify({ id, ...patch }) });
  turn.next();
  const campaign = byId(id);
  if (campaign) for (const key of Object.keys(patch)) campaign[key] = answer?.campaign && key in answer.campaign ? answer.campaign[key] : patch[key];
  return answer;
}

/** Зміни ланцюжка йдуть одна за одною: кожна рахується від збереженої перед нею. */
let stepsLine = Promise.resolve();
function saveSteps(id, change) {
  const write = () => {
    const campaign = byId(id);
    if (!campaign) throw new Error("Цієї кампанії вже нема.");
    return saveCampaign(id, { steps: change(campaign.steps) });
  };
  stepsLine = stepsLine.then(write, write);
  return stepsLine;
}

// ── список (скрін 04) ────────────────────────────────────────────────────────

/** Не прочиталось: що видно — те лишається, поруч причина й «Повторити». */
function errorHtml() {
  const text = page.error || page.peopleError;
  if (!text) return "";
  return `<div class="mc-banner is-bad" role="alert" data-key="banner-error"><i data-lucide="triangle-alert"></i>
    <div><strong>${page.known.campaigns ? "Не все оновилось — нижче прочитане раніше." : "Кампанії не прочитались."}</strong> ${escapeHtml(text)}</div>
    <button type="button" data-mc="retry"><i data-lucide="refresh-cw"></i><span>Повторити</span></button></div>`;
}

function bannersHtml() {
  const out = [];
  if (page.halt?.on) {
    out.push(`<div class="mc-banner is-bad" role="alert" data-key="banner-halt"><i data-lucide="octagon-x"></i>
      <div><strong>«Стоп усе» увімкнено — жоден лист не йде.</strong> ${escapeHtml(page.halt.reason || "")} · ${escapeHtml(page.halt.by || "")} · ${escapeHtml(when(page.halt.at))}</div>
      <button class="primary-button" type="button" data-mc="halt-off">Відновити відправку</button></div>`);
  }
  if (page.known.halt && !page.sequenceOn) {
    out.push(`<div class="mc-banner" data-key="banner-sequence"><i data-lucide="info"></i><div>Відправку на цьому сервері вимкнено (ESP_SEQUENCE): кампанії будуються й перевіряються, листи не йдуть — до приймання ESP 11.</div></div>`);
  }
  if (page.alerts.length) {
    const index = Math.min(page.alertIndex, page.alerts.length - 1);
    const alert = page.alerts[index];
    const fix = alert.kind === "pause_sender" ? "зняти паузу пошти — у «Налаштуваннях пошти», коли причину усунуто"
      : alert.kind === "pause_domain" ? "зняти паузу домену — у «Налаштуваннях пошти»" : alert.kind === "alert" ? "нічого не зупинено — перевірте" : "запустити знову — у списку, коли джерело перевірено";
    out.push(`<div class="mc-banner is-warn" role="alert" data-key="banner-alert"><i data-lucide="triangle-alert"></i>
      <div><strong>${escapeHtml(alert.title)}</strong> ${escapeHtml(alert.reason || "")} <span class="mc-subtle">${escapeHtml(when(alert.at))} · ${escapeHtml(fix)}</span></div>
      ${page.alerts.length > 1 ? `<div class="mc-pager"><button type="button" class="icon-button" data-mc="alert-prev" aria-label="Попередня"><i data-lucide="chevron-left"></i></button><span>${index + 1} з ${page.alerts.length}</span><button type="button" class="icon-button" data-mc="alert-next" aria-label="Наступна"><i data-lucide="chevron-right"></i></button></div>` : ""}
    </div>`);
  }
  return out.join("");
}

function visibleCampaigns() {
  const needle = page.search.trim().toLowerCase();
  return page.campaigns
    // Archived campaigns live in their own folder and nowhere else.
    .filter((campaign) => (page.folder === "archived" ? campaign.archived : !campaign.archived))
    .filter((campaign) => page.folder === "all" || page.folder === "templates" || page.folder === "archived" || campaign.state === page.folder)
    .filter((campaign) => !needle || campaign.name.toLowerCase().includes(needle))
    .sort((left, right) => String(right.createdAt || "").localeCompare(String(left.createdAt || "")));
}

function foldersHtml() {
  const count = (key) => (!page.known.campaigns ? "—" : key === "archived"
    ? page.campaigns.filter((campaign) => campaign.archived).length
    : page.campaigns.filter((campaign) => !campaign.archived && (key === "all" || campaign.state === key)).length);
  return `<nav class="mc-folders" aria-label="Папки кампаній">
    <div class="mc-folders-title">Папки</div>
    ${FOLDERS.map(([key, label, icon]) => `<button type="button" class="mc-folder ${page.folder === key ? "is-active" : ""}" data-mc-folder="${key}">
      <i data-lucide="${icon}"></i><span>${label}</span><b>${count(key)}</b></button>`).join("")}
    <div class="mc-folders-sep"></div>
    <button type="button" class="mc-folder ${page.folder === "templates" ? "is-active" : ""}" data-mc-folder="templates"><i data-lucide="file-text"></i><span>Шаблони листів</span><b>${page.known.templates ? libraryTemplates().length : "—"}</b></button>
  </nav>`;
}

/** What «Відповіді» is made of, on hover (owner 03.11): the relevant answers and the auto-replies. */
function repliesTip(kinds) {
  if (!kinds) return "";
  const relevant = kinds.positive + kinds.neutral + kinds.negative + kinds.referral + kinds.unlabelled;
  return `Релевантні відповіді: ${relevant}\nАвтовідповіді: ${kinds.auto}`;
}

/** The hover over «Одержувачів»: how many had the 1st letter, the 2nd and so on (05.11). */
function peopleTip(campaign) {
  const lines = (campaign.byStep || []).map((count, index) => `${index + 1}-й лист отримали: ${count}`);
  if (campaign.waiting != null) lines.push(`Чекають першого листа: ${campaign.waiting}`);
  if (campaign.byStatus?.done) lines.push(`Пройшли весь ланцюжок: ${campaign.byStatus.done}`);
  if (campaign.byStatus?.stopped) lines.push(`Вийшли з кампанії: ${campaign.byStatus.stopped}`);
  return lines.join("\n");
}

function campaignRowHtml(campaign) {
  const done = (campaign.byStatus?.done || 0) + (campaign.byStatus?.stopped || 0);
  const progress = percent(done, campaign.people);
  const menuOpen = page.menuFor === campaign.id;
  const stat = (value, base) => `<b>${value}</b>${base ? `<small>${percent(value, base)}%</small>` : ""}`;
  return `<tr class="mc-campaign-row" data-key="${escapeAttr(campaign.id)}">
    <td class="mc-check"><input type="checkbox" data-mc-select="${escapeAttr(campaign.id)}" ${page.selected.has(campaign.id) ? "checked" : ""} aria-label="Вибрати ${escapeAttr(campaign.name)}" /></td>
    <td class="mc-campaign-cell">
      <div class="mc-campaign-title">
        <button type="button" class="mc-link" data-mc-open="${escapeAttr(campaign.id)}">${escapeHtml(campaign.name)}</button>
        <button type="button" class="mc-expand ${page.expanded.has(campaign.id) ? "is-open" : ""}" data-mc-expand="${escapeAttr(campaign.id)}" aria-expanded="${page.expanded.has(campaign.id)}" title="${page.expanded.has(campaign.id) ? "Згорнути пошти" : "Показати пошти кампанії"}" aria-label="Пошти кампанії ${escapeAttr(campaign.name)}"><i data-lucide="chevron-down"></i><span>${(campaign.bySender || []).length}</span></button>
      </div>
      <div class="mc-meta">
        <span class="mc-tip-target" data-mc-tip="${escapeAttr(peopleTip(campaign))}"><i data-lucide="users"></i>Одержувачів: ${campaign.people}</span>${campaign.people ? `<span class="mc-progress" title="Пройшли ланцюжок: ${done} з ${campaign.people}"><span style="width:${progress}%"></span></span>` : ""}
        <span><i data-lucide="mail"></i>${campaign.steps.length} ${campaign.steps.length === 1 ? "лист" : campaign.steps.length < 5 ? "листи" : "листів"}${campaign.spinMode === "half" ? " · A/B" : ""}</span>
        ${campaign.zone ? `<span title="Пояс відправки"><i data-lucide="clock"></i>${escapeHtml(zoneLabel(campaign.zone))}</span>` : ""}
        <span><i data-lucide="at-sign"></i>${campaign.senders.length ? escapeHtml(campaign.senders.join(", ")) : "пошти не обрано"}</span>
        <span><i data-lucide="calendar"></i>${escapeHtml(when(campaign.createdAt))}</span>
      </div>
    </td>
    <td class="mc-state-cell"><span class="pill ${STATE_TONE[campaign.state]}">${STATE_LABEL[campaign.state]}</span></td>
    <td class="mc-num" data-label="Надіслано">${stat(campaign.sent)}</td>
    <td class="mc-num" data-label="Відповіді"><span class="mc-tip-target" data-mc-tip="${escapeAttr(repliesTip(campaign.replyKinds))}">${stat(campaign.replied, campaign.sent)}</span></td>
    <td class="mc-num" data-label="Bounce">${stat(campaign.bounced, campaign.sent)}</td>
    <td class="mc-num" data-label="Відписки">${stat(campaign.unsubscribed, campaign.sent)}</td>
    <td class="mc-row-menu">
      <button type="button" class="icon-button" data-mc-menu="${escapeAttr(campaign.id)}" aria-label="Дії" aria-expanded="${menuOpen}"><i data-lucide="more-vertical"></i></button>
      ${menuOpen ? `<div class="mc-menu" role="menu">
        <button type="button" role="menuitem" data-mc-open="${escapeAttr(campaign.id)}"><i data-lucide="pencil"></i>Відкрити</button>
        ${campaign.state === "running" ? `<button type="button" role="menuitem" data-mc-state="paused" data-id="${escapeAttr(campaign.id)}"><i data-lucide="pause"></i>Пауза</button>` : ""}
        ${campaign.state === "paused" ? `<button type="button" role="menuitem" data-mc-state="running" data-id="${escapeAttr(campaign.id)}"><i data-lucide="play"></i>Продовжити</button>` : ""}
        <button type="button" role="menuitem" data-mc-copy="${escapeAttr(campaign.id)}"><i data-lucide="copy"></i>Дублювати</button>
        ${campaign.state !== "done" && campaign.state !== "draft" ? `<button type="button" role="menuitem" data-mc-state="done" data-id="${escapeAttr(campaign.id)}"><i data-lucide="flag"></i>Завершити</button>` : ""}
        ${campaign.archived
          ? `<button type="button" role="menuitem" data-mc-archive="0" data-id="${escapeAttr(campaign.id)}"><i data-lucide="archive-restore"></i>Повернути з архіву</button>`
          : campaign.state === "running"
            ? '<button type="button" role="menuitem" disabled title="Працююча кампанія — спершу пауза або завершення"><i data-lucide="archive"></i>Архівувати — спершу пауза</button>'
            : `<button type="button" role="menuitem" data-mc-archive="1" data-id="${escapeAttr(campaign.id)}"><i data-lucide="archive"></i>Архівувати</button>`}
        ${deletable(campaign) ? `<button type="button" role="menuitem" class="mc-danger-text" data-mc-delete="${escapeAttr(campaign.id)}"><i data-lucide="trash-2"></i>Видалити</button>` : ""}
      </div>` : ""}
    </td>
  </tr>${page.expanded.has(campaign.id) ? senderRowsHtml(campaign) : ""}`;
}

/** Under a campaign: each of its sending mailboxes, its numbers under the campaign's columns. */
function senderRowsHtml(campaign) {
  const senders = (campaign.bySender || []).slice().sort((left, right) => left.email.localeCompare(right.email));
  const stat = (value, base) => `<b>${value}</b>${base ? `<small>${percent(value, base)}%</small>` : ""}`;
  if (!senders.length) return `<tr class="mc-sender-row is-empty" data-key="${escapeAttr(campaign.id)}|"><td></td><td colspan="7"><span class="mc-subtle">Пошт ще не обрано — їх додають у кампанії, крок «Параметри відправки».</span></td></tr>`;
  return senders.map((sender, index) => `<tr class="mc-sender-row${index === senders.length - 1 ? " is-last" : ""}" data-key="${escapeAttr(`${campaign.id}|${sender.email}`)}">
    <td></td>
    <td><div class="mc-sender-cell"><span class="mc-sender-avatar">${escapeHtml(sender.email.charAt(0).toUpperCase())}</span><span>${escapeHtml(sender.email.split("@")[0])}<small>@${escapeHtml(sender.email.split("@")[1] || "")}</small></span></div></td>
    <td></td>
    <td class="mc-num" data-label="Надіслано">${stat(sender.sent)}</td>
    <td class="mc-num" data-label="Відповіді">${stat(sender.replied, sender.sent)}</td>
    <td class="mc-num" data-label="Bounce">${stat(sender.bounced, sender.sent)}</td>
    <td class="mc-num" data-label="Відписки">${stat(sender.unsubscribed, sender.sent)}</td>
    <td></td>
  </tr>`).join("");
}

/** Nothing has gone out of it: it can go entirely. Otherwise only the archive (the server says the same). */
function deletable(campaign) {
  return campaign.state !== "running" && !campaign.sent && !campaign.byStatus?.done && !campaign.byStatus?.stopped;
}

/** Вибрані й видні в цій папці: дія не чіпає кампанію, якої на екрані нема. */
const chosenCampaigns = () => visibleCampaigns().filter((campaign) => page.selected.has(campaign.id));

function bulkBarHtml() {
  const chosen = chosenCampaigns();
  if (!chosen.length) return "";
  const removable = chosen.filter(deletable).length;
  const archivable = chosen.filter((campaign) => !campaign.archived && campaign.state !== "running").length;
  return `<div class="mc-bulk" role="toolbar" aria-label="Дії з вибраними">
    <span>Вибрано: <b>${chosen.length}</b></span>
    ${archivable ? `<button type="button" data-mc="bulk-archive"><i data-lucide="archive"></i><span>Архівувати (${archivable})</span></button>` : ""}
    ${removable ? `<button type="button" class="danger-button" data-mc="bulk-delete"><i data-lucide="trash-2"></i><span>Видалити (${removable})</span></button>` : ""}
    <button type="button" class="text-button" data-mc="bulk-clear">Зняти вибір</button>
  </div>`;
}

function campaignsTableHtml() {
  const rows = visibleCampaigns();
  if (page.known.campaigns && !page.campaigns.length) {
    return `<div class="mc-empty"><i data-lucide="send"></i><strong>Кампаній ще немає</strong><p>Ланцюжок холодних листів: лист, затримка в робочих днях, наступний лист. Відповідь, bounce чи відписка зупиняє його для людини.</p>
      <button class="primary-button" type="button" data-mc="create"><i data-lucide="plus"></i><span>Створити кампанію</span></button></div>`;
  }
  if (page.known.campaigns && !rows.length) return '<div class="empty-state">У цій папці або за цим пошуком кампаній немає.</div>';
  const all = rows.length > 0 && rows.every((campaign) => page.selected.has(campaign.id));
  return `${bulkBarHtml()}<div class="table-wrap mc-table-wrap"><table class="mc-table mc-campaigns">
    <thead><tr>
      <th class="mc-check"><input type="checkbox" data-mc="select-all" ${all ? "checked" : ""} aria-label="Вибрати всі" /></th>
      <th>Кампанія</th><th>Стан</th><th>Надіслано</th><th>Відповіді</th><th>Bounce</th><th>Відписки</th><th></th>
    </tr></thead>
    <tbody>${page.known.campaigns ? rows.map(campaignRowHtml).join("") : `<tr class="mc-wait-row" data-screen-pending><td colspan="8"><span class="mc-subtle" role="status">${page.error ? "—" : "Читаю кампанії…"}</span></td></tr>`}</tbody>
  </table></div>
  ${page.known.campaigns ? `<p class="mc-subtle mc-table-note">Відкриттів і кліків тут немає свідомо: листи йдуть простим текстом, без пікселя й переписаних посилань.</p>` : ""}`;
}

function templatesLibraryHtml() {
  const list = libraryTemplates();
  return `<div class="mc-library">
    <div class="mc-library-head"><div><strong>Шаблони листів</strong><p class="mc-subtle">Бібліотека для нових кампаній. Лист, написаний у кампанії, живе в ній; сюди — через «Зберегти як шаблон».</p></div>
      <button type="button" class="text-button" data-mc="template-new"><i data-lucide="plus"></i><span>Новий шаблон</span></button></div>
    ${list.length ? `<div class="mc-library-grid">${list.map((template) => `<article class="mc-template-card" data-key="${escapeAttr(template.id)}">
        <strong>${escapeHtml(template.name || template.subject)}</strong>
        <span class="mc-subtle">Тема: ${escapeHtml(template.subject)}</span>
        <p>${escapeHtml(template.body.slice(0, 180))}${template.body.length > 180 ? "…" : ""}</p>
        <div class="mc-card-actions">
          <button type="button" class="text-button" data-mc-template-edit="${escapeAttr(template.id)}"><i data-lucide="pencil"></i><span>Редагувати</span></button>
          <button type="button" class="text-button" data-mc-from-template="${escapeAttr(template.id)}"><i data-lucide="send"></i><span>Кампанія з нього</span></button>
          <button type="button" class="text-button mc-danger-text" data-mc-template-delete="${escapeAttr(template.id)}"><i data-lucide="trash-2"></i><span>Видалити</span></button>
        </div>
      </article>`).join("")}</div>` : `<div class="empty-state">${page.known.templates ? "Шаблонів ще немає." : "Читаю шаблони…"}</div>`}
  </div>`;
}

function listHtml() {
  return `
    <div class="mc-toolbar">
      <button class="primary-button" type="button" data-mc="create"><i data-lucide="circle-plus"></i><span>Створити кампанію</span></button>
      <button type="button" data-mc="export" ${page.known.campaigns ? "" : "disabled"}><i data-lucide="download"></i><span>${page.selected.size ? `Експорт статистики (${page.selected.size})` : "Експорт статистики"}</span></button>
      <button type="button" data-mc="add-mailbox"><i data-lucide="mail-plus"></i><span>Додати пошту</span></button>
      <div class="mc-toolbar-spacer"></div>
      <label class="mc-search"><i data-lucide="search"></i><input type="search" data-mc-input="search" placeholder="Пошук кампанії" value="${escapeAttr(page.search)}" /></label>
      ${page.halt?.on ? "" : `<button type="button" class="danger-button" data-mc="halt-on"><i data-lucide="octagon-x"></i><span>Стоп усе</span></button>`}
    </div>
    ${errorHtml()}
    ${bannersHtml()}
    ${noticeHtml()}
    <div class="mc-list-layout" data-key="list-layout">
      ${foldersHtml()}
      <div class="mc-list-main">${page.folder === "templates" ? templatesLibraryHtml() : campaignsTableHtml()}</div>
    </div>`;
}

function noticeHtml() {
  return page.notice ? `<p class="esp-notice ${page.noticeTone}" role="status" data-key="notice">${escapeHtml(page.notice)}</p>` : "";
}

// ── створення (скрін 03) ────────────────────────────────────────────────────

function chooserHtml() {
  const chooser = page.chooser;
  if (!chooser) return "";
  const body = chooser.mode === "template" ? `
      <button type="button" class="text-button mc-back" data-mc="chooser-back"><i data-lucide="arrow-left"></i><span>Назад</span></button>
      <h3>З чого почати</h3>
      <div class="mc-pick-list">
        ${libraryTemplates().map((template) => `<button type="button" class="mc-pick" data-mc-from-template="${escapeAttr(template.id)}">
          <i data-lucide="file-text"></i><span><strong>${escapeHtml(template.name || template.subject)}</strong><small>Шаблон листа · ${escapeHtml(template.subject)}</small></span></button>`).join("")}
        ${page.campaigns.filter((campaign) => campaign.steps.length).map((campaign) => `<button type="button" class="mc-pick" data-mc-copy="${escapeAttr(campaign.id)}">
          <i data-lucide="copy"></i><span><strong>${escapeHtml(campaign.name)}</strong><small>Копія ланцюжка · ${campaign.steps.length} ${campaign.steps.length === 1 ? "лист" : "листи"}, без людей</small></span></button>`).join("")}
        ${!libraryTemplates().length && !page.campaigns.some((campaign) => campaign.steps.length) ? '<p class="mc-subtle">Ще немає ні шаблонів, ні кампаній з листами — почніть з нуля.</p>' : ""}
      </div>` : `
      <div class="mc-choice-grid">
        <button type="button" class="mc-choice" data-mc="chooser-template">
          <span class="mc-choice-art"><i data-lucide="layers"></i></span>
          <strong>З шаблону</strong>
          <span>Шаблон листа з бібліотеки або копія ланцюжка іншої кампанії.</span>
        </button>
        <button type="button" class="mc-choice" data-mc="chooser-scratch">
          <span class="mc-choice-art"><i data-lucide="file-plus"></i></span>
          <strong>З нуля</strong>
          <span>Покроково: листи й затримки, одержувачі, пошти, перевірка.</span>
        </button>
      </div>
      <label class="mc-check-line"><input type="checkbox" data-mc-input="skip-chooser" ${readSkipChooser() ? "checked" : ""} /> Більше не показувати — одразу з нуля</label>`;
  return `<div class="mc-modal-backdrop" data-key="chooser-backdrop" data-mc="chooser-close"></div>
    <section class="mc-modal mc-chooser" data-key="chooser-${chooser.mode}" role="dialog" aria-modal="true" aria-label="Створити кампанію">
      <header><h2>Створити кампанію</h2><button type="button" class="icon-button" data-mc="chooser-close" aria-label="Закрити"><i data-lucide="x"></i></button></header>
      ${body}
    </section>`;
}

function readSkipChooser() {
  try { return window.localStorage.getItem(SKIP_CHOOSER_KEY) === "1"; } catch { return false; }
}

function draftName() {
  return `Чернетка (${new Date().toLocaleString("uk-UA", { dateStyle: "short", timeStyle: "short" })})`;
}

/** Нова чернетка й одразу конструктор — як «Create from scratch» у Snov. */
async function createCampaign({ steps = [], name = draftName(), letters = [], senders = [], spinMode = "all", signature = null, zone = "" } = {}) {
  // A second click while the first is still creating made two identical drafts (12.10).
  if (page.creating) return;
  page.creating = true;
  const from = page.openId;
  await act(async () => {
    const { campaign } = await api("/api/esp/campaigns", { method: "POST", body: JSON.stringify({ name, senders, spinMode, ...(signature ? { signature } : {}), ...(zone ? { zone } : {}) }) });
    // Листи нової кампанії — її власні копії: правка тут не міняє ні шаблон, ні іншу кампанію.
    const own = [];
    let templates = null;
    for (const [index, letter] of letters.entries()) {
      const { template, templates: all } = await api("/api/esp/templates", { method: "POST", body: JSON.stringify({ name: `${name} — лист ${index + 1}`, subject: letter.subject, body: letter.body, campaignId: campaign.id }) });
      templates = all || templates;
      own.push({ templateId: template.id, delayDays: steps[index]?.delayDays ?? (index ? 3 : 0) });
    }
    if (own.length) await api("/api/esp/campaigns", { method: "PATCH", body: JSON.stringify({ id: campaign.id, steps: own }) });
    page.chooser = null;
    if (templates) page.templates = templates;
    turn.next();
    page.campaigns = [...page.campaigns.filter((row) => row.id !== campaign.id), { people: 0, sent: 0, replied: 0, bounced: 0, unsubscribed: 0, senders: [], ...campaign, steps: own.length ? own : campaign.steps || [] }];
    // Поки створювалось, людина могла відкрити іншу кампанію — тоді лишаємось у ній.
    if (page.openId !== from) return;
    enter(campaign.id);
    writeRoute();
  }).finally(() => { page.creating = false; });
}

// ── конструктор (скрін 05) ──────────────────────────────────────────────────

function stepperHtml(campaign) {
  const at = STEPS.findIndex(([key]) => key === page.step);
  return `<header class="mc-builder-head" data-key="head-${escapeAttr(campaign.id)}">
    <button type="button" class="icon-button" data-mc="back" aria-label="До списку кампаній" title="До списку кампаній"><i data-lucide="arrow-left"></i></button>
    <input class="mc-name" data-mc-input="name" value="${escapeAttr(draftOf(campaign.id).name ?? campaign.name)}" aria-label="Назва кампанії" maxlength="120" />
    <span class="pill ${STATE_TONE[campaign.state]}">${STATE_LABEL[campaign.state]}</span>
    <ol class="mc-stepper">${STEPS.map(([key, label], index) => `<li class="${index < at ? "is-done" : index === at ? "is-current" : ""}">
      <button type="button" data-mc-step="${key}"><span class="mc-step-dot">${index < at ? '<i data-lucide="check"></i>' : index + 1}</span><span>${label}</span></button></li>`).join("")}</ol>
    <div class="mc-head-actions">
      <button type="button" data-mc="preview-all"><i data-lucide="eye"></i><span>Переглянути листи</span></button>
      ${at < STEPS.length - 1 ? `<button type="button" class="primary-button" data-mc-step="${STEPS[at + 1][0]}"><span>Далі</span><i data-lucide="arrow-right"></i></button>` : ""}
    </div>
    ${resultHtml(campaign)}
  </header>`;
}

/** Що вже дала запущена кампанія — у шапці, на кожному кроці. */
function resultHtml(campaign) {
  if (campaign.state === "draft") return "";
  const cell = (label, value, base) => `<span>${label} <b>${value ?? "—"}</b>${base && value != null ? ` · ${percent(value, base)}%` : ""}</span>`;
  return `<div class="mc-counts mc-head-counts" aria-label="Результат кампанії">
    ${cell("Надіслано", campaign.sent)}${cell("Відповіді", campaign.replied, campaign.sent)}${cell("Bounce", campaign.bounced, campaign.sent)}${cell("Відписки", campaign.unsubscribed, campaign.sent)}
  </div>`;
}

/** Кампанія за посиланням, поки список ще читається. */
function builderFrameHtml() {
  return `<header class="mc-builder-head" data-key="head-wait">
    <button type="button" class="icon-button" data-mc="back" aria-label="До списку кампаній" title="До списку кампаній"><i data-lucide="arrow-left"></i></button>
    <strong>${page.error ? "Кампанія" : "Читаю кампанію…"}</strong>
    <ol class="mc-stepper">${STEPS.map(([key, label], index) => `<li class="${key === page.step ? "is-current" : ""}"><button type="button" disabled><span class="mc-step-dot">${index + 1}</span><span>${label}</span></button></li>`).join("")}</ol>
  </header>${errorHtml()}<div class="mc-builder-body" data-key="body-wait" data-screen-pending><div class="empty-state" role="status">${page.error ? "—" : "Читаю листи й одержувачів…"}</div></div>`;
}

function sequenceHtml(campaign) {
  // Поки не відомо, чи ланцюжок уже почався і що в листах, — лише перегляд.
  const begun = started() || campaign.state === "done";
  const locked = begun || !peopleLoaded() || !page.known.templates;
  const delays = draftOf(campaign.id).delays;
  const total = peopleLoaded() ? people().length : campaign.people ?? "—";
  const nodes = campaign.steps.map((step, index) => {
    const template = templateOf(step.templateId);
    const spin = template && /\{[^{}]*\|[^{}]*\}/.test(`${template.subject} ${template.body.replace(/\{\{[^}]*\}\}/g, "")}`);
    return `${index ? `<div class="mc-connector"></div>
      <div class="mc-node mc-node-delay"><span class="mc-node-badge is-amber"><i data-lucide="hourglass"></i>Затримка</span>
        <label>Чекати <input type="number" min="0" max="30" value="${escapeAttr(delays[index] ?? step.delayDays)}" data-mc-delay="${index}" ${locked ? "disabled" : ""} /> робочих днів</label>
        <small class="mc-subtle">Вихідні й державні свята країни одержувача не рахуються.</small></div>` : ""}
      <div class="mc-connector"></div>
      <div class="mc-node mc-node-email">
        <span class="mc-node-badge is-blue"><i data-lucide="mail"></i>Лист ${index + 1}</span>
        ${template ? `<button type="button" class="mc-node-body" data-mc-edit="${index}">
            <strong>${escapeHtml(template.subject)}</strong>
            <span>${escapeHtml(template.body.slice(0, 160))}${template.body.length > 160 ? "…" : ""}</span>
          </button>` : !page.known.templates ? '<div class="mc-node-body"><span>Читаю лист…</span></div>' : `<button type="button" class="mc-node-body is-empty" data-mc-edit="${index}">Лист не знайдено — відкрийте й напишіть заново</button>`}
        <div class="mc-node-tools">
          ${spin ? '<span class="pill tone-live" title="У темі або тексті є блоки {варіант|варіант}">спінтакс</span>' : ""}
          ${begun ? "" : `<button type="button" class="text-button" data-mc-ab="${index}" ${locked ? "disabled" : ""} title="Варіанти речень і тем: A/B через спінтакс"><i data-lucide="split"></i><span>A/B</span></button>
          <button type="button" class="icon-button mc-danger-text" data-mc-remove="${index}" ${locked ? "disabled" : ""} aria-label="Видалити лист ${index + 1}"><i data-lucide="trash-2"></i></button>`}
        </div>
      </div>
      <div class="mc-connector"></div>
      <div class="mc-node mc-node-condition"><span class="mc-node-badge is-red"><i data-lucide="asterisk"></i>Умова</span>
        <span>Відповів, bounce або відписався — ланцюжок для людини зупиняється. Автовідповідь «у відпустці» переносить наступний лист. Колега з тієї ж компанії відповів — пауза.</span></div>`;
  }).join("");
  return `<section class="mc-canvas">
    <div class="mc-canvas-head"><h2>Автоматизуйте розсилку</h2><p>Ланцюжок, який пройде кожна людина: лист, затримка в робочих днях, наступний лист — з тієї самої пошти, у тому ж треді.</p></div>
    ${begun ? '<p class="esp-notice">Ланцюжок уже почався — листи й затримки не змінюються, інакше люди отримали б різне.</p>' : ""}
    <div class="mc-flow">
      <div class="mc-node mc-node-start"><span class="mc-node-badge is-green">Старт</span>
        <span>Кому: <b>${total}</b> ${total === 1 ? "людина" : "людей"}</span>
        <button type="button" class="text-button" data-mc-step="recipients">${total && total !== "—" ? "Змінити одержувачів" : "Додати одержувачів"}</button></div>
      ${nodes}
      ${!begun && campaign.steps.length < MAX_LETTERS ? `<div class="mc-connector"></div>
        <div class="mc-add-menu">
          <button type="button" data-mc="add-letter" ${locked ? "disabled" : ""}><i data-lucide="mail"></i><span>Додати лист</span><i data-lucide="plus"></i></button>
          <button type="button" data-mc="add-letter" data-delay="1" ${locked ? "disabled" : ""}><i data-lucide="hourglass"></i><span>Затримка й лист</span><i data-lucide="plus"></i></button>
          <div class="mc-add-note"><i data-lucide="target"></i><span>Ціль — відповідь: на ній ланцюжок зупиняється сам. LinkedIn-дії — у «Прогріві».</span></div>
        </div>` : campaign.steps.length >= MAX_LETTERS ? '<p class="mc-subtle">Шість листів — максимум ланцюжка.</p>' : ""}
    </div>
    <aside class="mc-palette" aria-label="Блоки">
      <button type="button" data-mc="add-letter" ${locked || campaign.steps.length >= MAX_LETTERS ? "disabled" : ""}><span class="mc-palette-icon is-blue"><i data-lucide="mail"></i></span>Лист</button>
      <button type="button" data-mc="add-letter" data-delay="1" ${locked || campaign.steps.length >= MAX_LETTERS ? "disabled" : ""}><span class="mc-palette-icon is-amber"><i data-lucide="hourglass"></i></span>Затримка</button>
      <button type="button" disabled title="Умова одна для всіх: відповідь, bounce, відписка — стоп"><span class="mc-palette-icon is-red"><i data-lucide="asterisk"></i></span>Умова</button>
      <button type="button" disabled title="Ціль — відповідь"><span class="mc-palette-icon is-violet"><i data-lucide="target"></i></span>Ціль</button>
    </aside>
  </section>`;
}

// ── одержувачі з папки «Лідів» за провайдерами (власник 02.11: «вписати
// наприклад 10 пошт гугл 1 яхо тощо») ───────────────────────────────────────

async function loadPickFolders() {
  const pick = page.pick;
  pick.foldersAsked = true;
  try {
    const meta = await api("/api/esp/leads/lists", { stale: true });
    pick.foldersError = meta.crmError || "";
    // CRM не відповіла: уже показані папки лишаються.
    if (!meta.crmError || !pick.folders) pick.folders = (meta.crmFolders || []).filter((folder) => folder.withEmail !== 0);
  } catch (error) {
    pick.foldersError = error.message || "Папки не прочитались.";
  }
  drawSoon();
}

async function loadPickProviders() {
  const mine = pickTurn.next();
  const folder = page.pick.folder;
  Object.assign(page.pick, { loading: Boolean(folder), error: "" });
  if (!folder) page.pick.providers = null;
  renderCampaignsPage();
  if (!folder) return;
  try {
    const answer = await api(`/api/esp/leads/providers?folder=${encodeURIComponent(folder)}`);
    if (!pickTurn.is(mine)) return;
    page.pick.providers = answer.groups || answer.providers || [];
  } catch (error) {
    if (!pickTurn.is(mine)) return;
    page.pick.error = error.message || "Не вдалося порахувати.";
  }
  page.pick.loading = false;
  drawSoon();
}

const splitCampaigns = () => page.campaigns.filter((row) => row.id !== page.openId && row.state !== "done" && !row.archived);
const pickTotal = () => Object.values(page.pick.quotas).reduce((sum, value) => sum + (Number(value) || 0), 0);
const providerName = (key) => page.pick.providers?.find((row) => row.key === key)?.label || key;

function pickHtml() {
  const pick = page.pick;
  const rows = (pick.providers || []).filter((row) => row.available > 0);
  const options = (pick.folders || []).map((folder) => `<option value="${escapeAttr(folder.id)}"${pick.folder === folder.id ? " selected" : ""}>${escapeHtml(folder.name)}${folder.withEmail != null ? ` · ${folder.withEmail}` : ""}</option>`).join("");
  const counting = pick.loading ? `<p class="mc-subtle">Рахую провайдерів${String(pick.folder).startsWith("c:") ? " — папка компаній, до хвилини" : ""}…</p>`
    : pick.error ? `<p class="mc-subtle is-bad">${escapeHtml(pick.error)}</p>` : "";
  const table = pick.providers && !rows.length ? '<p class="mc-subtle">У цій папці немає кого додати: усі вже в кампаніях, у виключеннях або з адресою, якої немає.</p>'
    : rows.length ? `<div class="table-wrap"><table class="mc-table mc-pick-table">
      <thead><tr><th>Провайдер</th><th class="is-number">Можна додати</th><th class="is-number">З них перевірено «є»</th><th class="is-number">Скільки взяти</th></tr></thead>
      <tbody>${rows.map((row) => `<tr data-key="${escapeAttr(`${pick.folder}|${row.key}`)}">
        <td>${escapeHtml(row.label)}</td><td class="is-number">${row.available}</td><td class="is-number">${row.valid}</td>
        <td class="is-number"><input type="number" min="0" max="${row.available}" step="1" inputmode="numeric" data-mc-input="pick-quota" data-key="${escapeAttr(row.key)}" value="${escapeAttr(pick.quotas[row.key] || "")}" placeholder="0" aria-label="Скільки взяти: ${escapeAttr(row.label)}" />
          <button type="button" class="text-button mc-pick-all" data-mc-pick-all="${escapeAttr(row.key)}" data-max="${row.available}">усі</button></td>
      </tr>`).join("")}</tbody></table></div>
      <p class="mc-subtle">Беруться лише ті, кому лист справді піде, і кого ще не було в жодній кампанії; першими — перевірені «є». Хто чекає даних (країна, перевірка) чи не проходить фільтрів, той пропускається — чому, видно під результатом.</p>` : "";
  const foldersError = pick.foldersError ? `<p class="mc-subtle is-bad">${escapeHtml(pick.foldersError)} <button type="button" class="text-button" data-mc="folders-retry">Повторити</button></p>` : "";
  const folderHint = pick.folders === null ? (pick.foldersError ? "Папки не прочитались" : "Читаю папки…") : pick.folders.length ? "Виберіть папку CRM…" : pick.foldersError ? "Папки не прочитались" : "Папок CRM з поштою немає";
  const total = pickTotal();
  // «Розділити порівну» (02.11: «я хочу на 2 кампанії розділити»): інші кампанії, куди ще можна додавати.
  const others = splitCampaigns();
  const split = rows.length && others.length ? `<div class="mc-pick-split"><span>Розділити порівну з:</span>${others.map((row) => `<label><input type="checkbox" data-mc-pick-split="${escapeAttr(row.id)}"${pick.split.has(row.id) ? " checked" : ""} /> ${escapeHtml(row.name)}</label>`).join("")}</div>` : "";
  return `<form class="mc-import mc-pick" data-mc-form="pick" data-key="pick">
    <div class="mc-pick-head"><strong>З папки «Лідів» — за провайдерами пошти</strong>
      <select data-mc-input="pick-folder" aria-label="Папка лідів"><option value="">${folderHint}</option>${options}</select></div>
    ${foldersError}
    ${counting}
    ${table}
    ${split}
    ${rows.length ? `<div class="mc-import-actions"><button type="submit" class="primary-button" data-mc-pick-submit ${page.busy || pick.loading || !total ? "disabled" : ""}><i data-lucide="user-plus"></i><span>Додати в кампанію${total ? ` (${total})` : ""}</span></button></div>` : ""}
  </form>`;
}

/** What could not be taken from each provider, and why. */
function shortHtml(short) {
  const lines = Object.entries(short || {}).map(([key, row]) => {
    const why = Object.entries(row.passed || {}).sort((left, right) => right[1] - left[1]).map(([reason, count]) => `${reason} — ${count}`).join(", ");
    return `${escapeHtml(providerName(key))}: не добрано ${row.missing}${why ? ` (пропущено: ${escapeHtml(why)})` : " — більше немає кого"}`;
  });
  return lines.length ? `<p>${lines.join("<br>")}</p>` : "";
}

function recipientsHtml(campaign) {
  // Поки люди читаються, ті самі числа дає список кампаній: рядок під ними не переноситься пізніше.
  const counts = peopleLoaded() ? people().reduce((map, person) => ({ ...map, [person.status]: (map[person.status] || 0) + 1 }), {}) : campaign.byStatus || {};
  const states = [...new Set([...Object.keys(PERSON_STATE), ...Object.keys(counts)])].filter((status) => counts[status]);
  const result = page.peopleResult;
  const shown = people().slice(0, 300);
  return `<section class="mc-step-page">
    <div class="mc-step-intro"><h2>Одержувачі</h2><p>Кожна людина проходить перевірки ще до додавання — виключення, відписки, bounce, правило 90 днів, джерело, країна, службові адреси — і ще раз перед кожним листом.</p></div>
    <div class="mc-counts">
      <span><b>${peopleLoaded() ? people().length : campaign.people ?? "—"}</b> у кампанії</span>
      ${states.map((status) => `<span><b>${counts[status]}</b> ${escapeHtml(PERSON_STATE[status] || status)}</span>`).join("")}
    </div>
    ${campaign.state === "done" ? "" : pickHtml()}
    ${campaign.state === "done" ? "" : `<form class="mc-import" data-mc-form="people" data-key="people">
      <textarea data-mc-input="people" rows="5" placeholder="Рядок на людину: email, ім'я, компанія, країна, часовий пояс, джерело, дата джерела, верифікація, дата перевірки&#10;або вставте таблицю з рядком заголовків (email, name, company, country, source, source_date, verification, verified_at)">
${escapeHtml(draftOf(campaign.id).peopleText)}</textarea>
      <div class="mc-import-actions">
        <label class="mc-file"><i data-lucide="upload"></i><span>CSV з комп'ютера</span><input type="file" accept=".csv,.txt,text/csv,text/plain" data-mc-input="people-file" /></label>
        <button type="submit" class="primary-button" ${page.busy ? "disabled" : ""}><i data-lucide="user-plus"></i><span>Додати в кампанію</span></button>
      </div>
    </form>`}
    ${result ? `<div class="mc-import-result">
      <strong>Додано ${result.added}${result.perCampaign?.length > 1 ? `: ${result.perCampaign.map((row) => `«${escapeHtml(row.name)}» — ${row.added}`).join(", ")}` : ""}.</strong>
      ${shortHtml(result.short)}
      ${result.skipped.length ? `<p>Не додано ${result.skipped.length}: ${result.skipped.slice(0, 12).map((row) => `${escapeHtml(row.email)} — ${escapeHtml(row.reason === "in_other_campaign" ? `уже в «${row.campaign}»` : result.labels?.[row.email] || row.reason)}`).join("; ")}${result.skipped.length > 12 ? "…" : ""}</p>` : ""}
      ${result.waiting.length ? `<p>Додано, але чекають даних ${result.waiting.length}: ${result.waiting.slice(0, 12).map((row) => `${escapeHtml(row.email)} — ${escapeHtml(row.label)}`).join("; ")}${result.waiting.length > 12 ? "…" : ""}</p>` : ""}
      ${result.rejected.length ? `<p>Рядків без адреси: ${result.rejected.length}.</p>` : ""}
    </div>` : ""}
    ${people().length ? `<div class="table-wrap"><table class="mc-table mc-people">
      <thead><tr><th>Людина</th><th>Пошта</th><th>Лист</th><th>Стан</th><th>Наступний</th></tr></thead>
      <tbody>${shown.map((person) => `<tr data-key="${escapeAttr(person.email)}">
        <td><strong>${escapeHtml(person.email)}</strong><small>${escapeHtml([person.name, person.company, person.country].filter(Boolean).join(" · "))}</small></td>
        <td>${escapeHtml(person.sender || "— після вибору пошт")}</td>
        <td>${person.step} / ${campaign.steps.length}</td>
        <td>${escapeHtml(PERSON_STATE[person.status] || person.status)}${person.reason ? `<small>${escapeHtml(STOP_REASON[person.reason] || person.reason)}</small>` : ""}${person.recheck ? "<small>на повторну перевірку</small>" : ""}</td>
        <td>${escapeHtml(person.nextDueDate || (person.status === "active" ? "з першим вікном" : "—"))}</td>
      </tr>`).join("")}</tbody></table></div>${people().length > shown.length ? `<p class="mc-subtle">І ще ${people().length - shown.length}.</p>` : ""}`
      : `<div class="empty-state">${peopleLoaded() ? "Одержувачів ще немає." : page.peopleError ? "Одержувачі не прочитались." : "Читаю одержувачів…"}</div>`}
  </section>`;
}

/** Тег, за яким зараз відфільтровані пошти: обраний, інакше «Розсилка», коли хоч одна пошта її має. */
function senderTagOf(senders) {
  if (page.senderTag !== null) return page.senderTag;
  return senders.some((sender) => (sender.tags || []).includes("Розсилка")) ? "Розсилка" : "";
}

/** Позначену пошту видно завжди — інакше фільтр мовчки ховав би, з чого вже йде кампанія. */
function senderHidden(sender, campaign, tag) {
  if (!tag || campaign.senders.includes(sender.email)) return false;
  const tags = sender.tags || [];
  return tag === "-" ? tags.length > 0 : !tags.includes(tag);
}

function senderTagPills(sender) {
  const tags = sender.tags || [];
  if (!tags.length) return "";
  return `<span class="mc-sender-tags">${tags.map((tag) => `<span class="mc-sender-tag${tag === "Розсилка" ? " is-send" : tag === "Прогрів" ? " is-warm" : ""}">${escapeHtml(tag)}</span>`).join("")}</span>`;
}

function senderTagFilterHtml(senders) {
  const catalog = page.limits?.tagCatalog || [];
  if (!catalog.length) return "";
  const tag = senderTagOf(senders);
  const option = (value, label) => `<option value="${escapeAttr(value)}" ${tag === value ? "selected" : ""}>${escapeHtml(label)}</option>`;
  return `<label class="mc-sender-filter"><span>Тег</span><select data-mc-sender-tag>${option("", "Усі пошти")}${catalog.map((name) => option(name, name)).join("")}${option("-", "Без тегу")}</select></label>`;
}

function sendingHtml(saved) {
  const draft = draftOf(saved.id);
  // Форма показує набране, а де його нема — збережене.
  const campaign = { ...saved, ...draft.sending, signature: draft.signature || saved.signature };
  const kept = { senders: [...saved.senders, ...campaign.senders] };
  const limits = page.limits;
  // By domain A→Z, inside each the addresses A→Z, a small gap between domains (owner 15.10).
  const domainOf = (sender) => sender.email.split("@")[1] || "";
  const usable = (limits?.senders || []).filter((sender) => sender.status === "active" || kept.senders.includes(sender.email))
    .sort((left, right) => domainOf(left).localeCompare(domainOf(right)) || left.email.localeCompare(right.email));
  const window_ = limits?.window || { startHour: 8, endHour: 17 };
  return `<section class="mc-step-page">
    <div class="mc-step-intro"><h2>Параметри відправки</h2><p>З яких пошт іде кампанія і як. Людина отримує весь ланцюжок з однієї пошти; нові люди розподіляються на найменш завантажену.</p></div>
    <form class="mc-sending" data-mc-form="sending">
      <fieldset class="mc-fieldset"><legend>Пошти</legend>
        ${senderTagFilterHtml(usable)}
        ${usable.length ? usable.map((sender, index) => `<label data-key="${escapeAttr(sender.email)}" class="mc-sender${index && domainOf(usable[index - 1]) !== domainOf(sender) ? " is-domain-start" : ""}" data-mc-sender-tags="${escapeAttr((sender.tags || []).join("|"))}" ${senderHidden(sender, kept, senderTagOf(usable)) ? "hidden" : ""}>
            <input type="checkbox" name="sender" value="${escapeAttr(sender.email)}" ${campaign.senders.includes(sender.email) ? "checked" : ""} ${campaign.state === "done" ? "disabled" : ""} />
            <span><strong>${escapeHtml(sender.email)}</strong><small>${sender.status === "active" ? "надсилає" : "на паузі"} · сьогодні ${sender.today} з ${sender.limit} · етап рампи ${sender.rampStage ?? "—"}</small>${senderTagPills(sender)}</span>
            <span class="mc-meter"><span style="width:${percent(sender.today, sender.limit)}%"></span></span>
          </label>`).join("") : !limits ? '<p class="mc-subtle">Читаю пошти…</p>' : '<p class="esp-notice is-bad">У реєстрі немає жодної активної пошти. Додайте пошту: «Пошта» → «Прогрів пошт» → «Додати пошту».</p>'}
        <button type="button" class="text-button" data-mc="add-mailbox"><i data-lucide="mail-plus"></i><span>Додати пошту</span></button>
      </fieldset>
      <fieldset class="mc-fieldset"><legend>Часовий пояс відправки</legend>
        <label class="mc-zone" data-key="${escapeAttr(`zone|${campaign.zone || ""}|${campaign.state === "done"}`)}" data-patch-skip><select name="zone" ${campaign.state === "done" ? "disabled" : ""}>${zoneOptionsHtml(campaign.zone || "")}</select></label>
        <small class="mc-subtle">Лист 1 і фолоуапи йдуть у будні з ${String(window_.startHour).padStart(2, "0")}:00 до ${window_.endHour}:00 за цим поясом. Будь-який пояс світу: часті вгорі, решта за регіонами, у списку можна шукати, набираючи назву міста. Змінюється будь-коли.</small>
      </fieldset>
      <fieldset class="mc-fieldset"><legend>Варіанти тексту (A/B)</legend>
        ${SPIN_MODES.map(([value, label, hint]) => `<label class="mc-radio"><input type="radio" name="spinMode" value="${value}" ${(campaign.spinMode || "all") === value ? "checked" : ""} ${started() || !peopleLoaded() ? "disabled" : ""} /><span><strong>${label}</strong><small>${hint}</small></span></label>`).join("")}
        ${started() ? '<small class="mc-subtle">Ланцюжок почався — режим не змінюється, інакше A/B порівнював би різне.</small>' : ""}
      </fieldset>
      <div class="mc-form-actions"><button type="submit" class="primary-button" ${page.busy || !limits || campaign.state === "done" ? "disabled" : ""}><i data-lucide="save"></i><span>Зберегти</span></button>${draft.sending ? '<small class="mc-subtle">Є незбережені зміни.</small>' : ""}</div>
    </form>
    <div class="mc-rules">
      <h3>Як іде відправка</h3>
      <ul>
        <li><i data-lucide="clock"></i>Пн-Пт, з ${String(window_.startHour).padStart(2, "0")}:00 до ${window_.endHour}:00 за поясом кампанії: ${escapeHtml(zoneLabel(saved.zone))}.</li>
        <li><i data-lucide="timer"></i>Між листами однієї пошти — ${limits?.gapMinutes?.min ?? 12}–${limits?.gapMinutes?.max ?? 40} хв, перший лист дня — не на відкритті вікна. Пропущене не доганяється.</li>
        <li><i data-lucide="gauge"></i>Пошта — до свого етапу рампи (5 на день, щодня +3 до 25), домен — до ${limits?.domainLimit ?? 105} на день.</li>
        <li><i data-lucide="building-2"></i>З однієї компанії — до 2 нових людей на день; повторно людині — не раніше ніж через 90 днів.</li>
        <li><i data-lucide="file-text"></i>Лише простий текст, посилання для відписки в один клік; без пікселів і переписаних посилань.</li>
      </ul>
    </div>
    <form class="mc-signature" data-mc-form="campaign-signature">
      <h3>Підпис під листами цієї кампанії</h3>
      <p class="mc-subtle">Кожна кампанія підписана своїм підписом — ним же підписані відповіді в «Розмовах» і сторінка /privacy?c=…. Без «Компанії» кампанію не запустити.</p>
      <div class="mc-signature-grid">
        <input name="name" placeholder="Ім'я (без нього — ім'я пошти)" value="${escapeAttr(campaign.signature?.name || "")}" />
        <input name="title" placeholder="Посада" value="${escapeAttr(campaign.signature?.title || "")}" />
        <input name="company" placeholder="Компанія" value="${escapeAttr(campaign.signature?.company || "")}" />
        <input name="site" placeholder="Сайт" value="${escapeAttr(campaign.signature?.site || "")}" />
      </div>
      <textarea name="usPostalAddress" rows="2" placeholder="Поштова адреса юрособи — додається лише для лідів зі США">
${escapeHtml(campaign.signature?.usPostalAddress || "")}</textarea>
      <div class="mc-form-actions"><button type="submit" ${page.busy || campaign.state === "done" ? "disabled" : ""}><i data-lucide="pen-line"></i><span>Зберегти підпис кампанії</span></button><small class="mc-subtle">${draft.signature ? "Є незбережені зміни." : campaign.signature?.company ? `Листи цієї кампанії підписані «${escapeHtml(campaign.signature.company)}».` : "Підпису ще немає — впишіть компанію."}</small></div>
    </form>
  </section>`;
}

function reviewChecks(campaign) {
  const waitingSenders = people().filter((person) => !person.sender).length;
  return [
    [campaign.steps.length > 0, campaign.steps.length ? `${campaign.steps.length} ${campaign.steps.length === 1 ? "лист" : "листи"} у ланцюжку` : "Немає жодного листа", "sequence"],
    [page.known.templates ? campaign.steps.length > 0 && campaign.steps.every((step) => templateOf(step.templateId)) : null, page.known.templates ? "Кожен лист написаний і знайдений" : "Читаю листи…", "sequence"],
    [peopleLoaded() ? people().length > 0 : null, !peopleLoaded() ? "Читаю одержувачів…" : people().length ? `${people().length} одержувачів` : "Немає одержувачів", "recipients"],
    [campaign.senders.length > 0, campaign.senders.length ? `Пошти: ${campaign.senders.join(", ")}` : "Не обрано пошт", "sending"],
    [Boolean(String(campaign.signature?.company || "").trim()), campaign.signature?.company ? `Підпис: ${campaign.signature.company}` : "У підписі кампанії немає компанії — впишіть її в «Параметрах відправки»", "sending"],
    [peopleLoaded() ? !waitingSenders || campaign.senders.length > 0 : null, !peopleLoaded() ? "Читаю, хто з якої пошти…" : waitingSenders ? `${waitingSenders} людей отримають пошту при запуску` : "Кожна людина має пошту", "sending"],
    [page.known.halt ? !page.halt?.on : null, !page.known.halt ? "Читаю «Стоп усе»…" : page.halt?.on ? "Увімкнено «Стоп усе»" : "«Стоп усе» вимкнено", null],
    [page.known.halt ? page.sequenceOn : null, !page.known.halt ? "Читаю стан відправки на сервері…" : page.sequenceOn ? "Відправка на сервері увімкнена" : "Відправку на сервері вимкнено — кампанія стоятиме, доки її не ввімкнуть (ESP 11)", null]
  ];
}

function reviewHtml(campaign) {
  const checks = reviewChecks(campaign);
  const ready = checks.slice(0, 5).every(([ok]) => ok);
  const sample = sampleLead();
  return `<section class="mc-step-page">
    <div class="mc-step-intro"><h2>Перевірка перед запуском</h2><p>Нічого не надсилається звідси: запуск лише дозволяє ланцюжку на сервері брати людей цієї кампанії у вікна відправки.</p></div>
    <ul class="mc-checklist">${checks.map(([ok, label, step], index) => `<li data-key="check-${index}" class="${ok === null ? "is-wait" : ok ? "is-ok" : "is-bad"}"><i data-lucide="${ok === null ? "clock" : ok ? "circle-check" : "circle-alert"}"></i><span>${escapeHtml(label)}</span>${ok === false && step ? `<button type="button" class="text-button" data-mc-step="${step}">Виправити</button>` : ""}</li>`).join("")}</ul>
    <div class="mc-review-actions">
      ${campaign.state === "draft" || campaign.state === "paused" ? `<button type="button" class="primary-button" data-mc-state="running" data-id="${escapeAttr(campaign.id)}" ${ready && !page.busy ? "" : "disabled"}><i data-lucide="play"></i><span>${campaign.state === "draft" ? "Запустити кампанію" : "Продовжити кампанію"}</span></button>` : ""}
      ${campaign.state === "running" ? `<button type="button" data-mc-state="paused" data-id="${escapeAttr(campaign.id)}"><i data-lucide="pause"></i><span>Пауза</span></button>` : ""}
      ${campaign.state === "running" || campaign.state === "paused" ? `<button type="button" class="danger-button" data-mc-state="done" data-id="${escapeAttr(campaign.id)}"><i data-lucide="archive"></i><span>Завершити</span></button>` : ""}
      <button type="button" data-mc="plan"><i data-lucide="list-checks"></i><span>Що піде зараз</span></button>
    </div>
    ${planHtml()}
    <div class="mc-preview-block">
      <div class="mc-preview-head"><h3>Як листи прийдуть людині</h3>
        ${people().length ? `<select data-mc-input="sample" aria-label="Одержувач для перегляду">${people().slice(0, 200).map((person) => `<option value="${escapeAttr(person.email)}" ${person.email === sample.email ? "selected" : ""}>${escapeHtml(person.name ? `${person.name} · ${person.email}` : person.email)}</option>`).join("")}</select>` : !peopleLoaded() && !page.peopleError ? `<select data-mc-input="sample" aria-label="Одержувач для перегляду" disabled><option>${escapeHtml(waitingLead(campaign))}</option></select>` : '<span class="mc-subtle">Додайте одержувачів — перегляд піде на першого; поки — на приклад.</span>'}
        <button type="button" data-mc="preview-all"><i data-lucide="eye"></i><span>Показати</span></button>
      </div>
      ${campaign.steps.map((step, index) => previewHtml(index, page.previews[step.templateId], sample, step)).join("")}
    </div>
  </section>`;
}

function planHtml() {
  const plan = page.plan;
  if (!plan) return "";
  if (plan.error) return `<p class="esp-notice is-bad">${escapeHtml(plan.error)}</p>`;
  const mine = (plan.planned || []).filter((row) => !row.campaignId || row.campaignId === page.openId);
  return `<div class="mc-plan">
    <strong>Якби ланцюжок ішов цієї хвилини: ${mine.length} ${mine.length === 1 ? "лист" : "листів"}</strong>
    ${mine.slice(0, 20).map((row) => `<p>${escapeHtml(row.sender)} → ${escapeHtml(row.email)} · лист ${row.step} · «${escapeHtml(row.subject)}»</p>`).join("")}
    ${Object.keys(plan.skipped || {}).length ? `<small>Чекають: ${Object.entries(plan.skipped).map(([reason, count]) => `${escapeHtml(SKIP_REASON[reason] || reason)} — ${count}`).join(" · ")}</small>` : ""}
  </div>`;
}

/** A draft with each empty variable marked: the letter, and where it has a hole. */
function markedHtml(text) {
  return escapeHtml(text).replace(/⟦([a-z_]+)⟧/g, '<mark class="mc-hole" title="У цієї людини порожньо, заміни в шаблоні немає">{{$1}}</mark>');
}

function holeWarning(preview) {
  const names = (preview.variables || []).map((name) => `{{${name}}}`).join(", ");
  return `<p class="esp-notice is-warn"><i data-lucide="triangle-alert"></i> Цій людині лист не піде: порожнє ${escapeHtml(names)}. Додайте заміну — <code>{{${escapeHtml(preview.variables?.[0] || "first_name")}|…}}</code> — або дані людині.</p>`;
}

/** Листи кампанії, як їх показано минулого разу: стоять на місці, доки сервер складає свіжі. */
const PREVIEWS = "/api/esp/preview#";
const lettersOf = (campaign) => JSON.stringify(campaign.steps.map((step) => [step.templateId, templateOf(step.templateId)?.subject, templateOf(step.templateId)?.body]));

function keptPreview(step) {
  const campaign = current();
  if (!campaign || !(page.previewing || !peopleLoaded()) || page.peopleError || page.sampleEmail) return null;
  const kept = recallRead(PREVIEWS + campaign.id);
  if (!kept || page.known.templates && kept.letters !== lettersOf(campaign)) return null;
  // Одержувачі вже відомі, і перший серед них інший: під його ім'ям чужого листа не буде.
  if (peopleLoaded() && kept.lead.email !== sampleLead().email) return null;
  return kept.previews[step.templateId] ? { preview: kept.previews[step.templateId], lead: kept.lead } : null;
}

/** Поле одержувача стоїть одразу: минула людина, доки список читається. */
function waitingLead(campaign) {
  const lead = campaign.steps.map(keptPreview).find(Boolean)?.lead;
  return lead ? (lead.name ? `${lead.name} · ${lead.email}` : lead.email) : "Читаю одержувачів…";
}

function previewHtml(index, preview, sample, step) {
  const kept = preview ? null : keptPreview(step);
  if (kept) return previewHtml(index, kept.preview, kept.lead, step);
  if (!preview) return `<article class="mc-letter is-pending"><span class="mc-node-badge is-blue"><i data-lucide="mail"></i>Лист ${index + 1}</span><span class="mc-subtle">${page.previewing || !peopleLoaded() && !page.peopleError ? "Читаю лист…" : "Натисніть «Показати»."}</span></article>`;
  if (!preview.ok && preview.draft) {
    return `<article class="mc-letter"><span class="mc-node-badge is-blue"><i data-lucide="mail"></i>Лист ${index + 1}</span>${holeWarning(preview)}
      <dl class="mc-letter-head"><div><dt>Кому</dt><dd>${escapeHtml(sample.email)}</dd></div><div><dt>Тема</dt><dd>${markedHtml(index ? `Re: ${preview.draft.subject}` : preview.draft.subject)}</dd></div></dl>
      <pre>${markedHtml(preview.draft.body)}</pre></article>`;
  }
  if (!preview.ok) return `<article class="mc-letter"><span class="mc-node-badge is-blue"><i data-lucide="mail"></i>Лист ${index + 1}</span><p class="esp-notice is-bad">${escapeHtml(preview.error || "Цій людині лист не піде.")}</p></article>`;
  return `<article class="mc-letter">
    <span class="mc-node-badge is-blue"><i data-lucide="mail"></i>Лист ${index + 1}</span>
    <dl class="mc-letter-head"><div><dt>Кому</dt><dd>${escapeHtml(sample.email)}</dd></div><div><dt>Тема</dt><dd>${escapeHtml(index ? `Re: ${preview.subject}` : preview.subject)}</dd></div></dl>
    <pre>${escapeHtml(preview.text)}</pre>
    <small class="mc-subtle">${escapeHtml(preview.contentType || "text/plain")} · ${preview.bytes} байт · List-Unsubscribe: ${preview.listUnsubscribe ? "є" : "немає"} · нічого не надіслано</small>
  </article>`;
}

function builderHtml(campaign) {
  const body = page.step === "recipients" ? recipientsHtml(campaign)
    : page.step === "sending" ? sendingHtml(campaign)
      : page.step === "review" ? reviewHtml(campaign) : sequenceHtml(campaign);
  return `${stepperHtml(campaign)}${errorHtml()}${noticeHtml()}<div class="mc-builder-body" data-key="${escapeAttr(`body-${campaign.id}-${page.step}`)}">${body}</div>`;
}

// ── редактор листа (скрін 08) ───────────────────────────────────────────────

function openEditor({ index = null, templateId = null, library = false, ab = false } = {}) {
  if (!page.known.templates) {
    Object.assign(page, { notice: "Листи ще читаються — спробуйте за мить.", noticeTone: "" });
    return renderCampaignsPage();
  }
  const campaign = current();
  const id = templateId ?? (index !== null ? campaign?.steps[index]?.templateId : null);
  const template = id ? templateOf(id) : null;
  // Лист 2+ — відповідь у треді першого: тема в нього «Re: …» першого листа, не своя.
  const position = index ?? campaign?.steps.length ?? 0;
  const followUp = !library && position > 0;
  page.editor = {
    // Лист цієї кампанії й цього кроку: інший лист — інше вікно, набране між ними не переходить.
    key: library ? `template|${template?.id || "new"}` : `letter|${campaign.id}|${position}`, campaignId: library ? null : campaign.id,
    index, position, library, followUp, templateId: template?.id || null,
    name: template?.name || "",
    subject: template?.subject || "",
    body: template?.body || (ab ? "" : ""),
    menu: null, preview: null, notice: ab ? "A/B: впишіть у тему чи речення варіанти в дужках — {Варіант 1|Варіант 2}. Кожна людина отримає один; у «Параметрах відправки» — кому їх показувати." : "", tone: "", busy: false, lastField: "body"
  };
  page.editor.saved = editorText(page.editor);
  renderCampaignsPage();
  window.setTimeout(() => rootEl()?.querySelector(ab || !template ? "[data-mc-editor=subject]" : "[data-mc-editor=body]")?.focus(), 0);
}

function editorHtml() {
  const editor = page.editor;
  if (!editor) return "";
  const title = editor.library ? (editor.templateId ? "Шаблон листа" : "Новий шаблон") : `Лист ${editor.position + 1}`;
  const variables = page.variables;
  const menu = editor.menu === "variable" ? `<div class="mc-dropdown" role="menu">
      <button type="button" role="menuitem" data-mc-insert="{Варіант 1|Варіант 2}">Спінтакс — варіанти<code>{А|Б}</code></button>
      <div class="mc-dropdown-sep"></div>
      ${variables.map((variable) => `<button type="button" role="menuitem" data-mc-insert="{{${escapeAttr(variable.name)}}}">${escapeHtml(variable.label)}<code>{{${escapeHtml(variable.name)}}}</code></button>`).join("")}
      <div class="mc-dropdown-sep"></div>
      <span class="mc-dropdown-note">Заміна для порожньої змінної: <code>{{first_name|there}}</code>. Порожня без заміни — лист цій людині не піде.</span>
    </div>`
    : editor.menu === "template" ? `<div class="mc-dropdown" role="menu">
      ${libraryTemplates().length ? libraryTemplates().map((template) => `<button type="button" role="menuitem" data-mc-use-template="${escapeAttr(template.id)}"><i data-lucide="file-text"></i>${escapeHtml(template.name || template.subject)}</button>`).join("") : '<span class="mc-dropdown-note">У бібліотеці ще немає шаблонів.</span>'}
    </div>`
      : editor.menu === "unsubscribe" ? `<div class="mc-dropdown mc-dropdown-wide" role="note">
      <span class="mc-dropdown-note">Посилання для відписки додається саме: заголовки List-Unsubscribe і List-Unsubscribe-Post (кнопка «Відписатися» в Gmail, одним кліком) і рядок під підписом з посиланням на домен пошти. Вставляти його в текст не треба.</span>
    </div>` : "";
  const preview = editor.preview;
  return `<div class="mc-modal-backdrop" data-key="editor-backdrop" data-mc="editor-close"></div>
    <section class="mc-modal mc-editor" data-key="${escapeAttr(editor.key)}" role="dialog" aria-modal="true" aria-label="${escapeAttr(title)}">
      <header><h2>${escapeHtml(title)}</h2><button type="button" class="icon-button" data-mc="editor-close" aria-label="Закрити"><i data-lucide="x"></i></button></header>
      ${editor.library ? `<input class="mc-editor-name" data-mc-editor="name" placeholder="Назва шаблону — бачите лише ви" value="${escapeAttr(editor.name)}" />` : ""}
      <div class="mc-editor-frame">
        ${editor.followUp
          ? `<div class="mc-subject"><b>Тема:</b><span>Re: ${escapeHtml(firstSubject() || "тема першого листа")}</span><small class="mc-subtle">відповідь у тому ж треді — тема не змінюється</small></div>`
          : `<label class="mc-subject"><b>Тема:</b><input data-mc-editor="subject" placeholder="Коротко й по-людськи" value="${escapeAttr(editor.subject)}" /></label>`}
        <div class="mc-editor-toolbar">
          <div class="mc-tool"><button type="button" data-mc-menu-tool="template"><i data-lucide="file-text"></i><span>Шаблон</span><i data-lucide="chevron-down"></i></button>${editor.menu === "template" ? menu : ""}</div>
          <div class="mc-tool"><button type="button" data-mc-menu-tool="variable" class="${editor.menu === "variable" ? "is-open" : ""}"><i data-lucide="braces"></i><span>Змінна</span><i data-lucide="chevron-${editor.menu === "variable" ? "up" : "down"}"></i></button>${editor.menu === "variable" ? menu : ""}</div>
          <div class="mc-tool"><button type="button" data-mc-menu-tool="unsubscribe"><i data-lucide="mail-x"></i><span>Посилання для відписки</span></button>${editor.menu === "unsubscribe" ? menu : ""}</div>
          <span class="mc-plain" title="Лист іде однією частиною text/plain: без HTML, без пікселя відкриттів, без переписаних посилань"><i data-lucide="type"></i>Лише простий текст</span>
        </div>
        <textarea data-mc-editor="body" placeholder="Напишіть або вставте текст листа. Форматування з Google Docs знімається при збереженні.">
${escapeHtml(editor.body)}</textarea>
      </div>
      ${editor.notice ? `<p class="esp-notice ${editor.tone}">${escapeHtml(editor.notice)}</p>` : ""}
      ${page.liveSend ? "" : '<p class="mc-subtle mc-test-note"><i data-lucide="lock"></i> «Надіслати тест собі» неактивна: справжню відправку ще не ввімкнено (ESP_LIVE_SEND, після приймання ESP 11). Поки — «Переглянути й перевірити»: лист такий, як піде.</p>'}
      ${preview ? `<div class="mc-editor-preview">${preview.ok
        ? `<dl class="mc-letter-head"><div><dt>Кому</dt><dd>${escapeHtml(preview.to)}</dd></div><div><dt>Тема</dt><dd>${escapeHtml(preview.subject)}</dd></div></dl><pre>${escapeHtml(preview.text)}</pre><small class="mc-subtle">${escapeHtml(preview.contentType)} · ${preview.bytes} байт · з підписом і відпискою, як піде · нічого не надіслано</small>`
        : preview.draft
          ? `${holeWarning(preview)}<dl class="mc-letter-head"><div><dt>Кому</dt><dd>${escapeHtml(preview.to)}</dd></div><div><dt>Тема</dt><dd>${markedHtml(editor.followUp ? `Re: ${preview.draft.subject}` : preview.draft.subject)}</dd></div></dl><pre>${markedHtml(preview.draft.body)}</pre>`
          : `<p class="esp-notice is-bad">${escapeHtml(preview.error || "Такий лист не піде.")}</p>`}</div>` : ""}
      <footer>
        <button type="button" class="primary-button" data-mc="editor-save" ${editor.busy ? "disabled" : ""}><i data-lucide="save"></i><span>${editor.busy ? "Зберігаємо..." : "Зберегти"}</span></button>
        <div class="mc-toolbar-spacer"></div>
        <button type="button" data-mc="editor-preview" ${editor.busy ? "disabled" : ""}><i data-lucide="eye"></i><span>Переглянути й перевірити</span></button>
        <button type="button" data-mc="editor-test" ${editor.busy || !page.liveSend ? "disabled" : ""} title="${escapeAttr(page.liveSend ? `Лист піде вам на ${myEmail()} з ${sampleMailbox()}, через ті самі перевірки, що й справжні` : "Справжню відправку ще не ввімкнено (ESP_LIVE_SEND, після приймання ESP 11) — тест на вашу пошту з'явиться разом із нею")}"><i data-lucide="send"></i><span>Надіслати тест собі</span></button>
        ${editor.library ? "" : `<button type="button" data-mc="editor-save-template" ${editor.busy ? "disabled" : ""}><i data-lucide="bookmark-plus"></i><span>Зберегти як шаблон</span></button>`}
      </footer>
    </section>`;
}

/** Тема першого листа кампанії — її в треді продовжують наступні. */
function firstSubject() {
  const first = current()?.steps[0];
  return first ? templateOf(first.templateId)?.subject || "" : "";
}

/** Набране вже в стані (onInput); тут — лише тема, яку лист бере з першого. */
function readEditor() {
  const editor = page.editor;
  // Збережена тема наступного листа — тема першого: лист у треді все одно
  // піде з «Re: …» першого, а шаблон без теми не зберігається.
  if (editor?.followUp) editor.subject = firstSubject() || editor.subject || "Follow-up";
}

function insertIntoEditor(text) {
  const editor = page.editor;
  const field = rootEl()?.querySelector(`[data-mc-editor=${editor.lastField === "subject" ? "subject" : "body"}]`);
  if (!field) return;
  const start = field.selectionStart ?? field.value.length;
  const end = field.selectionEnd ?? start;
  field.value = `${field.value.slice(0, start)}${text}${field.value.slice(end)}`;
  editor[editor.lastField === "subject" ? "subject" : "body"] = field.value;
  editor.menu = null;
  renderCampaignsPage();
  const again = rootEl()?.querySelector(`[data-mc-editor=${editor.lastField === "subject" ? "subject" : "body"}]`);
  again?.focus();
  again?.setSelectionRange(start + text.length, start + text.length);
}

const REMOVED_LABEL = { html: "HTML-теги", styles: "стилі", nbsp: "нерозривні пробіли", invisible: "невидимі символи", entities: "HTML-сутності" };

async function saveEditor({ asTemplate = false } = {}) {
  readEditor();
  const editor = page.editor;
  if (!editor || editor.busy) return;
  editor.busy = true;
  renderCampaignsPage();
  // Поки зберігається, можна писати далі: збереженим стає саме те, що пішло.
  const { name: title, subject, body } = editor;
  const sent = editorText(editor);
  const keep = (saved) => {
    // Читання, почате до цього запису, старого листа вже не поверне.
    turn.next();
    if (saved.templates) page.templates = saved.templates;
    else page.templates = [...page.templates.filter((row) => row.id !== saved.template.id), saved.template];
  };
  try {
    let saved;
    if (asTemplate) {
      const name = window.prompt("Назва шаблону:", subject.slice(0, 60));
      if (!name?.trim()) { editor.busy = false; renderCampaignsPage(); return; }
      page.wrote = true;
      saved = await api("/api/esp/templates", { method: "POST", body: JSON.stringify({ name, subject, body }) });
      keep(saved);
      editor.notice = `Збережено в бібліотеку як «${saved.template.name}».`;
    } else if (editor.library) {
      page.wrote = true;
      saved = await api("/api/esp/templates", { method: editor.templateId ? "PATCH" : "POST", body: JSON.stringify({ id: editor.templateId, name: title || subject, subject, body }) });
      keep(saved);
      editor.templateId = saved.template.id;
      editor.saved = sent;
      editor.notice = "Шаблон збережено.";
    } else {
      const id = editor.campaignId;
      const campaign = byId(id);
      if (!campaign) throw new Error("Цієї кампанії вже нема. Текст можна зберегти як шаблон.");
      const own = editor.templateId && templateOf(editor.templateId)?.campaignId === id;
      page.wrote = true;
      saved = await api("/api/esp/templates", {
        method: own ? "PATCH" : "POST",
        body: JSON.stringify({ id: own ? editor.templateId : undefined, name: `${campaign.name} — лист ${(editor.index ?? campaign.steps.length) + 1}`, subject, body, campaignId: id })
      });
      keep(saved);
      // Уже записаний лист при повторі правиться, а не створюється вдруге.
      editor.templateId = saved.template.id;
      if (!own || editor.unlinked) {
        // Новий лист — або копія шаблону з бібліотеки: у крок іде власний лист кампанії.
        editor.unlinked = true;
        await saveSteps(id, (steps) => {
          const next = steps.map((step) => ({ ...step }));
          if (editor.index === null) next.push({ templateId: saved.template.id, delayDays: editor.delay ?? (next.length ? 3 : 0) });
          else next[editor.index].templateId = saved.template.id;
          return next;
        });
        editor.unlinked = false;
        if (editor.index === null) editor.index = byId(id).steps.length - 1;
      }
      editor.saved = sent;
      editor.notice = "Збережено.";
    }
    const removed = (saved.removed || []).map((key) => REMOVED_LABEL[key] || key);
    if (removed.length) editor.notice += ` Прибрано: ${removed.join(", ")} — у листі лише простий текст.`;
    editor.tone = "is-ok";
    page.previews = {};
    page.previewKey = "";
    editor.busy = false;
    renderCampaignsPage();
    await loadCampaignsPage();
  } catch (error) {
    editor.notice = error.message || "Не вдалося зберегти.";
    editor.tone = "is-bad";
    editor.busy = false;
    // Вікно вже закрили — про збій каже сторінка.
    if (page.editor !== editor) Object.assign(page, { notice: `Лист не збережено: ${editor.notice}`, noticeTone: "is-bad" });
    renderCampaignsPage();
    void loadCampaignsPage();
  }
}

function sampleLead() {
  const person = people().find((row) => row.email === page.sampleEmail) || people()[0];
  return person ? { email: person.email, name: person.name, company: person.company, country: person.country } : { email: "olena@northwind.co.uk", name: "Olena Hrytsenko", company: "Northwind", country: "United Kingdom" };
}

function sampleMailbox() {
  return current()?.senders[0] || page.limits?.senders?.find((sender) => sender.status === "active")?.email || "sender@your-domain.com";
}

async function previewEditor() {
  readEditor();
  const editor = page.editor;
  if (!editor || editor.busy) return;
  const lead = sampleLead();
  try {
    const answer = await api("/api/esp/preview", { method: "POST", body: JSON.stringify({ subject: editor.subject, body: editor.body, lead, mailbox: sampleMailbox(), campaignId: current()?.id || null }) });
    editor.preview = { ...answer, to: lead.email, subject: editor.followUp && answer.ok ? `Re: ${answer.subject}` : answer.subject };
  } catch (error) {
    editor.preview = { ok: false, error: error.message };
  }
  renderCampaignsPage();
}

function myEmail() {
  return authState?.user?.email || "вашу пошту";
}

async function sendTest() {
  readEditor();
  const editor = page.editor;
  if (!editor || editor.busy) return;
  editor.busy = true;
  renderCampaignsPage();
  try {
    const answer = await api("/api/esp/test-send", { method: "POST", body: JSON.stringify({ subject: editor.subject, body: editor.body, lead: sampleLead(), mailbox: sampleMailbox(), campaignId: current()?.id || null }) });
    editor.notice = answer.ok ? `Тест надіслано на ${answer.to} з ${answer.mailbox}.` : answer.error || "Тест не пішов.";
    editor.tone = answer.ok ? "is-ok" : "is-bad";
  } catch (error) {
    editor.notice = error.message || "Тест не пішов.";
    editor.tone = "is-bad";
  }
  editor.busy = false;
  renderCampaignsPage();
}

/** З чого складено перегляд: змінилось щось одне — листи читаються знову. */
function previewKeyOf(campaign) {
  return JSON.stringify([campaign.id, sampleLead(), sampleMailbox(), campaign.signature || null, campaign.steps.map((step) => [step.templateId, templateOf(step.templateId)?.subject, templateOf(step.templateId)?.body])]);
}

/** Листи одній людині — разом; кожен стає на своє місце, щойно прийшов. Крок не міняється. */
async function previewAll() {
  const campaign = current();
  if (!campaign) return;
  const mine = previewTurn.next();
  const lead = sampleLead();
  const mailbox = sampleMailbox();
  page.previewKey = previewKeyOf(campaign);
  // Інша людина — чужих листів під її ім'ям не лишаємо.
  if (page.previewLead !== lead.email) page.previews = {};
  page.previewLead = lead.email;
  page.previewing = true;
  renderCampaignsPage();
  await Promise.all(campaign.steps.map(async (step) => {
    const answer = await api("/api/esp/preview", { method: "POST", body: JSON.stringify({ templateId: step.templateId, lead, mailbox, campaignId: campaign.id }) })
      .catch((error) => ({ ok: false, error: error.message }));
    if (!previewTurn.is(mine)) return;
    page.previews[step.templateId] = answer;
    drawSoon();
  }));
  if (!previewTurn.is(mine)) return;
  page.previewing = false;
  if (!page.sampleEmail && campaign.steps.every((step) => page.previews[step.templateId]?.ok || page.previews[step.templateId]?.draft)) rememberRead(PREVIEWS + campaign.id, { letters: lettersOf(campaign), lead, previews: { ...page.previews } });
  drawSoon();
}

/** Те, що крок читає сам, — раз на відкриття; після збою наступне читання лише по «Повторити». */
function readForStep(campaign) {
  if (page.step === "recipients" && campaign.state !== "done" && !page.pick.foldersAsked) void loadPickFolders();
  // «Перевірка» одразу показує листи першому одержувачу — не по кнопці.
  const ready = peopleLoaded() && page.known.templates && (campaign.senders.length > 0 || page.known.limits);
  if (page.step === "review" && campaign.steps.length && ready && page.previewKey !== previewKeyOf(campaign)) void previewAll();
}

// ── малювання ────────────────────────────────────────────────────────────────

export function renderCampaignsPage() {
  window.clearTimeout(drawTimer);
  drawTimer = null;
  const root = rootEl();
  if (!root) return;
  if (page.denied) {
    page.editor = null;
    return patchHtml(root, `<div class="empty-state">${escapeHtml(page.error)}</div>`);
  }
  const campaign = current();
  const main = campaign ? builderHtml(campaign) : page.openId && !page.known.campaigns ? builderFrameHtml() : listHtml();
  patchHtml(root, `${main}${chooserHtml()}${editorHtml()}`);
  root.classList.toggle("is-builder", Boolean(campaign));
  refreshIcons(root);
  if (campaign) readForStep(campaign);
}

function exportCsv() {
  const rows = page.campaigns.filter((campaign) => !page.selected.size || page.selected.has(campaign.id));
  const cell = (value) => `"${String(value ?? "").replace(/"/g, '""')}"`;
  const lines = [["Кампанія", "Стан", "Створено", "Одержувачів", "Листів у ланцюжку", "Надіслано", "Відповіді", "Bounce", "Відписки", "Пошти"].map(cell).join(",")]
    .concat(rows.map((campaign) => [campaign.name, STATE_LABEL[campaign.state], campaign.createdAt, campaign.people, campaign.steps.length, campaign.sent, campaign.replied, campaign.bounced, campaign.unsubscribed, campaign.senders.join(" ")].map(cell).join(",")));
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([`﻿${lines.join("\n")}`], { type: "text/csv;charset=utf-8" }));
  link.download = `campaigns-${new Date().toISOString().slice(0, 10)}.csv`;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

// ── дії ──────────────────────────────────────────────────────────────────────

async function changeState(id, state) {
  const campaign = byId(id);
  // Лише та кампанія, що на екрані.
  if (!campaign || (page.openId && page.openId !== id)) return;
  if (state === "done" && !window.confirm(`Завершити «${campaign?.name}»? Ті, хто ще в ланцюжку, більше нічого з неї не отримають.`)) return;
  page.menuFor = null;
  await act(async () => {
    await api("/api/esp/campaigns/state", { method: "POST", body: JSON.stringify({ id, state }) });
    // Кнопка міняється одразу: другий клік не запускає вдруге.
    const now = byId(id);
    if (now) now.state = state;
  },
    { success: { running: "Кампанію запущено: ланцюжок братиме її людей у вікна відправки.", paused: "Кампанію поставлено на паузу.", done: "Кампанію завершено." }[state] });
}

async function deleteCampaigns(ids) {
  const names = ids.map((id) => `«${byId(id)?.name}»`).join(", ");
  if (!window.confirm(`Видалити ${ids.length === 1 ? "кампанію" : `${ids.length} кампанії`} ${names}? Разом з людьми й листами цієї кампанії. Відмінити не можна.`)) return;
  page.menuFor = null;
  await act(async () => {
    for (const id of ids) {
      await api(`/api/esp/campaigns?id=${encodeURIComponent(id)}`, { method: "DELETE" });
      page.campaigns = page.campaigns.filter((campaign) => campaign.id !== id);
    }
    ids.forEach((id) => page.selected.delete(id));
  }, { success: ids.length === 1 ? "Кампанію видалено." : `Видалено кампаній: ${ids.length}.` });
}

async function archiveCampaigns(ids, archived) {
  page.menuFor = null;
  await act(async () => {
    for (const id of ids) await api("/api/esp/campaigns/archive", { method: "POST", body: JSON.stringify({ id, archived }) });
    ids.forEach((id) => { const campaign = byId(id); if (campaign) campaign.archived = archived; });
    ids.forEach((id) => page.selected.delete(id));
  }, { success: archived ? `В архіві: ${ids.length}. Папка «Архів» зліва.` : "Повернуто з архіву." });
}

async function copyCampaign(id) {
  const source = byId(id);
  if (!page.known.templates) {
    Object.assign(page, { notice: "Листи ще читаються — спробуйте за мить.", noticeTone: "", menuFor: null, chooser: null });
    return renderCampaignsPage();
  }
  const letters = source.steps.map((step) => templateOf(step.templateId)).filter(Boolean);
  await createCampaign({ name: `${source.name} (копія)`, letters, steps: source.steps, senders: source.senders, spinMode: source.spinMode, signature: source.signature || null, zone: source.zone || "" });
}

async function removeLetter(index) {
  const campaign = current();
  if (!window.confirm(`Прибрати лист ${index + 1} з ланцюжка?`)) return;
  await act(() => saveSteps(campaign.id, (steps) => steps.filter((_, at) => at !== index).map((step, at) => ({ ...step, delayDays: at ? step.delayDays : 0 }))), { success: "Лист прибрано." });
}

async function setDelay(index, value) {
  const campaign = current();
  const delays = draftOf(campaign.id).delays;
  const days = Math.max(0, Math.min(30, Number(value) || 0));
  delays[index] = days;
  await act(async () => {
    try {
      await saveSteps(campaign.id, (steps) => steps.map((step, at) => (at === index ? { ...step, delayDays: days } : step)));
    } finally {
      if (delays[index] === days) delete delays[index];
    }
  }, { success: `Затримку перед листом ${index + 1} збережено.` });
}

function onClick(event) {
  const target = event.target;
  const button = target.closest("button, [data-mc]");
  if (!button) {
    if (page.menuFor) { page.menuFor = null; renderCampaignsPage(); }
    return;
  }
  if (button.dataset.mcPickAll) {
    // «усі» — уся кількість провайдера в поле; сума на кнопці — як при введенні руками.
    const input = button.parentElement.querySelector("[data-mc-input=pick-quota]");
    input.value = button.dataset.max;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    return undefined;
  }
  const action = button.dataset.mc;
  const editor = page.editor;

  if (button.dataset.mcFolder) { page.folder = button.dataset.mcFolder; page.menuFor = null; return renderCampaignsPage(); }
  if (button.dataset.mcExpand) {
    const id = button.dataset.mcExpand;
    if (page.expanded.has(id)) page.expanded.delete(id); else page.expanded.add(id);
    return renderCampaignsPage();
  }
  if (button.dataset.mcMenu) { page.menuFor = page.menuFor === button.dataset.mcMenu ? null : button.dataset.mcMenu; return renderCampaignsPage(); }
  if (button.dataset.mcOpen) {
    if (!mayLeave()) return undefined;
    enter(button.dataset.mcOpen, byId(button.dataset.mcOpen)?.state === "draft" ? "sequence" : "review");
    writeRoute();
    renderCampaignsPage();
    return loadCampaignsPage();
  }
  if (button.dataset.mcState) return changeState(button.dataset.id, button.dataset.mcState);
  if (button.dataset.mcCopy) return copyCampaign(button.dataset.mcCopy);
  if (button.dataset.mcDelete) return deleteCampaigns([button.dataset.mcDelete]);
  if (button.dataset.mcArchive) return archiveCampaigns([button.dataset.id], button.dataset.mcArchive === "1");
  if (button.dataset.mcStep) return goStep(button.dataset.mcStep);
  if (button.dataset.mcEdit !== undefined) return openEditor({ index: Number(button.dataset.mcEdit) });
  if (button.dataset.mcAb !== undefined) return openEditor({ index: Number(button.dataset.mcAb), ab: true });
  if (button.dataset.mcRemove !== undefined) return removeLetter(Number(button.dataset.mcRemove));
  if (button.dataset.mcFromTemplate) {
    const template = templateOf(button.dataset.mcFromTemplate);
    return createCampaign({ name: template.name || draftName(), letters: [template] });
  }
  if (button.dataset.mcTemplateEdit) return openEditor({ templateId: button.dataset.mcTemplateEdit, library: true });
  if (button.dataset.mcTemplateDelete) {
    const template = templateOf(button.dataset.mcTemplateDelete);
    if (!window.confirm(`Видалити шаблон «${template?.name || template?.subject}»? Кампанії, що вже з нього створені, мають власні копії й не зміняться.`)) return;
    return act(() => api(`/api/esp/templates?id=${encodeURIComponent(template.id)}`, { method: "DELETE" }), { success: "Шаблон видалено." });
  }
  if (button.dataset.mcMenuTool && editor) { readEditor(); editor.menu = editor.menu === button.dataset.mcMenuTool ? null : button.dataset.mcMenuTool; return renderCampaignsPage(); }
  if (button.dataset.mcInsert && editor) return insertIntoEditor(button.dataset.mcInsert);
  if (button.dataset.mcUseTemplate && editor) {
    const template = templateOf(button.dataset.mcUseTemplate);
    readEditor();
    if ((editor.subject || editor.body) && !window.confirm("Замінити тему й текст листа шаблоном?")) return;
    Object.assign(editor, { subject: template.subject, body: template.body, menu: null, notice: `Вставлено шаблон «${template.name || template.subject}» — у кампанії буде її власна копія.`, tone: "" });
    return renderCampaignsPage();
  }

  switch (action) {
    case "create":
      if (readSkipChooser()) return createCampaign();
      page.chooser = { mode: "choose" };
      return renderCampaignsPage();
    case "chooser-close": page.chooser = null; return renderCampaignsPage();
    case "chooser-template": page.chooser = { mode: "template" }; return renderCampaignsPage();
    case "chooser-back": page.chooser = { mode: "choose" }; return renderCampaignsPage();
    case "chooser-scratch": return createCampaign();
    case "export": return exportCsv();
    case "bulk-delete": return deleteCampaigns(chosenCampaigns().filter(deletable).map((campaign) => campaign.id));
    case "bulk-archive": return archiveCampaigns(chosenCampaigns().filter((campaign) => !campaign.archived && campaign.state !== "running").map((campaign) => campaign.id), true);
    case "bulk-clear": page.selected.clear(); return renderCampaignsPage();
    case "add-mailbox": return openAddMailbox();
    case "halt-on": {
      const reason = window.prompt("«Стоп усе»: чому зупиняємо всю відправку?");
      if (!reason?.trim()) return;
      return act(() => api("/api/esp/halt", { method: "POST", body: JSON.stringify({ on: true, reason }) }), { success: "Відправку зупинено для всієї системи." });
    }
    case "halt-off":
      if (!window.confirm("Відновити відправку для всієї системи?")) return;
      return act(() => api("/api/esp/halt", { method: "POST", body: JSON.stringify({ on: false }) }), { success: "Відправку відновлено." });
    case "alert-prev": page.alertIndex = (page.alertIndex - 1 + page.alerts.length) % page.alerts.length; return renderCampaignsPage();
    case "alert-next": page.alertIndex = (page.alertIndex + 1) % page.alerts.length; return renderCampaignsPage();
    case "select-all": {
      const rows = visibleCampaigns();
      const all = rows.every((campaign) => page.selected.has(campaign.id));
      rows.forEach((campaign) => (all ? page.selected.delete(campaign.id) : page.selected.add(campaign.id)));
      return renderCampaignsPage();
    }
    case "back":
      if (!mayLeave()) return undefined;
      enter(null);
      writeRoute();
      renderCampaignsPage();
      return loadCampaignsPage();
    case "add-letter":
      openEditor({});
      if (page.editor) page.editor.delay = button.dataset.delay ? 3 : (current()?.steps.length ? 3 : 0);
      return undefined;
    case "template-new": return openEditor({ library: true });
    case "editor-close":
      if (target.closest(".mc-editor") && !target.closest("[data-mc=editor-close]")) return undefined;
      return closeEditor();
    case "editor-save": return saveEditor();
    case "editor-save-template": return saveEditor({ asTemplate: true });
    case "editor-preview": return previewEditor();
    case "editor-test": return sendTest();
    case "preview-all": return page.step === "review" ? previewAll() : goStep("review");
    case "retry": return loadCampaignsPage();
    case "folders-retry": return loadPickFolders();
    case "plan": {
      const id = page.openId;
      return act(async () => {
        const plan = await api("/api/esp/campaigns/plan").catch((error) => ({ error: error.message }));
        if (page.openId === id) page.plan = plan;
      }, { reload: false });
    }
    default: return undefined;
  }
}

function onInput(event) {
  const input = event.target;
  if (input.dataset.mcInput === "pick-quota") {
    // Без перемальовування — лише сума на кнопці: курсор лишається в полі.
    const value = Math.max(0, Math.min(Number(input.max) || 0, Math.floor(Number(input.value) || 0)));
    if (value) page.pick.quotas[input.dataset.key] = value; else delete page.pick.quotas[input.dataset.key];
    const button = rootEl()?.querySelector("[data-mc-pick-submit]");
    const total = pickTotal();
    if (button) {
      button.disabled = Boolean(page.busy || page.pick.loading || !total);
      button.querySelector("span").textContent = `Додати в кампанію${total ? ` (${total})` : ""}`;
    }
    return undefined;
  }
  if (input.dataset.mcInput === "search") {
    page.search = input.value;
    return renderCampaignsPage();
  }
  // Кожна літера — одразу в стані свого листа й своєї кампанії.
  if (input.dataset.mcEditor && page.editor) { page.editor[input.dataset.mcEditor] = input.value; return undefined; }
  if (input.dataset.mcInput === "people" && page.openId) draftOf(page.openId).peopleText = input.value;
  if (input.dataset.mcInput === "name" && page.openId) draftOf(page.openId).name = input.value;
  keepForm(input);
  return undefined;
}

async function onChange(event) {
  const input = event.target;
  keepForm(input);
  if (input.dataset.mcPickSplit) {
    if (input.checked) page.pick.split.add(input.dataset.mcPickSplit); else page.pick.split.delete(input.dataset.mcPickSplit);
    return undefined;
  }
  if (input.dataset.mcInput === "pick-folder") {
    Object.assign(page.pick, { folder: input.value, quotas: {}, providers: null });
    return loadPickProviders();
  }
  if (input.dataset.mcSelect) {
    if (input.checked) page.selected.add(input.dataset.mcSelect); else page.selected.delete(input.dataset.mcSelect);
    return renderCampaignsPage();
  }
  if (input.dataset.mcInput === "skip-chooser") {
    try { window.localStorage.setItem(SKIP_CHOOSER_KEY, input.checked ? "1" : "0"); } catch {}
    return undefined;
  }
  if (input.dataset.mcInput === "name") {
    const campaign = current();
    if (!campaign) return undefined;
    const draft = draftOf(campaign.id);
    const typed = input.value;
    const name = typed.trim();
    if (!name || name === campaign.name) { draft.name = null; input.value = campaign.name; return undefined; }
    return act(async () => {
      await saveCampaign(campaign.id, { name });
      if (draft.name === typed) draft.name = null;
    }, { success: "Назву збережено." });
  }
  if (input.dataset.mcSenderTag !== undefined) {
    // Без перемальовування: позначки, ще не збережені, лишаються як є.
    page.senderTag = input.value;
    const campaign = current();
    const form = input.closest("[data-mc-form=sending]");
    for (const label of form?.querySelectorAll(".mc-sender") || []) {
      const box = label.querySelector("input[name=sender]");
      const sender = { email: box.value, tags: label.dataset.mcSenderTags ? label.dataset.mcSenderTags.split("|") : [] };
      label.hidden = senderHidden(sender, { senders: [...(campaign?.senders || []), ...(box.checked ? [box.value] : [])] }, page.senderTag);
    }
    return undefined;
  }
  if (input.dataset.mcDelay !== undefined) return setDelay(Number(input.dataset.mcDelay), input.value);
  if (input.dataset.mcInput === "sample") { page.sampleEmail = input.value; return renderCampaignsPage(); }
  if (input.dataset.mcInput === "people-file" && input.files?.[0]) {
    const draft = draftOf(page.openId);
    draft.peopleText = await input.files[0].text();
    // Той самий файл можна вибрати ще раз.
    input.value = "";
    return renderCampaignsPage();
  }
  return undefined;
}

async function onSubmit(event) {
  const form = event.target.closest("[data-mc-form]");
  if (!form) return;
  event.preventDefault();
  const campaign = current();
  // Enter у полі надсилає форму й тоді, коли кнопку вимкнено.
  if (!campaign || page.busy) return;
  const draft = draftOf(campaign.id);
  if (form.dataset.mcForm === "pick") {
    const quotas = { ...page.pick.quotas };
    if (!page.pick.folder || page.pick.loading || !pickTotal()) return;
    const others = new Set(splitCampaigns().map((row) => row.id));
    const split = [...page.pick.split].filter((id) => others.has(id));
    const here = () => page.openId === campaign.id;
    await act(async () => {
      try {
        const result = await api("/api/esp/campaigns/leads-by-provider", { method: "POST", body: JSON.stringify({ id: campaign.id, campaigns: split, folder: page.pick.folder, quotas }) });
        if (here()) page.peopleResult = result;
      } catch (error) {
        if (error.payload?.short && here()) page.peopleResult = { added: 0, skipped: [], waiting: [], rejected: [], short: error.payload.short };
        throw error;
      }
      if (here()) page.pick.quotas = {};
    }, { success: "" });
    return here() ? loadPickProviders() : undefined;
  }
  if (form.dataset.mcForm === "people") {
    const text = form.querySelector("[data-mc-input=people]").value;
    if (!text.trim()) return;
    return act(async () => {
      const result = await api("/api/esp/campaigns/leads", { method: "POST", body: JSON.stringify({ id: campaign.id, text }) });
      if (page.openId === campaign.id) page.peopleResult = result;
      if (draft.peopleText === text) draft.peopleText = "";
    }, { success: "" });
  }
  if (form.dataset.mcForm === "sending") {
    // Без списку пошт форма порожня: збереження стерло б обрані.
    if (!page.limits) return;
    const sent = sendingOf(form, campaign);
    const data = new FormData(form);
    const senders = data.getAll("sender");
    const spinMode = data.get("spinMode");
    const zone = data.get("zone");
    const patch = { senders, ...(spinMode && peopleLoaded() && !started() ? { spinMode } : {}), ...(zone !== null ? { zone } : {}) };
    return act(async () => {
      await saveCampaign(campaign.id, patch);
      if (same(draft.sending, sent)) draft.sending = null;
    }, { success: "Параметри відправки збережено." });
  }
  if (form.dataset.mcForm === "campaign-signature") {
    const data = Object.fromEntries(new FormData(form).entries());
    const sent = signatureFrom(data);
    return act(async () => {
      await saveCampaign(campaign.id, { signature: String(data.company || "").trim() ? data : null });
      if (same(draft.signature, sent)) draft.signature = null;
    }, { success: String(data.company || "").trim() ? "Підпис кампанії збережено." : "Підпис кампанії прибрано — без компанії її не запустити." });
  }
  return undefined;
}

const root = document.getElementById("mailCampaignsRoot");
root?.addEventListener("click", (event) => void onClick(event));
// Hover tips that show at once and are not clipped by the table's scroll box.
let tipBox = null;
root?.addEventListener("mouseover", (event) => {
  const target = event.target.closest?.("[data-mc-tip]");
  if (!target || !target.dataset.mcTip) { tipBox?.remove(); tipBox = null; return; }
  tipBox ||= Object.assign(document.createElement("div"), { className: "mc-tip" });
  tipBox.textContent = target.dataset.mcTip;
  document.body.append(tipBox);
  const box = target.getBoundingClientRect();
  tipBox.style.top = `${Math.round(box.bottom + 6)}px`;
  tipBox.style.left = `${Math.round(Math.max(8, Math.min(window.innerWidth - tipBox.offsetWidth - 8, box.left)))}px`;
});
root?.addEventListener("mouseleave", () => { tipBox?.remove(); tipBox = null; });
root?.addEventListener("input", onInput);
root?.addEventListener("change", (event) => void onChange(event));
root?.addEventListener("submit", (event) => void onSubmit(event));
root?.addEventListener("focusin", (event) => {
  const field = event.target.dataset?.mcEditor;
  if (page.editor && (field === "subject" || field === "body")) page.editor.lastField = field;
});
document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape" || !rootEl()?.offsetParent) return;
  if (page.editor) closeEditor(); else if (page.chooser) { page.chooser = null; renderCampaignsPage(); }
});
// Закрити чи оновити вкладку з незбереженим — браузер перепитає сам.
window.addEventListener("beforeunload", (event) => { if (unsaved().length) event.preventDefault(); });
