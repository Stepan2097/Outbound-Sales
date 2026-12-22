// «Статистика» — та сама, що в CRM (власник 23.10): показники з порівнянням із
// попереднім періодом, воронка обробки лідів, угоди, навантаження команди й по
// днях. Сервер кличе ті самі функції бази CRM (triage/crm-stats.mjs), тож числа
// збігаються з CRM.

import { answerTurn, api, authState, escapeAttr, escapeHtml, onScreen, refreshIcons, uaPlural } from "../core.js";
import { onCacheReset } from "../cache.js";
import { segmentedHtml } from "../controls.js";
import { patchHtml } from "../patch.js";

const PERIODS = [["this_week", "Цей тиждень"], ["prev_week", "Минулий тиждень"], ["this_month", "Цей місяць"], ["prev_month", "Минулий місяць"]];
const STEP_COLOR = { written: "var(--blue)", wrote_first: "var(--blue)", wrote_again: "var(--violet)", replied: "var(--green)", booked_call: "var(--amber)", deal: "var(--pink)" };
const CHANNELS = [["email", "Email", "emails_count", "emails_replied"], ["linkedin", "LinkedIn", "linkedin_count", "linkedin_replied"], ["whatsapp", "WhatsApp", "whatsapp_count", "whatsapp_replied"]];
/** Стоїть на місці числа, доки його не прочитано: «0» був би неправдою. */
const WAIT = "—";
const MAX_SEEN = 24;

const EMPTY = { preset: "this_week", from: "", to: "", user: "all", data: null, people: [], path: "", error: "", loading: false };
const stats = { ...EMPTY, draft: {} };
/** Прочитане в цій вкладці: адреса (період і лідген) → відповідь. Показується одразу, свіже міняє цифри. */
const seen = new Map();
const turn = answerTurn();

// Інша людина в цій вкладці не бачить чужих цифр і чужого вибору.
onCacheReset(() => {
  turn.next();
  seen.clear();
  Object.assign(stats, EMPTY, { draft: {} });
});

onScreen("stats", {
  open: () => void loadStats(),
  // Поки читається поточний вибір, свіже й так уже в дорозі.
  fresh: () => { if (!stats.loading) void loadStats(); },
  warm: () => [statsPath()]
});

function statsPath() {
  const params = new URLSearchParams(stats.from && stats.to ? { from: stats.from, to: stats.to } : { preset: stats.preset });
  if (stats.user !== "all") params.set("user", stats.user);
  return `/api/stats?${params}`;
}

function remember(path, data) {
  seen.delete(path);
  seen.set(path, data);
  if (seen.size > MAX_SEEN) seen.delete(seen.keys().next().value);
}

async function loadStats() {
  const mine = turn.next();
  const path = statsPath();
  // Цифри на екрані завжди від вибраного періоду й лідгена: бачені раніше або «—».
  if (path !== stats.path) Object.assign(stats, { path, data: seen.get(path) || null, error: "" });
  stats.loading = true;
  render();
  try {
    const data = await api(path, { stale: true });
    if (!turn.is(mine)) return;
    remember(path, data);
    Object.assign(stats, { data, people: data.people || [], error: "" });
  } catch (error) {
    if (!turn.is(mine)) return;
    stats.error = error?.message || "Статистика не прочиталась.";
  }
  stats.loading = false;
  render();
}

const number = (value) => (value === WAIT ? WAIT : Number(value || 0).toLocaleString("uk-UA"));
const money = (value) => (value === WAIT ? WAIT : `$${Number(value || 0).toLocaleString("en-US", { maximumFractionDigits: 0 })}`);
const dayLabel = (day) => (day === WAIT ? WAIT : new Date(`${day}T12:00:00Z`).toLocaleDateString("uk-UA", { day: "2-digit", month: "2-digit", year: "numeric", timeZone: "UTC" }));
const isAdmin = () => authState?.user?.role === "admin";

/** Період, останній день якого ще не минув (дні рахуються за Варшавою, як і самі цифри). */
export function periodRunning(range, now = Date.now()) {
  if (!range?.to) return false;
  return range.to >= new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Warsaw", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(now));
}

