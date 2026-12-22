// Звіти (ESP-UI 6, як екран Snov 06): зверху фільтри — кампанія, пошта,
// період; картки «Надіслано» (перші листи й фолоуапи) і «Доставлено» (і bounce),
// воронка «Написали → Відповіли → Позитивні», відписки й автовідповіді; під ними
// графік по днях, тижнях чи місяцях. Усе — з журналу відправок.
//
// Відкриттів і кліків, як у Snov, тут немає й не буде: листи без пікселя й
// переписаних посилань (ESP 2), тож такі числа були б вигадані — і сторінка
// так і каже («Як рахуємо»).

//
// Період тут — один на всю сторінку: таблиці під графіком (esp-reports.js) беруть його звідси.

import { answerTurn, api, escapeAttr, escapeHtml, onScreen, patchHtml, refreshIcons, uaPlural } from "../core.js";
import { onCacheReset, recallScreen, rememberScreen } from "../cache.js";
import { segmentedHtml } from "../controls.js";

const PERIODS = { 7: "Останні 7 днів", 30: "Останні 30 днів", 90: "Останні 90 днів", 365: "Останній рік", 0: "Увесь час" };
const BUCKETS = { day: "По днях", week: "По тижнях", month: "По місяцях" };
const SERIES = [
  ["sent", "Надіслано", "var(--blue)"],
  ["firsts", "Перші листи", "var(--violet)"],
  ["followups", "Фолоуапи", "var(--accent)"],
  ["replies", "Відповіді", "var(--green)"],
  ["positive", "Позитивні", "var(--accent-ink)"],
  ["unsubscribes", "Відписки", "var(--amber)"],
  ["autoreplies", "Автовідповіді", "var(--muted)"],
  ["bounces", "Bounce", "var(--red)"]
];

/** Стоїть на місці числа, доки його не прочитано: «0» був би неправдою. */
const WAIT = "—";
const MAX_VIEWS = 8;
const startFilters = () => ({ campaign: "", sender: "", days: 30, bucket: "day" });

const root = () => document.getElementById("reportsTop");
let drawnWidth = 0;

export const reportsState = {
  filters: startFilters(),
  shown: new Set(["sent", "replies", "bounces"]),
  data: null,
  // Дати, за які пораховано `data`: уранці на екрані ще вчорашні цифри, і підпис каже саме це.
  range: null,
  lists: { campaigns: [], senders: [] },
  loading: false,
  error: "",
  explain: false,
  key: ""
};

const turn = answerTurn();
/** Останні відповіді за вибором, без дат: { data, range }. Лежать у знімку екрана «reports». */
let views = null;
const viewKey = () => JSON.stringify(Object.values(reportsState.filters).map(String));

function seenViews() {
  if (!views) {
    const saved = recallScreen("reports")?.value;
    views = new Map(Array.isArray(saved?.views) ? saved.views : []);
    if (saved?.lists) reportsState.lists = saved.lists;
  }
  return views;
}

function rememberView(key, view) {
  const seen = seenViews();
  seen.delete(key);
  seen.set(key, view);
  if (seen.size > MAX_VIEWS) seen.delete(seen.keys().next().value);
  rememberScreen("reports", { views: [...seen], lists: reportsState.lists });
}

// Інша людина в цій вкладці не бачить чужих цифр і чужого вибору.
onCacheReset(() => {
  turn.next();
  views = null;
  Object.assign(reportsState, { filters: startFilters(), data: null, range: null, lists: { campaigns: [], senders: [] }, loading: false, error: "", key: "" });
});

onScreen("reports", {
  open: () => void loadReports(),
  // Поки читається поточний вибір, свіже й так уже в дорозі.
  fresh: () => { if (!reportsState.loading) void loadReports(); }
});

const periodHooks = [];
/** Таблиці нижче перечитуються, коли період змінили вгорі. */
export const onReportsPeriod = (hook) => { periodHooks.push(hook); };

const isoDay = (date) => date.toISOString().slice(0, 10);

/** Вибраний період: дати включно; «Увесь час» — порожні. */
export function reportsRange() {
  const days = Number(reportsState.filters.days);
  if (!days) return { from: "", to: "" };
  const to = new Date();
  return { from: isoDay(new Date(to.getTime() - (days - 1) * 86_400_000)), to: isoDay(to) };
}

