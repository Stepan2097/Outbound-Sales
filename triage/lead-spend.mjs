// Налаштування збагачення і його ціна (таск 95ef8e5d, Марко 16.12: «зробити можливість налаштовувати
// збагачення лідів»; телефон цінний, бо до нього інколи прив'язаний WhatsApp чи Telegram, тому це
// перемикач, а не видалення).
//
// Кожен платний виклик збагачення (Apify, Claude, модель листа) іде в межах «ліда»: AsyncLocalStorage
// несе id контакту і крок, тож ціна пишеться саме там, де її заплатили, а не оцінюється з коду.
// З цього рахуються: витрати на останніх N лідів, середня ціна кроку на ліда, прогноз на N лідів
// за поточних перемикачів.
//
// Денний ліміт на AI й Apify (таск 62174804) окремий від цього обліку: він бачить кожен платний виклик,
// і в межах ліда, і поза ним. Гроші займаються ДО запиту за найбільшою можливою ціною, а після
// відповіді різниця повертається, тож виклики, що йдуть одночасно, разом не проходять межу.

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

/** leads і days: ціна збагачення. paid: усе заплачене за день. held: зайняте викликами, що ще йдуть. unread: день, чий лічильник не прочитався. */
export function emptySpend() {
  return { leads: {}, days: {}, paid: {}, held: {}, unread: "" };
}

const amount = (value) => value === undefined || (typeof value === "number" && Number.isFinite(value) && value >= 0);
const isRecord = (value) => Boolean(value) && typeof value === "object" && !Array.isArray(value);

/**
 * Збережене → чисте. Зіпсований лічильник дня не стає нулем мовчки: день позначається `unread`,
 * і за ввімкненого ліміту платні виклики до кінця цього дня стоять. Що тримали виклики попереднього
 * процесу, рахується витраченим: чим вони закінчились, уже не дізнатись.
 */
