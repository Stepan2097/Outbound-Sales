import { anty, crm } from "./db.mjs";
import { linkedinSlug } from "./outreach.mjs";
import { ACCEPTED_STATUS, isRequestLine } from "./invites.mjs";
import { latestThreadList, listThreads, readAllRows, touchThreadList } from "./inbox.mjs";
import { cleanReply, firstThreadKey, repliesOf } from "./outbox.mjs";

/**
 * The first message to somebody who accepted.
 *
 * This is the gap the whole product exists to close. Until now the warm-up sent
 * bare invitations and stopped: a person who accepted became `accepted` — "go
 * write to them" — and nobody did, because writing meant opening a contact card,
 * pressing «Згенерувати», copying the text and opening LinkedIn by hand, one
 * person at a time.
 *
 * Now the model writes it, the Home screen shows it under the person, and one
 * press puts it in the account's queue (`outbox.mjs`, kind `first`), which the
 * account sends in its own next session from the person's profile. A person
 * approves every first message: what goes out under somebody's name to a
 * stranger is not something the model decides alone.
 *
 * Who is waiting for one: an `accepted` row (accepted and silent — `connected`
 * already means they wrote) that has no first message sent or waiting, was not
 * put aside («Пропустити»), and with whom the account has no stored conversation
 * at all — somebody already talking does not need an opening line.
 *
 * Drafts and put-asides are `wl_events` rows, never rewritten, newest first.
 */

export const FIRST_DRAFT = "first.draft";
export const FIRST_DISMISSED = "first.dismissed";
export const FIRST_TYPES = [FIRST_DRAFT, FIRST_DISMISSED];

/** A draft is somebody's private words to a stranger; the audit log does not list it. */
export const FIRST_AUDIT_HIDDEN = [FIRST_DRAFT];

/** How many people the Home screen lists at once. More is a backlog, said as a number. */
export const TO_WRITE_LIMIT = 30;

/** What a first message may be: the LinkedIn channel's own rule for it is 40–90 words. */
export const FIRST_LIMIT = 1200;

const ROW_COLUMNS = "id,account_id,crm_contact_id,person_name,person_company,person_position,person_linkedin,person_country,status,created_at";

/** Accepted and silent, on these accounts (or every account), newest invitation first. */
export async function acceptedRows(accountIds = null) {
  let query = anty.from("wl_outreach").select(ROW_COLUMNS).eq("status", ACCEPTED_STATUS);
  if (accountIds) {
    if (!accountIds.length) return [];
    query = query.in("account_id", accountIds);
  }
  return query.order("created_at", { ascending: false }).limit(2000).rows();
}

/** The newest draft for each of these rows, and which were put aside. */
export async function firstMarks(outreachIds) {
  const drafts = new Map();
  const dismissed = new Set();
  if (!outreachIds.length) return { drafts, dismissed };
  const rows = await anty.from("wl_events").select("account_id,type,meta,created_at")
    .in("type", FIRST_TYPES).in("meta->>outreachId", outreachIds)
    .order("created_at", { ascending: false }).limit(4000).rows();
  for (const row of rows) {
    const id = String(row.meta?.outreachId ?? "");
    if (!id) continue;
    if (row.type === FIRST_DISMISSED) dismissed.add(id);
    else if (!drafts.has(id)) {
      drafts.set(id, {
        text: String(row.meta?.text ?? ""),
        productId: row.meta?.productId ?? null,
        productName: row.meta?.productName ?? null,
        language: row.meta?.language ?? null,
        model: row.meta?.model ?? null,
        frame: row.meta?.frame ?? null,
        generatedAt: row.created_at
      });
    }
  }
  return { drafts, dismissed };
}

/**
 * The people each account already has a conversation with, as `account|slug`.
 * Somebody who wrote, or whom we wrote to by hand in LinkedIn, is talking
 * already; an opening line to them would read as a bot that did not look.
 *
 * З розмов скриньки, усіх (таск 18778c2c): раніше це було одне читання тисячі найновіших
 * повідомлень, і розмови старші за них зникали зі списку.
 */
