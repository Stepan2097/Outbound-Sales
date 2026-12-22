// Акаунти LinkedIn за лідгенами (таск 6f6b200a, Марко 17.12):
// · Налаштування → «Акаунти LinkedIn і лідгени»: адмін на одній сторінці бачить усі акаунти, призначає кожному
//   лідгена і задає, як людину звати в назвах акаунтів «Ім'я профілю · лідген»;
// · перемикач «Мої / Усі» в боковій панелі для адміна: «Мої» показує в Нових, Розмовах і Прогріві лише
//   закріплені за ним акаунти (заголовок x-accounts-scope у кожному запиті, app/core.js). Лідген бачить лише свої завжди.

import { answerTurn, api, escapeAttr, escapeHtml, patchHtml } from "./core.js";
import { getCacheEpoch, onCacheReset, recallRead, rememberRead } from "./cache.js";
import { segmentedHtml } from "./controls.js";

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
  node.innerHTML = `<span class="accounts-scope-label">Акаунти</span>${segmentedHtml([
    { value: "mine", label: "Мої", title: "Лише акаунти LinkedIn, закріплені за тобою" },
    { value: "all", label: "Усі", title: "Усі акаунти LinkedIn команди" }
  ], on, "data-accounts-scope", { label: "Чиї акаунти" })}`;
}

document.addEventListener("click", (event) => {
  const button = event.target.closest?.("[data-accounts-scope]");
  if (!button) return;
  try { localStorage.setItem(ACCOUNTS_SCOPE_KEY, button.dataset.accountsScope); } catch {}
  // Кожен екран тримає свої списки акаунтів; найпростіше й найчесніше перечитати все.
  window.location.reload();
});

// ── Налаштування ──────────────────────────────────────────────────────────────

const ASSIGNMENTS = "/api/accounts/assignments";
let data = null;
let readError = "";
// Після першої зміни збережена відповідь і фонове читання вже можуть бути старішими за неї.
let wrote = false;
const turn = answerTurn();
// Ключ рядка (`account:id`, `name:id`) → значення, що зберігається, і результат дії в цьому рядку.
const pending = new Map();
const notes = new Map();

// Інша людина в тій самій вкладці: чужого списку не лишається.
onCacheReset(() => {
  turn.next();
  data = null;
  readError = "";
  wrote = false;
  pending.clear();
  notes.clear();
  draw();
});

/** `refresh` — оновити на місці: порядок рядків і результати дій лишаються. */
export async function renderAccountAssignments(user, { refresh = false } = {}) {
  const panel = document.getElementById("accountAssignPanel");
  if (!panel) return;
  panel.hidden = user?.role !== "admin";
  if (panel.hidden) return;
  if (!refresh) notes.clear();
  await read({ stale: true, keepOrder: refresh });
}

async function read({ stale = false, keepOrder = false } = {}) {
  const epoch = getCacheEpoch();
  const mine = turn.next();
  readError = "";
  // Збережений список — уже в першому кадрі: прийшовши за мить, він зсував би «Команду» під ним.
  if (!data && stale && !wrote) data = recallRead(ASSIGNMENTS) || null;
  draw();
  try {
    const saved = stale && !wrote;
    const fresh = await api(ASSIGNMENTS, saved ? { stale: true } : {});
    if (!turn.is(mine) || epoch !== getCacheEpoch()) return;
    if (!saved) rememberRead(ASSIGNMENTS, fresh);
    if (keepOrder && data) {
      const places = new Map(data.accounts.map((account, index) => [account.id, index]));
      const place = (account) => places.get(account.id) ?? places.size;
      fresh.accounts.sort((left, right) => place(left) - place(right));
    }
    data = fresh;
  } catch (error) {
    if (!turn.is(mine) || epoch !== getCacheEpoch()) return;
    readError = error.message || "Не вдалося прочитати акаунти.";
  }
  draw();
}

const statusHtml = (note, extra = "") => `<span class="settings-status${note?.bad ? " is-bad" : ""}" role="status">${escapeHtml(note?.text || "")}${extra}</span>`;

