import { anty } from "./db.mjs";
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

/**
 * Доступи з нотаток профілю Anty (власник 22.12: «я їх додав в нотатки антіка»): пошта рядком,
 * під нею пароль, далі підписані «Пароль LinkedIn:», «Резервна пошта:» і ключ двоетапного входу.
 */
export function parseAccessNotes(notes) {
  const lines = String(notes || "").split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const found = { login: "", ...Object.fromEntries(ACCESS_FIELDS.map((key) => [key, ""])) };
  const mail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  const label = (line) => /:$/.test(line);
  const after = (pattern) => {
    const at = lines.findIndex((line) => label(line) && pattern.test(line));
    const next = at >= 0 ? lines[at + 1] : "";
    return next && !label(next) ? next : "";
  };
  found.password = after(/парол\S* linkedin|linkedin password/i);
  found.mailPassword = after(/парол\S* пошт/i);
  found.recovery = after(/резервн/i);
  found.twoFactor = lines.find((line) => /^[A-Z2-7]{32}$/.test(line)) || "";
  const at = lines.findIndex((line, i) => mail.test(line) && !(i && label(lines[i - 1])));
  if (at >= 0) {
    found.login = lines[at];
    const next = lines[at + 1] || "";
    if (next && !/\s/.test(next) && !label(next) && next !== found.twoFactor) {
      if (!found.password) found.password = next;
      else if (!found.mailPassword) found.mailPassword = next;
    }
  }
  return found;
}

/** Збережене в «Доступах», а чого там немає — з нотаток Anty. `loginShared`: та сама пошта записана ще в іншому акаунті. */
export async function accessFor(account) {
  const saved = { login: account.login || "", ...readAccess(account) };
  const accounts = await anty.from("wl_accounts").select("id,profile_remote_id").rows();
  const ids = accounts.map((row) => row.profile_remote_id).filter(Boolean);
  const profiles = ids.length ? await anty.from("anty_browser_profiles").select("id,notes").in("id", ids).rows() : [];
  const notes = new Map(profiles.map((row) => [row.id, parseAccessNotes(row.notes)]));
  const own = notes.get(account.profile_remote_id) || parseAccessNotes("");
  const access = Object.fromEntries(Object.keys(saved).map((key) => [key, saved[key] || own[key] || ""]));
  const loginShared = !saved.login && Boolean(own.login)
    && [...notes].some(([id, row]) => id !== account.profile_remote_id && row.login.toLowerCase() === own.login.toLowerCase());
  return { access, loginShared };
}
