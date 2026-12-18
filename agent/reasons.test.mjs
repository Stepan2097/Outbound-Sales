import { test } from 'node:test';
import assert from 'node:assert/strict';
import { humanReason, isPersonSkip } from './lib/reasons.mjs';

// 28.10: «The operation was aborted due to timeout» told the owner nothing.
test('a failure is said in words, and an unknown one as it came', () => {
  assert.match(humanReason('портал Outbound не відповів за 30 с (/api/warmup/agent → invite.prepare)'), /сервер Outbound не відповів/);
  assert.match(humanReason('серверна Anty не відповіла вчасно на POST /api/profiles/3/start'), /серверна Anty не відповіла вчасно/);
  assert.match(humanReason('The operation was aborted due to timeout'), /не дочекався відповіді/);
  assert.match(humanReason('gulajpoleamis@gmail.com is already running in Anty'), /попередня сесія не закрила браузер/);
  assert.match(humanReason('page.$$eval: Target crashed '), /вкладка браузера впала/);
  assert.match(humanReason('page.goto: net::ERR_TUNNEL_CONNECTION_FAILED at https://api.ipify.org/'), /проксі профілю не відповідає/);
  assert.equal(humanReason('щось зовсім нове'), 'щось зовсім нове');
  assert.match(humanReason(''), /причини агент не записав/);
});

// 03.11: the model explains a failure from the session's record — what it did, the errors, the tab's memory.
test('the session record handed to the model is short and says what happened', async () => {
  const { sessionRecord } = await import('./lib/reasons.mjs');
  const record = sessionRecord({
    actions: [{ kind: 'profile_view', detail: 'переглянув профіль x' }],
    errors: ['портал Outbound не відповів за 30 с (/api/warmup/agent → invite)'],
    memory: ['240 МБ JS']
  });
  assert.match(record, /зроблено: profile_view — переглянув профіль x/);
  assert.match(record, /помилка: портал Outbound не відповів/);
  assert.match(record, /пам'ять вкладки: 240 МБ JS/);
  assert.equal(sessionRecord({}), '');
});

// 18.12: Profile 42 worked, one queued person was redirected; the owner asked for no notice.
test('a redirect away from one queued person is a skip, not an account failure', () => {
  assert.equal(isPersonSkip('LinkedIn redirected away from the queued person'), true);
  assert.equal(isPersonSkip('LinkedIn: checkpoint'), false);
  assert.equal(isPersonSkip(''), false);
});
