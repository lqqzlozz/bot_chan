// Count attempted outbound attachment payloads only, not HTTP overhead or responses.
const totals=new Map();
const HOUR=3600000;
function flush(now=Date.now()){
  const hour=Math.floor(now/HOUR);
  for(const [key,value] of totals){
    if(value.hour>=hour)continue;
    console.log('bandwidth_upload_hour',JSON.stringify(value));
    totals.delete(key);
  }
}
function record(guildId,feature,bytes,now=Date.now()){
  flush(now);
  const hour=Math.floor(now/HOUR), key=JSON.stringify([String(guildId),feature,hour]);
  const row=totals.get(key)||{guildId:String(guildId),feature,hour,attempts:0,bytes:0};
  row.attempts++;row.bytes+=Math.max(0,Number(bytes)||0);totals.set(key,row);
}
function files(guildId,feature,attachments){
  if(!attachments?.length)return;
  record(guildId,feature,attachments.reduce((n,f)=>n+(f.attachment?.length||0),0));
}
module.exports={record,files,flush};
