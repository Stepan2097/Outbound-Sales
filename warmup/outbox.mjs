import { stopText } from "../triage/stops.mjs";
import { anty } from "./db.mjs";
import { SESSION_WINDOW, insideWindow } from "./schedule.mjs";
import { sendCheckOn } from "./store.mjs";

/**
 * Replies written in the portal, waiting for the account to send them.
 *
 * The portal owns no browser, so a reply cannot be sent from here: it is asked
 * for, and the account sends it from its own session — the same session that
 * reads the inbox, once a day, inside the window. That is a choice and not a
 * limitation to be fixed later: opening a warming account's browser the moment
 * somebody presses a button is an unscheduled session, which is the one signal
 * the rest of this folder exists to avoid, and a message typed out of nowhere
 * is the signal that gets an account restricted. A reply goes out the way a
 * person's would — in the morning, from the account, typed — and the page says
 * when.
 *
 * Like messages, replies live in `wl_events` (see `inbox.mjs` for why), and like
 * every row there they are never rewritten: a reply is `outbox.queued`, and what
 * happens to it is a second row that points back at it (`meta.replyId`). The
 * newest of those decides where it stands.
 *
 * What is refused here, and why:
 *
 * - Nothing that is not an answer. A thread in which nobody has written to the
 *   account is a cold message, which has its own allowance, its own copy rules
 *   and its own place in «Прогрів»; this is for replying to somebody who wrote.
 * - More than a few at a time, and more than a day's worth, on an account whose
 *   person check before sending is off. Where it is on, the queue is long (таск
 *   fdabe6af): what is careful is the sending, one message at a time and never
 *   past the day's limit, not the approving.
 * - A reply that waited so long that the conversation has moved on. It is shown
 *   as not sent, and nothing sends it.
 */

export const QUEUED = "outbox.queued";
export const SENT = "outbox.sent";
export const FAILED = "outbox.failed";
export const CANCELLED = "outbox.cancelled";
/** Не зараз: стан людини не прочитався. Відповідь і далі чекає, рядок лише каже чому (таск cb090f7b). */
export const HELD = "outbox.held";
/** Агент дістав текст і набирає: з цієї миті повідомлення могло піти, навіть коли сесія впала й нічого не сказала (таск fdabe6af). */
export const STARTED = "outbox.started";
export const OUTBOX_TYPES = [QUEUED, SENT, FAILED, CANCELLED, HELD, STARTED];

/** Скільки притримана відповідь не йде в план: інакше кожен збій CRM відкривав би браузер акаунта знов і знов. */
export const HOLD_RETRY_MS = 30 * 60 * 1000;

/**
 * The reply's own text is private, like a message's, and the audit log has no
 * business listing it. The rows saying what happened to it carry no text and
 * stay visible: a send that failed is something somebody may need to act on.
 */
export const OUTBOX_AUDIT_HIDDEN = [QUEUED];

/** LinkedIn allows far more; a reply this long is not a reply. */
export const REPLY_LIMIT = 2000;

/** How many may wait on one account at once. */
export const WAITING_PER_ACCOUNT = 5;

/** What an account is asked to send in one session. */
export const REPLIES_PER_SESSION = 3;

/** How long a reply keeps waiting before it is let go: after this the conversation has moved on. */
export const EXPIRES_AFTER_MS = 72 * 60 * 60 * 1000;

// ── Довга черга (таск fdabe6af) ───────────────────────────────────────────
//
// Діє на акаунті, де ввімкнено перевірку людини перед відправкою: лише вона помічає, що людина
// відповіла, поки її повідомлення чекало. На решті все як було: до п'яти в черзі, кілька за сесію.

/** Найменший проміжок між двома відправками акаунта. Рахується з бази, тож діє й після перезапуску. */
export const SEND_GAP_MS = 5 * 60_000;
/** Агент почав набирати й замовк: стільки чекаємо, перш ніж акаунт узагалі щось надсилатиме. */
export const STARTED_WAIT_MS = 10 * 60_000;
/** Повтор того самого питання в цей час: це той самий агент, до якого не дійшла відповідь. */
const ASKED_AGAIN_MS = 60_000;
/** Для приблизного часу: до першої відправки, і між сусідніми разом із сесією браузера й паузою після неї. */
const FIRST_SLOT_MS = 4 * 60_000;
const SLOT_MS = 10 * 60_000;

