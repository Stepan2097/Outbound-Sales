// Фрейми першого повідомлення Stelemind (таск 95ef8e5d, 16.12.2026).
//
// Для картки Stelemind тактики листа ADvantage (triage/tactics.mjs: revshare, CPA, застосунки)
// не підходять. Замість них шість фреймів з ноди stelemind-linkedin-dialog-framework-2026-12
// (версія 1.2, розділ 3) з порядком сили сигналів: свіжий пост ліда (А) сильніший за зміну в компанії (Б),
// та сильніша за розмову ліда про AI (Г), далі матеріал компанії (Е), роль і ринок (В), а коли незрозуміло,
// чи це та людина, питаємо, хто відповідає (Д). У кожному фреймі є речення, чому ми пишемо, і немає здогадок. Сила 1 («з компанією вже йде розмова») не фрейм, а стоп:
// картка показує, з ким узгодити, і лист позначено.
//
// Як і тактики, фрейм працює лише тоді, коли є дані під нього: пост без поста це вигадка.
// Модель повертає, який фрейм узяла, на якому сигналі і з якого джерела; джерело має бути
// одним із посилань, які ми їй дали, інакше воно не показується як доказ.

import { AUTO_TACTIC } from "./tactics.mjs";

export const FRAME_COMPANY = "Stelemind";

/** Версія фреймворку: чернетку, писану за старішою, «Нові» пишуть знову. */
export const FRAME_VERSION = "1.2";

/** Обсяг першого повідомлення, слів. */
export const FRAME_WORDS = [25, 60];

/** Чи пише ця картка «Смислів» фреймами Stelemind (а не тактиками ADvantage). */
export function usesFrames(company) {
  return String(company || "").trim().toLowerCase() === FRAME_COMPANY.toLowerCase();
}

export const FRAMES = [
  {
    id: "A",
    label: "А: пост або думка ліда",
    strength: 2,
    needs: "personPost",
    signal: "Свіжий пост чи коментар ліда за 2-3 місяці",
    instruction: "Frame A, the lead's own post. Name the topic of one specific post from research.person.posts and one concrete detail from it. Shape: «Hi {Name}, thanks for connecting. Your post about {topic} stuck with me, especially {detail}. {Reason sentence}, so I'm curious: {question about how that works in their own team}?»"
  },
  {
    id: "B",
    label: "Б: зміна в компанії",
    strength: 3,
    needs: "companyChange",
    signal: "Зміна в компанії: найм, нова послуга, ринок, ріст команди, нова назва",
    instruction: "Frame B, a change at the company. Name one dated change from research.signals or research.beforeCall (hiring, new service, new market, team growth, new leader, new name) as the source states it. Never treat the change as a problem. Shape: «Hi {Name}, good to connect. I saw {company} {event}. {Reason sentence}, so I'm curious: {question about how the team carries what it knows into that change}?»"
  },
  {
    id: "G",
    label: "Г: AI і процеси",
    strength: 4,
    needs: "aiTalk",
    signal: "Лід згадував AI, інструменти, процеси, хаос у команді",
    instruction: "Frame G, AI and processes. The lead wrote about AI, tools (ChatGPT, Notion, ClickUp), processes or chaos in the team in research.person.posts: name what exactly was said. Shape: «Hi {Name}, thanks for connecting. You wrote about {what about AI or processes}. {Reason sentence}, so I'm curious: is that working across the whole team now, or still mostly a few people who figured it out?»"
  },
  {
    id: "E",
    label: "Е: матеріал компанії",
    strength: 5,
    needs: "companyMaterial",
    signal: "Стаття на сайті компанії за останній рік",
    instruction: "Frame E, something the company published. Take one item from research.articles (its own site) or research.signals: name its topic and one concrete point its text really makes. Say whose it is: «{Author}'s piece» with the author given in the source, or «{company}'s piece» when no author is given; «your piece» only when the item says byLead. Pick the item whose point is closest to how an agency team works, shares what it knows or uses AI. Shape: «Hi {Name}, thanks for connecting. I read {Author}'s piece on {topic}, and the point about {detail} stuck with me. {Reason sentence}, so I'm curious: {question that carries this thought into their own team}?»"
  },
  {
    id: "V",
    label: "В: роль і ринок",
    strength: 6,
    needs: null,
    signal: "Конкретного факту не знайдено",
    instruction: "Frame V, role and market. No concrete fact was found, and that is fine: say only what they run and for whom, as the contact record or research.company states it (leave the client type out when it is not stated). Do not mention any post, article or news. Shape: «Hi {Name}, thanks for connecting. I see you run {company}, working mostly with {client type}. {Reason sentence}, so I'm curious: {one question about how their team works}?»"
  },
  {
    id: "D",
    label: "Д: хто відповідає",
    strength: 7,
    needs: "roleUnclear",
    signal: "Незрозуміло, чи це та людина",
    instruction: "Frame D, who owns it. The role is unclear. Shape: «Hi {Name}, thanks for connecting. {Reason sentence}. Quick one: at {company}, who looks after how the team uses AI and shares knowledge, is that you or someone else?»"
  }
];

