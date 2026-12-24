// «Нові» під Stelemind (таск 95ef8e5d, 16.12.2026): фрейм листа з сигналом і джерелом, блок
// «Ця компанія», налаштування збагачення з витратами й прогнозом, облік фреймів.
// Малювання лише; стан і запити в home-triage.js. Сервер: triage/frames.mjs, triage/lead-spend.mjs,
// triage/frame-ledger.mjs.

import { escapeAttr, escapeHtml } from "../core.js";
import { dropdownHtml } from "../dropdown.js";
import { switchHtml } from "../controls.js";
import { pitchProducts } from "../pitch-products.js";

// Фрейми з ноди stelemind-linkedin-dialog-framework-2026-12, у порядку сили сигналу.
export const FRAME_LIST = [
  ["auto", "Сама вибере за сигналом"],
  ["A", "А: пост або думка ліда"],
  ["B", "Б: зміна в компанії"],
  ["G", "Г: AI і процеси"],
  ["V", "В: роль і ринок"],
  ["D", "Д: хто відповідає"]
];

/** Чи пише обраний продукт фреймами (картка Stelemind у «Смислах»). */
export function framedProductId(productId) {
  const product = pitchProducts().find((row) => String(row.id) === String(productId || ""));
  return Boolean(product && String(product.company || "").trim().toLowerCase() === "stelemind");
}

const shortDay = (value) => (value ? String(value).slice(0, 10).split("-").reverse().join(".") : "");

/** Вибір фрейму і що модель узяла: фрейм, сигнал, джерело з датою. */
export function framePickerHtml({ tactic, prep, drafts, drafting }) {
  const known = new Map((prep?.tactics || []).map((row) => [row.id, row]));
  const value = FRAME_LIST.some(([id]) => id === tactic) ? tactic : "auto";
  const options = FRAME_LIST.map(([id, label]) => {
    const row = known.get(id);
    const off = Boolean(row && !row.available);
    return { value: id, label, disabled: off, hint: off ? row.why : "" };
  });
  const frame = drafts?.frame;
  const used = frame
    ? `<div class="triage-frame-used">
        <span class="pill tone-live">${escapeHtml(frame.label)}</span>
        <span><small class="triage-muted">Сигнал:</small> ${escapeHtml(frame.signal || "")}</span>
        ${frame.sourceUrl
          ? `<span><small class="triage-muted">Джерело:</small> <a href="${escapeAttr(frame.sourceUrl)}" target="_blank" rel="noopener">${escapeHtml(frame.sourceKind || "джерело")}${frame.sourceDate ? ` · ${escapeHtml(shortDay(frame.sourceDate))}` : ""}</a></span>`
          : `<span class="triage-muted">${frame.unknownSource ? "Модель назвала джерело, якого не було в зібраному: не доказ, перевірте." : "Без окремого джерела: картка CRM і сайт компанії."}</span>`}
      </div>`
    : drafts?.framed ? '<p class="triage-muted">Модель не назвала фрейм: перепишіть лист.</p>' : "";
  const talk = drafts?.companyTalk?.going
    ? `<p class="esp-notice is-bad">З компанією вже йде розмова${drafts.companyTalk.by?.length ? ` (${escapeHtml(drafts.companyTalk.by.join(", "))})` : ""}: холодно не пишемо, спершу узгодьте з тим, хто веде.</p>`
    : "";
  return `<div class="triage-tactic triage-frame">
    <div class="triage-field"><span>Фрейм повідомлення</span>${dropdownHtml({ id: "triage-tactic", field: "tactic", value, options, disabled: drafting })}</div>
    ${talk}${used}
  </div>`;
}

const STATUS_WORD = { new: "новий", in_progress: "в обробці", responded: "відповів", qualified: "кваліфікований", booked_call: "дзвінок", no_response: "без відповіді", not_interested: "не актуально", not_icp: "не ICP", bad_timing: "невдалий час" };

/**
 * «Ця компанія» словами (таск 88192844): хто ще з компанії в базі, кому з них що зробили, з якого нашого
 * акаунта чи пошти і коли. Сама людина з картки окремим рядком, у цифрах її немає.
 */
