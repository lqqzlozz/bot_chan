const { test } = require('node:test');
const assert = require('node:assert/strict');
const { PermissionFlagsBits: P, PermissionsBitField, OverwriteType, ChannelType, Collection } = require('discord.js');
const event = require('../events/inviteCreate');
function fixture() {
  const sent = [];
  const everyone = { id: 'guild', permissions: new PermissionsBitField(0n) };
  const admin = { id: 'admin', permissions: new PermissionsBitField(P.Administrator) };
  const me = { id: 'bot' };
  const ch = {
    name: 'bot-config', type: ChannelType.GuildText, isTextBased: () => true,
    permissionOverwrites: { cache: new Collection() },
    permissionsFor: role => new PermissionsBitField(role === me ? P.ViewChannel | P.SendMessages | P.EmbedLinks : 0n),
    send: async body => sent.push(body),
  };
  const guild = { id: 'guild', available: true, ownerId: 'owner', client: { user: me },
    roles: { everyone, cache: new Collection([[everyone.id, everyone], [admin.id, admin]]) },
    members: { me, cache: new Collection() }, channels: { cache: new Collection([['config', ch]]) },
  };
  const invite = { guild, code: 'abc123', inviter: {id:'creator'}, channelId:'channel', maxAge: 86400, maxUses: 0 };
  return { sent, ch, guild, invite, everyone, me };
}
test('inviteCreate notifies only the same guild private config channel, with no mentions', async () => {
  const { sent, invite, ch } = fixture();
  ch.permissionOverwrites.cache.set('admin', { id:'admin', type:OverwriteType.Role, allow:new PermissionsBitField(P.ViewChannel) });
  assert.equal(await event.execute(invite), true);
  assert.equal(sent.length, 1);
  const fields = Object.fromEntries(sent[0].embeds[0].fields.map(f=>[f.name,f.value]));
  assert.equal(fields['招待URL'], 'https://discord.gg/abc123');
  assert.equal(fields['作成者'], '<@creator> (creator)');
  assert.equal(fields['対象チャンネル'], '<#channel>');
  assert.equal(fields['有効期限'], '1日間');
  assert.equal(fields['使用回数上限'], '無制限');
  assert.deepEqual(sent[0].allowedMentions, {parse:[]});
});
test('invite notification fails closed when the config channel is public, missing or has ordinary role access', async () => {
  const a = fixture();
  a.ch.permissionsFor = () => new PermissionsBitField(P.ViewChannel);
  assert.equal(await event.execute(a.invite), false);
  const b = fixture();
  b.guild.channels.cache.clear();
  assert.equal(await event.execute(b.invite), false);
  const c = fixture();
  c.guild.roles.cache.set('ordinary', {permissions:new PermissionsBitField(0n)});
  c.ch.permissionOverwrites.cache.set('ordinary', {id:'ordinary',type:OverwriteType.Role,allow:new PermissionsBitField(P.ViewChannel)});
  assert.equal(await event.execute(c.invite), false);
  const d = fixture();
  d.ch.permissionOverwrites.cache.set('unknown', {id:'unknown',type:OverwriteType.Member,allow:new PermissionsBitField(P.ViewChannel)});
  assert.equal(await event.execute(d.invite), false);
  for (const x of [a,b,c,d]) assert.equal(x.sent.length,0);
});
test('missing metadata stays unknown, rather than claiming unlimited', () => {
  const {invite} = fixture();
  invite.maxAge = null; invite.maxUses = null; invite.inviter = null;
  const fields = Object.fromEntries(event.payload(invite).embeds[0].fields.map(f=>[f.name,f.value]));
  assert.equal(fields['有効期限'], '取得不可');
  assert.equal(fields['使用回数上限'], '取得不可');
  assert.equal(fields['作成者'], '取得不可');
});
test('invalid invite code and missing send permission do not send notifications', async () => {
  const a = fixture(); a.invite.code = 'abc/def';
  assert.equal(await event.execute(a.invite), false);
  const b = fixture(); b.ch.permissionsFor = () => new PermissionsBitField(0n);
  assert.equal(await event.execute(b.invite), false);
  assert.equal(a.sent.length,0); assert.equal(b.sent.length,0);
});

test('the bot own managed role can view config without Administrator', async () => {
  const {guild,ch,invite,sent} = fixture();
  guild.roles.cache.set('botrole',{managed:true,tags:{botId:'bot'},permissions:new PermissionsBitField(0n)});
  ch.permissionOverwrites.cache.set('botrole',{id:'botrole',type:OverwriteType.Role,allow:new PermissionsBitField(P.ViewChannel)});
  assert.equal(await event.execute(invite),true);
  assert.equal(sent.length,1);
  guild.roles.cache.get('botrole').tags.botId='otherbot';
  assert.equal(await event.execute(invite),false);
  assert.equal(sent.length,1);
});
test('creator id is retained when user is not cached', () => {
  const {invite} = fixture();
  invite.inviter=null; invite.inviterId='123456789012345678';invite.createdTimestamp=1700000000000;
  const fields=Object.fromEntries(event.payload(invite).embeds[0].fields.map(f=>[f.name,f.value]));
  assert.equal(fields['作成者'],'<@123456789012345678> (123456789012345678)');
  assert.equal(fields['作成日時'],'<t:1700000000:F>');
});
