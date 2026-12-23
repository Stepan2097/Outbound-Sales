/**
 * Вигадані дані стенда: люди, компанії, акаунти й переписки, яких не існує.
 *
 * Пошти лише на зарезервованих доменах .example/.test, профілі LinkedIn зі slug «stand-demo-…».
 * Час рахується від запуску, тож «сьогодні» і «вчора» завжди свіжі; решта однакова щоразу.
 */
import { DEFAULT_STRATEGY } from "../warmup/strategy.mjs";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

const id = (kind, n) => `${String(kind).padStart(8, "0")}-0000-4000-8000-${String(n).padStart(12, "0")}`;
/** Адміністратор, яким сервер вважає кожного на стенді (AUTH_DEV_BYPASS у server.mjs). */
const ADMIN = "dev-user";
const OLIA = id(1, 1);
const TARAS = id(1, 2);
export const FOLDERS = { studios: id(2, 1), agencies: id(2, 2), warm: id(2, 3) };
export const ACCOUNTS = { marta: id(3, 1), leo: id(3, 2), ines: id(3, 3), nora: id(3, 4) };

const slug = (name) => `stand-demo-${name.toLowerCase().replace(/[^a-z]+/g, "-")}`;
const linkedin = (name) => `https://www.linkedin.com/in/${slug(name)}`;

const PEOPLE = [
  // [ім'я, компанія, посада, країна, папка, статус]
  ["Adela Fennimore", "Pixel Lantern", "Head of Growth", "Poland", "studios", "responded"],
  ["Bruno Castellane", "Copper Kite Games", "CEO", "Spain", "studios", "in_progress"],
  ["Celia Ormandy", "Nimbus Forge", "User Acquisition Lead", "Germany", "studios", "responded"],
  ["Dario Quillfeather", "Paper Comet", "CMO", "Italy", "studios", "booked_call"],
  ["Edda Marchbanks", "Tiny Harbor", "Founder", "Estonia", "studios", "in_progress"],
  ["Florian Applewhite", "Moss & Meteor", "Growth Manager", "Austria", "studios", "not_interested"],
  ["Greta Holloway", "Orbit Bakery", "Marketing Director", "Netherlands", "studios", "in_progress"],
  ["Hugo Tamsin", "Velvet Anvil", "COO", "Portugal", "studios", "bad_timing"],
  ["Irena Lockridge", "Lumen Otter", "Head of Marketing", "Czechia", "studios", "new"],
  ["Jonas Wetherby", "Northpaw Labs", "Performance Lead", "Lithuania", "studios", "new"],
  ["Klara Dunmore", "Sable Finch", "CEO", "Sweden", "studios", "new"],
  ["Lorenz Pemberly", "Quiet Volcano", "Head of UA", "Germany", "studios", "new"],
  ["Mira Calloway", "Amber Circuit", "Growth Lead", "Croatia", "studios", "new"],
  ["Nils Everhart", "Foxglove Arcade", "Founder", "Denmark", "studios", "new"],
  ["Oona Bristlecone", "Paper Tiger Works", "CMO", "Finland", "studios", "new"],
  ["Pavel Ridgewell", "Snowglobe Studio", "Marketing Lead", "Latvia", "studios", "new"],
  ["Quentin Larkspur", "Harbor & Hive", "Managing Partner", "France", "agencies", "responded"],
  ["Rosa Thistledown", "Blue Ladder Agency", "CEO", "Spain", "agencies", "in_progress"],
  ["Stellan Moorcroft", "Second Lighthouse", "Operations Director", "Norway", "agencies", "qualified"],
  ["Tilda Ashgrove", "Bright Fable", "Founder", "Ireland", "agencies", "in_progress"],
  ["Ulric Penhallow", "Kettle & Crane", "Partner", "Belgium", "agencies", "no_response"],
  ["Vera Stonebrook", "Maple Signal", "Client Director", "Poland", "agencies", "new"],
  ["Wim Hathersage", "Open Drawer", "CEO", "Netherlands", "agencies", "new"],
  ["Xenia Farrowdale", "Copper Post", "Head of Accounts", "Greece", "agencies", "new"],
  ["Yann Silverthorn", "Long Table Agency", "Founder", "France", "agencies", "new"],
  ["Zora Winterbourne", "Red Kiosk", "COO", "Slovenia", "agencies", "new"],
  ["Anton Greywater", "Ivory Compass", "Managing Director", "Slovakia", "agencies", "new"],
  ["Bianca Foxhall", "Tall Order Media", "Strategy Lead", "Italy", "agencies", "new"],
  ["Casper Windermere", "Demo Meetup Club", "Organizer", "Germany", "warm", "new"],
  ["Dorothea Pinecrest", "Demo Meetup Club", "Recruiter", "Austria", "warm", "new"],
  ["Emil Saltmarsh", "Demo Meetup Club", "Designer", "Poland", "warm", "new"],
  ["Freya Longacre", "Demo Meetup Club", "Teacher", "Denmark", "warm", "new"]
];
const contactId = (name) => id(4, PEOPLE.findIndex(([person]) => person === name) + 1);

