// /api/esp — the cold-email side of the workspace. ESP 1 answers two things:
// which connector this server runs with, and whether one mailbox can be acted
// as. Both are the administrator's: a seller has nothing to configure here.

import { can, logAdminAction } from "./access.mjs";
import { SKIP_REASON_LABEL, defaultFilters, exclusions, refusedAtEnrolment } from "./filters.mjs";
import { erasePerson, exportPerson } from "./erasure.mjs";
import { campaignReport, senderDailyReport, summaryReport, toCsv } from "./reports.mjs";
import { dueForRetention, retentionDays, runRetention } from "./retention.mjs";
import { handleEspDataApi } from "./data-api.mjs";
import { handleMailboxConnect } from "./mailbox-connect.mjs";
import { MailboxError } from "./provider.mjs";
import { CampaignError, parseLeadLines } from "./campaigns.mjs";
import { composeLetter } from "./compose.mjs";
import { ReplyError, conversations, quickReply } from "./conversations.mjs";
import { REPLY_LABELS } from "./replies.mjs";
import { LeadError, decorateLeads, leadPage } from "./leads.mjs";
import { PROVIDER_LABEL } from "./folder-check.mjs";
import { folderTones, groupKey, pickByProvider, providerBreakdown } from "./provider-quotas.mjs";
import { PLAN_BOUNDS, cleanPlan, mailboxHistory, removedFromWarmup, warmupLog, warmupMode, warmupPlan, warmupView } from "./mail-warmup.mjs";
import { classifyInbound } from "./inbound.mjs";
import { UNIBOX_FOLDERS, isAutoAck, uniboxList, uniboxProblems, uniboxThread } from "./unibox.mjs";
import { recordAboutContact, recordFailed, recordSending, recordSent } from "./messages.mjs";
import { allEntries, append, contactKey } from "./journal.mjs";
import { applyRampReviews, reviewRamp } from "./ramp.mjs";
import { DOMAIN_DAILY_LIMIT, GAP_MINUTES, WINDOW, coldAllowance, sendDecision, sendLedger, senderDailyLimit } from "./limits.mjs";
import { canSend, isDisconnected, registry, setSenderRole, tagCatalog, updateSender } from "./registry.mjs";
import { LetterError, assertPlainLetter } from "./letter.mjs";
import { TEMPLATE_VARIABLES, TemplateError, prepareTemplate } from "./template.mjs";
import { DEFAULT_SIGNATURE, campaignSignature, prepareSignature } from "./templates.mjs";

/**
 * The right each part of the mail set-up needs (ESP 10, esp/access.mjs). Seeing
 * campaigns, limits and whether everything is stopped is the team's; starting,
 * pausing and filling a campaign is `campaigns.launch`, «стоп усе» is
 * `stop.all`, templates and the signature are `templates.edit`, lifting a
 * mailbox pause is a limit, and the connection itself is the registry's.
 */
export function espRouteRight(method, path) {
  if (path === "/halt") return method === "GET" ? "replies.read" : "stop.all";
  if (path === "/limits" || path === "/ramp" || (method === "GET" && (path.startsWith("/campaigns") || path === "/inbox" || path === "/alerts" || path === "/conversations"))) return "replies.read";
  // ESP 14: answering a lead and correcting a reply's label are the inbox's work.
  if (path === "/conversations/reply" || path === "/conversations/label") return "replies.write";
  // ESP-UI 4, Unibox: reading and marking a conversation read are the inbox's
  // reading; a star is the inbox's work, as a reply or a label is.
  if (path === "/unibox" || path === "/unibox/thread" || path === "/unibox/read") return "replies.read";
  if (path === "/unibox/star") return "replies.write";
  // Прогрів пошт: seeing it is the team's; starting or pausing a mailbox's
  // warm-up is its sending volume — a limit.
  if (path === "/warmup") return method === "GET" ? "replies.read" : "limits.change";
  if (path === "/warmup/history") return "replies.read";
  if (path.startsWith("/warmup/")) return "limits.change";
  // ESP-UI 5, Leads: the lists are the team's to read; filling them and sending
  // people to a campaign is preparing a campaign; a note on a card is inbox work.
  if (method === "GET" && path.startsWith("/leads")) return "replies.read";
  if (path === "/leads/note") return "replies.write";
  if (path.startsWith("/leads")) return "campaigns.launch";
  // ESP 17: what we hold about a person is the journal's to read; forgetting
  // them for good is an administrator's alone.
  if (path === "/people/export") return "journal.read";
  // ESP-UI 3: a test letter to oneself is part of writing one.
  if (path === "/test-send") return "templates.edit";
  // Головна (12.10): one letter to one lead is sending to leads.
  if (path === "/send-one") return "campaigns.launch";
  if (path === "/people/erase") return "access.manage";
  // ESP 8: running the alarm check now.
  if (path === "/alerts/check") return "limits.change";
  // ESP 7: reading the mailboxes now, rather than waiting five minutes.
  if (path === "/inbox/poll") return "limits.change";
  // ESP 13: stepping a sender's ramp up (or holding it) is a limit.
  if (path.startsWith("/ramp/")) return "limits.change";
  // ESP 16: the reports are the team's to read; anonymising old leads is an administrator's.
  if (path.startsWith("/reports")) return "replies.read";
  if (path === "/retention") return method === "GET" ? "replies.read" : "access.manage";
  if (path === "/retention/run") return "access.manage";
  // ESP 15: running the DNS and blocklist watch now — the registry's.
  if (path === "/monitor/run") return "registry.change";
  if (path.startsWith("/campaigns")) return "campaigns.launch";
  // Reading the templates is seeing the letters' texts — the team's, and the
  // campaigns screen needs them to show which template a campaign sends.
  if (method === "GET" && path === "/templates") return "replies.read";
  if (path === "/templates" || path === "/signature" || path === "/preview") return "templates.edit";
  if (path.startsWith("/senders/")) return "limits.change";
  // «Увійти через Google»: anybody connects their own mailbox, as in Snov;
  // disconnecting somebody else's is checked inside (esp/mailbox-connect.mjs).
  if (path.startsWith("/oauth/google")) return "replies.read";
  return "registry.change";
}

/**
 * ab0fdf9c: the signature a letter from `mailbox` in `campaign` carries. A campaign
 * signature without a name signs with the mailbox's name — as the chain does
 * (esp/sequence.mjs) — so a preview, a test and a quick reply never fail on it.
 */
async function signatureFor(esp, campaign, mailbox) {
  const signature = campaignSignature(esp.signature.read(), campaign);
  if (String(signature.name || "").trim()) return signature;
  const email = String(mailbox || "").toLowerCase();
  const sender = (await registry()).senders.find((row) => row.email === email);
  const fallback = sender?.displayName || String(esp.signature.read()?.name || "").trim() || email.split("@")[0].replace(/[._-]+/g, " ").replace(/\b\p{L}/gu, (char) => char.toUpperCase());
  return { ...signature, name: fallback };
}

// A «Лідів» folder whole, for its split by mail provider (02.11): read once in two minutes.
const FOLDER_ROWS_TTL = 2 * 60_000;
const folderRows = new Map();

/** A folder check has just written its answers: the next split reads them. */
export function forgetFolderRows(folderId) {
  folderRows.delete(String(folderId || ""));
}

async function leadsOfFolder(esp, folderId) {
  const known = folderRows.get(folderId);
  if (known && Date.now() - known.at < FOLDER_ROWS_TTL) return known.rows;
  const rows = await esp.crmLeads.everyone(folderId);
  folderRows.set(folderId, { at: Date.now(), rows });
  return rows;
}

/** A lead as a campaign takes it: without the page's own fields. */
const campaignLead = ({ id, listId, addedAt, addedBy, crmId, folderId, linkedin, tone, campaigns, excluded, ...lead }) => lead;

/** The CRM's folders for «Ліди», or why there are none — never a broken page. */
async function crmFoldersFor(esp) {
  if (!esp.crmLeads?.configured()) return { crmFolders: [], crmError: "CRM не підключено на цьому сервері." };
  try {
    return { crmFolders: await esp.crmLeads.folders(), crmError: null };
  } catch (error) {
    return { crmFolders: [], crmError: `CRM не відповіла: ${error.message}` };
  }
}

