// «Сьогодні» і пінги в CRM (етап 1/6, таск 5f5343cb). Правила — triage/pings.mjs;
// тут — звідки береться стан діалогів (прогрів: треди, черга відправок, прийняті
// запити), як задачі CRM приводяться до нього (`reconcilePings`) і що бачить
// лідген на Головній (`todayList`, `todayItem`).
//
// Звірка йде сама кожні дві хвилини, одразу після відповіді ліда і після
// відправки з «Сьогодні». Звірка лише з'ясовує й вирівнює — нічого не надсилає.

import { accountLabel } from "../warmup/account-names.mjs";
import { anyCampaignOf, campaignSkippedUntil, campaignsByContact, leadCampaignById, leadCampaigns } from "./lead-campaigns.mjs";
import { anty, crm } from "../warmup/db.mjs";
import { cachedAnswer } from "../state/answer-cache.mjs";
import { listThreads, readThread, tieThread } from "../warmup/inbox.mjs";
import { adoptable } from "../warmup/people.mjs";
import { loadAccount } from "../warmup/store.mjs";
import { repliesOf, sameText } from "../warmup/outbox.mjs";
import { placeInQueue } from "../warmup/queue-place.mjs";
import { acceptedRows, firstMarks } from "../warmup/first-messages.mjs";
import { INVITE_ACCEPTED, isRequestLine } from "../warmup/invites.mjs";

import { acceptOpenDialogs, allRows, openDialogs, suggestOpenDialogs } from "./open-dialogs.mjs";
import { OUTREACH_ACTIONS, dayOf, workEntries } from "./work-log.mjs";
import { CLOSING, DEFAULT_EXIT, EXIT_REASONS, LEAD_STATUSES, NOT_RELEVANT_FOLDER, ORIGIN, statusPatch } from "./statuses.mjs";
import {
  DEFAULT_COLD_PING_STEPS, DEFAULT_PING_STEPS, LATER_DAYS, PING_QUEUE, REASONS, blockOf, compareItems, currentPingSteps, dayIn, desiredPing, isPingSteps, laterPing, manualDueDay, ownCampaignSteps, usePingSteps,
  REPLIED_STATUS, leadReplied, newContactsAllowed, planPingChanges, reasonOfKey, repliedStatusDue, stripMarks, taskDescription, taskMarks, taskReason, zonedIso,
  DEFAULT_CAPACITY, addCalendarDays, cleanCapacity, heldReply, levelPings, loadAhead, workday,
  ARCHIVE_CAUSES, ARCHIVE_SEARCH, PING_TTL_DAYS, archiveCause, archiveLine, archiveOf, pingFirstDueDay, replyKeyAt, withoutArchiveLine
} from "./pings.mjs";

const TASK_COLUMNS = "id,title,description,contact_id,owner_id,assigned_to,due_date,completed,status,task_type,queue,created_at,updated_at,ping_key,ping_superseded";
const CONTACT_COLUMNS = "id,name,position,company,owner_id,linkedin,country,lead_status,exit_reason";
/** Статус CRM «Не відповідає» — після останнього кроку кампанії й тиші (етап 3/6). */
export const NO_REPLY_STATUS = "no_response";
const STILL_TRYING = ["new", "in_progress"];
const CHUNK = 100;
/** Свіжий стан для списку: старіший за це — спершу звірка. */
const FRESH_MS = 60_000;
export const CRM_CONTACT_URL = (process.env.CRM_APP_URL || "https://advantage-crm.netlify.app").replace(/\/+$/, "");

// Хто веде який акаунт: { accountId: id користувача CRM }. Живе в стані робочого
// простору (server.mjs кладе сюди читання й запис); пінг діалогу акаунта — цьому
// лідгенові, без позначки — власникові контакту (рішення Марко 16.10).
let leadgenStore = { read: () => ({}), write: async () => {} };
export function setLeadgenStore(store) {
  if (store?.read && store?.write) leadgenStore = store;
}
const leadgenOf = (accountId) => (accountId && leadgenStore.read()[accountId]) || null;

// Мітка AI розмови з «Вхідних» (warmup/inbox-labels.mjs) — щоб картка могла запропонувати статус
// «Кваліфікований» (таск e06c67c1). Сам AI статусу не ставить.
let inboxLabelOf = () => null;
export function setInboxLabelReader(read) {
  if (typeof read === "function") inboxLabelOf = read;
}

// Чернетка з ChatGPT чи Claude (MCP create_draft, 02.12, таск 4d27919c): картка підставляє її в поле
// замість чернетки моделі; у черзі її немає, надсилає людина.
let replyDraftOf = () => null;
export function setReplyDraftReader(read) {
  if (typeof read === "function") replyDraftOf = read;
}

// Скільки нових контактів лідген бере, коли в нього є живі розмови (Марко 19.10:
// «правило не змінюємо, можемо лише додати в налаштуваннях опцію вручну … зняти
// обмеження, або дозволити обмежену кількість контактів»). { email: { mode, limit } }:
// "gate" — як завжди (лише коли відповідей і прострочених нуль), "limit" — до `limit`
// нових на день попри розмови, "open" — без обмеження. Ставить адміністратор.
let policyStore = { read: () => ({}), write: async () => {} };

/** Кроки нагадувань тим, хто мовчить (власник 20.10) — у стані робочого простору. */
let pingStepsStore = { read: () => null, write: async () => {} };
export function setPingStepsStore(store) {
  if (store?.read && store?.write) pingStepsStore = store;
  usePingSteps(pingStepsStore.read());
}
export function setNewContactPolicyStore(store) {
  if (store?.read && store?.write) policyStore = store;
}

// Денна ємність лідгена (таск cdfe0440): { email: пінгів на робочий день }. Немає запису —
// DEFAULT_CAPACITY. Звірка розкладає системні пінги так, щоб жоден день її не перевищив.
let capacityStore = { read: () => ({}), write: async () => {} };
export function setCapacityStore(store) {
  if (store?.read && store?.write) capacityStore = store;
}
const capacityOf = (email) => cleanCapacity(capacityStore.read()[String(email || "").toLowerCase()] ?? DEFAULT_CAPACITY);

// «Відповіді займають місце» (таск ac8b350a, варіант А): { email: true }. Вмикає адміністратор
// для лідгена після разового розбору його беклогу відповідей; без запису як раніше.
let replyHoldStore = { read: () => ({}), write: async () => {} };
export function setReplyHoldStore(store) {
  if (store?.read && store?.write) replyHoldStore = store;
}
const replyHoldOf = (email) => replyHoldStore.read()[String(email || "").toLowerCase()] === true;

// Архів пінгів (таск 225e173b): { on, since, by }. Перший перенос боргу в архів робить
// адміністратор зі списку; відтоді звірка сама прибирає пінги, чий строк життя минув.
let archiveStore = { read: () => ({}), write: async () => {} };
export function setPingArchiveStore(store) {
  if (store?.read && store?.write) archiveStore = store;
}
/** Більше за стільки пінгів за одну звірку сама система в архів не переносить: це вже пачка, її підтверджує людина. */
export const ARCHIVE_AUTO_MAX = 50;

/** «Не лід» (таск cdfe0440): статус CRM «Не ICP» і підстава — нотаткою в історії контакту. */
export const NOT_LEAD_BASES = [
  ["vendor", "Вендор"],
  ["recruiter", "Рекрутер"],
  ["job_seeker", "Шукає роботу"],
  ["system", "Системне повідомлення"],
  ["other", "Інше"]
];
/** Відповідь, що чекає довше за стільки днів, — бекліг: адміністратор розбирає його пачкою. */
export const BACKLOG_DAYS = 3;
export const NEW_CONTACT_MODES = ["gate", "limit", "open"];
export const NEW_CONTACT_LIMIT_MAX = 100;

/** Запис налаштування, очищений: невідоме — "gate", ліміт — ціле від 1 до 100. */
export function cleanNewContactPolicy(value) {
  const mode = NEW_CONTACT_MODES.includes(value?.mode) ? value.mode : "gate";
  const limit = Math.min(NEW_CONTACT_LIMIT_MAX, Math.max(1, Math.round(Number(value?.limit) || 5)));
  return mode === "limit" ? { mode, limit } : { mode };
}

/**
 * Рішення воріт за налаштуванням. Без живих розмов нові контакти відкриті завжди;
 * з ними — за режимом: "gate" закриває, "open" відкриває, "limit" відкриває, доки
 * сьогодні взято менше за ліміт.
 */
export function policyGate({ policy, replies = 0, overdue = 0, used = 0 }) {
  const rule = cleanNewContactPolicy(policy);
  const busy = replies > 0 || overdue > 0;
  const allowed = !busy || rule.mode === "open" || (rule.mode === "limit" && used < rule.limit);
  return { allowed, busy, mode: rule.mode, limit: rule.limit || null, used };
}

/** Скільки нових людей лідген узяв сьогодні з конвеєра: запит у друзі, перше повідомлення чи лист. */
export function newContactsUsedToday(entries, { email, now = new Date() }) {
  const day = dayOf(now);
  const people = new Set();
  for (const row of entries) {
    if (row.source !== "triage" || row.user !== email || !OUTREACH_ACTIONS.has(row.action) || dayOf(row.at) !== day) continue;
    people.add(row.contactId || row.email || `${row.at}`);
  }
  return people.size;
}


let lastGather = null;
let lastRunAt = 0;
let running = null;
let lastStats = null;
const drafts = new Map();

const chunks = (items, size = CHUNK) => Array.from({ length: Math.ceil(items.length / size) }, (_, index) => items.slice(index * size, (index + 1) * size));
const ms = (iso) => {
  const value = Date.parse(iso || "");
  return Number.isFinite(value) ? value : 0;
};

export function pingsConfigured() {
  return crm.configured() && anty.configured();
}

/* ── стан діалогів з прогріву ───────────────────────────────────────────── */

