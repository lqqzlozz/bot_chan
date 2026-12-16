const {test}=require('node:test');
const assert=require('node:assert/strict');
const st=require('../utils/store');
const {syncAll}=require('../utils/registerCommands');
const {Collection,MessageFlags}=require('discord.js');
const analytics=require('../utils/analyticsCollector');
const metrics=require('../utils/bandwidthMetrics');

test('only announce is restored among hidden announcement and management commands',async()=>{
  const commands=new Map(['announce','announce-off','alarm','setup','entry'].map(name=>[name,{data:{name,toJSON:()=>({name})}}]));
  const calls=[];
  const client={commands,user:{id:'bot'},guilds:{cache:new Map()}};
  await syncAll(client,{put:async(route,payload)=>calls.push(payload.body)});
  assert.deepEqual(calls[0].map(c=>c.name),['announce','entry']);
});

test('idle analytics does not request persistence every minute',async t=>{
  const requests=[];
  t.mock.method(st,'saveLater',(...args)=>requests.push(args));
  const g={id:'bandwidth-analytics',memberCount:10,channels:{cache:new Collection()}};
  const now=Date.parse('2026-12-16T00:00:00Z');
  analytics.sampleMembers(g,now);
  for(let i=1;i<30;i++)analytics.sampleMembers(g,now+i*60000);
  assert.equal(requests.length,1);
  assert.equal(requests[0][1],30*60000);
  g.memberCount=11;
  analytics.sampleMembers(g,now+30*60000);
  assert.equal(requests.length,2);
  assert.equal(st.get(g.id).analyticsDaily[analytics.dayKey(now)].members,11);
  st.db.delete(g.id);
});

test('management audit new message preserves Components V2 flag',async t=>{
  const audit=require('../utils/managementAudit');
  t.mock.method(st,'save',async()=>true);
  let sent;
  const ch={id:'config',name:'bot-config',isTextBased:()=>true,permissionsFor:()=>({has:()=>true}),messages:{fetch:async()=>new Collection()},send:async body=>{sent=body;return{id:'audit'}}};
  const g={id:'audit-flags-test',members:{me:{}},channels:{cache:new Collection([[ch.id,ch]])},client:{user:{id:'bot'}}};
  await audit.publish(g);
  assert.ok(sent.flags & MessageFlags.IsComponentsV2);
  assert.ok(sent.flags & MessageFlags.SuppressNotifications);
  assert.equal(audit.needsRetry(g.id),false);
  st.db.delete(g.id);
});

test('upload metrics contain only aggregated bytes and attempt counts',t=>{
  const rows=[];
  t.mock.method(console,'log',(tag,json)=>{if(tag==='bandwidth_upload_hour')rows.push(JSON.parse(json))});
  metrics.record('guild-test','config:analytics',100,0);
  metrics.record('guild-test','config:analytics',200,1);
  metrics.flush(3600000);
  assert.deepEqual(rows,[{guildId:'guild-test',feature:'config:analytics',hour:0,attempts:2,bytes:300}]);
});