/** Період словами: «23 лист. – 22 груд.», з роками, коли вони різні. */
export function periodText({ from, to }) {
  if (!from) return "увесь час";
  const options = { day: "numeric", month: "short", timeZone: "UTC", ...(from.slice(0, 4) === to.slice(0, 4) ? {} : { year: "numeric" }) };
  const text = (day) => new Date(`${day}T00:00:00Z`).toLocaleDateString("uk-UA", options);
  return `${text(from)} – ${text(to)}`;
}

export async function loadReports() {
  if (!root()) return;
  const mine = turn.next();
  const key = viewKey();
  const asked = reportsRange();
  const { campaign, sender, bucket } = reportsState.filters;
  if (key !== reportsState.key) {
    // Цифри на екрані завжди від поточного вибору: бачені раніше або «—».
    const saved = seenViews().get(key);
    Object.assign(reportsState, { key, data: saved?.data || null, range: saved?.range || null, error: "" });
  }
  reportsState.loading = true;
  renderReports();
  const params = new URLSearchParams({ bucket, ...asked });
  if (campaign) params.set("campaign", campaign);
  if (sender) params.set("sender", sender);
  try {
    const data = await api(`/api/esp/reports/summary?${params}`, { stale: true });
    if (!turn.is(mine)) return;
    Object.assign(reportsState, { data, range: asked, error: "", lists: { campaigns: data.campaigns || [], senders: data.senders || [] } });
    rememberView(key, { data, range: asked });
  } catch (error) {
    if (!turn.is(mine)) return;
    reportsState.error = error?.status === 403 ? "Звіти бачить команда з правом читати відповіді — його дає адміністратор." : error?.message || "Звіти не прочиталися.";
    if (error?.status === 403) {
      // Право забрали — збережених цифр теж не показуємо.
      Object.assign(reportsState, { data: null, range: null });
      views = new Map();
      rememberScreen("reports", null);
    }
  }
  reportsState.loading = false;
  renderReports();
}

// ── малювання ─────────────────────────────────────────────────────────────

// Нема значення — ще не прочитано: «—».
const number = (value) => (value == null ? WAIT : Number(value).toLocaleString("uk-UA"));
const pct = (value) => (value == null ? WAIT : `${String(value).replace(".", ",")}%`);
/** Та сама сторінка, доки цифр нема: картки, воронка й графік стоять, замість чисел «—». */
const waiting = () => ({ totals: {}, funnel: {}, people: {}, series: null, bucket: reportsState.filters.bucket });

/** A ring of two parts — as Snov's donuts — drawn as two arcs of one circle. */
function ring(parts, icon) {
  const total = parts.reduce((sum, part) => sum + (part.value || 0), 0);
  const radius = 34;
  const length = 2 * Math.PI * radius;
  let offset = 0;
  const arcs = total ? parts.map((part) => {
    const size = (part.value / total) * length;
    const arc = `<circle cx="44" cy="44" r="${radius}" fill="none" style="stroke:${part.color}" stroke-width="12" stroke-dasharray="${size} ${length - size}" stroke-dashoffset="${-offset}" />`;
    offset += size;
    return arc;
  }).join("") : `<circle cx="44" cy="44" r="${radius}" fill="none" stroke="var(--line)" stroke-width="12" />`;
  return `<div class="reports-ring"><svg viewBox="0 0 88 88" aria-hidden="true"><g transform="rotate(-90 44 44)">${arcs}</g></svg><i data-lucide="${icon}"></i></div>`;
}

function filtersHtml() {
  const option = (value, text, current) => `<option value="${escapeAttr(value)}"${String(current) === String(value) ? " selected" : ""}>${escapeHtml(text)}</option>`;
  const { campaign, sender, days } = reportsState.filters;
  const { campaigns, senders } = reportsState.lists;
  return `
    <div class="mail-toolbar reports-filters">
      <select id="reportsCampaign" aria-label="Кампанія">${option("", "Усі кампанії", campaign)}${campaigns.map((row) => option(row.id, row.name, campaign)).join("")}</select>
      <select id="reportsSender" aria-label="Пошта">${option("", "Усі пошти", sender)}${senders.map((email) => option(email, email, sender)).join("")}</select>
      <select id="reportsDays" aria-label="Період усієї сторінки">${Object.entries(PERIODS).map(([value, text]) => option(value, text, days)).join("")}</select>
      <p class="reports-period" role="status">Період: <b>${escapeHtml(periodText(reportsState.range || reportsRange()))}</b>${reportsState.loading ? " · оновлюю…" : ""}</p>
    </div>`;
}

