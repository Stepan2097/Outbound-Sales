// Налаштування збагачення і його ціна (таск 95ef8e5d, Марко 16.12: «зробити можливість налаштовувати
// збагачення лідів»; телефон цінний, бо до нього інколи прив'язаний WhatsApp чи Telegram, тому це
// перемикач, а не видалення).
//
// Кожен платний виклик збагачення (Apify, Claude, модель листа) іде в межах «ліда»: AsyncLocalStorage
// несе id контакту і крок, тож ціна пишеться саме там, де її заплатили, а не оцінюється з коду.
// З цього рахуються: витрати на останніх N лідів, середня ціна кроку на ліда, прогноз на N лідів
// за поточних перемикачів і денний ліміт на AI й Apify. Ліміт діє лише на виклики в межах ліда:
// звіти, класифікатор відповідей і решта системи ним не зупиняються.

import { AsyncLocalStorage } from "node:async_hooks";

export const ENRICH_STEPS = [
  { id: "contacts", label: "Пошук пошт і телефонів", hint: "Apify: профіль людини, пошта й телефон, контакти з сайту. Телефон цінний: до нього буває прив'язаний WhatsApp чи Telegram" },
  { id: "facebook", label: "Facebook з порівнянням фото", hint: "Apify: пошук Facebook, читання сторінок і LinkedIn; Claude порівнює фото" },
  { id: "profile", label: "Профіль людини в LinkedIn", hint: "Apify: заголовок, «про себе», поточна посада і стаж. Лише для карток з фреймами (Stelemind)" },
  { id: "posts", label: "Пости людини за 3 місяці", hint: "Apify: пости LinkedIn, з них фрейм А" },
  { id: "signals", label: "Сигнали компанії і «Перед розмовою»", hint: "Claude: вебпошук до 5 запитів, пости компанії в LinkedIn, факти з датою і джерелом" }
];

// Кроки, що не вимикаються: бриф компанії і лист. Їх ціна теж рахується, у прогнозі завжди.
export const FIXED_STEPS = [
  { id: "company", label: "Досьє і бриф компанії" },
  { id: "drafts", label: "Чернетка листа" }
];

const STEP_IDS = new Set([...ENRICH_STEPS, ...FIXED_STEPS].map((step) => step.id));
export const ALL_PRODUCTS = "";

export function defaultEnrichSettings() {
  return { steps: Object.fromEntries(ENRICH_STEPS.map((step) => [step.id, true])), limits: { aiUsdPerDay: 0, apifyUsdPerDay: 0 } };
}

/** Збережене → чисте: невідомі кроки відкидаються, відсутні вмикаються (як було до перемикачів). */
export function normalizeEnrichSettings(raw) {
  const base = defaultEnrichSettings();
  const source = raw && typeof raw === "object" ? raw : {};
  const steps = { ...base.steps };
  for (const step of ENRICH_STEPS) if (typeof source.steps?.[step.id] === "boolean") steps[step.id] = source.steps[step.id];
  const money = (value) => {
    const number = Number(value);
    return Number.isFinite(number) && number > 0 ? Math.min(1000, Number(number.toFixed(2))) : 0;
  };
  const byProduct = {};
  for (const [productId, override] of Object.entries(source.byProduct || {})) {
    if (!productId || !override || typeof override !== "object") continue;
    const own = {};
    for (const step of ENRICH_STEPS) if (typeof override.steps?.[step.id] === "boolean") own[step.id] = override.steps[step.id];
    if (Object.keys(own).length) byProduct[String(productId).slice(0, 80)] = { steps: own };
  }
  return {
    steps,
    byProduct,
    limits: { aiUsdPerDay: money(source.limits?.aiUsdPerDay), apifyUsdPerDay: money(source.limits?.apifyUsdPerDay) },
    updatedAt: source.updatedAt || null,
    updatedBy: source.updatedBy || null
  };
}

/** Перемикачі для продукту: свої для картки, якщо задані, інакше спільні. */
export function stepsFor(settings, productId = ALL_PRODUCTS) {
  const clean = normalizeEnrichSettings(settings);
  return { ...clean.steps, ...(productId ? clean.byProduct[productId]?.steps || {} : {}) };
}

