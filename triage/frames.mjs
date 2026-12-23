// Фрейми першого повідомлення Stelemind (таск 95ef8e5d, 16.12.2026).
//
// Для картки Stelemind тактики листа ADvantage (triage/tactics.mjs: revshare, CPA, застосунки)
// не підходять. Замість них п'ять фреймів з ноди stelemind-linkedin-dialog-framework-2026-12
// (розділ 3) з порядком сили сигналів: свіжий пост ліда (А) сильніший за зміну в компанії (Б),
// та сильніша за розмову про AI (Г), далі роль і ринок (В), а коли незрозуміло, чи це та людина,
// питаємо, хто відповідає (Д). Сила 1 («з компанією вже йде розмова») не фрейм, а стоп:
// картка показує, з ким узгодити, і лист позначено.
//
// Як і тактики, фрейм працює лише тоді, коли є дані під нього: пост без поста це вигадка.
// Модель повертає, який фрейм узяла, на якому сигналі і з якого джерела; джерело має бути
// одним із посилань, які ми їй дали, інакше воно не показується як доказ.

import { AUTO_TACTIC } from "./tactics.mjs";

export const FRAME_COMPANY = "Stelemind";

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
    instruction: "Frame A, the lead's own post. Open with one specific post from research.person.posts: name its topic and one concrete detail from it in the lead's terms, then ask one light question about it (is that across their clients or in their own company). Template: «Hi {Name}, thanks for connecting. Your post about {topic} stuck with me, especially {detail}. Curious, is that something you see across your clients, or more in {company} itself?»"
  },
  {
    id: "B",
    label: "Б: зміна в компанії",
    strength: 3,
    needs: "companyChange",
    signal: "Зміна в компанії: найм, нова послуга, ринок, ріст команди, новий керівник",
    instruction: "Frame B, a change at the company. Name one dated change from research.signals or research.beforeCall (hiring, new service, new market, team growth, new leader) as the source states it, congratulate briefly, and ask whether it grows the current setup or is a new direction. Never treat the change as a problem. Template: «Hi {Name}, good to connect. I saw {company} {event}. Congrats. Is that growing the current setup, or a new direction for you?»"
  },
  {
    id: "G",
    label: "Г: AI і процеси",
    strength: 4,
    needs: "aiTalk",
    signal: "Лід згадував AI, інструменти, процеси, хаос у команді",
    instruction: "Frame G, AI and processes. The lead (or the company) wrote publicly about AI, tools (ChatGPT, Notion, ClickUp), processes or chaos in the team: name what exactly was said, then ask whether it works across the whole team or still sits with a few people. Template: «Hi {Name}, thanks for connecting. You wrote about {what about AI or processes}. Curious, is that working across the whole team now, or still mostly a few people who figured it out?»"
  },
  {
    id: "V",
    label: "В: роль і ринок",
    strength: 5,
    needs: null,
    signal: "Свіжих деталей немає",
    instruction: "Frame V, role and market. No fresh detail: say what they run and for whom (only from the contact record or research.company), then one question about whether AI changed how the team works this year. Template: «Hi {Name}, thanks for connecting. I see you run {company}, working mostly with {client type}. Out of curiosity, has AI changed much in how your team works this year, or not really yet?»"
  },
  {
    id: "D",
    label: "Д: хто відповідає",
    strength: 6,
    needs: "roleUnclear",
    signal: "Незрозуміло, чи це та людина",
    instruction: "Frame D, who owns it. The role is unclear: ask in one line who at the company looks after how the team uses AI and shares knowledge. Template: «Hi {Name}, thanks for connecting. Quick one: at {company}, who looks after how the team uses AI and shares knowledge, is that you or someone else?»"
  }
];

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

