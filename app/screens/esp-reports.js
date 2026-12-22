// Звіти → таблиці (ESP 16): щодня по відправнику й домену, по кампанії — з
// внеском кожного кроку, темою, версією тексту й джерелом ліда; CSV для таблиць.
// Внизу — строк зберігання: скільки неактивних лідів чекають анонімізації.
//
// Відкриттів і кліків тут немає й не буде: листи без пікселя й переписаних
// посилань (ESP 2), тож будь-яке таке число було б вигадане.

import { answerTurn, api, escapeAttr, escapeHtml, onScreen, patchHtml, refreshIcons, uaPlural } from "../core.js";
import { onCacheReset, recallScreen, rememberScreen } from "../cache.js";
import { segmentedHtml } from "../controls.js";
import { onReportsPeriod, periodText, reportsRange, reportsState } from "./mail-reports.js";

const VIEWS = { campaigns: "Кампанії", senders: "Відправники", domains: "Домени" };
const WAIT = "—";
/** Стільки рядків по днях малюється одразу; решта — кнопкою. «Разом» завжди рахує всі. */
const FIRST_ROWS = 300;

// Кожна відповідь — окремо: повільна не тримає решту сторінки.
const part = () => ({ data: null, loading: false, error: "" });
const emptyState = () => ({ view: "campaigns", daily: { ...part(), days: null, range: null }, campaigns: part(), retention: part(), open: new Set(), allRows: false, notice: null, busy: false });

export const espReportsState = emptyState();
const turns = { daily: answerTurn(), campaigns: answerTurn(), retention: answerTurn() };
let recalled = false;

// Інша людина в цій вкладці не бачить чужих цифр.
onCacheReset(() => {
  for (const turn of Object.values(turns)) turn.next();
  recalled = false;
  Object.assign(espReportsState, emptyState());
});

onScreen("reports", {
  open: () => void loadEspReports(),
  // Те, що саме читається, і так принесе свіже.
  fresh: () => { for (const name of Object.keys(READS)) if (!espReportsState[name].loading) void load(name); }
});
onReportsPeriod(() => { espReportsState.allRows = false; void load("daily"); });

const root = () => document.getElementById("espReportsBody");
const READS = {
  daily: (range) => api(`/api/esp/reports/senders?from=${range.from}`, { stale: true }),
  campaigns: async () => (await api("/api/esp/reports/campaigns", { stale: true })).campaigns || [],
  retention: () => api("/api/esp/retention", { stale: true })
};

function recall() {
  if (recalled) return;
  recalled = true;
  const saved = recallScreen("reportTables")?.value;
  const state = espReportsState;
  if (saved?.daily) Object.assign(state.daily, saved.daily);
  if (saved?.campaigns) state.campaigns.data = saved.campaigns;
  if (saved?.retention) state.retention.data = saved.retention;
}

function remember() {
  const { daily, campaigns, retention } = espReportsState;
  rememberScreen("reportTables", {
    daily: daily.data && { data: daily.data, days: daily.days, range: daily.range },
    campaigns: campaigns.data, retention: retention.data
  });
}

async function load(name) {
  if (!root()) return;
  const mine = turns[name].next();
  const state = espReportsState[name];
  const days = Number(reportsState.filters.days);
  const range = reportsRange();
  // Рядки іншого періоду не стоять під новим підписом.
  if (name === "daily" && state.days !== days) Object.assign(state, { data: null, range: null, days, error: "" });
  state.loading = true;
  renderEspReports();
  try {
    const data = await READS[name](range);
    if (!turns[name].is(mine)) return;
    Object.assign(state, { data, error: "" }, name === "daily" ? { range } : {});
    remember();
  } catch (error) {
    if (!turns[name].is(mine)) return;
    state.error = error?.status === 403 ? "Звіти бачить команда з правом читати відповіді." : error?.message || "Звіти не прочиталися.";
    // Право забрали — збережених цифр теж не показуємо.
    if (error?.status === 403) { state.data = null; remember(); }
  }
  state.loading = false;
  renderEspReports();
}

export async function loadEspReports() {
  recall();
  await Promise.all(Object.keys(READS).map(load));
}

const pct = (value) => `${String(value).replace(".", ",")}%`;
const withRate = (value, share) => `${value}<span class="esp-report-sub"> · ${pct(share)}</span>`;
const waitRow = (columns) => `<tr data-key="wait">${`<td>${WAIT}</td>`.repeat(columns)}</tr>`;
const codes = (map) => Object.entries(map || {}).map(([code, count]) => `${escapeHtml(code)}×${count}`).join(" ") || "—";

