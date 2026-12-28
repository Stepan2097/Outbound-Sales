// Робота сейлзів у Base: зібрати факти, скласти перелік, віддати його (таск 64589a04).
// Що саме записувати, вирішує sales-records.mjs; що з цим робить Base: POST /api/sales-records порталу.
//
// Base доводить записи вікна до надісланого переліку, тож неповний перелік прибрав би чинні записи.
// Тому кожне читання тут або вдалось, або весь запуск зупиняється з помилкою.

import { readAllRows } from "../warmup/inbox.mjs";
import { dayRecords, resultRecords } from "./sales-records.mjs";
import { CRM_CONTACT_URL } from "./today.mjs";
import { dayOf, WORK_TIME_ZONE } from "./work-log.mjs";

/** Агент дочитує розмови ще кілька днів, тож останні дні щовечора рахуються наново. */
export const DAY_WINDOW = 7;
/** Статус можуть скасувати й через місяць. */
export const RESULT_WINDOW = 90;
const RUN_FROM_HOUR = 21;
const CHUNK = 50;

export const shiftDay = (day, days) => new Date(Date.parse(`${day}T12:00:00Z`) + days * 86400000).toISOString().slice(0, 10);
const later = (left, right) => (left > right ? left : right);

export function recordsWindow({ since, now = new Date() }) {
  const to = dayOf(now);
  return { dayFrom: later(since, shiftDay(to, 1 - DAY_WINDOW)), resultFrom: later(since, shiftDay(to, 1 - RESULT_WINDOW)), to };
}

/** Раз на день, після 21:00 за Києвом; невдалий запуск повторюється до півночі. */
export function recordsDue(now = new Date(), lastOn = "") {
  const hour = Number(new Intl.DateTimeFormat("en-GB", { timeZone: WORK_TIME_ZONE, hour: "2-digit", hourCycle: "h23" }).format(now));
  return hour >= RUN_FROM_HOUR && lastOn !== dayOf(now);
}

async function inChunks(ids, read) {
  const rows = [];
  for (let at = 0; at < ids.length; at += CHUNK) rows.push(...await read(ids.slice(at, at + CHUNK)));
  return rows;
}

export async function collectSalesRecords({ anty, crm, leadgens, entries, journal, since, now = new Date() }) {
  const window = recordsWindow({ since, now });
  // День у Києві починається раніше за UTC, тож читаємо з запасом у добу.
  const eventsSince = `${shiftDay(window.dayFrom, -1)}T00:00:00Z`;
  const resultsSince = `${shiftDay(window.resultFrom, -1)}T00:00:00Z`;
  const history = () => crm.from("contact_status_history").select("id,contact_id,new_status,changed_at,changed_by");
  const [events, profiles, recent, deals] = await Promise.all([
    readAllRows(() => anty.from("wl_events").select("id,account_id,type,created_at,meta").in("type", ["message.in", "message.out"]).gte("created_at", eventsSince).order("created_at").order("id")),
    crm.from("profiles").select("id,email").rows(),
    readAllRows(() => history().gte("changed_at", resultsSince).order("changed_at").order("id")),
    readAllRows(() => crm.from("deals").select("id,created_at,owner_id").gte("created_at", resultsSince).order("created_at").order("id"))
  ]);
  if (!events.length) throw new Error("За тиждень не прочиталось жодного повідомлення LinkedIn: перелік був би неповний.");
  if (!profiles.length) throw new Error("CRM не віддала людей команди.");
  // Скасування видно лише з повної історії людини, а не з самого рядка «Дзвінок».
  const touched = [...new Set(recent.filter((row) => ["qualified", "booked_call"].includes(row.new_status)).map((row) => row.contact_id))];
  const full = await inChunks(touched, (ids) => readAllRows(() => history().in("contact_id", ids).order("changed_at").order("id")));
  const links = await inChunks(deals.map((deal) => deal.id), (ids) => crm.from("deal_contacts").select("deal_id,contact_id").in("deal_id", ids).rows());
  const contactOf = new Map(links.map((row) => [row.deal_id, row.contact_id]));
  const contacts = await inChunks([...new Set([...touched, ...contactOf.values()])], (ids) => crm.from("contacts").select("id,company").in("id", ids).rows());
  const people = new Map(profiles.map((row) => [row.id, String(row.email || "").toLowerCase()]));
  const days = dayRecords({ events, people, leadgens, entries, journal }, { from: window.dayFrom, to: window.to, now });
  const results = resultRecords({
    history: [...new Map([...recent, ...full].map((row) => [row.id, row])).values()],
    deals: deals.map((deal) => ({ ...deal, contactId: contactOf.get(deal.id) || null })),
    companies: new Map(contacts.map((row) => [row.id, row.company])),
    people,
    contactUrl: (id) => `${CRM_CONTACT_URL}/contacts/${id}`
  }, { since: window.resultFrom, to: window.to });
  return { ...window, records: [...days.records, ...results.records], undated: days.undated, skipped: results.skipped };
}

export async function sendSalesRecords({ url, token, plan, fetch = globalThis.fetch }) {
  const answer = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: JSON.stringify({ dayFrom: plan.dayFrom, resultFrom: plan.resultFrom, to: plan.to, records: plan.records.map(({ key, kind, person, day, title, body }) => ({ key, kind, person, day, title, body })) }),
    signal: AbortSignal.timeout(60_000)
  });
  const body = await answer.json().catch(() => ({}));
  if (!answer.ok || !body.ok) throw new Error(`Base не прийняла записи: ${body.error || `відповідь ${answer.status}`}`);
  return { added: body.added, changed: body.changed, removed: body.removed, same: body.same, unknown: body.unknown || [] };
}
