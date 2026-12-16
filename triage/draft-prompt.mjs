/**
 * Запит чернетки наступного повідомлення в LinkedIn (таск dae44e78; баги Д1, Д3, Д5 аудиту 12e73716).
 * Окремий модуль, щоб той самий запит складали і «Сьогодні», і сліпа перевірка (scripts/blind-test.mjs).
 *
 * Що доходить до моделі:
 *  · rules: правила письма (збережені адміном, без них типові, тобто правила Степана);
 *  · moves: 3-5 найближчих ходів зі справжніх розмов Степана, що закінчились дзвінком чи продажем;
 *  · product: картка зі «Смислів» (єдине джерело фактів, цін і посилань) і короткий бриф;
 *  · writingAs: від чийого імені пишемо (персона акаунта), щоб не підписатись чужим ім'ям (Д3);
 *  · scenario: сценарій кампанії й хребет.
 * Посилання дозволені лише з product.sendInDm (Д3: раніше інструкція забороняла посилання, а в даних вони були).
 * Замість «вдалих перших повідомлень» за свіжістю (Д5) ходи відібрано за результатом розмови.
 */

/** Продукт не обрано (людина поза кампанією): каталог «Смислів» і це правило. */
export const NO_PRODUCT_RULE = "No single product was chosen for this conversation. Pick at most one product from the catalog that fits what the lead actually said; if none clearly fits, do not pitch any; ask one qualifying question instead. Never invent offers outside the catalog.";

const SYSTEM = [
  "You write the next LinkedIn message in an ongoing conversation for a lead-gen person at a team that runs and teaches iGaming media buying (Meta, Unity, PWA).",
  "Return only strict JSON {\"text\": \"...\"}.",
  "You write as writingAs.name, the persona of the LinkedIn account this conversation belongs to: a member of the team, not the founder. Never sign or introduce yourself with any other name.",
  "`rules` are the team's writing rules: follow them for voice, length, structure and bans. The first-message structure in them does not apply to a reply.",
  "`moves` are real situations from our conversations that ended in a call or a sale: the situation, what was replied, what happened next. Pick the one closest to where this conversation is and make the same move (what to do next), in your own words. Never copy names, companies, events, numbers, prices or claims from moves; a move with a caveat or note shows what to avoid as well.",
  "`product` is the only source of product facts: name, what we offer, proof, prices, what not to promise. Never state a fact, price, number, client or result that is not in it. If no single product was chosen, follow product.rule.",
  "We offer only ADvantage products from `product`. Never name or offer AdAction or ZM Apps, even if earlier messages in the conversation mention them; if the person asks about them, say that now we talk about ADvantage and continue from the product card.",
  "Links: you may include a URL only if it appears in product.sendInDm, only when the person asked for material or details or is hesitating, and never in a follow-up to silence. No other links.",
  "`scenario` holds the campaign's flow and the spine every campaign shares: follow scenario.howToUse. When campaignApproach is given, write within that approach.",
  "Write in the language of their last message (English if unclear).",
  "kind=reply: answer what they actually said first, then at most one question; offer a short call only when they showed interest or asked for details. Usually 15-60 words.",
  "kind=follow-up: they have not answered our last message. 10-40 words, a new reason to write (see rules), one easy question or an easy way out; no guilt, no 'just following up'. followUpNumber says which touch this is."
].join(" ");

/**
 * Розмова від імені іншої компанії (таск f61f7f8b: Stelemind). Те саме, що SYSTEM, але без iGaming,
 * без «лише ADvantage» і без ходів Степана: `rules` тут фреймворк діалогів цієї компанії з її картки.
 */
export function companySystem(company) {
  const name = String(company || "").trim();
  return [
    `You write the next LinkedIn message in an ongoing conversation for a person at ${name}.`,
    "Return only strict JSON {\"text\": \"...\"}.",
    "You write as writingAs.name, the persona of the LinkedIn account this conversation belongs to. Never sign or introduce yourself with any other name.",
    `\`rules\` are ${name}'s dialogue framework: tone, first-message frames, example dialogues and what may and may not be improvised. Follow them over your own habits. The first-message frames do not apply to a reply.`,
    "`product` is the only source of product facts: what we offer, proof, what not to promise. Never state a fact, price, number, client or result that is not in it.",
    `We talk only about ${name} from \`product\`. Never name or offer ADvantage, AdAction, ZM Apps or anything about iGaming or media buying, even if the conversation mentions them.`,
    "Links: you may include a URL only if it appears in product.sendInDm, only when the person asked for material or details or is hesitating, and never in a follow-up to silence. No other links.",
    "`scenario` holds the campaign's flow: follow scenario.howToUse. When campaignApproach is given, write within that approach.",
    "Write in the language of their last message (English if unclear).",
    "kind=reply: answer what they actually said first, then at most one question. Usually 15-60 words.",
    "kind=follow-up: they have not answered our last message. 10-40 words, a new reason to write, one easy question or an easy way out; no guilt, no 'just following up'. followUpNumber says which touch this is."
  ].join(" ");
}

