const { EmbedBuilder, AttachmentBuilder, MessageFlags } = require('discord.js');
const { jstToday, generateWelcomeImage } = require('./imageGenerator');
const st = require('./store');
const bandwidth = require('./bandwidthMetrics');
const retry = new Map();

const ROLE = '1496147336043298866';
const REMIND = '08:15';
const locks = new Map();

// 予約変更と定時処理で同じ日の画像を同時に上書きしない。
async function locked(guild, fn) {
  const prior = locks.get(guild.id) || Promise.resolve();
  const next = prior.catch(() => {}).then(fn);
  locks.set(guild.id, next);
  try { return await next; }
  finally { if (locks.get(guild.id) === next) locks.delete(guild.id); }
}

const nm = g => g.name.replace(/　様$/, '様');
// 旧予約の削除ボタンは保存時の配列位置を使うため、表示用のコピーだけを並べ替える。
const ordered = guests => [...guests].sort((a, b) =>
  (a.date && b.date ? a.date.localeCompare(b.date) : 0)
  || a.time.padStart(5, '0').localeCompare(b.time.padStart(5, '0')));
const bookingLine = r => `${r.date}　${r.time}　${nm(r)}`;
const todayStr = () => { const t = jstToday(); return `${t.y}-${String(t.m).padStart(2, '0')}-${String(t.d).padStart(2, '0')}`; };
const nowHM = () => new Date(Date.now() + 9 * 3600000).toISOString().slice(11, 16);

async function img(dt, guests) {
  const buf = await generateWelcomeImage({ guests }, 1920, 1080);
  return new AttachmentBuilder(buf, { name: `${dt}.jpg` });
}

const prefix = `<@&${ROLE}> 今日は `;
async function findDaily(ch, date, daily) {
  if (!daily) return null;
  if (daily.id) {
    try { return await ch.messages.fetch(daily.id); }
    catch (e) { if (e.code !== 10008) throw e; }
  }
  // 旧版には定時投稿のIDがない。予約カードを誤編集しないよう本文と添付名も確認。
  const recent = await ch.messages.fetch({ limit: 100 });
  return recent.find(m => m.author.id === ch.client.user.id && m.content?.startsWith(prefix)
    && m.attachments?.some(a => a.name === `${date}.jpg`));
}

async function publish(guild, date, day, progress) {
  let status;
  const key=`${guild.id}:${date}`;
  try {
    const ch = await guild.channels.fetch(day.daily?.ch || day.ch);
    const guests = ordered(day.guests);
    const text = guests.length ? '本日のWelcomeを生成中です…' : '本日のWelcomeを更新中です…';
    if (progress) await progress(text).catch(() => null);
    const old = await findDaily(ch, date, day.daily);
    if (!progress) status = await ch.send({ content: text, flags: MessageFlags.SuppressNotifications }).catch(() => null);
    const payload = guests.length ? {
      content: prefix + guests.map(nm).join('・') + ' がご来社予定だよ！',
      files: [await img(date, guests)],
    } : { content: '本日の来場予約はすべてキャンセルされました。', files: [] };
    let posted;
    if(old || guests.length)bandwidth.files(guild.id,'welcome',payload.files);
    if (old) {
      posted = await old.edit({ ...payload, attachments: [], allowedMentions: { parse: [] } });
    } else if (guests.length) {
      posted = await ch.send({
        ...payload,
        ...(day.daily ? { allowedMentions: { parse: [] }, flags: MessageFlags.SuppressNotifications }
          : { allowedMentions: { roles: [ROLE], repliedUser: false } }),
        ...(day.msg && day.ch === ch.id ? { reply: { messageReference: day.msg, failIfNotExists: false } } : {}),
      });
    }
    if (posted) day.daily = { ch: ch.id, id: posted.id };
    day.rem = true;
    retry.delete(key);
    return true;
  } catch (e) {
    const delay=Math.min(30*60000,Math.max(60000,(retry.get(key)?.delay||30000)*2));
    retry.set(key,{delay,at:Date.now()+delay});
    console.error('Welcome画像の更新に失敗:', e.message);
    return false;
  } finally {
    if (status) await status.delete().catch(() => null);
  }
}