/** Та сама сторінка, доки цифр нема: підписи, картки, кроки й шапки таблиць на місці, замість чисел «—». */
export function waitingStats(people, admin) {
  const row = (person) => ({
    userId: person.id, email: person.email,
    ...Object.fromEntries(CHANNELS.flatMap(([, , sent, replied]) => [[sent, WAIT], [replied, WAIT]])),
    meetings_count: WAIT, total_activities: WAIT, deals_created: WAIT, minutes: WAIT, actions: WAIT, actionsPerHour: WAIT
  });
  const nobody = { id: "wait", email: WAIT };
  return {
    people,
    kpis: [["new", "Нові контакти"], ["processed", "Оброблено контактів"], ["deals", "Угод створено"], ["won", "Угод Won"], ...(admin ? [["revenue", "Дохід Won"]] : []), ["winRate", "Win rate"]]
      .map(([key, label]) => ({ key, label, value: WAIT })),
    work: [["written", "Написали"], ["replied", "Відповіли"], ["booked_call", "Дзвінок"], ["deal", "Угода"]]
      .map(([key, label]) => ({ key, label, hint: "", count: WAIT, total: WAIT, rate: null, ...(key === "written" ? { parts: [{ label: "вперше", count: WAIT }, { label: "повторно", count: WAIT }] } : {}) })),
    deals: { won: WAIT, lost: WAIT, revenue: admin ? WAIT : null, average: admin ? WAIT : null },
    team: (people.length ? people : [nobody]).map(row),
    tracker: [row(nobody)],
    daily: [{ userId: "wait", email: WAIT, day: WAIT, contactsAdded: WAIT, salesActivities: WAIT }]
  };
}

function userFilterHtml(people) {
  if (!isAdmin()) return "";
  return `<select id="statsUser" aria-label="Лідген"><option value="all">Усі лідгени</option>${people.map((person) => `<option value="${escapeAttr(person.id)}"${stats.user === person.id ? " selected" : ""}>${escapeHtml(person.email)}</option>`).join("")}</select>`;
}

function headHtml() {
  const range = stats.data?.range;
  const period = range
    ? `з ${escapeHtml(dayLabel(range.from))} по ${escapeHtml(dayLabel(range.to))}${periodRunning(range) ? " · <b>період ще триває</b>" : ""} · `
    : stats.loading ? "Рахую… · " : "";
  return `<div class="stats-head">
    <div>
      <h2>Загальна статистика продажів</h2>
      <p>${period}Таймзона аналітики: Europe/Warsaw</p>
    </div>
    <div class="stats-controls">
      <form class="stats-dates" id="statsDates">
        <input type="date" name="from" value="${escapeAttr(stats.draft.from ?? (stats.from || range?.from || ""))}" aria-label="Від" />
        <span>по</span>
        <input type="date" name="to" value="${escapeAttr(stats.draft.to ?? (stats.to || range?.to || ""))}" aria-label="До" />
        <button type="submit" class="text-button">Показати</button>
      </form>
      ${segmentedHtml(PERIODS, stats.from ? "" : stats.preset, "data-stats-preset", { label: "Період", className: "stats-periods" })}
      ${userFilterHtml(stats.people)}
    </div>
  </div>`;
}

const kpiValue = (item, value) => (item.money ? money(value) : item.percent ? `${value}%` : number(value));

/**
 * Порівняння з попереднім періодом словами, які можна перевірити очима (таск 18778c2c):
 * поруч стоїть саме попереднє значення; після нуля відсотка немає, а стрибок утричі й більше
 * названо «у N разів», бо «+1342%» після малого тижня нічого не каже.
 */
export function kpiDelta(item) {
  const now = Number(item.value) || 0;
  const was = Number(item.previous) || 0;
  const before = `було ${kpiValue(item, was)}`;
  if (now === was) return { tone: "", text: `як у попередньому періоді (${kpiValue(item, was)})` };
  if (!was) return { tone: "is-up", text: "у попередньому періоді 0" };
  if (now >= was * 3) {
    const times = Math.round(now / was);
    return { tone: "is-up", text: `у ${times} ${uaPlural(times, "раз", "рази", "разів")} більше, ${before}` };
  }
  const delta = Number(item.delta) || 0;
  return { tone: delta >= 0 ? "is-up" : "is-down", text: `${delta > 0 ? "+" : ""}${delta}% до попереднього періоду, ${before}` };
}

function kpisHtml(kpis, running) {
  return `<div class="stats-kpis">${kpis.map((item) => {
    const waiting = item.value === WAIT;
    const delta = waiting ? { tone: "", text: "\u00a0" } : kpiDelta(item);
    // Неповний період проти повного майже завжди менший: червоне тут було б хибною тривогою.
    return `<div class="panel stats-kpi" data-key="${escapeAttr(item.key)}">
    <p>${escapeHtml(item.label)}</p>
    <b>${waiting ? WAIT : kpiValue(item, item.value)}</b>
    <small class="${running ? "" : delta.tone}">${escapeHtml(delta.text)}</small>
  </div>`;
  }).join("")}</div>`;
}