async function acceptedTimes(outreachIds) {
  const found = new Map();
  for (const ids of chunks(outreachIds, 150)) {
    const rows = await anty.from("wl_events").select("meta,created_at").eq("type", INVITE_ACCEPTED)
      .in("meta->>outreachId", ids).order("created_at", { ascending: false }).limit(2000).rows();
    for (const row of rows) {
      const id = String(row.meta?.outreachId || "");
      if (id && !found.has(id)) found.set(id, row.created_at);
    }
  }
  return found;
}

/** Що відомо про кожен контакт: його треди, наші повідомлення в черзі, прийнятий запит. */
export async function gatherDialogs() {
  const [threads, accepted] = await Promise.all([listThreads(), acceptedRows()]);
  const accountIds = [...new Set([...threads.map((thread) => thread.accountId), ...accepted.map((row) => row.account_id)].filter(Boolean))];
  const outreachIds = accepted.map((row) => String(row.id));
  const [replyLists, acceptedAt, marks, accountRows] = await Promise.all([
    Promise.all(accountIds.map(async (id) => repliesOf(id).catch(() => []))),
    acceptedTimes(outreachIds),
    firstMarks(outreachIds),
    accountIds.length ? anty.from("wl_accounts").select("*").in("id", accountIds).rows().catch(() => []) : []
  ]);
  const accounts = new Map(accountRows.map((row) => [row.id, accountLabel(row)]));

  const states = new Map();
  const stateOf = (contactId) => {
    if (!states.has(contactId)) states.set(contactId, { threads: [], pending: [], accepted: null });
    return states.get(contactId);
  };
  const threadContact = new Map();
  for (const thread of threads) {
    if (!thread.crmContactId) continue;
    stateOf(thread.crmContactId).threads.push(thread);
    threadContact.set(`${thread.accountId}|${thread.threadKey}`, thread.crmContactId);
  }
  const outreachContact = new Map();
  for (const row of accepted) {
    if (!row.crm_contact_id) continue;
    const contactId = String(row.crm_contact_id);
    outreachContact.set(String(row.id), contactId);
    stateOf(contactId).accepted = {
      outreachId: String(row.id), accountId: row.account_id,
      acceptedAt: acceptedAt.get(String(row.id)) || null, dismissed: marks.dismissed.has(String(row.id)),
      name: row.person_name || "", company: row.person_company || "", position: row.person_position || ""
    };
  }
  for (const replies of replyLists) {
    for (const reply of replies) {
      if (!["waiting", "sent"].includes(reply.state)) continue;
      const contactId = reply.kind === "first" ? outreachContact.get(String(reply.outreachId)) : threadContact.get(`${reply.accountId}|${reply.threadKey}`);
      if (!contactId) continue;
      const state = stateOf(contactId);
      // Надіслане, що вже видно в треді, — це повідомлення треду, а не черга.
      if (reply.state === "sent" && state.threads.some((thread) => (thread.trailingOutBodies || []).some((body) => sameText(body, reply.body)))) continue;
      state.pending.push({ id: reply.id, accountId: reply.accountId, threadKey: reply.threadKey, queuedAt: reply.queuedAt, state: reply.state, body: reply.body });
    }
  }
  // Перепризначені після бану (етап 4/6): тред старого акаунта — лише історія.
  for (let offset = 0; ; offset += 1000) {
    const rows = await anty.from("wl_events").select("id,meta,created_at").eq("type", "invite.reassigned")
      .eq("meta->>reason", "account_blocked").order("id").limit(1000).offset(offset).rows();
    for (const row of rows) {
      const contactId = row.meta?.crmContactId ? String(row.meta.crmContactId) : null;
      if (!contactId || !states.has(contactId)) continue;
      const state = states.get(contactId);
      if (state.reassigned && state.reassigned.at > row.created_at) continue;
      state.reassigned = { from: row.meta.fromAccount || "", to: row.meta.toAccount || "", fromAccountId: row.meta.fromAccountId, toAccountId: row.meta.accountId, at: row.created_at };
    }
    if (rows.length < 1000) break;
  }
  for (const state of states.values()) {
    if (!state.reassigned) continue;
    state.threads = state.threads.map((thread) => (thread.accountId === state.reassigned.fromAccountId ? { ...thread, moved: true } : thread));
  }

  // Кампанія лідгена кожної людини — за папкою CRM (WorkSpace, «варіант А», 16.10):
  // прогрів лише додає людей у друзі, а як із ними говорити й коли нагадувати,
  // вирішує кампанія тієї папки, в якій людина лежить.
  const byContact = await campaignsByContact([...states.keys()]);
  for (const [contactId, campaign] of byContact) {
    const state = states.get(contactId);
    state.campaignId = campaign.id;
    // Кампанія з кроками за замовчуванням іде за загальними «ще не відповідав / відповідав»
    // (таск fca90a3a); свої кроки (у «Зміна ролі» — 5 і 10) лишаються її.
    state.steps = ownCampaignSteps(campaign.silentSteps);
  }
  return { states, accounts, unlinked: unlinkedThreads(threads, accounts), at: new Date() };
}

/**
 * Розмови без контакту CRM, де останнє слово за лідом (таск bed7dfa3, аудит А6).
 *
 * Пінг живе на контакті, тож у такої розмови його бути не може, і відповідь ліда лишалась
 * без жодного нагадування: на 04.12 таких 57. Черга показує їх окремим блоком «Без контакту
 * CRM» з кнопкою прив'язки; після прив'язки звірка ставить звичайний пінг «Відповісти».
 * `hasProfile`: посилання на профіль у розмові є, прив'язати можна одним натиском; без
 * нього посилання дає людина.
 */
export function unlinkedThreads(threads, accounts = new Map()) {
  return threads
    .filter((thread) => !thread.crmContactId && thread.lastMessage?.direction === "in")
    .map((thread) => ({
      accountId: thread.accountId,
      accountName: accounts.get(thread.accountId) || null,
      threadKey: thread.threadKey,
      name: thread.participant?.name || "",
      headline: thread.participant?.headline || "",
      hasProfile: adoptable(thread.participant),
      preview: String(thread.lastMessage.body || "").slice(0, 200),
      lastAt: thread.lastMessage.at || thread.lastStoredAt || null
    }))
    .sort((left, right) => ms(right.lastAt) - ms(left.lastAt));
}

/* ── задачі CRM ──────────────────────────────────────────────────────────── */

async function tasksOf(contactIds) {
  const found = new Map();
  for (const ids of chunks(contactIds)) {
    const rows = await crm.from("tasks").select(TASK_COLUMNS).eq("queue", PING_QUEUE).in("contact_id", ids).limit(5000).rows();
    for (const row of rows) found.set(row.contact_id, [...(found.get(row.contact_id) || []), row]);
  }
  return found;
}

async function contactsOf(contactIds) {
  const found = new Map();
  for (const ids of chunks(contactIds)) {
    const rows = await crm.from("contacts").select(CONTACT_COLUMNS).in("id", ids).rows();
    for (const row of rows) found.set(String(row.id), row);
  }
  return found;
}

/**
 * Кому дістається пінг контакту без власника в CRM: тому, хто веде більшість
 * діалогів (власник більшості контактів у цій звірці), а як нікого — першому
 * адміністраторові CRM. Таких контактів одиниці (12 з ~1050 на 16.10).
 */
async function fallbackOwner(contacts) {
  const counts = new Map();
  for (const contact of contacts.values()) if (contact.owner_id) counts.set(contact.owner_id, (counts.get(contact.owner_id) || 0) + 1);
  const top = [...counts.entries()].sort((left, right) => right[1] - left[1])[0];
  if (top) return top[0];
  const admin = await crm.from("profiles").select("id").eq("role", "admin").order("email").limit(1).rows().catch(() => []);
  return admin[0]?.id || null;
}

function taskTitle(reason, contact) {
  return `${REASONS[reason]?.title || REASONS.manual.title}: ${contact?.name || "контакт"}`;
}

/**
 * Хто має бути власником контакта в CRM (Марко 22.10, таск 9cb73a5f: «там стоїть Степан як
 * власник, хоча працює з ним Богдан»). Розмова йде з акаунта лідгена, а контакт записаний на
 * власника за замовчуванням (WARMUP_CRM_LEADS_OWNER_ID — на нього імпортували базу) або ні на
 * кого — він переходить до лідгена. Контакт іншої людини не чіпаємо. `null` — нічого не міняти.
 */
export function ownerHandover(contact, leadgen, defaultOwner) {
  if (!contact || !leadgen || contact.owner_id === leadgen) return null;
  return !contact.owner_id || (defaultOwner && contact.owner_id === defaultOwner) ? leadgen : null;
}

async function applyAction(action, { contactId, contact, owner, nowIso }) {
  if (action.op === "create") {
    const desired = action.desired;
    const handover = ownerHandover(contact, leadgenOf(desired.accountId), crm.config().ownerId);
    if (handover) {
      await crm.from("contacts").update({ owner_id: handover }).eq("id", contactId).rows()
        .catch((error) => console.warn(`[today] власник контакта ${contactId}: ${error.message}`));
    }
    const assignee = leadgenOf(desired.accountId) || contact?.owner_id || owner;
    if (!assignee) throw new Error("немає кому призначити пінг");
    await crm.from("tasks").insert({
      title: taskTitle(desired.reason, contact),
      description: taskDescription(desired.reason),
      ping_key: desired.key,
      owner_id: assignee,
      assigned_to: assignee,
      contact_id: contactId,
      // Субота й неділя: понеділок (таск cdfe0440). Відповідь ліда стоїть на дні, коли прийшла:
      // написав у суботу, у суботу й видно в черзі (таск 225e173b, А9).
      due_date: zonedIso(desired.reason === "reply" ? desired.due : workday(desired.due)),
      completed: false,
      status: "todo",
      task_type: "To-do",
      priority: "None",
      queue: PING_QUEUE, origin: ORIGIN,
      updated_at: nowIso
    }).rows();
    return "created";
  }
  if (action.op === "supersede") {
    await crm.from("tasks").update({
      completed: true, status: "done", ping_superseded: true, description: stripMarks(action.task.description),
      // Стара задача з ключем лише в описі: ключ переходить у колонку, а не зникає разом з рядком ⟦ob:…⟧.
      ping_key: taskMarks(action.task).key, updated_at: nowIso
    }).eq("id", action.task.id).rows();
    return "superseded";
  }
  if (action.op === "reassign") {
    await crm.from("tasks").update({ assigned_to: action.to, updated_at: nowIso }).eq("id", action.task.id).rows();
    return "reassigned";
  }
  if (action.op === "reopen") {
    await crm.from("tasks").update({
      completed: false, status: "todo", ping_superseded: false, description: stripMarks(action.task.description),
      // Стара задача з ключем лише в описі: ключ переходить у колонку, а не зникає разом з рядком ⟦ob:…⟧.
      ping_key: taskMarks(action.task).key, updated_at: nowIso
    }).eq("id", action.task.id).rows();
    return "reopened";
  }
  return null;
}

