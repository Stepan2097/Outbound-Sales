import { readFileSync } from "node:fs";

/**
 * Бібліотека ходів Степана (таски 75654360, dae44e78): 27 ходів і 21 заперечення зі знеособлених
 * розмов LinkedIn, що закінчились дзвінком або продажем. Ноди бази: sales-stepan-moves-library,
 * sales-stepan-objections-map. Для чернетки відповіді обираємо 3-5 найближчих до останнього
 * повідомлення ліда: модель бере з них хід (що робити), а не слова й не факти.
 */
const library = JSON.parse(readFileSync(new URL("./stepan/moves.json", import.meta.url), "utf8"));
export const STEPAN_MOVES = library.moves;

const TOPICS = {
  igaming: /igaming|i-gaming|gambl|casino|казино|гембл|betting|sportsbook|slots?\b|\bftd\b|deposit|депозит|reg2dep|operator|оператор/i,
  media_buying: /media ?buy|медіабаї|медиабай|buyer|баєр|байер|arbitrage|арбітраж|арбитраж|affiliate|афіліат|афілейт|\bcpa\b|traffic|трафік|трафик|creative|креатив/i,
  inapp: /in-?app|mobile app|rewarded|\bua\b|user acquisition|\bdsp\b|playable|\bcpi\b|\bmmp\b|unity|додат|приложен|\bgames?\b|title/i,
  fb_training: /training|навчан|обучен|course|курс|mentor|ментор|facebook|\bfb\b|meta ads|фарм|farm/i
};

/**
 * Поняття, які лід висловлює різними мовами, а хід описано українською з англійськими цитатами.
 * `lead`: як це звучить у повідомленні ліда; `move`: як це названо в ході.
 */
