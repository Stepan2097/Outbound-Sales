// ESP 4 — how many, how often and when: limits, intervals and the window.
//
// Checklist (P0):
// - «Ліміт на сендера — сумарно по всіх кампаніях: ціль 35 на день, але
//   фактичний ліміт = етап рампи (5 → 10 → 15 → 20 → 25 → 30 → 35).»
// - «Ліміт на домен — сума сендерів домену ≤ ~105 на день.»
// - «Вікно відправки — Пн–Пт, 08:00–17:00 за часовим поясом одержувача.
//   Вихідні пропускаються.»
// - «Випадкові інтервали — 12–40 хв між листами одного сендера, без пачок на
//   початку години.»
// - «Без доганяння — пропущені листи не відправляються купою наступного дня,
//   а розподіляються в межах звичайного ліміту.»
//
// `sendDecision` is the one question the sequence (ESP 5) asks before every
// letter: may this sender write to this person now — and if not, why, and
// from when. It reads the day's sends from the ESP journal (ESP 9), so every
// campaign counts against the same sender and the same domain.
//
// There is no backlog anywhere in here: a day's limit is the day's limit,
// whatever was not sent yesterday. A queue of a hundred letters on Monday
// morning still goes out five, ten, fifteen at a time.

import { createHash } from "node:crypto";

import { isHoliday } from "./holidays.mjs";

// Owner 05.11: «кожного дня піднімають і давай на 3 до 25» — start 5, +3 a
// working day, top 25 (it was +5 a week to 35).
export const RAMP_LIMITS = [5, 8, 11, 14, 17, 20, 23, 25];
/** A stage written under the old ramp (10, 15, 30…) is read as the new stage just below it. */
export function rampStageOf(value) {
  const stage = Number(value);
  return RAMP_LIMITS.filter((step) => step <= stage).at(-1) ?? RAMP_LIMITS[0];
}
export const SENDER_DAILY_CAP = 35;
export const DOMAIN_DAILY_LIMIT = 105;
/**
 * Mail providers' own domains: twenty-six @gmail.com mailboxes are twenty-six
 * people's reputations, not one domain's — Gmail judges each one alone — so
 * the domain's daily limit is for our own domains only (13.10).
 */
export const PUBLIC_MAIL_DOMAINS = new Set(["gmail.com", "googlemail.com", "outlook.com", "hotmail.com", "live.com", "msn.com", "yahoo.com", "icloud.com", "me.com", "proton.me", "protonmail.com", "aol.com", "gmx.com", "zoho.com", "ukr.net"]);
export const WINDOW = { startHour: 8, endHour: 17 };
export const GAP_MINUTES = { min: 12, max: 40 };
// The day a limit counts in: ours. The window is the recipient's.
export const COUNTING_ZONE = "Europe/Kyiv";

/**
 * Where a country's working day happens. A country with several zones lists
 * the ones its business runs in; a letter goes only while it is 08–17 in all
 * of them — so a US lead is written to when it is working hours on both
 * coasts, never at 07:00 in California.
 */