export async function talkingTo(accountIds, threads = null) {
  const seen = new Set();
  if (!accountIds.length) return seen;
  const mine = new Set(accountIds);
  for (const thread of threads ?? await listThreads()) {
    if (!mine.has(thread.accountId)) continue;
    const slug = linkedinSlug(thread.participant?.slug);
    if (slug) seen.add(`${thread.accountId}|${slug}`);
  }
  return seen;
}

/**
 * Що вже сказано в розмовах: за контактом CRM (з будь-якого нашого акаунта) і за
 * `акаунт|slug` для розмов без контакту. `ours`: у розмові є наше повідомлення,
 * `theirs`: людина писала.
 */
export function conversationSides(threads) {
  const byContact = new Map();
  const bySlug = new Map();
  const note = (map, key, thread) => {
    const held = map.get(key) || map.set(key, { ours: false, theirs: false }).get(key);
    if (thread.outCount > 0) held.ours = true;
    if (thread.inCount > 0) held.theirs = true;
  };
  for (const thread of threads) {
    if (thread.crmContactId) note(byContact, String(thread.crmContactId), thread);
    const slug = linkedinSlug(thread.participant?.slug);
    if (slug) note(bySlug, `${thread.accountId}|${slug}`, thread);
  }
  return { byContact, bySlug };
}

/** Скільки контактів питаємо в CRM одним запитом і скільки таких запитів ідуть поруч. */
const CRM_SIDES_BATCH = 50;
const CRM_SIDES_WAVE = 6;

/**
 * Те саме з історії контакту в CRM: чи є там наше повідомлення LinkedIn і чи писала людина.
 * Рядок «Запит на контакт надіслано» теж лежить там вихідним записом LinkedIn, але його
 * пише сам інструмент, і повідомленням він не є (`isRequestLine`). CRM не відповіла:
 * про цих людей знаємо лише те, що є в розмовах.
 *
 * Запити йдуть поруч, хвилями. `answered`: сюди лягають контакти, про яких CRM відповіла.
 */
export async function crmSides(contactIds, { answered = null } = {}) {
  const sides = new Map();
  const ids = [...new Set(contactIds.filter(Boolean).map(String))];
  const batches = [];
  for (let at = 0; at < ids.length; at += CRM_SIDES_BATCH) batches.push(ids.slice(at, at + CRM_SIDES_BATCH));
  for (let at = 0; at < batches.length; at += CRM_SIDES_WAVE) {
    await Promise.all(batches.slice(at, at + CRM_SIDES_WAVE).map(async (batch) => {
      try {
        const rows = await readAllRows(() => crm.from("activities").select("id,contact_id,direction,content")
          .eq("type", "linkedin").in("contact_id", batch).order("id"));
        for (const row of rows) {
          const key = String(row.contact_id);
          const held = sides.get(key) || sides.set(key, { ours: false, theirs: false }).get(key);
          if (row.direction === "incoming") held.theirs = true;
          else if (!isRequestLine(row.content)) held.ours = true;
        }
        if (answered) for (const id of batch) answered.add(id);
      } catch (error) {
        console.error(`[first] CRM history: ${error.message}`);
      }
    }));
  }
  return sides;
}

/*
 * Розбір контактів (правка судді 04.12): наступна картка не має чекати, доки сервер перечитає
 * всі розмови скриньки й історію CRM. Рішення продавця це запис, а запис скидає кеш відповідей
 * (state/answer-cache.mjs), хоча самих повідомлень він не міняє. Тому для розбору розмови й
 * історія беруться окремо від того кешу. Розмови: останній список, який сервер уже склав для
 * будь-якого екрана. Відоме віддається одразу; старше за хвилину оновлюється за спиною, і картка
 * на це не чекає. Чекає вона лише на історію людей, про яких ще не питали (нові прийняті
 * запрошення), тож час картки не росте разом з числом прийнятих.
 */
