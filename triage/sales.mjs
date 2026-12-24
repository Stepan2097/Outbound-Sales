// «Звіт команди → Місяць» (Степан 23.12, таск 078df3ae): підтверджені оплати проти мінімуму
// й цілі, проведені дзвінки, прогноз і вівторкове нагадування. Тут лише чисті функції;
// читання й права — sales-api.mjs. Таблиці — A-plat-crm, database/47_sales_performance.sql.
//
// Що вже рахує CRM (написали, відповіли, дзвінок призначено), тут не рахується вдруге:
// це числа get_work_funnel, ті самі, що в «Статистиці».
//
// Правила:
//   місяць     — календарний день оплати у Варшаві (paid_on);
//   у ціль     — лише підтверджені оплати з counts = true, мінус повернення;
//   повернення — зменшує місяць самої оплати, а не місяць повернення: цих грошей ми не
//                принесли. Оплата не переписується, повернення лежить окремим рядком з історією;
//   не вирішено власником (REVIEW) — керівник вирішує про кожну таку оплату окремо.

import { zoneDay, zoneMidnight } from "./crm-stats.mjs";

export const PRODUCTS = [["knowledge_base", "Knowledge Base"], ["mentorship", "Mentorship"], ["other", "Інше"]];
export const OUTCOMES = [["held", "Проведено"], ["canceled", "Скасовано"], ["no_show", "Не прийшов"], ["scheduled", "Попереду"]];
/** Чому оплату не можна зарахувати автоматично: правила власника ще немає. */
export const REVIEW = { repeat: "цей клієнт уже платив", shared: "лід спільний", fx: "оплата не в доларах" };

const DAY_MS = 86_400_000;
export const addDays = (day, count) => new Date(Date.parse(`${day}T12:00:00Z`) + count * DAY_MS).toISOString().slice(0, 10);
export const addMonths = (month, count) => {
  const [year, number] = month.split("-").map(Number);
  return new Date(Date.UTC(year, number - 1 + count, 1)).toISOString().slice(0, 7);
};
export const isDay = (value) => /^\d{4}-\d{2}-\d{2}$/.test(String(value)) && !Number.isNaN(Date.parse(`${value}T12:00:00Z`)) && addDays(value, 0) === value;
export const isMonth = (value) => /^\d{4}-(0[1-9]|1[0-2])$/.test(String(value));
export const daysIn = (month) => Number(addDays(`${addMonths(month, 1)}-01`, -1).slice(8));

/** Моменти, які охоплюють дні from…to за Варшавою. */
export const instants = (from, to) => ({ p_start: new Date(zoneMidnight(from)).toISOString(), p_end: new Date(zoneMidnight(addDays(to, 1)) - 1).toISOString() });

/**
 * Місяць і з чим його порівнюємо. Поточний місяць неповний: порівнюється з тими самими
 * числами попереднього, а не з повним місяцем.
 */
export function monthWindow(month, now = new Date()) {
  const today = zoneDay(now.getTime());
  const from = `${month}-01`;
  const last = `${month}-${daysIn(month)}`;
  const partial = from <= today && today < last;
  const to = partial ? today : last;
  const before = addMonths(month, -1);
  const prevTo = partial ? `${before}-${String(Math.min(Number(today.slice(8)), daysIn(before))).padStart(2, "0")}` : `${before}-${daysIn(before)}`;
  return { month, from, to, last, partial, future: from > today, today, prevFrom: `${before}-01`, prevTo };
}

/** Тижні місяця з понеділка, обрізані його межами й сьогоднішнім днем. */
export function weeksOf({ from, to }) {
  const weeks = [];
  for (let day = from; day <= to;) {
    const weekday = (new Date(`${day}T12:00:00Z`).getUTCDay() + 6) % 7;
    const end = addDays(day, 6 - weekday);
    weeks.push({ from: day, to: end < to ? end : to });
    day = addDays(end, 1);
  }
  return weeks;
}

const cents = (value) => Math.round(Number(value || 0) * 100);
const dollars = (value) => value / 100;