// 先に予約と更新待ちの状態を保存して、画像生成に失敗しても毎分の処理で再試行する。
async function saveBookings(guild, changedDates, progress) {
  const date = todayStr();
  const day = st.get(guild.id).welcome?.[date];
  const due = changedDates.has(date) && day && (day.rem || day.daily || nowHM() >= REMIND);
  if (due) {
    if (day.rem && !day.daily) day.daily = { ch: day.ch };
    day.rem = false;
  }
  if (!await st.save(guild)) throw new Error('来場予約を保存できませんでした。');
  if (!due) return true;
  if (!await publish(guild, date, day, progress)) return false;
  if (!await st.save(guild)) st.saveLater(guild);
  return true;
}

// 来場予約の投稿を受けたとき
async function handle(message, parsed) {
  return locked(message.guild, () => register(message, parsed));
}

async function register(message, parsed) {
  const g = message.guild;
  const d = st.get(g.id);
  if (!d.welcome) d.welcome = {};

  // 日付ごとに分ける
  const byDate = {};
  for (const x of parsed.guests) (byDate[x.date] ||= []).push(x);

  const color = message.member?.roles?.color?.hexColor ?? '#808080';
  const changed = new Set();

  for (const [dt, nw] of Object.entries(byDate)) {
    const old = d.welcome[dt];
    const prev = old ? old.guests : [];

    // 同じ時間・名前は重複させない
    const all = [...prev];
    for (const x of nw) if (!all.some(a => a.time === x.time && a.name === x.name)) all.push(x);
    if (all.length !== prev.length) changed.add(dt);

    let txt = ordered(nw).map(bookingLine).join('\n') + `\n登録者：<@${message.author.id}>`;
    if (prev.length) txt += `\n${ordered(prev).map(nm).join('・')}と同日のためWelcomeを統合しました`;

    const emb = new EmbedBuilder()
      .setColor(color)
      .setDescription(txt);

    const m1 = await message.reply({ embeds: [emb] });
    const m2 = old?.rem || old?.daily || (dt === todayStr() && nowHM() >= REMIND)
      ? null : await message.channel.send(`<@&${ROLE}>`);

    // 前のは消す
    if (old) {
      const ch = await message.client.channels.fetch(old.ch).catch(() => null);
      if (ch) {
        if (old.msg) await ch.messages.delete(old.msg).catch(() => null);
        if (old.ping) await ch.messages.delete(old.ping).catch(() => null);
      }
    }

    d.welcome[dt] = { ...old, ch: message.channelId, msg: m1.id, ping: m2?.id, guests: all, rem: old?.rem || false };
    if (old?.rem && !old.daily) d.welcome[dt].daily = { ch: old.ch };
  }

  await saveBookings(g, changed);
}

// 毎分呼ぶ 当日8:15にリマインド、過ぎた日付は掃除
async function tick(client, now) {
  const td = todayStr();

  for (const [gid, d] of st.db) {
    if (!d.welcome) continue;
    const g = client.guilds.cache.get(gid);
    if (!g) continue;
    await locked(g, async () => {
      let dirty = false;
      for (const [dt, day] of Object.entries(d.welcome)) {
        if (dt < td) { delete d.welcome[dt]; retry.delete(`${gid}:${dt}`); dirty = true; continue; }
        if (dt !== td || day.rem || now < REMIND || (retry.get(`${gid}:${dt}`)?.at||0)>Date.now()) continue;
        if (await publish(g, dt, day)) dirty = true;
      }
      if (dirty && !await st.save(g)) st.saveLater(g);
    });
  }
}

module.exports = { handle, tick, locked, saveBookings, ordered, bookingLine };
