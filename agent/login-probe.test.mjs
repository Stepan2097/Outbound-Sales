import assert from 'node:assert/strict';
import test from 'node:test';
import { settle } from './lib/login-probe.mjs';

// `settle` is the one judgement both the visit and the daily check read. It is
// tested against a page double rather than a browser: what matters is the
// order of its rules, not LinkedIn's markup.

function fakePage(steps) {
  let index = 0;
  return {
    url: () => steps[Math.min(index, steps.length - 1)].url,
    async evaluate() {
      const step = steps[Math.min(index, steps.length - 1)];
      index += 1;
      if (step.throws) throw new Error('navigated away');
      return step.seen;
    }
  };
}

const EMPTY = { loginForm: false, network: false, post: false, search: false, text: 0 };

test('справжнє поле пароля — це розлогінений акаунт, і без очікування', async () => {
  const page = fakePage([{ url: 'https://www.linkedin.com/login', seen: { ...EMPTY, loginForm: true } }]);
  const state = await settle(page, 5000);
  assert.equal(state.signedIn, false);
  assert.equal(state.reason, 'login form');
});

test('фід із навігацією — це вхід, навіть якщо перший погляд застав редірект', async () => {
  const page = fakePage([
    { url: 'https://www.linkedin.com/login?session_redirect=%2Ffeed%2F', seen: EMPTY },
    { url: 'https://www.linkedin.com/feed/', seen: { ...EMPTY, network: true, text: 4000 } }
  ]);
  const state = await settle(page, 9000);
  assert.equal(state.signedIn, true);
  assert.equal(state.reason, 'feed');
});

test('чекпоінт — окрема відповідь, не «розлогінений»', async () => {
  const page = fakePage([{ url: 'https://www.linkedin.com/checkpoint/challenge/', seen: EMPTY }]);
  assert.deepEqual(await settle(page, 5000), {
    signedIn: false, url: 'https://www.linkedin.com/checkpoint/challenge/', reason: 'checkpoint'
  });
});

test('просидівши все очікування на сторінці входу, кажемо саме це', async () => {
  const page = fakePage([{ url: 'https://www.linkedin.com/login/', seen: EMPTY }]);
  const state = await settle(page, 1600);
  assert.equal(state.signedIn, false);
  assert.equal(state.reason, 'сторінка входу');
});

test('сторінка, яка поїхала з-під запиту, не вважається відповіддю', async () => {
  const page = fakePage([
    { url: 'https://www.linkedin.com/feed/', throws: true },
    { url: 'https://www.linkedin.com/feed/', seen: { ...EMPTY, search: true } }
  ]);
  const state = await settle(page, 9000);
  assert.equal(state.signedIn, true);
});

// 21.12: the sign-in page gets the account's saved password, typed, and nothing else.
function formPage({ visible = true, userValue = '' } = {}) {
  const typed = [];
  const field = (name, value = '') => ({
    count: async () => (visible ? 1 : 0), isVisible: async () => visible, inputValue: async () => value,
    click: async () => {}, fill: async () => {}, press: async () => typed.push([name, 'Enter']),
    type: async (text) => typed.push([name, text]), first() { return this; }
  });
  const submit = { count: async () => 1, click: async () => typed.push(['submit']), first() { return this; } };
  return { typed, locator: (selector) => /password/.test(selector) ? field('password') : /username|session_key/.test(selector) ? field('login', userValue) : submit };
}

test('signInWithPassword types the saved password and submits the form', async () => {
  const { signInWithPassword } = await import('./lib/login-probe.mjs');
  const page = formPage();
  assert.equal(await signInWithPassword(page, { login: 'a@b.c', password: 'secret' }), true);
  assert.deepEqual(page.typed, [['login', 'a@b.c'], ['password', 'secret'], ['submit']]);
});

test('signInWithPassword does nothing without a saved password or without the form', async () => {
  const { signInWithPassword } = await import('./lib/login-probe.mjs');
  const none = formPage();
  assert.equal(await signInWithPassword(none, { login: 'a@b.c', password: null }), false);
  assert.deepEqual(none.typed, []);
  const hidden = formPage({ visible: false });
  assert.equal(await signInWithPassword(hidden, { password: 'secret' }), false);
  assert.deepEqual(hidden.typed, []);
});