/** How long a reply that is done stays on the conversation before it goes. */
const DONE_STAYS_MS = 48 * 60 * 60 * 1000;

/** The most replies an account is asked to send in a day, sent and waiting together. */
export function repliesPerDay(env = process.env) {
  const configured = Number(env.INBOX_REPLIES_PER_DAY);
  return Number.isInteger(configured) && configured >= 1 && configured <= 50 ? configured : 10;
}

/** The text as it is compared: what LinkedIn shows is not what was typed, to the whitespace. */
export function sameText(left, right) {
  const flat = (value) => String(value ?? "").replace(/\s+/g, " ").trim().toLowerCase();
  return flat(left) === flat(right);
}

/** What was typed, cleaned the way it will be sent: no stray whitespace at the ends, no carriage returns. */
export function cleanReply(text) {
  return String(text ?? "").replace(/\r\n?/g, "\n").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

/**
 * Where a reply stands, from the rows about it.
 *
 * `waiting` until something happened to it; `sent`, `failed` and `cancelled`
 * are what happened; `expired` is a waiting one nobody got to in time. The
 * newest row decides, so a reply cancelled and then — by a stale agent — marked
 * sent still reads as the last thing that was said about it.
 */
export function deriveReplies(events, { nowMs = Date.now() } = {}) {
  const queued = events.filter((row) => row.type === QUEUED);
  const verdicts = new Map();
  const holds = new Map();
  const starts = new Map();
  for (const row of events) {
    if (row.type === QUEUED || !row.meta?.replyId) continue;
    if (row.type === STARTED) {
      const id = String(row.meta.replyId);
      if (!starts.has(id) || String(row.created_at) > starts.get(id)) starts.set(id, String(row.created_at));
      continue;
    }
    if (row.type === HELD) {
      const last = holds.get(String(row.meta.replyId));
      if (!last || String(row.created_at) > String(last.created_at)) holds.set(String(row.meta.replyId), row);
      continue;
    }
    const held = verdicts.get(String(row.meta.replyId));
    if (!held || String(row.created_at) > String(held.created_at)) verdicts.set(String(row.meta.replyId), row);
  }

  return queued.map((row) => {
    const verdict = verdicts.get(String(row.id)) ?? null;
    const hold = holds.get(String(row.id)) ?? null;
    const queuedAt = row.created_at;
    let state = "waiting";
    if (verdict?.type === SENT) state = "sent";
    else if (verdict?.type === FAILED) state = "failed";
    else if (verdict?.type === CANCELLED) state = "cancelled";
    else if (nowMs - Date.parse(queuedAt) > EXPIRES_AFTER_MS) state = "expired";
    return {
      id: String(row.id),
      accountId: row.account_id,
      // `reply` goes into a conversation that exists; `first` is the first
      // message to somebody who accepted, written on their profile, where there
      // is no conversation yet — its `threadKey` is `first:<outreachId>`, so the
      // per-conversation rules (one waiting copy of the same words) hold for it too.
      kind: row.meta?.kind === "first" ? "first" : "reply",
      outreachId: row.meta?.outreachId ? String(row.meta.outreachId) : null,
      linkedin: row.meta?.linkedin ?? null,
      threadKey: String(row.meta?.threadKey ?? ""),
      body: String(row.meta?.body ?? ""),
      participantName: row.meta?.participantName ?? null,
      queuedAt,
      state,
      at: verdict?.created_at ?? null,
      startedAt: starts.get(String(row.id)) ?? null,
      // Не пішла, бо не можна: агент її навіть не набирав.
      stopped: verdict?.meta?.stopped === true,
      // Стала в чергу під перевіркою: перевіряється, навіть коли перемикач потім вимкнули.
      checked: row.meta?.checked === true,
      // Чому не пішла; для тієї, що чекає, чому її притримано.
      reason: state === "failed" ? String(verdict?.meta?.reason ?? "") : (state === "waiting" && hold ? String(hold.meta?.reason ?? "") : null),
      heldAt: state === "waiting" && hold ? hold.created_at : null
    };
  }).sort((left, right) => String(left.queuedAt).localeCompare(String(right.queuedAt)));
}

/** Everything written about this account's replies, newest first, bounded like every listing here. */
async function eventsFor(accountId) {
  return anty.from("wl_events").select("id,account_id,type,meta,created_at")
    .eq("account_id", accountId).in("type", OUTBOX_TYPES)
    .order("created_at", { ascending: false }).limit(1000).rows();
}

/** This account's replies, oldest first, each with where it stands. */
export async function repliesOf(accountId, options = {}) {
  return deriveReplies(await eventsFor(accountId), options);
}

const LONGER = "Довша черга працює на акаунті, де ввімкнено перевірку людини перед відправкою («Прогрів»).";

/** Whether the account already sent a reply today — the one number the daily limit is counted by. */
function sentToday(replies, todayIso) {
  return replies.filter((reply) => reply.state === "sent" && String(reply.at || "").startsWith(todayIso)).length;
}

/** Коли акаунт може надсилати далі: п'ять хвилин від останньої спроби, а після обірваної десять. */
export function sendsAgainAt(replies) {
  return Math.max(0, ...replies.map((reply) => {
    if ((reply.state === "sent" || reply.state === "failed") && !reply.stopped) return Date.parse(reply.at) + SEND_GAP_MS;
    return reply.startedAt ? Date.parse(reply.startedAt) + STARTED_WAIT_MS : 0;
  }));
}

const isoDay = (ms) => new Date(ms).toISOString().slice(0, 10);

/** Найближча мить, коли вікно роботи акаунтів відкрите. */
function windowFrom(ms) {
  const at = new Date(ms);
  if (insideWindow(at)) return ms;
  const opens = new Date(ms);
  opens.setHours(SESSION_WINDOW.startHour, 0, 0, 0);
  if (opens.getTime() <= ms) opens.setDate(opens.getDate() + 1);
  return opens.getTime();
}

/** Погоджене сьогодні йде й увечері; те, що перейшло на інший день, чекає ранку, а не йде вночі. */
const opensFor = (reply, ms) => (isoDay(ms) === String(reply.queuedAt).slice(0, 10) ? ms : windowFrom(ms));

/**
 * Черга акаунта, як вона піде: `id → { place, at, late }`. Час приблизний: проміжок, денний ліміт і
 * години роботи враховано, черги інших акаунтів ні. `late`: до того часу мине три доби, і повідомлення не піде.
 */
export function queueTimes(replies, { nowMs = Date.now(), notBefore = 0 } = {}) {
  const limit = repliesPerDay();
  let cursor = Math.max(nowMs + FIRST_SLOT_MS, sendsAgainAt(replies), notBefore);
  let day = isoDay(nowMs);
  let used = sentToday(replies, day);
  const times = new Map();
  for (const [index, reply] of replies.filter((row) => row.state === "waiting").entries()) {
    let at = opensFor(reply, Math.max(cursor, reply.heldAt ? Date.parse(reply.heldAt) + HOLD_RETRY_MS : 0));
    if (isoDay(at) !== day) { day = isoDay(at); used = 0; }
    if (used >= limit) {
      at = windowFrom(Date.parse(`${day}T00:00:00.000Z`) + 24 * 60 * 60 * 1000);
      day = isoDay(at);
      used = 0;
    }
    const late = at > Date.parse(reply.queuedAt) + EXPIRES_AFTER_MS;
    times.set(reply.id, { place: index + 1, at: new Date(at).toISOString(), late });
    if (late) continue;
    used += 1;
    cursor = at + SLOT_MS;
  }
  return times;
}

/** Чи йде черга акаунта по одному, з перевіркою кожного. Перемикач вимкнули, а такі ще чекають: так само, доки не підуть. */
async function isPaced(accountId, waiting) {
  return waiting.some((reply) => reply.checked) || sendCheckOn(accountId);
}

/**
 * Put a reply in the queue.
 *
 * Idempotent on what the person sees: the same words for the same conversation
 * while one is already waiting is that one, not a second — a double click, or a
 * page that re-sent after a timeout, must not put the same message into the
 * account twice.
 */
export async function queueReply({
  accountId, threadKey, text, participantName = null, todayIso, nowMs = Date.now(), kind = "reply", outreachId = null, linkedin = null, notBefore = 0
}) {
  const body = cleanReply(text);
  if (!body) return { ok: false, status: 400, error: "Напишіть, що відповісти." };
  if (body.length > REPLY_LIMIT) {
    return { ok: false, status: 400, error: `Відповідь задовга: ${body.length} з ${REPLY_LIMIT} символів.` };
  }

  const replies = await repliesOf(accountId, { nowMs });
  const waiting = replies.filter((reply) => reply.state === "waiting");

  const same = waiting.find((reply) => reply.threadKey === threadKey && sameText(reply.body, body));
  if (same) return { ok: true, reply: same, duplicate: true };

  const checked = await sendCheckOn(accountId);
  if (checked) {
    // Не встигне за три доби: кажемо тепер, а не мовчки не надсилаємо потім.
    const mine = { id: "next", state: "waiting", queuedAt: new Date(nowMs).toISOString(), body };
    const own = queueTimes([...replies, mine], { nowMs, notBefore }).get("next");
    if (own.late) {
      return {
        ok: false, status: 429,
        error: `Черга цього акаунта вже задовга: попереду ${waiting.length}, за добу йде до ${repliesPerDay()}. Повідомлення чекало б понад три доби, а таке вже не надсилаємо. Поставте його завтра або скасуйте зайві.`
      };
    }
  }
  if (!checked && waiting.length >= WAITING_PER_ACCOUNT) {
    return {
      ok: false, status: 429,
      error: `З цього акаунта вже чекає ${waiting.length} відповідей — вони йдуть по кілька за сесію. Дочекайтесь, поки підуть, або скасуйте зайві. ${LONGER}`
    };
  }
  const limit = repliesPerDay();
  if (!checked && sentToday(replies, todayIso) + waiting.length >= limit) {
    return {
      ok: false, status: 429,
      error: `Ліміт на добу — ${limit} відповідей з одного акаунта, і його вже вибрано (надіслані й ті, що чекають). Далі завтра. ${LONGER}`
    };
  }

  const [made] = await anty.from("wl_events").insert({
    account_id: accountId,
    level: "info",
    type: QUEUED,
    message: "Reply queued",
    meta: {
      threadKey, body, participantName, length: body.length, ...(checked ? { checked: true } : {}),
      ...(kind === "first" ? { kind: "first", outreachId: String(outreachId), linkedin } : {})
    }
  }).select("id,created_at").rows();
  if (!made?.id) throw new Error("The database did not say which reply it stored");
  return {
    ok: true, duplicate: false,
    reply: {
      id: String(made.id), accountId, threadKey, body, participantName,
      kind: kind === "first" ? "first" : "reply", outreachId: kind === "first" ? String(outreachId) : null,
      linkedin: kind === "first" ? linkedin : null,
      queuedAt: made.created_at ?? new Date(nowMs).toISOString(), state: "waiting", at: null, reason: null
    }
  };
}

/** One reply of this account, or null — an id from another account is not one. */
export async function replyOf(accountId, replyId, options = {}) {
  return (await repliesOf(accountId, options)).find((reply) => reply.id === String(replyId)) ?? null;
}

const forJournal = (reply, reason) => `${reply.participantName || "Повідомлення"}: ${reason}`;

async function note(accountId, type, replyId, message, meta = {}) {
  await anty.from("wl_events").insert({
    account_id: accountId,
    level: type === FAILED || type === HELD ? "warn" : "info",
    type,
    message,
    meta: { replyId: String(replyId), ...meta }
  }).rows();
}

/**
 * Take a reply back, or put away one that did not go. Only what is not already
 * sent: a reply that has gone out cannot be taken back from here, and saying
 * that is the point of refusing.
 */
export async function cancelReply(accountId, replyId, options = {}) {
  const reply = await replyOf(accountId, replyId, options);
  if (!reply) return { ok: false, status: 404, error: "Такої відповіді немає." };
  if (reply.state === "sent") return { ok: false, status: 409, error: "Ця відповідь уже надіслана — її не скасувати." };
  if (reply.state === "cancelled") return { ok: true, reply };
  await note(accountId, CANCELLED, replyId, "Reply cancelled");
  return { ok: true, reply: { ...reply, state: "cancelled" } };
}

/**
 * What the account is asked to send in this session: the oldest waiting, not
 * more than the session's share, and never past the day's limit. Empty while
 * paused or when told so — the caller decides that, this only counts.
 */
export async function repliesToSend(accountId, { todayIso, nowMs = Date.now() } = {}) {
  const replies = await repliesOf(accountId, { nowMs });
  const waiting = replies.filter((reply) => reply.state === "waiting");
  const room = Math.max(0, repliesPerDay() - sentToday(replies, todayIso));
  const ready = waiting.filter((reply) => !reply.heldAt || nowMs - Date.parse(reply.heldAt) >= HOLD_RETRY_MS);
  const paced = waiting.length > 0 && await isPaced(accountId, waiting);
  const next = !paced ? ready.slice(0, Math.min(REPLIES_PER_SESSION, room))
    : sendsAgainAt(replies) > nowMs ? []
      : ready.filter((reply) => opensFor(reply, nowMs) <= nowMs).slice(0, Math.min(1, room));
  return {
    toSend: next,
    paced,
    waiting: waiting.length,
    sentToday: sentToday(replies, todayIso),
    perDay: repliesPerDay()
  };
}

// Пряме прохання не писати. Просте «not interested» сюди не входить: людина з команди його бачила
// і може свідомо чемно відповісти. «Не пишіть на пошту, краще тут» теж не відмова.
const ASKED_TO_STOP = [
  /(?<!\b(?:i|we|they)\s)\b(?:do not|don['’]?t|please stop|stop|quit|never)\s+(?:ever\s+)?(?:writ(?:e|ing)|contact(?:ing)?|messag(?:e|ing)|text(?:ing)?|reach(?:ing)? out|bother(?:ing)?|spam(?:ming)?)(?:\s+(?:to\s+)?(?:me|us))?\b(?!\s+(?:(?:by|via|to|on|at)\s+)?(?:my\s+)?e-?mail)/i,
  /\b(?:unsubscribe|leave me alone|remove me from|take me off)\b/i,
  /(?:^|[^\p{L}])не\s+(?:пишіть|пиши|турбуйте|турбуй|надсилайте|пишите|беспокойте|беспокой|присылайте)(?![\p{L}])(?!\s+(?:мені\s+|мне\s+)?на\s+(?:пошту|почту|e-?mail))/iu
];

/** Чи просить людина більше їй не писати. */
export function asksToStop(text) {
  return ASKED_TO_STOP.some((pattern) => pattern.test(String(text ?? "")));
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Спільний стоп за статусом CRM (triage/stops.mjs, таск 37e029cb): діє на кожному акаунті, і там, де
 * перевірку людини перед відправкою вимкнено. «Дзвінок» спиняє вступне повідомлення, а живу розмову ні:
 * у ній дзвінок і підтверджують. Виняток: відповідь стала в чергу раніше, ніж дзвінок призначили.
 */
export function statusStop({ kind }, person) {
  const stopped = (person.statuses || []).find((status) => stopText(status)
    && (status !== "booked_call" || kind === "first" || person.bookedSince));
  if (stopped === "booked_call" && kind !== "first") {
    return "не надсилаємо, бо дзвінок призначили, поки повідомлення чекало. Якщо воно досі потрібне, надішліть його ще раз.";
  }
  return stopped ? stopText(stopped) : null;
}

/**
 * Чому цій людині зараз не пишемо: «не надсилаємо, бо…», або null, коли можна (таск cb090f7b).
 *
 * `person`, яким він є цієї миті (його читає `api.mjs`):
 *   statuses      статуси контакту в CRM;
 *   bookedSince   для відповіді: «Дзвінок» поставлено, поки вона чекала;
 *   outreachStatus  для першого повідомлення: де стоїть запрошення (null: рядка вже немає);
 *   wrote         для першого повідомлення: людина вже писала комусь із нас;
 *   messages      для відповіді: розмова від найстарішого, `{ direction, body }`;
 *   stored        для відповіді: ті самі повідомлення, `{ direction, storedAt, sentAt, sentAtReal }`.
 *
 * `queuedAt`: коли повідомлення поставили в чергу; без нього (саме ставлять) нового ще не могло бути.
 */
export function sendStop({ kind, queuedAt = null }, person) {
  const stopped = statusStop({ kind }, person);
  if (stopped) return stopped;
  if (kind === "first") {
    if (person.wrote || person.outreachStatus === "connected") {
      return "не надсилаємо, бо людина вже написала сама. Відповідайте в розмові, вступне повідомлення їй не потрібне.";
    }
    if (person.outreachStatus !== "accepted") {
      return "не надсилаємо, бо людина вже не у ваших контактах LinkedIn: запрошення відхилено, відкликано або прибрано.";
    }
    return null;
  }

  const messages = person.messages || [];
  // Останнє, що сказала людина, одним шматком: «не пишіть мені» і слідом «дякую» це одна відмова.
  let end = messages.length - 1;
  while (end >= 0 && messages[end].direction !== "in") end -= 1;
  for (let at = end; at >= 0 && messages[at].direction === "in"; at -= 1) {
    if (asksToStop(messages[at].body)) return "не надсилаємо, бо людина попросила більше їй не писати.";
  }

  if (queuedAt) {
    const before = (person.stored || []).filter((row) => row.storedAt <= queuedAt);
    const known = Math.max(0, ...before.map((row) => Date.parse(row.sentAt) || 0));
    // Важить, коли ми про неї дізнались: хто писав, її не бачив. Виняток: давня історія, дочитана пізніше.
    const news = (person.stored || []).some((row) => row.direction === "in" && row.storedAt > queuedAt
      && !(row.sentAtReal && known && Date.parse(row.sentAt) < known - DAY_MS));
    if (news) return "не надсилаємо, бо людина відповіла, поки повідомлення чекало. Прочитайте її відповідь і напишіть знову.";
  }
  return null;
}

/** Причина, з якою повідомлення лишається в черзі, коли стан людини не прочитався. */
export const NOT_READ = "не надсилаємо зараз, бо не вдалось перевірити людину в CRM і розмовах. Повідомлення чекає, акаунт спробує знову.";

/**
 * The agent asks, right before typing, whether this one still goes out. Asked
 * rather than assumed because the plan was cut minutes or hours earlier and a
 * person may have taken the reply back since — and a message typed after it was
 * cancelled is not something that can be undone.
 *
 * І ще раз питаємо про саму людину (таск cb090f7b): `readPerson(reply)` читає її стан цієї миті.
 * Відмовилась чи відповіла сама: повідомлення не йде, причина стає на ньому. Не прочиталось: не йде
 * зараз і чекає далі. Без `readPerson` дозволу немає. `check: false`: перевірку для
 * акаунта вимкнено, тож питаємо лише стоп за статусом CRM.
 */
export async function prepareReply(accountId, replyId, { todayIso, nowMs = Date.now(), readPerson = null, check = true } = {}) {
  const replies = await repliesOf(accountId, { nowMs });
  const reply = replies.find((row) => row.id === String(replyId)) ?? null;
  if (!reply || reply.state !== "waiting") return { allowed: false, reply, reason: reply ? reply.state : "unknown" };
  if (sentToday(replies, todayIso) >= repliesPerDay()) return { allowed: false, reply, reason: "limit" };

  const again = reply.startedAt && nowMs - Date.parse(reply.startedAt) < ASKED_AGAIN_MS;
  if (check && !again && sendsAgainAt(replies) > nowMs) return { allowed: false, reply, reason: "pace" };

  let stop = null;
  try {
    if (!readPerson) throw new Error("nobody to ask about the person");
    const person = await readPerson(reply);
    // Минула сесія впала вже після «Надіслати»: ті самі слова стоять у розмові, тож удруге не йде.
    if (check && reply.startedAt && !again && (person.ours || []).some((row) => row.storedAt > reply.startedAt && sameText(row.body, reply.body))) {
      await note(accountId, SENT, replyId, "Reply found in the conversation after a broken session", { found: true });
      return { allowed: false, reply: { ...reply, state: "sent" }, reason: "sent" };
    }
    stop = check ? sendStop(reply, person) : statusStop(reply, person);
  } catch (error) {
    console.error(`[outbox] ${accountId}: the person could not be checked — ${error.message}`);
    await note(accountId, HELD, replyId, forJournal(reply, NOT_READ), { reason: NOT_READ }).catch(() => {});
    return { allowed: false, reply, reason: NOT_READ };
  }
  if (stop) {
    await note(accountId, FAILED, replyId, forJournal(reply, stop), { reason: stop, stopped: true });
    return { allowed: false, reply, reason: stop };
  }
  if (check && !again) await note(accountId, STARTED, replyId, "Reply is being typed");
  return { allowed: true, reply, reason: null };
}

/**
 * Said by the agent after LinkedIn showed the message in the conversation —
 * never before. Only a waiting reply moves: a repeat is harmless and answers
 * what it answered, and a reply cancelled while it was being typed is still
 * recorded as sent, because it was.
 */
export async function markReplySent(accountId, replyId, options = {}) {
  const reply = await replyOf(accountId, replyId, options);
  if (!reply) return { ok: false, status: 404, error: "Такої відповіді немає." };
  if (reply.state === "sent") return { ok: true, reply, repeated: true };
  await note(accountId, SENT, replyId, "Reply sent");
  return { ok: true, reply: { ...reply, state: "sent" } };
}

/** Said by the agent when it could not send, or could not tell. The reason is shown to the person. */
export async function markReplyFailed(accountId, replyId, reason, options = {}) {
  const reply = await replyOf(accountId, replyId, options);
  if (!reply) return { ok: false, status: 404, error: "Такої відповіді немає." };
  if (reply.state === "sent") return { ok: true, reply, repeated: true };
  const why = String(reason || "без причини").replace(/\s+/g, " ").trim().slice(0, 300);
  await note(accountId, FAILED, replyId, `Reply not sent — ${why}`, { reason: why });
  return { ok: true, reply: { ...reply, state: "failed", reason: why } };
}

/**
 * What the conversation shows of its replies.
 *
 * Waiting and failed ones, so the person sees what is owed and what went wrong;
 * and sent ones until the message itself turns up among the stored ones — the
 * agent re-reads the conversation after sending, but when that read did not
 * happen the reply would otherwise vanish for up to a day, which reads as lost.
 * Cancelled ones are gone, and what is done and old is let go.
 */
export function visibleReplies(replies, messages = [], { nowMs = Date.now() } = {}) {
  return replies.filter((reply) => {
    if (reply.state === "cancelled") return false;
    if (reply.state === "waiting") return true;
    // Since when it has been in its present state: for one nobody got to, since
    // the moment it ran out, not since it was written.
    const since = reply.state === "expired"
      ? Date.parse(reply.queuedAt) + EXPIRES_AFTER_MS
      : Date.parse(reply.at || reply.queuedAt);
    if (nowMs - since > DONE_STAYS_MS) return false;
    if (reply.state !== "sent") return true;
    return !messages.some((message) => message.direction === "out"
      && sameText(message.body, reply.body)
      && Date.parse(message.sentAt || "") >= Date.parse(reply.queuedAt) - 5 * 60_000);
  });
}

/** The conversation key a first message is queued under: there is no LinkedIn thread yet. */
export function firstThreadKey(outreachId) {
  return `first:${outreachId}`;
}
