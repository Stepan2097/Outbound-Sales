// «Нові ліди» → «Запити в друзі» (Марко 17.12, таск 71e65fa0): перший крок лідгена.
// Обрав папку і свій акаунт, бачить, скільки запитів акаунт ще надішле сьогодні, ставить
// людей у запити пачкою чи по одному і бачить стан кожного: у черзі, надіслано, прийнято,
// відхилено, протерміновано. Агент надсилає запити у вікні сесій у межах квоти прогріву;
// прийняті з'являються в «Нових» серед друзів акаунта. Тут нічого не збагачується.

import { answerTurn, api, escapeAttr, escapeHtml, patchHtml, refreshIcons } from "../core.js";
import { dropdownHtml } from "../dropdown.js";

const STORE_KEY = "outbound.invites.step";
const PAGE = 25;
const STATES = {
  queued: ["у черзі", "tone-muted"],
  sent: ["надіслано", "tone-live"],
  accepted: ["прийнято", "tone-good"],
  declined: ["відхилено", "tone-bad"],
  expired: ["протерміновано", "tone-muted"],
  other: ["в аутрічі", "tone-muted"]
};

const step = {
  open: false, folders: [], accounts: [], folderId: "", accountId: "", offset: 0,
  page: null, picked: new Set(), busy: false, notice: "", tone: "",
  // Папки й акаунти: "" — ще читаємо, "ok" — є, "failed" — не прочитались (таск 8aa7ef3a).
  folderRead: "", accountRead: ""
};

function remembered() {
  try { return JSON.parse(window.localStorage.getItem(STORE_KEY) || "{}") || {}; } catch { return {}; }
}
function remember() {
  try { window.localStorage.setItem(STORE_KEY, JSON.stringify({ open: step.open, folderId: step.folderId, accountId: step.accountId })); } catch {}
}

/** Відкрити блок на «Нових»: згорнутий рядок або вся панель. */
export async function openInvitesStep() {
  const saved = remembered();
  step.open = Boolean(saved.open);
  step.folderId = step.folderId || saved.folderId || "";
  step.accountId = step.accountId || saved.accountId || "";
  render();
  if (step.open) await loadAll();
}

const invitesTurn = answerTurn();

async function loadAll() {
  if (step.folderRead === "failed") step.folderRead = "";
  if (step.accountRead === "failed") step.accountRead = "";
  render();
  const [folders, accounts] = await Promise.all([
    step.folders.length ? Promise.resolve({ folders: step.folders }) : api("/api/contacts/folders").catch(() => null),
    api("/api/warmup/invites/accounts").catch(() => null)
  ]);
  // Не прочиталось — показане раніше й вибране лишаються.
  if (folders) step.folders = (folders.folders || []).filter((folder) => !folder.isArchived);
  if (accounts) step.accounts = (accounts.accounts || []).filter((account) => account.status !== "excluded");
  step.folderRead = folders ? "ok" : "failed";
  step.accountRead = accounts || step.accounts.length ? "ok" : "failed";
  if (accounts && !step.accounts.some((account) => account.id === step.accountId)) step.accountId = step.accounts[0]?.id || "";
  if (folders && !step.folders.some((folder) => folder.id === step.folderId)) step.folderId = "";
  await loadPage({ keep: true });
}

/** `keep` — та сама сторінка тієї самої папки: список стоїть, доки не прийде свіжий. */
async function loadPage({ keep = false } = {}) {
  const mine = invitesTurn.next();
  if (!keep || !step.folderId || step.page?.error) step.page = null;
  render();
  if (!step.folderId) return;
  try {
    const page = await api(`/api/contacts/invite-step?folderId=${encodeURIComponent(step.folderId)}&offset=${step.offset}&limit=${PAGE}`);
    // Папку чи сторінку вже змінили: відповідь на попередній вибір не стає під новий.
    if (!invitesTurn.is(mine)) return;
    step.page = page;
  } catch (error) {
    if (!invitesTurn.is(mine)) return;
    step.page = { contacts: [], error: error?.message || "Не вдалося прочитати папку." };
  }
  render();
}

const account = () => step.accounts.find((row) => row.id === step.accountId) || null;
const canPick = (contact) => contact.linkedin && !contact.invite;

function quotaText() {
  const row = account();
  if (!row) return "немає свого акаунта";
  if (row.connectQuota === 0 && row.connectsLeft === 0) return `сьогодні запитів не буде · у черзі ${row.waiting || 0}`;
  return `сьогодні ще ${row.connectsLeft} з ${row.connectQuota} · у черзі ${row.waiting || 0}`;
}

