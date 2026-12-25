'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {createHash,randomUUID}=require('node:crypto');
const digest=s=>createHash('sha256').update(s).digest('hex');
const clean=s=>s.replace(/[\u200b\ufeff]/g,'').replace(/\s+/g,' ').trim();
const compact=s=>s.replace(/[\u200b\ufeff\s]+/g,'');
const validChat=chat=>typeof chat==='string'&&/^\/c\/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(chat);
const clip=s=>s.length>900?s.slice(0,420)+'…'+s.slice(-470):s;

// 只读已登记的会话尾部，不枚举历史，不用完整日志。写入未结束、格式未知或仍有未回调的后台步骤时跳过。
function readTail(fd,size,limit){
  const buffer=Buffer.alloc(Math.min(size,limit));
  if(!buffer.length||fs.readSync(fd,buffer,0,buffer.length,size-buffer.length)!==buffer.length)return;
  const lines=buffer.toString('utf8').trimEnd().split('\n');
  if(size>buffer.length)lines.shift();
  return lines;
}
function parseTail(lines,mtimeMs){
  const last=JSON.parse(lines.pop());
  if(last.type!=='PLANNER_RESPONSE'||last.source!=='MODEL'||last.status!=='DONE'||
     last.tool_calls?.length||typeof last.content!=='string'||!Number.isInteger(last.step_index))return {done:true};
  // 空回复只认紧跟用户的已完成文字轮，忽略工具、取消、异常、附件和过滤掉的代码等。
  const silent=!last.content.trim();
  if(silent&&(last.error||last.attachments?.length||last.images?.length||last.cancelled||
      (last.finish_reason&&!['STOP','END_TURN'].includes(last.finish_reason))))return {done:true};
  let settled=false;
  for(let i=lines.length-1;i>=0;i--){
    const row=JSON.parse(lines[i]);
    if(silent&&row.type!=='USER_INPUT')return {done:true};
    if(row.type==='SYSTEM_MESSAGE'){settled=true;continue}
    if(row.type!=='USER_INPUT'){
      // 本小段内紧邻末条回复前仍有 RUNNING 的后台任务，说明末条只是过渡汇报而非最终回复。
      if(!settled&&row.status==='RUNNING')return {done:true};
      continue;
    }
    if(row.source!=='USER_EXPLICIT'||row.status!=='DONE'||!Number.isInteger(row.step_index)||
       row.step_index>=last.step_index||typeof row.content!=='string')return {done:true};
    const user=clean(row.content.match(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/)?.[1]||'');
    const stripped=last.content.replace(/\x60\x60\x60[\s\S]*?(?:\x60\x60\x60|$)/g,' ')
      .replace(/<!--[\s\S]*?-->/g,' ')
      .replace(/^\s*\|.*$/gm,' ')
      .replace(/!\[[^\]]*\]\([^)]+\)/g,' ')
      .replace(/\[([^\]]*)\]\([^)]+\)/g,'$1');
    const reply=clean(stripped);
    const matchReply=clean(stripped
      .replace(/^\s*>\s*\[!(?:NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*/gim,' ')
      .replace(/^\s*\d+[.)]\s+/gm,' '));
    if(!user||(!reply&&!silent))return {done:true};
    const at=Date.parse(row.created_at);
    if(!Number.isFinite(at))return {done:true};
    return {done:true,row:{at,mtimeMs,user,reply,matchReply,silent,turn:digest(JSON.stringify([at,row.step_index,last.step_index,user,last.content]))}};
  }
  return {done:false};
}
function latest(root,chat){
  if(!validChat(chat))return;
  const file=path.join(root,chat.slice(3),'.system_generated','logs','transcript.jsonl');
  let fd;
  try{
    const real=fs.realpathSync(file);
    if(path.relative(fs.realpathSync(root),real)!==path.relative(root,file))return;
    fd=fs.openSync(real,'r');
    const {size,mtimeMs}=fs.fstatSync(fd);
    for(const limit of [512*1024,2*1024*1024]){
      const lines=readTail(fd,size,limit);
      if(!lines?.length)return;
      const parsed=parseTail(lines,mtimeMs);
      if(parsed.done)return parsed.row;
      if(size<=limit)return;
    }
  }catch{/* 文件尚未生成、被占用或只有半行，等下一次检查。 */}
  finally{if(fd!==undefined)fs.closeSync(fd)}
}

class Background {
  constructor(root=path.join(os.homedir(),'.gemini','antigravity','brain'),jobs=new Map()){
    this.root=root;this.jobs=jobs;
  }
  track(e,now=Date.now()){
    if(!validChat(e.chat)||typeof e.value!=='string'||!e.value||e.value.length>4096||
       typeof e.selection?.name!=='string'||!e.selection.name||e.selection.name.length>80||
       !Number.isFinite(e.at)||Math.abs(e.at-now)>60000)return;
    const key=compact(e.value);
    if(!key)return;
    const user=digest(key),prev=this.jobs.get(e.chat);
    // 运行中途切回观察到同一轮，不覆盖原本准确的发送时间与切走状态。
    if(e.observed&&prev&&prev.user===user){
      prev.selection=e.selection;
      prev.until=Math.max(prev.until,now+3600000);
      this.jobs.changed?.();
      return;
    }
    this.jobs.set(e.chat,{user,selection:e.selection,at:e.at,observed:!!e.observed,
      until:now+3600000,next:0,done:null});
    if(this.jobs.size>16)this.jobs.delete(this.jobs.keys().next().value);
  }
  next(active,now=Date.now(),occupied=false,natural=false,probe=null){
    for(const [chat,job] of this.jobs){
      if(now>job.until){this.jobs.delete(chat);continue}
      const isHere=active instanceof Set?active.has(chat):chat===active;
      const isBusy=occupied instanceof Set?occupied.has(chat):(isHere&&occupied);
      if(!isHere&&!job.away){job.away=true;this.jobs.changed?.()}
      const checking=natural&&isHere&&probe?.chat===chat&&typeof probe.user==='string'&&
        digest(compact(probe.user))===job.user;
      if((!checking&&(!job.away||isBusy))||job.next>now||job.done&&checking)continue;
      job.next=now+1500;
      const row=latest(this.root,chat);
      if(!row||(!job.observed&&row.at<job.at-2500)||row.mtimeMs<job.at-2500||now-row.mtimeMs<900)continue;
      if(digest(compact(row.user))!==job.user){this.jobs.delete(chat);continue}
      if(job.done===row.turn||checking&&!row.silent)continue;
      if(row.silent&&(!natural||job.observed||row.at<job.at-2500||Math.abs(row.at-job.at)>60000))continue;
      job.done=row.turn;this.jobs.changed?.();
      return {id:randomUUID(),trigger:'自动',background:true,chat,turn:row.turn,selection:job.selection,
        messages:[{role:'user',text:clip(row.user)},{role:'assistant',text:clip(row.reply),...(row.silent?{silent:true}:{})}]};
    }
  }
  match(chat,turn){
    const row=latest(this.root,chat);
    if(row?.turn!==turn)return;
    if(row.silent)return {user:compact(row.user),silent:true};
    // 日志是 Markdown，页面为渲染后的正文。先核对日志中整轮内容，再对照页面。
    const prefix=(row.matchReply||row.reply).replace(/[^\p{L}\p{N}]/gu,'').slice(0,24);
    if(prefix)return {user:compact(row.user),prefix};
  }
}
module.exports={Background,validChat};