export async function handleEspApi({ request, response, url, sendJson, readJson, esp }) {
  const path = url.pathname.replace(/^\/api\/esp/, "") || "/";
  const method = request.method;

  // ESP 9 — the journal, the registry and a person's mail timeline — is its own
  // module with its own rules about who may do what (a timeline is the whole
  // team's), so it answers first and the gate below is the mail connection's.
  const profile = request.auth?.profile;
  if (await handleEspDataApi({ request, response, url, sendJson, readJson, profile })) return true;

  // ESP 10: each part of the mail set-up needs its own right (esp/access.mjs) —
  // templates and the signature are `templates.edit`, lifting a mailbox pause is
  // a limit, the connection itself is the registry's. By default all three are
  // an administrator's, as before; an administrator may hand one to a seller.
  const need = espRouteRight(method, path);
  if (!await can(profile, need)) {
    sendJson(response, 403, { success: false, error: "Пошту для розсилки налаштовує адміністратор робочого простору." });
    return true;
  }
  // What an administrator changes here goes into the administrators' log.
  const actor = profile?.email || profile?.name || "";
  const logged = (action, data) => logAdminAction(action, actor, data).catch((error) => console.warn(`[esp] admin log: ${error.message}`));

  if (await handleMailboxConnect({ method, path, url, request, response, sendJson, readJson, esp, profile, actor, logged })) return true;

  if (method === "GET" && path === "/connection") {
    sendJson(response, 200, {
      success: true,
      ...esp.connector.describe(),
      // A key that was given and does not parse is said as such; the stub runs
      // meanwhile, and the screen must not read as "no key yet".
      keyError: esp.keyError || null,
      // ESP 3: without ESP_UNSUBSCRIBE_SECRET the links are signed with a key
      // that dies with this process — every link sent before a restart would
      // stop working. The screen says so; ESP 11 does not pass with it.
      unsubscribe: { configured: !esp.unsubscribe?.ephemeral }
    });
    return true;
  }

  // Mailboxes on pause after Google refused to let us act as them (ESP 1):
  // the banner on the screen, and the one way to lift it.
  if (method === "GET" && path === "/senders/paused") {
    sendJson(response, 200, { success: true, paused: await esp.gate.paused() });
    return true;
  }

  if (method === "POST" && path === "/senders/resume") {
    const body = await readJson(request);
    if (!body?.mailbox) {
      sendJson(response, 400, { success: false, error: "Яку пошту знімати з паузи?" });
      return true;
    }
    try {
      const resumed = await esp.gate.resume(body.mailbox);
      if (resumed) await logged("mailbox_resumed", { mailbox: String(body.mailbox) });
      sendJson(response, 200, { success: true, resumed, paused: await esp.gate.paused() });
    } catch (error) {
      if (!(error instanceof MailboxError)) throw error;
      sendJson(response, 400, { success: false, error: error.message });
    }
    return true;
  }

  // ── ESP 16: reports (no opens, no clicks — there are none) and retention ─
  // ESP-UI 6: the «Звіти» page — totals, the funnel and the chart, filtered.
  if (method === "GET" && path === "/reports/summary") {
    const param = (name) => String(url.searchParams.get(name) || "");
    const bucket = ["day", "week", "month"].includes(param("bucket")) ? param("bucket") : "day";
    const date = (value) => (/^\d{4}-\d{2}-\d{2}$/.test(value) ? value : "");
    const report = summaryReport(await allEntries(), { campaign: param("campaign"), sender: param("sender").toLowerCase(), from: date(param("from")), to: date(param("to")), bucket });
    const { senders } = await registry();
    sendJson(response, 200, {
      success: true, ...report,
      campaigns: (esp.campaigns?.list() || []).map((row) => ({ id: row.id, name: row.name })),
      senders: senders.map((row) => row.email).sort()
    });
    return true;
  }

  if (method === "GET" && (path === "/reports/senders" || path === "/reports/campaigns")) {
    const entries = await allEntries();
    const csv = url.searchParams.get("format") === "csv";
    if (path === "/reports/senders") {
      const report = senderDailyReport(entries, { from: url.searchParams.get("from") || "", to: url.searchParams.get("to") || "" });
      if (csv) {
        const which = url.searchParams.get("by") === "domain" ? "domains" : "senders";
        const columns = [which === "domains" ? "domain" : "sender", "day", "sent", "firsts", "followups", "bounces", "bounceRate", "bounceCodes", "replies", "positive", "autoreplies", "unsubscribes"];
        return sendCsv(response, `esp-${which}.csv`, toCsv(report[which], ["day", ...columns.filter((column) => column !== "day")])), true;
      }
      sendJson(response, 200, { success: true, ...report });
      return true;
    }
    const sources = new Map(esp.campaigns.enrollments().map((row) => [`${row.campaignId}|${row.email}`, row.lead?.source || ""]));
    const report = campaignReport(entries, { campaigns: esp.campaigns.list(), sourceOf: (campaignId, email) => sources.get(`${campaignId}|${email}`) || "" });
    if (csv) {
      const rows = report.flatMap((campaign) => campaign.steps.map((step) => ({ campaign: campaign.name, step: step.step, sent: step.sent, replied: step.replied, positive: step.positive, shareOfReplies: step.shareOfReplies, replyRate: step.replyRate })));
      return sendCsv(response, "esp-campaign-steps.csv", toCsv(rows, ["campaign", "step", "sent", "replied", "positive", "shareOfReplies", "replyRate"])), true;
    }
    sendJson(response, 200, { success: true, campaigns: report });
    return true;
  }

  if (method === "GET" && path === "/retention") {
    const days = retentionDays();
    const due = dueForRetention(esp.campaigns.enrollments(), { days });
    const last = (await allEntries()).filter((entry) => entry.type === "retention.anonymized").at(-1);
    sendJson(response, 200, { success: true, days, due: due.length, last: last ? { at: last.at, count: last.data?.count ?? 0 } : null, canRun: await can(profile, "access.manage") });
    return true;
  }

  if (method === "POST" && path === "/retention/run") {
    const result = await runRetention({ campaigns: esp.campaigns, force: true, actor });
    await logged("retention_run", { anonymized: result.anonymized, days: result.days });
    sendJson(response, 200, { success: true, ...result });
    return true;
  }

  // ── ESP 15: run the daily watch now (DNS, blocklists), not tomorrow ─────
  if (method === "POST" && path === "/monitor/run") {
    if (!esp.runMonitor) return badRequest(sendJson, response, "Моніторинг на цьому сервері не підключено.");
    const result = await esp.runMonitor({ force: true });
    await logged("monitor_run", { domains: result.domains.length, alarms: result.actions.length });
    sendJson(response, 200, { success: true, ...result });
    return true;
  }

  // ── ESP 5: «стоп усе», campaigns, their people, and what goes now ───────
  if (method === "GET" && path === "/halt") {
    sendJson(response, 200, { success: true, halt: esp.halt.read(), sequenceOn: Boolean(esp.sequenceOn), liveSend: Boolean(esp.connector?.liveSend) });
    return true;
  }

  if (method === "POST" && path === "/halt") {
    const body = await readJson(request);
    if (!body) return badRequest(sendJson, response, "Некоректне тіло JSON");
    const on = body.on === true;
    const reason = String(body.reason ?? "").trim().slice(0, 300);
    if (on && !reason) return badRequest(sendJson, response, "Скажіть, чому зупиняєте все: причина лишається в стані.");
    const halt = { on, at: new Date().toISOString(), by: profile?.email || profile?.name || "", reason: on ? reason : "" };
    // Written before answering: the gate reads it before every letter, so the
    // stop is in force the moment this returns.
    await esp.halt.write(halt);
    await logged(on ? "halt_on" : "halt_off", { reason: halt.reason });
    sendJson(response, 200, { success: true, halt });
    return true;
  }

  if (method === "GET" && path === "/campaigns") {
    const entries = await allEntries();
    // A campaign made before it kept its author: the administrators' log knows who created it.
    const authors = new Map(entries.filter((entry) => entry.type === "admin.campaign_created" && entry.data?.id).map((entry) => [entry.data.id, entry.actor]));
    sendJson(response, 200, { success: true, campaigns: esp.campaigns.list().map((campaign) => ({
      ...campaignSummary(campaign, esp.campaigns.enrollmentsOf(campaign.id), entries),
      owner: campaign.createdBy || authors.get(campaign.id) || ""
    })) });
    return true;
  }

  if ((method === "POST" || method === "PATCH") && path === "/campaigns") {
    const body = await readJson(request);
    if (!body) return badRequest(sendJson, response, "Некоректне тіло JSON");
    try {
      const campaign = method === "POST" ? await esp.campaigns.create({ ...body, createdBy: actor }) : await esp.campaigns.update(String(body.id || ""), body);
      await logged(method === "POST" ? "campaign_created" : "campaign_updated", { id: campaign?.id ?? null, name: campaign?.name ?? null });
      sendJson(response, method === "POST" ? 201 : 200, { success: true, campaign });
    } catch (error) {
      if (!(error instanceof CampaignError)) throw error;
      sendJson(response, error.status, { success: false, error: error.message, code: error.code });
    }
    return true;
  }

  // 12.10: delete a campaign nothing went out from; archive or bring back any other.
  if ((method === "DELETE" && path === "/campaigns") || (method === "POST" && path === "/campaigns/archive")) {
    const body = method === "POST" ? await readJson(request) : null;
    const id = String((method === "DELETE" ? url.searchParams.get("id") : body?.id) || "");
    try {
      if (method === "DELETE") {
        const campaign = await esp.campaigns.remove(id);
        // Its own letters go too; library templates are not its to delete.
        for (const template of esp.templates.list().filter((row) => row.campaignId === id)) await esp.templates.remove(template.id);
        await logged("campaign_deleted", { id, name: campaign.name });
        sendJson(response, 200, { success: true });
      } else {
        const campaign = await esp.campaigns.setArchived(id, body?.archived !== false);
        await logged(campaign.archived ? "campaign_archived" : "campaign_unarchived", { id, name: campaign.name });
        sendJson(response, 200, { success: true, campaign });
      }
    } catch (error) {
      if (!(error instanceof CampaignError)) throw error;
      sendJson(response, error.status, { success: false, error: error.message, code: error.code });
    }
    return true;
  }

  if (method === "POST" && path === "/campaigns/state") {
    const body = await readJson(request);
    if (!body) return badRequest(sendJson, response, "Некоректне тіло JSON");
    try {
      const campaign = esp.campaigns.find(String(body.id || ""));
      if (body.state === "running" && campaign && !esp.campaigns.enrollmentsOf(campaign.id).length) {
        throw new CampaignError("У кампанії ще нікого немає — додайте людей, перш ніж запускати.", { code: "empty", status: 409 });
      }
      // ab0fdf9c, owner 17.11: «тільки на компанію» — a campaign is signed by its own signature only.
      if (body.state === "running" && campaign && !String(campaign.signature?.company || "").trim()) {
        throw new CampaignError("У підписі кампанії немає компанії — заповніть «Власний підпис цієї кампанії» в «Параметрах відправки».", { code: "no_signature", status: 409 });
      }
      const changed = await esp.campaigns.setState(String(body.id || ""), String(body.state || ""));
      await logged("campaign_state", { id: String(body.id || ""), status: String(body.state || "") });
      sendJson(response, 200, { success: true, campaign: changed });
    } catch (error) {
      if (!(error instanceof CampaignError)) throw error;
      sendJson(response, error.status, { success: false, error: error.message, code: error.code });
    }
    return true;
  }

  /**
   * People into a campaign: lines «email, ім'я, компанія, країна[, пояс]».
   * Somebody who once unsubscribed or whose address bounced is not added —
   * the full pre-send checks are ESP 6, this is the floor under them.
   */
  /**
   * People into a campaign, every one through the pre-send checks first (ESP 6).
   * From pasted rows (`/campaigns/leads`) and from a lead list (`/leads/to-campaign`).
   */
  async function enrolChecked(campaignId, leads, rejected = [], extra = {}) {
    const filters = esp.filters || defaultFilters();
    const context = await filters.context(await allEntries(), new Date());
    const verdicts = new Map();
    for (const lead of leads) verdicts.set(lead.email, await filters.check(lead, context));
    // Enrolled, but not going until the data is fixed: no source, no or stale
    // verification, unknown country. Said now, so nobody waits for nothing.
    const waiting = [...verdicts.entries()].filter(([, verdict]) => !verdict.ok && !refusedAtEnrolment(verdict))
      .map(([email, verdict]) => ({ email, reason: verdict.reason, label: SKIP_REASON_LABEL[verdict.reason] || verdict.reason, detail: verdict.detail, needsRecheck: verdict.needsRecheck }));
    try {
      const result = await esp.campaigns.enroll(campaignId, leads, { blocked: (email) => (refusedAtEnrolment(verdicts.get(email)) ? verdicts.get(email).reason : null) });
      await logged("campaign_leads_added", { id: campaignId, added: result.added.length });
      sendJson(response, 200, {
        success: true, added: result.added.length, skipped: result.skipped, rejected, waiting, ...extra,
        labels: Object.fromEntries(result.skipped.map((row) => [row.email, SKIP_REASON_LABEL[row.reason] || row.reason]))
      });
    } catch (error) {
      if (!(error instanceof CampaignError)) throw error;
      sendJson(response, error.status, { success: false, error: error.message, code: error.code });
    }
    return true;
  }

  if (method === "POST" && path === "/campaigns/leads") {
    const body = await readJson(request);
    if (!body) return badRequest(sendJson, response, "Некоректне тіло JSON");
    // ESP 6: every person through the same checks the chain runs before each
    // letter — exclusions (unsubscribes, hard bounces, «ні», complaints, clients,
    // partners), the 90-day rule (ESP 13), source, country, role addresses,
    // Apple mail, verification and Google MX. Checked here first, because the
    // checks wait on DNS and enrolment does not.
    const { leads, rejected } = parseLeadLines(body.text);
    return enrolChecked(String(body.id || ""), leads, rejected);
    return true;
  }

  /**
   * People from a «Лідів» folder by mail provider (02.11: «вписати наприклад 10
   * пошт гугл 1 яхо»): `quotas` — { provider: how many } (esp/provider-quotas.mjs).
   * Only those a letter would really go to — not those waiting for a country
   * or a check. `campaigns` — several campaigns: the people are split between
   * them evenly, provider by provider (02.11: «я хочу на 2 кампанії розділити»).
   */
  if (method === "POST" && path === "/campaigns/leads-by-provider") {
    const body = await readJson(request);
    if (!body) return badRequest(sendJson, response, "Некоректне тіло JSON");
    if (!esp.crmLeads?.configured()) return badRequest(sendJson, response, "CRM не підключено — папок не прочитати.");
    const targets = [...new Set([String(body.id || ""), ...(Array.isArray(body.campaigns) ? body.campaigns.map(String) : [])].filter(Boolean))]
      .map((id) => esp.campaigns.list().find((row) => row.id === id)).filter(Boolean);
    if (!targets.length) return badRequest(sendJson, response, "Такої кампанії немає.");
    if (targets.some((row) => row.state === "done")) return badRequest(sendJson, response, "У завершену кампанію людей не додати.");
    let rows;
    try {
      rows = decorateLeads(await leadsOfFolder(esp, String(body.folder || "")), {
        enrollments: esp.campaigns?.enrollments() || [], excluded: await exclusions(await allEntries())
      });
    } catch (error) {
      sendJson(response, error.status || 502, { success: false, error: error.status ? error.message : `CRM не відповіла: ${error.message}` });
      return true;
    }
    const filters = esp.filters || defaultFilters();
    const context = await filters.context(await allEntries(), new Date());
    const { picked, short } = await pickByProvider(rows, body.quotas, {
      keyOf: groupKey,
      accept: async (lead) => {
        const verdict = await filters.check(campaignLead(lead), context);
        return verdict.ok ? true : SKIP_REASON_LABEL[verdict.reason] || verdict.reason;
      }
    });
    if (!picked.length) {
      sendJson(response, 400, { success: false, error: "З цих провайдерів не підійшов ніхто.", short });
      return true;
    }
    // Provider by provider, in turn: each campaign gets its share of each, the remainders alternate.
    const shares = targets.map(() => []);
    let turn = 0;
    for (const key of Object.keys(body.quotas || {})) {
      for (const row of picked.filter((lead) => groupKey(lead) === key)) shares[turn++ % targets.length].push(campaignLead(row));
    }
    const perCampaign = [];
    const skipped = [];
    try {
      for (const [index, campaign] of targets.entries()) {
        if (!shares[index].length) { perCampaign.push({ id: campaign.id, name: campaign.name, added: 0 }); continue; }
        const result = await esp.campaigns.enroll(campaign.id, shares[index]);
        await logged("campaign_leads_added", { id: campaign.id, added: result.added.length });
        perCampaign.push({ id: campaign.id, name: campaign.name, added: result.added.length });
        skipped.push(...result.skipped);
      }
    } catch (error) {
      if (!(error instanceof CampaignError)) throw error;
      sendJson(response, error.status, { success: false, error: error.message, code: error.code, perCampaign });
      return true;
    }
    sendJson(response, 200, {
      success: true, added: perCampaign.reduce((sum, row) => sum + row.added, 0), perCampaign, skipped, rejected: [], waiting: [], short,
      labels: Object.fromEntries(skipped.map((row) => [row.email, SKIP_REASON_LABEL[row.reason] || row.reason]))
    });
    return true;
  }

  if (method === "GET" && path === "/campaigns/people") {
    const id = String(url.searchParams.get("id") || "");
    // Стоп у CRM видно одразу, а не коли настане черга листа (таск 37e029cb).
    const held = new Map();
    for (const row of esp.campaigns.enrollmentsOf(id)) {
      const stop = row.status === "active" && esp.filters?.crmStop ? await esp.filters.crmStop({ email: row.email }) : null;
      if (stop) held.set(row.email, stop.detail);
    }
    sendJson(response, 200, { success: true, people: esp.campaigns.enrollmentsOf(id).map((row) => ({
      email: row.email, name: row.lead?.name || "", company: row.lead?.company || "", country: row.lead?.country || "",
      sender: row.sender, step: row.step, status: row.status, reason: row.reason || held.get(row.email) || null, recheck: row.recheck || null, nextDueDate: row.nextDueDate, lastSentAt: row.lastSent?.at || null
    })) });
    return true;
  }

  // What would go out if the chain ran this minute — the same checks, no send.
  if (method === "GET" && path === "/campaigns/plan") {
    const plan = await esp.tick({ dryRun: true });
    sendJson(response, 200, { success: true, sequenceOn: Boolean(esp.sequenceOn), ...plan });
    return true;
  }

  // ── ESP 14: the team's inbox for cold email ────────────────────────────
  if (method === "GET" && path === "/conversations") {
    const label = String(url.searchParams.get("label") || "");
    const sender = String(url.searchParams.get("sender") || "").toLowerCase();
    const campaign = String(url.searchParams.get("campaign") || "");
    const query = String(url.searchParams.get("q") || "").toLowerCase();
    const names = new Map((esp.campaigns?.list() || []).map((row) => [row.id, row.name]));
    const list = conversations(await allEntries()).filter((row) =>
      (!label || row.label === label) && (!sender || row.sender === sender) && (!campaign || row.campaignId === campaign)
      && (!query || row.contact.includes(query) || row.messages.some((message) => String(message.text || "").toLowerCase().includes(query))));
    sendJson(response, 200, {
      success: true,
      labels: REPLY_LABELS,
      conversations: list.slice(0, 200).map((row) => ({ ...row, campaignName: names.get(row.campaignId) || null })),
      liveSend: Boolean(esp.connector?.describe().liveSend),
      mode: esp.connector?.describe().mode || "stub",
      replyOnStub: Boolean(esp.sequenceOn)
    });
    return true;
  }

  // ── ESP-UI 5: lead lists, the table of a list, a person's card ─────────
  if (path.startsWith("/leads")) {
    if (!esp.leads) return badRequest(sendJson, response, "Списки лідів на цьому сервері не підключено.");
    const fail = (error) => {
      if (!(error instanceof LeadError)) throw error;
      sendJson(response, error.status, { success: false, error: error.message, code: error.code });
      return true;
    };
    if (method === "GET" && path === "/leads/lists") {
      const all = esp.leads.leads();
      const counts = new Map();
      for (const row of all) counts.set(row.listId, (counts.get(row.listId) || 0) + 1);
      sendJson(response, 200, {
        success: true,
        lists: esp.leads.lists().map((list) => ({ ...list, count: counts.get(list.id) || 0 })).sort((left, right) => left.name.localeCompare(right.name)),
        total: all.length,
        people: new Set(all.map((row) => row.email)).size,
        excluded: (await exclusions(await allEntries())).size,
        campaigns: (esp.campaigns?.list() || []).filter((row) => row.state !== "done").map((row) => ({ id: row.id, name: row.name, state: row.state })),
        // The CRM's folders, each with how many of its people have an address.
        ...(await crmFoldersFor(esp))
      });
      return true;
    }
    if (method === "GET" && path === "/leads" && url.searchParams.get("crm")) {
      if (!esp.crmLeads?.configured()) return badRequest(sendJson, response, "CRM не підключено — папок CRM не прочитати.");
      try {
        const page = await esp.crmLeads.page({ folderId: url.searchParams.get("crm"), q: url.searchParams.get("q") || "", offset: url.searchParams.get("offset") || 0, limit: url.searchParams.get("limit") || 50, provider: url.searchParams.get("provider") || "" });
        const entries = await allEntries();
        const rows = decorateLeads(page.rows, {
          enrollments: esp.campaigns?.enrollments() || [], campaigns: new Map((esp.campaigns?.list() || []).map((row) => [row.id, row.name])),
          excluded: await exclusions(entries)
        });
        // The verifier's word for the rows on this page (the CRM folder is too big to count it whole).
        const verification = { valid: 0, risky: 0, invalid: 0, unknown: 0, none: 0 };
        for (const row of rows) verification[row.tone] += 1;
        sendJson(response, 200, { success: true, ...page, rows, verification, verificationScope: "page" });
      } catch (error) {
        sendJson(response, error.status || 502, { success: false, error: error.status ? error.message : `CRM не відповіла: ${error.message}` });
      }
      return true;
    }
    // The folder split by mail provider: how many of each can still go into a campaign (02.11).
    if (method === "GET" && path === "/leads/providers") {
      if (!esp.crmLeads?.configured()) return badRequest(sendJson, response, "CRM не підключено — папок не прочитати.");
      try {
        const rows = decorateLeads(await leadsOfFolder(esp, String(url.searchParams.get("folder") || "")), {
          enrollments: esp.campaigns?.enrollments() || [], excluded: await exclusions(await allEntries())
        });
        // `groups` — the main providers and «Інші», for a campaign's quotas (02.11).
        sendJson(response, 200, { success: true, total: rows.length, providers: providerBreakdown(rows), groups: providerBreakdown(rows, { keyOf: groupKey }), verification: folderTones(rows) });
      } catch (error) {
        sendJson(response, error.status || 502, { success: false, error: error.status ? error.message : `CRM не відповіла: ${error.message}` });
      }
      return true;
    }
    if (method === "GET" && path === "/leads/crm/check") {
      if (!esp.folderCheck) return badRequest(sendJson, response, "Перевірку папок на цьому сервері не підключено.");
      sendJson(response, 200, { success: true, run: esp.folderCheck.status(String(url.searchParams.get("folder") || "")), deep: esp.folderCheck.deepAvailable(), providers: PROVIDER_LABEL });
      return true;
    }
    if (method === "GET" && path === "/leads") {
      const entries = await allEntries();
      const page = leadPage(esp.leads, {
        listId: String(url.searchParams.get("list") || ""), q: url.searchParams.get("q") || "",
        offset: url.searchParams.get("offset") || 0, limit: url.searchParams.get("limit") || 50,
        enrollments: esp.campaigns?.enrollments() || [], campaigns: new Map((esp.campaigns?.list() || []).map((row) => [row.id, row.name])),
        excluded: await exclusions(entries)
      });
      sendJson(response, 200, { success: true, ...page });
      return true;
    }
    if (method === "GET" && path === "/leads/card") {
      const email = String(url.searchParams.get("email") || "").trim().toLowerCase();
      const own = esp.leads.leads().filter((row) => row.email === email);
      // The same person in CRM folders — the page shows those as lists too.
      const fromCrm = esp.crmLeads?.configured() ? await esp.crmLeads.byEmail(email).catch(() => []) : [];
      const rows = [...own, ...fromCrm];
      const names = new Map([...esp.leads.lists().map((row) => [row.id, row.name]), ...fromCrm.map((row) => [row.id, row.source.replace(/^CRM: /, "CRM · ")])]);
      const campaignNames = new Map((esp.campaigns?.list() || []).map((row) => [row.id, row.name]));
      const enrolled = (esp.campaigns?.enrollments() || []).filter((row) => row.email === email);
      if (!rows.length && !enrolled.length) { sendJson(response, 404, { success: false, error: "Такого ліда немає." }); return true; }
      const lead = Object.assign({}, ...[...enrolled.map((row) => row.lead || {}), ...rows].map((row) => Object.fromEntries(Object.entries(row).filter(([, value]) => value))));
      const excluded = (await exclusions(await allEntries())).get(email) || null;
      sendJson(response, 200, {
        success: true, email, lead,
        lists: rows.map((row) => (row.crmId
          ? { id: `crm:${row.folderId}`, name: names.get(row.id) || "CRM", leadId: row.id, addedAt: row.addedAt, addedBy: "CRM" }
          : { id: row.listId, name: names.get(row.listId) || "", leadId: row.id, addedAt: row.addedAt, addedBy: row.addedBy })),
        campaigns: enrolled.map((row) => ({ id: row.campaignId, name: campaignNames.get(row.campaignId) || row.campaignId, status: row.status, step: row.step, sender: row.sender, reason: row.reason || null })),
        excluded
      });
      return true;
    }
    try {
      const body = (await readJson(request)) || {};
      if (method === "POST" && path === "/leads/lists") {
        const list = await esp.leads.createList(body.name, actor);
        sendJson(response, 201, { success: true, list });
        return true;
      }
      if (method === "POST" && path === "/leads/lists/rename") {
        sendJson(response, 200, { success: true, list: await esp.leads.renameList(String(body.id || ""), body.name) });
        return true;
      }
      if (method === "POST" && path === "/leads/lists/delete") {
        const result = await esp.leads.deleteList(String(body.id || ""));
        await logged("lead_list_deleted", { name: result.list.name, removed: result.removed });
        sendJson(response, 200, { success: true, removed: result.removed });
        return true;
      }
      if (method === "POST" && path === "/leads/add") {
        const result = await esp.leads.addFromText(String(body.listId || ""), body.text, actor);
        sendJson(response, 200, { success: true, ...result });
        return true;
      }
      if (method === "POST" && path === "/leads/update") {
        sendJson(response, 200, { success: true, lead: await esp.leads.updateLead(String(body.id || ""), body) });
        return true;
      }
      if (method === "POST" && path === "/leads/remove") {
        const ids = (Array.isArray(body.ids) ? body.ids : []).map(String);
        if (!ids.length) return badRequest(sendJson, response, "Кого прибрати?");
        sendJson(response, 200, { success: true, ...(await esp.leads.removeLeads(ids)) });
        return true;
      }
      // CRM folders (власник 16.10): people picked on a folder's page — or the
      // whole folder, or all a search finds there — into another CRM folder,
      // new or existing; and a folder's addresses checked in the background.
      if (method === "POST" && path === "/leads/crm/folder") {
        if (!esp.crmLeads?.configured()) return badRequest(sendJson, response, "CRM не підключено.");
        const fromFolderId = String(body.fromFolderId || "");
        const ids = body.all
          ? await esp.crmLeads.idsInFolder(fromFolderId, String(body.q || ""), String(body.provider || ""))
          : (Array.isArray(body.ids) ? body.ids : []).map(String).map((id) => id.replace(/^crm:/, ""));
        try {
          const result = await esp.crmLeads.addToFolder({ ids, folderId: String(body.folderId || ""), name: String(body.name || ""), fromFolderId });
          await logged("crm_folder_filled", { folderId: result.folder.id, added: result.added });
          sendJson(response, 200, { success: true, ...result });
        } catch (error) {
          sendJson(response, error.status || 502, { success: false, error: error.status ? error.message : `CRM не відповіла: ${error.message}` });
        }
        return true;
      }
      if (method === "POST" && path === "/leads/crm/check") {
        if (!esp.folderCheck) return badRequest(sendJson, response, "Перевірку папок на цьому сервері не підключено.");
        const folderId = String(body.folderId || "");
        if (!/^(c:)?[0-9a-f-]{36}$/i.test(folderId)) return badRequest(sendJson, response, "Такої папки CRM немає.");
        const run = body.stop ? esp.folderCheck.stop(folderId) : esp.folderCheck.start(folderId);
        if (!body.stop) await logged("crm_folder_check", { folderId, deep: run?.deep || false });
        sendJson(response, 200, { success: true, run, deep: esp.folderCheck.deepAvailable() });
        return true;
      }
      if (method === "POST" && path === "/leads/to-campaign") {
        const ids = new Set((Array.isArray(body.ids) ? body.ids : []).map(String));
        // CRM rows come as `crm:<contact id>` and are read fresh from the CRM.
        const crmIds = [...ids].filter((id) => id.startsWith("crm:")).map((id) => id.slice(4));
        const fromCrm = crmIds.length && esp.crmLeads?.configured() ? await esp.crmLeads.byIds(crmIds) : [];
        const picked = [...esp.leads.leads().filter((row) => ids.has(row.id)), ...fromCrm];
        if (!picked.length) return badRequest(sendJson, response, "Виберіть людей у списку.");
        // One row per address: the same person in two lists goes once.
        const unique = [...new Map(picked.map((row) => [row.email, row])).values()]
          .map(({ id, listId, addedAt, addedBy, crmId, folderId, linkedin, ...lead }) => lead);
        return enrolChecked(String(body.campaignId || ""), unique);
      }
      if (method === "POST" && path === "/leads/note") {
        const email = String(body.email || "").trim().toLowerCase();
        const text = String(body.text || "").trim().slice(0, 4000);
        if (!email || !text) return badRequest(sendJson, response, "Порожня нотатка.");
        let entry;
        try { entry = await recordAboutContact("contact.note", email, { text }, actor); }
        catch (error) { return badRequest(sendJson, response, error.message); }
        sendJson(response, 201, { success: true, entry });
        return true;
      }
    } catch (error) {
      return fail(error);
    }
  }

  // ── Прогрів пошт: the table, the log, «Старт» and «Пауза» ─────────────────
  // One mailbox day by day, for all time — the row's fold-out on «Прогрів пошт».
  if (method === "GET" && path === "/warmup/history") {
    const email = String(url.searchParams.get("email") || "").trim().toLowerCase();
    if (!email) return badRequest(sendJson, response, "Яка пошта?");
    sendJson(response, 200, { success: true, ...mailboxHistory(await allEntries(), email) });
    return true;
  }
  if (method === "GET" && path === "/warmup") {
    const entries = await allEntries();
    const { senders, domains } = await registry();
    const mode = warmupMode({ describe: esp.connector?.describe() || { mode: "stub" }, sequenceOn: Boolean(esp.sequenceOn) });
    sendJson(response, 200, {
      success: true, mode, halted: Boolean(esp.halted?.()),
      scopes: esp.connector?.describe().scopes || [],
      // A mailbox disconnected from the platform is not ours to warm any more,
      // and one taken off this page («Прибрати з прогріву») is listed apart.
      // Every connected mailbox is in the table (owner 15.10: «пошта має бути в
      // списку навіть якщо вона не прогрівається»); one taken off the warm-up
      // says so in its row and can be put back there.
      rows: warmupView(entries, { senders: senders.filter((sender) => !isDisconnected(sender)), domains })
        .map((row) => (removedFromWarmup(entries).has(row.email) ? { ...row, status: "removed", removed: true } : row)),
      removed: [],
      log: warmupLog(entries),
      plan: warmupPlan(entries), planBounds: PLAN_BOUNDS,
      tagCatalog: tagCatalog(senders),
      // Google refused the labels token: the owner has gmail.modify to add.
      rescueRefused: [...entries].reverse().find((entry) => entry.type === "warmup.rescue_refused")?.at || null,
      canChange: await can(profile, "limits.change")
    });
    return true;
  }

  if (method === "POST" && path === "/warmup/plan") {
    const { plan, error } = cleanPlan((await readJson(request)) || {});
    if (error) return badRequest(sendJson, response, error);
    await append({ type: "warmup.plan", actor, data: plan });
    await logged("warmup_plan", plan);
    sendJson(response, 200, { success: true, plan });
    return true;
  }

  // «Розсилка» / «Прогрів» (13.10): what a mailbox is for; warm-up-only ones never send cold mail.
  if (method === "POST" && path === "/warmup/role") {
    const body = (await readJson(request)) || {};
    try {
      await setSenderRole({ email: body.mailbox, role: body.role || null }, actor);
    } catch (error) {
      if (!error?.statusCode) throw error;
      sendJson(response, error.statusCode, { success: false, error: error.message });
      return true;
    }
    await logged("mailbox_role", { mailbox: String(body.mailbox || ""), role: body.role || null });
    sendJson(response, 200, { success: true });
    return true;
  }

  // «Холодних листів» (owner 03.11): a mailbox's cold limit per day, typed in the table.
  if (method === "POST" && path === "/warmup/cold-limit") {
    const body = (await readJson(request)) || {};
    try {
      await updateSender({ email: body.mailbox, coldLimit: body.limit }, actor);
    } catch (error) {
      if (!error?.statusCode) throw error;
      sendJson(response, error.statusCode, { success: false, error: error.message });
      return true;
    }
    await logged("mailbox_cold_limit", { mailbox: String(body.mailbox || ""), limit: Number(body.limit) });
    sendJson(response, 200, { success: true });
    return true;
  }

  // «Прибрати з прогріву» / «Повернути» (13.10): the mailbox stops warming and
  // leaves the table; coming back, it is paused until somebody presses «Старт».
  if (method === "POST" && (path === "/warmup/remove" || path === "/warmup/restore")) {
    const body = (await readJson(request)) || {};
    const email = String(body.mailbox || "").trim().toLowerCase();
    const { senders } = await registry();
    if (!senders.some((sender) => sender.email === email)) {
      sendJson(response, 404, { success: false, error: "Такої пошти немає в реєстрі відправників." });
      return true;
    }
    const entries = await allEntries();
    const removed = removedFromWarmup(entries).has(email);
    if (path === "/warmup/remove" && !removed) {
      const last = [...entries].reverse().find((entry) => /^warmup\.(started|paused)$/.test(entry.type) && entry.data?.mailbox === email);
      if (last?.type === "warmup.started") await append({ type: "warmup.paused", actor, data: { mailbox: email } });
      await append({ type: "warmup.removed", actor, data: { mailbox: email } });
      await logged("warmup_removed", { mailbox: email });
    }
    if (path === "/warmup/restore" && removed) {
      await append({ type: "warmup.restored", actor, data: { mailbox: email } });
      await logged("warmup_restored", { mailbox: email });
    }
    sendJson(response, 200, { success: true, mailbox: email });
    return true;
  }

  if (method === "POST" && (path === "/warmup/start" || path === "/warmup/pause")) {
    const body = (await readJson(request)) || {};
    const { senders, domains } = await registry();
    const entries = await allEntries();
    // «Запустити всі» never wakes a mailbox taken off the warm-up or disconnected.
    const hidden = removedFromWarmup(entries);
    const rows = warmupView(entries, { senders: senders.filter((sender) => !isDisconnected(sender) && !hidden.has(sender.email)), domains });
    // `mailboxes` — the ones the page shows under its tag filter («Запустити всі» starts those).
    const wanted = Array.isArray(body.mailboxes) ? body.mailboxes.map((email) => String(email).trim().toLowerCase())
      : body.all ? rows.map((row) => row.email) : [String(body.mailbox || "").trim().toLowerCase()];
    const starting = path === "/warmup/start";
    const changed = [];
    const refused = [];
    for (const email of wanted) {
      const row = rows.find((item) => item.email === email);
      if (!row) { refused.push({ mailbox: email, reason: "Такої пошти немає в реєстрі відправників." }); continue; }
      if (starting && row.blocked) { refused.push({ mailbox: email, reason: `Прогрів не почати: ${row.blocked}.` }); continue; }
      if ((starting && row.status === "running") || (!starting && row.status !== "running")) continue;
      await append({ type: starting ? "warmup.started" : "warmup.paused", actor, data: { mailbox: email } });
      changed.push(email);
    }
    if (changed.length) await logged(starting ? "warmup_started" : "warmup_paused", { mailboxes: changed });
    if (!body.all && !Array.isArray(body.mailboxes) && refused.length) { sendJson(response, 400, { success: false, error: refused[0].reason, refused }); return true; }
    sendJson(response, 200, { success: true, changed, refused });
    return true;
  }

  // ── ESP-UI 4: the Unibox — folders, pages, stars, read ─────────────────
  if (method === "GET" && (path === "/unibox" || path === "/unibox/thread")) {
    const entries = await allEntries();
    const leads = new Map((esp.campaigns?.enrollments() || []).map((row) => [row.email, row.lead || {}]));
    const campaigns = new Map((esp.campaigns?.list() || []).map((row) => [row.id, row.name]));
    if (path === "/unibox/thread") {
      const thread = uniboxThread(entries, String(url.searchParams.get("key") || ""), { leads, campaigns });
      if (!thread) { sendJson(response, 404, { success: false, error: "Такої розмови немає." }); return true; }
      await fillMissingTexts(thread, esp.connector);
      sendJson(response, 200, { success: true, thread, labels: REPLY_LABELS, liveSend: Boolean(esp.connector?.describe().liveSend), mode: esp.connector?.describe().mode || "stub", replyOnStub: Boolean(esp.sequenceOn) });
      return true;
    }
    const params = Object.fromEntries(["folder", "label", "campaign", "sender", "q", "offset", "limit"].map((name) => [name, url.searchParams.get(name) || ""]));
    const list = uniboxList(entries, { ...params, sender: params.sender.toLowerCase(), leads, campaigns });
    sendJson(response, 200, {
      success: true, ...list, folders: UNIBOX_FOLDERS, labels: REPLY_LABELS,
      problems: uniboxProblems({ mode: esp.connector?.describe().mode || "stub", polling: Boolean(esp.sequenceOn) })
    });
    return true;
  }

  if (method === "POST" && (path === "/unibox/star" || path === "/unibox/read")) {
    const body = await readJson(request);
    const keys = [...new Set((Array.isArray(body?.keys) ? body.keys : [body?.key]).map((key) => String(key || "")).filter(Boolean))].slice(0, 100);
    if (!keys.length) return badRequest(sendJson, response, "Яка розмова?");
    const known = new Set(conversations(await allEntries(), { all: true }).map((row) => row.key));
    const real = keys.filter((key) => known.has(key));
    if (!real.length) { sendJson(response, 404, { success: false, error: "Такої розмови немає." }); return true; }
    for (const key of real) {
      await append(path === "/unibox/star"
        // `contact` too: the key carries the person's address, and ESP 17's
        // erasure finds a person's lines by it.
        ? { type: "conversation.starred", actor, contact: key.split("|")[1], data: { key, on: body?.on !== false } }
        : { type: "conversation.read", actor, contact: key.split("|")[1], data: { key } });
    }
    sendJson(response, 200, { success: true, keys: real });
    return true;
  }

  /**
   * ESP 17: a person asks what we hold about them — where the address came
   * from, every letter as sent, what came back — and may ask to be forgotten.
   */
  if (method === "GET" && path === "/people/export") {
    const email = url.searchParams.get("email") || "";
    const entries = await allEntries();
    const report = exportPerson(email, { entries, enrollments: esp.campaigns?.enrollments() || [], campaigns: esp.campaigns?.list() || [], exclusions: await exclusions(entries) });
    sendJson(response, 200, { success: true, person: report });
    return true;
  }

  if (method === "POST" && path === "/people/erase") {
    const body = await readJson(request);
    const email = String(body?.email || "").trim().toLowerCase();
    // Irreversible: the address typed a second time, the same.
    if (!email || email !== String(body?.confirm || "").trim().toLowerCase()) return badRequest(sendJson, response, "Для видалення введіть адресу ще раз — так само.");
    const result = await erasePerson(email, { campaigns: esp.campaigns, leads: esp.leads, actor, note: String(body?.note || "") });
    await logged("person_erased", { journalLines: result.journalLines, campaignRows: result.campaignRows });
    sendJson(response, 200, { success: true, erased: result });
    return true;
  }

  if (method === "POST" && path === "/conversations/label") {
    const body = await readJson(request);
    if (!body?.gmailId || !REPLY_LABELS[body.label]) return badRequest(sendJson, response, `Мітка — одна з: ${Object.keys(REPLY_LABELS).join(", ")}.`);
    // A correction is its own entry: the rule's first label stays on record.
    await append({ type: "reply.labelled", actor, data: { gmailId: String(body.gmailId), label: body.label } });
    sendJson(response, 200, { success: true });
    return true;
  }

  /**
   * A quick reply from the conversation's own sender, in its thread. Through
   * the gate like every letter — so until ESP 11 it is refused, and says so.
   */
  if (method === "POST" && path === "/conversations/reply") {
    const body = await readJson(request);
    if (!body?.key || !body.text) return badRequest(sendJson, response, "Яка розмова і що відповісти?");
    // On the stub nothing reaches anybody: journalling "sent" for it would put
    // a letter in the timeline that never left. Only the acceptance cycle
    // (ESP 11, ESP_SEQUENCE=on) answers through the stub on purpose.
    // The stub everywhere, or for this conversation's mailbox (signed in through Google or not).
    const stubFor = (sender) => (esp.connector?.providerOf ? esp.connector.providerOf(sender) : esp.connector?.kind) === "stub";
    if (esp.connector?.kind === "stub" && !esp.sequenceOn) {
      sendJson(response, 409, { success: false, code: "not_connected", error: "Пошту ще не підключено (працює заглушка) — відповідь нікуди б не пішла, тож її не надіслано й не записано." });
      return true;
    }
    const conversation = conversations(await allEntries()).find((row) => row.key === String(body.key));
    if (!conversation) {
      sendJson(response, 404, { success: false, error: "Такої розмови немає." });
      return true;
    }
    // Сторінка каже, кому людина пише; не збіглося з розмовою — лист не йде нікому.
    if (body.contact && String(body.contact).trim().toLowerCase() !== conversation.contact) {
      sendJson(response, 409, { success: false, code: "other_contact", error: "На екрані інша людина, ніж у цій розмові. Лист не пішов: відкрийте розмову ще раз." });
      return true;
    }
    if (stubFor(conversation.sender) && !esp.sequenceOn) {
      sendJson(response, 409, { success: false, code: "not_connected", error: `Пошту ${conversation.sender} не підключено (працює заглушка) — відповідь нікуди б не пішла, тож її не надіслано й не записано.` });
      return true;
    }
    const enrolled = (esp.campaigns?.enrollments() || []).filter((row) => row.email === conversation.contact);
    const row = enrolled.find((one) => one.campaignId === conversation.campaignId) || enrolled[0];
    const lead = row?.lead || {};
    let letter;
    try {
      // ab0fdf9c: an answer in a Stelemind conversation is signed Stelemind.
      letter = quickReply(conversation, body.text, await signatureFor(esp, row ? esp.campaigns.find(row.campaignId) : null, conversation.sender), { lead });
    } catch (error) {
      if (!(error instanceof ReplyError) && !(error instanceof LetterError)) throw error;
      sendJson(response, 400, { success: false, error: error.message, code: error.code });
      return true;
    }
    // Стоп у CRM (таск 37e029cb). Призначений дзвінок живій розмові не заважає: його тут і підтверджують.
    const stop = esp.filters?.crmStop ? await esp.filters.crmStop({ email: conversation.contact }) : null;
    if (stop && stop.reason !== "crm_booked_call") {
      sendJson(response, 409, { success: false, code: stop.reason, error: `Лист не пішов: ${stop.detail}` });
      return true;
    }
    let sending;
    try {
      sending = await recordSending({ from: conversation.sender, to: conversation.contact, subject: letter.subject, text: letter.text, headers: { "Message-ID": letter.messageId, "In-Reply-To": conversation.messages.map((message) => message.messageId).filter(Boolean).at(-1) }, campaignId: conversation.campaignId, step: null }, actor);
    } catch (error) {
      sendJson(response, 409, { success: false, error: error.message, code: "sender_unavailable" });
      return true;
    }
    try {
      const sent = await esp.gate.send(conversation.sender, letter.raw, { threadId: conversation.threadId });
      await recordSent(sending, { messageId: sent.id, threadId: sent.threadId }, actor);
      logged("esp.reply.sent", { sender: conversation.sender, contact: conversation.contact });
      sendJson(response, 200, { success: true, sent: true, stub: Boolean(sent.stub) });
    } catch (error) {
      await recordFailed(sending, { error: error.message }, actor);
      sendJson(response, 409, { success: false, error: error.message, code: error.code || "send_failed" });
    }
    return true;
  }

  // 04.11: «перепровір і ті адреси в яких не впевнений прибери з кампаній».
  if (path === "/campaigns/recheck" && (method === "GET" || method === "POST")) {
    if (!esp.recheck) return badRequest(sendJson, response, "Перевірку адрес на цьому сервері не підключено.");
    const body = method === "POST" ? (await readJson(request)) || {} : null;
    const run = method === "POST" ? esp.recheck.start({ verdicts: body.verdicts || null }) : esp.recheck.status();
    if (method === "POST") logged("esp.campaign.recheck", { total: run.total });
    sendJson(response, 200, { success: true, run });
    return true;
  }

  if (method === "POST" && path === "/campaigns/people/resume") {
    const body = await readJson(request);
    if (!body) return badRequest(sendJson, response, "Некоректне тіло JSON");
    if (body.reason) {
      try {
        const resumed = await esp.campaigns.resumeStopped(String(body.reason));
        logged("esp.campaign.people.resumed", { reason: body.reason, count: resumed });
        sendJson(response, 200, { success: true, resumed });
      } catch (error) {
        if (!(error instanceof CampaignError)) throw error;
        sendJson(response, error.status, { success: false, error: error.message, code: error.code });
      }
      return true;
    }
    try {
      const person = await esp.campaigns.resumePerson(String(body.id || ""), String(body.email || ""));
      logged("esp.campaign.person.resumed", { campaignId: body.id, email: person.email });
      sendJson(response, 200, { success: true, person });
    } catch (error) {
      if (!(error instanceof CampaignError)) throw error;
      sendJson(response, error.status, { success: false, error: error.message, code: error.code });
    }
    return true;
  }

  // ── ESP 8: the automatic pauses and the alarms ─────────────────────────
  if (method === "GET" && path === "/alerts") {
    const weekAgo = Date.now() - 7 * 86_400_000;
    // A pause somebody already lifted is not news (03.11: «tomas на паузі» stayed up after it was resumed).
    const { senders, domains } = await registry();
    const senderStatus = new Map(senders.map((row) => [row.email, row.status]));
    const domainStatus = new Map(domains.map((row) => [row.domain, row.status]));
    const campaignState = new Map((esp.campaigns?.list() || []).map((row) => [row.id, row.state]));
    const stillTrue = (data) => data.kind === "pause_sender" ? senderStatus.get(data.email) === "paused"
      : data.kind === "pause_domain" ? domainStatus.get(data.domain) === "paused"
        : data.kind === "pause_campaign" ? campaignState.get(data.campaignId) === "paused" : true;
    const alerts = (await allEntries()).filter((entry) => entry.type === "esp.alert" && entry.data?.kind !== "ramp_held" && new Date(entry.at).getTime() >= weekAgo && stillTrue(entry.data || {}))
      .reverse().map((entry) => ({ at: entry.at, ...entry.data }));
    sendJson(response, 200, { success: true, alerts, telegram: Boolean(esp.alertsTelegram) });
    return true;
  }

  if (method === "POST" && path === "/alerts/check") {
    const raised = await esp.checkAlerts();
    if (raised.length) logged("esp.alerts.checked", { raised: raised.map((row) => row.key) });
    sendJson(response, 200, { success: true, raised });
    return true;
  }

  // ── ESP 7: what came into the sending mailboxes ───────────────────────
  if (method === "GET" && path === "/inbox") {
    const kinds = new Set(["message.replied", "message.autoreplied", "message.bounced", "contact.unsubscribed", "sender.alert"]);
    const events = (await allEntries()).filter((entry) => kinds.has(entry.type)).slice(-100).reverse().map((entry) => ({
      at: entry.at, type: entry.type, contact: entry.contact || entry.data?.contact || null,
      sender: entry.data?.sender || entry.data?.email || null, code: entry.data?.code || null, via: entry.data?.via || null,
      returnDate: entry.data?.returnDate || null, subject: entry.data?.subject || null,
      text: entry.data?.text ? String(entry.data.text).slice(0, 300) : null, campaignId: entry.data?.campaignId || null
    }));
    sendJson(response, 200, { success: true, events, polling: Boolean(esp.sequenceOn) });
    return true;
  }

  if (method === "POST" && path === "/inbox/poll") {
    const summary = await esp.pollInbox();
    sendJson(response, 200, { success: true, ...summary });
    return true;
  }

  // ── ESP 13: the ramp, reviewed on a clean week ─────────────────────────
  if (method === "GET" && path === "/ramp") {
    const now = new Date();
    const [{ senders }, entries] = await Promise.all([registry(), allEntries()]);
    sendJson(response, 200, { success: true, reviews: senders.filter((sender) => sender.effectiveStatus === "active").map((sender) => reviewRamp(sender, entries, { now })) });
    return true;
  }

  if (method === "POST" && path === "/ramp/review") {
    const [{ senders }, entries] = await Promise.all([registry(), allEntries()]);
    const results = await applyRampReviews({ senders, entries, updateSender, append, actor });
    if (results.length) logged("esp.ramp.reviewed", { results: results.map((row) => ({ email: row.email, action: row.action, stage: row.stage, reasons: row.reasons })) });
    sendJson(response, 200, { success: true, results });
    return true;
  }

  // ── ESP 4: what each sender and domain has sent today, against its limit ─
  if (method === "GET" && path === "/limits") {
    const now = new Date();
    const [{ senders, domains }, entries] = await Promise.all([registry(), allEntries()]);
    const ledger = sendLedger(entries, { now });
    sendJson(response, 200, {
      success: true,
      day: ledger.today,
      window: { ...WINDOW, days: "Пн-Пт", zone: "кампанії, без поясу Europe/Berlin" },
      gapMinutes: GAP_MINUTES,
      domainLimit: DOMAIN_DAILY_LIMIT,
      senders: senders.map((sender) => {
        const row = ledger.senders.get(sender.email) || { today: 0, cold: 0, warmup: 0, lastAt: null };
        return {
          email: sender.email, domain: sender.domain, status: sender.effectiveStatus, rampStage: sender.rampStage,
          // Today's count is cold letters against the cold limit; the warm-up's are apart (14.10).
          limit: coldAllowance(sender), coldLimit: senderDailyLimit(sender), today: row.cold ?? row.today, warmupToday: row.warmup || 0, lastAt: row.lastAt ? row.lastAt.toISOString() : null,
          tags: sender.tags || [], role: sender.role || null
        };
      }),
      tagCatalog: tagCatalog(senders),
      domains: domains.map((domain) => ({ domain: domain.domain, status: domain.status, today: ledger.domains.get(domain.domain) || 0, limit: DOMAIN_DAILY_LIMIT }))
    });
    return true;
  }

  // ── ESP 2: templates, the signature, and a preview of the letter ────────
  if (method === "GET" && path === "/templates") {
    sendJson(response, 200, {
      success: true,
      templates: esp.templates.list(),
      variables: Object.entries(TEMPLATE_VARIABLES).map(([name, label]) => ({ name, label })),
      signature: { ...DEFAULT_SIGNATURE, ...(esp.signature.read() || {}) }
    });
    return true;
  }

  if ((method === "POST" || method === "PATCH") && path === "/templates") {
    const body = await readJson(request);
    if (!body) return badRequest(sendJson, response, "Некоректне тіло JSON");
    try {
      const saved = method === "POST" ? await esp.templates.create(body) : await esp.templates.update(String(body.id || ""), body);
      if (!saved) {
        sendJson(response, 404, { success: false, error: "Такого шаблону немає." });
        return true;
      }
      await logged(method === "POST" ? "template_created" : "template_updated", { id: saved.template?.id ?? saved.id ?? body.id ?? null, name: saved.template?.name ?? body.name ?? null });
      // `removed` is what the cleaning took out — the screen says it, so
      // nobody wonders where their bold went.
      sendJson(response, method === "POST" ? 201 : 200, { success: true, ...saved, templates: esp.templates.list() });
    } catch (error) {
      if (!(error instanceof TemplateError)) throw error;
      sendJson(response, 400, { success: false, error: error.message, code: error.code });
    }
    return true;
  }

  if (method === "DELETE" && path === "/templates") {
    const removed = await esp.templates.remove(String(url.searchParams.get("id") || ""));
    if (removed) await logged("template_removed", { id: String(url.searchParams.get("id") || "") });
    sendJson(response, removed ? 200 : 404, { success: removed, templates: esp.templates.list(), ...(removed ? {} : { error: "Такого шаблону немає." }) });
    return true;
  }

  if (method === "PUT" && path === "/signature") {
    const body = await readJson(request);
    if (!body) return badRequest(sendJson, response, "Некоректне тіло JSON");
    const signature = prepareSignature(body);
    await esp.signature.write(signature);
    await logged("signature_changed", { fields: Object.keys(signature) });
    sendJson(response, 200, { success: true, signature });
    return true;
  }

  /**
   * The letter one lead would get from one mailbox, built exactly as it would
   * be sent and checked the same way — but not sent. A template that cannot
   * be sent to this lead says why.
   */
  if (method === "POST" && path === "/preview") {
    const body = await readJson(request);
    if (!body) return badRequest(sendJson, response, "Некоректне тіло JSON");
    try {
      const template = body.templateId ? esp.templates.get(String(body.templateId)) : prepareTemplate({ subject: body.subject, body: body.body });
      if (!template) {
        sendJson(response, 404, { success: false, error: "Такого шаблону немає." });
        return true;
      }
      const lead = { email: "lead@example.com", ...(body.lead || {}) };
      const mailbox = String(body.mailbox || "sender@example.com");
      // ab0fdf9c: a campaign's preview is signed the way its letters will be.
      const campaign = body.campaignId ? esp.campaigns.find(String(body.campaignId)) : null;
      const sender = { ...await signatureFor(esp, campaign, mailbox), ...(body.sender || {}), email: mailbox };
      // Built exactly as a first letter of a sequence is (esp/compose.mjs),
      // with its unsubscribe headers — and not sent.
      const letter = composeLetter({ template, sender, lead, unsubscribe: esp.unsubscribe });
      if (!letter.ok) {
        sendJson(response, 200, { success: true, ok: false, reason: letter.reason, variables: letter.variables, draft: letter.draft || null, error: letter.message });
        return true;
      }
      assertPlainLetter(letter.raw);
      const head = letter.raw.slice(0, letter.raw.indexOf("\r\n\r\n")).replace(/\r\n /g, " ").split("\r\n");
      const header = (name) => (head.find((line) => line.toLowerCase().startsWith(`${name.toLowerCase()}:`)) || "").slice(name.length + 1).trim();
      sendJson(response, 200, {
        success: true,
        ok: true,
        subject: letter.subject,
        text: letter.text,
        headers: head.map((line) => line.split(":")[0]),
        // ESP 12: which sentence variants this person gets, and whether the
        // EU/UK notice is under the signature (and which version).
        variantIds: letter.variantIds,
        listUnsubscribe: header("List-Unsubscribe"),
        listUnsubscribePost: header("List-Unsubscribe-Post"),
        contentType: "text/plain; charset=UTF-8",
        bytes: Buffer.byteLength(letter.raw)
      });
    } catch (error) {
      if (!(error instanceof TemplateError) && !(error instanceof LetterError)) throw error;
      sendJson(response, 200, { success: true, ok: false, reason: error.code, error: error.message });
    }
    return true;
  }

  /**
   * ESP-UI 3: the letter in the editor, to the person's own mailbox, through
   * the same gate every letter goes through — «Стоп усе», a paused mailbox,
   * plain text. Until real sending is switched on (ESP_LIVE_SEND, after the
   * ESP 11 acceptance) nothing leaves, and the answer says so.
   */
  if (method === "POST" && path === "/test-send") {
    const body = await readJson(request);
    if (!body) return badRequest(sendJson, response, "Некоректне тіло JSON");
    const to = contactKey(profile?.email);
    if (!to) return badRequest(sendJson, response, "У вашого акаунта немає адреси пошти — тест нікуди надіслати.");
    if (!esp.connector?.liveSend) {
      sendJson(response, 409, { success: false, code: "sending_locked", error: "Справжню відправку ще не ввімкнено (ESP_LIVE_SEND, після приймання ESP 11) — тест на вашу пошту піде, щойно її ввімкнуть." });
      return true;
    }
    const mailbox = contactKey(body.mailbox);
    const allowed = mailbox ? await canSend(mailbox) : { ok: false, reason: "Оберіть пошту, з якої піде тест." };
    if (!allowed.ok) {
      sendJson(response, 409, { success: false, code: "sender_unavailable", error: allowed.reason });
      return true;
    }
    try {
      const template = prepareTemplate({ subject: body.subject, body: body.body });
      const sender = { ...await signatureFor(esp, body.campaignId ? esp.campaigns?.find(String(body.campaignId)) : null, mailbox), email: mailbox };
      const letter = composeLetter({ template, sender, lead: { ...(body.lead || {}), email: to }, unsubscribe: esp.unsubscribe });
      if (!letter.ok) {
        sendJson(response, 200, { success: true, ok: false, reason: letter.reason, error: letter.message });
        return true;
      }
      const sent = await esp.gate.send(mailbox, letter.raw);
      await logged("test_letter_sent", { mailbox, to, messageId: String(sent?.id || "") });
      sendJson(response, 200, { success: true, ok: true, to, mailbox });
    } catch (error) {
      if (!(error instanceof TemplateError) && !(error instanceof LetterError) && !(error instanceof MailboxError) && !error?.code) throw error;
      sendJson(response, 409, { success: false, code: error.code || "refused", error: error.message });
    }
    return true;
  }

  /**
   * Головна (12.10, власник: «з емейлом те саме»): the letter the seller just
   * read and edited, to this one lead, from one of our mailboxes — through
   * everything a campaign letter goes through: the pre-send checks (ESP 6),
   * the sender's and domain's limits and the recipient's working hours (ESP 4),
   * the gate («Стоп усе», paused mailbox, plain text) and the journal. Until
   * real sending is switched on (ESP_LIVE_SEND, after ESP 11) nothing leaves.
   */
  if (method === "POST" && path === "/send-one") {
    const body = await readJson(request);
    if (!body) return badRequest(sendJson, response, "Некоректне тіло JSON");
    if (!esp.connector?.liveSend) {
      sendJson(response, 409, { success: false, code: "sending_locked", error: "Справжню відправку ще не ввімкнено (ESP_LIVE_SEND, після приймання ESP 11) — лист піде, щойно її ввімкнуть." });
      return true;
    }
    const lead = { ...(body.lead || {}), email: contactKey(body.lead?.email) };
    if (!lead.email) return badRequest(sendJson, response, "У людини немає адреси пошти.");
    const mailbox = contactKey(body.mailbox);
    const allowed = mailbox ? await canSend(mailbox) : { ok: false, reason: "Оберіть пошту, з якої піде лист." };
    if (!allowed.ok) {
      sendJson(response, 409, { success: false, code: "sender_unavailable", error: allowed.reason });
      return true;
    }
    const entries = await allEntries();
    const filters = esp.filters || defaultFilters();
    const verdict = await filters.check(lead, await filters.context(entries, new Date()));
    if (!verdict.ok) {
      sendJson(response, 409, { success: false, code: verdict.reason, error: `Не піде: ${SKIP_REASON_LABEL[verdict.reason] || verdict.reason}${verdict.detail ? ` — ${verdict.detail}` : ""}.` });
      return true;
    }
    const now = new Date();
    const decision = sendDecision({ sender: allowed.sender, recipient: lead, ledger: sendLedger(entries, { now }), now });
    if (!decision.ok) {
      sendJson(response, 409, { success: false, code: decision.reason, error: decision.message, retryAt: decision.retryAt });
      return true;
    }
    try {
      const template = prepareTemplate({ subject: body.subject, body: body.body });
      const sender = { ...await signatureFor(esp, body.campaignId ? esp.campaigns?.find(String(body.campaignId)) : null, mailbox), email: mailbox };
      const letter = composeLetter({ template, sender, lead, unsubscribe: esp.unsubscribe });
      if (!letter.ok) {
        sendJson(response, 409, { success: false, code: letter.reason, error: letter.message });
        return true;
      }
      const sending = await recordSending({ from: mailbox, to: lead.email, subject: letter.subject, text: letter.text, variantIds: letter.variantIds }, actor);
      try {
        const sent = await esp.gate.send(mailbox, letter.raw);
        await recordSent(sending, { messageId: sent.id, threadId: sent.threadId }, actor);
      } catch (error) {
        await recordFailed(sending, { error: error.message }, actor);
        throw error;
      }
      await logged("one_letter_sent", { mailbox, to: lead.email });
      sendJson(response, 200, { success: true, ok: true, to: lead.email, mailbox });
    } catch (error) {
      if (!(error instanceof TemplateError) && !(error instanceof LetterError) && !(error instanceof MailboxError) && !error?.code) throw error;
      sendJson(response, 409, { success: false, code: error.code || "refused", error: error.message });
    }
    return true;
  }

  if (method === "POST" && path === "/mailboxes/check") {
    const body = await readJson(request);
    if (!body) {
      sendJson(response, 400, { success: false, error: "Некоректне тіло JSON" });
      return true;
    }
    try {
      const result = await esp.connector.checkMailbox(body.mailbox);
      sendJson(response, 200, { success: true, ...result });
    } catch (error) {
      if (!(error instanceof MailboxError)) throw error;
      // 200 with `ok: false`: a mailbox Google will not hand over is an answer
      // to the question asked, not a failure of the request.
      sendJson(response, 200, { success: true, ok: false, mailbox: String(body.mailbox ?? ""), code: error.code, error: error.message, detail: error.detail });
    }
    return true;
  }

  return false;
}

