// Матеріал із сайту компанії для фрейму Е (таск 603b2de9, 28.12.2026; фреймворк v1.2, розділ 2).
//
// Читаємо безплатно: головна, сторінка статей, самі статті. Факт іде в чернетку лише з сайту, який
// точно належить цій компанії: або домен підтверджено (triage/company-proof.mjs), або сторінка, на яку
// він привів, сама посилається на LinkedIn саме цієї компанії. Стаття без дати чи старша за рік не
// факт. Чому матеріалу немає, кажемо словами в `gap`: людина бачить це біля чернетки.

import { linkedinSlug, pageNamesCompany } from "./company-proof.mjs";

export const ARTICLE_WINDOW_DAYS = 365;
const ARTICLES_READ = 10;
const ARTICLES_KEPT = 3;
const TEXT_LIMIT = 1800;

const INDEX_NAME = /^(the-)?(blogs?|insights?|news|newsroom|articles?|resources|journal|thinking|stories|ideas|perspectives|updates|press|learn|magazine|posts)$/i;
const NOT_ARTICLE = /\/(tag|tags|category|categories|author|authors|page|topic|topics|feed|search|privacy[\w-]*|terms[\w-]*|cookie[\w-]*)(\/|$)|\.(pdf|jpe?g|png|webp|svg|xml|zip)$/i;
// Тема, з якою ми пишемо: як команда агенції працює, ділиться знаннями й користується AI.
const TOPIC = /\bAI\b|artificial intelligence|chat ?gpt|\bLLMs?\b|automat|workflow|process(?:es)?\b|knowledge|handover|hand-off|onboarding|silo|teams?\b|collaborat|operations|agency|agencies|culture|client/gi;

const ENTITIES = { amp: "&", quot: "\"", apos: "'", lt: "<", gt: ">", nbsp: " ", rsquo: "'", lsquo: "'", ldquo: "\"", rdquo: "\"", ndash: "-", mdash: "-", hellip: "..." };
const plain = (value) => String(value || "")
  .replace(/<(script|style|svg|noscript|nav|footer|form)\b[\s\S]*?<\/\1>/gi, " ")
  .replace(/<[^>]+>/g, " ")
  .replace(/&#(x?)([0-9a-f]+);/gi, (_, hex, code) => { const point = parseInt(code, hex ? 16 : 10); return point > 0 && point < 0x110000 ? String.fromCodePoint(point) : " "; })
  .replace(/&([a-z]+);/gi, (whole, name) => ENTITIES[name.toLowerCase()] ?? whole)
  .replace(/[\u2013\u2014]/g, "-").replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, "\"")
  .replace(/\s+/g, " ").trim();

const hostOf = (value) => { try { return new URL(value).hostname.toLowerCase().replace(/^www\./, ""); } catch { return ""; } };
const sameSite = (host, site) => Boolean(site) && (host === site || host.endsWith(`.${site}`));

/** Адреса сайту з картки, яку можна відкрити: публічний домен, без IP і внутрішніх імен. */
export function siteUrl(website) {
  const text = String(website || "").trim();
  if (!text) return "";
  try {
    const url = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`);
    const host = url.hostname.toLowerCase();
    if (!/^[a-z0-9.-]+\.[a-z][a-z0-9-]+$/.test(host) || /\.(local|localhost|internal|test|lan)$/.test(host)) return "";
    if (/(^|\.)(linkedin|facebook|instagram|twitter|x|youtube|linktr)\.(com|ee)$/.test(host)) return "";
    return `${url.protocol}//${url.host}/`;
  } catch { return ""; }
}

