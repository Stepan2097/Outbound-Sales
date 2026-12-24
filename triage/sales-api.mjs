// /api/sales/* — оплати, дзвінки й цілі для «Звіт команди → Місяць» (таск 078df3ae).
//
// Права вирішуються тут, на сервері: таблиці закриті для ключів користувачів CRM.
//   продавець — лише свої оплати, дзвінки й ліди; записує й виправляє, поки не підтверджено;
//   адміністратор — усе, підтверджує, повертає, задає цілі. Власну оплату не підтверджує ніхто.

import { workFunnel } from "./crm-stats.mjs";
import {
  addDays, addMonths, callsOf, forecast, instants, isDay, isMonth, moneyOf, monthWindow, netUsd, noticeDue, noticeText,
  OUTCOMES, PRODUCTS, reviewReasons, standing, targetFor, weeksOf
} from "./sales.mjs";

const HISTORY_MONTHS = 6;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PEOPLE_SHOWN = 300;

export class SalesError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const need = (ok, status, message) => { if (!ok) throw new SalesError(status, message); };
const text = (value, limit = 300) => String(value ?? "").trim().slice(0, limit);
/** Таблиць або функції ще немає в базі (міграцію 47 не застосовано). */
const notInstalled = (error) => ["42P01", "42883", "PGRST202", "PGRST205"].includes(error?.code);

/** База віддає щонайбільше 1000 рядків за раз. */
async function all(query) {
  const rows = [];
  for (let offset = 0; offset < 20000; offset += 1000) {
    const page = await query().limit(1000).offset(offset).rows();
    rows.push(...page);
    if (page.length < 1000) break;
  }
  return rows;
}
async function byIds(crm, table, columns, column, ids) {
  const list = [...new Set(ids)].filter(Boolean);
  const rows = [];
  for (let index = 0; index < list.length; index += 100) rows.push(...await all(() => crm.from(table).select(columns).in(column, list.slice(index, index + 100)).order("id")));
  return rows;
}

/** Оплати з поверненнями, дзвінки й цілі за дні from…to. */
async function ledger(crm, { from, to, who = null }) {
  const own = (query) => (who ? query.eq("sales_owner_id", who) : query);
  try {
    const [payments, calls, targets] = await Promise.all([
      all(() => own(crm.from("sales_payments").select("*").gte("paid_on", from).lt("paid_on", addDays(to, 1))).order("paid_on", { ascending: false }).order("id")),
      all(() => own(crm.from("sales_calls").select("*").gte("call_on", from).lt("call_on", addDays(to, 1))).order("call_on", { ascending: false }).order("id")),
      all(() => crm.from("sales_targets").select("*").order("created_at").order("id"))
    ]);
    const refunds = await byIds(crm, "sales_refunds", "*", "payment_id", payments.map((row) => row.id));
    return { ready: true, targets, calls, payments: payments.map((row) => ({ ...row, refunds: refunds.filter((refund) => refund.payment_id === row.id) })) };
  } catch (error) {
    if (!notInstalled(error)) throw error;
    return { ready: false, targets: [], calls: [], payments: [] };
  }
}

const inDays = (rows, field, { from, to }) => rows.filter((row) => String(row[field]) >= from && String(row[field]) <= to);
const mine = (rows, id) => (id ? rows.filter((row) => row.sales_owner_id === id) : rows);

/** Числа CRM за період: повна кількість, як «за період» у «Статистиці». */
async function crmCounts(crm, from, to, who) {
  const { p_start: start, p_end: end } = instants(from, to);
  const steps = Object.fromEntries((await workFunnel({ crm, start, end, who })).map((step) => [step.key, step]));
  return { written: steps.written.count, replied: steps.replied.total, repliedToWritten: steps.replied.count, booked: steps.booked_call.total };
}
async function stepPeople(crm, from, to, who, step) {
  return all(() => crm.rpc("get_work_funnel_people", { ...instants(from, to), p_user: who, p_step: step }).order("at", { ascending: false }).order("contact_id"));
}