/**
 * Кому з цих контактів у CRM уже записано наше повідомлення LinkedIn. Рядок про запит у друзі
 * (`requestLine`) теж лежить там вихідною активністю LinkedIn, але повідомленням не є.
 * CRM не відповіла: вважаємо, що не писали, і пінг ставиться, як ставився раніше.
 */
async function writtenTo(contactIds) {
  const found = new Set();
  for (const ids of chunks(contactIds, 20)) {
    try {
      const rows = await allRows(() => crm.from("activities").select("id,contact_id,content").eq("type", "linkedin").eq("direction", "outgoing")
        .in("contact_id", ids).order("id"));
      for (const row of rows) if (!isRequestLine(row.content)) found.add(String(row.contact_id));
    } catch (error) {
      console.error(`[pings] written-to: ${error.message}`);
    }
  }
  return found;
}

/** Контакти зі статусом «Невдалий час» і день, коли його поставили (історія статусів CRM). */
async function laterContacts() {
  const ids = (await crm.from("contacts").select("id").eq("lead_status", "bad_timing").limit(1000).rows()).map((row) => String(row.id));
  const since = new Map();
  for (let at = 0; at < ids.length; at += 100) {
    const rows = await crm.from("contact_status_history").select("contact_id,changed_at").eq("new_status", "bad_timing")
      .in("contact_id", ids.slice(at, at + 100)).order("changed_at", { ascending: false }).limit(1000).rows();
    for (const row of rows) if (!since.has(String(row.contact_id))) since.set(String(row.contact_id), row.changed_at);
  }
  // Без рядка історії дня не знаємо — такий контакт чекає, поки статус поставлять знову.
  return ids.filter((id) => since.has(id)).map((contactId) => ({ contactId, since: since.get(contactId) }));
}

/**
 * Привести задачі CRM до наступних кроків діалогів. Одна звірка за раз: друга,
 * що прийшла посеред першої, отримує її результат.
 */
export async function reconcilePings({ now = new Date() } = {}) {
  if (!pingsConfigured()) return { skipped: "CRM або прогрів не налаштовані" };
  if (running) return running;
  running = (async () => {
    const gathered = await gatherDialogs();
    lastGather = gathered;
    const desired = new Map();
    for (const [contactId, state] of gathered.states) {
      const next = desiredPing(contactId, state, { now });
      if (next) desired.set(contactId, next);
    }
    // «Невдалий час» (власник 20.10: «написати через місяць»): один дотик через
    // місяць від статусу замість кроків «мовчить» — хіба людина відтоді написала сама.
    for (const { contactId, since } of await laterContacts().catch((error) => { console.error(`[pings] later: ${error.message}`); return []; })) {
      const now_ = desired.get(contactId);
      if (now_?.reason === "reply" && Date.parse(now_.basisAt || "") > Date.parse(since)) continue;
      const state = gathered.states.get(contactId);
      const thread = (state?.threads || []).filter((row) => !row.moved).sort((left, right) => Date.parse(right.lastStoredAt || 0) - Date.parse(left.lastStoredAt || 0))[0] || null;
      desired.set(contactId, laterPing(contactId, {
        since, accountId: thread?.accountId ?? state?.accepted?.accountId ?? null,
        threadKey: thread?.threadKey ?? null, outreachId: state?.accepted?.outreachId ?? null
      }));
    }
    const ids = [...desired.keys()];
    const [tasks, contacts] = await Promise.all([tasksOf(ids), contactsOf(ids)]);
    const owner = await fallbackOwner(contacts);
    const stats = { contacts: ids.length, created: 0, superseded: 0, reopened: 0, reassigned: 0, noReply: 0, responded: 0, failed: 0, firstSkipped: 0, archived: 0 };
    const todayDay = dayIn(now);
    const nowIso = now.toISOString();
    const plans = new Map(ids.map((contactId) => [contactId, planPingChanges(desired.get(contactId), tasks.get(contactId) || [])]));
    // «Перше повідомлення» не ставиться тому, кому вже писали (таск 225e173b): людина прийняла
    // запит, їй написали прямо в LinkedIn чи з CRM, а розмова до контакту не прив'язалась.
    const firstCreate = (action) => action.op === "create" && action.desired.reason === "first";
    const written = await writtenTo(ids.filter((contactId) => plans.get(contactId).some(firstCreate)));
    for (const contactId of ids) {
      const next = desired.get(contactId);
      const actions = plans.get(contactId).filter((action) => !(firstCreate(action) && written.has(contactId)));
      stats.firstSkipped += plans.get(contactId).length - actions.length;
      // Відкритий пінг акаунта, який хтось веде, — у того, хто веде: позначку
      // поставили чи змінили — пінги переходять за нею при наступній звірці.
      const leadgen = leadgenOf(next.accountId);
      if (leadgen) {
        const closing = new Set(actions.filter((action) => action.op === "supersede").map((action) => action.task.id));
        for (const task of tasks.get(contactId) || []) {
          if (!task.completed && !closing.has(task.id) && task.assigned_to !== leadgen) actions.push({ op: "reassign", task, to: leadgen });
        }
      }
      // Кампанія: кроки скінчились і тиша дотягла до дня — статус «Не відповідає».
      const state = gathered.states.get(contactId);
      const contact = contacts.get(contactId);
      if (!next.key && next.noReplyDue && state?.campaignId && next.noReplyDue <= todayDay && STILL_TRYING.includes(contact?.lead_status || "new")) {
        try {
          await crm.from("contacts").update({ lead_status: NO_REPLY_STATUS, exit_reason: "no_reply" }).eq("id", contactId).rows();
          stats.noReply += 1;
        } catch (error) {
          stats.failed += 1;
          console.error(`[pings] no_response for ${contactId}: ${error.message}`);
        }
      }
      for (const action of actions) {
        try {
          const done = await applyAction(action, { contactId, contact: contacts.get(contactId), owner, nowIso });
          if (done) stats[done] += 1;
        } catch (error) {
          stats.failed += 1;
          console.error(`[pings] ${action.op} for contact ${contactId}: ${error.message}`);
        }
      }
    }
    // Лід відповів — статус CRM «Відповів» (Марко 17.10). Людські статуси не чіпаються;
    // історію пише тригер CRM — одна зміна, один рядок.
    const repliedIds = [...gathered.states].filter(([, state]) => leadReplied(state)).map(([contactId]) => contactId);
    const extra = await contactsOf(repliedIds.filter((contactId) => !contacts.has(contactId)));
    for (const contactId of repliedIds) {
      const contact = contacts.get(contactId) || extra.get(contactId);
      if (!contact || !repliedStatusDue(gathered.states.get(contactId), contact.lead_status)) continue;
      try {
        await crm.from("contacts").update({ lead_status: REPLIED_STATUS, exit_reason: null }).eq("id", contactId).rows();
        contact.lead_status = REPLIED_STATUS;
        stats.responded += 1;
      } catch (error) {
        stats.failed += 1;
        console.error(`[pings] responded for ${contactId}: ${error.message}`);
      }
    }
    // Строк життя пінга (таск 225e173b): працює після першого переносу в архів, який підтвердив
    // адміністратор. Пачку понад ARCHIVE_AUTO_MAX звірка сама не переносить.
    if (archiveStore.read()?.on) {
      try {
        const due = await archiveDue({ now, gathered });
        if (due.length > ARCHIVE_AUTO_MAX) {
          console.warn(`[pings] в архів проситься ${due.length} пінгів: це пачка, її підтверджує адміністратор в «Архіві».`);
        } else {
          for (const row of due) {
            await archiveOne(row, { nowIso, today: todayDay });
            stats.archived += 1;
          }
        }
      } catch (error) {
        stats.failed += 1;
        console.error(`[pings] archive: ${error.message}`);
      }
    }
    // Денна ємність (таск cdfe0440): після всіх змін — розклад відкритих пінгів по днях.
    try {
      Object.assign(stats, await levelOpenPings({ now }));
    } catch (error) {
      stats.failed += 1;
      console.error(`[pings] level: ${error.message}`);
    }
    lastRunAt = Date.now();
    lastStats = { ...stats, at: nowIso };
    if (stats.created || stats.superseded || stats.reopened || stats.reassigned || stats.noReply || stats.responded || stats.moved || stats.failed || stats.archived) console.log(`[pings] ${JSON.stringify(lastStats)}`);
    return lastStats;
  })().finally(() => { running = null; });
  return running;
}

// Скільки пінгів останнє вирівнювання зняло з сьогодні — по лідгену: «решта перенесена».
const movedToday = new Map();

/**
 * Відкриті пінги черги — по лідгенах — у межах денної ємності: системні «перше
 * повідомлення» і «мовчить» переходять на наступні робочі дні, вихідні дати — на понеділок.
 * Одна зміна дати — один запит на групу пінгів з тим самим новим днем.
 */
