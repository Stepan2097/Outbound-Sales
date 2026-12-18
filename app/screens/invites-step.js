// «Нові ліди» → «Запити в друзі» (Марко 17.12, таск 71e65fa0): перший крок лідгена.
// Обрав папку і свій акаунт, бачить, скільки запитів акаунт ще надішле сьогодні, ставить
// людей у запити пачкою чи по одному і бачить стан кожного: у черзі, надіслано, прийнято,
// відхилено, протерміновано. Агент надсилає запити у вікні сесій у межах квоти прогріву;
// прийняті з'являються в «Нових» серед друзів акаунта. Тут нічого не збагачується.

import { api, escapeAttr, escapeHtml, refreshIcons } from "../core.js";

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
  page: null, picked: new Set(), busy: false, notice: "", tone: ""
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

async function loadAll() {
  const [folders, accounts] = await Promise.all([
    step.folders.length ? Promise.resolve({ folders: step.folders }) : api("/api/contacts/folders").catch(() => ({ folders: [] })),
    api("/api/warmup/invites/accounts").catch(() => ({ accounts: [] }))
  ]);
  step.folders = (folders.folders || []).filter((folder) => !folder.isArchived);
  step.accounts = (accounts.accounts || []).filter((account) => account.status !== "excluded");
  if (!step.accounts.some((account) => account.id === step.accountId)) step.accountId = step.accounts[0]?.id || "";
  if (!step.folders.some((folder) => folder.id === step.folderId)) step.folderId = "";
  await loadPage();
}

async function loadPage() {
  step.page = null;
  render();
  if (!step.folderId) return;
  try {
    step.page = await api(`/api/contacts/invite-step?folderId=${encodeURIComponent(step.folderId)}&offset=${step.offset}&limit=${PAGE}`);
  } catch (error) {
    step.page = { contacts: [], error: error?.message || "Не вдалося прочитати папку." };
  }
  render();
}

const account = () => step.accounts.find((row) => row.id === step.accountId) || null;
const canPick = (contact) => contact.linkedin && !contact.invite;

function quotaHtml() {
  const row = account();
  if (!row) return `<span class="invites-step-quota">Немає акаунта, з якого ти можеш надсилати запити.</span>`;
  if (row.connectQuota === 0 && row.connectsLeft === 0) {
    return `<span class="invites-step-quota is-warn">Сьогодні запитів з цього акаунта не буде (прогрів не дозволяє або LinkedIn обмежив). У черзі: ${row.waiting || 0}.</span>`;
  }
  return `<span class="invites-step-quota">Сьогодні ще <b>${row.connectsLeft}</b> з ${row.connectQuota} · у черзі ${row.waiting || 0}</span>`;
}

function rowHtml(contact) {
  const state = contact.invite ? STATES[contact.invite.state] || STATES.other : null;
  const box = canPick(contact)
    ? `<input type="checkbox" data-invites-pick="${escapeAttr(contact.id)}" ${step.picked.has(contact.id) ? "checked" : ""} aria-label="Поставити в запити: ${escapeAttr(contact.name)}" />`
    : `<span class="invites-step-box" aria-hidden="true"></span>`;
  const badge = state
    ? `<span class="pill ${state[1]}">${state[0]}${contact.invite.mine === false ? " · інший акаунт" : ""}</span>`
    : contact.linkedin ? "" : `<span class="pill tone-muted">без LinkedIn</span>`;
  return `<li class="invites-step-row">${box}<span class="invites-step-person"><b>${escapeHtml(contact.name || "Без імені")}</b><span>${escapeHtml([contact.position, contact.company].filter(Boolean).join(" · "))}</span></span>${badge}</li>`;
}

function render() {
  const root = document.getElementById("invitesStep");
  if (!root) return;
  if (!step.open) {
    root.innerHTML = `<button type="button" class="invites-step-toggle" data-invites="toggle" aria-expanded="false"><i data-lucide="user-plus"></i><span>Запити в друзі з папки: перший крок, до збагачення</span><i data-lucide="chevron-down"></i></button>`;
    refreshIcons(root);
    return;
  }
  const contacts = step.page?.contacts || [];
  const pickable = contacts.filter(canPick);
  const total = Number(step.page?.total) || 0;
  const list = !step.folderId ? `<p class="invites-step-empty">Обери папку.</p>`
    : !step.page ? `<p class="invites-step-empty">Читаю папку…</p>`
    : step.page.error ? `<p class="invites-step-empty is-error">${escapeHtml(step.page.error)}</p>`
    : contacts.length ? `<ul class="invites-step-list">${contacts.map(rowHtml).join("")}</ul>` : `<p class="invites-step-empty">У папці нікого.</p>`;
  root.innerHTML = `<section class="panel invites-step" aria-label="Запити в друзі">
    <header class="invites-step-head">
      <button type="button" class="invites-step-toggle" data-invites="toggle" aria-expanded="true"><i data-lucide="user-plus"></i><span>Запити в друзі</span><i data-lucide="chevron-up"></i></button>
      <p>Агент надсилає запити в сесіях з 08:00 до 20:00 у межах денної квоти акаунта. Прийняті з'являються тут, у «Нових», і лише тоді їх можна збагачувати.</p>
    </header>
    <div class="invites-step-controls">
      <label><span>Папка</span><select data-invites="folder"><option value="">Обери папку</option>${step.folders.map((folder) => `<option value="${escapeAttr(folder.id)}" ${folder.id === step.folderId ? "selected" : ""}>${escapeHtml(folder.name)} (${folder.contactCount ?? "?"})</option>`).join("")}</select></label>
      <label><span>Акаунт</span><select data-invites="account">${step.accounts.map((row) => `<option value="${escapeAttr(row.id)}" ${row.id === step.accountId ? "selected" : ""}>${escapeHtml(row.label || row.antyLabel || "акаунт")}</option>`).join("")}</select></label>
      ${quotaHtml()}
    </div>
    ${list}
    <footer class="invites-step-foot">
      ${pickable.length ? `<button type="button" class="text-button" data-invites="all">${pickable.every((contact) => step.picked.has(contact.id)) ? "Зняти всіх" : `Вибрати всіх на сторінці (${pickable.length})`}</button>` : ""}
      <button type="button" class="primary-button" data-invites="queue" ${step.picked.size && account() && !step.busy ? "" : "disabled"}><span>${step.busy ? "Ставлю…" : `Поставити в запити (${step.picked.size})`}</span></button>
      ${total > PAGE ? `<span class="invites-step-pages"><button type="button" class="text-button" data-invites="prev" ${step.offset ? "" : "disabled"}>Назад</button>${step.offset + 1}-${Math.min(step.offset + PAGE, total)} з ${total}<button type="button" class="text-button" data-invites="next" ${step.offset + PAGE < total ? "" : "disabled"}>Далі</button></span>` : ""}
    </footer>
    ${step.notice ? `<p class="today-notice ${step.tone}" role="status">${escapeHtml(step.notice)}</p>` : ""}
  </section>`;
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
  step.busy = false;
  await loadPage();
}

document.addEventListener("click", (event) => {
  const target = event.target.closest?.("#invitesStep [data-invites]");
  if (!target || target.tagName === "SELECT") return;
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
  const select = event.target.closest?.("#invitesStep select[data-invites]");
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
