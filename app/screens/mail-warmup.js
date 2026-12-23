// Прогрів пошт — наші пошти Workspace пишуть одна одній (esp/mail-warmup.mjs):
// живі листи за розкладом, частина — з відповіддю в тому ж треді, лист зі спаму
// виймається у вхідні й позначається важливим, обсяг росте з днями. Тут —
// таблиця пошт зі «Старт» і «Пауза», що зараз заважає (банер), і журнал.
// Листи прогріву не потрапляють у кампанії, звіти й «Вхідні».

import { onCacheReset } from "../cache.js";
import { answerTurn, api, escapeAttr, escapeHtml, onScreen, patchHtml, refreshIcons, uaPlural } from "../core.js";
import { accountActionsHtml, accountNotesHtml, accountsNoticeHtml, addButtonHtml, addDialogHtml, afterAccountsRender, bindAccounts, loadAccounts, noteWrite, onAccountsChange, readAccountsReturn, readPage, tagEditorHtml } from "./mail-accounts.js";

const STATUS = {
  running: ["іде", "tone-live"], paused: ["на паузі", "tone-warn"], never: ["не запущено", "tone-muted"], blocked: ["не можна", "tone-bad"], removed: ["не гріється", "tone-muted"]
};

/**
 * `busy` — адреси, над якими зараз іде дія (і «plan», «all»): решта рядків працює далі.
 * `pending` — вибране в рядку, доки сервер не відповів; `refusals` — відмова біля своєї пошти;
 * `planDraft` — набрані, але не збережені числа плану.
 */
const emptyState = () => ({ data: null, error: "", denied: false, notice: "", tone: "", busy: new Set(), pending: new Map(), refusals: new Map(), planDraft: {}, refreshing: false, tag: null, open: null, history: {} });

export const mailWarmupState = emptyState();
const turn = answerTurn();
let session = 0;

// Інша людина в цій вкладці не бачить чужих пошт і чужих незавершених дій.
onCacheReset(() => {
  session += 1;
  turn.next();
  Object.assign(mailWarmupState, emptyState());
});

const isBusy = (key) => (mailWarmupState.busy.has(key) ? " disabled" : "");

// ── a mailbox's days, unfolded under its row (власник 16.10: «при натискані на
// пошту хочу щоб розгорталася статистика за весь час по днях скільки
// відправлено і скільки в спам») ──────────────────────────────────────────
const dayLabel = (date) => new Date(`${date}T12:00:00Z`).toLocaleDateString("uk-UA", { day: "numeric", month: "short", weekday: "short", timeZone: "UTC" });

function historyHtml(email) {
  const history = mailWarmupState.history[email];
  const failed = history?.error ? `<p class="esp-notice is-bad" data-key="history-error" role="alert">${escapeHtml(history.error)} <button type="button" class="text-button" data-warmup-history-again="${escapeAttr(email)}">Повторити</button></p>` : "";
  if (failed && !history.days) return failed;
  const head = '<thead><tr><th>День</th><th>Відправлено</th><th>Прогрів</th><th>Холодні</th><th title="Листи прогріву цього дня, що в інших наших пошт опинились у «Спамі»">У спам</th><th title="Скільки її листів прогрів вийняв зі спаму">Вийнято зі спаму</th><th title="Скільки відповідей прийшло на її листи">Відповідей їй</th></tr></thead>';
  if (!history) return `<div class="warmup-mail-history"><table>${head}<tbody><tr class="is-total"><td>За весь час</td>${'<td class="is-number">—</td>'.repeat(6)}</tr></tbody></table></div>`;
  if (!history.days.length) return `${failed}<div class="empty-state">Ця пошта ще нічого не надсилала.</div>`;
  const share = (spam, sent) => (sent ? `${Math.round((spam / sent) * 1000) / 10}%` : "—");
  const line = (row, label, cls = "") => {
    const warm = row.firsts + row.replies;
    return `<tr class="${cls}">
      <td>${label}</td>
      <td class="is-number"><b>${row.sent}</b></td>
      <td class="is-number">${warm}${row.replies ? `<small>${row.firsts} перших · ${row.replies} відповідей</small>` : ""}</td>
      <td class="is-number">${row.cold || "—"}</td>
      <td class="is-number"><span class="${row.inSpam ? "is-bad" : ""}"><b>${row.inSpam}</b></span><small>${share(row.inSpam, warm)}</small></td>
      <td class="is-number">${row.rescued || "—"}</td>
      <td class="is-number">${row.repliesReceived || "—"}</td>
    </tr>`;
  };
  return `${failed}<div class="warmup-mail-history">
    <table>
      ${head}
      <tbody>${line(history.total, "За весь час", "is-total")}${history.days.map((row) => line(row, escapeHtml(dayLabel(row.date)))).join("")}</tbody>
    </table>
  </div>`;
}