const OWN_WORDS = " Templates and the sample questions in sellerRules show the shape only: write the sentence in your own words for this person and never copy a sample question. In frames A, B and G the one question is about that very post, change or statement; do not switch to a general question about AI or about how the team shares knowledge.";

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
export function frameData({ contact = {}, research = {}, seed = "", now = Date.now() } = {}) {
  const posts = (research.person?.posts || []).filter((row) => row.url && fresh(row.date, now));
  const signals = [...(research.signals || []), ...(research.beforeCall || []).filter((row) => row.whose !== "person")]
    .filter((row) => row.url && fresh(row.date, now));
  const changes = signals.filter((row) => CHANGE_TYPES.has(row.type) || /hir|vacanc|job|new (service|office|market|team|head|ceo|coo)|launch|expan|appoint|join|promot|найм|ваканс|нов/i.test(`${row.title || ""} ${row.text || ""}`));
  const aiTalk = [...posts, ...signals].filter((row) => AI_WORDS.test(`${row.title || ""} ${row.text || ""}`));
  const position = String(contact.position || "").trim();
  return {
    seed: String(seed || contact.id || ""),
    companyTalk: Boolean(research.companyTalk?.going),
    personPost: posts.length > 0,
    companyChange: changes.length > 0,
    aiTalk: aiTalk.length > 0,
    roleUnclear: !position || !OWNER_ROLE.test(position),
    counts: { posts: posts.length, changes: changes.length, aiTalk: aiTalk.length }
  };
}

const MISSING = {
  personPost: "свіжих постів ліда за 3 місяці не знайдено",
  companyChange: "змін у компанії за 90 днів не знайдено",
  aiTalk: "лід і компанія публічно не писали про AI чи процеси",
  roleUnclear: "роль зрозуміла: власник чи керівник"
};

/** Кожен фрейм: чи можливий для цього ліда і чому ні. Порядок за силою сигналу. */
export function frameOptions(data) {
  return FRAMES.map((frame) => {
    const ok = !frame.needs || Boolean(data[frame.needs]);
    return { id: frame.id, label: frame.label, hint: frame.signal, strength: frame.strength, available: ok, why: ok ? "" : MISSING[frame.needs] };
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
  const written = (frame) => (frame.id === "V" ? `${frame.instruction} In frame V only, for this person ask about this instead of the template's question: ${roleQuestion(data.seed)}. That is the topic, not the wording: phrase it through what this company does or for whom (its service, client type or channel, when known), so the sentence would not fit another agency.` : frame.instruction);
  const chosen = BY_ID.get(id);
  if (chosen && options.find((row) => row.id === id)?.available) {
    return { id: chosen.id, label: chosen.label, frames: true, instruction: `${written(chosen)}${OWN_WORDS}${stop}` };
  }
  return {
    id: AUTO_TACTIC,
    label: "Сама вибере",
    frames: true,
    instruction: `Pick the frame for the strongest signal this person has, in this order of strength: A (their own fresh post) > B (a change at the company) > G (they wrote about AI or processes) > V (no fresh detail). Use D only when it is unclear this is the right person. Use only facts the research holds. Take the detail and the URL from one and the same item. Say «your post» or «you wrote» only about research.person.posts; what comes from research.signals was published by the company, so say the company posted it. Return the frame id, the signal in a few words, and the URL of the source it stands on in \`frame\`.${OWN_WORDS}${stop}`,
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
    ...(research.beforeCall || []).map((item) => ({ ...item, whose: item.whose === "person" ? "пост ліда" : item.publisher || "факт" }))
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
  const own = at ? (research.person?.posts || []).find((row) => same(row.url) === at) : null;
  if (/\byour\s+(?:[\w-]+\s+){0,2}post\b|\byou\s+(?:wrote|posted|mentioned|said|shared)\b/i.test(text) && !own) {
    return "the message says the lead wrote it, but the cited source is not one of research.person.posts";
  }
  const items = [...(research.person?.posts || []), ...(research.signals || []), ...(research.beforeCall || [])];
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
    ...((research.company?.news || []))
  ].map((row) => row?.url).filter(Boolean);
}