export async function levelOpenPings({ now = new Date() } = {}) {
  const open = await allRows(() => crm.from("tasks").select(TASK_COLUMNS).eq("queue", PING_QUEUE).eq("completed", false).order("id"));
  const byAssignee = new Map();
  for (const task of open) if (task.assigned_to) byAssignee.set(task.assigned_to, [...(byAssignee.get(task.assigned_to) || []), task]);
  const emails = await emailsOf([...byAssignee.keys()]);
  const today = dayIn(now);
  const updatedAt = now.toISOString();
  let moved = 0;
  for (const [assignee, tasks] of byAssignee) {
    const changes = levelPings(tasks, { today, capacity: capacityOf(emails.get(assignee)), holdReplies: replyHoldOf(emails.get(assignee)) });
    movedToday.set(assignee, { count: changes.filter((change) => change.from <= today && change.due > today).length, at: updatedAt });
    const byDay = new Map();
    for (const change of changes) byDay.set(change.due, [...(byDay.get(change.due) || []), change.task.id]);
    for (const [due, ids] of byDay) {
      for (const part of chunks(ids)) {
        await crm.from("tasks").update({ due_date: zonedIso(due), updated_at: updatedAt }).in("id", part).rows();
        moved += part.length;
      }
    }
  }
  return { moved };
}

/* ── архів пінгів (таск 225e173b) ───────────────────────────────────────── */

/** Відкриті пінги, яким час в архів, з причиною. Розмови беруться з останньої звірки. */
async function archiveDue({ now = new Date(), gathered = lastGather } = {}) {
  if (!gathered) return [];
  const today = dayIn(now);
  const open = await allRows(() => crm.from("tasks").select(TASK_COLUMNS).eq("queue", PING_QUEUE).eq("completed", false).order("id"));
  return open.map((task) => ({ task, cause: archiveCause(task, { today, state: gathered.states.get(String(task.contact_id)) || null }) }))
    .filter((row) => row.cause);
}

/**
 * Пінг в архів: задача CRM закрита, у описі рядок «В архіві Outbound з … : причина». Ключ
 * лишається, тож звірка не ставить той самий пінг удруге. Статус контакту не чіпається.
 */
async function archiveOne({ task, cause }, { nowIso, today }) {
  await crm.from("tasks").update({
    completed: true, status: "done", ping_superseded: false, ping_key: taskMarks(task).key,
    description: `${withoutArchiveLine(stripMarks(task.description))}\n${archiveLine(cause, today)}`.trim(),
    updated_at: nowIso
  }).eq("id", task.id).eq("completed", false).rows();
}

/** Група для підсумку: імпорт діалогів з CRM окремо від кроків, які ставить сама система. */
function archiveGroup(task) {
  const [head] = String(taskMarks(task).key || "").split(":");
  if (head === "import") return "import";
  return taskReason(task);
}
const ARCHIVE_GROUPS = [
  ["reply", "Відповісти"], ["silent", "Нагадати"], ["first", "Перше повідомлення"], ["later", "Повернутись"],
  ["import", "Імпорт діалогів з CRM"], ["manual", "Поставлені вручну"], ["call", "Дзвінок"]
];

function archiveRow(task, { contact, emails, cause, day = null, state = null }) {
  const reason = taskReason(task);
  return {
    pingId: task.id,
    contactId: task.contact_id ? String(task.contact_id) : null,
    name: contact?.name || task.title || "",
    position: contact?.position || "",
    company: contact?.company || "",
    group: archiveGroup(task),
    reasonTitle: String(task.title || "").includes(":") ? task.title.split(":")[0] : REASONS[reason]?.title || REASONS.manual.title,
    cause,
    causeText: ARCHIVE_CAUSES[cause] || "",
    // З якого дня пінг чекає: від нього рахується строк життя.
    firstDay: pingFirstDueDay(task, { steps: state?.steps || null }) || null,
    archivedDay: day,
    assignee: emails.get(task.assigned_to) || null,
    crmUrl: task.contact_id ? `${CRM_CONTACT_URL}/contacts/${task.contact_id}` : null
  };
}

/** Скільки архівованих пінгів показує екран: найновіші. */
const ARCHIVE_SHOWN = 300;

/**
 * Архів для екрана: що вже в архіві (лідген бачить свої, адміністратор у «Усі» всі) і, для
 * адміністратора, що туди проситься, з кількістю за причинами.
 */
export async function archiveView({ viewer, scope = "mine", now = new Date() }) {
  const admin = viewer?.role === "admin";
  if (!pingsConfigured()) return { configured: false, ttlDays: PING_TTL_DAYS, archived: [], archivedMore: false, due: null, auto: { on: false } };
  const gathered = await freshGather();
  const found = await (() => {
    const query = crm.from("tasks").select(TASK_COLUMNS).eq("queue", PING_QUEUE).eq("completed", true).ilike("description", ARCHIVE_SEARCH);
    return (admin && scope === "all" ? query : query.eq("assigned_to", viewer.id)).order("updated_at", { ascending: false }).order("id").limit(ARCHIVE_SHOWN + 1).rows();
  })();
  const due = admin ? await archiveDue({ now, gathered }) : [];
  const tasks = [...found.slice(0, ARCHIVE_SHOWN), ...due.map((row) => row.task)];
  const [contacts, emails] = await Promise.all([
    contactsOf([...new Set(tasks.map((task) => task.contact_id).filter(Boolean).map(String))]),
    emailsOf(tasks.map((task) => task.assigned_to))
  ]);
  const contactOf = (task) => contacts.get(String(task.contact_id)) || null;
  const archived = found.slice(0, ARCHIVE_SHOWN).map((task) => {
    const mark = archiveOf(task);
    return mark ? archiveRow(task, { contact: contactOf(task), emails, cause: mark.cause, day: mark.day }) : null;
  }).filter(Boolean);
  const items = due.map(({ task, cause }) => archiveRow(task, { contact: contactOf(task), emails, cause, state: gathered?.states.get(String(task.contact_id)) || null }))
    .sort((left, right) => String(left.firstDay || "").localeCompare(String(right.firstDay || "")));
  const setting = archiveStore.read() || {};
  return {
    configured: true, ttlDays: PING_TTL_DAYS, autoMax: ARCHIVE_AUTO_MAX, scope: admin && scope === "all" ? "all" : "mine",
    auto: { on: Boolean(setting.on), since: setting.since || null, by: setting.by || null },
    archived, archivedMore: found.length > ARCHIVE_SHOWN,
    due: admin ? {
      total: items.length,
      byGroup: ARCHIVE_GROUPS.map(([group, title]) => {
        const own = items.filter((item) => item.group === group);
        return { group, title, total: own.length, expired: own.filter((item) => item.cause === "expired").length, noDialog: own.filter((item) => item.cause === "no_dialog").length };
      }).filter((row) => row.total),
      items
    } : null
  };
}

/** По кілька записів у CRM поруч: пачка з кількох сотень пінгів іде секунди, а не хвилину. */
async function inParallel(items, run, width = 6) {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(width, items.length) }, async () => {
    while (next < items.length) await run(items[next++]);
  }));
}

/**
 * Перенести в архів пінги, які адміністратор побачив у списку. Переноситься лише те, що й зараз
 * проситься в архів: пінг, з яким за цей час попрацювали, лишається. Перший перенос вмикає
 * строк життя: далі звірка прибирає прострочене сама.
 */
export async function archiveApply({ pingIds, viewer, now = new Date() }) {
  const wanted = new Set((Array.isArray(pingIds) ? pingIds : []).map(String).filter(Boolean));
  if (!wanted.size) throw refuse("Немає пінгів для архіву.", 400);
  const gathered = await freshGather({ force: true });
  const due = (await archiveDue({ now, gathered })).filter((row) => wanted.has(String(row.task.id)));
  const nowIso = now.toISOString();
  const today = dayIn(now);
  const done = { expired: 0, no_dialog: 0 };
  const failed = [];
  await inParallel(due, async (row) => {
    try {
      await archiveOne(row, { nowIso, today });
      done[row.cause] += 1;
    } catch (error) {
      failed.push({ id: row.task.id, error: error.message });
    }
  });
  const setting = archiveStore.read() || {};
  if (!setting.on) await archiveStore.write({ on: true, since: nowIso, by: viewer?.email || "" });
  return { archived: done.expired + done.no_dialog, expired: done.expired, noDialog: done.no_dialog, skipped: wanted.size - due.length, failed };
}

/**
 * Повернути пінг з архіву: він знову відкритий, на сьогодні, і далі поводиться як поставлений
 * людиною (строк життя рахується заново від цієї дати). У контакту вже є відкритий пінг: не повертаємо.
 */
export async function archiveRestore({ pingId, viewer, now = new Date() }) {
  const task = await loadTask(pingId);
  if (!mayTouch(task, viewer)) throw refuse("Це пінг іншого лідгена.", 403);
  if (!archiveOf(task)) throw refuse("Цей пінг не в архіві.", 400);
  const [open] = task.contact_id
    ? await crm.from("tasks").select("id").eq("queue", PING_QUEUE).eq("contact_id", task.contact_id).eq("completed", false).limit(1).rows()
    : [];
  if (open) throw refuse("У цього контакту вже є відкритий пінг.", 409);
  const nowIso = now.toISOString();
  const dueDay = workday(dayIn(now));
  await crm.from("tasks").update({
    completed: false, status: "todo", ping_superseded: false, ping_key: `manual:${nowIso}`,
    due_date: zonedIso(dueDay), updated_at: nowIso,
    description: `${withoutArchiveLine(task.description)}\nПовернуто з архіву ${dueDay.split("-").reverse().join(".")}.`.trim()
  }).eq("id", task.id).rows();
  return { pingId: task.id, dueDay };
}

export function lastReconcile() {
  return lastStats;
}

let soonTimer = null;
/** Звірка за кілька секунд — після відповіді ліда (кілька тредів за синхронізацію дають одну звірку). */
export function reconcileSoon(delayMs = 3000) {
  if (!pingsConfigured()) return;
  clearTimeout(soonTimer);
  soonTimer = setTimeout(() => void reconcilePings().catch((error) => console.error(`[pings] ${error.message}`)), delayMs);
  soonTimer.unref?.();
}

let interval = null;
export function startPingReconciler(everyMs = 120_000) {
  if (interval || !pingsConfigured() || process.env.PINGS === "off") return;
  interval = setInterval(() => void reconcilePings().catch((error) => console.error(`[pings] ${error.message}`)), everyMs);
  interval.unref?.();
  reconcileSoon(10_000);
}

