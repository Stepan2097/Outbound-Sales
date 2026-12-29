// Робота сейлзів у Base (Марко 28.12, таск 64589a04): день лідгена і його результати стають
// виконаними записами на дошці «Продаж». Тут лише що саме записати; шле це server.mjs.
//
// Другого обліку немає: людей за день рахує той самий periodReport, що й «Звіт команди».
// Різниця одна: звіт бере день, коли повідомлення прочитав агент, а запис бере день, який
// назвав сам LinkedIn (warmup/linkedin-time.mjs). 22.12 агент дочитав у другому акаунті старі
// розмови, і звіт показав 131 людину за день, коли писали 44. День невідомий: не рахуємо, а
// віддаємо окремим числом (undated).
//
// Чистий модуль: без мережі й бази. Імен лідів і тексту переписки в записах немає.

import { readLinkedinLabel, withLinkedinTimes, zoneDay } from "../warmup/linkedin-time.mjs";
import { isServiceCard } from "../warmup/inbox.mjs";
import { ESP_BULK, NO_LEADGEN, periodReport } from "./team-report.mjs";
import { dayOf } from "./work-log.mjs";

/** Одне читання розмови: рядки, які агент зберіг разом. */
const SAME_READ_MS = 10 * 60_000;
/** Стільки статусів однієї людини за хвилину ставить лише перенесення бази (08.12: понад 900). */
const IMPORT_PER_MINUTE = 20;

const shift = (day, days) => new Date(Date.parse(`${day}T12:00:00Z`) + days * 86400000).toISOString().slice(0, 10);
const plural = (count, one, few, many) => (count % 10 === 1 && count % 100 !== 11 ? one : count % 10 >= 2 && count % 10 <= 4 && (count % 100 < 12 || count % 100 > 14) ? few : many);
const shortDay = (day) => `${day.slice(8, 10)}.${day.slice(5, 7)}`;

/**
 * Повідомлення LinkedIn із днем, який назвав LinkedIn. Повертає події для periodReport (sentAt:
 * справжній час або полудень того дня) і ті, чий день лишився невідомим.
 *
 * Годинник чи порожній підпис бере день від сусіда вище. Цьому віримо, коли обох прочитано разом
 * або день той самий, що й день читання; інакше між читаннями могла минути доба.
 */
export function datedEvents(events) {
  const threads = new Map();
  for (const event of events) {
    const meta = event.meta || {};
    if (!meta.threadKey || !["message.in", "message.out"].includes(event.type) || isServiceCard(meta.body, meta.participant)) continue;
    const key = `${event.account_id}|${meta.threadKey}`;
    (threads.get(key) || threads.set(key, []).get(key)).push(event);
  }
  const dated = [];
  const undated = [];
  for (const list of threads.values()) {
    // Той самий порядок, що й на екрані розмови (warmup/inbox.mjs, threadOrder).
    list.sort((left, right) => String(left.created_at).localeCompare(String(right.created_at)) || (left.meta.position ?? 0) - (right.meta.position ?? 0));
    let named = null; // коли прочитано повідомлення, яке назвало день
    withLinkedinTimes(list.map((event) => ({ ...event.meta, storedAt: event.created_at }))).forEach((message, index) => {
      const event = list[index];
      const read = Date.parse(event.created_at);
      const label = readLinkedinLabel(message.sentAtRaw, read);
      const own = Boolean(message.sentAtGiven || label?.day || label?.at);
      if (own) named = read;
      const sure = message.linkedinDay && (own || (named !== null && (Math.abs(read - named) < SAME_READ_MS || message.linkedinDay === zoneDay(read))));
      if (!sure) { undated.push(event); return; }
      const at = message.linkedinAt || `${message.linkedinDay}T10:00:00.000Z`;
      dated.push({ ...event, meta: { ...event.meta, sentAt: at, sentAtIso: true } });
    });
  }
  return { dated, undated };
}

/**
 * Записи днів за [from, to]: один на людину й день, коли вона комусь написала. Самі лише чужі
 * відповіді (вихідний, а люди пишуть) роботою дня не є.
 * Акаунт без лідгена і розсилки ESP людиною не є, тож записів не дають.
 */