/** Скільки з оплати лишилось після повернень, у центах. */
const netCents = (payment) => cents(payment.amount_usd) - (payment.refunds || []).reduce((sum, row) => sum + cents(row.amount_usd), 0);
export const netUsd = (payment) => dollars(netCents(payment));

/** Ціль людини на місяць: особиста важливіша за спільну, пізніша — за ранішу. До першої цілі — null. */
export function targetFor(targets, month, userId) {
  const known = targets.filter((row) => String(row.month).slice(0, 7) <= month && (!row.user_id || row.user_id === userId));
  const [row] = known.sort((left, right) => Number(Boolean(right.user_id)) - Number(Boolean(left.user_id))
    || String(right.month).localeCompare(String(left.month)) || String(right.created_at).localeCompare(String(left.created_at)));
  return row ? { min: Number(row.min_usd), target: Number(row.target_usd), bonus: Number(row.bonus_usd) } : null;
}

/** Оплати людини (чи всіх) за місяць → суми. Один рядок оплати рахується один раз. */
export function moneyOf(payments) {
  const rows = [...new Map(payments.map((row) => [row.id, row])).values()];
  const counted = rows.filter((row) => row.status === "confirmed" && row.counts);
  const pending = rows.filter((row) => row.status === "pending");
  const sum = (list) => list.reduce((total, row) => total + netCents(row), 0);
  const kept = counted.filter((row) => netCents(row) > 0);
  const paid = new Set(kept.map((row) => row.contact_id || row.client.trim().toLowerCase())).size;
  const confirmed = sum(counted);
  return {
    confirmed: dollars(confirmed),
    pending: dollars(sum(pending)),
    notCounted: dollars(sum(rows.filter((row) => row.status === "confirmed" && !row.counts))),
    refunded: dollars(counted.reduce((total, row) => total + cents(row.amount_usd) - netCents(row), 0)),
    paid,
    average: paid ? dollars(Math.round(confirmed / paid)) : null,
    largest: kept.length ? dollars(Math.max(...kept.map(netCents))) : 0
  };
}

/**
 * Де людина відносно мінімуму й цілі. Бонус лише «умову виконано», ніколи «виплачено»; чи
 * досить кількох оплат разом, власник ще не сказав, тож тоді `bonus` = "rule".
 */
export function standing(money, target) {
  if (!target) return null;
  const { confirmed } = money;
  const state = confirmed >= target.target ? "hit" : confirmed >= target.min ? "min" : "below";
  return {
    ...target,
    state,
    percent: target.target ? Math.floor((confirmed / target.target) * 100) : null,
    toMin: Math.max(0, dollars(cents(target.min) - cents(confirmed))),
    toTarget: Math.max(0, dollars(cents(target.target) - cents(confirmed))),
    bonusState: state !== "hit" ? "no" : money.largest >= target.target ? "eligible" : "rule"
  };
}

/** Простий темп: підтверджено / минуло днів × днів у місяці. З нуля прогнозу немає. */
export function forecast(confirmed, month, day, target = null) {
  if (!(confirmed > 0) || !day.startsWith(month)) return null;
  const elapsed = Number(day.slice(8));
  const days = daysIn(month);
  const end = dollars(Math.round((cents(confirmed) / elapsed) * days));
  const against = (line) => (confirmed >= line ? "done" : end >= line ? "likely" : "unlikely");
  return { end, elapsed, days, ...(target ? { min: against(target.min), target: against(target.target), short: Math.max(0, dollars(cents(target.target) - cents(end))) } : {}) };
}

/** Чому оплата потребує рішення керівника. `earlier`: чи клієнт уже платив за іншою угодою. */
export function reviewReasons({ currency, shared, earlier }) {
  return [earlier && "repeat", shared && "shared", currency !== "USD" && "fx"].filter(Boolean);
}

