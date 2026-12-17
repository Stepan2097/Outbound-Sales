/**
 * Інструменти бази CRM у спільному конекторі MCP (власник 07.12: «це має бути один і той самий
 * мсп зі спільними функціями … адреси можуть бути собі окремі але вести на одну спільну точку
 * входу і відповідно ті самі інструменти»). Точка входу — /mcp цього сервера; адреса CRM
 * (advantage-crm.netlify.app/api/mcp) пересилає сюди ж.
 *
 * `crm(path, { method, body, prefer })` — запит до PostgREST бази CRM від імені людини: з її
 * токеном CRM, коли вона увійшла акаунтом CRM (тоді діють RLS і перевірка «підтверджений член
 * команди»), або ключем сервера, коли прийшла з особистим ключем Outbound (тоді хто вона — вже
 * перевірив tokenAuth, а записи підписуються її id явно). Відповідь — { status, data }.
 *
 * Чернетка одна для обох світів: save_draft кладе її в картку CRM (contact_drafts — окремо від
 * активностей, у статистику не йде) і, якщо з людиною є розмова в Outbound на акаунті, який ця
 * людина веде, — ще й у поле відповіді тієї розмови. create_draft з боку Outbound робить те саме
 * навпаки (див. state/mcp.mjs). Інструмента «надіслати» тут немає.
 */

import { readFileSync } from "node:fs";

const PLAYBOOK = readFileSync(new URL("./message-playbook.md", import.meta.url), "utf8");

export const ADACTION_FOLDER = "AdAction Prospecting";