const COUNTRY_ZONES = {
  "united states": ["America/New_York", "America/Chicago", "America/Denver", "America/Los_Angeles"],
  canada: ["America/Toronto", "America/Winnipeg", "America/Edmonton", "America/Vancouver"],
  mexico: ["America/Mexico_City", "America/Tijuana"],
  brazil: ["America/Sao_Paulo", "America/Manaus"],
  argentina: ["America/Argentina/Buenos_Aires"], chile: ["America/Santiago"], colombia: ["America/Bogota"],
  peru: ["America/Lima"], ecuador: ["America/Guayaquil"], uruguay: ["America/Montevideo"], paraguay: ["America/Asuncion"],
  bolivia: ["America/La_Paz"], venezuela: ["America/Caracas"], "costa rica": ["America/Costa_Rica"], panama: ["America/Panama"],
  guatemala: ["America/Guatemala"], "dominican republic": ["America/Santo_Domingo"], "puerto rico": ["America/Puerto_Rico"],
  "united kingdom": ["Europe/London"], ireland: ["Europe/Dublin"], portugal: ["Europe/Lisbon"], spain: ["Europe/Madrid"],
  france: ["Europe/Paris"], belgium: ["Europe/Brussels"], netherlands: ["Europe/Amsterdam"], luxembourg: ["Europe/Luxembourg"],
  germany: ["Europe/Berlin"], austria: ["Europe/Vienna"], switzerland: ["Europe/Zurich"], italy: ["Europe/Rome"], malta: ["Europe/Malta"],
  denmark: ["Europe/Copenhagen"], norway: ["Europe/Oslo"], sweden: ["Europe/Stockholm"], finland: ["Europe/Helsinki"], iceland: ["Atlantic/Reykjavik"],
  poland: ["Europe/Warsaw"], czechia: ["Europe/Prague"], slovakia: ["Europe/Bratislava"], hungary: ["Europe/Budapest"],
  slovenia: ["Europe/Ljubljana"], croatia: ["Europe/Zagreb"], serbia: ["Europe/Belgrade"], "bosnia and herzegovina": ["Europe/Sarajevo"],
  montenegro: ["Europe/Podgorica"], "north macedonia": ["Europe/Skopje"], albania: ["Europe/Tirane"], kosovo: ["Europe/Belgrade"],
  romania: ["Europe/Bucharest"], bulgaria: ["Europe/Sofia"], greece: ["Europe/Athens"], cyprus: ["Asia/Nicosia"], turkey: ["Europe/Istanbul"],
  ukraine: ["Europe/Kyiv"], moldova: ["Europe/Chisinau"], estonia: ["Europe/Tallinn"], latvia: ["Europe/Riga"], lithuania: ["Europe/Vilnius"],
  georgia: ["Asia/Tbilisi"], armenia: ["Asia/Yerevan"], azerbaijan: ["Asia/Baku"], kazakhstan: ["Asia/Almaty"], uzbekistan: ["Asia/Tashkent"],
  russia: ["Europe/Moscow"], belarus: ["Europe/Minsk"], israel: ["Asia/Jerusalem"], "united arab emirates": ["Asia/Dubai"], "saudi arabia": ["Asia/Riyadh"],
  qatar: ["Asia/Qatar"], bahrain: ["Asia/Bahrain"], kuwait: ["Asia/Kuwait"], oman: ["Asia/Muscat"], jordan: ["Asia/Amman"], lebanon: ["Asia/Beirut"],
  egypt: ["Africa/Cairo"], morocco: ["Africa/Casablanca"], tunisia: ["Africa/Tunis"], nigeria: ["Africa/Lagos"], ghana: ["Africa/Accra"],
  kenya: ["Africa/Nairobi"], "south africa": ["Africa/Johannesburg"], india: ["Asia/Kolkata"], pakistan: ["Asia/Karachi"], bangladesh: ["Asia/Dhaka"],
  "sri lanka": ["Asia/Colombo"], nepal: ["Asia/Kathmandu"], singapore: ["Asia/Singapore"], malaysia: ["Asia/Kuala_Lumpur"], thailand: ["Asia/Bangkok"],
  vietnam: ["Asia/Ho_Chi_Minh"], philippines: ["Asia/Manila"], indonesia: ["Asia/Jakarta", "Asia/Makassar"], "hong kong": ["Asia/Hong_Kong"],
  taiwan: ["Asia/Taipei"], china: ["Asia/Shanghai"], japan: ["Asia/Tokyo"], "south korea": ["Asia/Seoul"], australia: ["Australia/Sydney", "Australia/Adelaide", "Australia/Perth"],
  "new zealand": ["Pacific/Auckland"], gibraltar: ["Europe/Gibraltar"], "isle of man": ["Europe/Isle_of_Man"], curacao: ["America/Curacao"]
};

// What CRMs actually write in the country field, mapped to the names above.
const COUNTRY_ALIASES = {
  us: "united states", usa: "united states", "u.s.": "united states", "u.s.a.": "united states", "united states of america": "united states", сша: "united states",
  uk: "united kingdom", gb: "united kingdom", "great britain": "united kingdom", england: "united kingdom", scotland: "united kingdom", wales: "united kingdom", великобританія: "united kingdom",
  uae: "united arab emirates", emirates: "united arab emirates", оае: "united arab emirates", "czech republic": "czechia", чехія: "czechia",
  "korea, republic of": "south korea", korea: "south korea", "russian federation": "russia", росія: "russia", türkiye: "turkey", турція: "turkey",
  україна: "ukraine", польща: "poland", німеччина: "germany", іспанія: "spain", франція: "france", італія: "italy", бразилія: "brazil", мексика: "mexico",
  канада: "canada", ізраїль: "israel", кіпр: "cyprus", мальта: "malta", португалія: "portugal", нідерланди: "netherlands", естонія: "estonia",
  латвія: "latvia", литва: "lithuania", грузія: "georgia", казахстан: "kazakhstan", аргентина: "argentina", колумбія: "colombia", чилі: "chile", перу: "peru",
  "viet nam": "vietnam", holland: "netherlands", deutschland: "germany", españa: "spain", brasil: "brazil", méxico: "mexico", "perú": "peru"
};