function errorHtml() {
  if (!reportsState.error) return "";
  return `<p class="esp-notice is-bad" role="alert" data-key="reports-error">${escapeHtml(reportsState.error)}${reportsState.data ? " Показано цифри, прочитані раніше." : ""}
    <button type="button" class="text-button" data-reports-again>${reportsState.loading ? "Повторюю…" : "Повторити"}</button></p>`;
}

function cardsHtml(data) {
  const { totals, funnel, people } = data;
  const steps = [
    ["Написали людям", funnel.contacted, funnel.contacted == null ? null : 100],
    ["Відповіли", funnel.replied, funnel.replyRate],
    ["Позитивні", funnel.positive, funnel.positiveRate]
  ];
  const top = Math.max(1, funnel.contacted || 0);
  return `
    <div class="reports-cards">
      <div class="reports-stack">
        <article class="reports-card">
          <div class="reports-card-head">${ring([{ value: totals.firsts, color: "var(--violet)" }, { value: totals.followups, color: "var(--accent)" }], "mail")}<div><span>Надіслано листів</span><strong>${number(totals.sent)}</strong></div></div>
          <div class="reports-legend"><span><i style="background:var(--violet)"></i>Перші: <b>${pct(totals.firstsRate)}</b> (${number(totals.firsts)})</span><span><i style="background:var(--accent)"></i>Фолоуапи: <b>${pct(totals.followupsRate)}</b> (${number(totals.followups)})</span></div>
        </article>
        <article class="reports-card">
          <div class="reports-card-head">${ring([{ value: totals.delivered, color: "var(--violet)" }, { value: totals.bounced, color: "var(--red)" }], "circle-check")}<div><span>Доставлено</span><strong>${pct(totals.deliveredRate)}</strong></div></div>
          <div class="reports-legend"><span><i style="background:var(--violet)"></i>Доставлено: <b>${pct(totals.deliveredRate)}</b> (${number(totals.delivered)})</span><span><i style="background:var(--red)"></i>Bounce: <b>${pct(totals.bouncedRate)}</b> (${number(totals.bounced)}${totals.hardBounced ? `, з них 5.x.x — ${number(totals.hardBounced)}` : ""})</span></div>
        </article>
      </div>
      <article class="reports-card reports-funnel">
        <h2>Воронка відповідей</h2>
        <p>Скільки людей отримали лист, скільки з них відповіли і скільки — позитивно. Рахується на людину, не на лист.</p>
        <div class="reports-funnel-bars">${steps.map(([label, value, share]) => `
          <div class="reports-funnel-step">
            <span>${label}</span>
            <strong>${number(value)}</strong>
            <div class="reports-funnel-bar"><div style="height:${Math.max(2, Math.round(((value || 0) / top) * 100))}%"><em>${pct(share)}</em></div></div>
          </div>`).join("")}</div>
      </article>
      <div class="reports-stack">
        <article class="reports-card reports-mini"><span class="reports-mini-icon is-warn"><i data-lucide="mail-x"></i></span><div><span>Відписались</span><strong>${pct(people.unsubscribedRate)}</strong><small>${number(people.unsubscribed)} ${uaPlural(people.unsubscribed, "людина", "людини", "людей")}</small></div></article>
        <article class="reports-card reports-mini"><span class="reports-mini-icon"><i data-lucide="reply"></i></span><div><span>Автовідповіді</span><strong>${pct(people.autorepliedRate)}</strong><small>${number(people.autoreplied)} ${uaPlural(people.autoreplied, "людина", "людини", "людей")}</small></div></article>
        <article class="reports-card reports-mini"><span class="reports-mini-icon is-good"><i data-lucide="thumbs-up"></i></span><div><span>Позитивні відповіді</span><strong>${number(funnel.positive)}</strong><small>${pct(funnel.positiveRate)} від тих, кому писали</small></div></article>
      </div>
    </div>`;
}

