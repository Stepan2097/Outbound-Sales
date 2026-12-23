// WorkSpace → кампанії лідгенів (таск f78ffd9a, 16.10.2026; «варіант А» Марка).
//
// Кампанія — стратегія аутріч: папки CRM, з яких її люди, продукт зі «Смислів»,
// сценарій (campaign-plan.js), нагадування й привід хвилі. Людина в кампанії, якщо
// вона в одній із її папок. З прогрівом не пов'язана: прогрів лише додає людей у
// друзі, веде активність і тягне діалоги в портал.

import { onCacheReset, rememberRead } from "../cache.js";
import { answerTurn, api, escapeAttr, escapeHtml, patchHtml, refreshIcons } from "../core.js";
import { loadPitchProducts, pitchProductName, pitchProducts } from "../pitch-products.js";
import { pitchProductOptions } from "../pitch-options.js";
import { bindPlanEditor, emptyPlan, loadScenarios, planSummaryHtml, readPlan, renderPlanEditor, samePlan, scenarioBook } from "./campaign-plan.js";

const CAMPAIGNS = "/api/lead-campaigns";
const blank = () => ({
  campaigns: [], loaded: false, error: "", written: false,
  folders: [], foldersReady: false, foldersError: "", productsReady: false,
  // Рядки: що зараз записується і що не вдалось — у кожної кампанії своє.
  busy: new Map(), rowErrors: {}, openId: null,
  // Форма: `base` — кампанія, як її відкрили; `draft` — набране; `formKey` — ця форма й ніяка інша.
  formOpen: false, formKey: "", base: null, draft: null, saving: false, problem: null, folderQuery: ""
});
const lead = blank();
const listTurn = answerTurn();
const folderTurn = answerTurn();
let forms = 0;

onCacheReset(() => {
  listTurn.next();
  folderTurn.next();
  returnTo = null;
  Object.assign(lead, blank());
});

/** Кожне читання дописує своє: список не чекає ні папок, ні продуктів, ні шаблонів. */
export async function loadLeadCampaigns() {
  void loadFolders();
  void loadPitchProducts().then(() => { lead.productsReady = true; renderLeadCampaigns(); });
  void loadScenarios().then(renderLeadCampaigns);
  await loadCampaigns();
}

// Свіжі шаблони сценарію — у відкриту форму.
document.addEventListener("scenarios:fresh", () => renderLeadCampaigns());

/** Список, щойно він відомий: порівняння кампаній одразу ставить під нього рядки. */
export const knownCampaigns = () => (lead.loaded || lead.error ? lead.campaigns : null);

async function loadCampaigns() {
  const mine = listTurn.next();
  renderLeadCampaigns();
  try {
    // Після запису збережена чи розпочата раніше відповідь уже стара — читаємо напряму.
    const written = lead.written;
    const payload = await api(CAMPAIGNS, written ? {} : { stale: true });
    if (!listTurn.is(mine)) return;
    if (written) rememberRead(CAMPAIGNS, payload);
    Object.assign(lead, { campaigns: payload.campaigns || [], loaded: true, error: "" });
  } catch (error) {
    if (!listTurn.is(mine)) return;
    lead.error = error?.message || "сервер не відповів.";
  }
  renderLeadCampaigns();
  document.dispatchEvent(new Event("lead-campaigns:known"));
}

async function loadFolders() {
  const mine = folderTurn.next();
  try {
    const payload = await api("/api/warmup/folders", { stale: true });
    if (!folderTurn.is(mine)) return;
    Object.assign(lead, { folders: payload.folders || [], foldersReady: true, foldersError: "" });
  } catch (error) {
    if (!folderTurn.is(mine)) return;
    lead.foldersError = error?.message || "CRM не відповіла.";
  }
  renderLeadCampaigns();
}

/** Відповідь на запис — одразу в список; читання, почате до запису, його вже не перекриє. */
function keepCampaign(campaign) {
  listTurn.next();
  lead.written = true;
  if (!campaign?.id) return;
  const at = lead.campaigns.findIndex((item) => item.id === campaign.id);
  if (at === -1) lead.campaigns = [...lead.campaigns, campaign];
  else lead.campaigns = lead.campaigns.map((item) => (item.id === campaign.id ? campaign : item));
}

