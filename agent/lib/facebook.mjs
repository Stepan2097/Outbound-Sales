/**
 * Пошук людини у Facebook через наш профіль в Anty (власник 01.12: «при збагаченні ти ще шукав і
 * фейсбук акаунти, відштовхуючись від їх лінкедин акаунту»). Агент нічого не вирішує: він читає
 * публічну сторінку LinkedIn (ім'я, місто, освіта, робота, фото), відкриває пошук людей у Facebook,
 * збирає кількох кандидатів із їх «Lives in / Works at / Studied at» і фото, і віддає все серверу.
 * Зводить і рішає сервер (social/facebook-match.mjs).
 *
 * Обережно з акаунтом: мало переходів, паузи, жодних дій (ні запитів у друзі, ні повідомлень, ні
 * лайків), перший знак перевірки чи обмеження зупиняє роботу з цим профілем.
 */

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const rand = (low, high) => low + Math.floor(Math.random() * (high - low + 1));
const pause = (low = 1800, high = 4200) => wait(rand(low, high));

/** Слово для порівняння прізвищ без мережі: лише латиниця/кирилиця нижнім регістром, без діакритики. */
const CYR = { а: "a", б: "b", в: "v", г: "h", ґ: "g", д: "d", е: "e", є: "ie", ж: "zh", з: "z", и: "y", і: "i", ї: "i", й: "i", к: "k", л: "l", м: "m", н: "n", о: "o", п: "p", р: "r", с: "s", т: "t", у: "u", ф: "f", х: "kh", ц: "ts", ч: "ch", ш: "sh", щ: "shch", ь: "", ю: "iu", я: "ia", ы: "y", э: "e", ё: "e", ъ: "" };
export function rough(value) {
  return [...String(value ?? "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "")]
    .map((ch) => (CYR[ch] !== undefined ? CYR[ch] : ch)).join("")
    .replace(/[^a-z]/g, "").replace(/[yj]/g, "i").replace(/(.)\1+/g, "$1").replace(/kh/g, "h");
}

/**
 * Чи варто відкривати цей профіль: прізвище й перша літера імені схожі на людину. Остаточно
 * вирішує сервер; тут лише щоб не обходити десять однофамільців.
 */
export function worthOpening(personName, candidateName) {
  const split = (name) => String(name || "").split(/\s+/).filter((part) => part.length > 1);
  const left = split(personName);
  const right = split(candidateName);
  if (left.length < 2 || right.length < 2) return false;
  const lastLeft = rough(left[left.length - 1]);
  const firstLeft = rough(left[0]);
  const pairs = [[right[0], right[right.length - 1]], [right[right.length - 1], right[0]]];
  return pairs.some(([first, last]) => {
    const a = rough(last);
    const b = rough(first);
    const closeLast = a === lastLeft || (a.length > 3 && lastLeft.length > 3 && (a.startsWith(lastLeft.slice(0, 4)) || lastLeft.startsWith(a.slice(0, 4))));
    return closeLast && b[0] === firstLeft[0];
  });
}

const LINES = [
  ["livesIn", /^(?:lives in|living in|живе в|живе у|живёт в|проживає в|проживает в)\s+(.+)$/i],
  ["from", /^(?:from|родом з|родом из|з міста|из города|уродженець|уродженка)\s+(.+)$/i],
  ["works", /^(?:works at|worked at|works as|founder at|ceo at|працює в|працює у|працював в|працювала в|работает в|работал в|работала в)\s+(.+)$/i],
  ["education", /^(?:studied at|studies at|went to|goes to|вчився в|вчилась в|вчився у|навчається в|навчався в|навчалась в|учился в|училась в|учится в)\s+(.+)$/i]
];

/** Рядки з картки чи «Intro» профілю → { livesIn, from, works[], education[] }. Мови: English, українська, русский. */
export function parseIntro(text) {
  const out = { livesIn: "", from: "", works: [], education: [] };
  for (const raw of String(text || "").split(/\n+/)) {
    const line = raw.replace(/\s+/g, " ").replace(/^[·•\-–—]\s*/, "").trim();
    if (!line || line.length > 200) continue;
    for (const [field, pattern] of LINES) {
      const match = line.match(pattern);
      if (!match) continue;
      const value = match[1].replace(/\s+(?:from|з|из|у|at|in)\s+\d{4}.*$/i, "").trim();
      if (field === "works" || field === "education") { if (!out[field].includes(value)) out[field].push(value); }
      else if (!out[field]) out[field] = value;
      break;
    }
  }
  return out;
}

/** Facebook просить увійти, перевіряє чи обмежив акаунт: далі з цим профілем не йдемо. */
export function troubleOf({ url = "", text = "", hasLogin = false } = {}) {
  const sample = `${url}\n${String(text).slice(0, 1500)}`.toLowerCase();
  if (/\/checkpoint\/|confirm your identity|we.ve suspended|account has been (?:locked|disabled)|temporarily blocked|not allowed to use this feature|your account is restricted|підтвердіть вашу особу|акаунт заблоковано|подтвердите вашу личность|аккаунт заблокирован/.test(sample)) return "перевірка чи обмеження акаунта";
  if (hasLogin || /\/login\b|log in to facebook|увійдіть|войдите в facebook/.test(sample)) return "профіль не залогінений";
  return "";
}

const PROFILE_HREF = /^https?:\/\/(?:www\.|m\.|web\.)?facebook\.com\/(?!search|groups|pages|public|watch|marketplace|events|hashtag|help|policies|login|reel|stories|photo|permalink|story\.php|share|l\.php)(?:profile\.php\?id=\d+|[A-Za-z0-9.]{5,})\/?(?:\?.*)?$/i;

/** Профільне посилання без хвоста: facebook.com/maria.shevchyk?ref=x → https://www.facebook.com/maria.shevchyk */
export function cleanProfileUrl(href) {
  const text = String(href || "").trim();
  if (!PROFILE_HREF.test(text)) return null;
  const id = text.match(/profile\.php\?id=(\d+)/i);
  if (id) return `https://www.facebook.com/profile.php?id=${id[1]}`;
  const nick = text.match(/facebook\.com\/([A-Za-z0-9.]+)/i)?.[1];
  return nick && !/^profile\.php$/i.test(nick) ? `https://www.facebook.com/${nick}` : null;
}

// ── сторінка ───────────────────────────────────────────────────────────────────────────────────

/** Публічна сторінка LinkedIn у браузері без входу: JSON-LD і мета. null, коли її не показали. */
export async function readLinkedin(page, url, { shotLimit = 400_000 } = {}) {
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 });
    await pause(2500, 4500);
    if (/authwall|\/login|\/checkpoint|signup/i.test(page.url())) return null;
    const data = await page.evaluate(() => {
      const out = { name: '', headline: '', city: '', schools: [], employers: [], image: '' };
      for (const node of document.querySelectorAll('script[type="application/ld+json"]')) {
        let json;
        try { json = JSON.parse(node.textContent || ''); } catch { continue; }
        const items = Array.isArray(json) ? json : json['@graph'] || [json];
        for (const item of items) {
          if (!item || !/person/i.test(String(item['@type'] || ''))) continue;
          out.name = out.name || item.name || '';
          out.headline = out.headline || item.jobTitle?.join?.(', ') || item.jobTitle || item.description || '';
          out.city = out.city || item.address?.addressLocality || item.address?.addressRegion || '';
          for (const work of [].concat(item.worksFor || [])) if (work?.name) out.employers.push(work.name);
          for (const school of [].concat(item.alumniOf || [])) if (school?.name) out.schools.push(school.name);
          const image = item.image?.contentUrl || item.image;
          if (typeof image === 'string') out.image = out.image || image;
        }
      }
      out.image = out.image || document.querySelector('meta[property="og:image"]')?.content || '';
      out.headline = out.headline || document.querySelector('meta[property="og:title"]')?.content || '';
      return out;
    }).catch(() => null);
    if (!data || !data.name) return null;
    let photo = '';
    if (data.image && /^https?:/.test(data.image)) {
      const answer = await page.context().request.get(data.image, { timeout: 20000 }).catch(() => null);
      const body = answer && answer.ok() ? await answer.body().catch(() => null) : null;
      if (body && body.length > 1500 && body.length <= shotLimit) photo = body.toString('base64');
    }
    return { name: data.name, headline: String(data.headline).slice(0, 300), city: data.city, schools: data.schools.slice(0, 6), employers: data.employers.slice(0, 6), photo };
  } catch {
    return null;
  }
}