export function stepOn(settings, step, productId = ALL_PRODUCTS) {
  return stepsFor(settings, productId)[step] !== false;
}

// ── Облік у межах ліда ──────────────────────────────────────────────────────────

const scope = new AsyncLocalStorage();

/** Усе, що робиться в `work`, платиться за цього ліда. Вкладений виклик лише міняє крок. */
export function withLead({ contactId, name = "", productId = "", step = "" }, work) {
  const id = String(contactId || "");
  const store = scope.getStore();
  // Інший лід (черга Facebook, запущена з чужої картки) нічого не успадковує від зовнішнього.
  const outer = store && (!id || store.contactId === id) ? store : null;
  return scope.run({ contactId: id || outer?.contactId || "", name: name || outer?.name || "", productId: productId || outer?.productId || "", step: step || outer?.step || "" }, work);
}

export function withStep(step, work) {
  const outer = scope.getStore();
  if (!outer) return work();
  return scope.run({ ...outer, step }, work);
}

export function currentLead() {
  return scope.getStore() || null;
}

const dayOf = (at = new Date()) => new Date(at).toISOString().slice(0, 10);

export function emptySpend() {
  return { leads: {}, days: {} };
}

export function normalizeSpend(raw) {
  const source = raw && typeof raw === "object" ? raw : {};
  const leads = {};
  for (const [id, lead] of Object.entries(source.leads || {})) {
    if (!lead || typeof lead !== "object") continue;
    leads[id] = { name: String(lead.name || ""), productId: String(lead.productId || ""), firstAt: lead.firstAt || null, lastAt: lead.lastAt || null, steps: lead.steps && typeof lead.steps === "object" ? lead.steps : {} };
  }
  const days = {};
  for (const [day, row] of Object.entries(source.days || {})) {
    if (/^\d{4}-\d{2}-\d{2}$/.test(day) && row && typeof row === "object") days[day] = { ai: Number(row.ai || 0), apify: Number(row.apify || 0), tokens: Number(row.tokens || 0) };
  }
  return { leads, days };
}

/**
 * Заплачене записати: на ліда (за кроком) і на день. Поза лідом не пишеться: це не збагачення.
 * kind: "ai" чи "apify".
 */
export function recordSpend(spend, { kind, usd = 0, tokens = 0, now = new Date() }) {
  const lead = scope.getStore();
  if (!lead?.contactId) return false;
  const value = Number(usd);
  if (!Number.isFinite(value) || value < 0) return false;
  const at = new Date(now).toISOString();
  const row = spend.leads[lead.contactId] ||= { name: lead.name, productId: lead.productId, firstAt: at, lastAt: at, steps: {} };
  if (lead.name && !row.name) row.name = lead.name;
  if (lead.productId) row.productId = lead.productId;
  row.lastAt = at;
  const step = STEP_IDS.has(lead.step) ? lead.step : "other";
  const cell = row.steps[step] ||= { ai: 0, apify: 0, tokens: 0, calls: 0 };
  cell[kind === "apify" ? "apify" : "ai"] = Number((cell[kind === "apify" ? "apify" : "ai"] + value).toFixed(6));
  cell.tokens += Number(tokens || 0);
  cell.calls += 1;
  const day = spend.days[dayOf(now)] ||= { ai: 0, apify: 0, tokens: 0 };
  day[kind === "apify" ? "apify" : "ai"] = Number((day[kind === "apify" ? "apify" : "ai"] + value).toFixed(6));
  day.tokens += Number(tokens || 0);
  trimSpend(spend);
  return true;
}

function trimSpend(spend) {
  const ids = Object.keys(spend.leads);
  if (ids.length > 2000) {
    ids.sort((left, right) => String(spend.leads[left].lastAt).localeCompare(String(spend.leads[right].lastAt)));
    for (const id of ids.slice(0, ids.length - 1500)) delete spend.leads[id];
  }
  const days = Object.keys(spend.days).sort();
  for (const day of days.slice(0, Math.max(0, days.length - 120))) delete spend.days[day];
}