/**
 * Воронка роботи за період (triage/crm-stats.mjs, workFunnel). Кожен крок це люди з
 * попереднього, тож наступний не буває більшим (таск 18778c2c); поруч число періоду з бази
 * CRM, коли воно більше: решта відповіла на повідомлення, написані раніше.
 */
function funnelHtml(steps) {
  const top = Math.max(...steps.map((step) => step.count), 1);
  const bar = (step) => {
    if (step.count === WAIT) return `<span class="stats-zero">${WAIT}</span>`;
    if (!step.count) return '<span class="stats-zero">0</span>';
    const width = Math.max((step.count / top) * 100, 1.2);
    const parts = (step.parts || []).filter((part) => part.count);
    if (parts.length < 2) return `<div class="stats-funnel-bar" style="width:${width}%;background:${STEP_COLOR[parts[0]?.key || step.key]}">${number(step.count)}</div>`;
    return `<div class="stats-funnel-bar is-split" style="width:${width}%">${parts.map((part) => `<span style="flex-grow:${part.count};background:${STEP_COLOR[part.key]}" data-tip="${escapeAttr(`${part.label}: ${number(part.count)}`)}">${number(part.count)}</span>`).join("")}</div>`;
  };
  const beyond = (step) => (step.total > step.count
    ? `<span class="stats-funnel-total" data-tip="${escapeAttr("Усього за період, як у CRM: разом із тими, кому писали до цього періоду.")}">за період ${number(step.total)}</span>` : "");
  return `<section class="stats-section">
    <div class="stats-section-head"><h3>1. Воронка роботи за період</h3>
      ${isAdmin() ? "" : '<span class="stats-subtle">Лише твої цифри</span>'}
    </div>
    <div class="panel stats-funnel">
      ${steps.map((step) => `<div class="stats-funnel-row" data-key="${escapeAttr(step.key)}">
          <span class="stats-funnel-label" data-tip="${escapeAttr(step.hint)}">${escapeHtml(step.label)}${step.parts ? `<small>${step.parts.map((part) => `${escapeHtml(part.label)} ${number(part.count)}`).join(" · ")}</small>` : ""}</span>
          <div class="stats-funnel-track">${bar(step)}${beyond(step)}</div>
          <span class="stats-funnel-rate">${step.rate === null ? "" : `${step.rate}%`}</span>
        </div>`).join("")}
      <div class="stats-funnel-foot">Кожен крок: люди з попереднього кроку, тож відсоток це частка від нього. «За період» праворуч від смуги: усі за період, разом із відповідями на повідомлення, написані раніше.</div>
    </div>
  </section>`;
}

function dealsHtml(deals) {
  const tile = (label, value, tone = "") => `<div class="panel stats-deal" data-key="${label}"><p>${label}</p><b class="${tone}">${value}</b></div>`;
  return `<section class="stats-section"><h3>2. Угоди та результат</h3>
    <div class="stats-deals">${tile("Won", number(deals.won), "is-up")}${tile("Lost", number(deals.lost), "is-down")}${deals.revenue === null ? "" : `${tile("Сума Won", money(deals.revenue))}${tile("Середній чек Won", money(deals.average))}`}</div>
  </section>`;
}

function channelHint(details, sent) {
  if (!details) return "";
  const lines = sent
    ? [["Повідомлень", details.sent_messages], ["Людям", details.sent_people], ["Перше повідомлення людині", details.sent_first], ["Друге", details.sent_second], ["Третє й далі", details.sent_third_plus]]
    : [["Людей відписало", details.replied_people], ...(details.sent_people ? [["Від тих, кому писали", `≈ ${Math.round((details.replied_people / details.sent_people) * 100)}%`]] : []), ["Уперше", details.replied_first_time], ["Вже відписували раніше", details.replied_repeat], ["Після 1-го повідомлення", details.replied_after_1], ["Після 2-го", details.replied_after_2], ["Після 3-го й далі", details.replied_after_3_plus]];
  return lines.map(([label, value]) => `${label}: ${value}`).join("\n");
}

