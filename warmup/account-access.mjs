import { decryptSecret, encryptSecret } from "./secretbox.mjs";

/**
 * Доступи акаунта LinkedIn (власник 22.12: «щоб усі наші працівники мали до цього доступ»):
 * пароль LinkedIn, пароль пошти, резервна пошта й ключ двоетапного входу. Усе разом лежить
 * зашифрованим у `wl_accounts.password_cipher`; рядок без JSON — пароль, збережений раніше.
 * Агент для сторінки входу бере звідси ж лише `password`.
 */
export const ACCESS_FIELDS = ["password", "mailPassword", "recovery", "twoFactor"];
const MARK = "access:";

export function readAccess(account) {
  const plain = account?.password_cipher ? decryptSecret(account.password_cipher) : null;
  const empty = Object.fromEntries(ACCESS_FIELDS.map((key) => [key, ""]));
  if (!plain) return empty;
  if (!plain.startsWith(MARK)) return { ...empty, password: plain };
  try { return { ...empty, ...JSON.parse(plain.slice(MARK.length)) }; } catch { return empty; }
}

/** Поля, яких у `patch` немає, лишаються як були; порожній рядок стирає. Null — коли не лишилось нічого. */
export function sealAccess(account, patch) {
  // Збережене є, але ключ його не відкриває: записати поверх — значить мовчки стерти чужі доступи.
  if (account?.password_cipher && decryptSecret(account.password_cipher) === null) throw new Error("Збережені доступи не розшифровуються ключем цього сервера");
  const next = readAccess(account);
  for (const key of ACCESS_FIELDS) if (typeof patch?.[key] === "string") next[key] = patch[key].trim().slice(0, 500);
  return ACCESS_FIELDS.some((key) => next[key]) ? encryptSecret(MARK + JSON.stringify(next)) : null;
}