async function readHistory(email) {
  const mine = session;
  let answer;
  try {
    const data = await api(`/api/esp/warmup/history?email=${encodeURIComponent(email)}`);
    answer = { days: data.days || [], total: data.total };
  } catch (error) {
    answer = { error: error?.message || "Статистика не прочиталась." };
  }
  if (mine !== session) return;
  // Збій не стирає вже показаних днів.
  mailWarmupState.history[email] = answer.error ? { ...mailWarmupState.history[email], ...answer } : answer;
  if (mailWarmupState.open === email) renderMailWarmup();
}

function toggleHistory(email) {
  mailWarmupState.open = mailWarmupState.open === email ? null : email;
  renderMailWarmup();
  if (mailWarmupState.open) void readHistory(email);
}

// Mailbox tags: the page shows every mailbox by default — grouped by domain
// (owner 14.10); the filter narrows it, «Запустити всі» starts what it shows.
function tagFilter() {
  return mailWarmupState.tag !== null ? mailWarmupState.tag : "";
}

function shownRows(data) {
  const tag = tagFilter(data);
  return data.rows.map((row) => ({ ...row, ...mailWarmupState.pending.get(row.email) })).filter((row) => !tag || (tag === "-" ? !(row.tags || []).length : (row.tags || []).includes(tag)));
}

/** Кого запустить «Запустити всі»: показані фільтром, крім тих, над ким уже йде дія. */
const startable = (data) => shownRows(data).filter((row) => (row.status === "never" || row.status === "paused") && !mailWarmupState.busy.has(row.email));

// «Розсилка» і «Прогрів» показує стовпчик «Призначення» — біля адреси лише свої теги команди.
const ownTags = (row) => (row.tags || []).filter((tag) => tag !== "Розсилка" && tag !== "Прогрів");
const tagPills = (tags = []) => tags.map((tag) => `<span class="warmup-mail-tag${tag === "Прогрів" ? " is-warm" : tag === "Розсилка" ? " is-send" : ""}">${escapeHtml(tag)}</span>`).join("");

onScreen("mail-warmup", { open: () => void openMailWarmup(), fresh: () => void loadMailWarmup(), warm: () => ["/api/esp/warmup", "/api/esp/oauth/google"] });

function openMailWarmup() {
  if (!document.getElementById("mailWarmupRoot")) return;
  // The mailboxes' connections (what was the «Пошти» page) come with the table.
  readAccountsReturn();
  if (!mailWarmupState.busy.size) Object.assign(mailWarmupState, { notice: "", tone: "", refusals: new Map() });
  renderMailWarmup();
  return loadMailWarmup();
}

/** Таблиця не чекає на підключення: кожна відповідь малює своє, щойно прийде. */
export async function loadMailWarmup() {
  await Promise.all([loadRows(), loadAccounts()]);
}

async function loadRows() {
  const mine = turn.next();
  try {
    const data = await readPage("/api/esp/warmup");
    if (!turn.is(mine)) return;
    Object.assign(mailWarmupState, { data, error: "", denied: false });
  } catch (error) {
    if (!turn.is(mine)) return;
    if (error?.status === 403) Object.assign(mailWarmupState, { data: null, denied: true, error: "Прогрів бачить команда з правом читати відповіді — його дає адміністратор." });
    else mailWarmupState.error = error?.message || "сервер не відповів.";
  }
  renderMailWarmup();
}

const when = (value) => (value ? new Date(value).toLocaleString("uk-UA", { dateStyle: "short", timeStyle: "short" }) : "");
const number = (value) => Number(value || 0).toLocaleString("uk-UA");

function bannerHtml(data) {
  const lines = [];
  if (data.halted) lines.push("Натиснуто «Стоп усе» — прогрів стоїть разом з усією відправкою.");
  if (data.mode.text) lines.push(data.mode.text);
  if (data.rescueRefused) lines.push(`Google не дає змінювати мітки (${when(data.rescueRefused)}): листи прогріву йдуть і отримують відповіді, але зі спаму не виймаються. Власнику — додати scope gmail.modify у делегуванні домену (ESP_GMAIL_SETUP.md, крок 2).`);
  return lines.map((line) => `<div class="mail-banner" role="status"><i data-lucide="circle-alert"></i><p>${escapeHtml(line)}</p></div>`).join("");
}

