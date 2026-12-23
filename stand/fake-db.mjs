/**
 * База стенда: обидві бази Supabase (CRM і Anty) в пам'яті одного процесу.
 *
 * Говорить тією частиною PostgREST, якою користується код (warmup/rest.mjs і кілька
 * прямих fetch у server.mjs): фільтри, or/and, порядок, сторінки, підрахунок, вкладені
 * таблиці, запис. Невідому таблицю чи функцію не вигадує, а відповідає помилкою, як
 * справжня база: порожній екран через забуту таблицю виглядав би як «немає даних».
 */
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";

/** Вкладена таблиця → колонка, якою вона тримається за батьківський рядок. */
const CHILD_KEY = { contact_folder_memberships: "contact_id", wl_events: "account_id", wl_sessions: "account_id", deal_contacts: "contact_id" };

/** Що ставить сама база, коли рядок прийшов без цього. */
const DEFAULTS = {
  wl_accounts: { status: "idle", health: "ok" },
  wl_runs: { state: "running", paused_days: 0, paused_until: null },
  wl_strategies: { is_default: false, is_archived: false },
  wl_proxies: { status: "unknown" },
  wl_events: { level: "info" },
  wl_outreach: { status: "pending", responded_at: null },
  wl_sessions: { ended_at: null },
  contacts: { lead_status: "new", lifecycle_stage: "lead", custom_fields: {} },
  contact_folders: { is_archived: false },
  tasks: { completed: false }
};
const TIME_COLUMN = { wl_runs: "started_at", wl_sessions: "started_at", contact_status_history: "changed_at" };

/** Унікальні індекси, на які спирається код (відповідь 23505). */
const UNIQUE = [
  ["wl_outreach", "wl_outreach_person_once", (row) => row.crm_contact_id],
  ["wl_sessions", "wl_sessions_one_open", (row) => (row.ended_at ? null : row.account_id)],
  ["contacts", "contacts_linkedin_key", (row) => (row.linkedin ? String(row.linkedin).toLowerCase() : null)],
  ["contact_folder_memberships", "contact_folder_memberships_pkey", (row) => `${row.contact_id}|${row.folder_id}`],
  ["tasks", "tasks_ping_key", (row) => (row.ping_key && row.contact_id ? `${row.contact_id}|${row.ping_key}` : null)]
];

class DbError extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}

// ── фільтри ─────────────────────────────────────────────────────────────────

function columnValue(row, column) {
  const parts = column.split(/->>?/);
  let value = row;
  for (const part of parts) value = value === null || value === undefined ? undefined : value[part];
  return value === undefined ? null : value;
}

const ISO = /^\d{4}-\d{2}-\d{2}(T|$)/;
function compare(left, right) {
  const a = String(left);
  const b = String(right);
  if (typeof left === "number" || typeof left === "boolean") return Number(left) - (b === "true" ? 1 : b === "false" ? 0 : Number(b));
  if (ISO.test(a) && ISO.test(b)) return Date.parse(a) - Date.parse(b);
  return a < b ? -1 : a > b ? 1 : 0;
}

function likePattern(pattern, flags) {
  const like = pattern.replaceAll("*", "%");
  let source = "";
  for (let at = 0; at < like.length; at += 1) {
    const char = like[at];
    if (char === "%") source += ".*";
    else if (char === "_") source += ".";
    else source += (char === "\\" && at + 1 < like.length ? like[++at] : char).replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
  }
  return new RegExp(`^${source}$`, flags);
}

/** Поділити «a,b(c,d),"e,f"» за комами верхнього рівня. */
export function splitTop(text) {
  const parts = [];
  let depth = 0;
  let quoted = false;
  let current = "";
  for (let at = 0; at < text.length; at += 1) {
    const char = text[at];
    if (quoted && char === "\\") { current += char + (text[++at] ?? ""); continue; }
    if (char === "\"") quoted = !quoted;
    if (!quoted && char === "(") depth += 1;
    if (!quoted && char === ")") depth -= 1;
    if (!quoted && depth === 0 && char === ",") { parts.push(current); current = ""; continue; }
    current += char;
  }
  if (current !== "" || parts.length) parts.push(current);
  return parts;
}

const unquote = (text) => (/^".*"$/s.test(text) ? text.slice(1, -1).replace(/\\(.)/gs, "$1") : text);