export function companyBlockHtml(block) {
  if (!block) return "";
  const people = block.people || [];
  const talk = block.conversation?.going
    ? `<p class="esp-notice is-bad">Розмова з компанією вже йде: ${escapeHtml((block.conversation.with || []).join(", "))}${block.conversation.by?.length ? ` · веде ${escapeHtml(block.conversation.by.join(", "))}` : ""}. Холодно не пишемо, узгодьте з тим, хто веде.</p>`
    : "";
  const touch = (row) => `${row.at ? `${escapeHtml(shortDay(row.at))}: ` : ""}${escapeHtml(row.kind)}${row.by ? ` ${escapeHtml(row.by)}` : ""}`;
  const touchList = (touches) => `<ul class="triage-company-touches">${touches.map((row) => `<li>${touch(row)}</li>`).join("")}</ul>`;
  const written = people.filter((row) => row.touches?.length);
  const summary = !people.length
    ? "Більше нікого з цієї компанії в нашій базі немає."
    : `У базі ще ${people.length} ${people.length === 1 ? "людина" : people.length < 5 ? "людини" : "людей"} з цієї компанії. ${written.length ? `Писали ${written.length === people.length ? "всім" : `${written.length} з них`}: ${written.slice(0, 3).map((row) => escapeHtml(row.name || "без імені")).join(", ")}${written.length > 3 ? " та іншим" : ""}.` : "Нікому з них ще не писали."}`;
  const self = block.self?.touches?.length
    ? `<div class="triage-company-self"><b>Цій людині вже:</b>${touchList(block.self.touches)}</div>`
    : "";
  const list = people.length
    ? `<ul class="triage-company-people">${people.slice(0, 12).map((row) => `<li>
        <span><b>${escapeHtml(row.name || "без імені")}</b>${row.position ? ` <small class="triage-muted">${escapeHtml(row.position)}</small>` : ""}${row.status ? ` <span class="pill tone-muted">${escapeHtml(STATUS_WORD[row.status] || row.status)}</span>` : ""}</span>
        ${row.touches?.length ? touchList(row.touches) : '<small class="triage-muted">ще не писали</small>'}
      </li>`).join("")}</ul>${people.length > 12 ? `<p class="triage-muted">і ще ${people.length - 12}</p>` : ""}`
    : "";
  return `<section class="triage-company-block">
    <h3><i data-lucide="users-round"></i>Ця компанія${block.company ? ` · ${escapeHtml(block.company)}` : ""}</h3>
    <p class="triage-company-summary">${summary}</p>
    ${talk}${self}${list}
  </section>`;
}

const money = (value) => (value == null ? "немає даних" : `$${Number(value).toFixed(Number(value) < 1 ? 3 : 2)}`);