function teamHtml(team) {
  const cell = (value, title = "", kind = "") => `<td class="is-number${value && value !== WAIT ? ` ${kind}` : " stats-zero"}"${title ? ` data-tip="${escapeAttr(title)}"` : ""}>${number(value)}</td>`;
  const totalTitle = (row) => [["Всього дій", row.total_activities], ["LinkedIn повідомлення", row.linkedin_count], ["Email повідомлення", row.emails_count], ["WhatsApp повідомлення", row.whatsapp_count], ["Нотатки", row.notes_count], ["Сейлз", row.calls_count], ["Відповіді контактів", row.incoming_count], ["Зустрічі", row.meeting_activities], ["Забуковані дзвінки", row.booked_calls]]
    .filter(([, value], index) => index === 0 || value).map(([label, value]) => `${label}: ${value}`).join("\n") + "\n«Відписало» рахує людей, а не дії, тому в суму не входить.";
  return `<div class="panel stats-table-panel"><div class="table-wrap"><table class="stats-table">
    <thead>
      <tr><th rowspan="2">Користувач</th>${CHANNELS.map(([, label]) => `<th colspan="2" class="stats-group">${label}</th>`).join("")}<th rowspan="2" class="is-number">Meeting</th><th rowspan="2" class="is-number">Всього дій</th><th rowspan="2" class="is-number">Угоди</th></tr>
      <tr>${CHANNELS.map(() => '<th class="is-number stats-group">написали</th><th class="is-number">відписало</th>').join("")}</tr>
    </thead>
    <tbody>${team.map((row) => `<tr data-key="${escapeAttr(row.userId)}">
      <td>${escapeHtml(row.email)}</td>
      ${CHANNELS.map(([key, , sent, replied]) => `${cell(row[sent], channelHint(row.channels?.[key], true))}${cell(row[replied], channelHint(row.channels?.[key], false), "is-replied")}`).join("")}
      ${cell(row.meetings_count)}${cell(row.total_activities, row.total_activities && row.total_activities !== WAIT ? totalTitle(row) : "", "is-total")}${cell(row.deals_created)}
    </tr>`).join("")}</tbody>
  </table></div></div>`;
}

const hours = (minutes) => (minutes === WAIT ? WAIT : minutes ? `${Math.floor(minutes / 60)} год ${String(minutes % 60).padStart(2, "0")} хв` : "0");

/**
 * Години (власник 23.10: «а де години?»): час роботи — один на CRM і Outbound,
 * відрізки, що перекриваються, не додаються (triage/crm-sessions.mjs); дій на
 * годину — «Всього дій» на цей час. Як у CRM — лише для адміністратора.
 */
function trackerHtml(team) {
  if (!isAdmin()) return "";
  const rows = [...team].filter((row) => row.minutes || row.total_activities).sort((left, right) => right.minutes - left.minutes || String(left.email).localeCompare(String(right.email)));
  return `<div class="panel stats-table-panel"><h4>Ефективність по трекеру: дій на годину і час роботи</h4>
    <p class="stats-subtle stats-note">Час роботи — вкладки CRM і Outbound, поки людина ними користується (рух миші чи клавіші за останні 3 хв), і її дії: LinkedIn через розширення CRM, нотатки, статуси, угоди, задачі, листи й відповіді з Outbound. Дії, між якими не більше 3 хв, — одна безперервна робота; відправлене агентом не рахується; що перекривається, рахується раз.</p>
    <div class="table-wrap"><table class="stats-table">
      <thead><tr><th>Користувач</th><th class="is-number">Дій / год</th><th class="is-number">Час роботи</th><th class="is-number" data-tip="Дій людини, з яких рахується час">Дій</th><th class="is-number">Всього дій</th></tr></thead>
      <tbody>${rows.length ? rows.map((row) => `<tr data-key="${escapeAttr(row.userId)}" data-tip="${escapeAttr((row.weekdayMinutes || []).filter((day) => day.minutes).map((day) => `${day.label}: ${hours(day.minutes)}`).join("\n"))}">
        <td>${escapeHtml(row.email)}</td><td class="is-number">${row.actionsPerHour ? row.actionsPerHour.toLocaleString("uk-UA") : "немає"}</td>
        <td class="is-number">${hours(row.minutes)}</td><td class="is-number">${number(row.actions)}</td><td class="is-number">${number(row.total_activities)}</td>
      </tr>`).join("") : '<tr><td colspan="5" class="stats-subtle">За цей період ніхто не працював.</td></tr>'}</tbody>
    </table></div></div>`;
}