/** Переписки: чий акаунт, з ким, і репліки [хто, скільки годин тому, текст]. Остання вхідна без відповіді = чекає лідгена. */
const THREADS = [
  ["marta", "Adela Fennimore", [
    ["out", 76, "Hi Adela, saw that Pixel Lantern opened two growth roles this month. Is paid traffic something you run in-house?"],
    ["in", 28, "Hi! In-house for now, but we are hitting a ceiling. What do you usually help with?"],
    ["out", 26, "Mostly with testing creatives faster and reading the results. Would a short example be useful?"],
    ["in", 3, "Yes, please send one. Also, what does it cost to start?"]
  ]],
  ["marta", "Bruno Castellane", [
    ["out", 98, "Hi Bruno, congrats on the soft launch of the kite game. How did the first two weeks go?"]
  ]],
  ["marta", "Celia Ormandy", [
    ["out", 52, "Hi Celia, I noticed Nimbus Forge moved to a new genre. Are you rebuilding the UA mix for it?"],
    ["in", 20, "We are. Honestly I am not sure our tracking is ready for that."]
  ]],
  ["marta", "Dario Quillfeather", [
    ["out", 190, "Hi Dario, how do you split budget between Meta and Google at Paper Comet?"],
    ["in", 170, "Roughly 70/30, but we want to change it."],
    ["out", 168, "Happy to share what we see at similar studios. Does Thursday at 15:00 work for a call?"],
    ["in", 150, "Thursday works, send the invite."],
    ["out", 149, "Sent. Talk on Thursday!"]
  ]],
  ["marta", "Edda Marchbanks", [
    ["out", 220, "Hi Edda, Tiny Harbor looks lovely. Who takes care of marketing on your side?"],
    ["out", 146, "Hi Edda, a quick follow-up: would a two-minute breakdown of your store page help?"]
  ]],
  ["leo", "Quentin Larkspur", [
    ["out", 60, "Hi Quentin, how does Harbor & Hive keep client knowledge when people move between accounts?"],
    ["in", 5, "Badly, to be honest. Everything lives in chats. What do you suggest?"]
  ]],
  ["leo", "Rosa Thistledown", [
    ["out", 50, "Hi Rosa, do your account managers still write weekly client reports by hand?"]
  ]],
  ["leo", "Stellan Moorcroft", [
    ["out", 130, "Hi Stellan, how many tools does your team open to answer one client question?"],
    ["in", 122, "Six on a good day. We have a budget for this in the new year."],
    ["out", 120, "Then a short demo in January makes sense. I will send two slots."],
    ["in", 30, "Good. Please include our tech lead as well."]
  ]],
  ["nora", "Florian Applewhite", [
    ["out", 150, "Hi Florian, is Moss & Meteor open to outside help with growth?"],
    ["in", 140, "Not interested, please do not write to me again."]
  ]],
  ["nora", "Hugo Tamsin", [
    ["out", 300, "Hi Hugo, what is the main goal for Velvet Anvil this quarter?"],
    ["in", 280, "Shipping the game. Ping me in February."]
  ]]
];

/** Запити в друзі без розмови: [акаунт, людина, статус, днів тому]. accepted = друг, якому ще не писали («Нові»). */
const INVITES = [
  ["marta", "Irena Lockridge", "accepted", 4], ["marta", "Jonas Wetherby", "accepted", 3], ["marta", "Greta Holloway", "accepted", 6],
  ["leo", "Vera Stonebrook", "accepted", 2], ["leo", "Tilda Ashgrove", "accepted", 5],
  ["marta", "Klara Dunmore", "pending", 1], ["leo", "Wim Hathersage", "pending", 1], ["leo", "Xenia Farrowdale", "waiting", 0],
  ["nora", "Ulric Penhallow", "declined", 20], ["marta", "Casper Windermere", "accepted", 9]
];

