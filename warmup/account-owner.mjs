/**
 * Хто може писати від імені акаунта LinkedIn.
 *
 * Акаунт веде одна людина (`accountLeadgens` у стані: акаунт → її id). Відповідь у розмові
 * й перше повідомлення йдуть ліду від імені цього акаунта, тож ставить їх у чергу лише
 * вона або адміністратор. До 04.12.2026 це правило стояло тільки в інструменті MCP
 * `send_message`; сам маршрут `/api/warmup/inbox/reply` і перше повідомлення
 * (`/api/warmup/first-messages/send`, MCP `send_first_message`) приймали будь-який
 * `accountId` від будь-кого із входом. Тепер перевірка стоїть у маршрутах, а текст
 * відмови один на всі шляхи.
 */

export const FOREIGN_ACCOUNT_WRITE = "Цей акаунт веде інша людина: писати з нього не можна.";

/** `profile`: профіль того, хто просить; `leadgens`: мапа акаунт → id людини, що його веде. */
export function leadsAccount(profile, leadgens, accountId) {
  if (!profile) return false;
  if (profile.role === "admin") return true;
  const id = String(accountId || "");
  return Boolean(id && profile.id) && (leadgens || {})[id] === profile.id;
}