// Кампанію створюють з картки ліда (Марко 22.10, таск a0c0820f): після збереження людину відносять
// до нової кампанії й повертають лідгена до того самого контакта; «Скасувати» теж повертає.
let returnTo = null; // { name, contactId, back(campaign|null) }

/** З картки ліда у Workspace: відкрити форму нової кампанії, а після неї — назад до людини. */
export function createCampaignFor({ name, contactId, back }) {
  returnTo = { name: name || "контакта", contactId: String(contactId || ""), back };
  openForm(null);
  document.querySelector('.nav-item[data-view="workspace"]')?.click();
  renderLeadCampaigns();
  document.getElementById("leadCampaignName")?.focus();
}

function goBack(campaign) {
  const target = returnTo;
  returnTo = null;
  target?.back?.(campaign);
}

const host = () => document.getElementById("leadCampaignPanel");
const planHost = () => document.getElementById("leadCampaignPlan");

/** Те, що стоїть у формі, коли її щойно відкрили. */
function draftOf(campaign) {
  return {
    name: campaign?.name || "",
    productId: campaign?.productId || "",
    folderIds: [...(campaign?.folderIds || [])],
    steps: (campaign?.silentSteps || [2, 3, 5, 7]).join(", "),
    approach: campaign?.approach || ""
  };
}

function openForm(campaign) {
  forms += 1;
  Object.assign(lead, { formOpen: true, formKey: `${campaign?.id || "new"}:${forms}`, base: campaign || null, draft: draftOf(campaign), saving: false, problem: null, folderQuery: "" });
}

function closeForm() {
  Object.assign(lead, { formOpen: false, formKey: "", base: null, draft: null, saving: false, problem: null });
}

/** Набране — зі сторінки у стан: форма далі малюється з нього, хай що прийшло з сервера. */
function captureDraft() {
  const form = document.getElementById("leadCampaignForm");
  if (!form || !lead.draft || form.dataset.key !== lead.formKey) return;
  const value = (id) => document.getElementById(id)?.value || "";
  lead.draft = {
    name: value("leadCampaignName"),
    productId: value("leadCampaignProduct"),
    folderIds: [...form.querySelectorAll("[data-lead-folder]:checked")].map((input) => input.value),
    steps: value("leadCampaignSteps"),
    approach: value("leadCampaignApproach")
  };
}

function folderName(id, campaign) {
  return lead.folders.find((folder) => folder.id === id)?.name || campaign?.folderNames?.[id] || (lead.foldersReady ? "папка, якої CRM не показує" : "—");
}

const againHtml = (what) => `<button class="text-button" type="button" ${what}><i data-lucide="refresh-cw"></i><span>Повторити</span></button>`;

function rowHtml(campaign) {
  const product = campaign.productId ? pitchProductName(campaign.productId) || (lead.productsReady ? campaign.productId : "—") : "без продукту";
  const open = lead.openId === campaign.id;
  const busy = lead.busy.get(campaign.id);
  const failed = lead.rowErrors[campaign.id];
  return `
    <article class="lead-campaign ${campaign.state === "paused" ? "is-paused" : ""}" data-key="${escapeAttr(campaign.id)}" data-lead-campaign="${escapeAttr(campaign.id)}">
      <div class="lead-campaign-head">
        <div class="lead-campaign-who">
          <strong>${escapeHtml(campaign.name)}</strong>
          <span class="pill ${campaign.state === "active" ? "state-run" : "state-pause"}">${campaign.state === "active" ? "іде" : "пауза"}</span>
        </div>
        <div class="lead-campaign-actions">
          <button class="text-button" type="button" data-lead-open aria-expanded="${open}"><i data-lucide="${open ? "chevron-up" : "route"}"></i><span>Сценарій</span></button>
          <button class="text-button" type="button" data-lead-state="${campaign.state === "active" ? "paused" : "active"}" ${busy ? "disabled" : ""}><i data-lucide="${campaign.state === "active" ? "pause" : "play"}"></i><span>${busy ? "Записую…" : campaign.state === "active" ? "Пауза" : "Запустити"}</span></button>
          <button class="text-button" type="button" data-lead-edit><i data-lucide="pencil"></i><span>Редагувати</span></button>
        </div>
      </div>
      ${failed ? `<p class="warmup-campaign-problem lead-campaign-failed" role="alert">${escapeHtml(failed)}</p>` : ""}
      <dl class="kv">
        <div><dt>Папки CRM</dt><dd>${escapeHtml(campaign.folderIds.map((id) => folderName(id, campaign)).join(", "))}</dd></div>
        <div><dt>Продукт</dt><dd>${escapeHtml(product)}</dd></div>
        <div><dt>Нагадування</dt><dd>через ${escapeHtml(campaign.silentSteps.join(" → "))} роб. дн.</dd></div>
        <div><dt>Ціль</dt><dd>${escapeHtml(campaign.plan?.goal || "—")}</dd></div>
      </dl>
      ${open ? `<div class="lead-campaign-body">${campaign.approach ? `<p class="lead-campaign-meta">Привід хвилі: ${escapeHtml(campaign.approach)}</p>` : ""}${planSummaryHtml(campaign.plan, { open: !planFolded })}</div>` : ""}
    </article>`;
}