function rowHtml(contact) {
  const state = contact.invite ? STATES[contact.invite.state] || STATES.other : null;
  const box = canPick(contact)
    ? `<input type="checkbox" data-invites-pick="${escapeAttr(contact.id)}" ${step.picked.has(contact.id) ? "checked" : ""} aria-label="Поставити в запити: ${escapeAttr(contact.name)}" />`
    : `<span class="inv-box" aria-hidden="true"></span>`;
  const badge = state
    ? `<span class="inv-state is-${escapeAttr(contact.invite.state)}">${state[0]}${contact.invite.mine === false ? " · інший акаунт" : ""}</span>`
    : contact.linkedin ? "" : `<span class="inv-state is-none">без LinkedIn</span>`;
  return `<li data-key="invite-${escapeAttr(contact.id)}" class="inv-row${step.picked.has(contact.id) ? " is-picked" : ""}">${box}<span class="inv-person"><b>${escapeHtml(contact.name || "Без імені")}</b><small>${escapeHtml([contact.position, contact.company].filter(Boolean).join(" · "))}</small></span>${badge}</li>`;
}

function render() {
  const root = document.getElementById("invitesStep");
  if (!root) return;
  const folder = step.folders.find((row) => row.id === step.folderId);
  const row = account();
  const chip = (label, value) => `<button type="button" class="tri-chip" data-invites="toggle"><span>${label}</span><b>${escapeHtml(value)}</b></button>`;
  const top = `<div class="tri-top inv-top">
      <button type="button" class="inv-title" data-invites="toggle" aria-expanded="${step.open}"><i data-lucide="user-plus"></i><span>Запити в друзі</span></button>
      ${step.open || !step.folderId ? "" : `<div class="tri-chips">${chip("Папка", folder?.name || "не вибрано")}${row ? chip("Акаунт", row.label || row.antyLabel || "акаунт") : ""}</div>`}
      <span class="tri-spacer"></span>
      ${step.accounts.length ? `<span class="tri-count">${escapeHtml(quotaText())}</span>` : ""}
      <button type="button" class="tri-ghost" data-invites="toggle" aria-label="${step.open ? "Згорнути" : "Розгорнути"}"><i data-lucide="${step.open ? "chevron-up" : "chevron-down"}"></i></button>
    </div>`;
  if (!step.open) {
    patchHtml(root, `<div class="triage-page inv">${top}</div>`);
    refreshIcons(root);
    return;
  }
  const contacts = step.page?.contacts || [];
  const pickable = contacts.filter(canPick);
  const total = Number(step.page?.total) || 0;
  const again = ' <button type="button" class="text-button" data-invites="reload">Спробувати ще раз</button>';
  const failed = [step.folderRead === "failed" ? "папки" : "", step.accountRead === "failed" ? "акаунти" : ""].filter(Boolean).join(" й ");
  const empty = (read, none) => (read === "ok" ? none : read === "failed" ? "Не прочитали" : "Читаємо…");
  const list = !step.folderId ? `<p class="triage-muted">Обери папку, з якої ставити людей у запити.</p>`
    : !step.page ? `<p class="triage-muted">Читаю папку…</p>`
    : step.page.error ? `<p class="esp-notice is-bad">${escapeHtml(step.page.error)}${again}</p>`
    : contacts.length ? `<ul class="inv-list">${contacts.map(rowHtml).join("")}</ul>` : `<p class="triage-muted">У папці нікого.</p>`;
  // Розгорнутий блок: один суцільний (Марко 21.12), заголовок і вміст в одній рамці.
  patchHtml(root, `<div class="triage-page inv is-open"><section class="tri-zone inv-shell" aria-label="Запити в друзі">${top}
    <div class="inv-zone">
      <p class="triage-muted inv-lead">Перший крок до збагачення: агент надсилає запити в сесіях з 08:00 до 20:00 у межах денної квоти акаунта. Хто прийняв, з'являється нижче, у «Нових».</p>
      <div class="inv-controls">
        <div class="triage-field"><span>Папка</span>${dropdownHtml({ id: "invites-folder", field: "folder", dataAttr: "data-invites", value: step.folderId, placeholder: empty(step.folderRead, "Обери папку…"), options: step.folders.map((row) => ({ value: row.id, label: row.name, hint: row.contactCount != null ? String(row.contactCount) : "" })) })}</div>
        <div class="triage-field"><span>Акаунт</span>${dropdownHtml({ id: "invites-account", field: "account", dataAttr: "data-invites", value: step.accountId, placeholder: empty(step.accountRead, "Немає акаунта"), options: step.accounts.map((row) => ({ value: row.id, label: row.label || row.antyLabel || "акаунт", hint: `ще ${row.connectsLeft} з ${row.connectQuota}` })) })}</div>
      </div>
      ${failed ? `<p class="triage-muted">Не прочитали ${failed}.${again}</p>` : ""}
      <div class="inv-body${step.folderId ? " is-list" : ""}">${list}</div>
      <footer class="inv-foot">
        ${step.folderId ? `<button type="button" class="text-button" data-invites="all" ${pickable.length ? "" : "disabled"}>${pickable.length && pickable.every((contact) => step.picked.has(contact.id)) ? "Зняти всіх" : `Вибрати всіх на сторінці (${step.page && !step.page.error ? pickable.length : "—"})`}</button>` : ""}
        ${step.folderId ? `<span class="inv-pages"><button type="button" class="tri-ghost" data-invites="prev" ${step.offset ? "" : "disabled"} aria-label="Назад"><i data-lucide="chevron-left"></i></button><span class="tri-count">${total ? `${step.offset + 1}-${Math.min(step.offset + PAGE, total)} з ${total}` : "—"}</span><button type="button" class="tri-ghost" data-invites="next" ${step.offset + PAGE < total ? "" : "disabled"} aria-label="Далі"><i data-lucide="chevron-right"></i></button></span>` : ""}
        <span class="tri-spacer"></span>
        <button type="button" class="primary-button" data-invites="queue" ${step.picked.size && row && !step.busy ? "" : "disabled"}><i data-lucide="send"></i><span>${step.busy ? "Ставлю…" : `Поставити в запити${step.picked.size ? ` (${step.picked.size})` : ""}`}</span></button>
      </footer>
      ${step.notice ? `<p class="esp-notice ${step.tone === "is-error" ? "is-bad" : step.tone === "is-warn" ? "is-warn" : "is-ok"}" role="status">${escapeHtml(step.notice)}</p>` : ""}
    </div>
  </section></div>`);
  refreshIcons(root);
}

