const { PermissionFlagsBits: P, OverwriteType, ChannelType } = require('discord.js');
const st = require('../utils/store');

// Never publish an active invite into a channel open to ordinary members.
// Check the effective @everyone permission and every explicit ViewChannel grant.
function adminOnly(guild, ch) {
  const everyone = guild.roles?.everyone;
  const overwrites = ch?.permissionOverwrites?.cache;
  if (!everyone || !overwrites || ch.type !== ChannelType.GuildText) return false;
  if (ch.permissionsFor(everyone)?.has(P.ViewChannel) !== false) return false;
  for (const o of overwrites.values()) {
    if (!o.allow.has(P.ViewChannel)) continue;
    if (o.type === OverwriteType.Role) {
      const role = guild.roles.cache.get(o.id);
      if (role?.managed && role.tags?.botId === guild.client.user.id) continue;
      if (!role?.permissions.has(P.Administrator)) return false;
    } else if (o.type === OverwriteType.Member) {
      if (o.id === guild.ownerId || o.id === guild.client.user.id) continue;
      if (!guild.members.cache.get(o.id)?.permissions.has(P.Administrator)) return false;
    } else return false;
  }
  return true;
}

function expiry(invite) {
  if (invite.maxAge === 0) return '無期限';
  if (Number.isFinite(invite.expiresTimestamp) && invite.expiresTimestamp > 0)
    return '<t:' + Math.floor(invite.expiresTimestamp / 1000) + ':F>';
  if (Number.isFinite(invite.maxAge) && invite.maxAge > 0) {
    const age = invite.maxAge;
    return age % 86400 === 0 ? age / 86400 + '日間'
      : age % 3600 === 0 ? age / 3600 + '時間'
      : age % 60 === 0 ? age / 60 + '分' : age + '秒';
  }
  return '取得不可';
}
function payload(invite) {
  const channelId = invite.channelId ?? invite.channel?.id;
  const inviterId = invite.inviterId ?? invite.inviter?.id;
  const maxUses = invite.maxUses === 0 ? '無制限'
    : Number.isInteger(invite.maxUses) && invite.maxUses > 0 ? String(invite.maxUses) : '取得不可';
  return {
    embeds: [{
      title: '招待リンクが作成されました',
      color: 0x5865f2,
      fields: [
        { name: '作成者', value: inviterId ? '<@' + inviterId + '> (' + inviterId + ')' : '取得不可' },
        { name: '作成日時', value: Number.isFinite(invite.createdTimestamp) && invite.createdTimestamp > 0 ? '<t:' + Math.floor(invite.createdTimestamp / 1000) + ':F>' : '取得不可' },
        { name: '対象チャンネル', value: channelId ? '<#' + channelId + '>' : '取得不可' },
        { name: '招待URL', value: 'https://discord.gg/' + invite.code },
        { name: '有効期限', value: expiry(invite), inline: true },
        { name: '使用回数上限', value: maxUses, inline: true },
      ],
      timestamp: new Date(Number.isFinite(invite.createdTimestamp) && invite.createdTimestamp > 0 ? invite.createdTimestamp : Date.now()).toISOString(),
    }],
    allowedMentions: { parse: [] },
  };
}

async function execute(invite) {
  const guild = invite.guild;
  if (!guild?.available || !/^[a-zA-Z0-9_-]+$/.test(invite.code || '')) {
    console.info('招待作成通知省略:', guild?.id || 'unknown', 'guild_unavailable_or_invalid_code');
    return false;
  }
  try {
    const ch = st.findCh(guild);
    const me = guild.members?.me;
    const reason = !ch ? 'config_missing' : !me ? 'bot_member_missing' : !adminOnly(guild, ch) ? 'config_not_admin_only' :
      !ch.permissionsFor(me)?.has([P.ViewChannel, P.SendMessages, P.EmbedLinks]) ? 'config_send_permission_missing' : null;
    if (reason) { console.info('招待作成通知省略:', guild.id, reason); return false; }
    try {
      await ch.send(payload(invite));
      console.info('招待作成通知成功:', guild.id);
      return true;
    } finally {
      require('../utils/invitePanel').schedule(guild);
    }
  } catch (error) {
    // Avoid logging the invite URL, code, or message payload.
    console.warn('招待作成通知失敗:', guild.id, error.code || 'unknown');
    return false;
  }
}

module.exports = { name: 'inviteCreate', execute, adminOnly, payload };
