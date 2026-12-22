/**
 * «Доступи» на екрані акаунтів (власник 22.12): логіни й паролі LinkedIn для всіх працівників.
 * Значення не лягають ні в кеш екрана, ні в localStorage: прочитані для одного відкритого рядка
 * й забуті, щойно вікно закрили.
 */
import { api, escapeAttr, escapeHtml, patchHtml, refreshIcons } from "./core.js";
import { onCacheReset } from "./cache.js";

const FIELDS = [
  ["login", "Пошта (логін)"],
  ["password", "Пароль LinkedIn"],
  ["mailPassword", "Пароль пошти"],
  ["recovery", "Резервна пошта"],
  ["twoFactor", "Ключ двоетапного входу"]
];
const SAVED = "Збережено";
let dialog = null;
let view = { accounts: null, openId: "", values: null, note: "" };

const send = (path, body) => api(`/api/warmup/credentials/${path}`, { method: "POST", body: JSON.stringify(body) });

function rowHtml(account) {
  const open = view.openId === account.id;
  const label = account.label === account.name ? "" : account.label;
  return `<section class="access-row" data-key="access:${escapeAttr(account.id)}">
    <button type="button" class="access-name" data-access-open="${escapeAttr(account.id)}" aria-expanded="${open}">
      <strong>${escapeHtml(account.name)}</strong><small>${escapeHtml([label, account.saved ? "" : "доступів ще немає"].filter(Boolean).join(" · "))}</small>
      <i data-lucide="${open ? "chevron-up" : "chevron-down"}"></i>
    </button>
    ${open ? (view.values ? `<form class="access-form" data-access-form="${escapeAttr(account.id)}" autocomplete="off">
      ${FIELDS.map(([key, title]) => `<label><span>${title}</span><span class="access-value">
        <input name="${key}" value="${escapeAttr(view.values[key] || "")}" autocomplete="off" spellcheck="false" data-1p-ignore data-lpignore="true" />
        <button type="button" class="icon-button" data-access-copy="${key}" aria-label="Скопіювати: ${title}" title="Скопіювати"><i data-lucide="copy"></i></button>
      </span></label>`).join("")}
      <footer><button type="submit" class="primary-button">Зберегти</button><span role="status">${escapeHtml(view.note)}</span></footer>
    </form>` : `<p class="access-note">${escapeHtml(view.note || "Читаю...")}</p>`) : ""}
  </section>`;
}

function draw() {
  if (!dialog) return;
  patchHtml(dialog, `<header><h2>Доступи LinkedIn</h2><button type="button" class="icon-button" data-access-close aria-label="Закрити" title="Закрити"><i data-lucide="x"></i></button></header>
    ${view.accounts ? view.accounts.map(rowHtml).join("") || '<p class="access-note">Акаунтів немає.</p>' : `<p class="access-note">${escapeHtml(view.note || "Читаю...")}</p>`}`);
  refreshIcons();
}

async function loadAccounts() {
  view.accounts = (await api("/api/warmup/credentials")).accounts || [];
}

async function openRow(id) {
  view = { ...view, openId: view.openId === id ? "" : id, values: null, note: "" };
  draw();
  if (!view.openId) return;
  try {
    const values = await send("open", { id });
    if (view.openId !== id) return;
    view.values = values;
  } catch (error) { if (view.openId === id) view.note = error.message; }
  draw();
}

async function save(form) {
  const id = form.dataset.accessForm;
  const values = Object.fromEntries(FIELDS.map(([key]) => [key, form.elements[key].value]));
  const button = form.querySelector("[type=submit]");
  button.disabled = true;
  let note = SAVED;
  try { await send("save", { id, ...values }); await loadAccounts(); } catch (error) { note = error.message; }
  if (view.openId !== id) return;
  view.values = values;
  view.note = note;
  draw();
}

// Інша людина в тій самій вкладці не бачить відкритих паролів.
onCacheReset(() => {
  if (!dialog) return;
  dialog.close();
  dialog.innerHTML = "";
});

function ensureDialog() {
  if (dialog) return;
  dialog = document.createElement("dialog");
  dialog.className = "access-dialog";
  dialog.setAttribute("aria-label", "Доступи LinkedIn");
  document.body.append(dialog);
  dialog.addEventListener("close", () => { view = { accounts: null, openId: "", values: null, note: "" }; dialog.innerHTML = ""; });
  dialog.addEventListener("submit", (event) => { event.preventDefault(); void save(event.target); });
  dialog.addEventListener("click", async (event) => {
    if (event.target === dialog || event.target.closest("[data-access-close]")) return dialog.close();
    const row = event.target.closest("[data-access-open]");
    if (row) return void openRow(row.dataset.accessOpen);
    const copy = event.target.closest("[data-access-copy]");
    if (!copy) return;
    const status = copy.closest("form").querySelector("[role=status]");
    try { await navigator.clipboard.writeText(copy.closest("form").elements[copy.dataset.accessCopy].value); status.textContent = "Скопійовано"; }
    catch { status.textContent = "Браузер не дав скопіювати"; }
  });
}

document.getElementById("accountAccessBtn")?.addEventListener("click", async () => {
  ensureDialog();
  dialog.showModal();
  draw();
  try { await loadAccounts(); } catch (error) { view.note = error.message; }
  draw();
});
