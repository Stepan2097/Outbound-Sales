import './env.mjs';

/** All scheduling, recipients and allowances come from Outbound-Sales. */
export class Portal {
  constructor(base, { token = process.env.WARMUP_AGENT_TOKEN ?? null, prefix = '/api/warmup/agent', timeoutMs = 30000,
    gatewayWaitsMs = [5000, 10000, 20000, 30000], wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)) } = {}) {
    this.base = base.replace(/\/$/, '');
    this.token = token && String(token).trim() ? String(token).trim() : null;
    if (prefix !== '/api/warmup/agent') throw new Error('The agent requires the Outbound-Sales API');
    this.prefix = prefix;
    this.prefixConfirmed = true;
    this.accountId = null;
    this.leaseId = null;
    this.timeoutMs = timeoutMs;
    this.gatewayWaitsMs = gatewayWaitsMs;
    this.wait = wait;
  }
  /**
   * 502/503 is the proxy in front of the portal with nothing behind it — the
   * portal is being redeployed, which takes about a minute. The request never
   * reached it, so it is waited out and sent again rather than ending the visit
   * (19.10: Profile 48's session died on «Bad Gateway» mid-visit). Any other
   * answer, or a body that is not JSON, is returned as an error to the caller.
   */
  async #json(path, init = {}) {
    let res;
    for (let attempt = 0; ; attempt += 1) {
      try {
        res = await fetch(`${this.base}${path}`, {
          ...init, signal: AbortSignal.timeout(init.timeoutMs ?? this.timeoutMs),
          headers: { ...(init.headers ?? {}), ...(this.token ? { 'X-Agent-Token': this.token } : {}) }
        });
      } catch (error) {
        // Who did not answer, and to what (28.10: a bare «aborted due to timeout»
        // was read as the browser's runtime when it was the portal).
        if (error?.name !== 'TimeoutError') throw error;
        // A read asked again once: it changes nothing, and one slow moment of
        // the portal should not end a visit (03.11: a GET of 30 s, then 38 ms).
        if (!init.method && attempt === 0) continue;
        const action = (() => { try { return JSON.parse(init.body || '{}').action; } catch { return null; } })();
        throw new Error(`портал Outbound не відповів за ${Math.round((init.timeoutMs ?? this.timeoutMs) / 1000)} с (${path.split('?')[0]}${action ? ` → ${action}` : ''})`);
      }
      if (![502, 503].includes(res.status) || attempt >= this.gatewayWaitsMs.length) break;
      await res.body?.cancel?.().catch(() => {});
      await this.wait(this.gatewayWaitsMs[attempt]);
    }
    const text = typeof res.text === 'function' ? await res.text() : JSON.stringify(await res.json());
    let body;
    try { body = text ? JSON.parse(text) : {}; } catch { body = { error: `HTTP ${res.status}: ${text.slice(0, 80)}` }; }
    return { ...body, ok: res.ok, status: res.status, success: res.ok && body.success === true,
      ...(!res.ok && !body.error ? { error: `HTTP ${res.status}` } : {}) };
  }
  #post(payload, timeoutMs) {
    return this.#json(this.prefix, { method: 'POST', headers: { 'content-type': 'application/json' }, ...(timeoutMs ? { timeoutMs } : {}),
      body: JSON.stringify({ accountId: this.accountId, ...(this.leaseId ? { leaseId: this.leaseId } : {}), ...payload }) });
  }
  async agentPath() { return this.prefix; }
  window() { return this.#json(this.prefix); }
  due() { return this.#json(`${this.prefix}/due`); }
  lease(accountId) {
    return this.#json(`${this.prefix}/lease`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ accountId }) });
  }
  runFinished({ accountId, leaseId = null, ok, note = null }) {
    return this.#post({ action: 'run.finished', accountId, leaseId, ok: Boolean(ok), note });
  }
  /** Every account the portal knows, health and all — one source for the rest. */
  async accounts() {
    const answer = await this.#json(`${this.prefix}/accounts`);
    if (!answer.success) throw new Error(answer.error || 'Could not list accounts');
    return Array.isArray(answer.accounts) ? answer.accounts : [];
  }
  async warming() {
    const accounts = await this.accounts();
    return accounts.filter((a) => a.status === 'warming' && a.health === 'ok').map((a) => ({ name: a.label, accountId: a.id }));
  }
  /** Наші Facebook-профілі в Anty (id, назва) — для пошуку людей за LinkedIn. */
  async facebookProfiles() {
    const answer = await this.#json(`${this.prefix}/facebook-profiles`);
    if (!answer.success) throw new Error(answer.error || 'Could not list Facebook profiles');
    return Array.isArray(answer.profiles) ? answer.profiles : [];
  }
  /** Наступний пошук профілю Facebook у черзі (береться одразу), або null. */
  async facebookNext() {
    const answer = await this.#json(`${this.prefix}/facebook/next`);
    if (!answer.success) throw new Error(answer.error || 'Could not ask for a Facebook lookup');
    return answer.job ?? null;
  }
  /** Що знайшов агент: { id, profile, linkedin, candidates } або { id, error }. */
  facebookResult(payload) {
    return this.#json(`${this.prefix}/facebook/result`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload), timeoutMs: 60000 });
  }
  async supportsInbox() { return true; }
  async resolve(query) {
    const accounts = await this.accounts();
    const needle = String(query).toLowerCase();
    const exact = accounts.filter((a) => a.id === query || a.profileRemoteId === query ||
      String(a.label ?? '').toLowerCase() === needle || String(a.login ?? '').toLowerCase() === needle);
    const matches = exact.length ? exact : accounts.filter((a) => String(a.label ?? '').toLowerCase().includes(needle) || String(a.login ?? '').toLowerCase().includes(needle));
    if (matches.length !== 1) throw new Error(matches.length ? `Ambiguous warm-up account "${query}"` : `No warm-up account matches "${query}"`);
    const hit = matches[0];
    this.accountId = hit.id;
    return { accountId: hit.id, profileRemoteId: hit.profileRemoteId, name: hit.label };
  }
  plan() { return this.#json(`${this.prefix}?accountId=${encodeURIComponent(this.accountId)}`); }
  openSession(host) { return this.#post({ action: 'session.open', host }); }
  closeSession(note, failed) { return this.#post({ action: 'session.close', note, failed }); }
  record(kind, detail, count) { return this.#post({ action: 'record', kind, detail, count }); }
  log(type, message, meta, level) { return this.#post({ action: 'log', type, message, meta, level }); }
  /** `screen` — { shot, text, url } of the tab, for the portal to read what LinkedIn showed. */
  health(health, note, screen = null) { return this.#post({ action: 'health', health, note, ...(screen ?? {}) }); }
  /** Why a session failed, written by the portal's model: { cause, next } or null. Waits for the model. */
  async explain({ shot = null, error = '', record = '', done = '' }) {
    const answer = await this.#post({ action: 'explain', shot, error, record, done }, 60000);
    return answer?.success ? answer.explanation ?? null : null;
  }
  /** The screen a parked account stops on, for the portal to read into its note; health stays as it is. */
  screen({ shot, text = '', url = '' }) { return this.#post({ action: 'screen', shot, text, url }, 60000); }
  /** What somebody asked to have looked at, by opening the link in the group. */
  async loginChecks() {
    const answer = await this.#json(`${this.prefix}/login-checks`);
    if (!answer.success) throw new Error(answer.error || 'Could not read login checks');
    return Array.isArray(answer.checks) ? answer.checks : [];
  }
  /** The verdict for one of them, so the page can stop promising. */
  loginRecheck(nonce, signedIn, reason = '') {
    return this.#post({ action: 'login.recheck', nonce, signedIn, reason });
  }
  warning(note) { return this.#post({ action: 'warning', note }); }
  /** LinkedIn's limit on invitations: none more today, everything else goes on. */
  invitesHeld(note) { return this.#post({ action: 'invites.held', note }); }
  prepareInvite(outreachId) { return this.#post({ action: 'invite.prepare', outreachId }); }
  inviteSent(outreachId, outcome, leaseId = this.leaseId) { return this.#post({ action: 'invite.sent', outreachId, outcome, leaseId }); }
  invitesChecked(results) { return this.#post({ action: 'invites.checked', results }); }
  inboxThread(thread) { return this.#post({ action: 'inbox.thread', ...thread }); }
  inboxDone(threadsSeen, backfill = null) { return this.#post({ action: 'inbox.done', threadsSeen, ...(backfill ? { backfill } : {}) }); }
  /** All of the account's LinkedIn connections, in parts; `first` starts a new read. */
  /** Who somebody from a conversation really is (lib/profiles.mjs). */
  profileResolved(answer) { return this.#post({ action: 'profile.resolved', ...answer }); }
  networkBatch(people, first = false) { return this.#post({ action: 'network.batch', people, first }); }
  networkDone({ total = null, complete = false } = {}) { return this.#post({ action: 'network.done', total, complete }); }
  /** Right before typing: is this reply still wanted, and is the account still allowed to send it? */
  outboxPrepare(replyId) { return this.#post({ action: 'outbox.prepare', replyId }); }
  /** After LinkedIn showed the message in the conversation — never before. */
  outboxSent(replyId) { return this.#post({ action: 'outbox.sent', replyId }); }
  /** It did not go, or nobody can tell. The reason is shown to the person who wrote it. */
  outboxFailed(replyId, reason) { return this.#post({ action: 'outbox.failed', replyId, reason }); }
}