const paymentOut = (row) => ({
  id: row.id, saleId: row.sale_id, ref: row.payment_ref, contactId: row.contact_id, client: row.client, ownerId: row.sales_owner_id, ownerEmail: row.sales_owner_email,
  product: row.product, callId: row.call_id, paidOn: row.paid_on, amount: Number(row.amount), currency: row.currency, fee: row.fee == null ? null : Number(row.fee),
  fxRate: Number(row.fx_rate), fxSource: row.fx_source, usd: Number(row.amount_usd), net: netUsd(row), proof: row.proof, status: row.status, review: row.review || [], counts: row.counts,
  note: row.note, recordedBy: row.recorded_by, approvedBy: row.approved_by, version: row.version,
  refunds: (row.refunds || []).map((refund) => ({ id: refund.id, kind: refund.kind, usd: Number(refund.amount_usd), on: refund.refunded_on }))
});
const callOut = (row) => ({ id: row.id, contactId: row.contact_id, client: row.client, ownerId: row.sales_owner_id, on: row.call_on, outcome: row.outcome, version: row.version });

/** Уся сторінка місяця. `who`: одна людина або null — вся команда. */
export async function salesMonth({ crm, month, who = null, admin = false, names = new Map(), now = new Date() }) {
  const range = monthWindow(month, now);
  const first = `${addMonths(month, 1 - HISTORY_MONTHS)}-01`;
  const [book, profiles] = await Promise.all([
    ledger(crm, { from: first, to: range.last, who }),
    crm.from("profiles").select("id,email,role,approval_status").rows()
  ]);
  const active = new Map(profiles.filter((row) => row.approval_status === "approved").map((row) => [row.id, row]));
  const people = new Map(profiles.filter((row) => (who ? row.id === who : active.has(row.id) && row.role !== "admin")).map((row) => [row.id, row.email]));
  // Хто вже не працює, лишається у своїх місяцях; адміністратор, який продає, теж.
  for (const row of [...book.payments, ...book.calls]) if (!people.has(row.sales_owner_id)) people.set(row.sales_owner_id, row.sales_owner_email);

  const nothing = { written: 0, replied: 0, repliedToWritten: 0, booked: 0 };
  const count = (from, to, id) => (range.future ? nothing : crmCounts(crm, from, to, id));
  const weeks = range.future ? [] : weeksOf(range);
  const [total, before, qualified, weekly, ...each] = await Promise.all([
    count(range.from, range.to, who),
    count(range.prevFrom, range.prevTo, who),
    book.ready && !range.future ? stepPeople(crm, range.from, range.to, who, "qualified").then((rows) => rows.length) : null,
    Promise.all(weeks.map((week) => count(week.from, week.to, who))),
    ...[...people.keys()].map((id) => (id === who ? null : count(range.from, range.to, id)))
  ]);

  const current = (rows, field) => inDays(rows, field, { from: range.from, to: range.last });
  const line = (id, counts) => {
    const money = moneyOf(current(mine(book.payments, id), "paid_on"));
    const stand = id ? standing(money, targetFor(book.targets, month, id)) : null;
    return { money, stand, calls: callsOf(current(mine(book.calls, id), "call_on")), forecast: range.partial ? forecast(money.confirmed, month, range.today, stand) : null, ...counts };
  };
  const prev = { from: range.prevFrom, to: range.prevTo };
  const rows = [...people].map(([id, email], index) => ({ id, email, name: names.get(String(email).toLowerCase()) || email, active: active.has(id), ...line(id, each[index] || total) }))
    .sort((left, right) => String(left.name).localeCompare(String(right.name), "uk"));

  const contacts = new Map((await byIds(crm, "contacts", "id,name,company", "id", [...current(book.payments, "paid_on"), ...current(book.calls, "call_on")].map((row) => row.contact_id))).map((row) => [row.id, row]));
  const lead = (row) => ({ ...row, lead: contacts.get(row.contactId)?.name || row.client });
  return {
    ...range, admin, who, ready: book.ready,
    total: { ...line(null, total), qualified },
    previous: { ...before, confirmed: moneyOf(inDays(book.payments, "paid_on", prev)).confirmed, held: callsOf(inDays(book.calls, "call_on", prev)).held, paid: moneyOf(inDays(book.payments, "paid_on", prev)).paid },
    people: rows,
    weeks: weeks.map((week, index) => ({ ...week, replied: weekly[index].replied, booked: weekly[index].booked, held: callsOf(inDays(book.calls, "call_on", week)).held })),
    months: Array.from({ length: HISTORY_MONTHS }, (_, index) => addMonths(month, index + 1 - HISTORY_MONTHS)).map((key) => ({
      month: key,
      people: Object.fromEntries(rows.map(({ id }) => {
        const payments = mine(book.payments, id).filter((row) => row.paid_on.startsWith(key));
        return [id, {
          confirmed: moneyOf(payments).confirmed,
          byProduct: Object.fromEntries(PRODUCTS.map(([product]) => [product, moneyOf(payments.filter((row) => row.product === product)).confirmed])),
          held: callsOf(mine(book.calls, id).filter((row) => row.call_on.startsWith(key))).held
        }];
      }))
    })),
    target: targetFor(book.targets, month, who),
    payments: current(book.payments, "paid_on").map(paymentOut).map(lead),
    calls: current(book.calls, "call_on").map(callOut).map(lead)
  };
}

