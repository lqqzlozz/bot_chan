const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Collection, PermissionFlagsBits: P } = require('discord.js');
const st = require('../utils/store');

test('config saves visibly with timestamp and updates the same message rather than adding posts', async () => {
  const sent = [], edits = [];
  const old = { id: 'config-message', edit: async p => { edits.push(p); return old; } };
  const ch = { id: 'config-channel', name: 'bot-config', isTextBased: () => true, permissionsFor: () => ({ has: () => true }), messages: { fetch: async () => new Collection(), edit: async (id, payload) => old.edit(payload) }, send: async p => { sent.push(p); return old; } };
  const g = { id: 'store-test', name: '保存テスト', members: { me: {} }, channels: { cache: new Collection([['ch', ch]]) } };
  try {
    st.get(g.id).bump = { here: true, ch: 'bump' };
    assert.equal(await st.save(g), true);
    st.get(g.id).bump.here = false;
    assert.equal(await st.save(g), true);
    assert.equal(sent.length, 1); assert.equal(edits.length, 1);
    assert.equal(await st.save(g), true);
    assert.equal(edits.length, 1, 'unchanged config must not upload again');
    assert.equal(edits[0].files[0].attachment.toString().includes('\\n'), false);
    assert.match(edits[0].content, /最終保存：<t:/);
    assert.equal(JSON.parse(edits[0].files[0].attachment.toString()).bump.here, false);
    assert.equal(st.warn(g), '');
    ch.permissionsFor = () => ({ has: f => f !== P.AttachFiles });
    assert.equal(await st.save(g), false);
    assert.match(st.warn(g), /ファイルを添付/);
    ch.permissionsFor = () => ({ has: () => true });
    assert.equal(await st.save(g), true); assert.equal(st.warn(g), '');
  } finally { st.db.clear(); }
});

test('unreadable or buried configuration cannot be replaced by a fresh post', async t => {
  const guild = { id: 'buried-config', client: { user: { id: 'bot' } }, members: { me: {} } };
  const history = new Collection(Array.from({ length: 100 }, (_, n) => [String(n), { id: String(n), author: { id: 'staff' } }]));
  const stored = { id: 'saved', author: { id: 'bot' }, attachments: new Collection([['file', { name: 'config.json', url: 'https://example.test/config' }]]) };
  const edits = [], sends = [];
  const ch = { id: 'buried-channel', name: 'bot-config', isTextBased: () => true, permissionsFor: () => ({ has: () => true }),
    messages: { fetch: async ({ before }) => before ? new Collection([[stored.id, stored]]) : history,
      edit: async (id, body) => { assert.equal(id, stored.id); edits.push(JSON.parse(body.files[0].attachment)); } },
    send: async body => { sends.push(body); return { id: 'duplicate' }; } };
  guild.channels = { cache: new Collection([[ch.id, ch]]) };
  const request = t.mock.method(global, 'fetch', async () => ({ ok: false, status: 503 }));
  await st.loadAll({ guilds: { cache: new Collection([[guild.id, guild]]) } });
  assert.equal(await st.save(guild), false);
  request.mock.mockImplementation(async () => ({ ok: true, json: async () => ({ vc: 'voice', history: ['prior'] }) }));
  assert.equal(await st.save(guild), false);
  assert.equal(st.get(guild.id).vc, 'voice');
  assert.equal(await st.save(guild), true);
  assert.deepEqual(edits[0].history, ['prior']);
  st.get(guild.id).vc = 'changed';
  ch.messages.edit = async () => { throw Object.assign(new Error('temporarily unavailable'), { code: 503 }); };
  assert.equal(await st.save(guild), false);
  assert.equal(sends.length, 0);
  st.db.delete(guild.id);
});
