/**
 * Чернетки відповідей у розмовах LinkedIn (02.12, таск 4d27919c): текст, який ChatGPT чи Claude
 * через MCP підготували для розмови, але не надіслали. Чернетка ніколи не стає в чергу акаунта:
 * людина бачить її в полі відповіді цієї розмови в порталі й сама вирішує, надсилати чи ні.
 * Надіслали відповідь у розмову: чернетка зникає.
 *
 * Зберігається в стані робочого простору (як мітки «Вхідних»), ключ: акаунт і розмова.
 */

export const draftKey = (accountId, threadKey) => `${accountId}|${threadKey}`;

/** Скільки чернеток тримати і як довго: старіші за місяць нікому вже не потрібні. */
export const DRAFTS_KEPT = 500;
export const DRAFT_TTL_MS = 30 * 24 * 3600_000;

export function replyDraftStore({ read, write, clock = () => Date.now() }) {
  const all = () => {
    const value = read();
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  };
  const fresh = (draft) => draft && typeof draft.text === "string" && draft.text
    && clock() - Date.parse(draft.at || 0) < DRAFT_TTL_MS;

  return {
    get(accountId, threadKey) {
      const draft = all()[draftKey(accountId, threadKey)];
      return fresh(draft) ? draft : null;
    },
    /** Записати чернетку; порожній текст прибирає її. Повертає те, що лежить тепер. */
    async set(accountId, threadKey, { text, by = null, source = null } = {}) {
      const key = draftKey(accountId, threadKey);
      const kept = Object.entries(all()).filter(([at, draft]) => at !== key && fresh(draft));
      const draft = text ? { text, by, source, at: new Date(clock()).toISOString() } : null;
      if (draft) kept.push([key, draft]);
      kept.sort(([, a], [, b]) => Date.parse(b.at) - Date.parse(a.at));
      await write(Object.fromEntries(kept.slice(0, DRAFTS_KEPT)));
      return draft;
    },
    async clear(accountId, threadKey) {
      if (!all()[draftKey(accountId, threadKey)]) return;
      await this.set(accountId, threadKey, { text: "" });
    }
  };
}