function test(value, expression) {
  if (expression.startsWith("not.")) {
    const inner = expression.slice(4);
    // NULL не проходить і заперечення, крім «not.is.null».
    return !inner.startsWith("is.") && value === null ? false : !test(value, inner);
  }
  const dot = expression.indexOf(".");
  const operator = expression.slice(0, dot);
  const wanted = expression.slice(dot + 1);
  if (operator === "is") return wanted === "null" ? value === null : value === (wanted === "true");
  if (value === null) return false;
  if (operator === "in") return splitTop(wanted.slice(1, -1)).map(unquote).some((item) => compare(value, item) === 0);
  if (operator === "eq") return compare(value, wanted) === 0;
  if (operator === "neq") return compare(value, wanted) !== 0;
  if (operator === "gt") return compare(value, wanted) > 0;
  if (operator === "gte") return compare(value, wanted) >= 0;
  if (operator === "lt") return compare(value, wanted) < 0;
  if (operator === "lte") return compare(value, wanted) <= 0;
  if (operator === "ilike") return likePattern(wanted, "is").test(String(value));
  if (operator === "like") return likePattern(wanted, "s").test(String(value));
  throw new DbError(400, "PGRST100", `База стенда не знає оператора «${operator}»: додай його в stand/fake-db.mjs`);
}

/** Одна умова всередині or=(…): «col.op.value» або «and(…)». */
function clause(row, text) {
  const group = text.match(/^(not\.)?(and|or)\((.*)\)$/s);
  if (group) {
    const answers = splitTop(group[3]).map((part) => clause(row, part));
    const answer = group[2] === "and" ? answers.every(Boolean) : answers.some(Boolean);
    return group[1] ? !answer : answer;
  }
  const at = text.indexOf(".");
  return test(columnValue(row, text.slice(0, at)), text.slice(at + 1));
}

function ordered(rows, order) {
  const terms = String(order || "").split(",").filter(Boolean).map((term) => {
    const [column, ...flags] = term.split(".");
    const desc = flags.includes("desc");
    return { column, sign: desc ? -1 : 1, nullsFirst: flags.includes("nullsfirst") || (desc && !flags.includes("nullslast")) };
  });
  if (!terms.length) return rows;
  return rows.slice().sort((left, right) => {
    for (const { column, sign, nullsFirst } of terms) {
      const a = columnValue(left, column);
      const b = columnValue(right, column);
      if (a === null && b === null) continue;
      if (a === null || b === null) return (a === null) === nullsFirst ? -1 : 1;
      const diff = compare(a, b);
      if (diff) return diff * sign;
    }
    return 0;
  });
}

// ── вибір колонок і вкладених таблиць ───────────────────────────────────────

function parseSelect(select) {
  const plain = [];
  const embeds = [];
  for (const part of splitTop(select || "*")) {
    const embed = part.trim().match(/^(?:([\w]+):)?(\w+)(!inner)?\((.*)\)$/s);
    if (embed) embeds.push({ alias: embed[1] || embed[2], table: embed[2], inner: Boolean(embed[3]), columns: embed[4] });
    else if (part.trim()) plain.push(part.trim());
  }
  return { plain, embeds };
}

function project(row, plain) {
  if (plain.includes("*")) return { ...row };
  return Object.fromEntries(plain.map((item) => {
    const [name, column] = item.includes(":") ? item.split(":") : [item.split(/->>?/).at(-1), item];
    return [name, columnValue(row, column)];
  }));
}

const RESERVED = new Set(["select", "order", "limit", "offset", "or", "and", "on_conflict", "columns"]);

