import { createHash, randomBytes } from "node:crypto";

/**
 * Особисті ключі доступу (власник 27.11: «щоб чат гпт підключався до оутбаун і мав можливість
 * писати листи людям через лінкедин … дати таку можливість Богдану»). Ключ — це сама людина:
 * ChatGPT (чи Claude) із ним бачить і робить рівно те, що вона в порталі, не більше. Перевіряється
 * хеш; сам ключ зберігається запечатаним ключем сервера, щоб людина завжди бачила свою адресу
 * (30.11). Нова адреса — старий ключ перестає працювати одразу.
 */
export const TOKEN_PREFIX = "obk_";
const MAX_TOKENS_PER_USER = 10;

const hashOf = (token) => createHash("sha256").update(String(token)).digest("hex");

/**
 * Одна постійна адреса MCP на людину (власник 30.11: «воно ж однакове — не уточнюй, чат гпт чи клод,
 * а просто що це MCP»). Внутрішня назва клієнта лишилась «chatgpt», щоб видані адреси працювали далі.
 */
export const CLIENTS = { chatgpt: "MCP" };

/**
 * A new key for this person. `encrypt` keeps the key itself (sealed with the
 * server's key) so the address can be shown again — власник 30.11: «хай лінка
 * вже буде створена і завжди показується, окрема для кожної особи».
 */
export function issueToken(list, { userId, email, label = "", client = "chatgpt", encrypt = null }) {
  const plain = `${TOKEN_PREFIX}${randomBytes(24).toString("base64url")}`;
  const row = {
    id: randomBytes(6).toString("hex"),
    userId: String(userId || ""),
    email: String(email || "").toLowerCase(),
    client: CLIENTS[client] ? client : "chatgpt",
    label: String(label || "").replace(/\s+/g, " ").trim().slice(0, 60) || CLIENTS[client] || "ChatGPT",
    hash: hashOf(plain),
    ...(encrypt ? { cipher: encrypt(plain) } : {}),
    createdAt: new Date().toISOString(),
    lastUsedAt: null
  };
  const others = (list || []).filter((item) => item.userId !== row.userId);
  const own = (list || []).filter((item) => item.userId === row.userId).slice(-(MAX_TOKENS_PER_USER - 1));
  return { plain, row, list: [...others, ...own, row] };
}

/** The record a presented key belongs to, or null. Only the hash is compared — the key is never stored. */
export function tokenRow(list, presented) {
  const text = String(presented || "").trim();
  if (!text.startsWith(TOKEN_PREFIX) || text.length < TOKEN_PREFIX.length + 20) return null;
  const hash = hashOf(text);
  return (list || []).find((row) => row.hash === hash) || null;
}

/** What a person sees of their own keys: never the key or its hash. */
export function publicToken(row) {
  return { id: row.id, label: row.label, client: row.client || "chatgpt", createdAt: row.createdAt, lastUsedAt: row.lastUsedAt };
}

/**
 * One standing key per client for this person: missing ones (or old ones whose key was never kept)
 * are made. Returns the new list and whether it changed.
 */
export function ensureClientTokens(list, { userId, email, encrypt }) {
  let next = list || [];
  let changed = false;
  for (const client of Object.keys(CLIENTS)) {
    const own = next.filter((row) => row.userId === userId && (row.client || "chatgpt") === client);
    if (own.some((row) => row.cipher)) continue;
    next = next.filter((row) => !own.includes(row));
    next = issueToken(next, { userId, email, client, encrypt }).list;
    changed = true;
  }
  return { list: next, changed };
}

/** A new address for one client: the old key stops working at once. */
export function rotateClientToken(list, { userId, email, client, encrypt }) {
  const rest = (list || []).filter((row) => !(row.userId === userId && (row.client || "chatgpt") === client));
  return issueToken(rest, { userId, email, client, encrypt });
}

export function revokeToken(list, { id, userId }) {
  return (list || []).filter((row) => !(row.id === id && row.userId === userId));
}