/** Прочитати лід і перевірити, що продавець може щось до нього записати. */
async function leadFor(crm, viewer, contactId) {
  need(UUID.test(contactId), 400, "Оберіть ліда зі списку.");
  const contact = await crm.from("contacts").select("id,name,company,owner_id").eq("id", contactId).maybeSingle();
  // Чужий і неіснуючий лід відповідають однаково: чужих імен звідси не дізнатись.
  need(contact && (viewer.admin || contact.owner_id === viewer.id), 404, "Такого ліда серед ваших немає. Якщо його веде інша людина, запис зробить керівник.");
  return contact;
}

async function ownerFor(crm, viewer, contact, asked) {
  const id = viewer.admin ? asked || contact.owner_id : viewer.id;
  need(UUID.test(String(id || "")), 400, "Оберіть, чия це оплата чи дзвінок.");
  const profile = await crm.from("profiles").select("id,email").eq("id", id).maybeSingle();
  need(profile, 400, "Такої людини в CRM немає.");
  return profile;
}

/**
 * Чи клієнт уже платив за іншою угодою. Для вже записаної угоди дивимось лише на записані до
 * неї: пізніша покупка не робить «повторною» першу.
 */
async function paidEarlier(crm, contactId, saleId) {
  const [sale] = await crm.from("sales_payments").select("created_at").eq("sale_id", saleId).order("created_at").limit(1).rows();
  const others = crm.from("sales_payments").select("id").eq("contact_id", contactId).neq("sale_id", saleId).neq("status", "rejected");
  const [other, links] = await Promise.all([
    (sale ? others.lt("created_at", sale.created_at) : others).limit(1).rows(),
    crm.from("deal_contacts").select("deal_id").eq("contact_id", contactId).limit(100).rows()
  ]);
  if (other.length) return true;
  return links.length > 0 && (await crm.from("deals").select("id").in("id", links.map((row) => row.deal_id)).eq("stage", "closed_won").limit(1).rows()).length > 0;
}

/** Поля форми → колонки; помилка — реченням біля форми. */
function paymentFields(body, now) {
  const today = monthWindow("2027-01", now).today;
  const amount = Number(body.amount);
  const currency = text(body.currency || "USD", 3).toUpperCase();
  const fee = body.fee === "" || body.fee == null ? null : Number(body.fee);
  const rate = currency === "USD" ? 1 : Number(body.fxRate);
  need(text(body.ref), 400, "Вкажіть номер оплати: з інвойсу, банку чи платіжної системи.");
  need(Number.isFinite(amount) && amount > 0 && amount < 1e9, 400, "Сума має бути більшою за нуль.");
  need(/^[A-Z]{3}$/.test(currency), 400, "Валюта — три літери, наприклад USD.");
  need(Number.isFinite(rate) && rate > 0 && rate < 1e6, 400, "Вкажіть курс до долара.");
  need(currency === "USD" || text(body.fxSource), 400, "Вкажіть, звідки курс.");
  need(fee === null || (Number.isFinite(fee) && fee >= 0 && fee < amount), 400, "Комісія не може бути більшою за суму.");
  need(isDay(body.paidOn) && body.paidOn <= today && body.paidOn >= "2020-01-01", 400, "Дата оплати — день, коли гроші прийшли, не пізніше сьогодні.");
  need(PRODUCTS.some(([key]) => key === body.product), 400, "Оберіть продукт.");
  return { payment_ref: text(body.ref, 120), amount, currency, fee, fx_rate: rate, fx_source: currency === "USD" ? null : text(body.fxSource, 120), paid_on: body.paidOn, product: body.product, proof: text(body.proof, 500) || null, note: text(body.note, 500) || null };
}

const isDuplicate = (error) => error?.code === "23505";
const DUPLICATE = "Оплата з таким номером уже записана. Двічі вона не рахується.";

