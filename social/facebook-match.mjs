/**
 * Чи цей профіль Facebook — та сама людина, що й у LinkedIn (власник 01.12: «ім'я та прізвище мали
 * збігатися обов'язково. Решта факторів: місто, освіта, робота, фото, нік в адресі, рідкісне
 * прізвище… якщо тільки місто або тільки освіта збігається, то цього мало»).
 *
 * Чиста логіка без мережі: агент приносить кандидатів з Facebook, сервер зводить їх із тим, що
 * відомо про людину з LinkedIn. Рішення таке:
 *  · ім'я й прізвище мають збігтися (будь-якою абеткою: Maria Shevchyk = Марія Шевчик), інакше «ні»;
 *  · сильні ознаки: фото (модель підтвердила, що це одна людина), роботодавець, нік в адресі, що не
 *    є просто іменем;
 *  · слабкі: місто, освіта, галузь, унікальне ім'я серед результатів пошуку;
 *  · «так» — є хоч одна сильна, або збіглися і місто, і освіта. Одна слабка — лише «можливо»;
 *  · фото, на якому модель бачить іншу людину, перекреслює все.
 */

const CYR = {
  а: "a", б: "b", в: "v", г: "h", ґ: "g", д: "d", е: "e", є: "ie", ж: "zh", з: "z", и: "y", і: "i", ї: "i", й: "i",
  к: "k", л: "l", м: "m", н: "n", о: "o", п: "p", р: "r", с: "s", т: "t", у: "u", ф: "f", х: "kh", ц: "ts", ч: "ch",
  ш: "sh", щ: "shch", ь: "", ю: "iu", я: "ia", ы: "y", э: "e", ё: "e", ъ: ""
};

/** Лише латиниця нижнім регістром без діакритики: Шевчик → shevchyk, Łukasz → lukasz. */
export function latin(value) {
  const plain = String(value ?? "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
  return [...plain].map((ch) => (CYR[ch] !== undefined ? CYR[ch] : ch)).join("").replace(/ł/g, "l").replace(/ø/g, "o").replace(/ß/g, "ss");
}

/** Скелет слова: різні написання одного звучання (Shevchyk, Shevchik, Шевчик) сходяться в одне. */
export function skeleton(word) {
  return latin(word)
    .replace(/[^a-z0-9]/g, "")
    .replace(/ph/g, "f").replace(/w/g, "v").replace(/[yj]/g, "i").replace(/c(?=[ei])/g, "s").replace(/x/g, "ks").replace(/q/g, "k")
    .replace(/kh/g, "h").replace(/(.)\1+/g, "$1")
    .replace(/h(?=[aeiou])/g, "h")
    .replace(/ii+/g, "i");
}

function distance(left, right) {
  const a = [...left];
  const b = [...right];
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    let previous = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const held = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, previous + (a[i - 1] === b[j - 1] ? 0 : 1));
      previous = held;
    }
  }
  return row[b.length];
}

/** 0..1: наскільки два слова звучать однаково. */
export function similarity(left, right) {
  const a = skeleton(left);
  const b = skeleton(right);
  if (!a || !b) return 0;
  if (a === b) return 1;
  return 1 - distance(a, b) / Math.max(a.length, b.length);
}

const ALIASES = [
  ["oleksandr", "alexander", "alex", "aleksandr", "sasha", "oleksandra", "alexandra", "aleksandra"],
  ["dmytro", "dmitry", "dmitri", "dima", "dmitrii"],
  ["mykhailo", "michael", "mike", "mikhail", "misha"],
  ["volodymyr", "vladimir", "vova", "vlad"],
  ["andrii", "andrey", "andrew", "andriy", "andrei"],
  ["serhii", "sergey", "sergei", "serge", "sergiy"],
  ["olha", "olga"], ["natalia", "natalya", "nataliia", "natalie", "natasha"],
  ["kateryna", "ekaterina", "katherine", "katia", "kate", "katya"],
  ["anastasiia", "anastasia", "nastya"], ["iryna", "irina"], ["yuliia", "yulia", "julia", "iuliia", "yuliya"],
  ["maksym", "maxim", "max", "maksim"], ["artem", "artyom"], ["yevhen", "evgeny", "eugene", "evgen", "yevgen"],
  ["tetiana", "tatiana", "tatyana", "tanya"], ["bohdan", "bogdan"], ["pavlo", "pavel", "paul"],
  ["mariia", "maria", "marija", "mariya", "marie"], ["ihor", "igor"], ["viktor", "victor"], ["oleh", "oleg"],
  ["roman"], ["denys", "denis", "dennis"], ["yaroslav", "iaroslav"]
].map((group) => group.map(skeleton));