/** What share of this mailbox's warm-up letters landed in somebody's Spam. */
const spamShare = (row) => (row.sent ? Math.round((row.landedInSpam / row.sent) * 100) : 0);

function summaryHtml(rows) {
  const card = ([icon, label, value, note]) => `
    <article class="warmup-mail-card"><span class="warmup-mail-icon"><i data-lucide="${icon}"></i></span><div><span>${label}</span><strong>${escapeHtml(value)}</strong><small>${escapeHtml(note)}</small></div></article>`;
  if (!rows) return `<div class="warmup-mail-cards">${[["mail-plus", "Гріються", "—", "пошт"], ["send", "Сьогодні листів", "—", "—"], ["reply", "Відповідей отримано", "—", "за весь прогрів"], ["shield-check", "Вийнято зі спаму", "—", "— листів потрапило у спам — —% від надісланих"]].map(card).join("")}</div>`;
  const running = rows.filter((row) => row.status === "running");
  const sum = (key) => rows.reduce((total, row) => total + (row[key] || 0), 0);
  const cards = [
    ["mail-plus", "Гріються", `${running.length} з ${rows.length}`, "пошт"],
    ["send", "Сьогодні листів", `${number(sum("firstsToday"))} / ${number(running.reduce((total, row) => total + row.plannedToday, 0))}`, `і ${number(sum("repliesToday"))} ${uaPlural(sum("repliesToday"), "відповідь", "відповіді", "відповідей")}`],
    ["reply", "Відповідей отримано", number(sum("repliesReceived")), "за весь прогрів"],
    ["shield-check", "Вийнято зі спаму", number(sum("rescued")), `${number(sum("landedInSpam"))} ${uaPlural(sum("landedInSpam"), "лист потрапив", "листи потрапили", "листів потрапило")} у спам${sum("sent") ? ` — ${Math.round((sum("landedInSpam") / sum("sent")) * 100)}% від надісланих` : ""}`]
  ];
  return `<div class="warmup-mail-cards">${cards.map(card).join("")}</div>`;
}

const ROLE_WORD = { cold: "Розсилка", warmup: "Прогрів" };

/** «Розсилка» or «Прогрів»: a select for whoever may change it, a label for the rest. */
function roleHtml(row, canChange) {
  if (!canChange) return row.role ? `<span class="warmup-mail-role is-${row.role}">${ROLE_WORD[row.role]}</span>` : '<span class="esp-subtle">—</span>';
  return `<select class="warmup-mail-role-select is-${row.role || "none"}" data-warmup-role="${escapeAttr(row.email)}" aria-label="Призначення ${escapeAttr(row.email)}"${isBusy(row.email)}>
    <option value=""${row.role ? "" : " selected"}>не вказано</option>
    <option value="cold"${row.role === "cold" ? " selected" : ""}>Розсилка</option>
    <option value="warmup"${row.role === "warmup" ? " selected" : ""}>Прогрів</option>
  </select>`;
}

/** «Холодних листів»: the mailbox's cold limit per day, typed in place (owner 03.11). */
function coldLimitHtml(row, canChange) {
  if (!canChange) return String(row.limit);
  return `<input class="warmup-mail-cold-limit" type="number" min="0" max="35" step="1" value="${row.limit}" data-warmup-cold-limit="${escapeAttr(row.email)}" title="Ліміт холодних листів на день — натисніть, щоб змінити" aria-label="Холодних листів на день з ${escapeAttr(row.email)}"${isBusy(row.email)} />`;
}

const TABLE_HEAD = "<thead><tr><th>Пошта</th><th>Призначення</th><th>Старт прогріву</th><th>Листів сьогодні</th><th>Відповідей</th><th>Потрапили в спам</th><th>Холодних листів</th><th></th></tr></thead>";

/** Каркас таблиці, доки пошт ще не прочитано. */
function tableFrameHtml() {
  if (mailWarmupState.error) return '<div class="empty-state">Пошти не прочитались.</div>';
  const row = (index) => `<tr class="warmup-mail-row" data-key="place:${index}"><td>—</td>${["Призначення", "Старт прогріву"].map((label) => `<td data-label="${label}">—</td>`).join("")}${["Листів сьогодні", "Відповідей", "Потрапили в спам", "Холодних листів"].map((label) => `<td class="is-number" data-label="${label}">—</td>`).join("")}<td class="warmup-mail-action"><span class="acc-icon-place" aria-hidden="true"></span></td></tr>`;
  return `<div class="table-wrap" aria-busy="true"><table class="warmup-mail-table">${TABLE_HEAD}<tbody>${[0, 1, 2, 3, 4, 5].map(row).join("")}</tbody></table></div>`;
}

