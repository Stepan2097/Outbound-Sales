// «Веде: <лідген>» у картці акаунта на «Прогріві» (етап 1/6, рішення Марко 16.10):
// за ким закріплений робочий акаунт LinkedIn. Пінги діалогів цього акаунта йдуть
// цьому лідгенові (triage/today.mjs); без позначки — власникові контакту в CRM.
// Читають усі, змінює адміністратор. Окремий модуль, щоб картка акаунта лише
// лишала для нього місце (`accountLeadgenSlot`) і кликала `fillAccountLeadgen`.

import { api, escapeAttr, escapeHtml, patchHtml } from "./core.js";
import { getCacheEpoch, onCacheReset } from "./cache.js";

let loaded = null;
// Акаунт → значення, що зберігається, і результат останньої зміни в його рядку.
const pending = new Map();
const notes = new Map();
onCacheReset(() => { loaded = null; pending.clear(); notes.clear(); });

async function load() {
  if (!loaded) {
    // Невдале читання не запам'ятовується: наступне відкриття картки спробує ще раз.
    const reading = api("/api/today/leadgens").catch(() => { if (loaded === reading) loaded = null; return null; });
    loaded = reading;
  }
  return loaded;
}

export function accountLeadgenSlot(accountId) {
  return `<section class="wa-section" data-key="leadgen:${escapeAttr(accountId)}"><h3>Хто веде акаунт</h3><div class="account-leadgen" data-account-leadgen="${escapeAttr(accountId)}" data-patch-skip><span class="wa-muted">…</span></div></section>`;
}

export async function fillAccountLeadgen() {
  if (!document.querySelector("[data-account-leadgen]")) return;
  const data = await load();
  // Поки читали, картку могли перемалювати.
  for (const slot of document.querySelectorAll("[data-account-leadgen]")) {
    const accountId = slot.dataset.accountLeadgen;
    if (!data) {
      patchHtml(slot, '<span class="wa-muted">Не вдалося прочитати, хто веде акаунт.</span>');
      continue;
    }
    const current = pending.get(accountId) ?? (data.leadgens?.[accountId] || "");
    const who = data.people.find((person) => person.id === current)?.email || "";
    const hint = '<p class="wa-muted">Пінги з діалогів цього акаунта йдуть тому, хто його веде. Без позначки — власникові контакту в CRM.</p>';
    if (!data.canEdit) {
      patchHtml(slot, `<p>${who ? `Веде: <b>${escapeHtml(who)}</b>` : "Не позначено"}</p>${hint}`);
      continue;
    }
    const note = notes.get(accountId);
    patchHtml(slot, `<label class="account-leadgen-row"><span>Веде</span>
      <select data-account-leadgen-select="${escapeAttr(accountId)}"${pending.has(accountId) ? " disabled" : ""}>
        <option value="">— не позначено —</option>
        ${data.people.map((person) => `<option value="${escapeAttr(person.id)}"${person.id === current ? " selected" : ""}>${escapeHtml(person.email)}</option>`).join("")}
      </select></label><p class="settings-status${note?.bad ? " is-bad" : ""}" role="status">${escapeHtml(note?.text || "")}</p>${hint}`);
  }
}

document.addEventListener("change", async (event) => {
  const select = event.target.closest?.("[data-account-leadgen-select]");
  if (!select) return;
  const accountId = select.dataset.accountLeadgenSelect;
  const userId = select.value;
  const epoch = getCacheEpoch();
  pending.set(accountId, userId);
  notes.set(accountId, { text: "Зберігаю…" });
  await fillAccountLeadgen();
  let note = { text: "Збережено." };
  try {
    await api("/api/today/leadgens", { method: "POST", body: JSON.stringify({ accountId, userId }) });
    const data = await load();
    if (data) data.leadgens = { ...data.leadgens, [accountId]: userId };
  } catch (error) {
    note = { text: error.message || "Не вдалося зберегти.", bad: true };
  }
  if (epoch !== getCacheEpoch()) return;
  pending.delete(accountId);
  notes.set(accountId, note);
  await fillAccountLeadgen();
});