function foldersPickerHtml(selected) {
  const query = lead.folderQuery.trim().toLowerCase();
  // Обрана папка, якої нема у списку CRM (або список ще читається), лишається видною й обраною.
  const known = new Set(lead.folders.map((folder) => folder.id));
  const missing = [...new Set([...(lead.base?.folderIds || []), ...selected])].filter((id) => !known.has(id)).map((id) => ({ id, name: folderName(id, lead.base) }));
  const shown = [...lead.folders.filter((folder) => selected.has(folder.id) || !query || folder.name.toLowerCase().includes(query)), ...missing];
  const state = lead.foldersReady ? "" : lead.foldersError
    ? `<p class="lead-again" role="alert"><span>Папки не прочиталися: ${escapeHtml(lead.foldersError)}</span> ${againHtml("data-lead-folders-again")}</p>`
    : '<p class="campaign-form-hint" role="status">Читаю папки…</p>';
  return `
    <input type="search" id="leadCampaignFolderQuery" placeholder="Знайти папку" value="${escapeAttr(lead.folderQuery)}" aria-label="Знайти папку" />
    ${state}
    <div class="lead-folders">${shown.map((folder) => `
      <label class="lead-folder ${selected.has(folder.id) ? "is-on" : ""}" data-key="${escapeAttr(folder.id)}">
        <input type="checkbox" data-lead-folder value="${escapeAttr(folder.id)}" ${selected.has(folder.id) ? "checked" : ""} />
        <span>${escapeHtml(folder.name)}</span><small>${escapeHtml(String(folder.contactCount ?? ""))}</small>
      </label>`).join("") || (lead.foldersReady ? '<p class="campaign-form-hint">Таких папок немає.</p>' : "")}</div>`;
}

function problemHtml(field) {
  return lead.problem?.field === field ? `<em class="warmup-campaign-problem" role="alert">${escapeHtml(lead.problem.text)}</em>` : "";
}

/** Продукт кампанії видно й поки «Смисли» читаються — без хибного «немає в Смислах». */
function productOptions(selectedId) {
  const products = pitchProducts();
  const waiting = selectedId && !lead.productsReady && !products.some((product) => product.id === selectedId);
  return pitchProductOptions(waiting ? [...products, { id: selectedId, name: "Читаю назву продукту…" }] : products, selectedId, escapeAttr, escapeHtml);
}