/** Дзвінки місяця за результатом; той самий дзвінок двічі не рахується. */
export function callsOf(calls) {
  const rows = [...new Map(calls.map((row) => [row.contact_id ? `${row.contact_id}|${row.call_on}` : row.id, row])).values()];
  return Object.fromEntries(OUTCOMES.map(([key]) => [key, rows.filter((row) => row.outcome === key).length]));
}

// ── Вівторок ────────────────────────────────────────────────────────────────
//
// Перший календарний тиждень місяця — це тиждень (понеділок–неділя), у якому лежить 1 число.
// Нагадування йде у вівторок, якщо понеділок його тижня вже після 1 числа. Тож 1 січня 2027
// (п'ятниця): тиждень 28.12–03.01 пропущено, перше нагадування 5 січня. 1 лютого 2027
// (понеділок): тиждень 1–7 пропущено, перше 9 лютого.

export function isNoticeTuesday(day) {
  if (new Date(`${day}T12:00:00Z`).getUTCDay() !== 2) return false;
  return addDays(day, -1) > `${day.slice(0, 7)}-01`;
}

const NOTICE_HOUR = 9;
/** Чи пора слати: вівторок за Варшавою, з 9:00 і до кінця дня (збій надолужується того ж дня). */
export function noticeDue(now = new Date()) {
  const day = zoneDay(now.getTime());
  const hour = Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Warsaw", hour: "2-digit", hourCycle: "h23" }).format(now));
  return isNoticeTuesday(day) && hour >= NOTICE_HOUR ? day : null;
}

export const usd = (value) => `$${(Math.round(Number(value) * 100) / 100).toLocaleString("en-US", { maximumFractionDigits: 2 })}`;
const dayMonth = (day) => new Date(`${day}T12:00:00Z`).toLocaleDateString("uk-UA", { day: "numeric", month: "long", timeZone: "UTC" });

/** Текст нагадування одній людині — лише з чисел, які є на екрані. */
export function noticeText(row, day) {
  const { money, stand, calls, replied, week, previous } = row;
  const lines = [`На ${dayMonth(day)}: ${usd(money.confirmed)} підтверджено${money.pending ? `, ще ${usd(money.pending)} чекають підтвердження` : ""}.`];
  if (stand) {
    if (stand.state === "hit") lines.push(`Ціль ${usd(stand.target)} виконано.`);
    else if (stand.state === "min") lines.push(`Мінімум ${usd(stand.min)} виконано, до цілі ${usd(stand.target)} бракує ${usd(stand.toTarget)}.`);
    else lines.push(`До мінімуму ${usd(stand.min)} бракує ${usd(stand.toMin)}, до цілі ${usd(stand.target)} бракує ${usd(stand.toTarget)}.`);
  }
  const ahead = forecast(money.confirmed, day.slice(0, 7), day, stand);
  if (!ahead) lines.push("Прогнозу ще немає: немає підтверджених оплат.");
  else if (stand && stand.state !== "hit") {
    const min = ahead.min === "likely" ? "мінімум імовірний, " : ahead.min === "unlikely" ? "мінімуму не вистачить, " : "";
    lines.push(`Прогноз на кінець місяця ${usd(ahead.end)}: ${min}${ahead.target === "likely" ? "ціль імовірна" : `до цілі не вистачить ${usd(ahead.short)}`}. Це простий темп, а не обіцянка.`);
  }
  lines.push(`Відповіли людей: ${replied}. Проведено дзвінків: ${calls.held}.`);
  if (week) lines.push(`За останні 7 днів відповіли ${week.replied} (до того ${week.repliedBefore}), дзвінків ${week.held} (до того ${week.heldBefore}).`);
  if (previous) {
    if (replied >= previous.replied && calls.held < previous.held) lines.push("Відповідей не менше, ніж за ті самі дні минулого місяця, а дзвінків менше: слабке місце між відповіддю і дзвінком.");
    else if (calls.held >= previous.held && money.confirmed < previous.confirmed) lines.push("Дзвінків не менше, ніж за ті самі дні минулого місяця, а оплат менше: слабке місце між дзвінком і оплатою.");
  }
  return lines;
}