/** Налаштування збагачення: перемикачі, денний ліміт, витрати на N лідів і прогноз. */
export function enrichPanelHtml(panel, { productId = "", productName = "" } = {}) {
  if (!panel?.data) return `<p class="triage-muted">${panel?.error ? escapeHtml(panel.error) : "Читаю налаштування…"}</p>`;
  const { steps, settings, view, canEdit } = panel.data;
  const own = productId ? settings.byProduct?.[productId]?.steps || {} : {};
  const on = (id) => (productId && typeof own[id] === "boolean" ? own[id] : settings.steps?.[id] !== false);
  const scope = productId ? `для «${escapeHtml(productName || productId)}»` : "для всіх продуктів";
  const rows = view.steps.map((row) => `<tr>
      <td>${row.switchable
        ? `${switchHtml({ on: on(row.id), attrs: `data-enrich-step="${escapeAttr(row.id)}"`, label: row.label, disabled: !canEdit })}<small class="triage-muted">${escapeHtml(steps.find((step) => step.id === row.id)?.hint || "")}</small>`
        : `<span>${escapeHtml(row.label)}</span> <small class="triage-muted">завжди</small>`}</td>
      <td class="num">${money(row.ai)}</td><td class="num">${money(row.apify)}</td><td class="num">${row.perLead == null ? "немає даних" : money(row.perLead)}</td>
    </tr>`).join("");
  return `<div class="triage-enrich-settings">
    <p class="triage-muted">Перемикачі ${scope}. Вимкнений крок підготовка картки пропускає; кнопки в картці («Збагатити», «Знайти Facebook») лишаються для ручного запуску. Телефон і пошта не видаляються, лише не шукаються.</p>
    <div class="table-scroll"><table class="triage-spend-table">
      <thead><tr><th>Крок</th><th class="num">AI</th><th class="num">Apify</th><th class="num">На ліда</th></tr></thead>
      <tbody>${rows}</tbody>
      <tfoot><tr><th>Разом за останніх ${view.measured} з ${view.n} лідів</th><th class="num">${money(view.spent.ai)}</th><th class="num">${money(view.spent.apify)}</th><th class="num">${view.spent.perLead == null ? "немає даних" : money(view.spent.perLead)}</th></tr></tfoot>
    </table></div>
    <div class="triage-spend-forecast">
      <label class="triage-field is-narrow"><span>N лідів</span><input type="number" min="1" max="500" data-enrich-n value="${escapeAttr(String(view.n))}" /></label>
      <p><b>Прогноз на ${view.n} лідів за поточних перемикачів: ${view.forecast.total == null ? "ще немає замірів" : money(view.forecast.total)}</b>${view.forecast.perLead != null ? ` <span class="triage-muted">(${money(view.forecast.perLead)} на ліда, за реальною ціною останніх ${view.measured})</span>` : ""}</p>
      <p class="triage-muted">Сьогодні: AI ${money(view.today.ai)} · Apify ${money(view.today.apify)}</p>
    </div>
    <div class="triage-spend-limits">
      <label class="triage-field is-narrow"><span>Ліміт AI на день, $</span><input type="number" min="0" step="0.5" data-enrich-limit="aiUsdPerDay" value="${escapeAttr(String(settings.limits?.aiUsdPerDay || ""))}" placeholder="без ліміту" ${canEdit ? "" : "disabled"} /></label>
      <label class="triage-field is-narrow"><span>Ліміт Apify на день, $</span><input type="number" min="0" step="0.5" data-enrich-limit="apifyUsdPerDay" value="${escapeAttr(String(settings.limits?.apifyUsdPerDay || ""))}" placeholder="без ліміту" ${canEdit ? "" : "disabled"} /></label>
      <p class="triage-muted">Ліміт діє на всі виклики AI й Apify, і поза лідами теж: коли за день витрачено стільки, вони чекають завтра. Мітки відповідей лідів рахуються, але не спиняються. 0 чи порожньо: без ліміту.</p>
      ${(view.stopped || []).map((stop) => `<p class="esp-notice is-bad">Зупинено о ${escapeHtml(new Date(stop.at).toLocaleTimeString("uk", { hour: "2-digit", minute: "2-digit" }))}: ${escapeHtml(stop.reason)}.</p>`).join("")}
    </div>
    ${canEdit ? "" : '<p class="triage-muted">Змінює адмін.</p>'}
  </div>`;
}

/** Облік фреймів: надіслано з «Нових», змістовні відповіді, демо, «ні». */
export function framesTableHtml(frames) {
  if (!frames) return '<p class="triage-muted">Читаю облік…</p>';
  if (frames.error) return `<p class="esp-notice is-bad">${escapeHtml(frames.error)}</p>`;
  if (!frames.rows?.length) return '<p class="triage-muted">Ще нічого не надіслано з «Нових» з цим продуктом. Кожне надіслане тут ляже з фреймом, сигналом і компанією.</p>';
  return `<div class="table-scroll"><table class="triage-spend-table">
    <thead><tr><th>Фрейм</th><th class="num">Надіслано</th><th class="num">Змістовні відповіді</th><th class="num">Демо</th><th class="num">«Ні»</th></tr></thead>
    <tbody>${frames.rows.map((row) => `<tr><td>${escapeHtml(row.label)}${row.signals?.length ? `<small class="triage-muted">${row.signals.map((item) => `${escapeHtml(item.text)} (${item.count})`).join("; ")}</small>` : ""}</td>
      <td class="num">${row.sent}</td><td class="num">${row.meaningful}</td><td class="num">${row.demo}</td><td class="num">${row.no}</td></tr>`).join("")}</tbody>
  </table></div>
  <p class="triage-muted">Людина рахується раз на фрейм. Відповідь і демо за статусом ліда в CRM. Поки на фрейм менше 20-30 надісланих, цифри підказують, але нічого не доводять.</p>`;
}