function formHtml(campaign, draft) {
  return `
    <form class="lead-campaign-form" id="leadCampaignForm" data-key="${escapeAttr(lead.formKey)}">
      ${returnTo && !campaign ? `<p class="lead-return"><i data-lucide="corner-up-left"></i><span>Після збереження — назад до <b>${escapeHtml(returnTo.name)}</b>, і цю людину буде віднесено до нової кампанії. «Скасувати» теж поверне до неї.</span></p>` : ""}
      <div class="campaign-form-section">
        <h3>Основне</h3>
        <div class="lead-form-grid">
          <label class="warmup-field"><span>Назва</span><input id="leadCampaignName" type="text" maxlength="120" value="${escapeAttr(draft.name)}" placeholder="Напр.: Оператори, що вже ллють Meta" />${problemHtml("name")}</label>
          <label class="warmup-field"><span>Продукт — зі «Смислів»</span><select id="leadCampaignProduct">${productOptions(draft.productId)}</select></label>
        </div>
      </div>
      <div class="campaign-form-section">
        <h3>Папки CRM — люди кампанії</h3>
        <p class="campaign-form-hint">Людина в кампанії, якщо вона в одній із цих папок; у кількох кампаніях — у першій за списком.</p>
        ${problemHtml("folders")}
        <div id="leadCampaignFolders">${foldersPickerHtml(new Set(draft.folderIds))}</div>
      </div>
      <div class="campaign-form-section campaign-plan-editor" id="leadCampaignPlan" data-patch-skip></div>
      <div class="campaign-form-section">
        <h3>Нагадування й привід</h3>
        <div class="lead-form-grid">
          <label class="warmup-field"><span>Лід мовчить — нагадати через (робочих днів)</span><input id="leadCampaignSteps" type="text" value="${escapeAttr(draft.steps)}" placeholder="3, 4, 7" /></label>
          <label class="warmup-field"><span>Привід хвилі, якщо є (конференція, акція)</span><input id="leadCampaignApproach" type="text" maxlength="2000" value="${escapeAttr(draft.approach)}" placeholder="Напр.: SiGMA World у Римі, 2–5.11" /></label>
        </div>
        <p class="campaign-form-hint">Після останнього нагадування й ще стількох днів тиші — статус CRM «Без відповіді».</p>
      </div>
      <div class="warmup-campaign-form-footer">
        <button class="primary-button" id="leadCampaignSaveBtn" type="submit" ${lead.saving ? "disabled" : ""}><i data-lucide="save"></i><span>${lead.saving ? "Зберігаємо..." : campaign ? "Зберегти" : "Створити кампанію"}</span></button>
        <button class="text-button" type="button" data-lead-cancel ${lead.saving ? "disabled" : ""}><i data-lucide="x"></i><span>Скасувати</span></button>
        ${campaign ? `<button class="text-button warmup-campaign-delete" type="button" data-lead-delete ${lead.saving ? "disabled" : ""}><i data-lucide="trash-2"></i><span>Видалити</span></button>` : ""}
        ${problemHtml("form")}
      </div>
    </form>`;
}

// Сценарій під кампанією людина могла згорнути — перемальовування його не розгортає.
let planFolded = false;

export function renderLeadCampaigns() {
  const root = host();
  if (!root) return;
  captureDraft();
  const shownPlan = root.querySelector(".lead-campaign-body details");
  planFolded = Boolean(shownPlan) && !shownPlan.open && shownPlan.closest("[data-lead-campaign]")?.dataset.leadCampaign === lead.openId;
  const head = `
    <div class="panel-heading">
      <div>
        <h2 title="Як говоримо з людьми з папки: продукт, сценарій, нагадування.">Кампанії лідгенів</h2>
      </div>
      ${lead.formOpen ? "" : '<button class="primary-button" type="button" data-lead-new><i data-lucide="plus"></i><span>Нова кампанія</span></button>'}
    </div>`;
  const failed = lead.error ? `<p class="lead-again" role="alert"><span>${lead.loaded ? "Не вдалося оновити, показано прочитане раніше" : "Кампанії не прочиталися"}: ${escapeHtml(lead.error)}</span> ${againHtml("data-lead-again")}</p>` : "";
  let body;
  if (lead.formOpen) body = formHtml(lead.base, lead.draft);
  else if (!lead.loaded) body = failed || '<div class="empty-state" role="status">Читаю кампанії…</div>';
  else if (!lead.campaigns.length) body = `${failed}<div class="empty-state">Кампаній ще немає. «Нова кампанія» → папка CRM, продукт і шаблон сценарію з артефакту.</div>`;
  else body = `${failed}<div class="lead-campaign-list">${lead.campaigns.map(rowHtml).join("")}</div>`;
  patchHtml(root, head + body);
  // Скільки кампаній, ще невідомо: порівняння й хребет під ними з'являються разом зі списком, а не з'їжджають.
  root.closest(".warmup-layout")?.classList.toggle("is-first-read", !knownCampaigns() && !lead.formOpen);
  if (lead.formOpen) showPlanEditor();
  refreshIcons(root);
}