/** Фрейми, що стоять на факті: без джерела з нашого списку такий текст не показуємо. */
const FACT_FRAMES = new Set(["A", "B", "G", "E"]);

// Питання для фрейму В (таск cc376580): у сухому прогоні 17.12 три чернетки з восьми мали те саме речення.
// Теми з розділу 4 фреймворку; кожному ліду дістається своя, та сама при переписуванні.
export const ROLE_QUESTIONS = [
  "whether AI has changed much in how their team works this year, or not really yet",
  "whether people on the team share what works for them with AI, or it stays with whoever found it",
  "whether senior and junior people on the team use AI in the same way, or it differs a lot by level",
  "when somebody new joins a client account, whether they catch up from something written down or mostly from colleagues",
  "whether what the team knows about a client lives in one place, or mostly with the person who runs the account",
  "whether using AI in the team is something they set a direction for, or people work it out themselves",
  "whether AI is part of the client work itself by now, or more of a side helper for small things",
  "whether handing a client over from one person to another goes smoothly, or a lot of it lives in people's heads",
  "whether the founder is still the one people come to for the background on a client, or the team has it without them",
  "whether they found one way of working with AI that the whole team follows, or everybody has their own",
  "how much of what was agreed with a client a month ago is easy to find for somebody who was not on the call",
  "whether AI helped more with producing the work or with everything around it, like prep and reporting"
];

/** Одне питання на ліда, завжди те саме для того самого id. */
export function roleQuestion(seed = "") {
  let sum = 0;
  for (const char of String(seed)) sum = (sum * 31 + char.codePointAt(0)) >>> 0;
  return ROLE_QUESTIONS[sum % ROLE_QUESTIONS.length];
}

const OWN_WORDS = " Templates and the sample questions in sellerRules show the shape only: write the sentence in your own words for this person and never copy a sample question."
  + " The message has four parts in this order: a greeting with their first name; the fact (or, in frames V and D, no fact); one short reason sentence that says what we do and why that is close to this fact; one question."
  + " The reason sentence is about us («we build», «we help agencies», «we work on»), under 22 words, one idea, no list of features, no company name, no results, adapted to the topic of the fact. Ideas to say in your own words: one shared base an agency's team and its AI work from; keeping what the team knows in one place for people and AI; checking what AI did before anyone calls it done."
  + " In frames A, B, G and E the one question continues that very post, change or article and asks how their own team works; if the same question could go to any other agency, rewrite it. Never ask them to confirm a problem."
  + ` No guesses about them, not even marked as a guess: no «I am guessing», «I assume», «probably», «it looks like your team…». State what the source states and ask the rest. ${FRAME_WORDS[0]}-${FRAME_WORDS[1]} words, exactly one question mark, no links, no long dashes.`;

const BY_ID = new Map(FRAMES.map((frame) => [frame.id, frame]));
const SIGNAL_WINDOW_MS = 90 * 86_400_000;

// Сигнали «зміна в компанії» з пошуку (account-signals.mjs: TYPE_TO_SIGNAL).
const CHANGE_TYPES = new Set(["hiring", "product_or_title", "person_or_leadership", "team_growth", "new_service", "leadership_change"]);
const AI_WORDS = /\bAI\b|\bA\.I\.|artificial intelligence|chat ?gpt|\bGPT|\bLLM|claude|copilot|automation|automat|notion|clickup|asana|monday\.com|airtable|zapier|make\.com|workflow|process(es)?\b|chaos|knowledge base|\btools?\b|штучн|автоматиз|процес/i;
const OWNER_ROLE = /owner|founder|co-?founder|ceo|chief|coo|cmo|cto|president|managing|director|head|partner|principal|власник|засновник|директор|керівник/i;