function badRequest(sendJson, response, error) {
  sendJson(response, 400, { success: false, error });
  return true;
}

/**
 * A campaign as the list shows it: how many people, where they are, and what
 * the journal says came of it. No opens, no clicks — nothing here tracks them.
 */
// Auto-replies and bounces were journalled without their words until 05.11 («де
// текст цієї автовідповіді?»): such a letter's text is read from Gmail when its
// conversation is opened, once per process. A letter Gmail no longer has stays
// without words — the conversation still opens.
const fetchedTexts = new Map();
async function fillMissingTexts(thread, connector) {
  for (const message of thread.messages) {
    if (message.direction !== "in" || message.text || !message.gmailId || !connector?.messageRaw) continue;
    if (!fetchedTexts.has(message.gmailId)) {
      const raw = await connector.messageRaw(thread.sender, message.gmailId).catch(() => null);
      fetchedTexts.set(message.gmailId, raw ? classifyInbound(raw, { mailbox: thread.sender }).text || "" : "");
    }
    message.text = fetchedTexts.get(message.gmailId) || null;
  }
}

function campaignSummary(campaign, enrollments, entries) {
  const people = new Map(enrollments.map((row) => [row.email, row]));
  const counts = { sent: 0, replied: 0, bounced: 0, unsubscribed: 0 };
  // «Відповіді» are everything that came back as an answer — people's and automatic
  // alike; the hover tells relevant from auto-replies (owner 03.11: «це теж відповідь
  // і при наведені має показувати кількість релевантних і кількість автовідповідей»).
  const replyKinds = { positive: 0, neutral: 0, negative: 0, referral: 0, unlabelled: 0, auto: 0 };
  // Per sender too (task 5283abdd: a campaign row opens into its senders). A
  // reply, bounce or unsubscribe belongs to the mailbox it came back to — or,
  // when the event does not say, the one that last wrote to that person here.
  const bySender = new Map((campaign.senders || []).map((email) => [String(email).toLowerCase(), { sent: 0, replied: 0, bounced: 0, unsubscribed: 0 }]));
  const writer = new Map();
  const sender = (email) => {
    const key = String(email || "").toLowerCase();
    if (!key) return null;
    if (!bySender.has(key)) bySender.set(key, { sent: 0, replied: 0, bounced: 0, unsubscribed: 0 });
    return bySender.get(key);
  };
  // Who has had which letter (owner 05.11: «при наведені я хочу бачити детальну
  // інформацію скільки перших листів скільки других і тд») — people, once each.
  const reached = (campaign.steps || []).map(() => new Set());
  for (const entry of entries) {
    if (entry.type === "message.sent" && entry.data?.campaignId === campaign.id) {
      counts.sent += 1;
      const step = Number(entry.data?.step);
      if (entry.contact && Number.isInteger(step) && step >= 0) (reached[step] ||= new Set()).add(entry.contact);
      const from = entry.data?.from;
      const row = sender(from);
      if (row) row.sent += 1;
      if (entry.contact && from) writer.set(entry.contact, from);
    }
    const row = entry.contact ? people.get(entry.contact) : null;
    if (!row || new Date(entry.at) < new Date(row.enrolledAt)) continue;
    const automatic = entry.type === "message.autoreplied" || (entry.type === "message.replied" && isAutoAck({ kind: "replied", text: entry.data?.text }, entry.contact));
    const key = entry.type === "message.replied" || automatic ? "replied" : entry.type === "message.bounced" ? "bounced" : entry.type === "contact.unsubscribed" ? "unsubscribed" : null;
    if (!key) continue;
    // A 4.x.x is a delay the server retries, not a bounce (06.11: «чому вони
    // продовжують рости» — nine 4.4.1 notices in a morning, two per person).
    if (key === "bounced" && !/^5\./.test(String(entry.data?.code || ""))) continue;
    if (automatic) replyKinds.auto += 1;
    else if (key === "replied") replyKinds[Object.hasOwn(replyKinds, entry.data?.label) && entry.data.label !== "auto" ? entry.data.label : "unlabelled"] += 1;
    counts[key] += 1;
    const owner = sender(entry.data?.sender || writer.get(entry.contact) || row.sender);
    if (owner) owner[key] += 1;
  }
  const byStatus = {};
  for (const row of enrollments) byStatus[row.status] = (byStatus[row.status] || 0) + 1;
  const waiting = enrollments.filter((row) => !row.lastSent && !row.step && ["active", "paused", "uncertain"].includes(row.status)).length;
  const byStep = [...reached].map((set) => set?.size || 0);
  return { ...campaign, people: enrollments.length, byStatus, byStep, waiting, ...counts, replyKinds, bySender: [...bySender.entries()].map(([email, stats]) => ({ email, ...stats })) };
}

/** A report as a file to save. */
function sendCsv(response, filename, body) {
  response.writeHead(200, { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${filename}"`, "Cache-Control": "no-store" });
  response.end(`\uFEFF${body}`);
}
