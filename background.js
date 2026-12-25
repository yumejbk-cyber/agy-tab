'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {createHash,randomUUID}=require('node:crypto');
const digest=s=>createHash('sha256').update(s).digest('hex');
const clean=s=>s.replace(/[\u200b\ufeff]/g,'').replace(/\s+/g,' ').trim();
const validChat=chat=>typeof chat==='string'&&/^\/c\/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(chat);
const clip=s=>s.length>900?s.slice(0,420)+'…'+s.slice(-470):s;

// 只读已登记的会话尾部，不枚举历史，不用完整日志。写入未结束、格式未知时跳过。
function latest(root,chat){
  if(!validChat(chat))return;
  const file=path.join(root,chat.slice(3),'.system_generated','logs','transcript.jsonl');
  let fd;
  try{
    const real=fs.realpathSync(file);
    if(path.relative(fs.realpathSync(root),real)!==path.relative(root,file))return;
    fd=fs.openSync(real,'r');
    const {size,mtimeMs}=fs.fstatSync(fd);
    const buffer=Buffer.alloc(Math.min(size,512*1024));
    if(!buffer.length||fs.readSync(fd,buffer,0,buffer.length,size-buffer.length)!==buffer.length)return;
    const lines=buffer.toString('utf8').trimEnd().split('\n');
    if(size>buffer.length)lines.shift();
    const last=JSON.parse(lines.pop());
    if(last.type!=='PLANNER_RESPONSE'||last.source!=='MODEL'||last.status!=='DONE'||
       last.tool_calls?.length||typeof last.content!=='string'||!Number.isInteger(last.step_index))return;
    for(let i=lines.length-1;i>=0;i--){
      const row=JSON.parse(lines[i]);
      if(row.type!=='USER_INPUT')continue;
      if(row.source!=='USER_EXPLICIT'||row.status!=='DONE'||!Number.isInteger(row.step_index)||
         row.step_index>=last.step_index||typeof row.content!=='string')return;
      const user=clean(row.content.match(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/)?.[1]||'');
      const reply=clean(last.content.replace(/\x60\x60\x60[\s\S]*?(?:\x60\x60\x60|$)/g,' ')
        .replace(/^\s*\|.*$/gm,' ').replace(/!?\[([^\]]*)\]\([^)]+\)/g,'$1'));
      if(!user||!reply)return;
      const at=Date.parse(row.created_at);
      if(!Number.isFinite(at))return;
      return {at,mtimeMs,user,reply,turn:digest(JSON.stringify([at,row.step_index,last.step_index,user,last.content]))};
    }
  }catch{/* 文件尚未生成、被占用或只有半行，等下一次检查。 */}
  finally{if(fd!==undefined)fs.closeSync(fd)}
}

class Background {
  constructor(root=path.join(os.homedir(),'.gemini','antigravity','brain')){
    this.root=root;this.jobs=new Map();
  }
  track(e,now=Date.now()){
    if(!validChat(e.chat)||typeof e.value!=='string'||!e.value||e.value.length>4096||
       typeof e.selection?.name!=='string'||!e.selection.name||e.selection.name.length>80||
       !Number.isFinite(e.at)||Math.abs(e.at-now)>60000)return;
    this.jobs.set(e.chat,{user:digest(clean(e.value)),selection:e.selection,at:e.at,
      until:now+3600000,next:0});
    if(this.jobs.size>16)this.jobs.delete(this.jobs.keys().next().value);
  }
  next(active,now=Date.now(),occupied=false){
    for(const [chat,job] of this.jobs){
      if(now>job.until){this.jobs.delete(chat);continue}
      if(chat!==active)job.away=true;
      if(!job.away||(active===chat&&occupied)||job.next>now)continue;
      job.next=now+1500;
      const row=latest(this.root,chat);
      if(!row||row.at<job.at-2500||row.mtimeMs<job.at-2500||now-row.mtimeMs<900)continue;
      if(digest(row.user)!==job.user){this.jobs.delete(chat);continue}
      this.jobs.delete(chat);
      return {id:randomUUID(),trigger:'自动',background:true,chat,turn:row.turn,selection:job.selection,
        messages:[{role:'user',text:clip(row.user)},{role:'assistant',text:clip(row.reply)}]};
    }
  }
  match(chat,turn){
    const row=latest(this.root,chat);
    if(row?.turn!==turn)return;
    // 日志是 Markdown，页面为渲染后的正文。先核对日志中整轮内容，再对照页面。
    const prefix=row.reply.replace(/[^\p{L}\p{N}]/gu,'').slice(0,24);
    if(prefix)return {user:row.user,prefix};
  }
}
module.exports={Background};
