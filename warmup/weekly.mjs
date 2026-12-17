import { anty, today } from "./db.mjs";
import { returnCap } from "./strategy.mjs";

export const WEEKLY_CONNECT_LIMIT = 60;

/** Seven UTC dates including today; restarting a run does not reset the account. */
export function connectWeek(todayIso = today()) {
  const end = new Date(`${todayIso}T00:00:00.000Z`);
  const start = new Date(end);
  start.setUTCDate(start.getUTCDate() - 6);
  end.setUTCDate(end.getUTCDate() + 1);
  return { start: start.toISOString().slice(0, 10), end: end.toISOString().slice(0, 10) };
}

export function weeklyAllowance(done = 0, todayIso = today()) {
  return { limit: WEEKLY_CONNECT_LIMIT, done, remaining: Math.max(0, WEEKLY_CONNECT_LIMIT - done), ...connectWeek(todayIso) };
}

/** Page reads: PostgREST can truncate a week's counters without an error. */
export async function weeklyConnectCounts(accountIds, todayIso = today()) {
  const ids = [...new Set(accountIds)];
  const counts = new Map(ids.map((id) => [id, 0]));
  const { start, end } = connectWeek(todayIso);
  const pageSize = 500;
  for (let batch = 0; batch < ids.length; batch += 100) {
    const wanted = ids.slice(batch, batch + 100);
    for (let offset = 0; ; offset += pageSize) {
      const rows = await anty.from("wl_day_actions").select("id,account_id,on_date,kind,done")
        .in("account_id", wanted).eq("kind", "connect").gte("on_date", start).lt("on_date", end)
        .order("id").limit(pageSize).offset(offset).rows();
      for (const row of rows) {
        if (counts.has(row.account_id) && row.kind === "connect" && row.on_date >= start && row.on_date < end) {
          counts.set(row.account_id, counts.get(row.account_id) + Math.max(0, Number(row.done) || 0));
        }
      }
      if (rows.length < pageSize) break;
    }
    // A real send reported outside its allowance is still a weekly send, and
    // so is one the agent found already out — `already_pending`, sent by hand
    // on LinkedIn or by a run that died before reporting; neither spent a day
    // counter (таск d6454259: стеля рахує й запити, надіслані поза системою).
    // Normal events already have a day counter and must not be counted twice.
    for (let offset = 0; ; offset += pageSize) {
      const rows = await anty.from("wl_events").select("id,account_id,type,meta,created_at")
        .in("account_id", wanted).eq("type", "invite.sent")
        .gte("created_at", `${start}T00:00:00.000Z`).lt("created_at", `${end}T00:00:00.000Z`)
        .order("id").limit(pageSize).offset(offset).rows();
      for (const row of rows) {
        const date = row.created_at?.slice(0, 10);
        if (counts.has(row.account_id) && row.type === "invite.sent" && date >= start && date < end
          && (row.meta?.overQuota || row.meta?.duringPause || row.meta?.outcome === "already_pending")) counts.set(row.account_id, counts.get(row.account_id) + 1);
      }
      if (rows.length < pageSize) break;
    }
  }
  return counts;
}

export async function weeklyConnectAllowance(accountId, todayIso = today()) {
  const [counts, ends] = await Promise.all([weeklyConnectCounts([accountId], todayIso), lastPauseEnds([accountId], todayIso)]);
  // `pausedUntil` rides along so every single-account ceiling climbs back the same way.
  return { ...weeklyAllowance(counts.get(accountId) ?? 0, todayIso), pausedUntil: ends.get(accountId) ?? null };
}

/**
 * Each account's latest LinkedIn warning in the last year: when it came
 * (`at`) and the last date of the pause it caused (`until`). Pauses extend, so
 * the latest `until` is kept, not the latest event's.
 */
export async function lastWarnings(accountIds, todayIso = today()) {
  const ids = [...new Set(accountIds)];
  const found = new Map();
  if (!ids.length) return found;
  const since = new Date(`${todayIso}T00:00:00.000Z`);
  since.setUTCDate(since.getUTCDate() - 365);
  for (let batch = 0; batch < ids.length; batch += 100) {
    const rows = await anty.from("wl_events").select("account_id,meta,created_at")
      .in("account_id", ids.slice(batch, batch + 100)).eq("type", "run.warning")
      .gte("created_at", since.toISOString()).rows();
    for (const row of rows) {
      const seen = found.get(row.account_id) || { at: null, until: null };
      const until = typeof row.meta?.until === "string" ? row.meta.until : null;
      found.set(row.account_id, {
        at: !seen.at || String(row.created_at) > seen.at ? String(row.created_at) : seen.at,
        until: until && until > (seen.until ?? "") ? until : seen.until
      });
    }
  }
  return found;
}

/** The last date of each account's latest warning pause, for the climb back (`returnCap`). */
export async function lastPauseEnds(accountIds, todayIso = today()) {
  const ends = new Map();
  for (const [id, warning] of await lastWarnings(accountIds, todayIso)) if (warning.until) ends.set(id, warning.until);
  return ends;
}

/**
 * Today's total ceiling: the day's quota, held down while the account climbs
 * back after a warning pause, and what remains of the weekly allowance.
 */
export function connectCeiling(dailyQuota, todayDone, weekDone, pausedUntil = null, todayIso = today()) {
  return Math.min(returnCap(dailyQuota, pausedUntil, todayIso), todayDone + Math.max(0, WEEKLY_CONNECT_LIMIT - weekDone));
}

/**
 * How an account is doing with its requests, for its row on the accounts
 * screen: of the requests that went out, how many were accepted, how many
 * still hang, and when LinkedIn last warned it.
 * `accepted` and `connected` (accepted, then wrote back) are both accepted.
 */
export const SENT_STATUSES = ["pending", "accepted", "connected", "declined", "withdrawn"];

export function requestHealth(statuses = [], warning = null) {
  let sent = 0, accepted = 0, pending = 0;
  for (const status of statuses) {
    if (!SENT_STATUSES.includes(status)) continue;
    sent += 1;
    if (status === "accepted" || status === "connected") accepted += 1;
    if (status === "pending") pending += 1;
  }
  return {
    sent, accepted, pending,
    acceptedShare: sent ? Math.round((accepted / sent) * 100) : null,
    lastWarningAt: warning?.at ?? null
  };
}