function dailyHtml(daily) {
  return `<div class="panel stats-table-panel"><h4>По кожному користувачу за день: додані контакти та сейлз активності</h4><div class="table-wrap stats-daily"><table class="stats-table">
    <thead><tr><th>День</th><th>Користувач</th><th class="is-number">Додано контактів</th><th class="is-number">Сейлз активності</th></tr></thead>
    <tbody>${daily.length ? daily.map((row) => `<tr data-key="${escapeAttr(`${row.day} ${row.userId}`)}"><td>${escapeHtml(dayLabel(row.day))}</td><td>${escapeHtml(row.email)}</td><td class="is-number">${number(row.contactsAdded)}</td><td class="is-number">${number(row.salesActivities)}</td></tr>`).join("") : '<tr><td colspan="4" class="stats-subtle">За цей період нічого не додано й не зроблено.</td></tr>'}</tbody>
  </table></div></div>`;
}

function errorHtml() {
  if (!stats.error) return "";
  return `<p class="esp-notice is-bad" role="alert">${escapeHtml(stats.error)}${stats.data ? " Показано цифри, прочитані раніше." : ""}
    <button type="button" class="text-button" data-stats-again>${stats.loading ? "Повторюю…" : "Повторити"}</button></p>`;
}

function render() {
  const page = root();
  if (!page) return;
  const data = stats.data || waitingStats(stats.people, isAdmin());
  patchHtml(page, `${headHtml()}
    ${errorHtml()}
    <div>
      ${kpisHtml(data.kpis, periodRunning(data.range))}
      ${funnelHtml(data.work || [])}
      ${dealsHtml(data.deals)}
      <section class="stats-section"><div class="stats-section-head"><h3>3. Навантаження команди</h3>${isAdmin() ? '<span class="stats-subtle">Уся команда</span>' : ""}</div>${teamHtml(data.team)}${trackerHtml(data.tracker || data.team)}${dailyHtml(data.daily)}</section>
    </div>`);
  // Підказка не лишається висіти над рядком, якого вже нема або в якому інші цифри.
  if (tipTarget && (!tipTarget.isConnected || tipTarget.dataset.tip !== tip.textContent)) hideTip();
  refreshIcons(page);
}

const root = () => document.getElementById("statsRoot");

root()?.addEventListener("click", (event) => {
  if (event.target.closest("[data-stats-again]")) return void loadStats();
  const preset = event.target.closest("[data-stats-preset]")?.dataset.statsPreset;
  if (!preset) return;
  Object.assign(stats, { preset, from: "", to: "", draft: {} });
  void loadStats();
});

// Підказки — одразу при наведенні (власник 30.10: «ця підказка має зявлятися
// одразу при наведенні»), а не через секунду, як title. Одна плаваюча на
// сторінку: таблиці прокручуються й обрізали б підказку всередині себе.
const tip = document.createElement("div");
tip.className = "stats-tip";
tip.hidden = true;
document.body.append(tip);
let tipTarget = null;

function hideTip() {
  tip.hidden = true;
  tipTarget = null;
}

root()?.addEventListener("mouseover", (event) => {
  const target = event.target.closest("[data-tip]");
  if (!target?.dataset.tip) return hideTip();
  tipTarget = target;
  tip.textContent = target.dataset.tip;
  tip.hidden = false;
  const box = target.getBoundingClientRect();
  const left = Math.min(Math.max(8, box.left), window.innerWidth - tip.offsetWidth - 8);
  const below = box.bottom + 6 + tip.offsetHeight <= window.innerHeight;
  tip.style.left = `${left}px`;
  tip.style.top = `${below ? box.bottom + 6 : Math.max(8, box.top - tip.offsetHeight - 6)}px`;
});
root()?.addEventListener("mouseleave", hideTip);
window.addEventListener("scroll", hideTip, true);

root()?.addEventListener("change", (event) => {
  if (event.target.id !== "statsUser") return;
  stats.user = event.target.value || "all";
  void loadStats();
});

// Вписані, але ще не показані дати переживають оновлення цифр.
root()?.addEventListener("input", (event) => {
  if (event.target.closest("#statsDates")) stats.draft[event.target.name] = event.target.value;
});

root()?.addEventListener("submit", (event) => {
  if (event.target.id !== "statsDates") return;
  event.preventDefault();
  const values = Object.fromEntries(new FormData(event.target).entries());
  if (!values.from || !values.to || values.from > values.to) return;
  Object.assign(stats, { from: values.from, to: values.to, draft: {} });
  void loadStats();
});