async function freshGather({ force = false } = {}) {
  if (force || !lastGather || Date.now() - lastRunAt > FRESH_MS) {
    try { await reconcilePings(); } catch (error) { console.error(`[pings] ${error.message}`); }
  }
  return lastGather;
}

/* ── «Сьогодні» ─────────────────────────────────────────────────────────── */

const newestThread = (state) => [...(state?.threads || [])].filter((thread) => thread.lastMessage)
  .sort((left, right) => ms(right.lastStoredAt) - ms(left.lastStoredAt))[0] || null;

async function emailsOf(userIds) {
  const ids = [...new Set(userIds.filter(Boolean))];
  if (!ids.length) return new Map();
  const rows = await crm.from("profiles").select("id,email").in("id", ids).rows().catch(() => []);
  return new Map(rows.map((row) => [row.id, row.email]));
}

function itemOf(task, { contact, state, today, now, emails, accounts = new Map() }) {
  const contactId = task.contact_id ? String(task.contact_id) : null;
  const next = state ? desiredPing(contactId, state, { now }) : null;
  const thread = newestThread(state);
  const moved = Boolean(state?.reassigned) && !next && (state?.threads || []).every((item) => item.moved);
  // Перепризначений і ще не прийняв запит з нового акаунта: відповісти звідси нема
  // куди, тож пінг стоїть за датою, а не у «Відповідях».
  const reason = moved ? "manual" : taskReason(task);
  const dueDay = dayIn(task.due_date);
  const awaitingUs = next?.reason === "reply";
  return {
    pingId: task.id,
    contactId,
    name: contact?.name || state?.accepted?.name || task.title,
    position: contact?.position || state?.accepted?.position || "",
    company: contact?.company || state?.accepted?.company || "",
    reason,
    // Ручний пінг лишає назву кроку, з якого почався («Перше повідомлення: …»).
    reasonTitle: reason === "manual" && String(task.title || "").includes(":") ? task.title.split(":")[0] : REASONS[reason]?.title || REASONS.manual.title,
    title: task.title,
    dueDay,
    // Розмова — є повідомлення в треді або наше вже в черзі (таск 85ea1e97). Стану
    // прогріву немає (звірка не відповіла) — правило за причиною пінгу, як раніше.
    block: blockOf({ reason, dueDay, awaitingUs, dialog: state ? Boolean(thread) || Boolean(state.pending?.length) : undefined }, today),
    basisAt: next?.basisAt || null,
    // Коли лід написав востаннє: за цим стоять «Відповіді», найсвіжіша перша. Без стану розмов
    // час відповіді береться з ключа пінга «reply:<контакт>:<час>».
    repliedAt: thread?.lastInboundStoredAt || replyKeyAt(taskMarks(task).key) || null,
    accountId: next?.accountId || thread?.accountId || state?.accepted?.accountId || null,
    accountName: accounts.get(next?.accountId || thread?.accountId || state?.accepted?.accountId) || null,
    threadKey: thread?.threadKey || null,
    outreachId: state?.accepted?.outreachId || null,
    // Перше повідомлення: треду ще немає, пише сторінка прийнятого запиту.
    channel: moved ? "moved" : thread ? "thread" : state?.accepted ? "first" : "none",
    reassigned: state?.reassigned ? { from: state.reassigned.from, to: state.reassigned.to, at: state.reassigned.at } : null,
    preview: thread?.lastMessage ? { direction: thread.lastMessage.direction, body: String(thread.lastMessage.body || "").slice(0, 200), at: thread.lastMessage.at } : null,
    queued: (state?.pending || []).filter((item) => item.state === "waiting").length,
    status: contact?.lead_status || null,
    exitReason: contact?.exit_reason || null,
    assignee: emails.get(task.assigned_to) || null,
    // Кампанія, з якої людина (WorkSpace, 16.10) — рядок контексту в робочому місці.
    campaign: campaignOf(state?.campaignId),
    crmUrl: contactId ? `${CRM_CONTACT_URL}/contacts/${contactId}` : null
  };
}

function campaignOf(campaignId) {
  if (!campaignId) return null;
  const campaign = leadCampaignById(campaignId);
  return campaign ? { id: campaign.id, name: campaign.name || "" } : null;
}

/** Відкриті пінги лідгена (адмін — усіх), розкладені по блоках «Сьогодні». */
export async function todayList({ viewerId, viewerEmail = "", scope = "mine", now = new Date() }) {
  if (!pingsConfigured()) return { configured: false, blocks: { replies: [], overdue: [], today: [], first: [] }, later: [], unlinked: [], newContactsAllowed: true };
  const gathered = await freshGather();
  // Розмови без контакту: лідген бачить ті, що на його акаунтах, адмін в «Усі» бачить усі.
  const unlinked = (gathered?.unlinked || []).filter((thread) => scope === "all" || leadgenOf(thread.accountId) === viewerId);
  const open = await allRows(() => {
    const query = crm.from("tasks").select(TASK_COLUMNS).eq("queue", PING_QUEUE).eq("completed", false);
    return (scope !== "all" ? query.eq("assigned_to", viewerId) : query).order("due_date", { ascending: true }).order("id");
  });
  const contactIds = [...new Set(open.map((task) => task.contact_id).filter(Boolean).map(String))];
  const [contacts, emails] = await Promise.all([contactsOf(contactIds), emailsOf(open.map((task) => task.assigned_to))]);
  const today = dayIn(now);
  const items = open.map((task) => itemOf(task, {
    contact: contacts.get(String(task.contact_id)), state: gathered?.states.get(String(task.contact_id)), today, now, emails, accounts: gathered?.accounts
  })).sort(compareItems);
  const blocks = { replies: [], overdue: [], today: [], first: [] };
  const later = [];
  for (const item of items) (blocks[item.block] || later).push(item);
  // Бекліг: відповіді, що чекають довше за BACKLOG_DAYS, — адміністратор розбирає їх пачкою.
  const staleBefore = addCalendarDays(today, -BACKLOG_DAYS);
  for (const item of blocks.replies) item.stale = Boolean(item.dueDay && item.dueDay < staleBefore);
  // Навантаження на 5 робочих днів (таск cdfe0440): за датами відкритих пінгів, проти ємності.
  const assignees = [...new Set(open.map((task) => task.assigned_to).filter(Boolean))];
  const mine = scope !== "all";
  const capacity = mine ? capacityOf(emails.get(viewerId) || viewerEmail) : assignees.reduce((sum, id) => sum + capacityOf(emails.get(id)), 0);
  const moved = mine ? movedToday.get(viewerId)?.count || 0 : assignees.reduce((sum, id) => sum + (movedToday.get(id)?.count || 0), 0);
  // Прострочена відповідь, що тримає місце (таск ac8b350a), рахується в сьогоднішнє навантаження.
  const holding = new Set(open.filter((task) => heldReply(task) && replyHoldOf(emails.get(task.assigned_to))).map((task) => task.id));
  const loadDays = items.map((item) => (item.dueDay && item.dueDay < today && holding.has(item.pingId) ? today : item.dueDay)).filter((day) => day && day >= today);
  return {
    configured: true, today, scope, blocks, later, unlinked,
    load: { capacity, days: loadAhead(loadDays, { today }), moved },
    notLeadBases: NOT_LEAD_BASES, backlogDays: BACKLOG_DAYS,
    // Адміністратору в «Усі»: скільки відкритих пінгів уже проситься в архів (таск 225e173b).
    archiveDue: scope === "all" ? open.filter((task) => archiveCause(task, { today, state: gathered?.states.get(String(task.contact_id)) || null })).length : null,
    newContactsAllowed: newContactsAllowed(blocks),
    statuses: LEAD_STATUSES, exitReasons: EXIT_REASONS, closing: [...CLOSING], defaultExit: DEFAULT_EXIT,
    reconciledAt: lastStats?.at || null
  };
}

/**
 * Чи можна лідгену зараз брати нових людей з папки (WorkSpace → «Нові контакти», 19.10).
 * Правило без змін: спершу свої відповіді й прострочені пінги. Рахуються лише свої
 * пінги — і в адміна, щоб пінги команди не закривали йому конвеєр.
 */
export async function newContactsGate({ viewerId, email = "", now = new Date() }) {
  if (!pingsConfigured()) return { configured: false, allowed: true, busy: false, mode: "gate", replies: 0, overdue: 0, used: 0, limit: null };
  const list = await todayList({ viewerId, scope: "mine", now });
  const replies = list.blocks.replies.length;
  const overdue = list.blocks.overdue.length;
  const policy = policyStore.read()[String(email).toLowerCase()];
  // Лічильник «нових сьогодні» потрібен лише для режиму з лімітом.
  const used = cleanNewContactPolicy(policy).mode === "limit" ? newContactsUsedToday(await workEntries(), { email: String(email).toLowerCase(), now }) : 0;
  return { configured: true, replies, overdue, ...policyGate({ policy, replies, overdue, used }) };
}

async function loadTask(pingId) {
  const [task] = await crm.from("tasks").select(TASK_COLUMNS).eq("id", pingId).limit(1).rows();
  if (!task || task.queue !== PING_QUEUE) {
    const error = new Error("Пінг не знайдено.");
    error.statusCode = 404;
    throw error;
  }
  return task;
}

function mayTouch(task, viewer) {
  return viewer.role === "admin" || task.assigned_to === viewer.id;
}

function refuse(message, statusCode) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

