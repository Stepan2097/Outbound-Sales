/**
 * Пошук профілю Facebook через Apify (таск c25283f7, власник 10.12: «шукати профілі фейсбук за допомогою
 * апіфай а не наших акаунтів»). Наші Facebook-профілі в Anty для пошуку більше не потрібні: сервер питає
 * пошуковик через актор Apify (Google Search Scraper), забирає з видачі адреси профілів, заголовки й
 * уривки, а звіряє їх із LinkedIn-даними людини той самий `social/facebook-match.mjs`.
 *
 * Тут лише чисті функції без мережі: запити пошуку й розбір видачі в кандидатів. Виклик актора
 * (ключ із секретів сервера) робить server.mjs.
 */
import { facebookNick } from "./facebook-match.mjs";

export const DEFAULT_FACEBOOK_SEARCH_ACTOR = "apify/google-search-scraper";

const clean = (value) => String(value ?? "").replace(/\s+/g, " ").trim();
const quote = (value) => `"${clean(value).replace(/["“”]/g, "")}"`;

/** Не профілі людей: розділи й службові адреси Facebook. */
const NOT_A_PROFILE = new Set([
  "pages", "groups", "public", "watch", "marketplace", "events", "posts", "photo", "photos", "videos", "video", "reel", "reels", "story.php",
  "stories", "share", "sharer", "sharer.php", "login", "help", "policies", "policy", "business", "ads", "gaming", "hashtag", "search", "l.php",
  "permalink.php", "plugins", "dialog", "tr", "about", "privacy", "legal", "careers", "fundraisers", "notes", "media", "friends", "directory",
  "lite", "recover", "r.php", "reg", "messages", "bookmarks", "me", "profile", "people", "pg", "page", "hashtag", "ads", "ad_campaign"
]);

/** Адреса профілю людини з видачі або "" (сторінки, групи, пости не беремо). */
export function profileUrl(raw) {
  let url;
  try { url = new URL(String(raw || "").replace(/^http:/i, "https:")); } catch { return ""; }
  if (!/(^|\.)facebook\.com$/i.test(url.hostname)) return "";
  const parts = url.pathname.split("/").filter(Boolean);
  if (!parts.length) return "";
  if (parts[0].toLowerCase() === "profile.php") {
    const id = url.searchParams.get("id");
    return /^\d{5,}$/.test(id || "") ? `https://www.facebook.com/profile.php?id=${id}` : "";
  }
  if (parts[0].toLowerCase() === "people" && parts.length >= 3 && /^\d{5,}$/.test(parts[2])) return `https://www.facebook.com/people/${parts[1]}/${parts[2]}/`;
  if (NOT_A_PROFILE.has(parts[0].toLowerCase())) return "";
  if (/^[a-z0-9.\-_]{3,60}$/i.test(parts[0])) return `https://www.facebook.com/${parts[0]}`;
  return "";
}

/** Імʼя з заголовка видачі: «Імʼя - Компанія | Facebook» → «Імʼя». */
export function nameFromTitle(title) {
  const head = clean(title).split(/\s+[|\-–—·]\s+/)[0];
  return clean(head.replace(/\s*\(.*?\)\s*$/, "").replace(/\bFacebook\b/gi, ""));
}

const grab = (text, pattern) => clean((text.match(pattern) || [])[1] || "").replace(/[.;,]+$/, "").slice(0, 120);

/** Що видно з уривка під заголовком: де живе, де вчився, де працює. */
export function factsFromSnippet(text) {
  const snippet = clean(text);
  const livesIn = grab(snippet, /\b(?:Lives|Lived) in ([^·|.]+)/i) || grab(snippet, /\bLiving in ([^·|.]+)/i);
  const from = grab(snippet, /\bFrom ([A-ZА-ЯІЇЄ][^·|.]+)/);
  const study = grab(snippet, /\b(?:Studied|Studies|Went to|Graduated from|Attended)(?: at)? ([^·|.]+)/i);
  const works = grab(snippet, /\b(?:Works?|Worked|Founder|Co-?founder|CEO|CMO|CTO|Manager|Head of [A-Za-z ]+|Director|Partner|Owner) (?:at|of|@) ([^·|.]+)/i);
  return { livesIn, from, education: study ? [study] : [], works: works ? [works] : [] };
}

/**
 * Видача Google (organicResults усіх запитів) → кандидати: за адресою без дублів, з імʼям із заголовка й
 * тим, що розпізнано в уривку. Сам уривок лишається в `about`: збіг із роботодавцем там теж рахується.
 */