function dailyTable(rows, by) {
  if (rows && !rows.length) return `<p class="esp-subtle">За цей період листів не було.</p>`;
  const totals = (rows || []).reduce((sum, row) => {
    for (const key of ["sent", "bounces", "replies", "positive", "unsubscribes"]) sum[key] = (sum[key] || 0) + row[key];
    return sum;
  }, {});
  const shown = espReportsState.allRows ? rows || [] : (rows || []).slice(0, FIRST_ROWS);
  const total = (key) => (rows ? totals[key] : WAIT);
  return `<div class="table-wrap" data-key="${by}"><table class="esp-report-table">
    <thead><tr><th>День</th><th>${by === "domains" ? "Домен" : "Відправник"}</th><th>Надіслано</th><th>Bounce</th><th>Коди</th><th>Відповіді</th><th>Позитивні</th><th>Автовідп.</th><th>Відписки</th></tr></thead>
    <tbody>${rows ? "" : waitRow(9)}${shown.map((row) => `<tr data-key="${escapeAttr(`${row.day} ${by === "domains" ? row.domain : row.sender}`)}">
      <td>${escapeHtml(row.day)}</td>
      <td>${escapeHtml(by === "domains" ? `${row.domain} (${row.senders})` : row.sender)}</td>
      <td>${row.sent}<span class="esp-report-sub"> · ${row.firsts}+${row.followups}</span></td>
      <td class="${row.bounceRate >= 3 ? "is-bad" : ""}">${row.bounces}<span class="esp-report-sub"> · ${pct(row.bounceRate)}</span></td>
      <td class="esp-report-codes">${codes(row.bounceCodes)}</td>
      <td>${row.replies}</td><td>${row.positive}</td><td>${row.autoreplies}</td><td>${row.unsubscribes}</td>
    </tr>`).join("")}</tbody>
    <tfoot><tr><td>Разом</td><td></td><td>${total("sent")}</td><td>${total("bounces")}</td><td></td><td>${total("replies")}</td><td>${total("positive")}</td><td></td><td>${total("unsubscribes")}</td></tr></tfoot>
  </table></div>
  ${rows && shown.length < rows.length ? `<button type="button" class="text-button" data-esp-report-all>Показати всі рядки (${rows.length})</button>` : ""}
  <p class="esp-subtle">«Надіслано» — перші листи + фолоуапи. Bounce вище 3% за день підсвічено.</p>`;
}

function splitTable(title, rows, key) {
  if (rows.length < 2) return "";
  return `<div class="esp-report-split"><h4>${title}</h4><table class="esp-report-table is-compact">
    <thead><tr><th></th><th>Людей</th><th>Відповіли</th><th>Позитивні</th></tr></thead>
    <tbody>${rows.map((row) => `<tr><td>${escapeHtml(row[key])}</td><td>${row.people}</td><td>${row.replied} · ${pct(row.replyRate)}</td><td>${row.positive} · ${pct(row.positiveRate)}</td></tr>`).join("")}</tbody>
  </table></div>`;
}

/** Одна таблиця, рядок на кампанію; листи, теми, версії й джерела — у розгортанні. */
function campaignsHtml(campaigns) {
  if (campaigns && !campaigns.length) return `<p class="esp-subtle">Жодна кампанія ще не надіслала листів.</p>`;
  return `<div class="table-wrap" data-key="campaigns"><table class="esp-report-table is-compact esp-report-campaigns">
    <thead><tr><th>Кампанія</th><th>Людей</th><th>Відповіли</th><th>Позитивні</th><th>Hard bounce</th><th>Відписались</th></tr></thead>
    <tbody>${campaigns ? "" : waitRow(6)}${(campaigns || []).map((campaign) => {
      const open = espReportsState.open.has(campaign.campaignId);
      return `<tr data-key="${escapeAttr(campaign.campaignId)}">
        <td><button type="button" class="text-button esp-report-open" data-esp-report-campaign="${escapeAttr(campaign.campaignId)}" aria-expanded="${open}"><i data-lucide="${open ? "chevron-down" : "chevron-right"}"></i><span>${escapeHtml(campaign.name)}</span></button></td>
        <td>${campaign.people}</td><td>${withRate(campaign.replied, campaign.replyRate)}</td><td>${withRate(campaign.positive, campaign.positiveRate)}</td><td>${campaign.bounced}</td><td>${campaign.unsubscribed}</td>
      </tr>${open ? `<tr class="esp-report-details" data-key="${escapeAttr(`details ${campaign.campaignId}`)}"><td colspan="6">${campaignDetails(campaign)}</td></tr>` : ""}`;
    }).join("")}</tbody>
  </table></div>`;
}

function campaignDetails(campaign) {
  return `<table class="esp-report-table is-compact">
      <thead><tr><th>Лист</th><th>Надіслано</th><th>Відповіли на нього</th><th>Позитивні</th><th>Частка всіх відповідей</th></tr></thead>
      <tbody>${campaign.steps.map((step) => `<tr><td>${step.step}-й</td><td>${step.sent}</td><td>${step.replied} · ${pct(step.replyRate)}</td><td>${step.positive}</td>
        <td><span class="esp-report-bar"><span style="width:${Math.min(100, step.shareOfReplies)}%"></span></span> ${pct(step.shareOfReplies)}</td></tr>`).join("")}</tbody>
    </table>
    <div class="esp-report-splits">
      ${splitTable("Тема першого листа", campaign.bySubject, "subject")}
      ${splitTable("Версія тексту", campaign.byVariant, "variant")}
      ${splitTable("Джерело ліда", campaign.bySource, "source")}
    </div>`;
}