function accountRowHtml(account) {
  const key = `account:${account.id}`;
  const leadgenId = pending.has(key) ? pending.get(key) : account.leadgenId;
  return `
    <div class="account-assign-row${leadgenId ? "" : " is-free"}" data-key="${escapeAttr(key)}">
      <div class="account-assign-name">
        <strong>${escapeHtml(account.name)}</strong>
        <small>Anty: ${escapeHtml(account.technical)}${account.profileName ? "" : " · ім'я в LinkedIn ще не прочитане"}${account.blocked ? " · заблоковано" : ""}</small>
        ${statusHtml(notes.get(key))}
      </div>
      <label class="account-assign-pick">
        <select data-assign-account="${escapeAttr(account.id)}" aria-label="Хто веде ${escapeAttr(account.name)}"${pending.has(key) ? " disabled" : ""}>
          <option value="">без лідгена</option>
          ${data.people.map((person) => `<option value="${escapeAttr(person.id)}"${person.id === leadgenId ? " selected" : ""}>${escapeHtml(person.shortName)} · ${escapeHtml(person.email)}</option>`).join("")}
        </select>
      </label>
    </div>`;
}

function personRowHtml(person) {
  const key = `name:${person.id}`;
  const note = notes.get(key);
  // Поле, що зберігається, лише для читання: `disabled` забрав би фокус.
  return `
      <label class="account-assign-person" data-key="${escapeAttr(key)}"><span>${escapeHtml(person.email)}</span>
        <input type="text" maxlength="40" value="${escapeAttr(pending.get(key) ?? note?.draft ?? person.name)}" placeholder="${escapeAttr(person.shortName)}" data-team-name="${escapeAttr(person.id)}"${pending.has(key) ? " readonly" : ""} />
        ${statusHtml(note, note?.bad ? ` <button type="button" class="text-button" data-team-name-retry="${escapeAttr(person.id)}">Повторити</button>` : "")}
      </label>`;
}

function draw() {
  const list = document.getElementById("accountAssignList");
  const names = document.getElementById("accountAssignNames");
  const free = data ? data.accounts.filter((account) => !account.leadgenId).length : 0;
  const summary = data
    ? `${data.accounts.length} акаунтів${free ? `, ${free} без лідгена` : ", усі закріплені"}. Лідген бачить у Нових, Розмовах, Сьогодні й Прогріві лише свої акаунти та їхніх людей.`
    : readError ? "" : "Читаю акаунти…";
  patchHtml(document.getElementById("accountAssignNote"), `${escapeHtml(summary)}${readError ? ` ${escapeHtml(data ? `Не вдалося оновити: ${readError}` : readError)} <button type="button" class="text-button" data-settings-retry="assign">Повторити</button>` : ""}`);
  list?.classList?.toggle("is-waiting", !data && !readError);
  patchHtml(list, data ? data.accounts.map(accountRowHtml).join("") || '<p class="wa-muted">Акаунтів LinkedIn ще немає.</p>' : "");
  patchHtml(names, data ? data.people.map(personRowHtml).join("") : "");
}

/** Зберегти один рядок. Невдача вертає список до попереднього значення; набране ім'я лишається в полі. */
async function save(key, value, send, apply) {
  if (pending.has(key)) return;
  const epoch = getCacheEpoch();
  pending.set(key, value);
  notes.set(key, { text: "Зберігаю…" });
  draw();
  try {
    await send();
  } catch (error) {
    if (epoch !== getCacheEpoch()) return;
    pending.delete(key);
    notes.set(key, { text: error.message || "Не вдалося зберегти.", bad: true, draft: value });
    draw();
    return;
  }
  if (epoch !== getCacheEpoch()) return;
  wrote = true;
  pending.delete(key);
  notes.set(key, { text: "Збережено." });
  if (data) apply();
  // Назви «Ім'я профілю · лідген» складає сервер.
  await read({ keepOrder: true });
}

const saveAccount = (accountId, userId) => save(`account:${accountId}`, userId,
  () => api("/api/today/leadgens", { method: "POST", body: JSON.stringify({ accountId, userId }) }),
  () => { for (const account of data.accounts) if (account.id === accountId) account.leadgenId = userId; });

const saveName = (userId, name) => save(`name:${userId}`, name,
  () => api("/api/accounts/team-name", { method: "POST", body: JSON.stringify({ userId, name }) }),
  () => { for (const person of data.people) if (person.id === userId) person.name = name.trim(); });

document.addEventListener("change", (event) => {
  const select = event.target.closest?.("[data-assign-account]");
  if (select) return void saveAccount(select.dataset.assignAccount, select.value);
  const input = event.target.closest?.("[data-team-name]");
  if (input) void saveName(input.dataset.teamName, input.value);
});

document.addEventListener("click", (event) => {
  const userId = event.target.closest?.("[data-team-name-retry]")?.dataset.teamNameRetry;
  if (userId) void saveName(userId, notes.get(`name:${userId}`)?.draft || "");
});