/** Один пінг для робочого місця: людина, уся переписка, що в черзі, чернетка. */
export async function todayItem({ pingId, viewer, now = new Date() }) {
  const task = await loadTask(pingId);
  if (!mayTouch(task, viewer)) throw refuse("Це пінг іншого лідгена.", 403);
  const gathered = lastGather || await freshGather();
  const contactId = task.contact_id ? String(task.contact_id) : null;
  const state = gathered?.states.get(contactId) || null;
  const [contacts, emails] = await Promise.all([contactsOf(contactId ? [contactId] : []), emailsOf([task.assigned_to])]);
  const contact = contacts.get(contactId) || null;
  const item = itemOf(task, { contact, state, today: dayIn(now), now, emails, accounts: gathered?.accounts });
  let messages = [];
  let participant = null;
  if (item.channel === "thread" || item.channel === "moved") {
    const read = await readThread({ accountId: item.accountId, threadKey: item.threadKey });
    messages = read?.messages || [];
    // Хто це в LinkedIn — для шапки, однакової з «Усіма розмовами» (19.10, В1).
    participant = read?.thread?.participant || null;
  }
  let firstDraft = null;
  if (item.channel === "first" && item.outreachId) firstDraft = (await firstMarks([item.outreachId])).drafts.get(item.outreachId) || null;
  const queued = item.accountId && state?.pending.some((reply) => reply.state === "waiting") ? await placeInQueue(item.accountId).catch(() => null) : null;
  const key = taskMarks(task).key;
  const saved = item.channel === "thread" && item.accountId && item.threadKey ? replyDraftOf(item.accountId, item.threadKey) : null;
  return {
    item,
    contact,
    messages,
    participant,
    // Лід без кампанії (узятий з LinkedIn повз базу) — обов'язково віднести перед відповіддю
    // (таск 207ffbc1). Кампанія на паузі теж рахується: людина вже віднесена.
    campaignAny: item.campaign || (contactId ? await anyCampaignOf(contactId).catch(() => null) : null),
    campaigns: leadCampaigns().filter((campaign) => campaign.folderIds.length).map(({ id, name, state }) => ({ id, name, state })),
    campaignSkippedUntil: contactId ? campaignSkippedUntil(contactId) : null,
    aiLabel: item.accountId && item.threadKey ? inboxLabelOf(item.accountId, item.threadKey) || null : null,
    pending: (state?.pending || []).map(({ id, state: status, body, queuedAt }) => ({ id, state: status, body, queuedAt, queue: queued?.times.get(id) ?? null })),
    acceptedAt: state?.accepted?.acceptedAt || null,
    draft: (saved?.text ? { text: saved.text, kind: "mcp", by: saved.by || null, at: saved.at || null } : null)
      || drafts.get(`${pingId}|${key}`) || (firstDraft?.text ? { text: firstDraft.text, model: firstDraft.model, frame: firstDraft.frame, at: firstDraft.generatedAt, kind: "first" } : null)
  };
}

/**
 * Чернетка наступного повідомлення: відповідь (лід написав) або нагадування
 * (ми написали, лід мовчить). Пише модель через `writer` з server.mjs; перше
 * повідомлення пише його власний маршрут прогріву.
 */
export async function todayDraft({ pingId, viewer, force = false, writer }) {
  const detail = await todayItem({ pingId, viewer });
  if (detail.item.channel !== "thread") throw refuse("Чернетку першого повідомлення пише «Прогрів» — відкрийте його з картки.", 409);
  const task = await loadTask(pingId);
  const cacheKey = `${pingId}|${taskMarks(task).key}`;
  if (!force && drafts.has(cacheKey)) return drafts.get(cacheKey);
  if (!writer?.write) throw refuse("На цьому сервері немає кому писати чернетки.", 503);
  const kind = detail.messages.at(-1)?.direction === "in" ? "reply" : "follow-up";
  const written = await writer.write({ contact: detail.contact || { name: detail.item.name, company: detail.item.company, position: detail.item.position }, messages: detail.messages, kind, accountId: detail.item.accountId });
  const draft = { text: String(written?.text || ""), model: written?.model || null, kind, generatedAt: new Date().toISOString() };
  if (draft.text) drafts.set(cacheKey, draft);
  return draft;
}

/**
 * Пінг, поставлений людиною: перенести наявний або поставити новий — «+1»,
 * «+3», «+7» днів чи конкретний день; `call` — це дзвінок.
 */
/**
 * Колонка дій для розмови в «Усіх розмовах» (Марко 22.10, таск 4c945837): статус у CRM,
 * відкритий пінг, кампанія, посилання — те саме, що в картці «До роботи», але за контактом,
 * бо в розмови пінга може й не бути.
 */
export async function contactSide({ contactId, viewer }) {
  const id = String(contactId || "");
  if (!id) throw refuse("Потрібен контакт.", 400);
  const contact = (await contactsOf([id])).get(id) || null;
  if (!contact) throw refuse("Контакт не знайдено.", 404);
  const [task] = await crm.from("tasks").select(TASK_COLUMNS).eq("queue", PING_QUEUE).eq("contact_id", id).eq("completed", false)
    .order("created_at", { ascending: false }).limit(1).rows();
  return {
    contactId: id,
    status: contact.lead_status || "new",
    exitReason: contact.exit_reason || "",
    crmUrl: `${CRM_CONTACT_URL}/contacts/${id}`,
    ping: task ? { pingId: task.id, title: task.title || "", dueDay: task.due_date ? dayIn(task.due_date) : null, mine: mayTouch(task, viewer) } : null,
    campaignAny: await anyCampaignOf(id).catch(() => null),
    campaigns: leadCampaigns().filter((campaign) => campaign.folderIds.length).map(({ id: campaignId, name, state }) => ({ id: campaignId, name, state })),
    campaignSkippedUntil: campaignSkippedUntil(id)
  };
}

export async function setManualPing({ pingId = "", contactId = "", when, call = false, viewer, now = new Date() }) {
  const dueDay = manualDueDay(when, dayIn(now));
  if (!dueDay) throw refuse("Оберіть, на коли пінг: дата від сьогодні до року вперед.", 400);
  const nowIso = now.toISOString();
  let task = pingId ? await loadTask(pingId) : null;
  const targetContact = String(task?.contact_id || contactId || "");
  if (!targetContact) throw refuse("Пінгу потрібен контакт.", 400);
  if (!task) {
    const [open] = await crm.from("tasks").select(TASK_COLUMNS).eq("queue", PING_QUEUE).eq("contact_id", targetContact).eq("completed", false)
      .order("created_at", { ascending: false }).limit(1).rows();
    task = open || null;
  }
  const contact = (await contactsOf([targetContact])).get(targetContact) || null;
  if (task) {
    if (!mayTouch(task, viewer)) throw refuse("Це пінг іншого лідгена.", 403);
    // Перенесений людиною — уже ручний пінг: його блок «Сьогодні» вирішує дата (завтра —
    // «На сьогодні», після — «Прострочені»), а не крок, з якого він почався. Нова
    // подія в діалозі його замінить, як будь-який ручний (planPingChanges).
    const was = taskMarks(task).key;
    const patch = {
      due_date: zonedIso(dueDay), updated_at: nowIso,
      ping_key: `manual:${nowIso}`, ping_superseded: false,
      description: taskDescription(call ? "call" : "manual", was ? `Перенесено вручну (було: ${REASONS[reasonOfKey(was)]?.title || "пінг"})` : "Перенесено вручну")
    };
    if (call) Object.assign(patch, { task_type: "Call", title: taskTitle("call", contact) });
    await crm.from("tasks").update(patch).eq("id", task.id).rows();
    return { pingId: task.id, dueDay };
  }
  const known = lastGather?.states.get(targetContact);
  const assignee = leadgenOf(newestThread(known)?.accountId || known?.accepted?.accountId) || contact?.owner_id || viewer.id;
  const reason = call ? "call" : "manual";
  const [made] = await crm.from("tasks").insert({
    title: taskTitle(reason, contact),
    description: taskDescription(reason),
    ping_key: `manual:${nowIso}`,
    owner_id: assignee, assigned_to: assignee, contact_id: targetContact,
    due_date: zonedIso(dueDay), completed: false, status: "todo",
    task_type: call ? "Call" : "To-do", priority: "None", queue: PING_QUEUE, origin: ORIGIN, updated_at: nowIso
  }).select("id").rows();
  return { pingId: made?.id || null, dueDay };
}

/**
 * Статус контакту з «Сьогодні» — у CRM, тож CRM бачить його одразу (етап 5/6).
 * Вихідний статус закриває відкриті пінги контакту; «Дзвінок» — угода з міткою
 * Outbound, якщо в контакту ще немає жодної.
 */
/**
 * Хто змінив статус (суддя 23.10, таск e06c67c1). Outbound пише в CRM сервісним ключем, а тригер
 * CRM log_contact_status_change ставить changed_by = auth.uid() — для сервісного ключа NULL. Тож
 * рядок історії, який щойно вписав тригер, підписуємо людиною, що змінила статус у порталі. Без
 * цього «Звіт команди» не знав би, чий це «Кваліфікований» чи «Дзвінок». Збій не зупиняє зміну статусу.
 */
export async function signStatusChange({ contactId, status, viewer, since }) {
  if (!viewer?.id) return 0;
  try {
    const rows = await crm.from("contact_status_history").select("id,changed_by,changed_at")
      .eq("contact_id", contactId).eq("new_status", status).gte("changed_at", since)
      .order("changed_at", { ascending: false }).limit(3).rows();
    const unsigned = rows.filter((row) => !row.changed_by);
    for (const row of unsigned) await crm.from("contact_status_history").update({ changed_by: viewer.id }).eq("id", row.id).rows();
    return unsigned.length;
  } catch (error) {
    console.warn(`[today] автор зміни статусу ${contactId}: ${error.message}`);
    return 0;
  }
}