/** Відмова останньої дії над цією поштою — у її рядку, поки з нею не зробили щось далі. */
const refusal = (email) => (mailWarmupState.refusals.has(email) ? `<small class="is-bad warmup-mail-refusal" role="alert">${escapeHtml(mailWarmupState.refusals.get(email))}</small>` : "");

function tableHtml(data) {
  const { canChange } = data;
  // Domains A→Z, inside each the addresses A→Z, a heading row per domain (owner 13–14.10).
  // Mailboxes for campaigns first, then the unmarked, then warm-up-only (owner 14.10);
  // inside each, domains A→Z and addresses A→Z.
  const rank = (row) => (row.role === "cold" ? 0 : row.role === "warmup" ? 2 : 1);
  const rows = shownRows(data).slice().sort((left, right) => rank(left) - rank(right) || String(left.domain).localeCompare(String(right.domain)) || left.email.localeCompare(right.email));
  const perRank = new Map();
  for (const row of rows) perRank.set(rank(row), (perRank.get(rank(row)) || 0) + 1);
  const SECTION = ["Для розсилки", "Призначення не вказано", "Лише прогрів"];
  if (data.rows.length && !rows.length) return `<div class="empty-state">З тегом «${escapeHtml(tagFilter(data))}» пошт немає — виберіть інший тег у фільтрі.</div>${removedHtml(data)}`;
  if (!rows.length) return `<div class="empty-state">Пошт ще немає — «Додати пошту» вгорі сторінки.</div>${removedHtml(data)}`;
  const action = (row) => {
    if (!canChange) return "";
    if (row.status === "running") return `<button type="button" class="text-button" data-key="pause" data-warmup-pause="${escapeAttr(row.email)}"${isBusy(row.email)}><i data-lucide="pause"></i><span>Пауза</span></button>`;
    if (row.status === "removed") return `<button type="button" class="text-button" data-key="restore" data-warmup-restore="${escapeAttr(row.email)}"${isBusy(row.email)}><i data-lucide="undo-2"></i><span>Повернути в прогрів</span></button>`;
    if (row.status === "blocked" && row.senderPaused) return `<button type="button" class="text-button" data-key="unpause" data-warmup-unpause="${escapeAttr(row.email)}" title="${escapeAttr(row.blocked || "")}"${isBusy(row.email)}><i data-lucide="play"></i><span>Зняти з паузи</span></button>`;
    if (row.status === "blocked") return "";
    return `<button type="button" class="primary-button" data-key="start" data-warmup-start="${escapeAttr(row.email)}"${isBusy(row.email)}><i data-lucide="play"></i><span>Старт</span></button>`;
  };
  return `
    <div class="table-wrap"><table class="warmup-mail-table">
      ${TABLE_HEAD}
      <tbody>${rows.map((row, index, list) => {
        const [word, tone] = STATUS[row.status];
        const share = row.plannedToday ? Math.min(100, Math.round((row.firstsToday / row.plannedToday) * 100)) : 0;
        // A new domain starts a group: its name on a row of its own, with a gap above.
        const sectionStart = index === 0 || rank(list[index - 1]) !== rank(row);
        const groupStart = sectionStart || list[index - 1].domain !== row.domain;
        const section = sectionStart ? `<tr data-key="section:${rank(row)}" class="warmup-mail-section-row${index ? " is-gap" : ""}"><td colspan="8">${SECTION[rank(row)]}<span>${perRank.get(rank(row))}</span></td></tr>` : "";
        // A new domain: just a gap above it, no label (owner 14.10).
        const heading = sectionStart ? section : groupStart ? `<tr data-key="gap:${rank(row)}:${escapeAttr(row.domain)}" class="warmup-mail-domain-gap" aria-hidden="true"><td colspan="8"></td></tr>` : "";
        return `${heading}<tr class="warmup-mail-row" data-key="${escapeAttr(row.email)}">
          <td><button type="button" class="warmup-mail-email${mailWarmupState.open === row.email ? " is-open" : ""}" data-warmup-history="${escapeAttr(row.email)}" title="Статистика за весь час по днях" aria-expanded="${mailWarmupState.open === row.email}"><i data-lucide="${mailWarmupState.open === row.email ? "chevron-down" : "chevron-right"}"></i><strong>${escapeHtml(row.email).replace("@", "@<wbr>")}</strong></button>${ownTags(row).length ? `<span class="warmup-mail-tags">${tagPills(ownTags(row))}</span>` : ""}${accountNotesHtml(row.email)}</td>
          <td class="warmup-mail-purpose" data-label="Призначення">${roleHtml(row, canChange)}</td>
          <td class="warmup-mail-status" data-label="Старт прогріву">${row.startedAt ? `<span class="warmup-mail-started">${escapeHtml(when(row.startedAt))}</span>` : row.status === "running" ? '<span class="esp-subtle">—</span>' : ""}${row.status === "running" ? "" : `<span class="pill ${tone}">${row.status === "blocked" && row.blockedLabel ? escapeHtml(row.blockedLabel) : word}${row.status === "paused" && row.pausedAt ? ` з ${escapeHtml(when(row.pausedAt))}` : ""}</span>`}${row.status === "blocked" && row.blocked ? `<small class="warmup-mail-why">${escapeHtml(row.blocked)}</small>` : ""}</td>
          <td class="is-number" data-label="Листів сьогодні">${row.status === "running" ? `<div class="warmup-mail-progress"><span style="width:${share}%"></span></div>` : ""}${row.firstsToday} / ${row.plannedToday}</td>
          <td class="is-number warmup-mail-pair" data-label="Відповідей"><span title="Скільки відповідей прийшло на листи цієї пошти"><b>${row.repliesReceived}</b> отримала</span><small title="На скільки чужих листів прогріву відповіла вона сама">відповіла сама: ${row.repliesSent}</small></td>
          <td class="is-number warmup-mail-pair" data-label="Потрапили в спам" title="Листи цієї пошти, що в інших наших пошт потрапили у «Спам». Прогрів виймає їх усі й позначає важливими."><span class="${spamShare(row) >= 10 ? "is-bad" : ""}"><b>${row.landedInSpam}</b> з ${row.sent}</span><small>${row.sent ? `${spamShare(row)}%` : "—"}</small></td>
          <td class="is-number warmup-mail-cold" data-label="Холодних листів">${row.coldToday} / ${coldLimitHtml(row, canChange)}<small title="Старт 5 на день, щодня +3 до 25 — якщо пошта того дня писала, bounce за 7 днів до 2% і немає 5.7.x. Число — стеля пошти. Усі кампанії разом; домен — до 105 на день.">${(row.coldAllowed ?? row.limit) < row.limit ? `сьогодні ${row.coldAllowed}` : "сьогодні з ліміту"}</small></td>
          <td class="warmup-mail-action">${action(row)}${accountActionsHtml(row.email)}${canChange && row.status !== "removed" ? `<button type="button" class="icon-button warmup-mail-remove" data-key="remove" data-warmup-remove="${escapeAttr(row.email)}" title="Прибрати з прогріву" aria-label="Прибрати ${escapeAttr(row.email)} з прогріву"${isBusy(row.email)}><i data-lucide="trash-2"></i></button>` : ""}${row.lastError && row.status === "running" ? `<small class="is-bad" title="${escapeAttr(row.lastError.error)}">остання відмова ${escapeHtml(when(row.lastError.at))}</small>` : ""}${refusal(row.email)}</td>
        </tr>${mailWarmupState.open === row.email ? `<tr class="warmup-mail-history-row" data-key="history:${escapeAttr(row.email)}"><td colspan="8">${historyHtml(row.email)}</td></tr>` : ""}${tagEditorHtml(row.email) ? `<tr class="warmup-mail-tag-row" data-key="tags:${escapeAttr(row.email)}"><td colspan="8">${tagEditorHtml(row.email)}</td></tr>` : ""}`;
      }).join("")}</tbody>
    </table></div>
    ${removedHtml(data)}`;
}

