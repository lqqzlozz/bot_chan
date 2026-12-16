const { AttachmentBuilder, MessageFlags } = require('discord.js');

// 各サーバーの #bot-config に config.json を置いて保存する
const CH_NAME = 'bot-config';
const FILE = 'config.json';

const db = new Map();    // guildId -> data
const last = new Map();  // guildId -> 保存メッセージID
const loadedChannels = new Map();
const loading = new Map();
const tmr = new Map();   // 遅延保存用
const q = new Map();     // 保存の順番待ち
const failures = new Map(); // guildId -> 最後の保存失敗理由
const saved = new Map(); // last successfully uploaded bytes + channel
const due = new Map(); // bound coalescing delay, no indefinite postponement
const retry = new Map(); // background retry state only
const metrics = new Map(); // attempted attachment payload bytes; no user data
function measure(g, bytes) {
  const k = String(g.id), now = Date.now();
  const hour = Math.floor(now / 3600000);
  const prev = metrics.get(k);
  if (prev && prev.hour !== hour) console.log('bandwidth_config_hour', JSON.stringify({ guildId:k, hour:prev.hour, attempts:prev.attempts, bytes:prev.bytes }));
  const m = prev?.hour === hour ? prev : {hour, attempts:0, bytes:0};
  m.attempts++; m.bytes += bytes; metrics.set(k,m);
}

const blank = () => ({ vc: null, sticky: {}, alarms: [], entry: {}, welcome: {} });

function findCh(g) {
  return g.channels.cache.find(c => c.name === CH_NAME && c.isTextBased());
}

function get(gid) {
  if (!db.has(gid)) db.set(gid, blank());
  return db.get(gid);
}

async function readConfig(g, ch) {
  const { PermissionFlagsBits: P } = require('discord.js');
  const me = g.members.me || await g.members.fetchMe();
  if (!ch.permissionsFor(me)?.has([P.ViewChannel, P.ReadMessageHistory])) {
    throw new Error('#bot-config の閲覧・履歴を読む権限が必要です。');
  }
  let before;
  for (;;) {
    const page = await ch.messages.fetch({ limit: 100, before, cache: false });
    const message = page.find(m => m.author.id === g.client.user.id && m.attachments.some(a => a.name === FILE));
    if (message) {
      const url = message.attachments.find(a => a.name === FILE).url;
      const response = await fetch(url, { signal: AbortSignal.timeout(15000) });
      if (!response.ok) throw new Error(`config.json の取得失敗（HTTP ${response.status}）`);
      const data = await response.json();
      if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('config.json の形式が不正です。');
      db.set(g.id, { ...blank(), ...data });
      last.set(g.id, message.id);
      break;
    }
    if (page.size < 100) { last.delete(g.id); break; }
    before = page.last().id;
  }
  saved.delete(g.id);
  loadedChannels.set(g.id, ch.id);
}

async function ensureLoaded(g, ch) {
  if (loadedChannels.get(g.id) === ch.id) return;
  if (!loading.has(ch.id)) loading.set(ch.id, readConfig(g, ch).finally(() => loading.delete(ch.id)));
  await loading.get(ch.id);
}

async function loadAll(client) {
  for (const g of client.guilds.cache.values()) {
    const ch = findCh(g);
    if (!ch) continue;
    try { await ensureLoaded(g, ch); }
    catch (e) { failures.set(g.id, e.message); console.error(`読み込み失敗 ${g.name}:`, e.message); }
  }
}

async function write(g, force = false) {
  const ch = findCh(g);
  if (!ch) throw new Error('#bot-config が見つかりません。/setup で準備してください。');
  const me = g.members?.me;
  if (me && ch.permissionsFor) {
    const { PermissionFlagsBits: P } = require('discord.js');
    const needed = [[P.ViewChannel, 'チャンネルを見る'], [P.SendMessages, 'メッセージを送信'], [P.ReadMessageHistory, 'メッセージ履歴を読む'], [P.AttachFiles, 'ファイルを添付']];
    const perms = ch.permissionsFor(me);
    const missing = needed.filter(([flag]) => !perms?.has(flag)).map(([, label]) => label);
    if (missing.length) throw new Error(`#bot-config でBotの権限が不足しています：${missing.join('・')}`);
  }
  if (loadedChannels.get(g.id) !== ch.id) {
    await ensureLoaded(g, ch);
    if (last.has(g.id)) throw new Error('既存の設定を復元しました。変更をもう一度実行してください。');
  }
  const buf = Buffer.from(JSON.stringify(get(g.id)));
  const prior = saved.get(g.id);
  if (!force && prior?.channel === ch.id && last.has(g.id) && prior.buf.equals(buf)) return true;
  const f = new AttachmentBuilder(buf, { name: FILE });
  const content = `Botの設定保存用ファイルです。この投稿は設定変更時に更新されます。\n最終保存：<t:${Math.floor(Date.now() / 1000)}:F>\nこのチャンネルとファイルは削除しないでください。`;

  // 前のがあればファイルを差し替えて編集（新規投稿しない）
  if (last.has(g.id)) {
    try {
      measure(g, buf.length);
      await ch.messages.edit(last.get(g.id), { content, files: [f], attachments: [] });
      saved.set(g.id, {channel:ch.id, buf});
      return true;
    } catch (error) {
      if (error.code !== 10008) throw error;
    }
  }

  measure(g, buf.length);
  const m = await ch.send({ content, files: [f], flags: MessageFlags.SuppressNotifications }).catch(error => {
    loadedChannels.delete(g.id);
    throw error;
  });
  last.set(g.id, m.id);
  saved.set(g.id, {channel:ch.id, buf});
  return true;
}

// 書き込みが被らないよう順番に
function save(g, {force = false} = {}) {
  const p = (q.get(g.id) || Promise.resolve())
    .then(async () => { await write(g, force); failures.delete(g.id); retry.delete(g.id); return true; })
    .catch(e => { failures.set(g.id, e.message); console.error(`設定保存失敗 ${g.name} (${g.id}):`, e.message); return false; });
  q.set(g.id, p);
  return p;
}

// stickyみたいに頻繁に変わるやつはまとめて保存
function saveLater(g, ms = 15000) {
  // A guild without a config channel is not set up; do not schedule network writes.
  if (!findCh(g)) return;
  const target = Math.max(Date.now() + ms, retry.get(g.id)?.at || 0);
  if (due.has(g.id) && due.get(g.id) <= target) return;
  clearTimeout(tmr.get(g.id));
  due.set(g.id, target);
  const timer = setTimeout(async () => {
    due.delete(g.id); tmr.delete(g.id);
    if (!findCh(g)) return;
    if (!await save(g)) {
      const delay = Math.min(30 * 60000, Math.max(60000, (retry.get(g.id)?.delay || 30000) * 2));
      retry.set(g.id, {delay, at:Date.now()+delay});
      saveLater(g, delay);
    }
  }, Math.max(0, target - Date.now()));
  timer.unref?.(); tmr.set(g.id, timer);
}

// bot-config無い時の注意書き
const warn = g => failures.has(g.id) ? `\n⚠️ 設定を保存できていません：${failures.get(g.id)}` : findCh(g) ? '' : `\n⚠️ #${CH_NAME} が無いので再起動すると消えます`;

module.exports = { CH_NAME, db, get, findCh, loadAll, save, saveLater, warn };
