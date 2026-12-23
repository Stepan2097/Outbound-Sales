// WorkSpace → порівняння LinkedIn-кампаній (етап 6/6 плану кампаній і пінгів, 16.10.2026;
// з «Пошта → Звіти» перенесено у WorkSpace того ж дня, аудит P1).
//
// Кампанії поруч: людей, написали, прийняли, відповіли, кваліфіковані відповіді на
// 100 написаних, дзвінки. Головне число — кваліфіковані на 100 написаних (лідген-
// стратегія 10.2026, §5). Рядок розгортається в список відповідей: у кожної мітка
// (AI ставить, лідген змінює одним кліком — і звіт одразу перераховується).
// Звіти ESP (mail-reports.js) цей блок не чіпає.

import { onCacheReset, rememberRead } from "../cache.js";
import { answerTurn, api, escapeAttr, escapeHtml, onScreen, patchHtml, refreshIcons } from "../core.js";
import { knownCampaigns } from "./lead-campaigns.js";

// WorkSpace (16.10): порівняння кампаній поруч із кампаніями, не в «Пошта → Звіти».
onScreen("workspace", { open: () => void openReport(), fresh: () => void openReport(), warm: () => ["/api/campaign-report", "/api/lead-campaigns", "/api/warmup/folders"] });

// Кампанії лідгенів мають стан active / paused (lead-campaigns.mjs); running — давніший запис.
const STATES = { active: "Іде", running: "Іде", paused: "Пауза", done: "Завершена", draft: "Чернетка" };
const blank = () => ({
  data: null, error: "", actionError: "", starting: false, open: "",
  // campaignId → { list, error }; contactId → мітка, яку зараз записуємо; contactId → чому не записалась.
  replies: {}, pending: new Map(), labelErrors: {},
  // contactId → { label, at }: записані тут мітки; відповідь, запитана раніше за запис, їх не перекриє.
  saved: new Map(), asked: {}, recount: false
});
const report = blank();
const turn = answerTurn();
const REPORT = "/api/campaign-report";
const TICK_MS = 4000;
let clock = 0;
let timer = null;

onCacheReset(() => {
  turn.next();
  window.clearTimeout(timer);
  Object.assign(report, blank());
});

const onThisScreen = () => Boolean(document.getElementById("view-workspace")?.classList.contains("active"));

async function openReport() {
  if (report.open) void loadReplies(report.open);
  await loadCampaignReport();
}

/** `live` — після запису й на такті AI: лише нова відповідь сервера, не збережена. */
async function loadCampaignReport({ live = false } = {}) {
  const mine = turn.next();
  const jobBefore = report.data ? JSON.stringify(report.data.job || null) : "";
  window.clearTimeout(timer);
  renderCampaignReport();
  try {
    const data = await api(REPORT, live ? {} : { stale: true });
    if (!turn.is(mine)) return;
    if (live) rememberRead(REPORT, data);
    Object.assign(report, { data, error: "" });
  } catch (error) {
    if (!turn.is(mine)) return;
    report.error = error?.message || "сервер не відповів.";
  }
  renderCampaignReport();
  // AI закінчив — його мітки вже можна показати у відкритих відповідях.
  const job = report.data?.job;
  if (jobBefore && job && !job.running && jobBefore !== JSON.stringify(job) && report.open) void loadReplies(report.open);
  followJob();
}

/** Поки AI ставить мітки — один таймер на сторінку і лише на відкритому екрані. */
function followJob() {
  window.clearTimeout(timer);
  if (!report.data?.job?.running) return;
  timer = window.setTimeout(() => { if (onThisScreen()) void loadCampaignReport({ live: true }); }, TICK_MS);
}

async function loadReplies(campaignId) {
  const asked = (clock += 1);
  report.asked[campaignId] = asked;
  const shown = report.replies[campaignId];
  let next;
  try {
    const payload = await api(`/api/campaign-report/replies?campaignId=${encodeURIComponent(campaignId)}`);
    next = { list: (payload.replies || []).map((item) => {
      const own = report.saved.get(item.contactId);
      return own && own.at > asked ? { ...item, label: own.label, labelBy: "human" } : item;
    }), error: "" };
  } catch (error) {
    next = { list: shown?.list || null, error: error?.message || "сервер не відповів." };
  }
  if (report.asked[campaignId] !== asked) return;
  report.replies[campaignId] = next;
  renderCampaignReport();
}