function retentionHtml(retention) {
  const last = !retention ? `востаннє ${WAIT}` : retention.last
    ? `востаннє ${escapeHtml(new Date(retention.last.at).toLocaleDateString("uk-UA"))}, анонімізовано ${retention.last.count}`
    : "ще не запускався";
  return `<div class="esp-report-retention" data-key="retention">
    <div>
      <strong>Строк зберігання${retention ? ` — ${retention.days} днів` : ""}</strong>
      <p class="esp-subtle">Завершені й зупинені ланцюжки без руху довше за строк знеособлюються щодня: адреса стає хешем, ім'я, компанія й посада зникають, лишаються країна й джерело для звітів. Виключення (відписки, «ні», hard bounce) — назавжди. Зараз чекають: <b>${retention ? retention.due : WAIT}</b>; ${last}.</p>
      ${errorHtml("retention")}
    </div>
    ${retention?.canRun ? `<button type="button" class="text-button" data-esp-retention-run${espReportsState.busy || !retention.due ? " disabled" : ""}><i data-lucide="eraser"></i><span>Знеособити зараз</span></button>` : ""}
  </div>`;
}

function errorHtml(name) {
  const { error, data, loading } = espReportsState[name];
  if (!error) return "";
  return `<p class="esp-notice is-bad" role="alert" data-key="${name}-error">${escapeHtml(error)}${data ? " Показано прочитане раніше." : ""}
    <button type="button" class="text-button" data-esp-report-again="${name}">${loading ? "Повторюю…" : "Повторити"}</button></p>`;
}

/** За який час і за кого цифри в таблиці: сервер рахує кампанії лише за весь час. */
function scopeHtml(name) {
  const { range, loading } = espReportsState[name];
  const text = name === "campaigns"
    ? "<b>За весь час</b>, усі пошти. Період угорі на цю таблицю не діє."
    : `Період: <b>${escapeHtml(periodText(range || reportsRange()))}</b>, як угорі. Усі кампанії й пошти.`;
  return `<p class="esp-subtle esp-report-scope">${text}${loading ? " Оновлюю…" : ""}</p>`;
}

export function renderEspReports() {
  const page = root();
  if (!page) return;
  const state = espReportsState;
  const name = state.view === "campaigns" ? "campaigns" : "daily";
  const csv = name === "campaigns"
    ? "/api/esp/reports/campaigns?format=csv"
    : `/api/esp/reports/senders?format=csv&by=${state.view === "domains" ? "domain" : "sender"}&from=${reportsRange().from}`;
  patchHtml(page, `
    <div class="esp-report-bar-row">
      ${segmentedHtml(Object.entries(VIEWS), state.view, "data-esp-report-view", { tabs: true })}
      <a class="text-button esp-report-csv" href="${csv}" download><i data-lucide="download"></i><span>CSV</span></a>
    </div>
    ${scopeHtml(name)}
    ${errorHtml(name)}
    ${name === "campaigns" ? campaignsHtml(state.campaigns.data) : dailyTable(state.daily.data ? state.daily.data[state.view] || [] : null, state.view)}
    ${state.notice ? `<p class="esp-notice ${state.notice.bad ? "is-bad" : ""}" role="status" data-key="notice">${escapeHtml(state.notice.text)}</p>` : ""}
    ${retentionHtml(state.retention.data)}`);
  refreshIcons(page);
}

/** Імена й адреси зникають без відновлення: спершу свіжа кількість людей і згода. */
async function runRetention() {
  const state = espReportsState;
  if (state.busy) return;
  Object.assign(state, { busy: true, notice: null });
  renderEspReports();
  try {
    const { due } = await api("/api/esp/retention");
    if (!due) state.notice = { text: "Зараз знеособлювати нікого." };
    else if (window.confirm(`Знеособити ${due} ${uaPlural(due, "людину", "людини", "людей")}? Імена, адреси, компанії й посади зникнуть із кампаній назавжди. Відмінити не можна.`)) {
      const result = await api("/api/esp/retention/run", { method: "POST", body: "{}" });
      state.notice = { text: `Знеособлено: ${result.anonymized}.` };
    } else return;
  } catch (error) {
    state.notice = { text: error?.message || "Не вдалося.", bad: true };
  } finally {
    state.busy = false;
    renderEspReports();
  }
  await loadEspReports();
}

root()?.addEventListener("click", (event) => {
  const state = espReportsState;
  const hit = (name) => event.target.closest(`[data-esp-${name}]`);
  const view = hit("report-view")?.dataset.espReportView;
  if (view) { Object.assign(state, { view, allRows: false }); return renderEspReports(); }
  const campaign = hit("report-campaign")?.dataset.espReportCampaign;
  if (campaign) {
    if (!state.open.delete(campaign)) state.open.add(campaign);
    return renderEspReports();
  }
  if (hit("report-all")) { state.allRows = true; return renderEspReports(); }
  const again = hit("report-again")?.dataset.espReportAgain;
  if (again) return void load(again);
  if (hit("retention-run")) void runRetention();
});