export async function setContactStatus({ contactId, status, exitReason = "", viewer, now = new Date() }) {
  const target = String(contactId || "");
  if (!target) throw refuse("Потрібен контакт.", 400);
  const checked = statusPatch(status, exitReason);
  if (checked.error) throw refuse(checked.error, 400);
  const [open] = await crm.from("tasks").select("id,assigned_to").eq("queue", PING_QUEUE).eq("contact_id", target).eq("completed", false).limit(1).rows();
  if (open && !mayTouch(open, viewer)) throw refuse("Це контакт іншого лідгена.", 403);
  const [contact] = await crm.from("contacts").select("id,name,company,lead_status").eq("id", target).limit(1).rows();
  if (!contact) throw refuse("Контакт не знайдено.", 404);
  const nowIso = now.toISOString();
  if (contact.lead_status !== checked.patch.lead_status || checked.patch.exit_reason) {
    await crm.from("contacts").update(checked.patch).eq("id", target).rows();
    await signStatusChange({ contactId: target, status: checked.patch.lead_status, viewer, since: new Date(now.getTime() - 60000).toISOString() });
  }
  let closed = 0;
  if (CLOSING.has(status)) {
    const tasks = await crm.from("tasks").select("id,description").eq("queue", PING_QUEUE).eq("contact_id", target).eq("completed", false).rows();
    for (const task of tasks) {
      await crm.from("tasks").update({ completed: true, status: "done", updated_at: nowIso, description: `${task.description || ""}\nЗакрито: статус «${LEAD_STATUSES.find(([key]) => key === status)?.[1] || status}».`.trim() }).eq("id", task.id).rows();
      closed += 1;
    }
  }
  // Відмовився — у папку «Не актуально» (власник 20.10), лишаючись у своїх.
  let folder = null;
  if (status === "not_interested") {
    try {
      folder = await notRelevantFolderId();
      const insert = crm.from("contact_folder_memberships").insert({ contact_id: target, folder_id: folder });
      insert.headers = { ...insert.headers, Prefer: "resolution=ignore-duplicates,return=minimal" };
      await insert.rows();
    } catch (error) {
      console.error(`[status] «${NOT_RELEVANT_FOLDER}» for ${target}: ${error.message}`);
      folder = null;
    }
  }
  let dealId = null;
  if (status === "booked_call") {
    const links = await crm.from("deal_contacts").select("deal_id").eq("contact_id", target).limit(1).rows();
    if (!links.length) {
      const [deal] = await crm.from("deals").insert({
        deal_name: `${contact.company || contact.name || "Контакт"} — дзвінок`, stage: "meeting", pipeline: "sales",
        owner_id: viewer.id || null, origin: ORIGIN
      }).select("id").rows();
      if (deal?.id) {
        await crm.from("deal_contacts").insert({ deal_id: deal.id, contact_id: target }).rows();
        dealId = deal.id;
      }
    }
  }
  return { status: checked.patch.lead_status, exitReason: checked.patch.exit_reason, closedPings: closed, dealId, folderId: folder };
}

/**
 * «Не лід» з картки будь-якої відповіді (таск cdfe0440): статус CRM «Не ICP» закриває пінги
 * контакту, підстава — нотатка в історії контакту CRM («Outbound: не лід — рекрутер»).
 * Причина виходу лишається not_icp: список причин у CRM закритий перевіркою в базі.
 */
export async function markNotLead({ contactId, basis, viewer, now = new Date() }) {
  const label = NOT_LEAD_BASES.find(([key]) => key === basis)?.[1];
  if (!label) throw refuse("Оберіть підставу: вендор, рекрутер, шукає роботу, системне чи інше.", 400);
  const result = await setContactStatus({ contactId, status: "not_icp", exitReason: "not_icp", viewer, now });
  await crm.from("activities").insert({
    contact_id: String(contactId), type: "note", origin: ORIGIN, user_id: viewer?.id || null,
    content: `Outbound: не лід — ${label.toLowerCase()}. Статус «Не ICP», пінги закрито.`
  }).rows().catch((error) => console.warn(`[today] нотатка «не лід» ${contactId}: ${error.message}`));
  return { ...result, basis };
}

/** Пачкою з беклогу (адміністратор): кожен — окремо, збій одного не зупиняє решту. */
async function forEachOf(ids, run) {
  const done = [];
  const failed = [];
  for (const id of [...new Set((Array.isArray(ids) ? ids : []).map(String).filter(Boolean))].slice(0, 200)) {
    try {
      done.push({ id, ...(await run(id)) });
    } catch (error) {
      failed.push({ id, error: error.message });
    }
  }
  return { done, failed };
}

let notRelevantLookup = null;

/** Папка «Не актуально»: жива з такою назвою, або нова — з власником, як в інших папок. */
async function notRelevantFolderId() {
  if (notRelevantLookup) return notRelevantLookup;
  notRelevantLookup = (async () => {
    const found = await crm.from("contact_folders").select("id,is_archived").eq("name", NOT_RELEVANT_FOLDER).rows();
    const live = found.find((row) => !row.is_archived);
    if (live) return live.id;
    let owner = crm.config().ownerId;
    if (!owner) owner = (await crm.from("contact_folders").select("owner_id").limit(1).maybeSingle())?.owner_id || "";
    const [made] = await crm.from("contact_folders").insert({ name: NOT_RELEVANT_FOLDER, ...(owner ? { owner_id: owner } : {}) }).select("id").rows();
    if (!made?.id) throw new Error(`CRM не сказала, яка папка «${NOT_RELEVANT_FOLDER}»`);
    return made.id;
  })();
  notRelevantLookup.catch(() => { notRelevantLookup = null; });
  return notRelevantLookup;
}

/** Для тестів. */
export function forgetNotRelevantFolder() {
  notRelevantLookup = null;
}

/* ── HTTP ────────────────────────────────────────────────────────────────── */

/**
 * /api/today — за тим самим входом, що й решта. Продавець бачить і змінює свої
 * пінги, адміністратор — усі (`scope=all`). Надсилає не цей маршрут: сторінка
 * кладе повідомлення в чергу акаунта тими самими маршрутами прогріву, що й
 * «Вхідні» та Головна, а потім просить звірку (`/api/today/refresh`).
 */
/**
 * Переклад чернетки українською (Марко 22.10, таск 532076ec: «щоб лідгену було легше зрозуміти,
 * про що мова»). Лише для читання — надсилається текст мовою ліда. Той самий текст до моделі вдруге
 * не йде: переклад тримається в пам'яті сервера (до 500 текстів).
 */
const translations = new Map();
export const TRANSLATE_MAX = 4000;
export async function translateDraft({ text, to = "uk", writer }) {
  const source = String(text || "").trim();
  const target = ["uk", "en", "ru"].includes(to) ? to : "uk";
  if (!source) throw refuse("Немає тексту для перекладу.", 400);
  if (source.length > TRANSLATE_MAX) throw refuse(`Задовгий текст: до ${TRANSLATE_MAX} знаків.`, 400);
  const cacheKey = target === "uk" ? source : `${target}\n${source}`;
  if (translations.has(cacheKey)) return { text: translations.get(cacheKey), cached: true };
  if (!writer?.translate) throw refuse("На цьому сервері немає моделі для перекладу.", 503);
  const translated = String(await writer.translate(source, target) || "").trim();
  if (!translated) throw refuse("Модель зараз не переклала — спробуйте ще раз.", 502);
  if (translations.size >= 500) translations.delete(translations.keys().next().value);
  translations.set(cacheKey, translated);
  // Переклад туди й назад збігається: правка лише в одному з двох полів не крутить текст колом.
  if (target === "uk") translations.set(`en\n${translated}`, source);
  return { text: translated, cached: false };
}

