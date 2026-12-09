/**
 * Особисті акаунти LinkedIn, яких немає в системі (власник 09.12: «степан розсилає тільки зі свого
 * особистого акаунту лінкедин … всі ті діалоги що я недавно імпортнув мають стояти на його лінкедин
 * акаунт, він до системи ніколи не буде підключений»).
 *
 * Такий акаунт не підключений і не буде: агент у ньому не працює, а його розмови живуть у CRM як
 * повідомлення з експорту LinkedIn (activities, origin linkedin_export, user_id людини). Тут вони
 * показуються чату як розмови окремого акаунта `personal:<id людини>`: читаються, шукаються, під них
 * пишуться чернетки в картку CRM. Надіслати з нього система не може, і чат каже про це прямо.
 *
 * Читання через `crm(path)` (PostgREST) сторінками по 1000, результат кілька хвилин у пам'яті.
 */

export const PERSONAL_PREFIX = "personal:";
const CACHE_MS = 5 * 60 * 1000;
const PAGE = 1000;
const MAX_PAGES = 40;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const isPersonalAccount = (accountId) => String(accountId || "").startsWith(PERSONAL_PREFIX);

export function personalAccounts({ crm, me, admin }) {
  let cache = null;

  async function get(path) {
    const answer = await crm(path);
    if (answer.status >= 400) throw new Error(answer.data?.message || answer.data?.error || `CRM відповіла ${answer.status}`);
    return Array.isArray(answer.data) ? answer.data : [];
  }

  /** Усі повідомлення з експорту, яких людина (чи, для адміна, будь-хто) стала власником. */
  async function load() {
    if (cache && Date.now() - cache.at < CACHE_MS) return cache;
    const scope = admin ? "" : `&user_id=eq.${me.id}`;
    const rows = [];
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const part = await get(`/rest/v1/activities?select=contact_id,user_id,created_at,direction,content,contacts(name,company,position,linkedin)&type=eq.linkedin&origin=like.linkedin_export*${scope}&order=created_at.desc&limit=${PAGE}&offset=${page * PAGE}`);
      rows.push(...part);
      if (part.length < PAGE) break;
    }
    const owners = [...new Set(rows.map((row) => row.user_id).filter(Boolean))];
    const emails = owners.length ? Object.fromEntries((await get(`/rest/v1/profiles?select=id,email&id=in.(${owners.join(",")})`)).map((row) => [row.id, row.email])) : {};
    const accounts = new Map();
    for (const row of rows) {
      if (!row.user_id || !row.contact_id) continue;
      const id = `${PERSONAL_PREFIX}${row.user_id}`;
      const account = accounts.get(id) || { id, owner: row.user_id, label: `Особистий LinkedIn: ${emails[row.user_id] || row.user_id}`, threads: new Map() };
      const thread = account.threads.get(row.contact_id) || { contactId: row.contact_id, person: row.contacts || {}, messages: [] };
      thread.messages.push(row);
      account.threads.set(row.contact_id, thread);
      accounts.set(id, account);
    }
    cache = { at: Date.now(), accounts };
    return cache;
  }

  const mine = (account) => admin || account.owner === me.id;

  return {
    async accounts() {
      const { accounts } = await load();
      return [...accounts.values()].filter(mine).map((account) => ({
        account_id: account.id,
        label: account.label,
        kind: "personal_import",
        connected: false,
        can_send: false,
        note: "Особистий акаунт LinkedIn, не підключений до системи й не буде: розмови з експорту LinkedIn лежать у CRM. Читати й готувати чернетки можна, надсилати з системи ні.",
        conversations: account.threads.size
      }));
    },

    /** Розмови в тій самій формі, що й list_conversations. */
    async conversations() {
      const { accounts } = await load();
      return [...accounts.values()].filter(mine).flatMap((account) => [...account.threads.values()].map((thread) => {
        const last = thread.messages[0];
        return {
          account_id: account.id,
          account: account.label,
          thread_key: thread.contactId,
          person: thread.person.name || "",
          headline: [thread.person.position, thread.person.company].filter(Boolean).join(", "),
          unread: false,
          answered: thread.messages.some((row) => row.direction === "outgoing") && last?.direction === "outgoing",
          label: null,
          last: last ? { from: last.direction === "incoming" ? "людина" : "ми", text: String(last.content || ""), at: last.created_at } : null,
          messages_total: thread.messages.length,
          linkedin_url: thread.person.linkedin || null
        };
      }));
    },

    async thread(accountId, threadKey) {
      if (!UUID_RE.test(String(threadKey || ""))) return null;
      const { accounts } = await load();
      const account = accounts.get(String(accountId));
      if (!account || !mine(account)) return null;
      const thread = account.threads.get(String(threadKey));
      if (!thread) return null;
      return {
        account_id: account.id,
        thread_key: thread.contactId,
        person: thread.person.name || "",
        headline: [thread.person.position, thread.person.company].filter(Boolean).join(", "),
        ...(thread.person.linkedin ? { linkedin_url: thread.person.linkedin } : {}),
        messages: [...thread.messages].reverse().map((row) => ({ from: row.direction === "incoming" ? "людина" : "ми", text: row.content, at: row.created_at })),
        note: "Розмова з експорту LinkedIn особистого акаунта: надіслати з системи не можна, лише create_draft чи save_draft."
      };
    }
  };
}
