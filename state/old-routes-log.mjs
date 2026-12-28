import { appendFile } from "node:fs/promises";

/**
 * Хто кличе старі адреси (таск a9718c4c). 28.12 прибрано 43 адреси, яких не кликав жоден екран;
 * журналу запитів у проксі немає, а журнал контейнера зникає з кожним деплоєм. Тож виклик адреси,
 * якої вже немає (404), і виклик старої адреси, яку лишили через сумнів, лягає рядком сюди, поруч
 * зі станом. Рядок є: комусь адреса потрібна, пакет вертається одним `git revert`.
 *
 * Тіло запиту й параметри не пишуться: там бувають ключі. Та сама адреса від тієї самої людини
 * лягає не частіше разу на хвилину, щоб цикл у чужому скрипті не роздув файл.
 */
let path = "";
const lastAt = new Map();

export function useOldRoutesLog(file) {
  path = file;
}

export async function logOldRoute({ method, route, status, email = "", personalKey = false }, now = Date.now()) {
  const key = `${method} ${route} ${email}`;
  if (now - (lastAt.get(key) ?? -Infinity) < 60_000) return false;
  if (lastAt.size > 1000) lastAt.clear();
  lastAt.set(key, now);
  const entry = { at: new Date(now).toISOString(), request: `${method} ${String(route).slice(0, 200)}`, status, email, ...(personalKey ? { personalKey } : {}) };
  console.warn(`[стара адреса] ${entry.request} → ${status}`);
  if (path) await appendFile(path, `${JSON.stringify(entry)}\n`, "utf8").catch((error) => console.warn(`[old-routes-log] ${error.message}`));
  return true;
}
