const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { Collection, ChannelType, PermissionFlagsBits: P } = require('discord.js');
const st = require('../utils/store');
const { isGI, GI } = require('../utils/gi');
const { guildCommands, syncAll } = require('../utils/registerCommands');
const { ensureConfig } = require('../utils/setup');
const setgenshin = require('../commands/setgenshin');

const commands = new Collection(fs.readdirSync(path.join(__dirname, '../commands')).filter(p => p.endsWith('.js')).map(p => {
  const c = require('../commands/' + p); return [c.data.name, c];
}));

function fixture(id = 'new-guild') {
  const calls = [], messages=new Collection();
  const ch = { id: 'config', name: 'bot-config', isTextBased: () => true, permissionsFor: () => ({ has: () => true }),
    messages:{fetch:async id=>typeof id==='string'?messages.get(id):messages},
    send:async payload=>{const msg={id:'panel',author:{id:'bot'},components:payload.components,edit:async next=>{msg.components=next.components;return msg;}};messages.set(msg.id,msg);return msg;} };
  const guild = { id, ownerId:'owner', roles: { everyone: { id }, cache:new Collection() }, members: { me: { id: 'bot', permissions: { has: () => true } } }, channels: { cache: new Collection([[ch.id, ch]]), create: async p => { calls.push(p); guild.channels.cache.set(ch.id, ch); return ch; } } };
  const client = { user: { id: 'bot' }, commands, guilds: { cache: new Collection([[id, guild]]) }, rest: { put: async (url, p) => { calls.push({ url, ...p }); } } };
  guild.client=client;
  const i = { guildId: id, guild, user: { id: '1088369918069715024' }, deferReply: async p => assert.ok(!p?.ephemeral), editReply: async p => { i.result = p; } };
  return { guild, client, i, calls };
}

test('register enables the five visible Genshin commands; repeat is safe', async () => {
  const original = st.save; st.save = async () => true;
  const { guild, client, i, calls } = fixture();
  try {
    assert.equal(isGI(guild.id), false);
    await setgenshin.execute(i, client);
    assert.equal(isGI(guild.id), true);
    assert.deepEqual(calls[0].body.map(c => c.name).sort(), ['all-char', 'stats-char', 'stats-pull', 'stats-team', 'stats-usage']);
    assert.match(i.result.content,/原神サーバーとして登録しました/);
    await setgenshin.execute(i, client);
    assert.equal(calls.length, 2); assert.equal(calls[1].body.length, 5);
    const persisted = JSON.parse(JSON.stringify(st.get(guild.id)));
    st.db.clear(); st.db.set(guild.id, persisted);
    assert.equal(isGI(guild.id), true);
    assert.equal(isGI(GI[0]), true);
    const entry = require('../commands/entry');
    st.get(entry.guild).genshin = true;
    assert.ok(guildCommands(client, entry.guild).some(c => c.name === 'entry'));
  } finally { st.save = original; st.db.clear(); }
});

test('setup creates private config, reuses it, and fails clearly when permission is missing', async () => {
  const original = st.save; st.save = async () => true;
  const { guild, calls } = fixture();
  guild.channels.cache.clear();
  try {
    await ensureConfig(guild); await ensureConfig(guild);
    assert.equal(calls.length, 1); assert.equal(calls[0].type, ChannelType.GuildText);
    assert.deepEqual(calls[0].permissionOverwrites[0].deny, [P.ViewChannel]);
    guild.channels.cache.clear(); guild.members.me.permissions.has = () => false;
    await assert.rejects(ensureConfig(guild), /チャンネルの管理/);
  } finally { st.save = original; st.db.clear(); }
});

test('registration failure does not enable unsaved servers; sync failure can be retried', async () => {
  const original = st.save;
  const { guild, i, client } = fixture();
  let saves = 0;
  st.save = async () => ++saves === 1;
  try {
    await setgenshin.execute(i, client);
    assert.equal(isGI(guild.id), false); assert.match(i.result, /登録を保存できません/);
    st.save = async () => true;
    client.rest.put = async () => { throw new Error('Discord unavailable'); };
    await setgenshin.execute(i, client);
    assert.equal(isGI(guild.id), true); assert.match(i.result, /登録は保存しました/);
  } finally { st.save = original; st.db.clear(); }
});

test('global registration keeps other legacy commands hidden and scopes Genshin commands', async () => {
  const { guild, client, calls } = fixture();
  st.get(guild.id).genshin = true;
  try {
    await syncAll(client);
    assert.ok(calls[0].body.some(c => c.name === 'announce'));
    for(const name of ['announce-off','setgenshin','help','build-card','stats-char'])assert.ok(!calls[0].body.some(c=>c.name===name));
    assert.ok(calls[1].body.some(c => c.name === 'stats-char'));
    assert.ok(!calls[1].body.some(c => c.name === 'build-card'));
    assert.ok(!guildCommands(client,'unregistered').some(c=>c.name==='stats-char'));
  } finally { st.db.clear(); }
});
