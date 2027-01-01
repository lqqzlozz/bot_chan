const { PermissionFlagsBits: P, MessageFlags, ChannelType } = require('discord.js');
const st = require('./store');
const { adminOnly } = require('../events/inviteCreate');

const TITLE = '招待リンク一覧';
const timers = new Map();
const running = new Map();
const published = new Map();
const validity = new Map();
const validCode = code => typeof code === 'string' && /^[a-zA-Z0-9_-]{1,255}$/.test(code);
const validId = id => typeof id === 'string' && /^\d{15,22}$/.test(id);
const created = i => Number.isFinite(i.createdTimestamp) && i.createdTimestamp > 0 ? i.createdTimestamp : null;
const expires = i => Number.isFinite(i.expiresTimestamp) && i.expiresTimestamp > 0 ? i.expiresTimestamp : null;
function active(invites, now = Date.now()) {
  return [...invites.values()].filter(i => validCode(i.code) && (!expires(i) || expires(i) > now)
    && !(i.maxUses > 0 && Number.isFinite(i.uses) && i.uses >= i.maxUses))
    .sort((a,b) => (created(b)||0)-(created(a)||0) || a.code.localeCompare(b.code));
}
function account(i) {
  const id = i.inviterId ?? i.inviter?.id;
  return validId(id) ? '<@' + id + '> (`' + id + '`)' : '取得不可';
}
function date(i) { return created(i) ? '<t:' + Math.floor(created(i)/1000) + ':F>' : '取得不可'; }
function row(i) {
  return 'https://discord.gg/' + i.code + '\n作成者：' + account(i) + '\n作成日時：' + date(i);
}
function listBody(rows, fetchedAt, partial = false) {
  const header = (partial ? '取得可能なチャンネルの招待リンク（一部未取得の可能性あり）：**' : '取得時点で有効な招待リンク：**') + rows.length + '件**';
  const entries = rows.map(row);
  let description = header;
  let shown = 0;
  for (const entry of entries) {
    if (description.length + entry.length + 2 > 3700) break;
    description += '\n\n' + entry; shown++;
  }
  if (!rows.length) description += partial ? '\n取得できた有効な招待リンクはありません。' : '\n有効な招待リンクはありません。';
  const files = [];
  if (shown < rows.length) {
    description += '\n\n残り ' + (rows.length - shown) + '件を含む全件は添付ファイルを参照してください。';
    const lines = rows.map(i => {
      const id = i.inviterId ?? i.inviter?.id;
      const user = String(i.inviter?.tag || i.inviter?.username || '').replace(/[\r\n\t]/g,' ');
      const when = created(i) ? new Date(created(i)).toISOString() : '取得不可';
      return ['https://discord.gg/' + i.code, validId(id) ? (user ? user + ' (' + id + ')' : id) : '取得不可', when].join('\t');
    });
    files.push({attachment: Buffer.from('招待URL\t作成者\t作成日時（UTC）\n'+lines.join('\n'),'utf8'),name:'invite-list.txt'});
  }
  return {embeds:[{title:TITLE,description,color:0x5865f2,footer:{text:'作成・削除時および起動時に更新（取得時点の一覧）'},timestamp:new Date(fetchedAt).toISOString()}],files,allowedMentions:{parse:[]}};
}
function isPanel(m, guild) { return m?.author?.id === guild.client.user.id && m.embeds?.[0]?.title === TITLE; }
function log(g, reason, error) { console.info('招待一覧:',g.id,reason,error?.code || ''); }
async function fetchInvites(g, me) {
  try { return {rows:active(await g.invites.fetch({cache:false})),partial:false}; }
  catch(e) {
    if (e.code !== 50013 && e.code !== 50001) throw e;
    // With Manage Channels but not Manage Guild, list the channels that can
    // actually be queried. Never report that a partial result is complete.
    const types = new Set([ChannelType.GuildText,ChannelType.GuildVoice,ChannelType.GuildAnnouncement,ChannelType.GuildStageVoice,ChannelType.GuildForum,ChannelType.GuildMedia]);
    const all = new Map();
    let queried = 0, partial = false;
    for (const ch of g.channels.cache.values()) {
      if (!types.has(ch.type)) continue;
      if (!ch.permissionsFor(me)?.has([P.ViewChannel,P.ManageChannels])) { partial = true; continue; }
      try {
        const invites = await g.invites.fetch({channelId:ch.id,cache:false});
        for (const i of invites.values()) all.set(i.code,i);
        queried++;
      } catch(e) { partial = true; log(g,'channel_fetch_failed',e); }
    }
    if (!queried) throw e;
    return {rows:active(all),partial};
  }
}
async function refreshInternal(g) {
  if (!g.available) return false;
  const ch = st.findCh(g), me = g.members?.me;
  if (!ch || !me || !adminOnly(g,ch)) { log(g,'config_missing_or_not_admin_only'); return false; }
  if (!ch.permissionsFor(me)?.has([P.ViewChannel,P.SendMessages,P.EmbedLinks,P.ReadMessageHistory])) { log(g,'config_permission_missing'); return false; }
  let rows, partial;
  try { ({rows,partial} = await fetchInvites(g,me)); }
  catch(e) { log(g,'fetch_failed',e); return false; }
  // Do not republish private links if the channel permissions changed during the request.
  if (st.findCh(g)?.id !== ch.id || !adminOnly(g,ch)) { log(g,'config_changed'); return false; }
  const now = Date.now();
  const fingerprint = JSON.stringify([partial,rows.map(i=>[i.code,i.inviterId??i.inviter?.id??null,created(i)])]);
  const prior = published.get(g.id);
  const d = st.get(g.id);
  const id = prior?.channel === ch.id ? prior.id : d.inviteListMessageId;
  const body = listBody(rows, now, partial);
  if (body.files.length && !ch.permissionsFor(me)?.has(P.AttachFiles)) { log(g,'attachment_permission_missing'); return false; }
  let msg;
  if (id) {
    try { msg = await ch.messages.fetch(id); }
    catch(e) { if (e.code !== 10008) throw e; }
    if (msg && !isPanel(msg,g)) msg = null;
  }
  if (!msg) {
    const recent = await ch.messages.fetch({limit:100});
    msg = recent.find(m=>isPanel(m,g)) || null;
  }
  if (st.findCh(g)?.id !== ch.id || !adminOnly(g,ch)) { log(g,'config_changed'); return false; }
  if (msg) {
    if (!prior || prior.id !== msg.id || prior.fingerprint !== fingerprint)
      await msg.edit({...body,attachments:[]});
  } else msg = await ch.send({...body,flags:MessageFlags.SuppressNotifications});
  published.set(g.id,{channel:ch.id,id:msg.id,fingerprint});
  if (d.inviteListMessageId !== msg.id) { d.inviteListMessageId = msg.id; st.saveLater(g,15000,'invite-list'); }
  // No interval polling: refresh once at the next known expiry, even if Discord
  // does not emit inviteDelete for an automatically expired invitation.
  clearTimeout(validity.get(g.id)); validity.delete(g.id);
  const next = rows.map(expires).filter(x=>x && x>now).sort((a,b)=>a-b)[0];
  if (next) {
    const timer = setTimeout(()=>{validity.delete(g.id);schedule(g);},Math.min(2147483647,Math.max(1000,next-now+2000)));
    timer.unref?.(); validity.set(g.id,timer);
  }
  log(g,(partial?'partial_':'updated_')+rows.length);
  return true;
}
async function refresh(g) {
  const previous = running.get(g.id)||Promise.resolve();
  const job = previous.catch(()=>{}).then(()=>refreshInternal(g)).catch(e=>{log(g,'publish_failed',e);return false;});
  running.set(g.id,job);
  try{return await job;}finally{if(running.get(g.id)===job)running.delete(g.id);}
}
function schedule(g) {
  if (!g?.available || !g.invites?.fetch || timers.has(g.id)) return;
  const timer = setTimeout(()=>{timers.delete(g.id);refresh(g);},2000);
  timer.unref?.();timers.set(g.id,timer);
}
module.exports={active,listBody,refresh,schedule,fetchInvites};