// Owner 03.11 on people whose country is unknown: «робочий час по європі».
export const UNKNOWN_COUNTRY_ZONES = ["Europe/Berlin"];
/** The one schedule every cold letter goes by (05.11), whoever and wherever the recipient is. */
export const SEND_ZONES = UNKNOWN_COUNTRY_ZONES;

/**
 * Пояс кампанії (таск 956d368f): будь-який пояс IANA (Марко 17.11: «додати в список всі
 * таймзони, щоб ми мали можливість вибирати будь яку»), "" якщо порожній чи невідомий;
 * тоді кампанія шле за SEND_ZONES (Europe/Berlin). Скорочення на кшталт EST не беремо:
 * лише «Регіон/Місто» або UTC.
 */
export function cleanCampaignZone(zone) {
  const value = String(zone || "").trim();
  if (!value || value.length > 64 || !(value === "UTC" || /^[A-Za-z_]+\/[A-Za-z0-9_+\-/]+$/.test(value))) return "";
  return isZone(value) ? value : "";
}

/** За якими поясами шле кампанія: її власний або спільний розклад. */
export function sendZonesFor(campaign) {
  const own = cleanCampaignZone(campaign?.zone);
  return own ? [own] : SEND_ZONES;
}

export function zonesFor({ timezone = "", country = "" } = {}) {
  const zone = String(timezone || "").trim();
  if (zone && isZone(zone)) return [zone];
  const key = String(country || "").trim().toLowerCase();
  return COUNTRY_ZONES[COUNTRY_ALIASES[key] || key] || UNKNOWN_COUNTRY_ZONES;
}

function isZone(zone) {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

/** Weekday (1 = Monday … 7 = Sunday), hour and minute of an instant in a zone, and its date. */
// One formatter per zone: building one costs far more than using it, and the
// warm-up asks this for every journal line on every pass (03.11: 80 of 150 s of
// the portal's CPU went here, and the LinkedIn agents' calls timed out behind it).
const zoneFormats = new Map();
function zoneFormat(zone) {
  if (!zoneFormats.has(zone)) {
    zoneFormats.set(zone, new Intl.DateTimeFormat("en-US", {
      timeZone: zone, weekday: "short", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23"
    }));
  }
  return zoneFormats.get(zone);
}

// Та сама хвилина в тій самій зоні — та сама відповідь. Прогрів рахує день кожного свого запису журналу
// на кожному такті (11.12: десятки тисяч розборів дати за раз, сервер стояв).
const localMinutes = new Map();

export function localTime(instant, zone) {
  const ms = new Date(instant).getTime();
  const key = `${zone}|${Math.floor(ms / 60_000)}`;
  const kept = localMinutes.get(key);
  if (kept) return { ...kept };
  const parts = Object.fromEntries(zoneFormat(zone).formatToParts(instant).map((part) => [part.type, part.value]));
  const weekday = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 }[parts.weekday];
  const value = { weekday, hour: Number(parts.hour), minute: Number(parts.minute), date: `${parts.year}-${parts.month}-${parts.day}` };
  if (Number.isFinite(ms)) {
    if (localMinutes.size >= 200_000) localMinutes.clear();
    localMinutes.set(key, value);
  }
  return { ...value };
}

/**
 * Is it a working moment — Monday to Friday, 08:00–17:00, not a public
 * holiday of the recipient's country (ESP 17) — in every one of these zones?
 */
export function inWindow(instant, zones, country = "", window = WINDOW) {
  return zones.length > 0 && zones.every((zone) => {
    const time = localTime(instant, zone);
    return time.weekday <= 5 && time.hour >= window.startHour && time.hour < window.endHour && !isHoliday(country, time.date);
  });
}

/**
 * The next working moment for these zones, minute by minute in 15-minute
 * steps (two weeks at most — Christmas, a holiday and a weekend fit): when to
 * come back, not a promise of a send.
 */
export function nextWindowOpen(instant, zones, country = "", window = WINDOW) {
  if (!zones.length) return null;
  const start = Math.ceil(instant.getTime() / (15 * 60_000)) * 15 * 60_000;
  for (let at = start; at < start + 15 * 24 * 3600_000; at += 15 * 60_000) {
    if (inWindow(new Date(at), zones, country, window)) return new Date(at);
  }
  return null;
}