function firstNameMatches(left, right) {
  const a = skeleton(left);
  const b = skeleton(right);
  if (!a || !b) return false;
  if (a === b || similarity(left, right) >= 0.8) return true;
  return ALIASES.some((group) => group.includes(a) && group.includes(b));
}

const words = (value) => String(value ?? "").split(/[\s,._\-–—|()/]+/).map((part) => part.trim()).filter(Boolean);

/** Ім'я й прізвище з рядка «Maria Shevchyk» (порядок не важливий): { first, last } або null. */
export function splitName(value) {
  const parts = words(value).filter((part) => part.length > 1 || /[а-яіїєґ]/i.test(part));
  if (parts.length < 2) return null;
  return { first: parts[0], last: parts[parts.length - 1], all: parts };
}

/** Чи ім'я й прізвище в кандидата збігаються з людиною (в будь-якому порядку, будь-якою абеткою). */
export function nameMatches(person, candidateName) {
  const left = splitName(person);
  const right = splitName(candidateName);
  if (!left || !right) return false;
  const direct = firstNameMatches(left.first, right.first) && similarity(left.last, right.last) >= 0.85;
  const swapped = firstNameMatches(left.first, right.last) && similarity(left.last, right.first) >= 0.85;
  return direct || swapped;
}

const GENERIC = new Set(["university", "universitet", "institute", "school", "college", "of", "the", "and", "national", "state", "academy", "faculty", "high", "gymnasium", "lyceum", "polytechnic", "technical", "business", "in", "at", "для", "та", "і", "of", "ltd", "llc", "inc", "gmbh", "group", "company", "co", "limited", "the", "studio", "studios", "games", "game", "agency", "media"]);
const significant = (value) => words(latin(value)).map(skeleton).filter((word) => word.length > 2 && !GENERIC.has(word));

/** Скільки значущих слів двох назв (школа, компанія) збігаються: [0..1] від меншої назви. */
function overlap(left, right) {
  const a = significant(left);
  const b = significant(right);
  if (!a.length || !b.length) return 0;
  const hit = a.filter((word) => b.some((other) => word === other || (word.length > 4 && similarity(word, other) >= 0.85))).length;
  return hit / Math.min(a.length, b.length);
}

const anyOverlap = (ours = [], theirs = [], threshold = 0.99) =>
  ours.find((one) => theirs.some((other) => overlap(one, other) >= threshold)) || null;

const INDUSTRY = ["igaming", "gambling", "casino", "betting", "affiliate", "advertising", "marketing", "media buying", "mobile games", "gamedev", "game development", "sales", "ad network", "traffic"];

function industryHit(ours, theirs) {
  const mine = latin(ours.join(" "));
  const other = latin(theirs.join(" "));
  return INDUSTRY.find((word) => mine.includes(word) && other.includes(word)) || null;
}

/** Нік в адресі Facebook: facebook.com/maria.shevchyk → maria.shevchyk; profile.php?id=… → null. */
export function facebookNick(url) {
  const text = String(url || "");
  const match = text.match(/facebook\.com\/(?!profile\.php|people\/|pages\/|groups\/|public\/)([A-Za-z0-9._-]+)/i);
  return match ? match[1] : null;
}

