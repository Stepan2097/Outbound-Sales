// Стенд двох вигаданих кампаній (таск 1c951bb2): справжній server.mjs над підставними базами
// CRM і LinkedIn. Люди вигадані, назовні нічого не йде.
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_STRATEGY } from "../warmup/strategy.mjs";
import { listeningOrigin } from "./server-origin.mjs";

const cell = (row, column) => {
  const [outer, key] = column.split("->>");
  const value = key ? row[outer]?.[key] : row[column];
  return value === undefined ? null : value;
};
const list = (text) => text.replace(/^\(|\)$/g, "").split(",").map((value) => value.replace(/^"|"$/g, ""));
const TESTS = {
  eq: (value, wanted) => String(value) === wanted,
  neq: (value, wanted) => String(value) !== wanted,
  in: (value, wanted) => list(wanted).includes(String(value)),
  is: (value) => value === null,
  gt: (value, wanted) => value !== null && String(value) > wanted,
  gte: (value, wanted) => value !== null && String(value) >= wanted,
  lt: (value, wanted) => value !== null && String(value) < wanted
};
function matches(row, params) {
  for (const [column, expression] of params) {
    if (["select", "limit", "offset", "order", "or", "and", "on_conflict"].includes(column)) continue;
    const [, not, name, wanted] = /^(not\.)?(\w+)\.(.*)$/s.exec(expression) || [];
    if (TESTS[name] && TESTS[name](cell(row, column), wanted) === Boolean(not)) return false;
  }
  return true;
}

/** Обидві бази в пам'яті. `refuse` таблиці, що не відповідають: { contacts: 500 }. */
export async function twoBases(rows) {
  const refuse = {};
  let made = 0;
  const server = createServer(async (request, response) => {
    const [route, query] = request.url.split("?");
    const table = route.replace("/rest/v1/", "");
    const params = new URLSearchParams(query || "");
    let body = "";
    for await (const chunk of request) body += chunk;
    const answer = (payload, status = 200) => { response.writeHead(status, { "Content-Type": "application/json" }); response.end(JSON.stringify(payload)); };
    if (refuse[table]) return answer({ message: "база не відповідає" }, refuse[table]);
    if (request.method === "POST") {
      const added = [JSON.parse(body || "[]")].flat().map((row) => ({ id: `row-${(made += 1)}`, created_at: new Date().toISOString(), ...row }));
      rows[table] = [...(rows[table] || []), ...added];
      return answer(added, 201);
    }
    const found = (rows[table] || []).filter((row) => matches(row, params));
    if (request.method === "PATCH") return answer(found.map((row) => Object.assign(row, JSON.parse(body))));
    const [column, way] = (params.get("order") || "").split(".");
    if (column) found.sort((a, b) => String(cell(a, column) ?? "").localeCompare(String(cell(b, column) ?? "")) * (way === "desc" ? -1 : 1));
    const from = Number(params.get("offset") || 0);
    return answer(found.slice(from, from + Math.min(1000, Number(params.get("limit") || 1000))));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { rows, refuse, url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); }) };
}

const SIGNAL = { A: ["А: пост або думка ліда", "пост про найм"], V: ["В: роль і ринок", "немає свіжого"] };
export const draftText = (frame, name) => (frame === "A"
  ? `Hi ${name}, saw your post about hiring analysts, curious how the team shares what it learns between projects?`
  : `Hello ${name}, companies of your size usually lose knowledge when people move on, how do you handle that today?`);