const ACCOUNT_LIST = [
  // [ключ, ім'я профілю, лідген, статус, здоров'я, днів прогріву]
  ["marta", "Marta Vellacourt", OLIA, "warming", "ok", 40],
  ["leo", "Leo Brackenridge", TARAS, "warming", "ok", 8],
  ["ines", "Ines Hollyoak", null, "warming", "needs_login", 12],
  ["nora", "Nora Feathergill", OLIA, "restricted", "ok", 16]
];

export function seed(now = Date.now()) {
  const at = (hoursAgo) => new Date(now - hoursAgo * HOUR).toISOString();
  const day = (daysAgo = 0) => new Date(now - daysAgo * DAY).toISOString().slice(0, 10);
  let serial = 0;
  const next = (kind) => id(kind, ++serial);

  const db = {
    profiles: [
      { id: ADMIN, email: "developer@localhost", role: "admin", approval_status: "approved", created_at: at(9000) },
      { id: OLIA, email: "olia.demo@stand.test", role: "seller", approval_status: "approved", created_at: at(4000) },
      { id: TARAS, email: "taras.demo@stand.test", role: "seller", approval_status: "approved", created_at: at(3000) }
    ],
    contact_folders: [
      { id: FOLDERS.studios, name: "Стенд · Ігрові студії", color: "#2f9e6e", owner_id: OLIA, is_archived: false, created_at: at(2000) },
      { id: FOLDERS.agencies, name: "Стенд · Агенції", color: "#4c6ef5", owner_id: TARAS, is_archived: false, created_at: at(1900) },
      { id: FOLDERS.warm, name: "Стенд · Лише для прогріву", color: "#adb5bd", owner_id: ADMIN, is_archived: false, created_at: at(1800) }
    ],
    contacts: [], contact_folder_memberships: [], contact_status_history: [], contact_drafts: [], activities: [], tasks: [],
    deals: [], deal_contacts: [], companies: [], company_folders: [], user_session_time: [], user_activity_log: [], wiki_pages: [],
    wl_strategies: [{
      id: id(5, 1), name: DEFAULT_STRATEGY.name, description: DEFAULT_STRATEGY.description, is_default: true, is_archived: false,
      phases: DEFAULT_STRATEGY.phases, pause_days: DEFAULT_STRATEGY.pauseDays, created_at: at(3000)
    }],
    wl_proxies: [], wl_accounts: [], wl_runs: [], wl_sessions: [], wl_day_actions: [], wl_events: [], wl_outreach: [], anty_browser_profiles: []
  };

  PEOPLE.forEach(([name, company, position, country, folder, status], index) => {
    const site = `${company.toLowerCase().replace(/[^a-z]+/g, "-")}.example`;
    const created = at(24 * 40 - index);
    const owner = folder === "studios" ? OLIA : folder === "agencies" ? TARAS : ADMIN;
    db.contacts.push({
      id: contactId(name), name, company, position, country, folder_id: FOLDERS[folder], owner_id: owner, lead_status: status, lifecycle_stage: "lead",
      email: `${name.split(" ")[0].toLowerCase()}@${site}`, phone: null, linkedin: linkedin(name), website: `https://${site}`,
      facebook: null, instagram: null, twitter: null, telegram: null, category: folder === "agencies" ? "Agency" : "Mobile games",
      description: `Вигадана людина для стенда. ${company}: ${folder === "agencies" ? "агенція, 20-50 людей" : "студія мобільних ігор, 10-40 людей"}.`,
      custom_fields: {}, exit_reason: status === "not_interested" ? "other" : null, created_at: created
    });
    db.contact_folder_memberships.push({ contact_id: contactId(name), folder_id: FOLDERS[folder], created_at: created });
    if (status !== "new") db.contact_status_history.push({ id: next(6), contact_id: contactId(name), old_status: "new", new_status: status, changed_by: owner, changed_at: at(30 + index) });
  });

  const event = (account, type, hoursAgo, message, meta, level = "info") => {
    const row = { id: next(7), account_id: ACCOUNTS[account], run_id: null, level, type, message, meta, created_at: at(hoursAgo) };
    db.wl_events.push(row);
    return row;
  };

  ACCOUNT_LIST.forEach(([key, name, , status, health, days], index) => {
    const profile = id(8, index + 1);
    const run = id(9, index + 1);
    db.anty_browser_profiles.push({
      id: profile, name: `Стенд ${index + 1}`, status: "ready", start_page: "https://www.linkedin.com/", tags: ["linkedin", "стенд"], proxy: null, notes: "", is_deleted: false, team_id: null,
      running_on: null, last_launched_at: at(4 + index), created_by_name: "Стенд", created_by_email: "olia.demo@stand.test", created_at: at(3000)
    });
    db.wl_accounts.push({
      id: ACCOUNTS[key], label: `Стенд ${index + 1}`, login: `${slug(name)}@stand.test`, password_cipher: null, profile_remote_id: profile, proxy_id: null,
      strategy_id: id(5, 1), owner_note: null, status, health, health_note: health === "ok" ? null : "LinkedIn просить увійти знову", health_changed_at: at(health === "ok" ? days * 24 : 9), created_at: at(days * 24 + 5), updated_at: at(9)
    });
    db.wl_runs.push({
      id: run, account_id: ACCOUNTS[key], strategy_id: id(5, 1), state: status === "restricted" ? "paused" : "running", started_at: at(days * 24), paused_days: 0,
      paused_until: status === "restricted" ? day(-4) : null, completed_at: null,
      strategy_snapshot: { name: DEFAULT_STRATEGY.name, phases: DEFAULT_STRATEGY.phases, pauseDays: DEFAULT_STRATEGY.pauseDays, workingMode: DEFAULT_STRATEGY.workingMode }
    });
    for (let ago = 0; ago < 7; ago += 1) {
      const plan = days > 14 ? { profile_view: [11, 11], like: [3, 3], connect: [8, 8] } : { profile_view: [8, 8], like: [2, 2], connect: [3, 3] };
      for (const [kind, [quota, done]] of Object.entries(plan)) {
        db.wl_day_actions.push({ id: next(10), account_id: ACCOUNTS[key], run_id: run, on_date: day(ago), kind, quota, done: health !== "ok" || status === "restricted" ? 0 : ago ? done : Math.floor(done / 3), created_at: at(ago * 24 + 1) });
      }
    }
    for (let ago = 1; ago < 4; ago += 1) {
      db.wl_sessions.push({ id: next(11), account_id: ACCOUNTS[key], profile_remote_id: profile, started_at: at(ago * 24 + 3), ended_at: at(ago * 24 + 2.6), source: "agent", running_on: "стенд", actions: 14, note: null });
    }
    event(key, "agent.login", 4 + index, `Signed in as ${name}`, { who: name, slug: slug(name) });
    if (health === "ok") event(key, "inbox.synced", 2 + index / 10, "Inbox read", { threads: 5 });
  });
  event("nora", "run.warning", 10, "LinkedIn показав попередження", { note: "Вигадане попередження для стенда", extended: false }, "warn");

  const outreach = (account, name, status, daysAgo) => {
    const [, company, position, country] = PEOPLE.find(([person]) => person === name);
    const row = {
      id: next(12), account_id: ACCOUNTS[account], crm_contact_id: contactId(name), person_name: name, person_company: company, person_position: position, person_linkedin: linkedin(name), person_country: country,
      sent_by: `Стенд ${Object.keys(ACCOUNTS).indexOf(account) + 1}`, status, note: null, created_at: at(daysAgo * 24 + 20), responded_at: ["accepted", "connected", "declined"].includes(status) ? at(daysAgo * 24) : null
    };
    db.wl_outreach.push(row);
    const meta = { outreachId: row.id, crmContactId: row.crm_contact_id, accountId: row.account_id, name, slug: slug(name) };
    if (status !== "waiting") event(account, "invite.sent", daysAgo * 24 + 20, `Invitation sent to ${name}`, meta);
    if (["accepted", "connected"].includes(status)) event(account, "invite.accepted", daysAgo * 24, `${name} accepted the invitation`, meta);
    return row;
  };
  for (const [account, name, status, daysAgo] of INVITES) outreach(account, name, status, daysAgo);

  for (const [account, name, lines] of THREADS) {
    // «connected»: людина відповіла; прийняла й мовчить: «accepted».
    const invited = outreach(account, name, lines.some(([side]) => side === "in") ? "connected" : "accepted", Math.ceil(lines[0][1] / 24) + 1);
    const queued = event(account, "outbox.queued", lines[0][1] + 0.2, "Reply queued", { threadKey: `first:${invited.id}`, body: lines[0][2], participantName: name, length: lines[0][2].length, kind: "first", outreachId: invited.id, linkedin: linkedin(name) });
    event(account, "outbox.sent", lines[0][1], "Reply sent", { replyId: queued.id });
    const threadKey = `stand-thread-${slug(name)}`;
    const leadgen = ACCOUNT_LIST.find(([key]) => key === account)[2];
    lines.forEach(([side, hoursAgo, body], position) => {
      const direction = side === "in" ? "in" : "out";
      const row = event(account, `message.${direction}`, hoursAgo, `${side === "in" ? "Reply from" : "Sent to"} ${name}`, {
        threadKey, crmContactId: contactId(name), awaitsContact: false, position, externalId: `${threadKey}-${position}`, direction, body, sentAt: at(hoursAgo), sentAtGiven: true, sentAtRaw: "", sentAtIso: true, truncated: false,
        participant: { name, slug: slug(name), headline: "", url: linkedin(name) }
      });
      event(account, "crm.copied", hoursAgo, "1 line copied to the CRM contact", { contactId: contactId(name), eventIds: [row.id] });
      db.activities.push({ id: next(13), contact_id: contactId(name), type: "linkedin", content: body, direction: side === "in" ? "incoming" : "outgoing", origin: "outbound", user_id: side === "in" ? null : leadgen, created_at: at(hoursAgo) });
    });
  }

  db.deals.push({ id: id(14, 1), name: "Paper Comet · стенд", stage: "Discovery", value: 3000, currency: "USD", owner_id: OLIA, created_at: at(100), updated_at: at(100) });
  db.deal_contacts.push({ deal_id: id(14, 1), contact_id: contactId("Dario Quillfeather"), created_at: at(100) });

  for (const user of [OLIA, TARAS]) {
    for (let ago = 1; ago < 6; ago += 1) db.user_session_time.push({ id: next(15), user_id: user, session_start: at(ago * 24 + 5), updated_at: at(ago * 24 + 1), session_end: at(ago * 24 + 1), created_at: at(ago * 24 + 5) });
  }
  return db;
}