/** Вхід у Facebook є? Повертає '' або причину. */
export async function facebookReady(page) {
  await page.goto('https://www.facebook.com/', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await pause(2500, 4500);
  const state = await page.evaluate(() => ({
    url: location.href,
    text: document.body?.innerText || '',
    hasLogin: Boolean(document.querySelector('input[name="pass"], form[action*="/login"]')),
    signedIn: Boolean(document.querySelector('[aria-label="Facebook"] , [role="navigation"] a[href*="/friends"], a[href*="/me/"], [aria-label="Your profile"], [aria-label="Ваш профіль"], [aria-label="Ваш профиль"]'))
  })).catch(() => null);
  if (!state) return 'сторінка не відкрилась';
  const trouble = troubleOf(state);
  if (trouble) return trouble;
  // 08.12: з чужої IP Facebook показав «Продовжити як … / Використати інший профіль» без поля пароля, а
  // перевірка вище вважала це входом, і пошук віддавав «Not Found». Вхід — лише коли є сесія (c_user і xs).
  const cookies = await page.context().cookies('https://www.facebook.com').catch(() => []);
  const session = cookies.some((cookie) => cookie.name === 'c_user') && cookies.some((cookie) => cookie.name === 'xs');
  if (!session || REMEMBERED.test(state.text)) return 'профіль не залогінений';
  return state.signedIn || !state.hasLogin ? '' : 'профіль не залогінений';
}

/** Екран «запам'ятаних» акаунтів: Facebook знає людину, але сесії нема. */
const REMEMBERED = /Use another profile|Використати інший профіль|Использовать другой профиль|Log in to Facebook|Увійдіть на Facebook/i;

/** Cookie Facebook, які були в профілі до візиту: їх і повертаємо, коли входу не виявилось. */
export async function keepFacebookSession(context) {
  const before = (await context.cookies('https://www.facebook.com').catch(() => [])).filter((cookie) => /facebook\.com$/.test(cookie.domain));
  return async () => {
    if (!before.length) return;
    await context.clearCookies({ domain: /facebook\.com$/ }).catch(() => {});
    await context.addCookies(before).catch(() => {});
  };
}

/** Пошук людей: до `limit` профілів із підписами з картки. */
export async function searchPeople(page, name, limit = 8) {
  await page.goto(`https://www.facebook.com/search/people/?q=${encodeURIComponent(name)}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await pause(3500, 6000);
  for (let step = 0; step < 2; step += 1) { await page.mouse.wheel(0, 900).catch(() => {}); await pause(1200, 2200); }
  const trouble = await page.evaluate(() => ({ url: location.href, text: document.body?.innerText || '', hasLogin: Boolean(document.querySelector('input[name="pass"]')) })).then(troubleOf).catch(() => '');
  if (trouble) return { trouble, rows: [] };
  const raw = await page.evaluate((max) => {
    const seen = new Set();
    const rows = [];
    for (const link of document.querySelectorAll('[role="main"] a[href*="facebook.com/"], [role="main"] a[href^="/"]')) {
      const href = link.href;
      const name = (link.innerText || link.getAttribute('aria-label') || '').trim().split('\n')[0];
      if (!name || name.length < 4 || name.length > 80 || seen.has(href)) continue;
      // Картка: піднімаємось, поки в ній не з'явиться ще одне профільне посилання або достатньо тексту.
      let card = link;
      for (let up = 0; up < 8 && card.parentElement; up += 1) {
        const parent = card.parentElement;
        const others = [...parent.querySelectorAll('a[href*="facebook.com/"]')].filter((a) => a.innerText && a.innerText.trim().split('\n')[0] !== name && a.innerText.trim().length > 3).length;
        if (others > 2) break;
        card = parent;
        if ((card.innerText || '').length > 60) break;
      }
      seen.add(href);
      rows.push({ href, name, text: (card.innerText || '').slice(0, 600) });
      if (rows.length >= max * 3) break;
    }
    return rows;
  }, limit).catch(() => []);
  const rows = [];
  const urls = new Set();
  for (const row of raw) {
    const url = cleanProfileUrl(row.href);
    if (!url || urls.has(url)) continue;
    urls.add(url);
    rows.push({ url, name: row.name, intro: parseIntro(row.text.split('\n').slice(1).join('\n')) });
    if (rows.length >= limit) break;
  }
  return { trouble: '', rows };
}

/** Профіль кандидата: Intro (місто, робота, освіта) і фото. Без жодних дій, лише читання. */
export async function readProfile(page, url) {
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await pause(3000, 5500);
  const state = await page.evaluate(() => ({ url: location.href, text: document.body?.innerText || '', hasLogin: Boolean(document.querySelector('input[name="pass"]')) })).catch(() => null);
  if (!state) return { trouble: 'сторінка не відкрилась' };
  const trouble = troubleOf(state);
  if (trouble) return { trouble };
  const intro = parseIntro(state.text.slice(0, 6000));
  let avatar = '';
  for (const selector of ['svg[role="img"] image', 'a[aria-label*="rofile picture" i] img', 'a[aria-label*="Фото профілю" i] img', 'img[alt*="rofile picture" i]']) {
    const handle = page.locator(selector).first();
    if (!(await handle.count().catch(() => 0))) continue;
    const shot = await handle.screenshot({ type: 'jpeg', quality: 70, timeout: 6000 }).catch(() => null);
    if (shot && shot.length > 1500 && shot.length < 300_000) { avatar = shot.toString('base64'); break; }
  }
  return { trouble: '', intro, avatar };
}

/**
 * Один пошук: LinkedIn → пошук у Facebook → профілі схожих кандидатів. `page` — вкладка Facebook-профілю.
 * Повертає те, що йде серверу; нічого не вирішує.
 */
export async function lookup(page, person, { log = () => {}, maxProfiles = 4 } = {}) {
  const linkedin = person.linkedin ? await readLinkedin(page, person.linkedin) : null;
  log(linkedin ? `   LinkedIn прочитано: ${linkedin.name}` : '   LinkedIn без входу не показав профіль');
  await pause(1500, 3000);
  const search = await searchPeople(page, linkedin?.name || person.name);
  if (search.trouble) return { trouble: search.trouble };
  log(`   у пошуку Facebook: ${search.rows.length}`);
  const candidates = [];
  let opened = 0;
  for (const row of search.rows) {
    const base = { name: row.name, url: row.url, livesIn: row.intro.livesIn, from: row.intro.from, works: row.intro.works, education: row.intro.education, avatar: '' };
    if (opened < maxProfiles && worthOpening(person.name, row.name)) {
      opened += 1;
      await pause(2500, 5000);
      const profile = await readProfile(page, row.url);
      if (profile.trouble) return { trouble: profile.trouble, linkedin, candidates };
      Object.assign(base, {
        livesIn: profile.intro.livesIn || base.livesIn, from: profile.intro.from || base.from,
        works: [...new Set([...profile.intro.works, ...base.works])], education: [...new Set([...profile.intro.education, ...base.education])],
        avatar: profile.avatar
      });
    }
    candidates.push(base);
  }
  return { trouble: '', linkedin, candidates };
}