/** Mailboxes taken off the warm-up: listed small under the table, each with «Повернути». */
function removedHtml(data) {
  const removed = data.removed || [];
  if (!removed.length) return "";
  return `<div class="warmup-mail-removed"><span>Прибрані з прогріву:</span>${removed.map((email) => `<span class="warmup-mail-removed-item" data-key="${escapeAttr(email)}">${escapeHtml(email)}${data.canChange ? `<button type="button" class="text-button" data-warmup-restore="${escapeAttr(email)}"${isBusy(email)}><i data-lucide="undo-2"></i><span>Повернути</span></button>` : ""}</span>`).join("")}</div>`;
}

function planHtml(data) {
  const { plan, planBounds: bounds, canChange } = data || {};
  const draft = mailWarmupState.planDraft;
  const field = (name, label, suffix) => (plan
    ? `<label>${label}<input type="number" name="${name}" min="${bounds[name][0]}" max="${bounds[name][1]}" step="1" value="${escapeAttr(draft[name] ?? plan[name])}" required${canChange ? "" : " disabled"} />${suffix}</label>`
    : `<label>${label}<input type="number" name="${name}" value="" placeholder="—" disabled />${suffix}</label>`);
  const saved = !plan ? "—" : plan.savedAt ? `змінено ${escapeHtml(when(plan.savedAt))}${plan.by ? ` · ${escapeHtml(plan.by)}` : ""}` : "за замовчуванням";
  return `<form class="warmup-mail-plan" id="mailWarmupPlan">
    <strong>План прогріву</strong>
    ${field("start", "Перший день", "листів")}
    ${field("step", "Щодня більше на", "")}
    ${field("max", "До", "на день")}
    ${canChange ? `<button type="submit" class="text-button"${isBusy("plan")}><i data-lucide="save"></i><span>Зберегти</span></button>` : ""}
    <small title="Для свіжого домену — менший старт і приріст. Діє на всі пошти з наступного проходу; ліміт дня пошти (ESP 4) однаково головніший.">${saved}</small>
  </form>`;
}

