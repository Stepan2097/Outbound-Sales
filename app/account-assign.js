// Акаунти LinkedIn за лідгенами (таск 6f6b200a, Марко 17.12):
// · Налаштування → «Акаунти LinkedIn і лідгени»: адмін на одній сторінці бачить усі акаунти, призначає кожному
//   лідгена і задає, як людину звати в назвах акаунтів «Ім'я профілю · лідген»;
// · перемикач «Мої / Усі» в боковій панелі для адміна: «Мої» показує в Нових, Розмовах і Прогріві лише
//   закріплені за ним акаунти (заголовок x-accounts-scope у кожному запиті, app/core.js). Лідген бачить лише свої завжди.

import { api, escapeAttr, escapeHtml } from "./core.js";

export const ACCOUNTS_SCOPE_KEY = "outbound.accounts.scope";

export function accountsScope() {
  try { return localStorage.getItem(ACCOUNTS_SCOPE_KEY) === "mine" ? "mine" : "all"; } catch { return "all"; }
}

/** Перемикач у боковій панелі: лише адміну, бо лідген і так бачить лише свої. */
export function renderAccountsScope(user) {
  const node = document.getElementById("accountsScope");
  if (!node) return;
  node.hidden = user?.role !== "admin";
  if (node.hidden) return;
  const on = accountsScope();
  node.innerHTML = `<span class="accounts-scope-label">Акаунти</span><span class="segmented">${[["mine", "Мої"], ["all", "Усі"]]
    .map(([value, label]) => `<button type="button" class="${value === on ? "is-on" : ""}" data-accounts-scope="${value}" title="${value === "mine" ? "Лише акаунти LinkedIn, закріплені за тобою" : "Усі акаунти LinkedIn команди"}">${label}</button>`).join("")}</span>`;
}

document.addEventListener("click", (event) => {
  const button = event.target.closest?.("[data-accounts-scope]");
  if (!button) return;
  try { localStorage.setItem(ACCOUNTS_SCOPE_KEY, button.dataset.accountsScope); } catch {}
  // Кожен екран тримає свої списки акаунтів; найпростіше й найчесніше перечитати все.
  window.location.reload();
});

// ── Налаштування ──────────────────────────────────────────────────────────────

let data = null;

export async function renderAccountAssignments(user) {
  const panel = document.getElementById("accountAssignPanel");
  if (!panel) return;
  panel.hidden = user?.role !== "admin";
  if (panel.hidden) return;
  const list = document.getElementById("accountAssignList");
  try {
    data = await api("/api/accounts/assignments");
  } catch (error) {
    list.innerHTML = `<p class="wa-muted">${escapeHtml(error.message || "Не вдалося прочитати акаунти.")}</p>`;
    return;
  }
  draw();
}

function draw() {
  const list = document.getElementById("accountAssignList");
  const names = document.getElementById("accountAssignNames");
  const free = data.accounts.filter((account) => !account.leadgenId).length;
  const note = document.getElementById("accountAssignNote");
  if (note) note.textContent = `${data.accounts.length} акаунтів${free ? `, ${free} без лідгена` : ", усі закріплені"}. Лідген бачить у Нових, Розмовах, Сьогодні й Прогріві лише свої акаунти та їхніх людей.`;
  list.innerHTML = data.accounts.map((account) => `
    <div class="account-assign-row${account.leadgenId ? "" : " is-free"}">
      <div class="account-assign-name">
        <strong>${escapeHtml(account.name)}</strong>
        <small>Anty: ${escapeHtml(account.technical)}${account.profileName ? "" : " · ім'я в LinkedIn ще не прочитане"}${account.blocked ? " · заблоковано" : ""}</small>
      </div>
      <label class="account-assign-pick"><span class="sr-only">Хто веде ${escapeHtml(account.name)}</span>
        <select data-assign-account="${escapeAttr(account.id)}">
          <option value="">без лідгена</option>
          ${data.people.map((person) => `<option value="${escapeAttr(person.id)}"${person.id === account.leadgenId ? " selected" : ""}>${escapeHtml(person.shortName)} · ${escapeHtml(person.email)}</option>`).join("")}
        </select>
      </label>
    </div>`).join("") || '<p class="wa-muted">Акаунтів LinkedIn ще немає.</p>';
  if (names) {
    names.innerHTML = data.people.map((person) => `
      <label class="account-assign-person"><span>${escapeHtml(person.email)}</span>
        <input type="text" maxlength="40" value="${escapeAttr(person.name)}" placeholder="${escapeAttr(person.shortName)}" data-team-name="${escapeAttr(person.id)}" />
      </label>`).join("");
  }
}

document.addEventListener("change", async (event) => {
  const select = event.target.closest?.("[data-assign-account]");
  const nameInput = event.target.closest?.("[data-team-name]");
  if (!select && !nameInput) return;
  const control = select || nameInput;
  control.disabled = true;
  try {
    if (select) await api("/api/today/leadgens", { method: "POST", body: JSON.stringify({ accountId: select.dataset.assignAccount, userId: select.value }) });
    else await api("/api/accounts/team-name", { method: "POST", body: JSON.stringify({ userId: nameInput.dataset.teamName, name: nameInput.value }) });
    data = await api("/api/accounts/assignments");
    draw();
  } catch (error) {
    window.alert(error.message || "Не вдалося зберегти.");
    control.disabled = false;
  }
});