const CONTACT_FIELDS = "id,name,company,position,email,phone,linkedin,website,country,telegram,lead_status,lifecycle_stage,owner_id,description,created_at";
const LEAD_STATUSES = ["new", "in_progress", "responded", "qualified", "booked_call", "bad_timing", "not_icp"];
const LINKEDIN_RE = /linkedin\.com\/(in|company)\//i;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const enc = encodeURIComponent;
export const linkedinSlug = (url) => (String(url || "").match(/linkedin\.com\/in\/([^/?#]+)/i)?.[1] || "").toLowerCase();

export const CRM_TOOLS = [
  {
    name: "search_contacts",
    title: "Знайти ліда в CRM",
    description: "Пошук контактів CRM за ім'ям, компанією, email чи посиланням LinkedIn; без query віддає всіх по черзі, найновіших першими. only_adaction — лише папка «AdAction Prospecting». До 1000 за раз; has_more і next_offset кажуть, що є ще, далі гортай offset. id контакту — для get_contact_context і save_draft.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Від 2 символів; порожній чи відсутній: усі контакти" },
        only_adaction: { type: "boolean" },
        limit: { type: "integer", minimum: 1, maximum: 1000, description: "Скільки повернути (типово 10, найбільше 1000)" },
        offset: { type: "integer", minimum: 0, description: "Скільки пропустити: так гортаються всі контакти" }
      },
      additionalProperties: false
    },
    annotations: { readOnlyHint: true }
  },
  {
    name: "get_contact_context",
    title: "Картка й уся історія ліда",
    description: "Усе, що CRM знає про людину: картка, папки, компанія й колеги там, кожне повідомлення й нотатка за датами (канал, напрямок, хто з команди), чернетки, задачі, угоди. Читай перед тим, як радити наступний крок.",
    inputSchema: {
      type: "object",
      properties: { contact_id: { type: "string" }, limit: { type: "integer", minimum: 1, maximum: 1000 } },
      required: ["contact_id"],
      additionalProperties: false
    },
    annotations: { readOnlyHint: true }
  },
  {
    name: "get_company_context",
    title: "Компанія і всі, з ким там говоримо",
    description: "Компанія (за назвою) з усіма її контактами в CRM і останніми повідомленнями з кожним.",
    inputSchema: { type: "object", properties: { company: { type: "string", minLength: 2 } }, required: ["company"], additionalProperties: false },
    annotations: { readOnlyHint: true }
  },
  {
    name: "save_draft",
    title: "Зберегти чернетку повідомлення",
    description: "Зберегти запропоноване наступне повідомлення як ЧЕРНЕТКУ: у картку CRM, а якщо з людиною є розмова LinkedIn в Outbound — ще й у поле відповіді тієї розмови. Нічого не надсилає, у статистику не йде.",
    inputSchema: {
      type: "object",
      properties: {
        contact_id: { type: "string" },
        body: { type: "string", minLength: 1, maxLength: 8000 },
        channel: { type: "string", enum: ["linkedin", "email", "whatsapp", "telegram", "other"] },
        rationale: { type: "string", maxLength: 2000, description: "Чому саме це повідомлення, одним-двома реченнями" }
      },
      required: ["contact_id", "body"],
      additionalProperties: false
    }
  },
  {
    name: "mark_draft_sent",
    title: "Позначити чернетку надісланою",
    description: "Лише коли людина каже, що надіслала чернетку сама: статус «надіслано зі слів»; наступний LinkedIn-експорт це підтверджує. Нічого не надсилає.",
    inputSchema: { type: "object", properties: { draft_id: { type: "string" }, sent_at: { type: "string" } }, required: ["draft_id"], additionalProperties: false }
  },
  {
    name: "discard_draft",
    title: "Відкинути чернетку",
    description: "Позначити чернетку як ту, що не піде.",
    inputSchema: { type: "object", properties: { draft_id: { type: "string" } }, required: ["draft_id"], additionalProperties: false }
  },
  {
    name: "add_note",
    title: "Нотатка до ліда",
    description: "Внутрішня нотатка в картку CRM (не повідомлення людині).",
    inputSchema: { type: "object", properties: { contact_id: { type: "string" }, text: { type: "string", minLength: 1, maxLength: 8000 } }, required: ["contact_id", "text"], additionalProperties: false }
  },
  {
    name: "create_followup_task",
    title: "Задача на дату",
    description: "Задача на цього ліда для людини, напр. «нагадати в понеділок».",
    inputSchema: {
      type: "object",
      properties: {
        contact_id: { type: "string" },
        title: { type: "string", minLength: 1, maxLength: 300 },
        due_date: { type: "string", description: "Дата чи дата й час ISO" },
        description: { type: "string", maxLength: 4000 }
      },
      required: ["contact_id", "title", "due_date"],
      additionalProperties: false
    }
  },
  {
    name: "update_lead_status",
    title: "Змінити статус ліда",
    description: "Змінити статус ліда з короткою причиною (лягає нотаткою). Власника не змінює.",
    inputSchema: {
      type: "object",
      properties: { contact_id: { type: "string" }, lead_status: { type: "string", enum: LEAD_STATUSES }, reason: { type: "string", minLength: 3, maxLength: 2000 } },
      required: ["contact_id", "lead_status", "reason"],
      additionalProperties: false
    }
  },
  {
    name: "list_folders",
    title: "Папки CRM",
    description: "Усі папки контактів CRM з кількістю людей. Назва звідси підходить до contacts_for_today.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: false }
  },
  {
    name: "contacts_for_today",
    title: "Кому писати сьогодні",
    description: "Список на сьогодні з папки CRM, по черзі: кому відповісти (людина написала останньою), в кого задача на сьогодні, фоллоу-ап (ми писали останніми понад 4 дні тому, після відповіді не більше 3 разів), перше повідомлення (ще не писали). Без not_icp і booked_call. Типово лише твої контакти й ті, що без власника.",
    inputSchema: {
      type: "object",
      properties: {
        folder: { type: "string", description: "Назва папки, як у list_folders" },
        limit: { type: "integer", minimum: 1, maximum: 200, description: "Скільки (типово 20)" },
        all_owners: { type: "boolean", description: "Також контакти інших власників" }
      },
      required: ["folder"],
      additionalProperties: false
    },
    annotations: { readOnlyHint: true, openWorldHint: false }
  },
  {
    name: "message_playbook",
    title: "Як писати новій людині",
    description: "Плейбук з 1242 LinkedIn-діалогів Степана: схема розмови від першого повідомлення до дзвінка, довжина, зачіпки, містки до продукту, фоллоу-апи, тон, заперечення, кому не писати і чого не робити, зі справжніми цитатами й цифрами відповідей. Читай перед кожним текстом новій людині й перевіряй текст за списком у кінці.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: false }
  },
  {
    name: "writing_examples",
    title: "Діалоги Степана",
    description: "Справжні LinkedIn-діалоги Степана, де людина відповіла (спершу ті, що дійшли до дзвінка): перше повідомлення, фоллоу-апи, відповіді. Пиши нове повідомлення в його стилі на їхній основі. query звужує за компанією, посадою чи словом (напр. puzzle, casino, iGaming).",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string" },
        limit: { type: "integer", minimum: 1, maximum: 50, description: "Скільки діалогів (типово 10)" }
      },
      additionalProperties: false
    },
    annotations: { readOnlyHint: true, openWorldHint: false }
  },
  {
    name: "log_sent_message",
    title: "Записати надіслане",
    description: "Людина надіслала повідомлення сама (LinkedIn, email, WhatsApp): записати його текст в історію контакту як вихідне від неї. Якщо є відкрита чернетка з тим самим текстом, вона стає «надіслано». Нічого не надсилає.",
    inputSchema: {
      type: "object",
      properties: {
        contact_id: { type: "string" },
        text: { type: "string", minLength: 1, maxLength: 8000 },
        channel: { type: "string", enum: ["linkedin", "email", "whatsapp"], description: "Типово linkedin" },
        sent_at: { type: "string", description: "Коли надіслано, ISO; типово зараз" }
      },
      required: ["contact_id", "text"],
      additionalProperties: false
    }
  },
  {
    name: "update_contact_description",
    title: "Опис контакту",
    description: "Записати опис у картку контакту (поле «Опис»): хто людина, що за компанія, що дізналися. Типово дописує до наявного з датою; mode=replace замінює.",
    inputSchema: {
      type: "object",
      properties: {
        contact_id: { type: "string" },
        text: { type: "string", minLength: 3, maxLength: 8000 },
        mode: { type: "string", enum: ["append", "replace"] }
      },
      required: ["contact_id", "text"],
      additionalProperties: false
    }
  }
];