/** Те, що сервер тримає у своєму файлі, а не в базі. */
export function seedState(now = Date.now()) {
  const iso = new Date(now - 10 * DAY).toISOString();
  const campaign = (n, name, folder, approach) => ({ id: `stand-campaign-${n}`, name, folderIds: [FOLDERS[folder]], folderNames: {}, approach, state: "active", order: n, createdAt: iso, updatedAt: iso });
  return {
    accountLeadgens: Object.fromEntries(ACCOUNT_LIST.filter(([, , leadgen]) => leadgen).map(([key, , leadgen]) => [ACCOUNTS[key], leadgen])),
    teamNames: { [OLIA]: "Оля", [TARAS]: "Тарас" },
    triageWarmupFolders: [FOLDERS.warm],
    leadCampaigns: [
      campaign(0, "Стенд · Студії", "studios", "Питаємо про тестування креативів, без продажу в першому повідомленні."),
      campaign(1, "Стенд · Агенції", "agencies", "Питаємо, де зберігаються знання про клієнтів.")
    ]
  };
}

/** Журнал роботи команди (work-log.jsonl): по одному рядку на дію. */
export function seedWorkLog(now = Date.now()) {
  const people = { [OLIA]: ["olia.demo@stand.test", "Оля"], [TARAS]: ["taras.demo@stand.test", "Тарас"] };
  const rows = [];
  for (const [account, name, lines] of THREADS) {
    const leadgen = ACCOUNT_LIST.find(([key]) => key === account)[2];
    lines.forEach(([side, hoursAgo, body], index) => {
      if (side === "in") return;
      rows.push({
        at: new Date(now - hoursAgo * HOUR).toISOString(), user: people[leadgen][0], userName: people[leadgen][1], action: index ? "replied" : "wrote", channel: "linkedin", contactId: contactId(name), email: null, name,
        accountId: ACCOUNTS[account], accountName: "", mailbox: null, detail: body, source: index ? null : "triage"
      });
    });
  }
  return `${rows.sort((left, right) => left.at.localeCompare(right.at)).map((row) => JSON.stringify(row)).join("\n")}\n`;
}

