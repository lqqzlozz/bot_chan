const { REST } = require('discord.js');
const st = require('../utils/store');
const wel = require('../utils/welcome');
const vr = require('../utils/vcrank');
const gn = require('../utils/gnews');
const bump = require('../utils/bump');
const alarm = require('../utils/alarm');
const inactive = require('../utils/inactive');
const { syncAll } = require('../utils/registerCommands');
const analytics = require('../utils/analyticsCollector');
// Avoid overlap when network calls outlive their tick interval.
function every(ms, fn) {
  let running=false;
  return setInterval(async()=>{
    if(running)return;
    running=true;
    try{await fn();}catch(e){console.error('定期処理エラー:',e.message);}finally{running=false;}
  },ms);
}

module.exports = {
  name: 'clientReady',
  once: true,
  async execute(client) {
    console.log(`ログイン完了: ${client.user.tag}`);

    // 設定を先に戻し、登録済み原神サーバーのコマンドも復元する。
    await st.loadAll(client);
    const visit = require('../utils/visitPanel');
    await visit.ensureSetup(client).catch(error => console.error('来場予約の設定パネル設置失敗:', error.message));
    await visit.tick(client, true).catch(error => console.error('来場予約表の復元失敗:', error.message));
    every(60000, () => visit.tick(client));
    for (const guild of client.guilds.cache.values()) {
      await require('../utils/entryPanel').refresh(guild, client.user.id)
        .catch(error => console.error('参加募集の起動時更新エラー:', error.message));
    }
    await require('../utils/seasonPanel').ensure(client).catch(e => console.error('日程パネルの自動設置失敗:', e.message));
    const seasonPosts = require('../utils/seasonPosts');
    await seasonPosts.refresh(client).catch(e => console.error('日程の表示更新エラー:', e.message));
    await seasonPosts.tick(client).catch(e => console.error('日程リマインドエラー:', e.message));
    every(60000, () => seasonPosts.tick(client));
    const rest = new REST({ version: '10' }).setToken(process.env.DISCORD_TOKEN);
    try {
      await syncAll(client, rest);
    } catch (e) {
      console.error('コマンド登録エラー:', e);
    }

    for(const guild of client.guilds.cache.values()){
      if(!st.findCh(guild))continue;
      await require('../utils/managementPanel').ensure(guild).catch(e=>console.error('管理パネルの自動設置失敗:',guild.id,e.message));
      await require('../utils/managementAudit').publish(guild).catch(e=>console.error('管理ログの自動設置失敗:',guild.id,e.message));
      require('../utils/invitePanel').initialize(guild);
    }

    await require('../utils/welcomePanel').ensure(client.guilds.cache.get('1496054346385723472')).catch(e=>console.error('Welcomeパネル設置失敗:',e));

    await require('../utils/existingFollowNotice').scanAll(client).catch(e=>console.error('既存フォローの検出失敗:',e));
    await require('../utils/betaNoticeMigration').convertAll(client).catch(e=>console.error('ベータ案内のEmbed移行失敗:',e));

    // Retry audit message synchronization if a transient Discord error prevented an edit.
    // Keep the number of API calls low by checking only once every 15 minutes.
    every(15*60*1000,async()=>{
      const audit=require('../utils/managementAudit');
      for(const guild of client.guilds.cache.values()){
        if(!st.findCh(guild)||!audit.needsRetry(guild.id))continue;
        await audit.publish(guild)
          .catch(e=>console.error('管理ログ同期失敗:',guild.id,e.message));
      }
    });

    // Retry pending UID profiles after Enka recovers, including across restarts.
    const intro = require('../utils/intro');
    setTimeout(() => intro.retryPending(client).catch(e => console.error('自己紹介再取得エラー:', e)), 30000);
    every(10 * 60000, () => intro.retryPending(client));

    every(60000,()=>require('../utils/bandwidthMetrics').flush());
    analytics.initialize(client);
    setInterval(()=>analytics.tick(client),60000);
    await vr.init(client).catch(e => console.error('VC集計の初期化エラー:', e.message));
    await inactive.tick(client);
    every(5 * 60000, () => inactive.tick(client));

    // 原神のお知らせ 1時間おき（起動1分後に1回）
    setTimeout(() => gn.tick(client).catch(() => null), 60000);
    every(3600000, () => gn.tick(client));

    const entryWeekly = require('../utils/entryWeekly');
    const tickEntry = () => entryWeekly.tick(client).catch(e => console.error('大会募集の週次更新エラー:', e.message));
    await tickEntry();
    every(60000, tickEntry);

    // Independent minute gates prevent slow VC/Welcome network work from blocking alarms.
    const minuteJob = fn => {
      let previous='';
      every(20000, async()=>{
        const now=new Date().toLocaleTimeString('ja-JP',{timeZone:'Asia/Tokyo',hour:'2-digit',minute:'2-digit',hour12:false});
        if(now===previous)return;
        previous=now;
        await fn(now);
      });
    };
    minuteJob(now=>alarm.tick(client,now));
    minuteJob(now=>wel.tick(client,now));
    minuteJob(()=>vr.tick(client));
    minuteJob(()=>bump.tick(client));
  },
};
