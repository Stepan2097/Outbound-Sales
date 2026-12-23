// Один стоп на всі канали (таск 37e029cb): людині, що відмовилась, не наш клієнт або вже має
// призначений дзвінок, не пропонуємо писати в «Нових», не ставимо запит у друзі й не шлемо лист.
//
// Стоп це статус контакту в CRM (`contacts.lead_status`), копії тут немає: зняли статус, людина знову
// доступна. Людина буває в CRM двічі, а лист іде на адресу, тож її впізнаємо за контактом, за будь-якою
// її адресою і за профілем LinkedIn. Статуси не прочитались: `statusOf` кидає помилку, і ніхто з
// тих, хто питає, не має права сприйняти це за «стопу немає».

import { contactEmails } from "../contacts/enrich-crm.mjs";
import { crm } from "../warmup/db.mjs";
import { linkedinSlug } from "../warmup/outreach.mjs";
import { tableWrites } from "../warmup/rest.mjs";

const WHY = {
  not_interested: "людина відмовилась: у CRM статус «Не актуально». Якщо вона повернулась, спершу змініть статус.",
  not_icp: "це не наш клієнт: у CRM статус «Не ICP». Якщо це помилка, спершу змініть статус.",
  booked_call: "з людиною вже призначено дзвінок: у CRM статус «Дзвінок». Якщо дзвінка не буде, спершу змініть статус."
};
export const STOP_STATUSES = Object.keys(WHY);

/** Причина для людини: «не надсилаємо, бо…»; статус без стопу дає null. */
export function stopText(status) {
  return WHY[status] ? `не надсилаємо, бо ${WHY[status]}` : null;
}

export const STOP_UNREAD = "не надсилаємо зараз, бо статус людини в CRM не прочитався.";

const PAGE = 1000;
/** Скільки прочитані стопи вважаємо свіжими. Зміна статусу з Outbound скидає їх одразу. */
const FRESH_MS = 10_000;

/** Профіль людини. Сторінка компанії не рахується: інакше стоп одного зупиняв би всіх його колег. */
const personSlug = (link) => {
  const slug = linkedinSlug(link);
  return slug.includes(":") ? "" : slug;
};

async function readStops() {
  if (!crm.configured()) throw new Error("CRM не підключено");
  const byId = new Map();
  const byEmail = new Map();
  const bySlug = new Map();
  let after = "";
  for (;;) {
    let query = crm.from("contacts").select("id,email,linkedin,lead_status,emails:custom_fields->emails,person:custom_fields->>linkedin_person").in("lead_status", STOP_STATUSES);
    if (after) query = query.gt("id", after);
    const rows = await query.order("id").limit(PAGE).rows();
    for (const row of rows) {
      if (!stopText(row.lead_status)) continue;
      byId.set(String(row.id), row.lead_status);
      for (const { address } of contactEmails({ email: row.email, custom_fields: { emails: row.emails } })) byEmail.set(address, row.lead_status);
      for (const slug of [personSlug(row.linkedin), personSlug(row.person)]) if (slug) bySlug.set(slug, row.lead_status);
    }
    if (rows.length < PAGE) break;
    after = rows.at(-1).id;
  }
  /** Статус стопу цієї людини або null. */
  return ({ id = "", email = "", linkedin = "" }) => byId.get(String(id || ""))
    || byEmail.get(String(email || "").trim().toLowerCase()) || bySlug.get(personSlug(linkedin)) || null;
}

let held = null;

/**
 * Хто зараз під стопом: `(людина) => статус | null`. Кидає помилку, коли CRM не прочиталась; невдале
 * читання теж тримається ці секунди, щоб тисяча людей у кампанії не стукала в CRM тисячу разів.
 */
export async function stops({ maxAgeMs = FRESH_MS } = {}) {
  const writes = tableWrites("contacts");
  if (!held || held.writes !== writes || Date.now() - held.at >= maxAgeMs) {
    held = { at: Date.now(), writes, read: readStops() };
    held.read.catch(() => {});
  }
  return held.read;
}

/** Для тестів: наступне питання читає CRM. */
export function forgetStops() {
  held = null;
}

/** Чому цій людині не пишемо, реченням, або null. Не прочиталось: теж причина не писати. */
export async function stopFor(person, options) {
  try {
    return stopText((await stops(options))(person));
  } catch (error) {
    console.error(`[stops] статуси CRM не прочитались: ${error.message}`);
    return STOP_UNREAD;
  }
}
