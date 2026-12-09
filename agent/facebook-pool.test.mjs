import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { profileOrder, lockProfile, busyProfiles, PROFILE_GAP_MS } from './lib/facebook-pool.mjs';

const profiles = [{ id: 'a', name: 'fb 1' }, { id: 'b', name: 'fb 2' }, { id: 'c', name: 'Fb3' }];
const now = 10_000_000;

test('той, що довше не шукав, — першим; на відпочинку й щойно використаний — ні', () => {
  const { ready, wait } = profileOrder(profiles, { cooldown: { b: now + 1000 }, usage: { a: now - 60 * 60_000, c: now - 10 * 60_000 }, now });
  assert.deepEqual(ready.map((p) => p.id), ['a', 'c']);
  assert.equal(wait, 0);
  const soon = profileOrder(profiles, { usage: { a: now - 30_000, b: now - 60_000, c: now - 90_000 }, now });
  assert.deepEqual(soon.ready, []);
  assert.equal(soon.wait, PROFILE_GAP_MS - 90_000);
});

test('профіль, який тримає інший пошук, не береться', () => {
  const { ready } = profileOrder(profiles, { busy: new Set(['a', 'c']), now });
  assert.deepEqual(ready.map((p) => p.id), ['b']);
  assert.equal(profileOrder(profiles, { busy: new Set(['a', 'b', 'c']), now }).wait, Infinity);
});

test('замок ексклюзивний, відпускається, а завислий старий — знімається', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fbpool-'));
  const release = lockProfile(dir, 'a', now);
  assert.ok(release);
  assert.equal(lockProfile(dir, 'a', now + 1000), null);
  assert.deepEqual([...busyProfiles(dir, now + 1000)], ['a']);
  release();
  assert.ok(lockProfile(dir, 'a', now + 2000));
  assert.ok(lockProfile(dir, 'a', now + 60 * 60_000), 'замок упалого процесу не тримає профіль вічно');
  fs.rmSync(dir, { recursive: true, force: true });
});
