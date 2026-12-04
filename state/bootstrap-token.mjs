import { createHash, timingSafeEqual } from "node:crypto";
import * as nodeFs from "node:fs";
import { dirname } from "node:path";
import { writeFileAtomic } from "./atomic-write.mjs";

/**
 * Одноразовий токен на створення власника робочого простору.
 *
 * `POST /api/auth/bootstrap` відкритий для всіх, поки список користувачів порожній. Він
 * порожній не лише на першому запуску: досить, щоб файл стану зник або том не
 * підключився, і перший, хто постукає, стає адміністратором із доступом до CRM.
 * Тому власника створює лише той, хто має токен з оточення сервера
 * (`OUTBOUND_BOOTSTRAP_TOKEN`): без нього маршрут відмовляє завжди.
 *
 * Одноразовість: відбиток використаного токена дописується у файл поруч зі станом
 * (`.bootstrap-token.used`). Стан може зникнути, а змінна в оточенні лишитись, і той
 * самий токен удруге вже не спрацює. У файлі лежить SHA-256, сам токен не зберігається.
 */

export const BOOTSTRAP_TOKEN_ENV = "OUTBOUND_BOOTSTRAP_TOKEN";
export const BOOTSTRAP_TOKEN_MIN_LENGTH = 24;

const digest = (value) => createHash("sha256").update(String(value)).digest();

function usedDigests(usedPath, fs) {
  try {
    return new Set(fs.readFileSync(usedPath, "utf8").split("\n").map((line) => line.trim()).filter(Boolean));
  } catch (error) {
    if (error?.code === "ENOENT") return new Set();
    throw error;
  }
}

/**
 * Перевірити токен із запиту. Повертає `{ ok: true, burn }` або `{ ok: false, status, error }`.
 * `await burn()` викликають після того, як власника створено: з цього моменту токен
 * мертвий. Файл відбитків переписується цілком і атомарно, як і решта стану.
 */
export function checkBootstrapToken(provided, { env = process.env, usedPath, fs = nodeFs } = {}) {
  const expected = String(env[BOOTSTRAP_TOKEN_ENV] || "").trim();
  if (expected.length < BOOTSTRAP_TOKEN_MIN_LENGTH) {
    return {
      ok: false,
      status: 403,
      error: `Створення власника вимкнено. Щоб створити першого адміністратора, задай на сервері змінну ${BOOTSTRAP_TOKEN_ENV} (від ${BOOTSTRAP_TOKEN_MIN_LENGTH} символів), перезапусти портал і введи цей токен у формі.`
    };
  }
  const given = String(provided || "").trim();
  if (!given || !timingSafeEqual(digest(given), digest(expected))) {
    return { ok: false, status: 403, error: "Токен запуску не підходить. Власника створює лише той, хто має токен з оточення сервера." };
  }
  const fingerprint = digest(expected).toString("hex");
  if (usedPath && usedDigests(usedPath, fs).has(fingerprint)) {
    return {
      ok: false,
      status: 403,
      error: `Цей токен запуску вже використано. Задай на сервері новий ${BOOTSTRAP_TOKEN_ENV} і перезапусти портал.`
    };
  }
  return {
    ok: true,
    async burn() {
      if (!usedPath) return;
      fs.mkdirSync(dirname(usedPath), { recursive: true });
      const all = usedDigests(usedPath, fs).add(fingerprint);
      await writeFileAtomic(usedPath, `${[...all].join("\n")}\n`);
    }
  };
}