/**
 * Handlers for the CRM tools. `outboundDraft(slug, text)` — put the same draft into the person's
 * Outbound conversation with that LinkedIn profile, if there is one they may write from; answers
 * a short note of what happened, or null.
 */
export function crmTools({ crm, me, ok, fail, outboundDraft }) {
  const get = async (path) => {
    const answer = await crm(path);
    if (answer.status >= 400) throw new Error(answer.data?.message || answer.data?.error || `CRM відповіла ${answer.status}`);
    return answer.data;
  };
  const write = async (path, method, body, prefer = "return=representation") => {
    const answer = await crm(path, { method, body, prefer });
    if (answer.status >= 400) throw new Error(answer.data?.message || answer.data?.error || `CRM відповіла ${answer.status}`);
    return answer.data;
  };
  const one = (rows) => (Array.isArray(rows) ? rows[0] : rows) || null;
  const needId = (id) => { if (!UUID_RE.test(String(id || ""))) throw new Error("Потрібен id контакту з search_contacts."); };

  async function emails(ids) {
    const unique = [...new Set(ids.filter(Boolean))];
    if (!unique.length) return {};
    const rows = await get(`/rest/v1/profiles?select=id,email&id=in.(${unique.join(",")})`);
    return Object.fromEntries(rows.map((row) => [row.id, row.email]));
  }

  async function contact(id) {
    needId(id);
    return one(await get(`/rest/v1/contacts?select=${CONTACT_FIELDS}&id=eq.${id}`));
  }

  async function folderId(name) {
    return one(await get(`/rest/v1/contact_folders?select=id&name=eq.${enc(name)}&limit=1`))?.id || null;
  }

  async function timeline(contactId, limit) {
    const rows = await get(`/rest/v1/activities?select=id,created_at,type,direction,origin,content,user_id&contact_id=eq.${contactId}&order=created_at.asc&limit=${limit}`);
    const who = await emails(rows.map((row) => row.user_id));
    return rows.map((row) => ({
      at: row.created_at,
      channel: row.type,
      direction: row.direction ?? null,
      // incoming — написала людина; інакше — хтось із команди.
      from: row.direction === "incoming" ? "lead" : row.user_id ? who[row.user_id] || row.user_id : null,
      // Чий це акаунт/розмова з нашого боку.
      team_member: row.user_id ? who[row.user_id] || row.user_id : null,
      source: row.origin || "crm",
      text: row.content
    }));
  }

  return {
    async search_contacts(args) {
      const query = String(args.query || "").trim();
      if (query && query.length < 2) return fail("query: від 2 символів, або без нього, щоб перебрати всіх.");
      const limit = Math.min(1000, Math.max(1, Number(args.limit) || 10));
      const offset = Math.max(0, Math.floor(Number(args.offset) || 0));
      const fid = args.only_adaction ? await folderId(ADACTION_FOLDER) : null;
      if (args.only_adaction && !fid) return ok({ contacts: [] }, "Папки «AdAction Prospecting» немає.");
      let rows;
      let more = false;
      if (LINKEDIN_RE.test(query)) {
        const found = await write("/rest/v1/rpc/find_contact_by_linkedin", "POST", { p_url: query });
        rows = [];
        for (const row of (Array.isArray(found) ? found : [found]).filter(Boolean).slice(0, limit)) {
          if (fid && !one(await get(`/rest/v1/contact_folder_memberships?select=contact_id&folder_id=eq.${fid}&contact_id=eq.${row.id}`))) continue;
          const card = await contact(row.id);
          if (card) rows.push(card);
        }
      } else {
        const pattern = `*${query.replace(/[%*_,()"]/g, " ")}*`;
        const select = fid ? `${CONTACT_FIELDS},contact_folder_memberships!inner(folder_id)` : CONTACT_FIELDS;
        const or = `(name.ilike.${pattern},company.ilike.${pattern},email.ilike.${pattern})`;
        // Одним рядком більше, ніж просили: так видно, чи є ще (база віддає не більше 1000 за запит).
        const page = Math.min(limit, 999);
        const found = await get(`/rest/v1/contacts?select=${enc(select)}${query ? `&or=${enc(or)}` : ""}${fid ? `&contact_folder_memberships.folder_id=eq.${fid}` : ""}&order=created_at.desc&limit=${page + 1}&offset=${offset}`);
        more = found.length > page;
        rows = found.slice(0, page);
      }
      const contacts = rows.map((row) => ({ id: row.id, name: row.name, company: row.company, position: row.position, linkedin: row.linkedin, lead_status: row.lead_status }));
      return ok({ offset, returned: contacts.length, has_more: more, ...(more ? { next_offset: offset + contacts.length } : {}), contacts },
        contacts.length ? `${contacts.length} контактів${more ? `, є ще: offset=${offset + contacts.length}` : ""}` : "Нікого не знайдено.");
    },

    async get_contact_context(args) {
      const card = await contact(args.contact_id);
      if (!card) return fail("Контакт не знайдено.");
      const id = card.id;
      const limit = Math.min(1000, Math.max(1, Number(args.limit) || 500));
      const [messages, drafts, folders, tasks, deals, owner] = await Promise.all([
        timeline(id, limit),
        get(`/rest/v1/contact_drafts?select=id,created_at,channel,status,body,rationale,sent_at&contact_id=eq.${id}&order=created_at.asc`),
        get(`/rest/v1/contact_folder_memberships?select=contact_folders(name)&contact_id=eq.${id}`),
        get(`/rest/v1/tasks?select=title,due_date,completed,status&contact_id=eq.${id}&order=due_date.asc`),
        get(`/rest/v1/deal_contacts?select=deals(deal_name,stage,amount,currency,close_date)&contact_id=eq.${id}`),
        emails([card.owner_id])
      ]);
      let company = null;
      let colleagues = [];
      if (card.company) {
        const name = enc(card.company.replace(/[*%]/g, ""));
        [company, colleagues] = await Promise.all([
          get(`/rest/v1/companies?select=name,website,linkedin,description&name=ilike.${name}&limit=1`).then(one),
          get(`/rest/v1/contacts?select=id,name,position,lead_status&company=ilike.${name}&id=neq.${id}&limit=30`)
        ]);
      }
      return ok({
        contact: { ...card, owner: card.owner_id ? owner[card.owner_id] || card.owner_id : null },
        folders: folders.map((row) => row.contact_folders?.name).filter(Boolean),
        company,
        colleagues_at_company: colleagues,
        messages,
        drafts,
        tasks,
        deals: deals.map((row) => row.deals)
      });
    },

    async get_company_context(args) {
      const name = enc(String(args.company || "").replace(/[*%]/g, ""));
      const [company, people] = await Promise.all([
        get(`/rest/v1/companies?select=name,website,linkedin,description&name=ilike.${name}&limit=1`).then(one),
        get(`/rest/v1/contacts?select=id,name,position,linkedin,lead_status&company=ilike.${name}&limit=50`)
      ]);
      const contacts = [];
      for (const person of people) {
        const messages = await timeline(person.id, 1000);
        contacts.push({ ...person, messages_total: messages.length, last_messages: messages.slice(-5) });
      }
      return ok({ company, contacts });
    },

    async save_draft(args) {
      const card = await contact(args.contact_id);
      if (!card) return fail("Контакт не знайдено.");
      const channel = args.channel || "linkedin";
      const draft = one(await write("/rest/v1/contact_drafts", "POST", {
        contact_id: card.id, body: String(args.body), channel, rationale: args.rationale || null, user_id: me.id, source: "mcp"
      }));
      const inOutbound = channel === "linkedin" && outboundDraft ? await outboundDraft(linkedinSlug(card.linkedin), String(args.body)) : null;
      return ok({ saved: true, sent: false, draft: { id: draft?.id, status: draft?.status, created_at: draft?.created_at }, outbound: inOutbound },
        `Чернетку збережено в картці CRM${inOutbound ? ` і ${inOutbound}` : ""}. Нічого не надіслано.`);
    },

    async mark_draft_sent(args) {
      const at = args.sent_at && Number.isFinite(Date.parse(args.sent_at)) ? new Date(args.sent_at).toISOString() : new Date().toISOString();
      const rows = await write(`/rest/v1/contact_drafts?id=eq.${enc(args.draft_id)}&status=eq.draft&user_id=eq.${me.id}`, "PATCH",
        { status: "user_reported_sent", sent_at: at, updated_at: new Date().toISOString() });
      return one(rows) ? ok({ id: args.draft_id, status: "user_reported_sent", sent_at: at }) : fail("Відкритої чернетки з таким id немає (вже надіслана, відкинута чи не твоя).");
    },

    async discard_draft(args) {
      const rows = await write(`/rest/v1/contact_drafts?id=eq.${enc(args.draft_id)}&status=in.(draft,user_reported_sent)&user_id=eq.${me.id}`, "PATCH",
        { status: "discarded", updated_at: new Date().toISOString() });
      return one(rows) ? ok({ id: args.draft_id, status: "discarded" }) : fail("Відкритої чернетки з таким id немає.");
    },

    async add_note(args) {
      const card = await contact(args.contact_id);
      if (!card) return fail("Контакт не знайдено.");
      const note = one(await write("/rest/v1/activities", "POST", { contact_id: card.id, type: "note", content: String(args.text), user_id: me.id, origin: "mcp" }));
      return ok({ saved: true, note: { id: note?.id, created_at: note?.created_at } });
    },

    async create_followup_task(args) {
      const card = await contact(args.contact_id);
      if (!card) return fail("Контакт не знайдено.");
      const task = one(await write("/rest/v1/tasks", "POST", {
        contact_id: card.id, title: String(args.title), description: args.description || null, due_date: String(args.due_date), owner_id: me.id, origin: "mcp"
      }));
      return ok({ saved: true, task: { id: task?.id, title: task?.title, due_date: task?.due_date } });
    },

    async list_folders() {
      const [folders, counts] = await Promise.all([
        get("/rest/v1/contact_folders?select=id,name&order=name.asc"),
        write("/rest/v1/rpc/get_contact_folder_counts", "POST", {}).catch(() => [])
      ]);
      const count = Object.fromEntries((Array.isArray(counts) ? counts : []).map((row) => [row.folder_id, Number(row.contact_count)]));
      return ok({ folders: folders.map((row) => ({ name: row.name, contacts: count[row.id] ?? null })) });
    },

    async contacts_for_today(args) {
      const folder = String(args.folder || "").trim();
      if (!folder) return fail("Потрібна назва папки: list_folders.");
      const rows = await write("/rest/v1/rpc/mcp_contacts_for_today", "POST", {
        p_folder: folder, p_limit: Math.min(200, Math.max(1, Number(args.limit) || 20)), p_user: args.all_owners ? null : me.id
      });
      const list = Array.isArray(rows) ? rows : [];
      const counts = list.reduce((acc, row) => ({ ...acc, [row.todo]: (acc[row.todo] || 0) + 1 }), {});
      return ok({ folder, contacts: list },
        list.length ? `${list.length} на сьогодні: ${Object.entries(counts).map(([key, value]) => `${key} ${value}`).join(", ")}` : "У цій папці на сьогодні нікого (або такої папки немає: list_folders).");
    },

    async message_playbook() {
      return ok({ playbook: PLAYBOOK }, PLAYBOOK);
    },

    async writing_examples(args) {
      const rows = await write("/rest/v1/rpc/mcp_writing_examples", "POST", {
        p_query: String(args.query || "").trim() || null, p_limit: Math.min(50, Math.max(1, Number(args.limit) || 10))
      });
      const list = Array.isArray(rows) ? rows : [];
      return ok({ dialogs: list }, list.length ? `${list.length} діалогів Степана з відповіддю` : "Таких діалогів немає, спробуй інший query.");
    },

    async log_sent_message(args) {
      const card = await contact(args.contact_id);
      if (!card) return fail("Контакт не знайдено.");
      const body = String(args.text || "").trim();
      if (!body) return fail("Порожній текст.");
      const channel = ["linkedin", "email", "whatsapp"].includes(args.channel) ? args.channel : "linkedin";
      const at = args.sent_at && Number.isFinite(Date.parse(args.sent_at)) ? new Date(args.sent_at).toISOString() : new Date().toISOString();
      const row = one(await write("/rest/v1/activities", "POST", {
        contact_id: card.id, type: channel, direction: "outgoing", content: body, created_at: at, user_id: me.id, origin: "mcp"
      }));
      const flat = (value) => String(value || "").replace(/\s+/g, " ").trim();
      const drafts = await get(`/rest/v1/contact_drafts?select=id,body&contact_id=eq.${card.id}&status=eq.draft&user_id=eq.${me.id}`);
      const draft = drafts.find((item) => flat(item.body) === flat(body));
      if (draft) {
        await write(`/rest/v1/contact_drafts?id=eq.${draft.id}`, "PATCH",
          { status: "user_reported_sent", sent_at: at, updated_at: new Date().toISOString() }, "return=minimal");
      }
      return ok({ saved: true, activity_id: row?.id, channel, sent_at: at, draft_closed: draft?.id || null },
        `Записано в історію ${card.name}${draft ? ", чернетку позначено надісланою" : ""}.`);
    },

    async update_contact_description(args) {
      const card = await contact(args.contact_id);
      if (!card) return fail("Контакт не знайдено.");
      const piece = String(args.text || "").trim();
      const stamp = new Date().toISOString().slice(0, 10);
      const description = args.mode === "replace" || !card.description ? piece : `${card.description}\n\n${stamp}: ${piece}`;
      await write(`/rest/v1/contacts?id=eq.${card.id}`, "PATCH", { description }, "return=minimal");
      return ok({ contact_id: card.id, description });
    },

    async update_lead_status(args) {
      if (!LEAD_STATUSES.includes(args.lead_status)) return fail(`Статус — один із: ${LEAD_STATUSES.join(", ")}.`);
      const card = await contact(args.contact_id);
      if (!card) return fail("Контакт не знайдено.");
      await write(`/rest/v1/contacts?id=eq.${card.id}`, "PATCH", { lead_status: args.lead_status }, "return=minimal");
      await write("/rest/v1/activities", "POST", {
        contact_id: card.id, type: "note", user_id: me.id, origin: "mcp",
        content: `Статус: ${card.lead_status || "—"} → ${args.lead_status}. ${args.reason}`
      }, "return=minimal");
      return ok({ contact_id: card.id, from: card.lead_status, to: args.lead_status });
    }
  };
}