export function normalizeSpend(raw, now = new Date()) {
  const today = dayOf(now);
  // Ключа ще немає зовсім: це перший запуск, а не збій.
  let unread = isRecord(raw) ? String(raw.unread || "") : raw === undefined ? "" : today;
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
  const paid = {};
  for (const book of [source.days, source.paid]) {
    if (book !== undefined && !isRecord(book)) { unread = today; continue; }
    const row = book?.[today];
    if (row !== undefined && !(isRecord(row) && amount(row.ai) && amount(row.apify))) unread = today;
  }
  for (const [day, row] of Object.entries(isRecord(source.paid) ? source.paid : {})) {
    if (isRecord(row) && amount(row.ai) && amount(row.apify)) paid[day] = { ai: row.ai || 0, apify: row.apify || 0 };
  }
  for (const hold of Object.values(isRecord(source.held) ? source.held : {})) {
    if (hold?.day && amount(hold.usd)) addPaid({ paid }, hold.day, hold.kind, hold.usd || 0);
  }
  if (days[today] && !(Number.isFinite(days[today].ai) && Number.isFinite(days[today].apify))) delete days[today];
  return { leads, days, paid, held: {}, unread };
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

// ── Денний ліміт ────────────────────────────────────────────────────────────────

const pot = (kind) => (kind === "apify" ? "apify" : "ai");
const vital = new AsyncLocalStorage();

/** Виклики в `work` ліміт рахує, але не спиняє: лише там, де відмова небезпечніша за ціну. */
export function neverStop(work) {
  return vital.run(true, work);
}

function addPaid(spend, day, kind, usd) {
  const row = (spend.paid ||= {})[day] ||= { ai: 0, apify: 0 };
  row[pot(kind)] = Number((row[pot(kind)] + usd).toFixed(6));
  const old = Object.keys(spend.paid).sort();
  for (const past of old.slice(0, Math.max(0, old.length - 120))) delete spend.paid[past];
}

/** Денна межа в доларах; 0: ліміту немає. */
export function capOf(settings, kind) {
  const { limits } = normalizeEnrichSettings(settings);
  return kind === "apify" ? limits.apifyUsdPerDay : limits.aiUsdPerDay;
}

/** Витрачено за день (усе, і поза лідом) і зайнято викликами, що ще йдуть. */
export function dayUse(spend, kind, now = new Date()) {
  const day = dayOf(now);
  // У день оновлення paid ще неповний: витрачене до нього знає лише days.
  const spent = Math.max(Number(spend.paid?.[day]?.[pot(kind)] || 0), Number(spend.days?.[day]?.[pot(kind)] || 0));
  const held = Object.values(spend.held || {}).reduce((total, hold) => (hold.day === day && pot(hold.kind) === pot(kind) ? total + hold.usd : total), 0);
  return { spent, held };
}

// Дрібні суми з чотирма знаками: «до $0.01, а вільно $0.01» нічого не пояснює.
const dollars = (value) => `$${value.toFixed(value && value < 0.1 ? 4 : 2)}`;

/** Чому виклик, що може коштувати до `usd`, зараз не піде; "" (можна). */
export function overLimit(spend, settings, kind, { usd = 0, now = new Date() } = {}) {
  const cap = capOf(settings, kind);
  if (!cap) return "";
  const name = `денний ліміт на ${kind === "apify" ? "Apify" : "AI"} ($${cap.toFixed(2)})`;
  const { spent, held } = dayUse(spend, kind, now);
  if (spend.unread === dayOf(now) || !Number.isFinite(spent + held)) return `${name}: лічильник витрат за сьогодні не прочитався, тож платні виклики стоять до завтра або доки адмін не прибере ліміт`;
  if (spent >= cap) return `${name} вичерпано: сьогодні вже $${spent.toFixed(2)}`;
  const free = cap - spent - held;
  if (free > 1e-9 && usd <= free + 1e-9) return "";
  return `${name} не дає почати: виклик може коштувати до ${dollars(usd)}, а вільно ${dollars(Math.max(0, free))} (витрачено ${dollars(spent)}${held ? `, ще ${dollars(held)} тримають виклики, що зараз ідуть: за хвилину спробуйте знову` : ""})`;
}

let holds = 0;
/**
 * Зайняти гроші під виклик ДО запиту. Без жодного await між перевіркою і записом, тож двоє
 * одночасних не займуть той самий долар. `usd`: найбільша ціна виклику; `atLeast`: згоден на менше,
 * коли ця ціна більша за весь денний ліміт (актор Apify сам зупиниться на переданій стелі). Немає місця: кидає помилку з кодом spend_limit.
 * Квиток закривається один раз: settle(ціна), settle(0) нічого не коштувало, settle(null) ціна невідома
 * і рахується вся зайнята сума.
 */
export function reserveSpend(spend, settings, { kind, usd, atLeast = usd, now = new Date() }) {
  const cap = capOf(settings, kind);
  let hold = Math.max(0, Number(usd) || 0);
  if (cap && !vital.getStore()) {
    const { spent, held } = dayUse(spend, kind, now);
    const free = Math.floor((cap - spent - held) * 1e4) / 1e4;
    // Стеля більша за весь ліміт: інакше такий актор не пішов би ніколи.
    if (hold > cap && free >= atLeast) hold = free;
    const reason = overLimit(spend, settings, kind, { usd: hold, now });
    if (reason) {
      (spend.stopped ||= {})[pot(kind)] = { at: new Date(now).toISOString(), reason };
      throw Object.assign(new Error(reason), { code: "spend_limit" });
    }
  }
  const id = `${Date.now().toString(36)}-${(holds += 1)}`;
  const day = dayOf(now);
  (spend.held ||= {})[id] = { day, kind: pot(kind), usd: hold };
  let open = true;
  return {
    usd: hold,
    settle(cost) {
      if (!open) return;
      open = false;
      delete spend.held[id];
      const paid = cost === null || cost === undefined || !Number.isFinite(Number(cost)) ? hold : Math.max(0, Number(cost));
      if (paid) addPaid(spend, day, kind, paid);
    }
  };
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
  const today = { ...(spend.days[dayOf(now)] || { ai: 0, apify: 0, tokens: 0 }) };
  // Де стоїть ліміт, «сьогодні» показує те саме число, з яким він звіряється.
  const stopped = [];
  for (const kind of ["ai", "apify"]) {
    if (!capOf(settings, kind)) continue;
    today[kind] = dayUse(spend, kind, now).spent;
    const last = spend.stopped?.[kind];
    if (last && dayOf(last.at) === dayOf(now)) stopped.push({ kind, ...last });
  }
  return {
    n: count,
    measured,
    spent: { ai: round(totalAi), apify: round(totalApify), total: round(totalAi + totalApify), perLead: measured ? round((totalAi + totalApify) / measured) : null },
    forecast: { perLead: perLeadNow == null ? null : round(perLeadNow), total: perLeadNow == null ? null : round(perLeadNow * count) },
    steps: rows,
    today: { ai: round(today.ai), apify: round(today.apify), tokens: today.tokens },
    stopped,
    leads: leads.map(([contactId, lead]) => ({ contactId, name: lead.name, at: lead.lastAt, ai: round(sum(lead.steps, (cell) => cell.ai)), apify: round(sum(lead.steps, (cell) => cell.apify)) }))
  };
}