/**
 * Денний ліміт: виклик у межах ліда не йде, коли сьогодні вже витрачено стільки на цей вид.
 * Повертає текст причини або "" (можна).
 */
export function overLimit(spend, settings, kind, now = new Date()) {
  if (!scope.getStore()?.contactId) return "";
  const limits = normalizeEnrichSettings(settings).limits;
  const cap = kind === "apify" ? limits.apifyUsdPerDay : limits.aiUsdPerDay;
  if (!cap) return "";
  const today = spend.days[dayOf(now)] || { ai: 0, apify: 0 };
  const spent = kind === "apify" ? today.apify : today.ai;
  return spent >= cap ? `денний ліміт на ${kind === "apify" ? "Apify" : "AI"} ($${cap.toFixed(2)}) вичерпано: сьогодні вже $${spent.toFixed(2)}` : "";
}

const sum = (steps, pick) => Object.values(steps || {}).reduce((total, cell) => total + Number(pick(cell) || 0), 0);

/**
 * Що показує екран: витрати на останніх N лідів (з кроками), сьогодні і прогноз на N лідів за
 * поточних перемикачів. Прогноз = N × середня ціна на ліда кроків, що зараз увімкнені; середнє
 * рахується за тими самими останніми лідами (кеш і пропущені кроки в ньому вже є: це реальна ціна).
 */
export function spendView(spend, settings, { n = 10, productId = ALL_PRODUCTS, now = new Date() } = {}) {
  const count = Math.max(1, Math.min(500, Math.round(Number(n) || 10)));
  const leads = Object.entries(spend.leads)
    .filter(([, lead]) => !productId || lead.productId === productId)
    .sort((left, right) => String(right[1].lastAt).localeCompare(String(left[1].lastAt)))
    .slice(0, count);
  const steps = [...ENRICH_STEPS, ...FIXED_STEPS, { id: "other", label: "Інше" }];
  const perStep = Object.fromEntries(steps.map((step) => [step.id, { ai: 0, apify: 0, tokens: 0 }]));
  for (const [, lead] of leads) {
    for (const [id, cell] of Object.entries(lead.steps)) {
      const target = perStep[id] || perStep.other;
      target.ai += Number(cell.ai || 0);
      target.apify += Number(cell.apify || 0);
      target.tokens += Number(cell.tokens || 0);
    }
  }
  const on = stepsFor(settings, productId);
  const measured = leads.length;
  const round = (value) => Number(Number(value || 0).toFixed(4));
  const rows = steps.map((step) => {
    const cell = perStep[step.id];
    const total = cell.ai + cell.apify;
    const switchable = ENRICH_STEPS.some((row) => row.id === step.id);
    return {
      id: step.id, label: step.label, switchable, on: switchable ? on[step.id] !== false : true,
      ai: round(cell.ai), apify: round(cell.apify), tokens: cell.tokens, total: round(total),
      perLead: measured ? round(total / measured) : null
    };
  }).filter((row) => row.switchable || row.total > 0 || row.id !== "other");
  const totalAi = rows.reduce((value, row) => value + row.ai, 0);
  const totalApify = rows.reduce((value, row) => value + row.apify, 0);
  const perLeadNow = measured ? rows.filter((row) => row.on).reduce((value, row) => value + Number(row.perLead || 0), 0) : null;
  const today = spend.days[dayOf(now)] || { ai: 0, apify: 0, tokens: 0 };
  return {
    n: count,
    measured,
    spent: { ai: round(totalAi), apify: round(totalApify), total: round(totalAi + totalApify), perLead: measured ? round((totalAi + totalApify) / measured) : null },
    forecast: { perLead: perLeadNow == null ? null : round(perLeadNow), total: perLeadNow == null ? null : round(perLeadNow * count) },
    steps: rows,
    today: { ai: round(today.ai), apify: round(today.apify), tokens: today.tokens },
    leads: leads.map(([contactId, lead]) => ({ contactId, name: lead.name, at: lead.lastAt, ai: round(sum(lead.steps, (cell) => cell.ai)), apify: round(sum(lead.steps, (cell) => cell.apify)) }))
  };
}