function attr(tag, name) {
  return tag.match(new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i"))?.slice(1).find((value) => value !== undefined) || "";
}

function metaOf(html, names) {
  for (const tag of String(html).match(/<meta\b[^>]*>/gi) || []) {
    if (names.includes((attr(tag, "property") || attr(tag, "name") || attr(tag, "itemprop")).toLowerCase())) {
      const value = plain(attr(tag, "content"));
      if (value) return value;
    }
  }
  return "";
}

/** Посилання сторінки в межах того ж сайту: адреса без якоря й параметрів, у порядку появи. */
function linksOf(html, base, site) {
  const seen = new Set();
  for (const tag of String(html).match(/<a\b[^>]*>/gi) || []) {
    try {
      const url = new URL(attr(tag, "href").replace(/&amp;/g, "&"), base);
      if (!/^https?:$/.test(url.protocol) || !sameSite(hostOf(url.href), site)) continue;
      seen.add(`${url.origin}${url.pathname}`);
    } catch { /* не адреса */ }
  }
  return [...seen];
}

const parts = (url) => new URL(url).pathname.split("/").filter(Boolean);
const isIndex = (url) => { const path = parts(url); return path.length > 0 && path.length <= 2 && INDEX_NAME.test(path.at(-1)); };

/** Посилання зі сторінки статей, схожі на статтю: під її адресою або з довгою назвою. */
function articleLinks(links, index = "") {
  const under = index ? `${new URL(index).pathname.replace(/\/+$/, "")}/` : "";
  return links.filter((link) => {
    const path = parts(link);
    if (!path.length || isIndex(link) || NOT_ARTICLE.test(new URL(link).pathname)) return false;
    return (under && new URL(link).pathname.startsWith(under)) || path.at(-1).split("-").length >= (under ? 4 : 5);
  });
}

const MONTH = "(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)";
const WRITTEN_DATE = new RegExp(`\\b(?:${MONTH}\\.? \\d{1,2}(?:st|nd|rd|th)?,? 20\\d\\d|\\d{1,2}(?:st|nd|rd|th)? ${MONTH}\\.?,? 20\\d\\d)\\b`, "i");

function day(value) {
  const at = Date.parse(String(value || "").replace(/(\d)(st|nd|rd|th)\b/i, "$1").replace(/\bsept\b/i, "Sep"));
  return Number.isFinite(at) ? new Date(at + (/T|Z/.test(String(value)) ? 0 : 12 * 3_600_000)).toISOString().slice(0, 10) : "";
}

/** Одна стаття: назва, дата, автор, текст. Дату беремо з розмітки, а без неї з тексту біля заголовка. */
export function readArticle(html, url) {
  const source = String(html || "");
  const title = plain(source.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i)?.[1]) || metaOf(source, ["og:title"]) || plain(source.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]);
  const from = source.search(/<h1\b/i);
  const near = plain(source.slice(from >= 0 ? from : 0)).slice(0, 1200);
  const date = day(metaOf(source, ["article:published_time", "datepublished"])
    || source.match(/"datePublished"\s*:\s*"([^"]+)"/)?.[1]
    || near.match(WRITTEN_DATE)?.[0]
    || attr(source.match(/<time\b[^>]*datetime[^>]*>/i)?.[0] || "", "datetime"));
  const author = plain(source.match(/"author"\s*:\s*\[?\s*\{[^{}]*?"name"\s*:\s*"([^"]+)"/)?.[1])
    || metaOf(source, ["author", "article:author"])
    || near.slice(0, 400).match(/\b[Bb]y ([A-Z][\p{L}'-]+(?: [A-Z][\p{L}'-]+){1,2})/u)?.[1] || "";
  const body = source.match(/<article\b[\s\S]*<\/article>/i)?.[0] || source.slice(from >= 0 ? from : 0);
  const text = (body.match(/<(p|li|h2|h3)\b[^>]*>[\s\S]*?<\/\1>/gi) || []).map(plain).filter((row) => row.length > 40).join(" ").slice(0, TEXT_LIMIT);
  return { url, title: title.slice(0, 200), date, author: /^https?:|^(admin|editor|team|staff)$/i.test(author) ? "" : author.slice(0, 80), text };
}

const topicScore = (row) => (`${row.title} ${row.title} ${row.title}`.match(TOPIC) || []).length + Math.min(8, (row.text.match(TOPIC) || []).length);

/**
 * Що сайт компанії каже про неї. `readPage(url)` віддає `{ url, html }` кінцевої сторінки або null.
 * `about` і `articles` порожні, доки сайт не підтверджено; `gap` каже, чого немає і чому.
 */