/** Мітка видна одразу; сервер відмовив — вертається попередня, а причина стоїть поруч. */
async function setReplyLabel(contactId, label) {
  if (report.pending.has(contactId)) return;
  const { pending, saved, labelErrors } = report;
  pending.set(contactId, label);
  delete labelErrors[contactId];
  renderCampaignReport();
  let failed = false;
  try {
    await api("/api/campaign-report/label", { method: "POST", body: JSON.stringify({ contactId, label }) });
    saved.set(contactId, { label, at: (clock += 1) });
    for (const replies of Object.values(report.replies)) {
      replies.list = replies.list?.map((item) => (item.contactId === contactId ? { ...item, label, labelBy: "human" } : item)) || null;
    }
  } catch (error) {
    failed = true;
    labelErrors[contactId] = error?.message || "сервер не відповів.";
  }
  pending.delete(contactId);
  if (pending !== report.pending) return; // увійшла інша людина
  renderCampaignReport();
  // Кілька міток поспіль — одне перечитування цифр, після останньої.
  if (!failed) report.recount = true;
  if (report.recount && !report.pending.size) {
    report.recount = false;
    await loadCampaignReport({ live: true });
  }
}

async function startLabelling() {
  if (report.starting) return;
  Object.assign(report, { starting: true, actionError: "" });
  renderCampaignReport();
  try {
    await api("/api/campaign-report/ai", { method: "POST", body: "{}" });
  } catch (error) {
    report.actionError = error?.message || "AI зараз недоступний.";
  }
  report.starting = false;
  await loadCampaignReport({ live: true });
}

const per100 = (value) => (value == null ? "—" : String(value).replace(".", ","));

const COLUMNS = ["Людей", "Написали", "Прийняли", "Відповіли", "Кваліфіковані", "На 100 написаних", "Дзвінки"];
const cell = (index, value, extra = "") => `<td data-label="${COLUMNS[index]}"${index === 5 ? ' class="campaign-report-key"' : ""}><b>${value}</b>${extra}</td>`;

function rowHtml(campaign) {
  const isOpen = report.open === campaign.id;
  // Людей рахують лише в живих кампаніях: на паузі нуль означав би «ніхто не відповів», а це не так.
  const paused = campaign.state === "paused";
  const count = (value) => (paused && !value ? "—" : value ?? "—");
  return `
    <tr class="campaign-report-row${isOpen ? " is-open" : ""}" data-key="${escapeAttr(campaign.id)}" data-campaign-report-open="${escapeAttr(campaign.id)}">
      <td><button type="button" class="text-button" aria-expanded="${isOpen}"><i data-lucide="${isOpen ? "chevron-down" : "chevron-right"}"></i><span>${escapeHtml(campaign.name || "Без назви")}</span></button>
        <small>${escapeHtml(STATES[campaign.state] || campaign.state || "")}${paused ? " · на паузі не рахується" : ""}</small></td>
      ${cell(0, count(campaign.people))}
      ${cell(1, count(campaign.written))}
      ${cell(2, count(campaign.accepted))}
      ${cell(3, count(campaign.replied), campaign.unlabeled ? ` <small title="Відповіді без мітки">· ${campaign.unlabeled} без мітки</small>` : "")}
      ${cell(4, count(campaign.qualified))}
      ${cell(5, paused && !campaign.qualifiedPer100 ? "—" : per100(campaign.qualifiedPer100))}
      ${cell(6, count(campaign.calls))}
    </tr>
    ${isOpen ? `<tr class="campaign-report-replies" data-key="${escapeAttr(campaign.id)}:replies"><td colspan="8">${repliesHtml(campaign)}</td></tr>` : ""}`;
}

// Місце під рядки, поки звіт рахується вперше: «—», а не нулі.
// Список кампаній приходить раніше за цифри: їхні рядки стоять одразу, цифри стають на свої місця.
const waitingRowHtml = () => knownCampaigns()?.map(({ id, name, state }) => rowHtml({ id, name, state })).join("") || `<tr class="campaign-report-wait" data-key="wait"><td role="status">Рахуємо кампанії…</td>${COLUMNS.map((_, index) => cell(index, "—")).join("")}</tr>`;

const problemHtml = (text, again) => `<p class="campaign-report-problem" role="alert"><span>${escapeHtml(text)}</span>${again ? ` <button type="button" class="text-button" ${again}><i data-lucide="refresh-cw"></i><span>Повторити</span></button>` : ""}</p>`;

