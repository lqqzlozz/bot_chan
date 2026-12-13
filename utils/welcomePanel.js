const { ActionRowBuilder, ButtonBuilder, ButtonStyle, ContainerBuilder, TextDisplayBuilder, MessageFlags, ModalBuilder, TextInputBuilder, TextInputStyle, StringSelectMenuBuilder } = require('discord.js');
const st = require('./store');
const { jstToday } = require('./imageGenerator');
const { locked, saveBookings, ordered, bookingLine } = require('./welcome');

const GUILD = '1496054346385723472';
const CHANNEL = '1496130366145298473';
const sessions = new Map();
const stickyJobs = new Map();
const stickyTimers = new Map();
const privateViews = new Map();
const dateToday = () => { const t = jstToday(); return `${t.y}-${String(t.m).padStart(2,'0')}-${String(t.d).padStart(2,'0')}`; };
const v2 = (...components) => ({components, flags: MessageFlags.IsComponentsV2, allowedMentions:{parse:[]}});
const txt = s => new TextDisplayBuilder().setContent(s);
const button = (id,label,style) => new ButtonBuilder().setCustomId(id).setLabel(label).setStyle(style);
const panel = () => new ContainerBuilder().addTextDisplayComponents(txt('## Welcome｜来場予約管理\n来場予約の登録・削除はこちらから。')).addActionRowComponents(new ActionRowBuilder().addComponents(button('wel_create','来場予約を作成する',ButtonStyle.Primary),button('wel_delete','来場予約を削除する',ButtonStyle.Danger)));
const itemPanel = r => new ContainerBuilder().addTextDisplayComponents(txt(`### 来場予約\n**${bookingLine(r)}**\n登録者：<@${r.user}>`)).addActionRowComponents(new ActionRowBuilder().addComponents(button(`wel_remove:${r.id}`,'🗑️ 予約を削除',ButtonStyle.Danger)));
const removedPanel = r => new ContainerBuilder().addTextDisplayComponents(txt(`### 来場予約｜キャンセル済み\n~~${bookingLine(r)}~~`));
const statusPanel = text => v2(new ContainerBuilder().addTextDisplayComponents(txt(text)));
const retryText = '予約の変更は保存しました。Welcomeの更新に失敗したため、次の定時チェックで再試行します。';
const validDate = v => {if(!/^\d{4}-\d{2}-\d{2}$/.test(v))return false; const d=new Date(v+'T00:00:00Z');return !Number.isNaN(d.valueOf())&&d.toISOString().slice(0,10)===v;};
const validTime = v => /^([01]\d|2[0-3]):[0-5]\d$/.test(v);
const normalizeName = s => s.trim().replace(/(?:[\s　]*(?:様|さん))+\s*$/u,'').trim().replace(/\s+/g,'　')+'　様';
function allReservations(guild) { const w=st.get(guild.id).welcome||{};return Object.entries(w).flatMap(([date,day])=>(day.guests||[]).map((r,i)=>({...r,date,id:r.id||`legacy:${date}:${i}`,ch:r.ch||day.ch,msg:r.msg||day.msg}))).sort((a,b)=>(a.date+a.time).localeCompare(b.date+b.time)); }
async function ensure(guild) {
 if(!guild||guild.id!==GUILD)return;
 const channel=await guild.channels.fetch(CHANNEL);if(!channel?.send)return;
 await locked(guild,async()=>{
  let changed=false;
  for(const date of Object.keys(st.get(GUILD).welcome||{}))changed=await refresh(guild,date)||changed;
  if(changed){if(!await st.save(guild))throw new Error('予約一覧の整理を保存できませんでした。');console.log('Welcomeの重複予約一覧を整理しました。');}
 });
 return bump(channel);
}
async function openPrivate(i,payload){
 const previous=privateViews.get(i.user.id);
 if(previous)await previous.deleteReply().catch(()=>null);
 await i.reply({...payload,flags:(payload.flags||0)|MessageFlags.Ephemeral});
 privateViews.set(i.user.id,i);
}
async function closePrivate(i){
 await i.deleteReply().catch(e=>{if(![10008,10015].includes(e.code))throw e;});
 privateViews.delete(i.user.id);
}
const isPanel = message => message.components?.some(c=>JSON.stringify(c.toJSON?.()||c).includes('"wel_create"'));
async function bump(channel) {
 if(channel.id!==CHANNEL||channel.guild?.id!==GUILD)return;
 const active=stickyJobs.get(channel.id);
 if(active){active.again=true;return active.promise;}
 const job={again:false};
 stickyJobs.set(channel.id,job);
 job.promise=(async()=>{
  do{
   job.again=false;
   const d=st.get(GUILD),me=channel.client.user.id;
   let old;
   if(d.welcomePanel?.msg){
    try{old=await channel.messages.fetch(d.welcomePanel.msg);}
    catch(e){if(e.code!==10008)throw e;}
   }
   if(!old||old.author.id!==me||!isPanel(old)){
    const recent=await channel.messages.fetch({limit:100});
    old=recent.find(m=>m.author.id===me&&isPanel(m));
   }
   const latest=(await channel.messages.fetch({limit:1})).first();
   if(old&&latest?.id===old.id){
    if(d.welcomePanel?.msg!==old.id){d.welcomePanel={ch:CHANNEL,msg:old.id};await st.save(channel.guild);}
    continue;
   }
   // Send first, so a failed repost never removes the working controls.
   const message=await channel.send({...v2(panel()),flags:MessageFlags.IsComponentsV2|MessageFlags.SuppressNotifications});
   d.welcomePanel={ch:CHANNEL,msg:message.id};
   if(old)await old.delete().catch(e=>{if(e.code!==10008)throw e;});
   await st.save(channel.guild);
   console.log('Welcome操作パネルを最下部へ移動:',CHANNEL,message.id);
  }while(job.again);
 })();
 try{return await job.promise;}finally{if(stickyJobs.get(channel.id)===job)stickyJobs.delete(channel.id);}
}
function schedule(message,client){
 if(message.guildId!==GUILD||message.channelId!==CHANNEL)return;
 if(message.author.id===client.user.id&&isPanel(message))return;
 clearTimeout(stickyTimers.get(CHANNEL));
 const timer=setTimeout(()=>{
  stickyTimers.delete(CHANNEL);
  bump(message.channel).catch(e=>console.error('Welcomeパネル追従エラー:',e.message));
 },500);
 timer.unref?.();stickyTimers.set(CHANNEL,timer);
}
const pad = n => String(n).padStart(2,'0');
const opts = (values,suffix,current) => values.map(n=>({label:String(n)+suffix,value:pad(n),default:pad(n)===pad(current)}));
const menu = (id,placeholder,options) => new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId(id).setPlaceholder(placeholder).addOptions(options));
function bookingStep(user,notice='') {
 const s=sessions.get(user),[year,month,day]=s.date.split('-').map(Number);
 const years=Array.from({length:4},(_,i)=>Number(dateToday().slice(0,4))+i);
 const maxDay=new Date(year,month,0).getDate();
 const allDays=Array.from({length:maxDay},(_,i)=>i+1).filter(d=>year+'-'+pad(month)+'-'+pad(d)>=dateToday());
 const page=s.dayPage||0;
 const dayOptions=allDays.filter(d=>page===0?d<=24:d>=25);
 const dayMenu=new StringSelectMenuBuilder().setCustomId('wel_day').setPlaceholder('日').addOptions([...opts(dayOptions,'日',day),{label:page===0?'25〜31日を表示':'1〜24日を表示',value:'switch'}]);
 const dateLabel=year+'年'+month+'月'+day+'日　'+s.time;
 const selectContainer=new ContainerBuilder().addTextDisplayComponents(txt((notice?notice+'\n\n':'')+'### 来場日時を設定\n現在：**'+dateLabel+'**\n変更したい項目だけ選んでください。'))
  .addActionRowComponents(menu('wel_year','年',opts(years,'年',year)))
  .addActionRowComponents(menu('wel_month','月',opts(Array.from({length:12},(_,i)=>i+1),'月',month)))
  .addActionRowComponents(new ActionRowBuilder().addComponents(dayMenu))
  .addActionRowComponents(menu('wel_hour','時',opts(Array.from({length:13},(_,i)=>i+8),'時',Number(s.time.slice(0,2)))))
  .addActionRowComponents(menu('wel_minute','分',opts([0,15,30,45],'分',Number(s.time.slice(3)))));
 const actionContainer=new ContainerBuilder().addActionRowComponents(new ActionRowBuilder().addComponents(button('wel_name','この日時で決定',ButtonStyle.Success)));
 return v2(selectContainer,actionContainer);
}
function nameModal(){return new ModalBuilder().setCustomId('wel_submit').setTitle('お客様名を入力').addComponents(new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('name').setLabel('お客様名（敬称略）').setStyle(TextInputStyle.Short).setRequired(true)));}
async function refresh(guild,date) {
 const d=st.get(guild.id);const day=d.welcome?.[date];if(!day)return;
 let changed=false;
 if(day.msg){
  const channel=await guild.channels.fetch(CHANNEL);
  let old;
  try{old=await channel.messages.fetch(day.msg);}catch(e){if(e.code!==10008)throw e;}
  // Remove only the redundant bot text list, preserving reservation cards and legacy registrations.
  if(old?.author.id===channel.client.user.id&&old.content?.startsWith(`**Welcome｜${date}**\n`)){
   await old.delete();delete day.msg;changed=true;
  }
 }
 if(!day.guests?.length&&!day.daily&&!day.rem){delete d.welcome[date];changed=true;}
 return changed;
}
async function handle(interaction){
 if(interaction.guildId!==GUILD||interaction.channelId!==CHANNEL)return interaction.reply({content:'この機能は社内のWelcome専用チャンネルで使用してください。',flags:MessageFlags.Ephemeral});
 const id=interaction.customId;
 if(id==='wel_create'){sessions.set(interaction.user.id,{items:[],date:dateToday(),time:'10:00',step:'main'});return openPrivate(interaction,bookingStep(interaction.user.id));}
 if(id==='wel_next'){const s=sessions.get(interaction.user.id);if(!s)return interaction.reply({content:'操作が期限切れです。最初から登録してください。',flags:MessageFlags.Ephemeral});s.time='10:00';s.step='main';return interaction.update(bookingStep(interaction.user.id));}
 if(['wel_year','wel_month','wel_day','wel_hour','wel_minute','wel_name'].includes(id)){
  const s=sessions.get(interaction.user.id);if(!s)return interaction.reply({content:'操作が期限切れです。最初から登録してください。',flags:MessageFlags.Ephemeral});
  if(id==='wel_name')return interaction.showModal(nameModal());
  const value=interaction.values[0];if(id==='wel_day'&&value==='switch'){s.dayPage=s.dayPage?0:1;return interaction.update(bookingStep(interaction.user.id));}let [year,month,day]=s.date.split('-').map(Number);
  if(id==='wel_year')year=Number(value);if(id==='wel_month')month=Number(value);
  if(id==='wel_day')day=Number(value);if(id==='wel_year'||id==='wel_month')s.dayPage=0;
  day=Math.min(day,new Date(year,month,0).getDate());s.date=year+'-'+pad(month)+'-'+pad(day);
  if(s.date<dateToday())s.date=dateToday();
  if(id==='wel_hour')s.time=value+':'+s.time.slice(3);
  if(id==='wel_minute')s.time=s.time.slice(0,2)+':'+value;
  s.step='main';return interaction.update(bookingStep(interaction.user.id));
 }
 if(id==='wel_submit'){
  const s=sessions.get(interaction.user.id);
  if(!s?.date||!s?.time)return interaction.reply({content:'操作が期限切れです。最初から登録してください。',flags:MessageFlags.Ephemeral});
  const raw=interaction.fields.getTextInputValue('name');
  if(!validDate(s.date)||s.date<dateToday()||!validTime(s.time)||!raw.trim()||raw.trim().length>60){
   const payload=bookingStep(interaction.user.id,'お客様名を確認して、もう一度登録してください。');
   return interaction.isFromMessage()?interaction.update(payload):openPrivate(interaction,payload);
  }
  s.items.push({date:s.date,time:s.time,name:normalizeName(raw)});
  const rows=ordered(s.items).map(bookingLine).join('\n');
  const payload=v2(new ContainerBuilder().addTextDisplayComponents(txt(`**入力中：${s.items.length}組**\n${rows}`)).addActionRowComponents(new ActionRowBuilder().addComponents(button('wel_next','＋ 続けて登録',ButtonStyle.Secondary),button('wel_finish','完了',ButtonStyle.Success),button('wel_cancel','キャンセル',ButtonStyle.Danger))));
  return interaction.isFromMessage()?interaction.update(payload):openPrivate(interaction,payload);
 }
 if(id==='wel_cancel'){await interaction.deferUpdate();sessions.delete(interaction.user.id);return closePrivate(interaction);}
 if(id==='wel_finish'){
  const s=sessions.get(interaction.user.id);if(!s?.items.length)return interaction.reply({content:'登録する予約がありません。',flags:MessageFlags.Ephemeral});
  if(s.saving)return interaction.deferUpdate();
  s.saving=true;
  try {
   await interaction.update(statusPanel('来場予約を登録中です…'));
   const ready=await locked(interaction.guild,async()=>{
    const d=st.get(interaction.guildId);d.welcome ||= {};
    const changed=new Set();
    for(const x of ordered(s.items)){
     const day=d.welcome[x.date]||={ch:CHANNEL,guests:[],rem:false};
     if(day.guests.some(r=>r.time===x.time&&r.name===x.name))continue;
     const rid=`${Date.now().toString(36)}${Math.random().toString(36).slice(2,8)}`;
     const r={...x,id:rid,user:interaction.user.id,ch:CHANNEL};
     const msg=await interaction.channel.send(v2(itemPanel(r)));r.msg=msg.id;day.guests.push(r);
     changed.add(x.date);
    }
    for(const date of changed)await refresh(interaction.guild,date);
    return saveBookings(interaction.guild,changed,text=>interaction.editReply(statusPanel(text)));
   });
   if(sessions.get(interaction.user.id)===s)sessions.delete(interaction.user.id);
   if(!ready)return interaction.editReply(statusPanel(retryText));
   return closePrivate(interaction);
  } finally { s.saving=false; }
 }
 if(id==='wel_delete'){
  const list=allReservations(interaction.guild).filter(x=>x.date>=dateToday());
  if(!list.length)return interaction.reply({content:'削除できる来場予約はありません。',flags:MessageFlags.Ephemeral});
  const dates=[...new Set(list.map(x=>x.date))];
  const menu=new StringSelectMenuBuilder().setCustomId('wel_date').setPlaceholder('削除する予約の日付を選択').addOptions(dates.slice(0,25).map(date=>({label:date,value:date})));
  return openPrivate(interaction,{content:'削除する予約の日付を選択してください。',components:[new ActionRowBuilder().addComponents(menu)]});
 }
 if(id==='wel_date'){
  const date=interaction.values[0],list=allReservations(interaction.guild).filter(x=>x.date===date);
  const menu=new StringSelectMenuBuilder().setCustomId('wel_pick').setPlaceholder('削除する予約を選択').addOptions(list.slice(0,25).map(x=>({label:`${x.time}｜${x.name}`.slice(0,100),value:x.id})));
  return interaction.update({content:`${date} の予約を選択してください。`,components:[new ActionRowBuilder().addComponents(menu)]});
 }
 if(id==='wel_pick'||id.startsWith('wel_remove:')){
  const rid=id==='wel_pick'?interaction.values[0]:id.slice('wel_remove:'.length);
  const r=allReservations(interaction.guild).find(x=>x.id===rid);
  if(!r)return interaction.reply({content:'予約が見つかりません。',flags:MessageFlags.Ephemeral});
  const row=new ActionRowBuilder().addComponents(button(`wel_confirm:${rid}`,'削除する',ButtonStyle.Danger),button('wel_abort','戻る',ButtonStyle.Secondary));
  const p={content:`**この予約を削除しますか？**\n${bookingLine(r)}`,components:[row]};
  if(id==='wel_pick')return interaction.update(p);
  return openPrivate(interaction,p);
 }
 if(id==='wel_abort'){await interaction.deferUpdate();return closePrivate(interaction);}
 if(id.startsWith('wel_confirm:')){
  await interaction.update({content:'来場予約を取り消し中です…',components:[]});
  const rid=id.slice('wel_confirm:'.length);
  const ready=await locked(interaction.guild,async()=>{
   const d=st.get(interaction.guildId);
   for(const [date,day] of Object.entries(d.welcome||{})){
    const i=day.guests.findIndex((r,index)=>(r.id||`legacy:${date}:${index}`)===rid);
    if(i<0)continue;
    const [r]=day.guests.splice(i,1);
    if(r.msg){const msg=await interaction.channel.messages.fetch(r.msg).catch(()=>null);if(msg)await msg.edit(v2(removedPanel(r))).catch(()=>null);}
    await refresh(interaction.guild,date);
    return saveBookings(interaction.guild,new Set([date]),content=>interaction.editReply({content,components:[]}));
   }
   return true;
  });
  if(!ready)return interaction.editReply({content:retryText,components:[]});
  return closePrivate(interaction);
 }
}
module.exports={ensure,handle,bump,schedule,GUILD,CHANNEL};