export async function handleTodayApi({ request, response, url, sendJson, readJson, viewer, writer }) {
  const path = url.pathname;
  if (path !== "/api/today" && !path.startsWith("/api/today/")) return false;
  const isAdmin = viewer?.role === "admin";
  try {
    if (request.method === "GET" && path === "/api/today") {
      const scope = isAdmin && url.searchParams.get("scope") === "all" ? "all" : "mine";
      const list = await cachedAnswer(`today|${viewer.id}|${viewer.email}|${scope}`, () => todayList({ viewerId: viewer.id, viewerEmail: viewer.email, scope }));
      sendJson(response, 200, { ...list, canSeeAll: isAdmin });
      return true;
    }
    if (request.method === "GET" && path === "/api/today/gate") {
      sendJson(response, 200, await cachedAnswer(`gate|${viewer.id}|${viewer.email}`, () => newContactsGate({ viewerId: viewer.id, email: viewer.email })));
      return true;
    }
    // Налаштування «нові контакти, коли є розмови» — по кожному лідгену (Налаштування → Команда).
    if (request.method === "GET" && path === "/api/today/new-contact-policy") {
      if (!isAdmin) throw refuse("Це налаштування бачить і змінює адміністратор.", 403);
      sendJson(response, 200, { policies: policyStore.read(), modes: NEW_CONTACT_MODES, limitMax: NEW_CONTACT_LIMIT_MAX });
      return true;
    }
    if (request.method === "POST" && path === "/api/today/new-contact-policy") {
      if (!isAdmin) throw refuse("Скільки нових контактів брати, вирішує адміністратор.", 403);
      const body = await readJson(request);
      const email = String(body?.email || "").trim().toLowerCase();
      if (!/^[^@\s]+@[^@\s]+$/.test(email)) throw refuse("Потрібна пошта лідгена.", 400);
      const next = { ...policyStore.read() };
      const rule = cleanNewContactPolicy(body);
      // «Як завжди» — це відсутність запису: так видно, у кого правило змінене.
      if (rule.mode === "gate") delete next[email];
      else next[email] = { ...rule, by: viewer.email || null, at: new Date().toISOString() };
      await policyStore.write(next);
      sendJson(response, 200, { policies: next });
      return true;
    }
    // Денна ємність лідгена (таск cdfe0440): бачить і змінює адміністратор (Налаштування → Команда).
    if (request.method === "GET" && path === "/api/today/capacity") {
      if (!isAdmin) throw refuse("Ємність лідгенів бачить і змінює адміністратор.", 403);
      sendJson(response, 200, { capacity: capacityStore.read(), replyHold: replyHoldStore.read(), defaultCapacity: DEFAULT_CAPACITY });
      return true;
    }
    if (request.method === "POST" && path === "/api/today/capacity") {
      if (!isAdmin) throw refuse("Ємність лідгена змінює адміністратор.", 403);
      const body = await readJson(request);
      const email = String(body?.email || "").trim().toLowerCase();
      if (!/^[^@\s]+@[^@\s]+$/.test(email)) throw refuse("Потрібна пошта лідгена.", 400);
      const next = { ...capacityStore.read() };
      if (body?.capacity !== undefined) {
        const value = cleanCapacity(body.capacity);
        if (value === DEFAULT_CAPACITY) delete next[email];
        else next[email] = value;
        await capacityStore.write(next);
      }
      const hold = { ...replyHoldStore.read() };
      if (typeof body?.replyHold === "boolean") {
        if (body.replyHold) hold[email] = true;
        else delete hold[email];
        await replyHoldStore.write(hold);
      }
      reconcileSoon(500);
      sendJson(response, 200, { capacity: next, replyHold: hold, defaultCapacity: DEFAULT_CAPACITY });
      return true;
    }
    // Розмова без контакту CRM (блок «Без контакту CRM»): прив'язати до контакту, щоб у неї
    // з'явився пінг. Пише той, хто веде акаунт, або адміністратор.
    if (request.method === "POST" && path === "/api/today/tie") {
      const body = await readJson(request);
      const accountId = String(body?.accountId || "");
      const threadKey = String(body?.threadKey || "");
      if (!accountId || !threadKey) throw refuse("Потрібні accountId і threadKey розмови.", 400);
      if (!isAdmin && leadgenOf(accountId) !== viewer.id) throw refuse("Цей акаунт веде інша людина.", 403);
      const account = await loadAccount(accountId);
      if (!account) throw refuse("Акаунт не знайдено.", 404);
      const tied = await tieThread({ account, threadKey, link: typeof body?.link === "string" ? body.link.slice(0, 300) : "" });
      if (!tied.ok) {
        sendJson(response, tied.status, { error: tied.error, needsLink: Boolean(tied.needsLink) });
        return true;
      }
      // Одразу звірка: розмова тепер має контакт, і їй належить пінг «Відповісти».
      // Звірка, що вже йшла, могла прочитати розмови до прив'язки: дочекатись її і звірити наново.
      if (running) await running.catch(() => {});
      await freshGather({ force: true });
      sendJson(response, 200, { ok: true, contactId: tied.contactId, created: tied.created, crmUrl: `${CRM_CONTACT_URL}/contacts/${tied.contactId}` });
      return true;
    }
    if (request.method === "POST" && path === "/api/today/not-lead") {
      const body = await readJson(request);
      const ids = Array.isArray(body?.contactIds) ? body.contactIds : [body?.contactId];
      if (ids.length > 1 && !isAdmin) throw refuse("Пачкою розбирає адміністратор.", 403);
      const result = await forEachOf(ids, (contactId) => markNotLead({ contactId, basis: String(body?.basis || ""), viewer }));
      if (!result.done.length && result.failed.length === 1) throw refuse(result.failed[0].error, 400);
      reconcileSoon(500);
      sendJson(response, 200, result);
      return true;
    }
    if (request.method === "POST" && path === "/api/today/postpone") {
      if (!isAdmin) throw refuse("Пачкою переносить адміністратор.", 403);
      const body = await readJson(request);
      const result = await forEachOf(body?.pingIds, (pingId) => setManualPing({ pingId, when: body?.when, viewer }));
      sendJson(response, 200, result);
      return true;
    }
    // Коли нагадувати тим, хто мовчить: бачать усі, змінює адміністратор (власник 20.10: «зробити ці поля редагованими»).
    if (request.method === "GET" && path === "/api/today/ping-steps") {
      const steps = currentPingSteps();
      sendJson(response, 200, { steps: steps.warm, coldSteps: steps.cold, defaults: DEFAULT_PING_STEPS, coldDefaults: DEFAULT_COLD_PING_STEPS, laterDays: LATER_DAYS, canEdit: isAdmin });
      return true;
    }
    if (request.method === "POST" && path === "/api/today/ping-steps") {
      if (!isAdmin) throw refuse("Коли нагадувати, вирішує адміністратор.", 403);
      const body = await readJson(request);
      const steps = Array.isArray(body?.steps) ? body.steps.map(Number) : null;
      // Без `coldSteps` (старий клієнт) холодні лишаються, як були.
      const coldSteps = Array.isArray(body?.coldSteps) ? body.coldSteps.map(Number) : currentPingSteps("cold");
      if (!isPingSteps(steps) || !isPingSteps(coldSteps)) throw refuse("Від 1 до 6 нагадувань, кожне — від 1 до 30 робочих днів.", 400);
      await pingStepsStore.write({ cold: coldSteps, warm: steps });
      usePingSteps({ cold: coldSteps, warm: steps });
      reconcileSoon(500);
      const saved = currentPingSteps();
      sendJson(response, 200, { steps: saved.warm, coldSteps: saved.cold });
      return true;
    }
    if (request.method === "POST" && path === "/api/today/translate") {
      const body = await readJson(request);
      sendJson(response, 200, await translateDraft({ text: body?.text, to: body?.to, writer }));
      return true;
    }
    if (request.method === "GET" && path === "/api/today/contact") {
      sendJson(response, 200, await contactSide({ contactId: url.searchParams.get("contactId"), viewer }));
      return true;
    }
    if (request.method === "GET" && path === "/api/today/item") {
      sendJson(response, 200, await todayItem({ pingId: String(url.searchParams.get("pingId") || ""), viewer }));
      return true;
    }
    if (request.method === "POST" && path === "/api/today/draft") {
      const body = await readJson(request);
      sendJson(response, 200, { draft: await todayDraft({ pingId: String(body?.pingId || ""), viewer, force: Boolean(body?.force), writer }) });
      return true;
    }
    if (request.method === "POST" && path === "/api/today/ping") {
      const body = await readJson(request);
      const result = await setManualPing({ pingId: String(body?.pingId || ""), contactId: String(body?.contactId || ""), when: body?.when, call: Boolean(body?.call), viewer });
      sendJson(response, 200, result);
      return true;
    }
    // Хто веде які акаунти: читають усі, змінює адміністратор (у картці акаунта на «Прогріві»).
    if (request.method === "GET" && path === "/api/today/leadgens") {
      const people = await crm.from("profiles").select("id,email,role").order("email").rows().catch(() => []);
      sendJson(response, 200, { leadgens: leadgenStore.read(), people: people.map(({ id, email }) => ({ id, email })), canEdit: isAdmin });
      return true;
    }
    if (request.method === "POST" && path === "/api/today/leadgens") {
      if (!isAdmin) throw refuse("Хто веде акаунт, позначає адміністратор.", 403);
      const body = await readJson(request);
      const accountId = String(body?.accountId || "").trim();
      const userId = String(body?.userId || "").trim();
      if (!accountId) throw refuse("Потрібен акаунт.", 400);
      if (userId) {
        const [person] = await crm.from("profiles").select("id").eq("id", userId).limit(1).rows();
        if (!person) throw refuse("Такого користувача в CRM немає.", 400);
      }
      const next = { ...leadgenStore.read() };
      if (userId) next[accountId] = userId;
      else delete next[accountId];
      await leadgenStore.write(next);
      reconcileSoon(500);
      sendJson(response, 200, { leadgens: next });
      return true;
    }
    // Етап 2/6: відкриті діалоги з 01.08 — лише адміністратор.
    if (path.startsWith("/api/today/open-dialogs")) {
      if (!isAdmin) throw refuse("Імпорт відкритих діалогів — для адміністратора.", 403);
      if (request.method === "GET" && path === "/api/today/open-dialogs") {
        const counts = new Map();
        for (const id of Object.values(leadgenStore.read())) counts.set(id, (counts.get(id) || 0) + 1);
        const defaultAssignee = [...counts.entries()].sort((left, right) => right[1] - left[1])[0]?.[0] || null;
        const people = await crm.from("profiles").select("id,email").order("email").rows().catch(() => []);
        sendJson(response, 200, { ...(await openDialogs()), people, defaultAssignee });
        return true;
      }
      if (request.method === "POST" && path === "/api/today/open-dialogs/suggest") {
        if (!writer?.classify) throw refuse("На цьому сервері немає моделі — лишаються пропозиції за правилом.", 503);
        const started = await suggestOpenDialogs({ classify: writer.classify });
        sendJson(response, 200, { job: { done: started.done, total: started.total, running: started.running, failed: started.failed } });
        return true;
      }
      if (request.method === "POST" && path === "/api/today/open-dialogs/accept") {
        const body = await readJson(request);
        const result = await acceptOpenDialogs({ items: body?.items, assignee: String(body?.assignee || "") });
        reconcileSoon(500);
        sendJson(response, 200, result);
        return true;
      }
    }
    if (request.method === "GET" && path === "/api/today/archive") {
      sendJson(response, 200, await archiveView({ viewer, scope: isAdmin && url.searchParams.get("scope") === "all" ? "all" : "mine" }));
      return true;
    }
    if (request.method === "POST" && path === "/api/today/archive") {
      if (!isAdmin) throw refuse("В архів переносить адміністратор.", 403);
      const body = await readJson(request);
      sendJson(response, 200, await archiveApply({ pingIds: body?.pingIds, viewer }));
      return true;
    }
    if (request.method === "POST" && path === "/api/today/archive/restore") {
      const body = await readJson(request);
      const ids = Array.isArray(body?.pingIds) ? body.pingIds : [body?.pingId];
      if (ids.length > 1 && !isAdmin) throw refuse("Пачкою повертає адміністратор.", 403);
      // Один пінг: відмова йде зі своїм кодом (чужий, не в архіві, у контакту вже є відкритий).
      const result = ids.length === 1
        ? { done: [{ id: String(ids[0]), ...(await archiveRestore({ pingId: ids[0], viewer })) }], failed: [] }
        : await forEachOf(ids, (pingId) => archiveRestore({ pingId, viewer }));
      reconcileSoon(500);
      sendJson(response, 200, result);
      return true;
    }
    if (request.method === "POST" && path === "/api/today/status") {
      const body = await readJson(request);
      sendJson(response, 200, await setContactStatus({ contactId: body?.contactId, status: body?.status, exitReason: body?.exitReason || "", viewer }));
      return true;
    }
    if (request.method === "POST" && path === "/api/today/refresh") {
      sendJson(response, 200, { reconciled: await reconcilePings() });
      return true;
    }
    sendJson(response, 404, { error: "Невідомий маршрут «Сьогодні»." });
    return true;
  } catch (error) {
    const status = Number(error?.statusCode || 0) || 500;
    if (status >= 500) console.error("[today]", error);
    sendJson(response, status, { error: status >= 500 ? `Не вдалося: ${error.message}` : error.message });
    return true;
  }
}