function logHtml(log) {
  if (!log.length) return '<p class="esp-subtle">Прогрів ще нічого не робив.</p>';
  return `<ol class="warmup-mail-log">${log.map((row) => `<li><time>${escapeHtml(when(row.at))}</time><span>${escapeHtml(row.text)}</span>${row.actor && !row.actor.startsWith("esp-") ? `<small>${escapeHtml(row.actor)}</small>` : ""}</li>`).join("")}</ol>`;
}

const aboutText = (plan) => `Наші пошти пишуть одна одній живі листи за розкладом: перший робочий день — ${plan?.start ?? "—"}, далі +${plan?.step ?? "—"} щодня до ${plan?.max ?? "—"}. Приблизно третина отримує відповідь у тому ж треді. Лист, що впав у спам, виймається у «Вхідні» й позначається важливим. Ліміт дня пошти — лише для холодних листів; прогрів іде за своїм планом. У кампанії, звіти й «Вхідні» прогрів не потрапляє.`;

export function renderMailWarmup() {
  const root = document.getElementById("mailWarmupRoot");
  if (!root) return;
  const { data, error, denied, notice, tone, refreshing } = mailWarmupState;
  if (denied) { patchHtml(root, `<div class="empty-state">${escapeHtml(error)}</div>`); return; }
  const canStart = data?.canChange ? startable(data).length : 0;
  const current = tagFilter(data);
  const filter = `<label class="warmup-mail-filter">Тег <select id="mailWarmupTag">${[["", "Усі пошти"], ...(data?.tagCatalog || ["Розсилка", "Прогрів"]).map((tag) => [tag, tag]), ["-", "Без тегу"]].map(([value, label]) => `<option value="${escapeAttr(value)}"${current === value ? " selected" : ""}>${escapeHtml(label)}</option>`).join("")}</select></label>`;
  patchHtml(root, `
    <div class="warmup-mail-head">
      <!-- Розвантаження (аудит 16.10, D11): пояснення згорнуто. Розгорнуте лишається розгорнутим. -->
      <div data-patch-skip><details class="warmup-mail-about"><summary>Як працює прогрів пошт</summary><p id="mailWarmupAbout">${aboutText(data?.plan)}</p></details></div>
      <div class="warmup-mail-head-actions">${addButtonHtml()}
      ${canStart ? `<button type="button" class="primary-button" data-key="start-all" data-warmup-start-all${isBusy("all")}><i data-lucide="play"></i><span>Запустити всі (${canStart})</span></button>` : ""}</div>
    </div>
    ${accountsNoticeHtml()}
    ${error ? `<p class="esp-notice is-bad" data-key="read-error" role="alert">${data ? "Не оновилось, показано попереднє" : "Прогрів не прочитався"}: ${escapeHtml(error)} <button type="button" class="text-button" data-warmup-refresh${refreshing ? " disabled" : ""}>Повторити</button></p>` : ""}
    ${data ? bannerHtml(data) : ""}
    ${planHtml(data)}
    ${notice ? `<p class="esp-notice ${tone}" data-key="notice" role="${tone === "is-bad" ? "alert" : "status"}">${escapeHtml(notice)}</p>` : ""}
    ${summaryHtml(data?.rows)}
    <section class="panel blk-list"><div class="panel-heading"><div><h2 title="Коли почався прогрів, листи сьогодні проти плану, відповіді й листи, що потрапили в спам. Клік по пошті — її статистика по днях.">Пошти</h2></div>
      <div class="warmup-mail-tools">${filter}<button type="button" class="text-button" data-warmup-refresh${refreshing ? " disabled" : ""}><i data-lucide="refresh-cw"></i><span>Оновити</span></button></div></div>
      ${data ? tableHtml(data) : tableFrameHtml()}
    </section>
    ${data ? `<section class="panel blk-ref"><div class="panel-heading"><div><h2 title="Останні 30 подій">Що робив прогрів</h2></div></div>${logHtml(data.log)}</section>` : "" /* Скільки пошт у таблиці, ще невідомо: журнал під нею вона б виштовхнула. */}
    ${addDialogHtml()}`);
  patchHtml(document.getElementById("mailWarmupAbout"), aboutText(data?.plan));
  refreshIcons(root);
  afterAccountsRender();
}