function repliesHtml(campaign) {
  const campaignId = campaign.id;
  const { list, error } = report.replies[campaignId] || {};
  const failed = error ? problemHtml(`Відповіді не прочиталися: ${error}`, "data-replies-again") : "";
  if (!list) return failed || `<div class="empty-state" role="status">Читаємо відповіді...</div>`;
  if (!list.length) return `${failed}<div class="empty-state">${campaign.state === "paused" ? "На паузі відповіді не рахуються." : "У цій кампанії ще ніхто не відповів."}</div>`;
  const labels = report.data?.labels || [];
  return `${failed}<ul class="campaign-report-list">${list.map((item) => {
    const pending = report.pending.get(item.contactId);
    const label = pending || item.label;
    const by = pending ? "записую…" : label ? (item.labelBy === "ai" ? "мітка AI" : "мітка людини") : "без мітки";
    return `
    <li data-key="${escapeAttr(item.contactId)}">
      <div class="campaign-report-who"><b>${escapeHtml(item.name || "Без імені")}</b><span>${escapeHtml([item.position, item.company].filter(Boolean).join(" · "))}</span></div>
      <p>${escapeHtml(item.reply || "(без тексту)")}</p>
      <div class="campaign-report-labels" role="group" aria-label="Мітка відповіді">
        ${labels.map(([key, title]) => `<button type="button" class="campaign-report-label${label === key ? " is-on" : ""}" data-reply-label="${escapeAttr(key)}" data-contact="${escapeAttr(item.contactId)}" aria-pressed="${label === key}" aria-disabled="${Boolean(pending)}">${escapeHtml(title)}</button>`).join("")}
        <small>${by}</small>
      </div>
      ${report.labelErrors[item.contactId] ? problemHtml(`Мітка не збереглась: ${report.labelErrors[item.contactId]}`) : ""}
    </li>`;
  }).join("")}</ul>`;
}

function renderCampaignReport() {
  const root = document.getElementById("campaignReportRoot");
  if (!root) return;
  const data = report.data;
  const job = data?.job;
  const jobLine = job?.running ? `AI ставить мітки: ${job.done} з ${job.total}…` : job && job.total ? `AI розмітив ${job.done - job.failed} з ${job.total}${job.failed ? `, не вдалось ${job.failed}` : ""}.` : "";
  // Кнопка — лише коли є що розмічати (Марко 19.10: «нічого не робить, не розумію для чого
  // вона»): мітки AI ставить і сам кожні 10 хв, кнопка — щоб не чекати.
  const unlabeled = (data?.campaigns || []).reduce((sum, row) => sum + (Number(row.unlabeled) || 0), 0);
  const action = job?.running
    ? ""
    : unlabeled
      ? `<button type="button" class="text-button" data-campaign-report-ai ${report.starting ? "disabled" : ""} title="Відповіді без мітки: AI скаже, кваліфікована, не ICP, відмова, тільки трафік чи інше. Сам він це робить кожні 10 хв."><i data-lucide="sparkles"></i><span>Розмітити нові відповіді (${unlabeled})</span></button>`
      : data ? `<span class="campaign-report-quiet" title="Мітки відповідей (кваліфікована, не ICP, відмова…) AI ставить сам кожні 10 хв.">Усі відповіді розмічено · AI робить це сам кожні 10 хв</span>` : '<span class="campaign-report-quiet is-waiting" aria-hidden="true">Усі відповіді розмічено · AI робить це сам кожні 10 хв</span>';
  const head = `
    <div class="campaign-report-head">
      <div><h2 title="Головне число — кваліфіковані відповіді на 100 написаних; дзвінки — як підтвердження.">Порівняння кампаній</h2></div>
      ${action}
    </div>
    ${jobLine ? `<p class="campaign-report-job">${escapeHtml(jobLine)}</p>` : ""}
    ${report.actionError ? problemHtml(report.actionError) : ""}
    ${report.error ? problemHtml(`${data ? "Не вдалося оновити, показано цифри, прочитані раніше" : "Звіт не прочитався"}: ${report.error}`, "data-campaign-report-again") : ""}`;
  const rows = data ? (data.campaigns || []).map(rowHtml).join("") : report.error ? "" : waitingRowHtml();
  const empty = data ? `<div class="empty-state">Кампаній лідгенів ще немає — «Нова кампанія» вище.</div>` : "";
  patchHtml(root, `<section class="campaign-report panel blk-metrics">${head}${rows ? `
    <div class="campaign-report-scroll" data-key="table"><table class="campaign-report-table">
      <thead><tr><th>Кампанія</th>${COLUMNS.map((title) => `<th>${title}</th>`).join("")}</tr></thead>
      <tbody>${rows}</tbody>
    </table></div>` : empty}</section>`);
  refreshIcons(root);
}

document.addEventListener("lead-campaigns:known", () => { if (!report.data) renderCampaignReport(); });

document.addEventListener("click", (event) => {
  const target = event.target instanceof Element ? event.target : null;
  if (!target?.closest("#campaignReportRoot")) return;
  const label = target.closest("[data-reply-label]");
  if (label) return void setReplyLabel(label.dataset.contact, label.dataset.replyLabel);
  if (target.closest("[data-replies-again]")) {
    if (report.replies[report.open]) report.replies[report.open].error = "";
    renderCampaignReport();
    return void loadReplies(report.open);
  }
  if (target.closest("[data-campaign-report-again]")) {
    report.error = "";
    return void loadCampaignReport();
  }
  if (target.closest("[data-campaign-report-ai]")) return void startLabelling();
  const row = target.closest("[data-campaign-report-open]");
  if (!row) return;
  const id = row.dataset.campaignReportOpen;
  report.open = report.open === id ? "" : id;
  renderCampaignReport();
  if (report.open) void loadReplies(report.open);
});
