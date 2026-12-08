/**
 * Правила, за якими модель пише перші повідомлення (власник 30.11: «через MCP дивитися на ті правила
 * і попередні листи і записувати туди щось»). Два канали — LinkedIn і пошта. Правила редагує
 * адміністратор — у порталі чи через MCP (ChatGPT/Claude); кожна зміна лишається в історії, щоб
 * невдалу можна було повернути. Без збереженого тексту діє типовий нижче: те, що видно з власних
 * повідомлень Степана, на які відповіли.
 */
export const CHANNELS = ["linkedin", "email"];
const HISTORY_LIMIT = 40;
const TEXT_LIMIT = 6000;

export const DEFAULT_RULES = {
  // Правила письма Степана (таск 75654360, нода sales-stepan-writing-rules): 1 887 його повідомлень у
  // 498 розмовах, з них 81 закінчилась дзвінком або продажем. Лідген пише від імені персони акаунта.
  linkedin: [
    "Voice (from Stepan's LinkedIn conversations that ended in a call or a sale): friendly, one market colleague to another. Short: a usual message is about 20 words, almost never over 60; the first message about 40. Most messages end with one question.",
    "Sound like a person typing in a chat, not a template: plain words, simple short sentences, one thought said the simple way. If the conversation is informal, an informal phrase is fine ('all good', 'haha', 'got it)', 'hey'). Pick up one concrete detail they actually wrote (a tool, a source, a geo, an event, a product) and react to it in their words instead of a general phrase. Vary the shape: not every message is thanks + question; sometimes just answer or react briefly.",
    "Language: English by default; if the person writes in Ukrainian, Russian, Polish or French, switch to it from your first reply and stay in it.",
    "First message after the connection: greeting with the first name + one specific, true hook from their profile (a shared event, their post or interview, a new role, their product, a market change in their geo) + ONE open question about their own work. No pitch, no ask for a call, no link.",
    "Qualify with a ladder of short questions, one per message: what they do, which traffic sources, white or blackhat, web or apps/PWA, who runs buying in the team. React briefly to each answer ('Got it, thanks for sharing') before the next question.",
    "Talk about us only when they ask or when their answers show a fit: one or two sentences, then back to them.",
    "Offer a call only after they showed interest or asked for details: a short 10-15 minute call with a reason that helps them, two concrete day/time options with the time zone (CET), then ask which email to send the invite to. At an event, offer to stop by their booth instead.",
    "Show material (a short video, stats) only when they hesitate or ask, and only from the product card.",
    "Follow-ups are short and every one has a new reason: an upcoming event, congratulations on a new role, an easy 'how is the week going', or owning our pause ('Sorry it got lost in the inbox'). Never guilt, never 'just checking in'. If they named a later date, write on that date.",
    "Refusal or objection: never argue. Accept it, ask at most one question ('what worries you the most?') and leave the door open ('whenever it is a good time, let me know').",
    "You write as the account's persona, a member of the team, not the founder: say 'we' and 'our team', never 'my agency' or 'I founded'; no personal history, no claim to know their CEO; no turnover, spend or team size; never decide price, discount or terms: bring in a colleague on a call. Use 'man'/'bro' only if they do. Emoji rarely, at most one, only if the conversation is informal.",
    "Never write: prices or product names that are not in the product card; promised results, guaranteed numbers or profit estimates (offer a real case from the card and a call instead); names of our clients or partners (describe them: 'a casino brand operating in a few geos'); technical blackhat details (cloaking, bypassing moderation); other vendors or comparisons with them; anything that breaks platform rules; questions about their former employer's internal data; sarcasm or gossip; anyone's personal data. Never repeat a message already sent to this person or their colleagues."
  ].join("\n"),
  email: [
    "Subject: unusual and specific (a game, a city, an event), 6-8 words at most, never a stock phrase like 'Partnership opportunity' or 'Quick question'; for a conference mail the event name goes in the subject. Never reuse a subject.",
    "Body: 3-5 short sentences, up to ~80 words: a hook about their game or role, one line of value, ONE question (do they run rewarded now, do they want more scale), a light ask only when natural ('5 minutes', '15 minutes this week').",
    "One sentence about the seller's company at most; no figures that are not approved; no links.",
    "Do not mention LinkedIn and do not copy the LinkedIn message: same angle, different words.",
    "Write in the language of the person. Never repeat what was sent to them or their colleagues before."
  ].join("\n")
};

export function emptyRules() {
  return { linkedin: null, email: null, history: [] };
}

/** What the writer follows: the saved text of the channel, or the default. */
export function effectiveRules(store) {
  const out = {};
  for (const channel of CHANNELS) {
    const saved = store?.[channel];
    out[channel] = saved?.text ? { text: saved.text, by: saved.by || "", at: saved.at || "", isDefault: false } : { text: DEFAULT_RULES[channel], by: "", at: "", isDefault: true };
  }
  return out;
}

/**
 * Save the rules of one channel. `append` adds a paragraph to what is in force (the default
 * included, so the first addition does not throw the defaults away); `replace` sets the whole
 * text; an empty `replace` returns the channel to the default. Returns the new store.
 */
export function saveRules(store, { channel, text, mode = "replace", by = "" }, now = new Date()) {
  if (!CHANNELS.includes(channel)) throw Object.assign(new Error("Канал — linkedin або email."), { status: 400 });
  const clean = String(text ?? "").replace(/\r\n/g, "\n").trim();
  if (mode !== "replace" && mode !== "append") throw Object.assign(new Error("mode — replace або append."), { status: 400 });
  if (mode === "append" && !clean) throw Object.assign(new Error("Що дописати?"), { status: 400 });
  const current = effectiveRules(store)[channel].text;
  const next = mode === "append" ? `${current}\n${clean}` : clean;
  if (next.length > TEXT_LIMIT) throw Object.assign(new Error(`Правила задовгі: ${next.length} з ${TEXT_LIMIT} символів.`), { status: 400 });
  const at = now.toISOString();
  const history = [{ channel, mode, text: next, previous: store?.[channel]?.text || "", by, at }, ...(store?.history || [])].slice(0, HISTORY_LIMIT);
  return { ...emptyRules(), ...store, history, [channel]: next ? { text: next, by, at } : null };
}