const shortPeriod = (period, bucket) => {
  if (bucket === "month") return new Date(`${period}-01T00:00:00Z`).toLocaleDateString("uk-UA", { month: "short", year: "numeric" });
  const date = new Date(`${period}T00:00:00Z`);
  const text = date.toLocaleDateString("uk-UA", { day: "numeric", month: "short" });
  if (bucket !== "week") return text;
  const end = new Date(date.getTime() + 6 * 86_400_000).toLocaleDateString("uk-UA", { day: "numeric", month: "short" });
  return `${text} – ${end}`;
};

/** Графік малюється в справжніх пікселях: на телефоні він вужчий, а не дрібніший. */
const MAX_CHART = 1000;
const CHART_FRAME = 38;
function chartWidth() {
  const room = (root()?.clientWidth || 0) - CHART_FRAME;
  return room > 0 ? Math.min(MAX_CHART, Math.max(260, Math.round(room))) : MAX_CHART;
}
/** Скільки місця потрібно одному підпису дати, щоб сусідні не злипались. */
const LABEL_ROOM = { day: 85, week: 170, month: 130 };

/** The chart: one area per series that is switched on, on one scale. */
function chartHtml(data) {
  const series = data.series || [];
  const shown = SERIES.filter(([key]) => reportsState.shown.has(key));
  const width = chartWidth();
  const height = width < 600 ? 220 : 260;
  const pad = { left: 44, right: 12, top: 12, bottom: 30 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;
  const max = Math.max(1, ...series.flatMap((row) => shown.map(([key]) => row[key] || 0)));
  const nice = (() => { const step = 10 ** Math.floor(Math.log10(max)); return Math.ceil(max / step) * step; })();
  const x = (index) => pad.left + (series.length <= 1 ? plotW / 2 : (index / (series.length - 1)) * plotW);
  const y = (value) => pad.top + plotH - (value / nice) * plotH;
  const grid = [0, 0.25, 0.5, 0.75, 1].map((share) => {
    const value = Math.round(nice * share);
    return `<line x1="${pad.left}" x2="${width - pad.right}" y1="${y(value)}" y2="${y(value)}" class="reports-grid" /><text x="${pad.left - 8}" y="${y(value) + 4}" class="reports-axis" text-anchor="end">${data.series ? number(value) : WAIT}</text>`;
  }).join("");
  const every = Math.max(1, Math.ceil(series.length / Math.min(8, Math.max(1, Math.floor(plotW / LABEL_ROOM[data.bucket])))));
  // The last period always gets its label; the regular one before it gives way when they would touch.
  const ticks = series.map((row, index) => ((index % every === 0 && series.length - 1 - index >= every) || index === 0 || index === series.length - 1)
    ? `<text x="${x(index)}" y="${height - 8}" class="reports-axis" text-anchor="${series.length === 1 ? "middle" : index === 0 ? "start" : index === series.length - 1 ? "end" : "middle"}">${escapeHtml(shortPeriod(row.period, data.bucket))}</text>` : "").join("");
  const areas = shown.map(([key, , color]) => {
    if (!series.length) return "";
    const points = series.map((row, index) => `${x(index).toFixed(1)},${y(row[key] || 0).toFixed(1)}`);
    const area = `M${x(0).toFixed(1)},${y(0)} L${points.join(" L")} L${x(series.length - 1).toFixed(1)},${y(0)} Z`;
    return `<path d="${area}" fill="${color}" fill-opacity="0.18" /><polyline points="${points.join(" ")}" fill="none" stroke="${color}" stroke-width="2" stroke-linejoin="round" />`;
  }).join("");
  const dots = series.length === 1 ? shown.map(([key, , color]) => `<circle cx="${x(0)}" cy="${y(series[0][key] || 0)}" r="4" fill="${color}" />`).join("") : "";
  const total = (key) => data.series && series.reduce((sum, row) => sum + (row[key] || 0), 0);
  // Напис — усередині графіка: поява чи зникнення не зсуває сторінку.
  const empty = data.series && !series.some((row) => shown.some(([key]) => row[key]))
    ? `<text x="${pad.left + plotW / 2}" y="${pad.top + plotH / 2 - 8}" class="reports-axis" text-anchor="middle">За цей період таких подій не було.</text>` : "";
  return `
    <section class="reports-chart-card">
      <div class="reports-chart-head">
        ${segmentedHtml(Object.entries(BUCKETS), reportsState.filters.bucket, "data-reports-bucket", { tabs: true })}
      </div>
      <svg class="reports-chart" viewBox="0 0 ${width} ${height}" role="img" aria-label="Графік листів за періодами">${grid}${areas}${dots}${ticks}${empty}</svg>
      <div class="reports-series">${SERIES.map(([key, text, color]) => `<button type="button" class="${reportsState.shown.has(key) ? "is-on" : ""}" aria-pressed="${reportsState.shown.has(key)}" data-reports-series="${key}"><i style="background:${color}"></i>${text} <small>${number(total(key))}</small></button>`).join("")}</div>
    </section>`;
}

export function renderReports() {
  const page = root();
  if (!page) return;
  const data = reportsState.data || waiting();
  const { from, to } = reportsRange();
  const csv = `/api/esp/reports/senders?format=csv&by=sender${from ? `&from=${from}` : ""}${to ? `&to=${to}` : ""}`;
  const head = `
    <div class="reports-head">
      <button type="button" class="text-button" data-reports-explain aria-expanded="${reportsState.explain}"><i data-lucide="book-open"></i><span>Як рахуємо</span></button>
      <a class="text-button reports-csv" href="${csv}" download><i data-lucide="download"></i><span>Експорт CSV</span></a>
    </div>
    ${reportsState.explain ? `<div class="mail-banner reports-explain"><i data-lucide="info"></i><p>Усе — з журналу відправок. <b>Надіслано</b> — листи, які прийняв Gmail; <b>доставлено</b> — надіслані мінус bounce; <b>воронка</b> рахує людей: скільки отримали хоч один лист, скільки відповіли, скільки відповіли позитивно (мітка відповіді, з правками людей). <b>Відкриттів і кліків немає</b>: листи без пікселя й переписаних посилань, тож такі числа були б вигадані. Період — за датою події в UTC.</p></div>` : ""}`;
  drawnWidth = chartWidth();
  patchHtml(page, `${head}${errorHtml()}${filtersHtml()}${cardsHtml(data)}${chartHtml(data)}`);
  refreshIcons(page);
}

// ── дії ───────────────────────────────────────────────────────────────────

root()?.addEventListener("change", (event) => {
  const filter = { reportsCampaign: "campaign", reportsSender: "sender", reportsDays: "days" }[event.target.id];
  if (!filter) return;
  reportsState.filters[filter] = event.target.value;
  if (filter === "days") for (const hook of periodHooks) hook();
  void loadReports();
});

root()?.addEventListener("click", (event) => {
  if (event.target.closest("[data-reports-again]")) return void loadReports();
  if (event.target.closest("[data-reports-explain]")) { reportsState.explain = !reportsState.explain; return renderReports(); }
  const bucket = event.target.closest("[data-reports-bucket]")?.dataset.reportsBucket;
  if (bucket) {
    const { data, range } = reportsState;
    reportsState.filters.bucket = bucket;
    // Картки від днів, тижнів чи місяців не залежать: чекає лише графік.
    if (data && !seenViews().has(viewKey())) Object.assign(reportsState, { key: viewKey(), data: { ...data, series: null, bucket }, range, error: "" });
    return void loadReports();
  }
  const series = event.target.closest("[data-reports-series]")?.dataset.reportsSeries;
  if (series) {
    if (reportsState.shown.has(series)) { if (reportsState.shown.size > 1) reportsState.shown.delete(series); }
    else reportsState.shown.add(series);
    renderReports();
  }
});

// Повернули телефон чи змінили вікно — графік перемальовується під нову ширину.
if (globalThis.ResizeObserver && root()) {
  new ResizeObserver(() => { if (drawnWidth && root().clientWidth && chartWidth() !== drawnWidth) renderReports(); }).observe(root());
}