function fresh(date, now) {
  const at = Date.parse(date || "");
  return Number.isFinite(at) && at >= now - SIGNAL_WINDOW_MS && at <= now + 86_400_000;
}

/** Що є в ліда під кожен фрейм: з картки CRM і з того, що зібрали для листа. */
export function frameData({ contact = {}, research = {}, seed = "", gap = "", now = Date.now() } = {}) {
  const posts = (research.person?.posts || []).filter((row) => row.url && fresh(row.date, now));
  const signals = [...(research.signals || []), ...(research.beforeCall || []).filter((row) => row.whose !== "person")]
    .filter((row) => row.url && fresh(row.date, now));
  const changes = signals.filter((row) => CHANGE_TYPES.has(row.type) || /hir|vacanc|job|new (service|office|market|team|head|ceo|coo)|launch|expan|appoint|join|promot|найм|ваканс|нов/i.test(`${row.title || ""} ${row.text || ""}`));
  // Г це слова самого ліда (v1.2); що пише компанія, іде в Е.
  const aiTalk = posts.filter((row) => AI_WORDS.test(`${row.title || ""} ${row.text || ""}`));
  const position = String(contact.position || "").trim();
  return {
    seed: String(seed || contact.id || ""),
    gap,
    companyTalk: Boolean(research.companyTalk?.going),
    personPost: posts.length > 0,
    companyChange: changes.length > 0,
    aiTalk: aiTalk.length > 0,
    companyMaterial: (research.articles || []).length + signals.length > 0,
    roleUnclear: !position || !OWNER_ROLE.test(position),
    counts: { posts: posts.length, changes: changes.length, aiTalk: aiTalk.length }
  };
}

const MISSING = {
  personPost: "свіжих постів ліда за 3 місяці не знайдено",
  companyChange: "змін у компанії за 90 днів не знайдено",
  aiTalk: "лід публічно не писав про AI чи процеси",
  companyMaterial: "на сайті компанії немає статті за останній рік",
  roleUnclear: "роль зрозуміла: власник чи керівник"
};

/** Кожен фрейм: чи можливий для цього ліда і чому ні. Порядок за силою сигналу. */
export function frameOptions(data) {
  return FRAMES.map((frame) => {
    const ok = !frame.needs || Boolean(data[frame.needs]);
    return { id: frame.id, label: frame.label, hint: frame.signal, strength: frame.strength, available: ok, why: ok ? "" : (frame.id === "E" && data.gap) || MISSING[frame.needs] };
  });
}

/** Найсильніший доступний фрейм за порядком з ноди. Д лише тоді, коли роль неясна. */
export function strongestFrame(data) {
  if (data.roleUnclear) return "D";
  return frameOptions(data).find((row) => row.available && row.id !== "D")?.id || "V";
}

/**
 * Інструкція для моделі. «Сама вибере» дає можливі фрейми в порядку сили і просить узяти
 * найсильніший, для якого є сигнал; обраний руками, але неможливий фрейм падає в «сама вибере».
 */
export function frameForPrompt(id, data) {
  const options = frameOptions(data);
  const possible = options.filter((row) => row.available).map((row) => BY_ID.get(row.id));
  const stop = data.companyTalk
    ? " A conversation with this company is already going from one of our accounts: keep the message neutral and short, and note in verifyBeforeSending that it must be agreed with the person who leads that conversation before sending."
    : "";
  const written = (frame) => (frame.id === "V" ? `${frame.instruction} In frame V only, for this person ask about this: ${roleQuestion(data.seed)}. That is the topic, not the wording: phrase it through what this company does or for whom (its service, client type or channel, when known), so the sentence would not fit another agency.` : frame.instruction);
  const chosen = BY_ID.get(id);
  if (chosen && options.find((row) => row.id === id)?.available) {
    return { id: chosen.id, label: chosen.label, frames: true, instruction: `${written(chosen)}${OWN_WORDS}${stop}` };
  }
  return {
    id: AUTO_TACTIC,
    label: "Сама вибере",
    frames: true,
    instruction: `Pick the frame for the strongest signal this person has, in this order of strength: A (their own fresh post) > B (a change at the company) > G (they wrote about AI or processes) > E (an article or post of their company) > V (no concrete fact). Use D only when it is unclear this is the right person. Use only facts the research holds. Take the detail and the URL from one and the same item. Say «your post» or «you wrote» only about research.person.posts; what comes from research.signals or research.articles belongs to the company or to the named author, so name them. Return the frame id, the signal in a few words, and the URL of the source it stands on in \`frame\`.${OWN_WORDS}${stop}`,
    tactics: possible.map((frame) => ({ id: frame.id, label: frame.label, signal: frame.signal, instruction: written(frame) }))
  };
}