async function refresh() {
  if (mailWarmupState.refreshing) return;
  const mine = session;
  mailWarmupState.refreshing = true;
  renderMailWarmup();
  await loadMailWarmup();
  if (mine !== session) return;
  mailWarmupState.refreshing = false;
  renderMailWarmup();
}

/** Те, що сервер щойно підтвердив, видно в рядку одразу; решту чисел принесе читання. */
function confirmRows(emails, facts) {
  const data = mailWarmupState.data;
  if (data) data.rows = data.rows.map((row) => (emails.includes(row.email) ? { ...row, ...facts } : row));
}

/**
 * Одна дія. `emails` — лише пошти, яких вона стосується: зайняті тільки їхні рядки, відмова лягає
 * в них же. `done(answer)` дає повідомлення про успіх (або `{ text, tone }`).
 */
async function act({ emails = [], key = "", url, body, pending = null, facts = null, done, forbidden = "Запускати й зупиняти прогрів може той, хто має право міняти ліміти." }) {
  const { busy, refusals } = mailWarmupState;
  const keys = [...emails, ...(key ? [key] : [])];
  if (!keys.length || keys.some((item) => busy.has(item))) return;
  const mine = session;
  for (const item of keys) busy.add(item);
  for (const email of emails) {
    refusals.delete(email);
    if (pending) mailWarmupState.pending.set(email, pending);
  }
  renderMailWarmup();
  noteWrite();
  try {
    const answer = await api(url, { method: "POST", body: JSON.stringify(body) });
    if (mine !== session) return;
    if (facts) confirmRows(answer.changed || emails, facts);
    const said = done(answer);
    Object.assign(mailWarmupState, typeof said === "string" ? { notice: said, tone: "is-ok" } : { notice: said.text, tone: said.tone });
  } catch (error) {
    if (mine !== session) return;
    const text = error?.status === 403 ? forbidden : error?.message || "Не вдалося.";
    for (const email of emails) refusals.set(email, text);
    Object.assign(mailWarmupState, { notice: emails.length === 1 ? `${emails[0]}: ${text}` : text, tone: "is-bad" });
  }
  for (const email of emails) mailWarmupState.pending.delete(email);
  renderMailWarmup();
  await loadMailWarmup();
  if (mine !== session) return;
  for (const item of keys) busy.delete(item);
  renderMailWarmup();
}

const changeOne = (path, mailbox, rest, options) => act({ emails: [mailbox], url: `/api/esp/warmup/${path}`, body: { mailbox, ...rest }, ...options });

/** The mailbox's own pause (an alarm's or a person's) lifted — it sends and warms again. */
const unpauseMailbox = (email) => act({
  emails: [email], url: "/api/esp/senders/status", body: { email, status: "active", reason: "знято з паузи вручну" },
  done: () => `${email}: знято з паузи.`, forbidden: "Знімати пошту з паузи може той, хто має право міняти ліміти."
});

function startAll() {
  const emails = startable(mailWarmupState.data).map((row) => row.email);
  if (!emails.length) return;
  void act({
    emails, key: "all", url: "/api/esp/warmup/start", body: { mailboxes: emails }, facts: { status: "running" },
    done: (result) => {
      for (const row of result.refused) mailWarmupState.refusals.set(row.mailbox, row.reason);
      return { text: `Запущено: ${result.changed.length}${result.refused.length ? `; не можна: ${result.refused.map((row) => row.mailbox).join(", ")}` : ""}.`, tone: result.refused.length ? "is-bad" : "is-ok" };
    }
  });
}

function savePlan(form) {
  const values = Object.fromEntries(new FormData(form).entries());
  void act({
    key: "plan", url: "/api/esp/warmup/plan", body: values,
    done: (result) => {
      if (mailWarmupState.data) mailWarmupState.data.plan = { ...mailWarmupState.data.plan, ...result.plan };
      // Набране вже після натискання «Зберегти» лишається.
      for (const [name, value] of Object.entries(values)) if (mailWarmupState.planDraft[name] === value) delete mailWarmupState.planDraft[name];
      return `План: старт ${result.plan.start}, +${result.plan.step} щодня, до ${result.plan.max}.`;
    }
  });
}