const CONCEPTS = [
  { lead: /price|pricing|cost|how much|rate card|ціна|ціни|вартість|скільки коштує|цена|стоимость|prix|cena/i, move: /ціни|ціну|ціна|price/i },
  { lead: /busy|no time|swamped|later|next (week|month)|after (the )?(holidays|conference)|зайнят|занят|пізніше|позже|не зараз|не сейчас|occupé|zajęty/i, move: /зайнят|пізніше|слот|busy|later|вікно/i },
  { lead: /vacation|holiday|off until|out of office|відпустк|отпуск|congé|urlop/i, move: /відпустк/i },
  { lead: /what (do|does) (you|your company) do|who are you|what is it about|what('s| is) this about|про що|о чем|що ви робите|чем занимаетесь|what do you want to (talk|speak)/i, move: /що ви взагалі робите|про що хочете|що ви робите|чим можу допомогти/i },
  { lead: /why (do you|are you) ask|why do you want to know|навіщо|зачем|pourquoi/i, move: /навіщо/i },
  { lead: /collect(ing)? (info|information|data)|fishing|збира(єте|ти) інформац|собира(ете|ть) информац/i, move: /збираєте інформацію|внутрішні дані/i },
  { lead: /\bnda\b|confidential|can'?t (share|disclose)|не можу розкривати|не могу (раскрыть|рассказать)/i, move: /nda|розкривати/i },
  { lead: /(an |any )?offer\b|are you selling|sales pitch|is this a pitch|пропозиці|предложени|продаєте|продаете/i, move: /пропозиці|пітч/i },
  { lead: /competitor|we do (the same|this too)|same as (us|you)|work for us|конкурент/i, move: /конкурент/i },
  { lead: /not (that |so )?profitable|we (already )?have better|не вигідно|невыгодно/i, move: /вигідно/i },
  { lead: /affiliate|афілейт|аффилиат|партнерк|no in-?house|без свого баїнгу/i, move: /афілейт|in-house|баїнгу/i },
  { lead: /pwa|web-?view|apps?\b|додат|приложен|not (yet )?(working|tried)|новий напрям|haven'?t tried/i, move: /pwa|апк|апки|app/i },
  { lead: /send (me )?(more )?(info|details|deck|materials?)|скиньте|скинь|надішліть|пришлите|envoyez|wyślij/i, move: /скиньте|матеріал|деталі/i },
  { lead: /not (a )?technical|не технічн|не технич|finance|фінанс/i, move: /технічн|фінанс/i },
  { lead: /postpone|put on hold|later this year|відклали|отложили|paused (tests|testing)/i, move: /відклали|тест/i },
  { lead: /not worth|too much (hassle|effort)|don'?t see the point|не бачу сенсу|не вижу смысла|морок/i, move: /сенсу|мороки|відмовляється|worries/i },
  { lead: /how much (can|will) (i|we) (make|earn)|profit|roi|return|заробл|прибут|прибыл|заработ/i, move: /зароблю|прибут/i },
  { lead: /against (the )?(rules|policy|tos)|won'?t offer|не буду пропонувати|не буду предлагать|порушує|нарушает/i, move: /порушує|правила/i },
  { lead: /who (is|are) (your )?client|which (brand|client)|хто клієнт|кто клиент/i, move: /хто клієнт|хто ваш клієнт/i },
  { lead: /don'?t use|we don'?t (do|run)|не використовуємо|не используем|не робимо|не делаем/i, move: /каже «ні»|не використовуємо|не робимо/i },
  { lead: /\b(call|meet|zoom|meeting)\b|созвон|дзвін|зідзвон|зустр|встреч|calendly/i, move: /дзвін|call|зустр|стенд/i },
  { lead: /event|conference|expo|summit|sigma|ice\b|конференц|івент|ивент/i, move: /поді[яюї]|стенд|конференц/i },
  { lead: /wrong person|not (the )?right person|not my area|не той|не та людина|не по адресу/i, move: /не та людина|контакт/i },
  { lead: /new (role|job|position)|just joined|нова посада|новая должность/i, move: /нова посада|нової роботи|змінив роботу/i }
];

const FOLLOW_UP_MOVE = /пауз|загуб|мовч|тиш|дотик|холодний|зрива|відпустк|не з'явився|повернення/i;

export function topicOf(text = "") {
  let best = "";
  let bestScore = 0;
  for (const [topic, pattern] of Object.entries(TOPICS)) {
    const score = (String(text).match(new RegExp(pattern.source, "gi")) || []).length;
    if (score > bestScore) { best = topic; bestScore = score; }
  }
  return best;
}

function tokens(text = "") {
  return new Set(String(text).toLowerCase().match(/[\p{L}\d]{4,}/gu) || []);
}

function moveText(move) {
  return [move.title, move.situation, move.reply].filter(Boolean).join(" ");
}

/**
 * 3-5 найближчих ходів до розмови. Лід щойно щось сказав (kind=reply): головне, що він сказав в
 * останньому повідомленні; лід мовчить (follow-up): ходи про паузи й повернення. Тема (iGaming,
 * медіабаїнг, InApp, навчання FB) лише додає вагу. Без жодного збігу повертає найкращі за темою.
 */
export function nearestMoves({ conversation = [], contact = {}, kind = "reply", limit = 4 } = {}) {
  const count = Math.min(5, Math.max(3, Number(limit) || 4));
  const theirs = conversation.filter((message) => message.from === "them");
  const lastTheirs = theirs.at(-1)?.text || "";
  const recent = conversation.slice(-4).map((message) => message.text).join(" ");
  const topic = topicOf([contact.position, contact.company, recent].join(" "));
  const leadTokens = tokens(lastTheirs);
  const leadConcepts = CONCEPTS.filter((concept) => concept.lead.test(kind === "follow-up" ? recent : lastTheirs));
  const scored = STEPAN_MOVES.map((move) => {
    const text = moveText(move);
    let score = 0;
    for (const concept of leadConcepts) if (concept.move.test(text)) score += 4;
    const own = tokens(text);
    for (const token of leadTokens) if (own.has(token)) score += 0.5;
    if (topic && move.topic === topic) score += 1.5;
    if (kind === "follow-up" && FOLLOW_UP_MOVE.test(text)) score += 3;
    if (kind === "reply" && move.type === "objection" && leadConcepts.length) score += 1;
    if (move.topic === "fb_training") score -= 1;
    return { move, score };
  });
  scored.sort((left, right) => right.score - left.score || left.move.id.localeCompare(right.move.id));
  return scored.slice(0, count).map(({ move, score }) => ({
    id: move.id,
    type: move.type,
    topic: move.topic || null,
    result: move.result,
    situation: move.situation,
    whatWasReplied: move.reply,
    whatHappenedNext: move.next || null,
    ...(move.caveat ? { caveat: move.caveat } : {}),
    ...(move.note ? { note: move.note } : {}),
    score: Math.round(score * 10) / 10
  }));
}