/** Нік із адреси LinkedIn: linkedin.com/in/maria-shevchyk-12a3b4c5 → maria-shevchyk-12a3b4c5. */
export function linkedinSlug(url) {
  const match = String(url || "").match(/linkedin\.com\/in\/([^/?#]+)/i);
  return match ? decodeURIComponent(match[1]) : null;
}

const flat = (value) => latin(value).replace(/[^a-z0-9]/g, "");

/** Нік збігається з LinkedIn і не є просто іменем (kviringo = kviringo; maria.shevchyk — ні). */
function nickShared(person, candidate) {
  const slug = person.slug ? flat(String(person.slug).replace(/-[0-9a-f]{6,}$/i, "").replace(/\d{3,}$/, "")) : "";
  const nick = candidate.nick ? flat(String(candidate.nick).replace(/\d{3,}$/, "")) : "";
  if (slug.length < 5 || nick.length < 5 || /^\d+$/.test(nick)) return false;
  if (slug !== nick && !(Math.min(slug.length, nick.length) >= 7 && (slug.includes(nick) || nick.includes(slug)))) return false;
  const nameForms = [person.name, ...(candidate.name ? [candidate.name] : [])].flatMap((name) => {
    const split = splitName(name);
    return split ? [flat(split.first + split.last), flat(split.last + split.first), flat(split.first[0] + split.last), flat(split.first + split.last[0])] : [];
  });
  return !nameForms.some((form) => form === nick || form === slug);
}

const cityOf = (text) => words(String(text || "").split(",")[0]).join(" ");

/**
 * Оцінка одного кандидата. `person` — що знаємо з LinkedIn: { name, slug, city, country, schools[],
 * employers[], headline, photoSame: "yes"|"no"|"unsure"|null }. `candidate` — що показав Facebook:
 * { name, url, nick, livesIn, from, education[], works[], about }. `unique` — чи це єдиний
 * збіг за іменем серед результатів пошуку.
 */
export function scoreCandidate(person, candidate, { unique = false } = {}) {
  const factors = [];
  if (!nameMatches(person.name, candidate.name)) return { verdict: "no", strong: 0, weak: 0, factors: [], why: "ім'я чи прізвище не збігаються" };

  let strong = 0;
  let weak = 0;
  if (person.photoSame === "yes") { strong += 1; factors.push({ kind: "photo", strong: true, text: "фото схоже: це та сама людина" }); }
  const employer = anyOverlap(person.employers || [], [...(candidate.works || []), candidate.about || ""].filter(Boolean), 0.99)
    || anyOverlap(person.employers || [], candidate.works || [], 0.6);
  if (employer) { strong += 1; factors.push({ kind: "employer", strong: true, text: `роботодавець збігається: ${employer}` }); }
  if (nickShared(person, candidate)) { strong += 1; factors.push({ kind: "nick", strong: true, text: `однаковий нік в адресі: ${candidate.nick}` }); }

  const where = [candidate.livesIn, candidate.from].filter(Boolean);
  const wantedCity = cityOf(person.city);
  const city = wantedCity && where.find((place) => similarity(cityOf(place), wantedCity) >= 0.85 || skeleton(place).includes(skeleton(wantedCity)));
  if (city) { weak += 1; factors.push({ kind: "city", strong: false, text: `місто збігається: ${wantedCity}` }); }
  const school = anyOverlap(person.schools || [], candidate.education || [], 0.6);
  if (school) { weak += 1; factors.push({ kind: "education", strong: false, text: `освіта збігається: ${school}` }); }
  const industry = !employer && industryHit([person.headline, ...(person.employers || [])].filter(Boolean), [...(candidate.works || []), candidate.about || ""].filter(Boolean));
  if (industry) { weak += 1; factors.push({ kind: "industry", strong: false, text: `та сама галузь: ${industry}` }); }
  if (unique) { weak += 1; factors.push({ kind: "unique", strong: false, text: "за цим іменем у пошуку лише один профіль" }); }

  if (person.photoSame === "no") return { verdict: "no", strong, weak, factors, why: "на фото інша людина" };
  const hasCityAndSchool = factors.some((f) => f.kind === "city") && factors.some((f) => f.kind === "education");
  if (strong >= 1 || hasCityAndSchool) return { verdict: "match", strong, weak, factors, why: "" };
  if (weak >= 1) return { verdict: "possible", strong, weak, factors, why: "збіглося лише одне, цього мало, щоб бути певним" };
  return { verdict: "possible", strong, weak, factors, why: "збігається лише ім'я" };
}

/**
 * Усі кандидати пошуку: оцінки, найкращий збіг і «можливі». Лише `match` вважається знайденим; із двох
 * збігів береться той, де більше сильних ознак (і дві різні людини з однаково сильними — це неоднозначність,
 * тоді нічого не вибираємо).
 */
export function judgeCandidates(person, candidates = []) {
  const named = candidates.filter((candidate) => nameMatches(person.name, candidate.name));
  const scored = candidates.map((candidate) => ({
    ...candidate,
    ...scoreCandidate({ ...person, photoSame: candidate.photoSame ?? person.photoSame ?? null }, candidate, { unique: named.length === 1 })
  }));
  const matches = scored.filter((row) => row.verdict === "match").sort((a, b) => b.strong - a.strong || b.weak - a.weak);
  const ambiguous = matches.length > 1 && matches[0].strong === matches[1].strong && matches[0].weak === matches[1].weak;
  const best = matches.length && !ambiguous ? matches[0] : null;
  const possible = scored.filter((row) => row.verdict === "possible" && row !== best).slice(0, 4);
  return { found: best, ambiguous, possible, all: scored };
}