export function candidatesFromResults(items = []) {
  const byUrl = new Map();
  for (const page of Array.isArray(items) ? items : []) {
    for (const row of Array.isArray(page?.organicResults) ? page.organicResults : []) {
      const url = profileUrl(row?.url);
      if (!url) continue;
      const about = clean([row?.title, row?.description].filter(Boolean).join(" · ")).slice(0, 300);
      const facts = factsFromSnippet(row?.description || "");
      const existing = byUrl.get(url);
      if (existing) {
        existing.about = clean(`${existing.about} ${row?.description || ""}`).slice(0, 300);
        continue;
      }
      byUrl.set(url, { name: nameFromTitle(row?.title), url, nick: facebookNick(url) || null, about, ...facts, avatar: "" });
    }
  }
  return [...byUrl.values()].filter((row) => row.name);
}

/** Запити до пошуковика: імʼя з компанією, лише імʼя, імʼя у «people»; не більше трьох, щоб не множити вартість. */
export function searchQueries(person = {}) {
  const name = clean(person.name);
  if (!name) return [];
  const where = clean(person.city || person.country);
  return [...new Set([
    person.company ? `site:facebook.com ${quote(name)} ${quote(person.company)}` : "",
    where ? `site:facebook.com ${quote(name)} ${quote(where)}` : `site:facebook.com ${quote(name)}`,
    `site:facebook.com/people ${quote(name)}`
  ].filter(Boolean))].slice(0, 3);
}

/** Вхід актора Google Search Scraper: одна сторінка видачі на запит. */
export function searchInput(queries) {
  return { queries: queries.join("\n"), maxPagesPerQuery: 1, resultsPerPage: 10, languageCode: "en", mobileResults: false };
}

/**
 * Другий крок (таск c25283f7, правка судді): Google в уривках майже не показує ні роботодавця, ні міста,
 * тому з 21 людини підтверджувалась одна. Тепер, коли в видачі є кандидат із тим самим іменем, його
 * публічну сторінку читає окремий актор Apify, а LinkedIn людини читає ще один: звіряються справжні дані
 * (робота, освіта, місто, фото), а не уривок видачі.
 */
export const DEFAULT_FACEBOOK_PROFILE_ACTOR = "memo23/facebook-profile-scraper";
export const DEFAULT_LINKEDIN_PROFILE_ACTOR = "harvestapi/linkedin-profile-scraper";
const LINKEDIN_MODE = "Profile details no email ($4 per 1k)";

const uniq = (list) => [...new Set(list.map(clean).filter(Boolean))];
const label = (value) => (value && typeof value === "object" ? clean(value.name || value.text || value.title || "") : clean(value));
const afterAt = (text) => clean(String(text || "").replace(/^.*?\b(?:at|@)\s+/i, ""));

/** Вхід актора, що читає публічні сторінки Facebook (не більше чотирьох за раз). */
export function profileReadInput(urls) {
  const list = uniq(urls).slice(0, 4);
  return { startUrls: list.map((url) => ({ url })), maxItems: list.length, accountType: "all" };
}

/** Вхід актора, що читає LinkedIn-профіль людини. */
export function linkedinReadInput(url) {
  return { urls: [clean(url)], profileScraperMode: LINKEDIN_MODE };
}

/** Рядок актора Facebook → доповнений кандидат: робота, освіта, місто, фото, про себе. */
export function enrichCandidate(candidate, row = {}) {
  if (!row || typeof row !== "object") return candidate;
  const history = (list) => (Array.isArray(list) ? list : []).map((item) => label(item?.organization) || label(item?.school) || afterAt(item?.text));
  const works = uniq([...history(row.workHistory), ...(Array.isArray(row.work) ? row.work.map(afterAt) : [])]).slice(0, 8);
  const education = uniq([...history(row.educationHistory), ...(Array.isArray(row.education) ? row.education.map(label) : [])]).slice(0, 8);
  return {
    ...candidate,
    works: uniq([...(candidate.works || []), ...works]),
    education: uniq([...(candidate.education || []), ...education]),
    livesIn: label(row.currentCity) || candidate.livesIn || "",
    from: label(row.hometown) || candidate.from || "",
    about: clean(`${candidate.about || ""} ${clean(row.bio)}`).slice(0, 300),
    avatar: typeof row.profilePictureUrl === "string" ? row.profilePictureUrl : candidate.avatar || ""
  };
}

/** Рядок актора LinkedIn → те, що звіряємо: місто, школи, всі місця роботи, заголовок, фото. */
export function linkedinFromRow(row = {}) {
  if (!row || typeof row !== "object" || !row.firstName) return null;
  const place = row.location && typeof row.location === "object" ? row.location : {};
  const text = clean(place.parsed?.text || place.linkedinText || "");
  return {
    name: clean(`${row.firstName} ${row.lastName || ""}`),
    city: clean(place.parsed?.city) || clean(text.split(",")[0]),
    schools: uniq((Array.isArray(row.education) ? row.education : []).map((item) => item?.schoolName)).slice(0, 8),
    employers: uniq((Array.isArray(row.experience) ? row.experience : []).map((item) => item?.companyName)).slice(0, 12),
    headline: clean(row.headline),
    photo: typeof row.photo === "string" ? row.photo : ""
  };
}