/** Редактор сценарію веде campaign-plan.js: малюється раз на форму, далі — лише нові шаблони у списку. */
function showPlanEditor() {
  const box = planHost();
  if (!box) return;
  if (!box.childElementCount) {
    renderPlanEditor(box, lead.base?.plan || {});
    bindPlanEditor(box, {
      onTemplate: (template) => {
        const product = document.getElementById("leadCampaignProduct");
        if (product && !product.value && template.productId && [...product.options].some((option) => option.value === template.productId)) product.value = template.productId;
        const name = document.getElementById("leadCampaignName");
        if (name && !name.value.trim()) name.value = template.name;
        renderLeadCampaigns();
      }
    });
    return;
  }
  const select = box.querySelector("[data-plan-template]");
  const known = new Set([...(select?.options || [])].map((option) => option.value));
  for (const template of select ? scenarioBook().templates : []) {
    if (known.has(template.id)) continue;
    select.append(new Option(template.name, template.id));
    if (!select.value && lead.base?.plan?.template === template.id) select.value = template.id;
  }
}

/** Сценарій із редактора; шаблон, якого ще (чи вже) нема у списку, лишається за кампанією. */
function planValue() {
  const plan = readPlan(planHost()) || {};
  const own = lead.base?.plan?.template;
  const listed = [...(planHost()?.querySelector("[data-plan-template]")?.options || [])].some((option) => option.value === own);
  return own && !plan.template && !listed ? { ...plan, template: own } : plan;
}

const stepsOf = (text) => text.split(/[,;\s]+/).filter(Boolean).map(Number);

function formValues() {
  captureDraft();
  const { name, productId, folderIds, steps, approach } = lead.draft;
  return {
    name: name.trim(),
    productId: productId || null,
    folderIds,
    folderNames: Object.fromEntries(folderIds.map((id) => [id, folderName(id, lead.base)]).filter(([, title]) => title !== "—")),
    plan: planValue(),
    silentSteps: stepsOf(steps),
    approach: approach.trim()
  };
}

/** Чи є в формі що втратити. */
function formDirty() {
  const values = formValues();
  const first = draftOf(lead.base);
  return values.name !== first.name.trim() || (values.productId || "") !== first.productId
    || [...values.folderIds].sort().join() !== [...first.folderIds].sort().join()
    || values.silentSteps.join() !== stepsOf(first.steps).join() || values.approach !== first.approach.trim()
    || (lead.base ? !samePlan(values.plan, lead.base.plan) : !emptyPlan(values.plan));
}

async function save() {
  if (lead.saving || !lead.formOpen) return;
  const values = formValues();
  lead.problem = !values.name ? { field: "name", text: "Дайте кампанії назву." } : !values.folderIds.length ? { field: "folders", text: "Оберіть хоча б одну папку CRM." } : null;
  if (lead.problem) {
    renderLeadCampaigns();
    document.getElementById(lead.problem.field === "name" ? "leadCampaignName" : "leadCampaignFolderQuery")?.focus();
    return;
  }
  const current = lead.base;
  const key = lead.formKey;
  const target = current ? null : returnTo;
  lead.saving = true;
  renderLeadCampaigns();
  let saved;
  try {
    saved = await api(CAMPAIGNS, { method: current ? "PATCH" : "POST", body: JSON.stringify(current ? { id: current.id, ...values } : values) });
  } catch (error) {
    if (lead.formKey === key) Object.assign(lead, { saving: false, problem: { field: "form", text: error?.message || "Кампанія не зберіглась." } });
    renderLeadCampaigns();
    return;
  }
  keepCampaign(saved?.campaign);
  let campaign = saved?.campaign;
  if (target?.contactId && campaign?.id) {
    try {
      ({ campaign } = await api("/api/lead-campaigns/assign", { method: "POST", body: JSON.stringify({ contactId: target.contactId, campaignId: saved.campaign.id }) }));
      // Кампанію людини черга бачить після звірки.
      await api("/api/today/refresh", { method: "POST", body: "{}" }).catch(() => {});
    } catch (error) {
      campaign = { ...saved.campaign, assignError: error?.message || "Не вдалося віднести людину до кампанії." };
    }
  }
  // Поки записувалось, могли відкрити вже іншу форму — її не чіпаємо.
  const same = lead.formKey === key;
  if (same) closeForm();
  if (current) delete lead.rowErrors[current.id];
  void loadCampaigns();
  if (same && target && campaign?.id) goBack(campaign);
}