async function queuePicked() {
  const row = account();
  if (!row || !step.picked.size || step.busy) return;
  step.busy = true;
  step.notice = "";
  render();
  try {
    const answer = await api("/api/warmup/invites/batch", { method: "POST", body: JSON.stringify({ accountId: row.id, crmContactIds: [...step.picked] }) });
    const parts = [`У черзі запитів: ${answer.queued}`];
    if (answer.already) parts.push(`уже в аутрічі ${answer.already}`);
    if (answer.noLinkedin) parts.push(`без LinkedIn ${answer.noLinkedin}`);
    if (answer.failed) parts.push(`не вдалося ${answer.failed}`);
    const later = Math.max(0, (answer.waiting || 0) - (answer.connectsLeft || 0));
    step.notice = `${parts.join(", ")}. Сьогодні акаунт ще надішле до ${answer.connectsLeft}${later ? `, решта (${later}) піде наступними днями` : ""}.`;
    step.tone = answer.failed ? "is-warn" : "";
    step.picked.clear();
    const accounts = await api("/api/warmup/invites/accounts").catch(() => null);
    if (accounts?.accounts) step.accounts = accounts.accounts.filter((account) => account.status !== "excluded");
  } catch (error) {
    step.notice = error?.message || "Не вдалося поставити в запити.";
    step.tone = "is-error";
  }
  // Список лишається на місці, а кнопка — зайнятою, доки не прийдуть нові стани людей.
  await loadPage({ keep: true });
  step.busy = false;
  render();
}

document.addEventListener("click", (event) => {
  const target = event.target.closest?.("#invitesStep [data-invites]");
  if (!target || target.tagName === "INPUT") return;
  const act = target.dataset.invites;
  if (act === "toggle") {
    step.open = !step.open;
    remember();
    if (step.open && !step.accounts.length) return void loadAll();
    return render();
  }
  if (act === "all") {
    const pickable = (step.page?.contacts || []).filter(canPick);
    const allOn = pickable.every((contact) => step.picked.has(contact.id));
    for (const contact of pickable) allOn ? step.picked.delete(contact.id) : step.picked.add(contact.id);
    return render();
  }
  if (act === "reload") return void loadAll();
  if (act === "queue") return void queuePicked();
  if (act === "prev" || act === "next") {
    step.offset = Math.max(0, step.offset + (act === "next" ? PAGE : -PAGE));
    return void loadPage();
  }
});

document.addEventListener("change", (event) => {
  const pick = event.target.closest?.("#invitesStep [data-invites-pick]");
  if (pick) {
    pick.checked ? step.picked.add(pick.dataset.invitesPick) : step.picked.delete(pick.dataset.invitesPick);
    return render();
  }
  const select = event.target.closest?.('#invitesStep input[type="hidden"][data-invites]');
  if (!select) return;
  if (select.dataset.invites === "folder") {
    step.folderId = select.value;
    step.offset = 0;
    step.picked.clear();
    remember();
    return void loadPage();
  }
  if (select.dataset.invites === "account") {
    step.accountId = select.value;
    remember();
    return render();
  }
});
