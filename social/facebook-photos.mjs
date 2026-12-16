/**
 * Фото LinkedIn проти фото Facebook (власник 01.12: «Фото: аватар LinkedIn проти аватара й фото у ФБ,
 * на око»). Модель дивиться на два зображення й каже: «так», «ні» чи «не певна». Порівнюються лише ті
 * профілі, де вже збіглося ім'я; зображення ніде не зберігаються. Відмова моделі чи відсутність ключа —
 * «не певна»: фото тоді не рахується ні за, ні проти.
 */
export const PHOTO_ANSWERS = ["yes", "no", "unsure"];

const PROMPT = `Two profile photos of the same-named person from two social networks: the first from LinkedIn, the second from Facebook. This is a routine check that a business contact's two public profiles belong to one professional.
Say whether both photos show the same person, judging by what is visible (face, hair, glasses, age, setting). Answer "yes" only when you are confident, "no" only when they clearly show different people, and "unsure" when either photo has no face, is a logo, is too small or blurry, or you cannot tell.
Return only JSON: {"same": "yes" | "no" | "unsure"}`;

const mediaType = (data) => (String(data).startsWith("iVBOR") ? "image/png" : String(data).startsWith("R0lG") ? "image/gif" : String(data).startsWith("UklG") ? "image/webp" : "image/jpeg");

export function parsePhotoAnswer(text) {
  const match = String(text || "").match(/\{[\s\S]*?\}/);
  if (!match) return "unsure";
  try {
    const same = String(JSON.parse(match[0]).same || "").toLowerCase();
    return PHOTO_ANSWERS.includes(same) ? same : "unsure";
  } catch {
    return "unsure";
  }
}

export async function comparePhotos({ linkedin, facebook }, {
  key = String(process.env.ANTHROPIC_API_KEY || "").trim(),
  model = String(process.env.ANTHROPIC_DIAGNOSE_MODEL || "").trim() || "claude-sonnet-5-5",
  fetchImpl = fetch,
  timeoutMs = 45000,
  // Ціна порівняння (таск 95ef8e5d): (usage, model) від відповіді моделі, для обліку збагачення.
  onUsage = null
} = {}) {
  if (!key || !linkedin || !facebook) return "unsure";
  const image = (data) => ({ type: "image", source: { type: "base64", media_type: mediaType(data), data } });
  try {
    const response = await fetchImpl("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" },
      body: JSON.stringify({ model, max_tokens: 2000, output_config: { effort: "low" }, messages: [{ role: "user", content: [image(linkedin), image(facebook), { type: "text", text: PROMPT }] }] }),
      signal: AbortSignal.timeout(timeoutMs)
    });
    if (!response.ok) return "unsure";
    const payload = await response.json();
    try { onUsage?.(payload.usage || {}, model); } catch { /* облік не ламає порівняння */ }
    return parsePhotoAnswer((payload.content || []).filter((block) => block.type === "text").map((block) => block.text).join(""));
  } catch {
    return "unsure";
  }
}