const page = document.getElementById("mailWarmupRoot");

page?.addEventListener("input", (event) => {
  const { form, name, value } = event.target;
  if (form?.id !== "mailWarmupPlan" || !name) return;
  if (value === String(mailWarmupState.data?.plan?.[name])) delete mailWarmupState.planDraft[name];
  else mailWarmupState.planDraft[name] = value;
});

page?.addEventListener("submit", (event) => {
  if (event.target.id !== "mailWarmupPlan") return;
  event.preventDefault();
  savePlan(event.target);
});

page?.addEventListener("click", (event) => {
  const history = event.target.closest("[data-warmup-history]")?.dataset.warmupHistory;
  if (history) return void toggleHistory(history);
  const again = event.target.closest("[data-warmup-history-again]")?.dataset.warmupHistoryAgain;
  if (again) return void readHistory(again);
  const start = event.target.closest("[data-warmup-start]")?.dataset.warmupStart;
  if (start) return void changeOne("start", start, {}, { facts: { status: "running" }, done: () => `${start}: прогрів запущено.` });
  const remove = event.target.closest("[data-warmup-remove]")?.dataset.warmupRemove;
  if (remove) {
    if (!window.confirm(`Прибрати ${remove} з прогріву? Вона перестане писати й отримувати листи прогріву. Повернути можна в її рядку.`)) return;
    return void changeOne("remove", remove, {}, { facts: { status: "removed" }, done: () => `${remove}: прибрано з прогріву.` });
  }
  const restore = event.target.closest("[data-warmup-restore]")?.dataset.warmupRestore;
  if (restore) return void changeOne("restore", restore, {}, { done: () => `${restore}: повернуто — натисніть «Старт», щоб прогрів пішов.` });
  const unpause = event.target.closest("[data-warmup-unpause]")?.dataset.warmupUnpause;
  if (unpause) return void unpauseMailbox(unpause);
  const pause = event.target.closest("[data-warmup-pause]")?.dataset.warmupPause;
  if (pause) return void changeOne("pause", pause, {}, { facts: { status: "paused", pausedAt: null }, done: () => `${pause}: прогрів на паузі.` });
  if (event.target.closest("[data-warmup-start-all]")) return startAll();
  if (event.target.closest("[data-warmup-refresh]")) void refresh();
});

page?.addEventListener("change", (event) => {
  if (event.target.id === "mailWarmupTag") {
    mailWarmupState.tag = event.target.value;
    return renderMailWarmup();
  }
  const limitInput = event.target.closest?.("[data-warmup-cold-limit]");
  if (limitInput) {
    const mailbox = limitInput.dataset.warmupColdLimit;
    const limit = Number(limitInput.value);
    return void changeOne("cold-limit", mailbox, { limit }, { pending: { limit }, facts: { limit }, done: () => `${mailbox}: до ${limit} холодних листів на день.` });
  }
  // «Призначення»: розсилка або прогрів — і пошти для розсилки піднімаються нагору.
  const select = event.target.closest?.("[data-warmup-role]");
  if (!select) return;
  const mailbox = select.dataset.warmupRole;
  const role = select.value || null;
  // Призначення — це й вбудовані теги: щоб рядок не зник з-під руки, коли
  // фільтр за тегом його більше не бере, фільтр стає «Усі пошти».
  const row = mailWarmupState.data?.rows.find((item) => item.email === mailbox);
  const tag = mailWarmupState.data ? tagFilter(mailWarmupState.data) : "";
  const builtIns = role === "cold" ? ["Розсилка", ...((row?.tags || []).includes("Прогрів") ? ["Прогрів"] : [])] : role === "warmup" ? ["Прогрів"] : [];
  const after = [...builtIns, ...(row ? ownTags(row) : [])];
  if (tag && !(tag === "-" ? !after.length : after.includes(tag))) mailWarmupState.tag = "";
  void changeOne("role", mailbox, { role }, { pending: { role }, facts: { role }, done: () => `${mailbox}: ${role === "cold" ? "для розсилки" : role === "warmup" ? "лише для прогріву — холодні листи з неї не підуть" : "призначення знято"}.` });
});

// Connections: «Додати пошту», check, sign in again, tags, disconnect (what was the «Пошти» page).
onAccountsChange(() => renderMailWarmup());
bindAccounts(page, () => loadMailWarmup());