/** A number in [min, max] fixed by `seed`: the same question gets the same answer on every tick. */
export function seeded(seed, min, max) {
  const value = createHash("sha256").update(String(seed)).digest().readUInt32BE(0);
  return min + (value % (max - min + 1));
}

// Owner 03.11: «ліміт відправки листів я маю вибирати в інтерфейсі в стовпчику
// "Холодних листів"» — and then «орієнтуйся на той файл, Старт 5 на день, ціль
// 35. На домен краще не більше ~105» (the strategy, «Outbound-машина» §2–3):
// a mailbox starts at 5 a day and climbs (05.11: +3 a day, esp/ramp.mjs) up to 25; the number typed in the table is a ceiling over that.
// 05.11: the ramp tops at 25, so that is the ceiling until somebody sets one.
export const COLD_LIMIT_DEFAULT = RAMP_LIMITS.at(-1);

/** A mailbox's cold ceiling per day, as set on «Прогрів пошт» (35, the target, until somebody sets it). */
export function senderDailyLimit(sender) {
  const set = sender?.coldLimit;
  if (set === undefined || set === null || set === "") return COLD_LIMIT_DEFAULT;
  return Math.min(Math.max(0, Math.floor(Number(set)) || 0), SENDER_DAILY_CAP);
}

/** The cold letters a mailbox may send today, across all campaigns: its ramp stage (5 → 25), never above its ceiling. */
export function coldAllowance(sender) {
  return Math.min(senderDailyLimit(sender), rampStageOf(sender?.rampStage));
}

/**
 * The day's sends per sender and per domain, from the ESP journal. A letter
 * counts from the moment it is attempted (`message.sending`, or the mailbox
 * warm-up's `warmup.sending`) unless it failed — an attempt still in flight is a letter, or two ticks at once would
 * both see room for one more.
 */
export function sendLedger(entries, { now = new Date(), zone = COUNTING_ZONE } = {}) {
  const today = localTime(now, zone).date;
  // Cold letters and warm-up letters are counted apart (owner 14.10: a mailbox
  // that only warmed today has not used its cold limit). `today` is both, for
  // the gaps between letters; `cold` is what the ramp's limit is about.
  const failed = new Set(entries.filter((entry) => entry.type === "message.failed" || entry.type === "warmup.failed").map((entry) => entry.data?.sendingSeq));
  const senders = new Map();
  const domains = new Map();
  for (const entry of entries) {
    if ((entry.type !== "message.sending" && entry.type !== "warmup.sending") || failed.has(entry.seq)) continue;
    const from = String(entry.data?.from || "").toLowerCase();
    if (!from) continue;
    const at = new Date(entry.at);
    const row = senders.get(from) || { today: 0, cold: 0, warmup: 0, lastAt: null, coldDays: 0, coldDates: new Set() };
    if (!row.lastAt || at > row.lastAt) row.lastAt = at;
    const date = localTime(at, zone).date;
    // The days before today it wrote cold mail: how far its daily ramp has gone.
    if (entry.type === "message.sending" && date < today && !row.coldDates.has(date)) {
      row.coldDates.add(date);
      row.coldDays = row.coldDates.size;
    }
    if (date === today) {
      row.today += 1;
      const cold = entry.type === "message.sending";
      if (cold) row.cold += 1; else row.warmup += 1;
      // The domain's day is cold mail too.
      if (cold) {
        const domain = from.split("@")[1];
        domains.set(domain, (domains.get(domain) || 0) + 1);
      }
    }
    senders.set(from, row);
  }
  return { today, senders, domains };
}

/**
 * May `sender` write to `recipient` at `now`?
 *
 * `{ ok: true }` or `{ ok: false, reason, message, retryAt }`. `retryAt` is
 * when asking again makes sense (null when only a person can change the
 * answer). Limits are checked before the clock: a sender that is done for the
 * day is told so, not told to wait twelve minutes.
 */