async function readPayment(crm, viewer, id) {
  need(UUID.test(String(id)), 400, "Немає такої оплати.");
  const row = await crm.from("sales_payments").select("*").eq("id", id).maybeSingle();
  need(row && (viewer.admin || row.sales_owner_id === viewer.id), 404, "Немає такої оплати.");
  return row;
}

/** Зміна лише тієї версії, яку людина бачила: двоє одночасно не перепишуть одне одного. */
async function changeRow(crm, table, row, version, patch) {
  need(Number(version) === row.version, 409, "Запис уже змінили. Оновіть сторінку й перевірте ще раз.");
  try {
    const [saved] = await crm.from(table).update(patch).eq("id", row.id).eq("version", row.version).select("*").rows();
    need(saved, 409, "Запис уже змінили. Оновіть сторінку й перевірте ще раз.");
    return saved;
  } catch (error) {
    if (isDuplicate(error)) throw new SalesError(409, DUPLICATE);
    throw error;
  }
}

const actions = {
  async "POST payments"({ crm, viewer, body, now }) {
    need(UUID.test(String(body.id)), 400, "Немає номера запису. Оновіть сторінку.");
    const fields = paymentFields(body, now);
    const contact = await leadFor(crm, viewer, body.contactId);
    const owner = await ownerFor(crm, viewer, contact, body.ownerId);
    let saleId = body.id;
    if (body.saleId) {
      const [part] = await crm.from("sales_payments").select("sale_id").eq("sale_id", body.saleId).eq("contact_id", contact.id).eq("sales_owner_id", owner.id).limit(1).rows();
      need(part, 400, "Такої угоди з цим лідом немає.");
      saleId = part.sale_id;
    }
    const review = reviewReasons({ currency: fields.currency, shared: Boolean(body.shared) || Boolean(contact.owner_id && contact.owner_id !== owner.id), earlier: await paidEarlier(crm, contact.id, saleId) });
    const row = { id: body.id, sale_id: saleId, contact_id: contact.id, client: contact.company || contact.name || "Без імені", sales_owner_id: owner.id, sales_owner_email: owner.email, call_id: UUID.test(String(body.callId)) ? body.callId : null, review, recorded_by: viewer.email, changed_by: viewer.email, ...fields };
    try {
      return paymentOut(await crm.from("sales_payments").insert(row).select("*").single());
    } catch (error) {
      if (!isDuplicate(error)) throw error;
      // Той самий запис двічі (повтор після обриву) — це успіх, а не помилка.
      const saved = await crm.from("sales_payments").select("*").eq("id", body.id).eq("recorded_by", viewer.email).maybeSingle();
      if (saved && saved.payment_ref === fields.payment_ref && saved.contact_id === contact.id && Number(saved.amount) === fields.amount) return paymentOut(saved);
      throw new SalesError(409, DUPLICATE);
    }
  },

  async "POST payments/edit"({ crm, viewer, body, now }) {
    const row = await readPayment(crm, viewer, body.id);
    need(row.status === "pending", 409, "Підтверджену оплату не змінюють: керівник спершу повертає її на перевірку.");
    const fields = paymentFields(body, now);
    const review = reviewReasons({ currency: fields.currency, shared: Boolean(body.shared), earlier: row.contact_id ? await paidEarlier(crm, row.contact_id, row.sale_id) : false });
    // Продавець не знімає позначку «спільний лід», яку поставила система чи керівник.
    if (!viewer.admin && row.review.includes("shared") && !review.includes("shared")) review.push("shared");
    return paymentOut(await changeRow(crm, "sales_payments", row, body.version, { ...fields, review, changed_by: viewer.email }));
  },

  async "POST payments/decide"({ crm, viewer, body, now }) {
    need(viewer.admin, 403, "Підтверджує оплати лише керівник.");
    const row = await readPayment(crm, viewer, body.id);
    if (body.action === "reopen") {
      need(row.status !== "pending", 409, "Оплата вже на перевірці.");
      const refunds = await crm.from("sales_refunds").select("id").eq("payment_id", row.id).limit(1).rows();
      need(!refunds.length, 409, "За цією оплатою вже є повернення, тому її не можна повернути на перевірку.");
      return paymentOut(await changeRow(crm, "sales_payments", row, body.version, { status: "pending", approved_by: null, approved_at: null, counts: null, changed_by: viewer.email }));
    }
    need(["confirm", "reject"].includes(body.action), 400, "Невідома дія.");
    need(row.status === "pending", 409, "Цю оплату вже опрацювали. Оновіть сторінку.");
    if (body.action === "reject") return paymentOut(await changeRow(crm, "sales_payments", row, body.version, { status: "rejected", changed_by: viewer.email }));
    need(row.sales_owner_id !== viewer.id, 403, "Власну оплату підтверджує інший керівник.");
    const earlier = row.contact_id ? await paidEarlier(crm, row.contact_id, row.sale_id) : false;
    const review = [...new Set([...row.review, ...(earlier ? ["repeat"] : [])])];
    need(!review.length || typeof body.counts === "boolean", 409, "Ця оплата потребує рішення: рахувати її в ціль чи ні.");
    return paymentOut(await changeRow(crm, "sales_payments", row, body.version, { status: "confirmed", review, counts: review.length ? body.counts : true, approved_by: viewer.email, approved_at: now.toISOString(), changed_by: viewer.email }));
  },

  async "POST refunds"({ crm, viewer, body, now }) {
    need(viewer.admin, 403, "Повернення записує лише керівник.");
    const payment = await readPayment(crm, viewer, body.paymentId);
    const amount = Number(body.amount);
    need(UUID.test(String(body.id)), 400, "Немає номера запису. Оновіть сторінку.");
    need(payment.status === "confirmed", 409, "Повернення записують до підтвердженої оплати.");
    need(Number.isFinite(amount) && amount > 0, 400, "Сума повернення має бути більшою за нуль.");
    need(isDay(body.on) && body.on >= payment.paid_on && body.on <= monthWindow("2027-01", now).today, 400, "Дата повернення — після оплати й не пізніше сьогодні.");
    try {
      await crm.from("sales_refunds").insert({ id: body.id, payment_id: payment.id, kind: body.kind === "chargeback" ? "chargeback" : "refund", amount_usd: amount, refunded_on: body.on, note: text(body.note, 500) || null, changed_by: viewer.email }).rows();
    } catch (error) {
      if (error.code === "23514") throw new SalesError(409, "Повернення більше, ніж лишилось від оплати.");
      if (!isDuplicate(error)) throw error;
    }
    return { ok: true };
  },

  async "POST calls"({ crm, viewer, body, now }) {
    need(UUID.test(String(body.id)), 400, "Немає номера запису. Оновіть сторінку.");
    need(OUTCOMES.some(([key]) => key === body.outcome), 400, "Оберіть, чим закінчився дзвінок.");
    need(isDay(body.on), 400, "Вкажіть день дзвінка.");
    need(body.outcome === "scheduled" || body.on <= monthWindow("2027-01", now).today, 400, "Дзвінок у майбутньому ще не міг відбутися.");
    const contact = await leadFor(crm, viewer, body.contactId);
    const known = await crm.from("sales_calls").select("*").eq("contact_id", contact.id).eq("call_on", body.on).maybeSingle();
    if (known) {
      need(viewer.admin || known.sales_owner_id === viewer.id, 403, "Цей дзвінок записано на іншу людину.");
      if (known.outcome === body.outcome) return callOut(known);
      return callOut(await changeRow(crm, "sales_calls", known, known.version, { outcome: body.outcome, changed_by: viewer.email }));
    }
    const owner = await ownerFor(crm, viewer, contact, body.ownerId);
    try {
      return callOut(await crm.from("sales_calls").insert({ id: body.id, contact_id: contact.id, client: contact.company || contact.name || "Без імені", sales_owner_id: owner.id, sales_owner_email: owner.email, call_on: body.on, outcome: body.outcome, note: text(body.note, 500) || null, changed_by: viewer.email }).select("*").single());
    } catch (error) {
      if (isDuplicate(error)) throw new SalesError(409, "Цей дзвінок щойно записали. Оновіть сторінку.");
      throw error;
    }
  },

  async "POST targets"({ crm, viewer, body }) {
    need(viewer.admin, 403, "Цілі задає лише керівник.");
    const [min, target, bonus] = [body.min, body.target, body.bonus].map(Number);
    need(isMonth(body.month), 400, "Вкажіть місяць, з якого діє ціль.");
    need([min, target, bonus].every((value) => Number.isFinite(value) && value >= 0) && target >= min && target > 0, 400, "Ціль має бути не меншою за мінімум.");
    need(text(body.reason), 400, "Напишіть, чому змінюється ціль: це лишиться в історії.");
    if (body.userId) need(UUID.test(body.userId), 400, "Немає такої людини.");
    await crm.from("sales_targets").insert({ month: `${body.month}-01`, user_id: body.userId || null, min_usd: min, target_usd: target, bonus_usd: bonus, reason: text(body.reason), changed_by: viewer.email }).rows();
    return { ok: true };
  },

  async "POST notices/read"({ crm, viewer, body }) {
    need(UUID.test(String(body.id)) && viewer.id, 400, "Немає такого повідомлення.");
    await crm.from("sales_notices").update({ read_at: new Date().toISOString() }).eq("id", body.id).eq("user_id", viewer.id).isNull("read_at").rows();
    return { ok: true };
  },

  async "GET month"({ crm, viewer, query, names, now }) {
    const month = isMonth(query.get("month")) ? query.get("month") : monthWindow("2027-01", now).today.slice(0, 7);
    const asked = query.get("user");
    // Продавцю параметр ?user= не дає нічого.
    const who = viewer.admin ? (UUID.test(String(asked)) ? asked : null) : viewer.id;
    const page = await salesMonth({ crm, month, who, admin: viewer.admin, names, now });
    const notices = page.ready && viewer.id ? await crm.from("sales_notices").select("id,kind,tuesday,body").eq("user_id", viewer.id).isNull("read_at").order("tuesday", { ascending: false }).limit(1).rows() : [];
    return { ...page, me: viewer.id, notice: notices[0] || null };
  },

  /** Хто стоїть за числом: ті самі люди, що їх рахує CRM. */
  async "GET people"({ crm, viewer, query, now }) {
    const step = query.get("step");
    need(isMonth(query.get("month")) && ["written", "replied", "qualified", "booked"].includes(step), 400, "Немає такого списку.");
    const who = viewer.admin ? (UUID.test(String(query.get("user"))) ? query.get("user") : null) : viewer.id;
    const range = monthWindow(query.get("month"), now);
    const rows = await stepPeople(crm, range.from, range.to, who, step);
    const shown = rows.slice(0, PEOPLE_SHOWN);
    const contacts = new Map((await byIds(crm, "contacts", "id,name,company,owner_id", "id", shown.map((row) => row.contact_id))).map((row) => [row.id, row]));
    return { total: rows.length, rows: shown.map((row) => {
      const contact = contacts.get(row.contact_id);
      return { contactId: contact ? row.contact_id : null, at: row.at, name: contact?.name || "Угода без контакту", company: contact?.company || "", ownerId: contact?.owner_id || null };
    }) };
  },

  async "GET leads"({ crm, viewer, query }) {
    const asked = text(query.get("q"), 80).replace(/[,()"\\*%_]/g, " ").trim();
    if (asked.length < 2) return { rows: [] };
    let find = crm.from("contacts").select("id,name,company,owner_id").or(`name.ilike.*${asked}*,company.ilike.*${asked}*`);
    if (!viewer.admin) find = find.eq("owner_id", viewer.id);
    const rows = await find.order("name").limit(20).rows();
    const sales = await byIds(crm, "sales_payments", "id,sale_id,contact_id,product,paid_on,amount_usd,status,sales_owner_id", "contact_id", rows.map((row) => row.id));
    return { rows: rows.map((row) => ({ id: row.id, name: row.name, company: row.company, ownerId: row.owner_id,
      sales: [...new Map(sales.filter((sale) => sale.contact_id === row.id && sale.status !== "rejected" && (viewer.admin || sale.sales_owner_id === viewer.id)).map((sale) => [sale.sale_id, { saleId: sale.sale_id, product: sale.product, on: sale.paid_on }])).values()] })) };
  },

  async "GET payments/history"({ crm, viewer, query }) {
    const row = await readPayment(crm, viewer, query.get("id"));
    const refunds = await crm.from("sales_refunds").select("id").eq("payment_id", row.id).rows();
    const audit = await crm.from("sales_audit").select("entity,action,before,after,by_whom,at").in("entity_id", [row.id, ...refunds.map((refund) => refund.id)]).order("id").limit(200).rows();
    return { rows: audit.map((entry) => ({ at: entry.at, by: entry.by_whom, what: entry.entity === "sales_refunds" ? "refund" : entry.action === "insert" ? "recorded" : entry.before?.status !== entry.after?.status ? entry.after.status : "edited", usd: Number(entry.after?.amount_usd) })) };
  }
};

/** Один запит /api/sales/… → { status, body }. `viewer`: { id, email, admin }, id — людина в CRM. */
export async function salesRequest({ crm, method, path, query = new URLSearchParams(), body = {}, viewer, names, now = new Date() }) {
  const action = Object.hasOwn(actions, `${method} ${path}`) ? actions[`${method} ${path}`] : null;
  if (!action) return { status: 404, body: { error: "Немає такої адреси." } };
  if (!viewer.admin && !viewer.id) return { status: 403, body: { error: "Відкриється, коли твій акаунт буде серед користувачів CRM." } };
  try {
    return { status: 200, body: await action({ crm, viewer, query, body: body || {}, names, now }) };
  } catch (error) {
    if (error instanceof SalesError) return { status: error.status, body: { error: error.message } };
    if (notInstalled(error)) return { status: 503, body: { error: "Облік оплат ще не увімкнено в базі CRM." } };
    console.warn(`[sales] ${method} ${path}: ${error.message}`);
    return { status: 502, body: { error: "CRM не відповіла, нічого не збережено двічі. Спробуйте ще раз." } };
  }
}

/**
 * Вівторкове нагадування в самому застосунку: продавцю його числа, адміністратору — всі.
 * Унікальність (людина, вид, вівторок) тримає база, тож повторний запуск нічого не подвоює,
 * а після збою наступний запуск того ж дня дошле лише тих, кому не дійшло.
 */
export async function runSalesNotices({ crm, names = new Map(), now = new Date(), log = console.log }) {
  const day = noticeDue(now);
  if (!day) return { day: null, sent: 0 };
  const [profiles, sent] = await Promise.all([
    crm.from("profiles").select("id,email,role").eq("approval_status", "approved").rows(),
    crm.from("sales_notices").select("user_id,kind").eq("tuesday", day).rows()
  ]);
  const done = new Set(sent.map((row) => `${row.user_id}|${row.kind}`));
  const waiting = profiles.filter((row) => !done.has(`${row.id}|${row.role === "admin" ? "team" : "personal"}`));
  if (!waiting.length) return { day, sent: 0 };

  const month = day.slice(0, 7);
  const page = await salesMonth({ crm, month, admin: true, names, now });
  if (!page.ready) return { day, sent: 0 };
  const range = monthWindow(month, now);
  const [last, before] = [{ from: addDays(day, -7), to: addDays(day, -1) }, { from: addDays(day, -14), to: addDays(day, -8) }];
  const book = await ledger(crm, { from: before.from < range.prevFrom ? before.from : range.prevFrom, to: day });
  const cards = new Map();
  for (const row of page.people.filter((person) => person.active)) {
    const [week, old, previous] = await Promise.all([crmCounts(crm, last.from, last.to, row.id), crmCounts(crm, before.from, before.to, row.id), crmCounts(crm, range.prevFrom, range.prevTo, row.id)]);
    const calls = mine(book.calls, row.id);
    const same = { from: range.prevFrom, to: range.prevTo };
    cards.set(row.id, { name: row.name, confirmed: row.money.confirmed, state: row.stand?.state || null, held: row.calls.held, replied: row.replied, forecast: row.forecast?.end ?? null, lines: noticeText({
      ...row,
      week: { replied: week.replied, repliedBefore: old.replied, held: callsOf(inDays(calls, "call_on", last)).held, heldBefore: callsOf(inDays(calls, "call_on", before)).held },
      previous: { replied: previous.replied, held: callsOf(inDays(calls, "call_on", same)).held, confirmed: moneyOf(inDays(mine(book.payments, row.id), "paid_on", same)).confirmed }
    }, day) });
  }
  let count = 0;
  for (const person of waiting) {
    const kind = person.role === "admin" ? "team" : "personal";
    const body = kind === "team" ? { confirmed: page.total.money.confirmed, pending: page.total.money.pending, people: [...cards.values()].map(({ lines, ...rest }) => rest) } : cards.get(person.id);
    if (!body) continue;
    try {
      await crm.from("sales_notices").insert({ user_id: person.id, kind, tuesday: day, body }).rows();
      count += 1;
    } catch (error) {
      if (!isDuplicate(error)) log(`[sales] вівторок ${day}: одному не дійшло, спробую ще (${error.message})`);
    }
  }
  log(`[sales] вівторок ${day}: надіслано ${count}`);
  return { day, sent: count };
}