/** Склад запиту. `extra`: додаткові повідомлення (повтор після перевірки). */
export function replyDraftMessages({ kind = "reply", rules = "", moves = [], scenario = null, campaignApproach = null, followUpNumber = null, contact = {}, product = null, writingAs = null, conversation = [], company = "" }, extra = []) {
  const payload = {
    kind,
    writingAs: { name: writingAs?.name || "" },
    rules,
    moves,
    product,
    scenario,
    campaignApproach,
    followUpNumber,
    contact: { name: contact?.name || "", position: contact?.position || "", company: contact?.company || "", country: contact?.country || "" },
    conversation
  };
  return [
    { role: "system", content: company ? companySystem(company) : SYSTEM },
    { role: "user", content: JSON.stringify(payload) },
    ...extra
  ];
}

/** Що піде в журнал запиту: без текстів розмови, лише з чого складено. */
export function promptSummary({ kind, rules = "", rulesIsDefault = false, moves = [], product = null, writingAs = null, conversation = [], campaignId = null, company = "" }) {
  return {
    kind,
    ...(company ? { company } : {}),
    rules: { source: company ? `card:${company}` : rulesIsDefault ? "default:stepan" : "saved", chars: String(rules).length },
    moves: moves.map((move) => move.id),
    product: product ? { id: product.id || null, name: product.name || null, card: Boolean(product.sections || product.pitch), catalog: Array.isArray(product.catalog) ? product.catalog.length : 0, links: (product.sendInDm || []).length } : null,
    writingAs: writingAs?.name ? "set" : "missing",
    conversationMessages: conversation.length,
    campaignId
  };
}

/** Старі бренди, від імені яких писав Степан: у чернетках ADvantage їх бути не може. */
const FOREIGN_BRAND_RE = /\bad\s?action\b|\bzm\s?-?apps?\b/i;

const URL_RE = /\b(?:https?:\/\/|www\.)[^\s)]+|\b[a-z0-9-]+\.(?:com|io|co|net|org|pro|app|ly|me|gg)\/[^\s)]*/gi;

/**
 * Перевірка результату (Д3: «результат ніхто не перевіряє»). Повертає список проблем словами для
 * моделі; порожній список означає, що чернетку можна показати.
 */
export function checkDraft(text, { kind = "reply", product = null, writingAs = null, company = "" } = {}) {
  const issues = [];
  const body = String(text || "").trim();
  if (!body) return ["The text is empty."];
  const allowed = new Set((product?.sendInDm || []).map((link) => String(link.url || "").replace(/\/+$/, "").toLowerCase()));
  for (const url of body.match(URL_RE) || []) {
    const clean = url.replace(/[.,!?]+$/, "").replace(/\/+$/, "").toLowerCase();
    if (kind === "follow-up" || ![...allowed].some((ok) => clean === ok || clean.endsWith(ok.replace(/^https?:\/\//, "")))) {
      issues.push(`Remove the link ${url}: only links from product.sendInDm are allowed, and none in a follow-up.`);
    }
  }
  if (/\{[^}]{1,40}\}|\[(?:PERSON|COMPANY|LINK|EMAIL|PHONE|HANDLE)_\d+\]|<[^>]{1,30}>/.test(body)) issues.push("Fill or remove the placeholder: write around a fact you do not have.");
  if (company) {
    // Таск f61f7f8b: у розмові іншої компанії ні ADvantage, ні його старих брендів, ні iGaming.
    if (FOREIGN_BRAND_RE.test(body) || /\bADvantage\b/.test(body) || /\badvantage[ .-]?agency\b|\bigaming\b|\bmedia ?buying\b/i.test(body)) issues.push(`Remove ADvantage, AdAction, ZM Apps, iGaming and media buying: we talk only about ${company} from product.`);
  } else if (FOREIGN_BRAND_RE.test(body)) issues.push("Remove AdAction / ZM Apps: we offer only ADvantage products from product.");
  const words = body.split(/\s+/).length;
  const limit = kind === "follow-up" ? 60 : 110;
  if (words > limit) issues.push(`Too long: ${words} words, keep it under ${limit}.`);
  const name = String(writingAs?.name || "").trim().split(/\s+/)[0];
  const signoff = body.split("\n").map((line) => line.trim()).filter(Boolean).at(-1) || "";
  if (name && /^[-\u2013\u2014]?\s*\p{Lu}[\p{L}'-]+$/u.test(signoff) && !signoff.toLowerCase().includes(name.toLowerCase()) && words > 3) {
    issues.push(`The message is signed "${signoff}", but you write as ${name}. Do not sign with another name.`);
  }
  return issues;
}