export function createFakeDb(seed, { rpc = {}, views = {}, afterWrite = {} } = {}) {
  const tables = structuredClone(seed);

  const rowsOf = (table) => {
    if (views[table]) return views[table](tables);
    if (!tables[table]) throw new DbError(404, "PGRST205", `У базі стенда немає таблиці «${table}»: додай її в stand/data.mjs`);
    return tables[table];
  };

  function find(table, params) {
    const { plain, embeds } = parseSelect(params.get("select"));
    const names = new Set(embeds.map((embed) => embed.alias));
    const found = [];
    for (const row of rowsOf(table)) {
      let fits = true;
      const own = {};
      for (const [key, expression] of params.entries()) {
        if (!fits) break;
        const [head, ...rest] = key.split(".");
        if (names.has(head) && rest.length) { (own[head] ||= []).push([rest.join("."), expression]); continue; }
        if (key === "or" || key === "and") fits = clause(row, `${key}${expression}`);
        else if (!RESERVED.has(key)) fits = test(columnValue(row, key), expression);
      }
      if (!fits) continue;
      const nested = {};
      for (const embed of embeds) {
        const link = CHILD_KEY[embed.table];
        if (!link) throw new DbError(400, "PGRST200", `База стенда не знає зв'язку ${table} → ${embed.table}`);
        const filters = (own[embed.alias] || []).filter(([column]) => !["order", "limit"].includes(column));
        let children = rowsOf(embed.table).filter((child) => child[link] === row.id && filters.every(([column, expression]) => test(columnValue(child, column), expression)));
        children = ordered(children, params.get(`${embed.alias}.order`));
        const limit = params.get(`${embed.alias}.limit`);
        if (limit) children = children.slice(0, Number(limit));
        if (embed.inner && !children.length) { fits = false; break; }
        nested[embed.alias] = children.map((child) => project(child, parseSelect(embed.columns).plain));
      }
      if (fits) found.push({ row, shown: () => ({ ...project(row, plain), ...nested }) });
    }
    const order = ordered(found.map((item) => ({ ...item.row, __item: item })), params.get("order")).map((row) => row.__item);
    return order;
  }

  function checkUnique(table, row, self = null) {
    for (const [owner, name, key] of UNIQUE) {
      if (owner !== table) continue;
      const value = key(row);
      if (value === null || value === undefined) continue;
      const twin = tables[table].find((other) => other !== self && key(other) === value);
      if (twin) throw Object.assign(new DbError(409, "23505", `duplicate key value violates unique constraint "${name}"`), { twin });
    }
  }

  function write(method, table, params, body, prefer) {
    rowsOf(table);
    const now = new Date().toISOString();
    const changed = [];
    if (method === "POST") {
      for (const input of Array.isArray(body) ? body : [body]) {
        const row = { id: randomUUID(), created_at: now, ...(TIME_COLUMN[table] ? { [TIME_COLUMN[table]]: now } : {}), ...structuredClone(DEFAULTS[table] || {}), ...input };
        const conflict = params.get("on_conflict");
        let twin = conflict ? tables[table].find((other) => conflict.split(",").every((column) => String(other[column]) === String(row[column]))) : null;
        if (!twin) {
          try { checkUnique(table, row); } catch (error) {
            if (!prefer.includes("resolution=")) throw error;
            twin = error.twin;
          }
        }
        if (twin) {
          if (prefer.includes("resolution=merge-duplicates")) { Object.assign(twin, input); changed.push(twin); }
          continue;
        }
        tables[table].push(row);
        changed.push(row);
        afterWrite[table]?.({ tables, row, before: null, now });
      }
    } else {
      const targets = find(table, params).map((item) => item.row);
      for (const row of targets) {
        if (method === "PATCH") {
          const before = { ...row };
          checkUnique(table, { ...row, ...body }, row);
          Object.assign(row, body);
          afterWrite[table]?.({ tables, row, before, now });
        } else {
          tables[table].splice(tables[table].indexOf(row), 1);
        }
        changed.push(row);
      }
    }
    return changed;
  }

  async function answer(request, response) {
    const url = new URL(request.url, "http://stand");
    const send = (status, payload, headers = {}) => {
      response.writeHead(status, { "Content-Type": "application/json", ...headers });
      response.end(payload === null ? "" : JSON.stringify(payload));
    };
    try {
      let text = "";
      for await (const chunk of request) text += chunk;
      const body = text ? JSON.parse(text) : null;
      const prefer = String(request.headers.prefer || "");
      const path = url.pathname.replace(/^\/rest\/v1\/?/, "");
      if (url.pathname.startsWith("/auth/")) return send(400, { message: "На стенді входу немає: усе відкрито як адміністратору." });
      if (!path) return send(200, {});

      if (path.startsWith("rpc/")) {
        const name = path.slice(4);
        if (!rpc[name]) throw new DbError(404, "PGRST202", `У базі стенда немає функції «${name}»`);
        return send(200, rpc[name](tables, body || Object.fromEntries(url.searchParams)));
      }

      if (request.method === "GET" || request.method === "HEAD") {
        const found = find(path, url.searchParams);
        const range = String(request.headers.range || "").match(/^(\d+)-(\d+)$/);
        const from = Number(url.searchParams.get("offset")) || (range ? Number(range[1]) : 0);
        const size = url.searchParams.has("limit") ? Number(url.searchParams.get("limit")) : range ? Number(range[2]) - Number(range[1]) + 1 : 1000;
        const page = found.slice(from, from + size).map((item) => item.shown());
        const total = prefer.includes("count=exact") ? found.length : "*";
        return send(200, page, { "Content-Range": page.length ? `${from}-${from + page.length - 1}/${total}` : `*/${total}` });
      }

      const changed = write(request.method, path, url.searchParams, body, prefer);
      if (!prefer.includes("return=representation")) return send(request.method === "POST" ? 201 : 204, null);
      const { plain } = parseSelect(url.searchParams.get("select"));
      return send(request.method === "POST" ? 201 : 200, changed.map((row) => project(row, plain)));
    } catch (error) {
      if (!(error instanceof DbError)) console.error(`[стенд] база: ${request.method} ${url.pathname}: ${error.stack}`);
      else if (error.code !== "23505") console.error(`[стенд] база: ${request.method} ${url.pathname}: ${error.message}`);
      return send(error.status || 500, { code: error.code || "XX000", message: error.message });
    }
  }

  return {
    tables,
    async listen() {
      const server = createServer(answer);
      await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
      return { port: server.address().port, close: () => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); }) };
    }
  };
}
