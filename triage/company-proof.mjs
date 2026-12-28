// Чия це компанія: факт іде в чернетку Stelemind лише з підтвердженням (таск cc376580, 23.12.2026).
//
// Було: сигнали шукались за назвою компанії. Дві різні «Counta» чи «Arti» давали чужий пост як факт
// про ліда, бо перевірялись лише посилання й дата. Тепер опора одна: що людина сама вказала в профілі
// LinkedIn як поточну роботу. Сторінка чи назва цієї роботи має збігтись із компанією в CRM, а факт
// має стояти на сторінці цієї компанії, на її сайті або на сторінці, яка на них посилається.
// Немає підтвердження: факту немає. ADvantage цим не користується.

const LEGAL = /\b(ltd|limited|llc|llp|inc|incorporated|corp|corporation|plc|gmbh|co|company|the)\b/g;

const nameKey = (value) => String(value || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
  .replace(/&/g, " and ").replace(/[^\p{L}\p{N}]+/gu, " ").replace(LEGAL, " ").replace(/\s+/g, "");

/** «acme» з https://www.linkedin.com/company/acme/about; не сторінка компанії: порожньо. */
export function linkedinSlug(value, kind = "company") {
  const found = String(value || "").match(new RegExp(`linkedin\\.com/${kind}/([^/?#\\s]+)`, "i"));
  if (!found) return "";
  try { return decodeURIComponent(found[1]).toLowerCase(); } catch { return found[1].toLowerCase(); }
}

function hostOf(value) {
  const text = String(value || "").trim();
  if (!text) return "";
  try {
    const host = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`).hostname.toLowerCase().replace(/^www\./, "");
    return host.includes(".") ? host : "";
  } catch { return ""; }
}

const ended = (role) => {
  const end = role?.endDate && typeof role.endDate === "object" ? role.endDate.text : role?.endDate;
  return Boolean(end) && !/present/i.test(String(end));
};

/** Поточні місця роботи з рядка профілю LinkedIn (Apify): посада, компанія, її сторінка. */
export function currentRoles(experience) {
  const text = (value) => String(typeof value === "object" && value ? value.text || value.name || "" : value || "").trim();
  return (Array.isArray(experience) ? experience : []).filter((row) => row && !ended(row)).slice(0, 8).map((row) => ({
    title: text(row.position || row.title).slice(0, 160),
    company: text(row.companyName || row.company).slice(0, 160),
    page: String(row.companyLinkedinUrl || "").slice(0, 300),
    since: text(row.startDate).slice(0, 40)
  }));
}

/** Поточна робота, записана в CRM при перевірці списку (custom_fields.linkedin_person_role): посада, компанія, сторінка. */
export function savedRoles(contact = {}) {
  const role = contact?.custom_fields?.linkedin_person_role;
  if (!role || typeof role !== "object" || !role.company) return [];
  return [{ title: String(role.title || "").slice(0, 160), company: String(role.company).slice(0, 160), page: String(role.page || "").slice(0, 300), since: "" }];
}

/**
 * Чи працює людина зараз саме в компанії з CRM, і за чим упізнавати цю компанію.
 * Сайт із CRM береться лише тоді, коли сторінка LinkedIn з того самого рядка CRM збіглась із профілем
 * або пошта людини на цьому домені, або саму людину при перевірці списку знайшли на цьому сайті (таск 603b2de9):
 * сам по собі сайт буває від однойменної компанії.
 */
export function companyProof({ contact = {}, roles = [] } = {}) {
  const crmPage = linkedinSlug(contact.companyLinkedin);
  const company = nameKey(contact.company);
  const byPage = crmPage ? roles.find((role) => linkedinSlug(role.page) === crmPage) : null;
  const role = byPage || (company ? roles.find((row) => nameKey(row.company) === company) : null) || null;
  if (!role) return { ok: false, page: "", domain: "", role: null };
  const site = hostOf(contact.website);
  const mail = hostOf(String(contact.email || "").split("@")[1]);
  return { ok: true, page: linkedinSlug(role.page), domain: site && (byPage || mail === site || hostOf(role.page) === site) ? site : "", role };
}

const onDomain = (host, domain) => Boolean(domain) && (host === domain || host.endsWith(`.${domain}`));

/** Чи посилається сторінка на сайт або LinkedIn саме цієї компанії. */
export function pageNamesCompany(html, proof) {
  const text = String(html || "").toLowerCase();
  const whole = (needle) => new RegExp(`(^|[^a-z0-9.-]|www\\.)${needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![a-z0-9-]|\\.[a-z0-9])`).test(text);
  return Boolean((proof.domain && whole(proof.domain)) || (proof.page && whole(`linkedin.com/company/${proof.page}`)));
}

/**
 * Лише сигнали про компанію ліда. Пост LinkedIn: зі сторінки цієї компанії і не репост чужого.
 * Сайт компанії: її домен. Інша сторінка: читаємо її (`readPage`) і шукаємо посилання на компанію.
 */
export async function ownCompanySignals(rows, proof, { readPage = async () => "" } = {}) {
  if (!proof?.ok) return [];
  const checked = await Promise.all((Array.isArray(rows) ? rows : []).map(async (row) => {
    const host = hostOf(row?.url);
    if (!host) return null;
    if (onDomain(host, "linkedin.com")) {
      return proof.page && linkedinSlug(row.page) === proof.page && !row.reposted ? { ...row, proof: "сторінка компанії в LinkedIn" } : null;
    }
    if (onDomain(host, proof.domain)) return { ...row, proof: "сайт компанії" };
    if (!proof.domain && !proof.page) return null;
    const html = await Promise.resolve(readPage(row.url)).catch(() => "");
    return pageNamesCompany(html, proof) ? { ...row, proof: "сторінка посилається на компанію" } : null;
  }));
  return checked.filter(Boolean);
}

/** Пости самої людини: з її профілю, без репостів чужих слів. */
export function ownPersonPosts(rows, profileUrl) {
  const slug = linkedinSlug(profileUrl, "in");
  return (Array.isArray(rows) ? rows : []).filter((row) => slug && linkedinSlug(row.page, "in") === slug && !row.reposted);
}

/**
 * Що про компанію можна сказати моделі: назва, опис із її підтвердженого сайту і її власні новини.
 * Досьє сюди не йде: його опис складено з усього знайденого за назвою, зокрема й про однойменні компанії.
 */
export function ownCompanyResearch(name, proof, { about = "", own = [] } = {}) {
  if (!name) return null;
  if (!proof?.ok) return { name };
  const news = own.map((row) => ({ title: row.title, date: String(row.published_at || "").slice(0, 10), publisher: row.publisher, url: row.url }));
  return { name, ...(proof.domain ? { website: proof.domain } : {}), ...(about ? { summary: about } : {}), ...(news.length ? { news } : {}) };
}