/** Пауза й запуск — лише своя кампанія; помилка лишається в її рядку. */
async function setCampaignState(id, state) {
  if (lead.busy.has(id)) return;
  lead.busy.set(id, state);
  delete lead.rowErrors[id];
  renderLeadCampaigns();
  try {
    const saved = await api(CAMPAIGNS, { method: "PATCH", body: JSON.stringify({ id, state }) });
    keepCampaign(saved?.campaign);
  } catch (error) {
    lead.rowErrors[id] = `${state === "active" ? "Не запустилась" : "Не стала на паузу"}: ${error?.message || "сервер не відповів."}`;
  }
  lead.busy.delete(id);
  await loadCampaigns();
}

async function removeCampaign(current) {
  const key = lead.formKey;
  lead.saving = true;
  lead.problem = null;
  delete lead.rowErrors[current.id];
  renderLeadCampaigns();
  try {
    await api(`${CAMPAIGNS}?id=${encodeURIComponent(current.id)}`, { method: "DELETE" });
    keepCampaign(null);
    lead.campaigns = lead.campaigns.filter((campaign) => campaign.id !== current.id);
    if (lead.formKey === key) closeForm();
  } catch (error) {
    // Форма лишається з набраним; та сама помилка — і в рядку кампанії, коли форму закриють.
    const text = `Не видалилась: ${error?.message || "сервер не відповів."}`;
    lead.rowErrors[current.id] = text;
    if (lead.formKey === key) Object.assign(lead, { saving: false, problem: { field: "form", text } });
  }
  await loadCampaigns();
}

document.addEventListener("click", async (event) => {
  const target = event.target instanceof Element ? event.target : null;
  if (!target?.closest("#leadCampaignPanel")) return;
  if (target.closest("[data-lead-new]")) {
    returnTo = null;
    openForm(null);
    renderLeadCampaigns();
    document.getElementById("leadCampaignName")?.focus();
    return;
  }
  if (target.closest("[data-lead-cancel]")) {
    if (lead.saving) return;
    if (formDirty() && !window.confirm("Скасувати незбережені зміни кампанії?")) return;
    closeForm();
    // Спершу назад до людини — перемальовування списку кампаній її вже не затримає.
    if (returnTo) goBack(null);
    renderLeadCampaigns();
    return;
  }
  if (target.closest("[data-lead-delete]")) {
    const current = lead.base;
    if (lead.saving || !current || !window.confirm(`Видалити кампанію «${current.name}»? Люди лишаються в CRM, пінги — як є; нагадування підуть за загальним правилом.`)) return;
    await removeCampaign(current);
    return;
  }
  if (target.closest("[data-lead-folders-again]")) {
    lead.foldersError = "";
    renderLeadCampaigns();
    await loadFolders();
    return;
  }
  if (target.closest("[data-lead-again]")) {
    lead.error = "";
    await loadLeadCampaigns();
    return;
  }
  const row = target.closest("[data-lead-campaign]");
  if (!row) return;
  const id = row.dataset.leadCampaign;
  if (target.closest("[data-lead-edit]")) {
    const campaign = lead.campaigns.find((item) => item.id === id);
    if (!campaign) return;
    openForm(campaign);
    renderLeadCampaigns();
    return;
  }
  if (target.closest("[data-lead-open]")) {
    lead.openId = lead.openId === id ? null : id;
    renderLeadCampaigns();
    return;
  }
  const stateButton = target.closest("[data-lead-state]");
  if (stateButton) await setCampaignState(id, stateButton.dataset.leadState);
});

document.addEventListener("submit", (event) => {
  if (event.target?.id !== "leadCampaignForm") return;
  event.preventDefault();
  void save();
});

document.addEventListener("input", (event) => {
  const id = event.target?.id;
  if (id === "leadCampaignFolderQuery") lead.folderQuery = event.target.value;
  else if (id === "leadCampaignName" && lead.problem?.field === "name") lead.problem = null;
  else return;
  renderLeadCampaigns();
});

document.addEventListener("change", (event) => {
  const box = event.target.closest?.("[data-lead-folder]");
  if (!box) return;
  box.closest(".lead-folder")?.classList.toggle("is-on", box.checked);
  if (lead.problem?.field !== "folders") return;
  lead.problem = null;
  renderLeadCampaigns();
});
