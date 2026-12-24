/**
 * Черга пошуків профілю Facebook (власник 01.12: «при збагаченні ти ще шукав і фейсбук акаунти,
 * відштовхуючись від їх лінкедин акаунту»). Сервер сам у Facebook не ходить: пошук ставиться в чергу,
 * агент (поруч із Anty) бере його, відкриває один із наших Facebook-профілів, дивиться пошук людей
 * і повертає кандидатів; зводить їх із LinkedIn сервер (social/facebook-match.mjs).
 *
 * Тут лише черга й стан, без мережі: { items: [...] }, новіші першими, не більше LIMIT.
 */
import { facebookNick, linkedinSlug } from "./facebook-match.mjs";

const LIMIT = 300;
export const REUSE_MS = 7 * 24 * 60 * 60 * 1000;
export const STALE_RUNNING_MS = 15 * 60 * 1000;
export const MAX_ATTEMPTS = 2;

export function emptyLookups() {
  return { items: [] };
}

export function normalizeLookups(saved) {
  const items = Array.isArray(saved?.items) ? saved.items.filter((row) => row && typeof row.id === "string" && typeof row.contactId === "string") : [];
  return { items: items.slice(0, LIMIT) };
}

const clean = (value) => String(value ?? "").replace(/\s+/g, " ").trim();

/** Що відомо про людину з CRM (і з LinkedIn, якщо вже читали): вхід пошуку й зведення. */
export function personFromContact(contact = {}) {
  const fields = contact.custom_fields && typeof contact.custom_fields === "object" && !Array.isArray(contact.custom_fields) ? contact.custom_fields : {};
  const company = clean(contact.company);
  return {
    name: clean(contact.name),
    linkedin: clean(contact.linkedin),
    slug: linkedinSlug(contact.linkedin),
    company,
    position: clean(contact.position),
    country: clean(contact.country),
    city: clean(fields.city || fields.location || ""),
    employers: company ? [company] : [],
    schools: [],
    headline: [clean(contact.position), company].filter(Boolean).join(" · ")
  };
}

/** Facebook, який у CRM уже записаний: не шукаємо те, що знаємо. */
export function knownFacebook(contact = {}) {
  const fields = contact.custom_fields && typeof contact.custom_fields === "object" && !Array.isArray(contact.custom_fields) ? contact.custom_fields : {};
  const url = clean(fields.facebook || contact.facebook || "");
  return /facebook\.com\//i.test(url) ? url : "";
}

// ── За пошук платимо раз (таск e5796674) ───────────────────────────────────
// Кожен платний запуск лишає слід у `item.runs[крок]` і на диску: `{ at }` перед запуском, `{ at, id }`, щойно
// Apify назвав номер, `ended`, коли запуск скінчився без результату. Слід із номером: повтор читає оплачене.
// Слід без номера: чи списано гроші, невідомо, тож сам пошук не повторюється, вирішує людина.

const PAY_AGAIN = "Сам не повторюється; «Спробувати ще раз» запустить новий платний пошук.";
const UNKNOWN = `Пошук урвався під час запуску: чи його оплачено, невідомо. ${PAY_AGAIN}`;
const endedText = (status) => `Платний запуск скінчився без результату (${status}). ${PAY_AGAIN}`;
const heldError = (message, code) => Object.assign(new Error(message), { code });

/** Відмова, за якої Apify запуску не починав: код 4xx (крім 408) або до адреси не дійшли. */
function neverStarted(error) {
  return /returned HTTP 4(?!08)\d\d/.test(error?.message || "") || ["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN"].includes(error?.cause?.code);
}

/**
 * Один платний крок пошуку. `run(note)` запускає актор і кличе `note.starting()` перед запуском та
 * `note.started(id)` після; `read(id)` безплатно читає вже запущений: `{ rows }` або `{ ended: статус }`;
 * `save()` пише стан на диск.
 */
export async function payOnce(item, step, { run, read, save }) {
  const runs = item.runs ||= {};
  const paid = async () => {
    const answer = await read(runs[step].id).catch((error) => {
      throw heldError(`Пошук оплачено, але результат не прочитався (${clean(error?.message).slice(0, 100)}). Повтор візьме його без нової оплати.`, "paid_unread");
    });
    if (!answer.ended) return answer.rows;
    runs[step].ended = answer.ended;
    throw heldError(endedText(answer.ended), "paid_ended");
  };
  if (runs[step]) {
    if (!runs[step].id) throw heldError(UNKNOWN, "paid_unknown");
    if (runs[step].ended) throw heldError(endedText(runs[step].ended), "paid_ended");
    return paid();
  }
  try {
    return await run({
      async starting() {
        runs[step] = { at: new Date().toISOString() };
        // Слід не записався: запуску не буде, платити ще ні за що.
        try { await save(); } catch (error) { delete runs[step]; throw error; }
      },
      async started(id) {
        if (!id) return;
        runs[step].id = id;
        await save().catch((error) => console.warn(`[facebook] номер запуску не записано: ${error.message}`));
      }
    });
  } catch (error) {
    if (!runs[step]) throw error;
    if (runs[step].id) return paid();
    if (!neverStarted(error)) throw heldError(UNKNOWN, "paid_unknown");
    delete runs[step];
    throw error;
  }
}

/** Пошуки, що впали до 24.12, сліду не мають: через Apify вони могли бути оплачені. */
const oldPaid = (row) => !row.runs && row.profile === "apify" && !/^(Apify не налаштовано|Немає імені)/.test(row.error || "");

/** Пошук, що впав: `held` (сам не повторюється), `paid` (повтор візьме оплачене) або null (звичайний повтор). */
export function failedState(row) {
  if (row?.state !== "failed") return null;
  const search = row.runs?.search;
  if (search ? !search.id || search.ended : oldPaid(row)) return "held";
  return search ? "paid" : null;
}

