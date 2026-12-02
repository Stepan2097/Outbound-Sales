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
  linkedin: [
    "First message after the connection is accepted: 2-4 sentences, at most 55 words.",
    "Structure: greeting with the first name; one specific, true observation about their game, product, role or a shared event; ONE open question about their own work (their UA mix, what works, what changed). No pitch, no ask for a call.",
    "Do not name the seller's company in the first message. No links, no emoji, no lists, no arrows between words.",
    "Never write that the message may be irrelevant to them, and never hedge a guess with 'I am guessing'. If there is nothing true to say about them, say less.",
    "Only exception to the call rule: both are going to the same event — then '5 minutes at <event>' is fine.",
    "Write in the language of the person (name, country, profile language). Never repeat a message already sent to this person or their colleagues.",
    "Follow-ups: every one adds something new (a fresh angle, a comparable title, social proof, a concrete low-risk test); never 'just checking in'."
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