/** Двадцять людей: c1-c10 у кампанії «Агенції», c11-c20 у «SaaS»; непарним чернетка А, парним В. */
export function seed({ people = 20 } = {}) {
  const at = "2026-12-01T10:00:00.000Z";
  const ids = Array.from({ length: people }, (_, n) => n + 1);
  const accounts = Array.from({ length: Math.ceil(people / 4) }, (_, n) => `acc-${n + 1}`);
  const accountOf = (n) => `acc-${Math.ceil(n / 4)}`;
  const rows = {
    wl_accounts: accounts.map((id, n) => ({ id, label: `Тест Акаунт ${n + 1}`, login: `${id}@example.com`, profile_remote_id: `p-${id}`, status: "warming", health: "ok" })),
    wl_runs: accounts.map((id) => ({ id: `run-${id}`, account_id: id, state: "running", started_at: new Date(Date.now() - 11 * 86_400_000).toISOString(), paused_days: 0, paused_until: null, strategy_snapshot: DEFAULT_STRATEGY })),
    wl_events: [],
    wl_outreach: ids.map((n) => ({ id: `o-${n}`, account_id: accountOf(n), crm_contact_id: `c-${n}`, person_name: `Person ${n}`, person_company: `Company ${n}`, person_position: "CEO", person_country: "PL", person_linkedin: `https://www.linkedin.com/in/stand-person-${n}`, status: "accepted", created_at: at })),
    contacts: ids.map((n) => ({ id: `c-${n}`, name: `Person ${n}`, company: `Company ${n}`, linkedin: `https://www.linkedin.com/in/stand-person-${n}`, lead_status: "new", created_at: at })),
    contact_folder_memberships: ids.map((n) => ({ contact_id: `c-${n}`, folder_id: n <= 10 ? "f-agency" : "f-saas" }))
  };
  const state = {
    version: 1,
    frameLedgerSince: new Date(Date.now() - 86_400_000).toISOString(),
    users: [{ id: "dev-user", email: "developer@localhost", name: "Local Tester", role: "admin", status: "active", createdAt: at }],
    accountLeadgens: Object.fromEntries(accounts.map((id) => [id, "dev-user"])),
    leadCampaigns: [{ id: "k-agency", name: "Агенції", folderIds: ["f-agency"], state: "active", order: 0 }, { id: "k-saas", name: "SaaS", folderIds: ["f-saas"], state: "active", order: 1 }],
    contactDrafts: Object.fromEntries(ids.map((n) => {
      const id = n % 2 ? "A" : "V";
      return [`c-${n}`, { generatedAt: at, contactName: `Person ${n}`, linkedin: { body: draftText(id, `Person ${n}`) }, frame: { id, label: SIGNAL[id][0], signal: SIGNAL[id][1] } }];
    }))
  };
  return { rows, state, accountOf };
}

export async function stand({ rows, state, env = {} }) {
  const base = await twoBases(rows);
  const directory = await mkdtemp(join(tmpdir(), "first-messages-"));
  const statePath = join(directory, "state.json");
  await writeFile(statePath, JSON.stringify(state));
  let child;
  let origin;
  const start = async () => {
    child = spawn(process.execPath, ["server.mjs"], {
      cwd: new URL("..", import.meta.url),
      env: {
        ...process.env, PORT: "0", STATE_FILE_PATH: statePath, AUTH_DEV_BYPASS: "1", WARMUP_SCHEDULER_DISABLED: "1",
        ANTY_SUPABASE_URL: base.url, ANTY_SERVICE_ROLE_KEY: "stub", WARMUP_CRM_SUPABASE_URL: base.url, WARMUP_CRM_SERVICE_ROLE_KEY: "stub",
        ANTHROPIC_API_KEY: "", OPENROUTER_API_KEY: "", APIFY_API_TOKEN: "", TELEGRAM_BOT_TOKEN: "", ...env
      },
      stdio: ["ignore", "pipe", "ignore"]
    });
    origin = await listeningOrigin(child);
  };
  const stop = async () => { const exited = new Promise((resolve) => child.once("exit", resolve)); child.kill(); await exited; };
  await start();
  const call = async (path, json) => {
    const answer = await fetch(`${origin}${path}`, json ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(json) } : {});
    return { status: answer.status, body: await answer.json() };
  };
  return {
    ...base, statePath, call, get origin() { return origin; },
    send: (n, text, source) => call("/api/warmup/first-messages/send", { outreachId: `o-${n}`, text, ...(source ? { source } : {}) }),
    /** Облік пишеться після відповіді людині: чекаємо, доки таблиця стане такою, як просять. */
    async table(ready = () => true) {
      let answer;
      for (let turn = 0; turn < 60; turn += 1) {
        answer = (await call("/api/triage/frames")).body;
        if (ready(answer)) return answer;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      return answer;
    },
    async restart(between = async () => {}) { await stop(); await between(); await start(); },
    async close() { await stop(); await base.close(); await rm(directory, { recursive: true, force: true }); }
  };
}