const TRIAGE_FRESH_MS = 60_000;
const TRIAGE_KEPT_MS = 10 * 60_000;
const KEPT_SIDES_MAX = 20_000;
let threadsRefreshing = false;
let sidesRefreshing = false;
const keptSides = new Map();
// Тести міняють дані без запису: там нічого не тримаємо (як і кеш відповідей).
const keeping = () => !process.env.NODE_TEST_CONTEXT || Boolean(process.env.ANSWER_CACHE_IN_TESTS);

/** Для тестів: забути те, що тримається для розбору. */
export function forgetTriageKept() {
  const latest = latestThreadList();
  if (latest) latest.at = 0;
  threadsRefreshing = false;
  sidesRefreshing = false;
  keptSides.clear();
}

/** Для тестів: зробити все, що тримається для розбору, старшим на `ms`. */
export function ageTriageKept(ms) {
  const latest = latestThreadList();
  if (latest) latest.at -= ms;
  for (const kept of keptSides.values()) kept.at -= ms;
}

/** Розмови скриньки для розбору контактів. */
export async function threadsForTriage() {
  if (!keeping()) return listThreads();
  const latest = latestThreadList();
  const age = latest ? Date.now() - latest.at : Infinity;
  if (latest && age < TRIAGE_KEPT_MS) {
    if (age >= TRIAGE_FRESH_MS && !threadsRefreshing) {
      threadsRefreshing = true;
      touchThreadList().catch(() => {}).finally(() => { threadsRefreshing = false; });
    }
    return latest.value;
  }
  await touchThreadList();
  return latestThreadList()?.value ?? [];
}

/** Історія контактів у CRM для розбору контактів. */
export async function sidesForTriage(contactIds) {
  if (!keeping()) return crmSides(contactIds);
  const now = Date.now();
  const sides = new Map();
  const unknown = [];
  const aged = [];
  for (const id of new Set(contactIds.filter(Boolean).map(String))) {
    const kept = keptSides.get(id);
    if (!kept || now - kept.at >= TRIAGE_KEPT_MS) { unknown.push(id); continue; }
    if (kept.side) sides.set(id, kept.side);
    if (now - kept.at >= TRIAGE_FRESH_MS) aged.push(id);
  }
  const learn = async (asked) => {
    const answered = new Set();
    const fresh = await crmSides(asked, { answered });
    if (keptSides.size > KEPT_SIDES_MAX) keptSides.clear();
    for (const id of answered) keptSides.set(id, { at: Date.now(), side: fresh.get(id) || null });
    return fresh;
  };
  if (aged.length && !sidesRefreshing) {
    sidesRefreshing = true;
    learn(aged).catch(() => {}).finally(() => { sidesRefreshing = false; });
  }
  if (unknown.length) for (const [id, side] of await learn(unknown)) sides.set(id, side);
  return sides;
}

/** The first messages already asked of each account, by outreach id: the newest one decides. */
async function queuedFirsts(accountIds) {
  const found = new Map();
  for (const accountId of accountIds) {
    for (const reply of await repliesOf(accountId)) {
      if (reply.kind !== "first" || !reply.outreachId || reply.state === "cancelled") continue;
      const held = found.get(reply.outreachId);
      if (!held || String(reply.queuedAt) > String(held.queuedAt)) found.set(reply.outreachId, reply);
    }
  }
  return found;
}

/** A row as the screen shows it: who, where from, through which account. */
export function personOf(row) {
  return {
    outreachId: String(row.id),
    accountId: row.account_id,
    crmContactId: row.crm_contact_id ? String(row.crm_contact_id) : null,
    name: row.person_name || "",
    company: row.person_company || "",
    position: row.person_position || "",
    country: row.person_country || "",
    linkedin: row.person_linkedin || "",
    invitedAt: row.created_at
  };
}