export function dayRecords(facts, { from, to, now = new Date() }) {
  const { dated, undated } = datedEvents(facts.events || []);
  const records = [];
  for (let day = from; day <= to; day = shift(day, 1)) {
    const report = periodReport({ ...facts, events: dated, calls: [], qualified: [] }, { from: day, to: day, now });
    for (const row of report.rows) {
      if (!row.key || row.key === NO_LEADGEN || row.key === ESP_BULK || !row.written) continue;
      records.push({
        key: `day:${row.key}:${day}`, kind: "day", person: row.key, day, written: row.written, replied: row.replied,
        title: `Лідген, ${shortDay(day)}: ${row.written} ${plural(row.written, "розмова", "розмови", "розмов")}, ${row.replied} ${plural(row.replied, "відповідь", "відповіді", "відповідей")}`,
        body: `Кому писали за день: LinkedIn ${row.writtenLinkedin}, пошта ${row.writtenEmail}. Скільки людей написали нам: ${row.replied}.`
      });
    }
  }
  const lost = undated.filter((event) => event.type === "message.out" && dayOf(event.created_at) >= from && dayOf(event.created_at) <= to);
  return { records, undated: new Set(lost.map((event) => `${event.account_id}|${event.meta.threadKey}`)).size };
}

// Крок назад означає, що результату не було: статус поставили помилково. Крок уперед чи відмова
// після дзвінка результату не скасовують. Рахується лише крок прямо зі статусу результату: коли лід
// замовк, а потім відписав, «Відповів» ставить сама система (pings.mjs, repliedStatusDue).
const CANCELS = {
  qualified: new Set(["new", "in_progress", "responded", "not_icp"]),
  booked_call: new Set(["new", "in_progress", "responded", "qualified"])
};
const RESULT = { qualified: "Кваліфікований лід", booked_call: "Дзвінок призначено", deal: "Угоду створено" };

/** Рядки історії, поставлені перенесенням бази, а не людиною: надто багато за одну хвилину. */
function importedRows(history) {
  const minutes = new Map();
  for (const row of history) {
    const key = `${row.changed_by}|${String(row.changed_at).slice(0, 16)}`;
    (minutes.get(key) || minutes.set(key, []).get(key)).push(row);
  }
  return new Set([...minutes.values()].filter((rows) => rows.length > IMPORT_PER_MINUTE).flat());
}

/**
 * Записи результатів від `since`: кваліфікований лід, дзвінок, угода. По одному на людину CRM чи
 * угоду; автор той, хто поставив статус (для угоди її власник).
 * history: повна історія статусів цих людей; companies: Map id контакту → компанія.
 */
export function resultRecords({ history = [], deals = [], companies = new Map(), people = new Map(), contactUrl = (id) => id }, { since, to }) {
  const imported = importedRows(history);
  const records = [];
  const skipped = { imported: 0, noAuthor: 0 };
  const push = (kind, id, contactId, at, author) => {
    const day = dayOf(at);
    if (day < since || day > to) return;
    const person = people.get(author);
    if (!person) { skipped.noAuthor += 1; return; }
    const company = String(companies.get(contactId) || "").trim();
    records.push({ key: `${kind}:${id}`, kind, person, day, title: `${RESULT[kind]}: ${company || "компанію в CRM не вказано"}`, body: contactId ? `Картка в CRM: ${contactUrl(contactId)}` : "У CRM до угоди не додано людину." });
  };
  const byContact = new Map();
  for (const row of [...history].sort((left, right) => String(left.changed_at).localeCompare(String(right.changed_at)))) {
    (byContact.get(row.contact_id) || byContact.set(row.contact_id, []).get(row.contact_id)).push(row);
  }
  for (const [contactId, rows] of byContact) {
    for (const kind of Object.keys(CANCELS)) {
      let set = null;
      let before = "";
      for (const row of rows) {
        if (row.new_status === kind) set ||= row;
        else if (before in CANCELS && CANCELS[kind].has(row.new_status)) set = null;
        before = row.new_status;
      }
      if (!set) continue;
      if (imported.has(set)) { if (dayOf(set.changed_at) >= since && dayOf(set.changed_at) <= to) skipped.imported += 1; continue; }
      push(kind, contactId, contactId, set.changed_at, set.changed_by);
    }
  }
  // CRM буває створює ту саму угоду двічі за дві секунди: одна людина й один день, одна угода.
  const taken = new Set();
  for (const deal of [...deals].sort((left, right) => String(left.created_at).localeCompare(String(right.created_at)))) {
    const same = `${deal.contactId}|${dayOf(deal.created_at)}`;
    if (deal.contactId && taken.has(same)) continue;
    taken.add(same);
    push("deal", deal.id, deal.contactId || null, deal.created_at, deal.owner_id);
  }
  return { records, skipped };
}
