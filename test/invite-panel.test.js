const { test } = require('node:test');
const assert = require('node:assert/strict');
const { ChannelType, PermissionFlagsBits:P, PermissionsBitField, Collection } = require('discord.js');
const panel = require('../utils/invitePanel');
const now=1700000000000, id='123456789012345678';
const item=(code,at=now,more={})=>({code,createdTimestamp:at,inviterId:id,...more});
test('active invites are sorted newest first; expired and exhausted are excluded',()=>{
  const rows=panel.active(new Map([
    ['old',item('old',now-10000)],['new',item('new',now-1000)],
    ['expired',item('expired',now-1000,{expiresTimestamp:now-1})],
    ['used',item('used',now-1000,{maxUses:1,uses:1})],['unknown',item('unknown',null,{inviterId:null})]
  ]),now);
  assert.deepEqual(rows.map(i=>i.code),['new','old','unknown']);
  const body=panel.listBody(rows,now);
  assert.match(body.embeds[0].description,/https:\/\/discord\.gg\/new/);
  assert.ok(body.embeds[0].description.includes('<@'+id+'>'));
  assert.ok(body.embeds[0].description.includes('<t:1699999999:F>'));
  assert.ok(body.embeds[0].description.includes('取得不可'));
  assert.deepEqual(body.allowedMentions,{parse:[]});
});
test('large lists attach the full list and stay within embed limits',()=>{
  const rows=Array.from({length:150},(_,i)=>item('code'+i,now-i));
  const body=panel.listBody(rows,now,true);
  assert.ok(body.embeds[0].description.length<=4096);
  assert.ok(body.embeds[0].description.includes('一部未取得'));
  assert.equal(body.files.length,1);
  const lines=body.files[0].attachment.toString('utf8').split('\n');
  assert.equal(lines.length,151);
  assert.ok(lines[150].includes('code149'));
});
test('guild permission fallback requests only accessible channels and labels partial results',async()=>{
  const me={id:'bot'};
  const ch=(id,allow)=>({id,type:ChannelType.GuildText,permissionsFor:()=>new PermissionsBitField(allow?P.ViewChannel|P.ManageChannels:0n)});
  const calls=[];
  const guild={id:'guild',channels:{cache:new Collection([['one',ch('one',true)],['two',ch('two',false)]])},
    invites:{fetch:async opt=>{calls.push(opt);if(!opt.channelId)throw Object.assign(Error('missing'),{code:50013});return new Collection([['one',item('one')]]);}}};
  const result=await panel.fetchInvites(guild,me);
  assert.equal(result.partial,true);
  assert.deepEqual(result.rows.map(i=>i.code),['one']);
  assert.deepEqual(calls,[{cache:false},{channelId:'one',cache:false}]);
});
test('a single list message is updated rather than duplicated',async()=>{
  const st=require('../utils/store');
  const gid='test-invite-list', me={id:'bot'}, everyone={id:gid};
  let sent=0,edited=0,fetched=0,msg;
  let rows=[item('one')];
  const ch={id:'config',name:'bot-config',type:ChannelType.GuildText,isTextBased:()=>true,
    permissionOverwrites:{cache:new Collection()},
    permissionsFor:x=>new PermissionsBitField(x===me?P.ViewChannel|P.SendMessages|P.EmbedLinks|P.ReadMessageHistory|P.AttachFiles:0n),
    messages:{fetch:async id=>typeof id==='string'?msg:new Collection()},
    send:async body=>{sent++;msg={id:'list',author:me,embeds:body.embeds,edit:async next=>{edited++;msg.embeds=next.embeds;return msg;}};return msg;}};
  const g={id:gid,available:true,client:{user:me},members:{me},roles:{everyone,cache:new Collection()},
    channels:{cache:new Collection([['config',ch]])},invites:{fetch:async()=>{fetched++;return new Collection(rows.map(i=>[i.code,i]));}}};
  const original=st.saveLater;st.saveLater=()=>{};
  try{
    assert.equal(await panel.refresh(g,true),true);
    assert.equal(fetched,1);
    assert.equal(await panel.refresh(g,true),true);
    assert.equal(fetched,1, 'persisted list ID skips later initialization');
    assert.equal(await panel.refresh(g),true);
    assert.equal(fetched,2, 'new invite trigger fetches again');
    assert.equal(sent,1);assert.equal(edited,0);
    rows=[item('two')];
    assert.equal(await panel.refresh(g),true);
    assert.equal(sent,1);assert.equal(edited,1);
    assert.ok(msg.embeds[0].description.includes('two'));
    ch.permissionsFor=()=>new PermissionsBitField(P.ViewChannel);
    assert.equal(await panel.refresh(g),false);
    assert.equal(sent,1);assert.equal(edited,1);
  }finally{st.saveLater=original;st.db.delete(gid);}
});