/**
 * Who is waiting for a first message, and where each one stands.
 *
 * `toWrite` — accepted, silent, nothing sent: each with its draft (or `null`,
 * not written yet) and, when one is queued or did not go, that reply. People
 * whose first message went out leave the list; they are counted in `written`.
 *
 * «Написали» й «відповіли» рахуються з того, що агент прочитав у скриньках, і з історії
 * контакту в CRM (таск 18778c2c), а не лише з черги цього інструмента: через чергу йде мала
 * частка повідомлень, і екран показував «написали 1» про людей, з якими вже розмовляють.
 * Людина, з якою говорить інший наш акаунт, теж уже отримала повідомлення: другий «перший
 * лист» їй не потрібен.
 *
 * `threads`: розмови скриньки, якщо їх уже читають (Головна читає їх сама; можна дати й обіцянку).
 * `relaxed`: розбір контактів, якому вистачає розмов і історії CRM з невеликим відставанням.
 */
export async function firstMessageBoard(accountIds, { limit = TO_WRITE_LIMIT, threads = null, relaxed = false } = {}) {
  const rows = await acceptedRows(accountIds);
  const ids = [...new Set(rows.map((row) => row.account_id))];
  const [{ drafts, dismissed }, held, queued, history] = await Promise.all([
    firstMarks(rows.map((row) => String(row.id))),
    threads ?? (relaxed ? threadsForTriage() : listThreads()),
    queuedFirsts(accountIds ?? ids),
    (relaxed ? sidesForTriage : crmSides)(rows.map((row) => row.crm_contact_id))
  ]);
  const said = conversationSides(held);

  const waiting = [];
  let written = 0;
  let replied = 0;
  for (const row of rows) {
    const id = String(row.id);
    const reply = queued.get(id) ?? null;
    const slug = linkedinSlug(row.person_linkedin);
    const sides = [
      row.crm_contact_id ? said.byContact.get(String(row.crm_contact_id)) : null,
      slug ? said.bySlug.get(`${row.account_id}|${slug}`) : null,
      row.crm_contact_id ? history.get(String(row.crm_contact_id)) : null
    ].filter(Boolean);
    const theirs = sides.some((side) => side.theirs);
    if (theirs) replied += 1;
    if (reply?.state === "sent" || sides.some((side) => side.ours)) { written += 1; continue; }
    if (dismissed.has(id)) continue;
    // Людина написала першою: це відповідь у «До роботи», а не привід для вступного листа.
    if (!reply && theirs) continue;
    waiting.push({ ...personOf(row), draft: drafts.get(id) ?? null, reply });
  }
  // Sent firsts on rows that have since become `connected` (they answered) are
  // counted too: that is the message that worked.
  for (const reply of queued.values()) {
    if (reply.state === "sent" && !rows.some((row) => String(row.id) === reply.outreachId)) written += 1;
  }
  return { toWrite: waiting.slice(0, limit), total: waiting.length, written, replied };
}

/** One accepted row of this workspace, or null — anything else is not somebody to write a first message to. */
export async function acceptedRow(outreachId) {
  const row = await anty.from("wl_outreach").select(ROW_COLUMNS).eq("id", String(outreachId)).maybeSingle();
  return row && row.status === ACCEPTED_STATUS ? row : null;
}

export async function saveDraft(row, draft) {
  const text = cleanReply(draft.text);
  await anty.from("wl_events").insert({
    account_id: row.account_id,
    level: "info",
    type: FIRST_DRAFT,
    message: "First message drafted",
    meta: {
      outreachId: String(row.id), text,
      productId: draft.productId ?? null, productName: draft.productName ?? null,
      language: draft.language ?? null, model: draft.model ?? null,
      ...(draft.frame ? { frame: draft.frame } : {})
    }
  }).rows();
  return { text, productId: draft.productId ?? null, productName: draft.productName ?? null,
    language: draft.language ?? null, model: draft.model ?? null, frame: draft.frame ?? null, generatedAt: new Date().toISOString() };
}

export async function dismissFirst(row) {
  await anty.from("wl_events").insert({
    account_id: row.account_id, level: "info", type: FIRST_DISMISSED,
    message: `First message put aside — ${row.person_name || "a contact"}`,
    meta: { outreachId: String(row.id) }
  }).rows();
}

export { firstThreadKey };