// ── те, що в справжній базі рахують функції, подання й тригери ──────────────

const within = (value, start, end) => Date.parse(value) >= Date.parse(start) && Date.parse(value) <= Date.parse(end);

export const logic = {
  views: {
    contact_folder_counts: (tables) => tables.contact_folders.map((folder) => ({ folder_id: folder.id, contact_count: tables.contact_folder_memberships.filter((row) => row.folder_id === folder.id).length }))
  },
  afterWrite: {
    contacts({ tables, row, before, now }) {
      if (!before && row.folder_id) tables.contact_folder_memberships.push({ contact_id: row.id, folder_id: row.folder_id, created_at: now });
      if (before && before.lead_status !== row.lead_status) tables.contact_status_history.push({ id: crypto.randomUUID(), contact_id: row.id, old_status: before.lead_status, new_status: row.lead_status, changed_by: null, changed_at: now });
    }
  },
  rpc: {
    get_contact_folder_counts: (tables) => logic.views.contact_folder_counts(tables),
    find_contact_by_linkedin: (tables, args) => {
      const wanted = String(Object.values(args)[0] || "").toLowerCase().match(/\/in\/([^/?#]+)/)?.[1];
      return wanted ? tables.contacts.filter((row) => String(row.linkedin).toLowerCase().endsWith(`/in/${wanted}`)) : [];
    },
    get_funnel_counts(tables, { p_start, p_end, p_user }) {
      const contacts = tables.contacts.filter((row) => !p_user || row.owner_id === p_user);
      const mine = new Set(contacts.map((row) => row.id));
      const statuses = {};
      for (const row of tables.contact_status_history) if (mine.has(row.contact_id) && within(row.changed_at, p_start, p_end)) statuses[row.new_status] = (statuses[row.new_status] || 0) + 1;
      return [{
        total_contacts: contacts.filter((row) => within(row.created_at, p_start, p_end)).length, processed_contacts: Object.values(statuses).reduce((sum, count) => sum + count, 0), status_counts: statuses,
        linkedin_activity_contacts: new Set(tables.activities.filter((row) => mine.has(row.contact_id) && within(row.created_at, p_start, p_end)).map((row) => row.contact_id)).size,
        deal_contacts: tables.deals.filter((row) => (!p_user || row.owner_id === p_user) && within(row.created_at, p_start, p_end)).length, won: 0, lost: 0
      }];
    },
    get_deal_volumes: () => [{ won: 0 }],
    get_user_activity_breakdown: (tables, { p_start, p_end }) => tables.profiles.map((profile) => {
      const sent = tables.activities.filter((row) => row.user_id === profile.id && within(row.created_at, p_start, p_end)).length;
      return { user_id: profile.id, linkedin_sent: sent, total: sent };
    }),
    get_user_channel_details: () => [],
    get_user_daily_performance(tables, { p_start, p_end }) {
      const days = new Map();
      for (const row of tables.activities) {
        if (!row.user_id || !within(row.created_at, p_start, p_end)) continue;
        const key = `${row.user_id}|${row.created_at.slice(0, 10)}`;
        days.set(key, (days.get(key) || 0) + 1);
      }
      return [...days].map(([key, count]) => ({ user_id: key.split("|")[0], day: key.split("|")[1], contacts_added: 0, sales_activities: count }));
    },
    get_work_funnel(tables, { p_start, p_end, p_user }) {
      const lines = tables.activities.filter((row) => within(row.created_at, p_start, p_end));
      const wrote = new Set(lines.filter((row) => row.direction === "outgoing" && (!p_user || row.user_id === p_user)).map((row) => row.contact_id));
      const before = new Set(tables.activities.filter((row) => row.direction === "outgoing" && Date.parse(row.created_at) < Date.parse(p_start)).map((row) => row.contact_id));
      const again = [...wrote].filter((contact) => before.has(contact)).length;
      const answered = new Set(lines.filter((row) => row.direction === "incoming").map((row) => row.contact_id));
      const replied = [...answered].filter((contact) => wrote.has(contact));
      const booked = tables.contact_status_history.filter((row) => row.new_status === "booked_call" && within(row.changed_at, p_start, p_end)).map((row) => row.contact_id);
      return [{ get_work_funnel: { wrote_first: wrote.size - again, wrote_again: again, replied: replied.length, replied_total: p_user ? replied.length : answered.size, booked_call: booked.filter((contact) => replied.includes(contact)).length, booked_call_total: booked.length, deal: 0, deals: tables.deals.filter((row) => within(row.created_at, p_start, p_end)).length } }];
    }
  }
};
