import { queueTimes, repliesOf } from "./outbox.mjs";
import { coolOffUntil } from "./scheduler.mjs";
import { activeRun, agentOffSince, loadAccount, sendCheckOn } from "./store.mjs";

/**
 * Місце повідомлення в черзі акаунта й приблизний час (таск fdabe6af): для розмови, «Сьогодні» і
 * відповіді на «Надіслати». `times` це `id → { place, at, late }`, `own` те саме для `replyId`, а без
 * нього для повідомлення, яке поставили б зараз. null: довгої черги на акаунті немає.
 */
export async function placeInQueue(accountId, replyId = null) {
  const replies = await repliesOf(accountId);
  if (!replies.some((reply) => reply.state === "waiting" && reply.checked) && !await sendCheckOn(accountId)) return null;
  const all = replyId ? replies : [...replies, { id: "next", state: "waiting", queuedAt: new Date().toISOString(), body: "" }];
  const times = queueTimes(all, { notBefore: coolOffUntil(accountId) });
  const [account, run, off] = await Promise.all([loadAccount(accountId), activeRun(accountId), agentOffSince([accountId])]);
  // Акаунт зараз не відкриють: місце є, а часу чесно не назвати.
  const opens = Boolean(run) && account?.health === "ok" && account.status !== "excluded" && !off.has(accountId);
  if (!opens) for (const time of times.values()) time.at = null;
  return { times, own: times.get(replyId ?? "next") ?? null };
}