const settled = (run) => Boolean(run?.id && !run.ended);

/** Людина просить повторити непрочитане: забути кроки без результату, а оплачені й прочитані лишити. */
function forgetUnread(runs) {
  for (const step of Object.keys(runs)) {
    if (settled(runs[step]) || (step === "pages" && settled(runs["pages-2"]))) continue;
    delete runs[step];
  }
}

/**
 * Поставити пошук. Той самий контакт повторно не ставимо: активний (у черзі чи в роботі) віддається як є,
 * свіжий готовий (до тижня) теж, якщо не `force`.
 */
export function queueLookup(store, { contactId, person, by = "", force = false }, now = new Date()) {
  const id = clean(contactId);
  const existing = store.items.find((row) => row.contactId === id && (row.state === "queued" || row.state === "running"));
  if (existing) return { item: existing, reused: true };
  // Готовий результат з наших акаунтів Facebook в Anty (до 10.12) не береться: 09.12 ці акаунти Facebook
  // заблокував, а їхні «збігів нема» не перевірені. Свіжий лише той, що шукав Apify (таск c25283f7).
  const fresh = store.items.find((row) => row.contactId === id && row.state === "done" && row.result?.searched?.via === "apify" && now - new Date(row.finishedAt) < REUSE_MS);
  if (fresh && !force) return { item: fresh, reused: true };
  // Останній пошук упав після оплати: оплачене беремо і на вимогу людини, а непевне повторює лише вона.
  const last = store.items.find((row) => row.contactId === id);
  const failed = failedState(last);
  if (failed === "held" && !force) return { item: last, reused: true };
  // Готовий, але неповний (`partial`): кнопка повторює лише те, що не прочиталось, решта вже оплачена.
  const again = Boolean(force && last?.runs && (failed === "held" || (last.state === "done" && last.partial)));
  if (again) forgetUnread(last.runs);
  if (again || failed === "paid") {
    Object.assign(last, { state: "queued", attempts: 0, claimedAt: null, finishedAt: null, error: "" });
    return { item: last, reused: false };
  }
  const item = {
    id: `fb_${now.getTime().toString(36)}${Math.random().toString(36).slice(2, 7)}`,
    contactId: id, state: "queued", by, person, attempts: 0,
    createdAt: now.toISOString(), claimedAt: null, finishedAt: null, profile: "", result: null, error: "", runs: {}
  };
  store.items.unshift(item);
  store.items.length = Math.min(store.items.length, LIMIT);
  return { item, reused: false };
}

/** Найстаріший пошук у черзі; завислий без відповіді — вдруге, а далі «агент не відповів». */
export function claimNext(store, now = new Date()) {
  for (const row of store.items) {
    if (row.state === "running" && now - new Date(row.claimedAt) > STALE_RUNNING_MS) {
      if (row.attempts >= MAX_ATTEMPTS) { row.state = "failed"; row.finishedAt = now.toISOString(); row.error = failedState(row) === "held" ? UNKNOWN : "Агент не повернув результат."; }
      else row.state = "queued";
    }
  }
  const item = [...store.items].reverse().find((row) => row.state === "queued");
  if (!item) return null;
  item.state = "running";
  item.attempts += 1;
  item.claimedAt = now.toISOString();
  return item;
}

export function findLookup(store, { id = "", contactId = "" } = {}) {
  if (id) return store.items.find((row) => row.id === id) || null;
  return store.items.find((row) => row.contactId === clean(contactId)) || null;
}

/** Агент закінчив: результат (після зведення) або причина, чому не вийшло. */
export function finishLookup(store, id, { result = null, error = "", profile = "" }, now = new Date()) {
  const item = findLookup(store, { id });
  if (!item) return null;
  item.finishedAt = now.toISOString();
  item.profile = profile || item.profile;
  if (error) { item.state = "failed"; item.error = clean(error).slice(0, 300); item.result = null; }
  else { item.state = "done"; item.error = ""; item.result = result; }
  return item;
}

/** Те, що бачить людина: без внутрішнього. */
export function lookupView(item) {
  if (!item) return null;
  const result = item.result;
  const found = result?.found || null;
  return {
    id: item.id, contactId: item.contactId, state: item.state, createdAt: item.createdAt, finishedAt: item.finishedAt,
    ...(item.error ? { error: item.error } : {}),
    ...(result ? {
      found: found ? { name: found.name, url: found.url, factors: found.factors || [], livesIn: found.livesIn || "", works: found.works || [] } : null,
      ambiguous: Boolean(result.ambiguous),
      possible: (result.possible || []).map((row) => ({ name: row.name, url: row.url, why: row.why, factors: row.factors || [] })),
      searched: result.searched || null,
      note: result.note || ""
    } : {})
  };
}

export { facebookNick };

/**
 * Профілі Anty, з яких агенту можна шукати у Facebook (власник 08.12: «fb 1», «fb 2»), а не всі
 * Facebook-профілі команди: серед них рекламні акаунти колег. `list` — назви чи id через кому.
 */
// 09.12 третій — «Fb3 gulajpoleamis@gmail.com stelemind» (за id: назва довга й може мінятись).
export const FACEBOOK_SEARCH_PROFILES = "fb 1,fb 2,85733ab5-06de-4473-a78d-eeba52e23a61";
export function facebookSearchProfiles(rows, list = FACEBOOK_SEARCH_PROFILES) {
  const allowed = new Set(String(list || FACEBOOK_SEARCH_PROFILES).split(",").map((value) => value.trim().toLowerCase()).filter(Boolean));
  return rows.filter((row) => allowed.has(String(row.id).toLowerCase()) || allowed.has(String(row.name || "").trim().toLowerCase()));
}