export async function siteFacts({ contact = {}, proof = {}, readPage, now = Date.now() } = {}) {
  const none = (gap) => ({ site: "", about: "", articles: [], gap });
  const start = siteUrl(proof.domain || contact.website);
  if (!proof.ok) return none("Не підтверджено, що людина зараз працює в цій компанії: фактів про компанію не беремо.");
  if (!start) return none("У картці немає сайту компанії.");
  const read = (url) => Promise.resolve(readPage(url)).catch(() => null);
  const home = await read(start);
  if (!home?.html) return none(`Сайт ${hostOf(start)} не відкрився.`);
  const site = hostOf(home.url || start);
  // Домен з картки міг привести на інший сайт (перейменування, продаж домену): тоді вірить лише посилання на LinkedIn.
  const page = proof.page || linkedinSlug(contact.companyLinkedin);
  const linked = Boolean(page) && pageNamesCompany(home.html.replace(/&amp;|%26/gi, "&"), { page });
  // Сайт веде на LinkedIn іншої компанії: це однойменна компанія, хоч домен і з нашої картки. Числова адреса нічого не каже.
  const foreign = Boolean(page) && !linked && [...home.html.matchAll(/linkedin\.com\/company\/([\w%.-]+)/gi)].some(([, name]) => !/^\d+$/.test(name));
  const own = linked || (!foreign && Boolean(proof.domain) && sameSite(site, proof.domain));
  if (!own) return none(`Не підтверджено, що ${site} це сайт саме цієї компанії: факту з нього не беремо.`);

  const about = [plain(home.html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]).slice(0, 180), metaOf(home.html, ["description", "og:description"]).slice(0, 360)].filter(Boolean).join(". ");
  const links = linksOf(home.html, home.url || start, site);
  const indexes = links.filter(isIndex).slice(0, 3);
  const pages = (await Promise.all((indexes.length ? indexes : ["blog", "insights", "news"].map((name) => new URL(name, home.url || start).href)).map(async (url) => {
    const answer = await read(url);
    return answer?.html && sameSite(hostOf(answer.url || url), site) ? { url: answer.url || url, html: answer.html } : null;
  }))).filter(Boolean);
  // Кілька розділів: беремо потроху з кожного, інакше перший (часто «Новини») забрав би всі місця.
  const lists = [...pages.map((row) => articleLinks(linksOf(row.html, row.url, site), row.url)), articleLinks(links)];
  const wanted = [];
  for (let at = 0; wanted.length < ARTICLES_READ && lists.some((list) => at < list.length); at += 1) {
    for (const list of lists) if (list[at] && !wanted.includes(list[at]) && wanted.length < ARTICLES_READ) wanted.push(list[at]);
  }
  const ready = { site, about, articles: [] };
  if (!wanted.length) return { ...ready, gap: `На сайті ${site} статей не знайдено.` };
  const articles = (await Promise.all(wanted.map(async (url) => {
    const answer = await read(url);
    return answer?.html && sameSite(hostOf(answer.url || url), site) ? readArticle(answer.html, answer.url || url) : null;
  }))).filter((row) => row?.title && row.text.length > 200);
  const since = now - ARTICLE_WINDOW_DAYS * 86_400_000;
  const fresh = articles.filter((row) => { const at = Date.parse(row.date); return at >= since && at <= now + 86_400_000; });
  if (!fresh.length) {
    const newest = articles.map((row) => row.date).filter(Boolean).sort().at(-1);
    return { ...ready, gap: newest ? `Статті на ${site} старші за рік: найновіша з прочитаних від ${newest.split("-").reverse().join(".")}.` : articles.length ? `Статті на ${site} без дати: чи вони свіжі, невідомо.` : `Статті на ${site} не прочитались.` };
  }
  fresh.sort((left, right) => topicScore(right) - topicScore(left) || right.date.localeCompare(left.date));
  return { ...ready, articles: fresh.slice(0, ARTICLES_KEPT), gap: "" };
}