export function sendDecision({ sender, recipient = {}, ledger, now = new Date(), domainLimit = DOMAIN_DAILY_LIMIT, window = WINDOW, purpose = "cold", spreadDay = true, zone = "" }) {
  const email = String(sender?.email || "").toLowerCase();
  const domain = email.split("@")[1] || "";
  const mine = ledger.senders.get(email) || { today: 0, cold: 0, warmup: 0, lastAt: null };
  const warmup = purpose === "warmup";
  // Cold mail answers to the mailbox's limit and its daily ramp; the warm-up to
  // its own plan (checked by the warm-up), with the sender's cap as a ceiling.
  const limit = warmup ? SENDER_DAILY_CAP : coldAllowance(sender);
  const used = warmup ? (mine.warmup ?? mine.today) : (mine.cold ?? mine.today);
  const tomorrow = () => nextCountingDay(now);

  if (used >= limit) {
    return refuse("sender_daily_limit", warmup
      ? `${email} сьогодні вже надіслав ${used} листів прогріву — більше не можна.`
      : `${email} сьогодні вже надіслав ${used} з ${limit} холодних листів (старт 5, щодня +3 до 25, якщо bounce до 2%; стеля ${senderDailyLimit(sender)}).`, tomorrow());
  }
  const domainToday = warmup ? 0 : ledger.domains.get(domain) || 0;
  if (domainToday >= domainLimit && !PUBLIC_MAIL_DOMAINS.has(domain)) {
    return refuse("domain_daily_limit", `Домен ${domain} сьогодні вже надіслав ${domainToday} з ${domainLimit}.`, tomorrow());
  }

  // Owner 05.11: «насрати на їхні часові пояси ми розсилаємо на пошти не
  // залежно де вони знаходяться» — one schedule for everybody, ours: weekdays,
  // European working hours. The recipient's zone, country and holidays no longer
  // hold a letter back. A campaign may keep its own zone (таск 956d368f): UK by London,
  // the US by New York; without one, ours.
  const own = cleanCampaignZone(zone);
  const zones = own ? [own] : SEND_ZONES;
  if (!inWindow(now, zones, "", window)) {
    const local = localTime(now, zones[0]);
    const reason = local.weekday > 5 ? "weekend" : "outside_window";
    const message = { weekend: "Вихідний: листи йдуть у будні.", outside_window: `Зараз не ${String(window.startHour).padStart(2, "0")}:00-${window.endHour}:00 за ${own ? `поясом ${own}` : "Європою"}: листи йдуть у цей час.` }[reason];
    return refuse(reason, message, nextWindowOpen(now, zones, "", window));
  }

  // Not straight at the window's opening, and never on the hour: the first
  // letter of a sender's day waits a few minutes picked for that sender and
  // day; every letter after it waits 12–40 minutes picked for that gap.
  if (!mine.lastAt || localTime(mine.lastAt, COUNTING_ZONE).date !== ledger.today) {
    const opened = windowOpenedAt(now, zones, window);
    const offset = seeded(`${email}|${ledger.today}|first`, 3, GAP_MINUTES.max);
    const from = new Date(opened.getTime() + offset * 60_000);
    if (now < from) return refuse("too_soon", "Перший лист дня — не одразу на відкритті вікна.", from);
  } else {
    // Cold mail is spread over the working day (owner 03.11: «кількість розділяється
    // на цілий день»): a mailbox's letters of the day sit about window ÷ its day's
    // letters apart, give or take a quarter — three a day, about three hours apart.
    const spread = warmup || !spreadDay ? 0 : Math.round(((window.endHour - window.startHour) * 60 / Math.max(1, limit)) * seeded(`${email}|${mine.lastAt.toISOString()}|spread`, 75, 125) / 100);
    const gap = Math.max(seeded(`${email}|${mine.lastAt.toISOString()}`, GAP_MINUTES.min, GAP_MINUTES.max), spread);
    const from = new Date(mine.lastAt.getTime() + gap * 60_000);
    if (now < from) return refuse("too_soon", `Між листами одного сендера — ${gap} хв.`, from);
  }
  return { ok: true, limit, sentToday: used, domainToday };
}

function refuse(reason, message, retryAt) {
  return { ok: false, reason, message, retryAt: retryAt ? retryAt.toISOString() : null };
}

/**
 * When today's window opened for these zones: the latest of their 08:00s.
 * Called only inside the window, so each zone's local hour is 08 or later.
 */
function windowOpenedAt(now, zones, window = WINDOW) {
  return new Date(Math.max(...zones.map((zone) => {
    const local = localTime(now, zone);
    return now.getTime() - ((local.hour - window.startHour) * 60 + local.minute) * 60_000 - now.getUTCSeconds() * 1000 - now.getUTCMilliseconds();
  })));
}

/** Midnight of the next day where the limits count. */
function nextCountingDay(now) {
  const today = localTime(now, COUNTING_ZONE).date;
  let at = now.getTime() + 60_000;
  while (localTime(new Date(at), COUNTING_ZONE).date === today) at += 15 * 60_000;
  // Back to the first minute of that day.
  while (localTime(new Date(at - 60_000), COUNTING_ZONE).date !== today) at -= 60_000;
  return new Date(at);
}
