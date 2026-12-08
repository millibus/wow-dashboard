'use strict';

const { beforeEach, test } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const express = require('express');
const blizzard = require('../../scripts/lib/blizzard');
const { loadConfig } = require('../../scripts/lib/config');

let roster, upstream, base;

beforeEach(async t => {
  roster = [];
  upstream = t.mock.method(blizzard, 'bnet', async () => ({ members: roster }));
  t.mock.method(blizzard, 'fetchCharacter', async (realmSlug, name) => {
    if (name === 'Farshore') return null;
    const { level } = roster.find(m => m.character.name === name).character;
    return { realmSlug, name, level, realm: realmSlug };
  });
  t.mock.method(blizzard, 'fetchRaidProgress', async (realm, name) => ({ realm, name }));
  t.mock.method(blizzard, 'batched', (members, _size, action) => Promise.all(members.map(action)));

  let server;
  const listen = express.application.listen;
  const bind = t.mock.method(express.application, 'listen', function () {
    server = listen.call(this, 0, '127.0.0.1');
    return server;
  });
  delete require.cache[require.resolve('../server')];
  require('../server');
  bind.mock.restore();
  await once(server, 'listening');
  base = 'http://127.0.0.1:' + server.address().port;
  t.after(() => new Promise(resolve => server.close(resolve)));
});

function member(name, level = 80, realm = 'onyxia') {
  return { character: { name, level, realm: { slug: realm } } };
}

test('raid progress includes eligible members whose profiles failed on /api/guild', async () => {
  roster = [member('Decillin'), member('Farshore', 85, 'thrall'), member('Lowbie', 79)];
  const guild = await fetch(base + '/api/guild');
  assert.equal(guild.status, 200);
  assert.deepEqual((await guild.json()).members.map(m => m.name), ['Decillin', 'Lowbie']);
  const response = await fetch(base + '/api/guild/raid-progress');
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).members, [
    { realm: 'onyxia', name: 'Decillin' }, { realm: 'thrall', name: 'Farshore' },
  ]);
  assert.equal(upstream.mock.callCount(), 1, 'raid progress reused the raw roster');
});

test('raid progress caps the uncached roster at the configured raid member limit', async () => {
  const cap = loadConfig().limits.raidMemberCap;
  roster = [member('Lowbie', 79), ...Array.from({ length: cap + 2 }, (_, i) => member('Member' + i))];
  const response = await fetch(base + '/api/guild/raid-progress?slug=riot-act');
  assert.equal(response.status, 200);
  const { members } = await response.json();
  assert.deepEqual(members.map(m => m.name), Array.from({ length: cap }, (_, i) => 'Member' + i));
});

test('raid progress rejects an unrecognized guild slug before fetching a roster', async () => {
  for (const query of ['slug=unknown-guild', 'slug=constructor', 'slug=riot-act&slug=deaths-edge']) {
    const response = await fetch(base + '/api/guild/raid-progress?' + query);
    assert.equal(response.status, 400, query);
    assert.deepEqual(await response.json(), { error: 'Unknown guild' });
  }
  assert.equal(upstream.mock.callCount(), 0);
});
