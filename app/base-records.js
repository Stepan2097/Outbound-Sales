// Налаштування → «Робота сейлзів у Base» (таск 64589a04): один перемикач і перелік того, що з'явиться
// на дошці «Продаж» у Base. Перелік видно й тоді, коли запис вимкнено: спершу дивимось, потім вмикаємо.

import { answerTurn, api, escapeHtml, patchHtml, relativeTime, uaPlural } from "./core.js";
import { getCacheEpoch, onCacheReset } from "./cache.js";
import { switchHtml } from "./controls.js";

const PATH = "/api/work/base-records";
let data = null;
let problem = "";
let saving = false;
const turn = answerTurn();

onCacheReset(() => { turn.next(); data = null; problem = ""; saving = false; draw(); });

export async function renderBaseRecords(user) {
  const panel = document.getElementById("baseRecordsPanel");
  if (!panel) return;
  panel.hidden = user?.role !== "admin";
  if (panel.hidden) return;
  await ask(() => api(PATH));
}

async function ask(work) {
  const epoch = getCacheEpoch();
  const mine = turn.next();
  problem = "";
  draw();
  try {
    const answer = await work();
    if (!turn.is(mine) || epoch !== getCacheEpoch()) return;
    data = answer;
  } catch (error) {
    if (!turn.is(mine) || epoch !== getCacheEpoch()) return;
    problem = error.message || "Не вдалося прочитати.";
  }
  saving = false;
  draw();
}

const day = (value) => String(value).split("-").reverse().join(".");

function stateText() {
  if (!data) return problem ? "" : "Рахую записи…";
  if (!data.configured) return "Ключа до Base на сервері ще немає, тож увімкнути поки не можна. Перелік нижче лише для перегляду.";
  if (!data.enabled) return "Вимкнено: у Base нічого не пишеться. Нижче те, що з'явиться після ввімкнення.";
  const last = data.last?.error ? ` Останній запуск не вдався: ${data.last.error}` : data.last?.at ? ` Останній запис ${relativeTime(data.last.at)}: додано ${data.last.added}, змінено ${data.last.changed}, прибрано ${data.last.removed}.` : "";
  const unknown = data.last?.unknown?.length ? ` Немає в Base: ${data.last.unknown.join(", ")}.` : "";
  return `Увімкнено: щовечора після 21:00, записи від ${day(data.since)}.${last}${unknown}`;
}

function draw() {
  const node = document.getElementById("baseRecordsBody");
  if (!node) return;
  const rows = [...(data?.records || [])].sort((left, right) => right.day.localeCompare(left.day) || left.person.localeCompare(right.person));
  const notes = [];
  if (data?.undated) notes.push(`Не пораховано ${data.undated} ${uaPlural(data.undated, "розмову", "розмови", "розмов")}: LinkedIn не показав точної дати.`);
  if (data?.skipped?.imported) notes.push(`Не пораховано ${data.skipped.imported} ${uaPlural(data.skipped.imported, "статус", "статуси", "статусів")}: їх поставило перенесення бази.`);
  if (data?.skipped?.noAuthor) notes.push(`Не пораховано ${data.skipped.noAuthor}: у CRM не видно, хто поставив.`);
  patchHtml(node, `
    <div class="base-records-head">${switchHtml({ on: Boolean(data?.enabled), attrs: "data-base-records", disabled: saving || !data || (!data.configured && !data.enabled), label: "Писати в Base" })}</div>
    <p class="wa-muted" role="status">${escapeHtml(stateText())}${problem ? ` ${escapeHtml(problem)} <button type="button" class="text-button" data-settings-retry="base">Повторити</button>` : ""}</p>
    ${notes.map((note) => `<p class="wa-muted">${escapeHtml(note)}</p>`).join("")}
    ${rows.length ? `<ul class="base-records-list">${rows.map((row) => `<li><span>${escapeHtml(day(row.day).slice(0, 5))}</span><strong>${escapeHtml(row.title)}</strong><small>${escapeHtml(row.person)}</small></li>`).join("")}</ul>` : data ? '<p class="wa-muted">За останні дні записів немає.</p>' : ""}`);
}

document.addEventListener("change", (event) => {
  const box = event.target.closest?.("[data-base-records]");
  if (!box) return;
  saving = true;
  const enabled = box.checked;
  void ask(() => api(PATH, { method: "POST", body: JSON.stringify({ enabled }) }));
});