export function frameLabel(id) {
  return BY_ID.get(id)?.label || (id === AUTO_TACTIC ? "Сама вибере" : "");
}

/**
 * Що модель сказала про фрейм, перевірене: id з нашого списку, сигнал коротко, а джерело лише
 * таке, що було серед посилань, які ми їй дали (інакше не показуємо як доказ).
 */
export function checkedFrame(raw, { research = {}, fallbackId = "" } = {}) {
  const source = raw && typeof raw === "object" ? raw : {};
  const id = BY_ID.has(String(source.id || "").trim().toUpperCase()) ? String(source.id).trim().toUpperCase() : (BY_ID.has(fallbackId) ? fallbackId : "");
  if (!id) return null;
  const known = new Set(researchUrls(research));
  const url = String(source.sourceUrl || source.source || "").trim();
  const normal = (value) => value.replace(/[?#].*$/, "").replace(/\/+$/, "").toLowerCase();
  const knownNormal = new Map([...known].map((value) => [normal(value), value]));
  const matched = url ? knownNormal.get(normal(url)) || "" : "";
  const row = [
    ...(research.person?.posts || []).map((post) => ({ ...post, whose: "пост ліда" })),
    ...(research.signals || []).map((item) => ({ ...item, whose: item.publisher || "новина" })),
    ...(research.beforeCall || []).map((item) => ({ ...item, whose: item.whose === "person" ? "пост ліда" : item.publisher || "факт" })),
    ...(research.articles || []).map((item) => ({ ...item, whose: `${item.byLead ? "стаття ліда" : "стаття на сайті компанії"}${item.title ? `: ${item.title}` : ""}` }))
  ].find((item) => item.url && normal(item.url) === normal(matched));
  return {
    id,
    label: BY_ID.get(id).label,
    signal: String(source.signal || "").replace(/\s+/g, " ").trim().slice(0, 200) || BY_ID.get(id).signal,
    sourceUrl: matched || null,
    sourceDate: row?.date ? String(row.date).slice(0, 10) : null,
    sourceKind: row?.whose || (matched ? "джерело" : null),
    // Модель назвала посилання, якого ми їй не давали: не доказ, лише попередження.
    unknownSource: Boolean(url && !matched)
  };
}

/**
 * Чи каже перше повідомлення те, що стоїть у його джерелі (таск cc376580): 23.12 «Your post … about $40»
 * виявилось постом сторінки компанії, а посилання вело на інший пост ліда. «Ваш пост» дозволено лише з постом
 * самого ліда, а числа мають бути в тому ж джерелі. Порожньо: усе сходиться.
 */
export function sourceMismatch(body, frame, { research = {}, contact = {} } = {}) {
  const text = String(body || "");
  const same = (url) => String(url || "").replace(/[?#].*$/, "").replace(/\/+$/, "").toLowerCase();
  const at = same(frame?.sourceUrl);
  const own = at ? [...(research.person?.posts || []), ...(research.articles || []).filter((row) => row.byLead)].find((row) => same(row.url) === at) : null;
  if (/\byour\s+(?:[\w-]+\s+){0,2}(?:post|piece|article|blog|interview)\b|\byou\s+(?:wrote|posted|mentioned|said|shared)\b/i.test(text) && !own) {
    return "the message says the lead wrote it, but the cited source is not one of research.person.posts and not marked byLead";
  }
  const items = [...(research.person?.posts || []), ...(research.signals || []), ...(research.beforeCall || []), ...(research.articles || [])];
  const source = JSON.stringify([at ? items.filter((row) => same(row.url) === at) : research, contact.name, contact.company, contact.position, contact.description]).replace(/(\d)[,\s](?=\d{3})/g, "$1");
  const missing = (text.replace(/(\d)[,\s](?=\d{3})/g, "$1").match(/\d{2,}/g) || []).find((number) => !source.includes(number));
  return missing ? `the number ${missing} is not in the cited source` : "";
}

/** Усі посилання, які ми дали моделі: з них і лише з них береться джерело фрейму. */
export function researchUrls(research = {}) {
  return [
    ...(research.person?.posts || []),
    ...(research.signals || []),
    ...(research.beforeCall || []),
    ...(research.company?.news || []),
    ...(research.articles || [])
  ].map((row) => row?.url).filter(Boolean);
}

const GUESS = /\bI(?:['\u2019]m| am)?\s+(?:just\s+|only\s+)?(?:guess(?:ing)?|assum(?:e|ing)|suspect(?:ing)?|imagin(?:e|ing)|bet(?:ting)?|suppose|presume)\b|\bI['\u2019]d\s+(?:guess|assume|imagine|bet|think)\b|\bmy (?:guess|hunch)\b|\b(?:presumably|probably)\b|\bfrom the outside\b|\bif I(?:['\u2019]m| am) reading\b|\b(?:looks|seems|sounds) like (?:you|your)\b|\byou must (?:be|have)\b/i;
const LINK = /\bhttps?:\/\/|\bwww\.|\b[a-z0-9-]+\.(?:com|io|co|ai|agency|net|org)\b/i;

/**
 * Чи тримається чернетка фреймворку v1.2: факт сходиться з джерелом, здогадок немає, є речення з причиною,
 * одне питання, обсяг у межах. Повертає проблеми словами для моделі; порожньо: чернетку можна показати.
 */
export function framedProblems(body, frame, { research = {}, contact = {} } = {}) {
  const text = String(body || "").trim();
  if (!text) return ["the message is empty"];
  const problems = [];
  if (!frame) problems.push("the frame is not named");
  if (FACT_FRAMES.has(frame?.id) && !frame.sourceUrl) problems.push(`frame ${frame.id} stands on a fact, but its source is not one of the URLs in research`);
  const mismatch = sourceMismatch(text, frame, { research, contact });
  if (mismatch) problems.push(mismatch);
  // Чиє це: названий автор має стояти в джерелі (автор, компанія, назва), інакше слова приписано не тому.
  const same = (url) => String(url || "").replace(/[?#].*$/, "").replace(/\/+$/, "").toLowerCase();
  const cited = [...(research.signals || []), ...(research.beforeCall || []), ...(research.articles || [])].find((row) => frame?.sourceUrl && same(row.url) === same(frame.sourceUrl));
  const named = text.match(/(\p{Lu}[\p{L}-]+)(?: \p{Lu}[\p{L}-]+)*['\u2019]s\s+(?:[\w-]+\s+){0,2}(?:piece|article|post|interview|blog)\b/u)?.[1];
  if (named && cited && !JSON.stringify([cited.author, cited.publisher, cited.title, cited.text, contact.company]).toLowerCase().includes(named.toLowerCase())) problems.push(`the source does not say the piece is by ${named}`);
  const guess = text.match(GUESS)?.[0];
  if (guess) problems.push(`«${guess}» is a guess about the reader: state only what the source states`);
  const words = text.split(/\s+/).length;
  if (words < FRAME_WORDS[0] || words > FRAME_WORDS[1]) problems.push(`${words} words, it must be ${FRAME_WORDS[0]}-${FRAME_WORDS[1]}`);
  const questions = (text.match(/\?/g) || []).length;
  if (questions !== 1) problems.push(`${questions} questions, it must be exactly one`);
  if (!/\b(?:we|our team)\b/i.test(text)) problems.push("there is no reason sentence: say in one sentence what we do and why it is close to this");
  if (LINK.test(text)) problems.push("there is a link in the first message");
  return problems;
}

/** Дослідження без фактів: для чесного фрейму В, коли текст на факті не вийшов або факту немає. */
export function withoutFacts(research = {}) {
  const { signals, beforeCall, articles, person, company, ...rest } = research;
  const { posts, ...who } = person || {};
  const { news, ...about } = company || {};
  return { ...rest, ...(Object.keys(who).length ? { person: who } : {}), ...(Object.keys(about).length ? { company: about } : {}) };
}

/** Фрейм В без моделі (немає зв'язку чи скінчився денний ліміт): текст із фреймворку, без здогадок. */
export function plainFramed(contact = {}) {
  const name = String(contact.name || "").trim().split(/\s+/)[0];
  const company = String(contact.company || "").trim();
  const where = company ? ` I see you ${OWNER_ROLE.test(contact.position || "") ? "run" : "work at"} ${company}.` : "";
  return `Hi${name ? ` ${name}` : ""}, thanks for connecting.${where} We help agencies keep what the team knows in one place, for people and AI, so I'm curious: has AI changed much in how your team works this year, or not really yet?`;
}
