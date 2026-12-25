'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {spawn}=require('node:child_process');
const {randomUUID}=require('node:crypto');
const {discover,connect,inWorkbench}=require('./cdp');
const install=require('./runtime');
const {Local,Latest,forModel}=require('./local');
const dir=path.join(os.homedir(),'.gemini','antigravity','plugin_data','agy-tab');
fs.mkdirSync(dir,{recursive:true});
const local=new Local(dir),limits=new Map();
function snapshot(){
  return {...local.public(),customPrompt:fs.existsSync(path.join(__dirname,'codex-5.3.txt'))};
}
let idle;
const lock=path.join(dir,'running'),state=path.join(dir,'status.json');
const owner=randomUUID(),pages=new Map();
const delay=n=>new Promise(r=>setTimeout(r,n));
let child,waiting,closing=false,stats={};
function report(status,more={}){
  stats={...stats,...more,status,pid:process.pid,updated:new Date().toISOString()};
  fs.writeFileSync(state,JSON.stringify(stats,null,2));
}
function alive(pid){try{process.kill(Number(pid),0);return true}catch{return false}}
const pause=path.join(dir,'paused');
if(process.argv.includes('--auto')&&fs.existsSync(pause))process.exit();
if(process.argv.includes('--stop')){
  fs.writeFileSync(pause,'1');
  fs.rmSync(lock,{force:true});process.exit();
}
if(!process.argv.includes('--auto'))fs.rmSync(pause,{force:true});
if(fs.existsSync(lock)){
  if(alive(fs.readFileSync(lock,'utf8')))process.exit();
  fs.unlinkSync(lock);
}
fs.writeFileSync(lock,String(process.pid),{flag:'wx'});
function owns(){try{return fs.readFileSync(lock,'utf8')===String(process.pid)}catch{return false}}
function fail(proc){
  if(proc!==child)return;
  child=null;proc.stdin.end();
  if(waiting){waiting(null)}
  setTimeout(()=>{if(proc.exitCode===null)proc.kill()},8000).unref();
}
function start(){
  const proc=spawn('python',['-B','-u',path.join(__dirname,'predictor.py'),'--live'],
    {cwd:__dirname,windowsHide:true,stdio:['pipe','pipe','ignore'],env:{...process.env,PYTHONUTF8:'1'}});
  child=proc;
  let data='';
  proc.stdout.setEncoding('utf8');
  proc.stdout.on('data',s=>{
    if(child!==proc)return;
    data+=s;
    if(!data.includes('\n'))return;
    try{waiting?.(JSON.parse(data.trim()))}catch{fail(proc)}
    data='';
  });
  for(const emitter of [proc,proc.stdin])emitter.on('error',()=>fail(proc));
  proc.on('exit',()=>fail(proc));
  return proc;
}
function predict(messages,selection){
  clearTimeout(idle);
  const proc=child||start();
  report('预测中',{model:selection.name,promptMode:local.prefs.promptMode,level:selection.level,usage:null,seconds:null,resume:null});
  return new Promise(resolve=>{
    const timeout=setTimeout(()=>fail(proc),65000);
    waiting=result=>{
      waiting=null;clearTimeout(timeout);
      idle=setTimeout(()=>{
        if(child===proc&&!waiting){child=null;proc.stdin.end()}
      },600000);
      idle.unref();
      resolve(result);
    };
    proc.stdin.write(JSON.stringify({messages,selection,promptMode:local.prefs.promptMode,examples:local.examples(messages)})+'\n');
  });
}
function invoke(page,fn,...args){
  return page.c.evaluate(inWorkbench(page.t,fn,owner,...args));
}
function sync(){
  const data=snapshot();
  for(const page of pages.values()){
    void invoke(page,(o,d)=>{if(window.__agyTab?.owner===o)window.__agyTab.sync(d)},data).catch(()=>{});
  }
}
async function deliver(page,id,text,error){
  return invoke(page,(o,id,t,err)=>window.__agyTab?.owner===o&&window.__agyTab.show(id,t,err),id,text,error);
}
const queue=new Latest(async ({page,req})=>{
  const {id,messages,selection,trigger}=req;
  if(closing||page.c.closed)return;
  const actual=forModel(selection,process.argv.includes('--test-sonnet-low')?'sonnet':local.prefs.policy);
  const key=actual.name;
  const limit=limits.get(key);
  if(limit?.until>Date.now() && trigger!=='手动'){
    return deliver(page,id,null,'当前模型暂停中');
  }
  const valid=await invoke(page,(o,id)=>window.__agyTab?.owner===o&&window.__agyTab.ready(id),id);
  if(valid!==true)return deliver(page,id,null,'输入状态已变化');
  if(closing||local.prefs.mode==='off'||(trigger==='自动'&&local.prefs.mode!=='auto'))return deliver(page,id,null,'已暂停');
  const start=Date.now();
  const result=await predict(messages,actual);
  if(!result||result.error){
    const count=(limit?.count||0)+1;
    const quota=result?.error==='quota';
    const until=Date.now()+((quota||count>=2)?3600000:60000);
    limits.set(key,{count,until});
    const msg=quota?'额度或速率受限':result?.error||'预测失败';
    report(msg,{resume:new Date(until).toISOString()});
    return deliver(page,id,null,msg);
  }
  limits.delete(key);
  const seconds=(Date.now()-start)/1000;
  local.record(id,actual,seconds);
  const ok=await deliver(page,id,result.suggestion,null);
  report(!result.suggestion?'本轮无建议':ok===true?'灰字已显示':ok==='cached'?'已暂存，等待删空':'建议已过期',
    {trigger,seconds,usage:result.usage});
  sync();
});
async function poll(page){
  if(closing||!page.wake)return;
  if(page.polling){page.again=true;return}
  page.polling=true;
  try{
    const r=await invoke(page,id=>window.__agyTab?.owner===id?window.__agyTab.collect():{install:true});
    if(r?.state==='outside'){
      if(page.mounted!==null){
        page.mounted=null;
        if(![...pages.values()].some(p=>p.mounted))report('等待对话');
      }
      return;
    }
    const editor=r?.install?await invoke(page,install,page.wake,snapshot()):r?.mounted;
    if(typeof editor==='boolean'&&(r?.install||editor!==page.mounted)){
      page.mounted=editor;
      if(editor)report('已挂载');
      else if(![...pages.values()].some(p=>p.mounted))report('等待输入框');
    }
    if(r?.events?.length){
      const before=local.rev;
      for(const e of r.events)local.update(e);
      if(local.rev!==before)sync();
    }
    const req=r?.request;
    if(req){
      const {id,messages,selection}=req;
      if(!selection?.name || selection.name.length>80 || typeof id!=='string')return;
      if(!Array.isArray(messages)||messages.length>20||!messages.every(m=>['user','assistant'].includes(m.role)&&typeof m.text==='string'&&m.text.length<=900))return;
      void queue.push({page,req,discard:()=>deliver(page,id,null,'已跳过旧请求').catch(()=>{})});
    }
  }catch{page.c.close()}
  finally{
    page.polling=false;
    if(page.again){page.again=false;setTimeout(()=>poll(page),40)}
  }
}

async function main(){
  report('等待 Antigravity');
  let next=0,lastSeen=Date.now();
  while(owns()&&!closing){
    if(Date.now()>next){
      next=Date.now()+4500;
      for(const t of await discover()){
        if(pages.has(t.socket))continue;
        try{
          const c=await connect(t);
          pages.set(t.socket,{t,c});
          const page=pages.get(t.socket);
          c.on('close',()=>pages.delete(t.socket));
          page.wake='__agtWake'+randomUUID().replaceAll('-','');
          c.on('Runtime.bindingCalled',({name})=>{
            if(name===page.wake)void poll(page);
          });
          await c.call('Runtime.enable');
          await c.call('Runtime.addBinding',{name:page.wake});
        }catch{pages.get(t.socket)?.c.close()}
      }
    }
    if(pages.size)lastSeen=Date.now();
    else if(Date.now()-lastSeen>90000)break;
    for(const page of pages.values())void poll(page);
    await delay(2200);
  }
  closing=true;
  await Promise.allSettled([...pages.values()].map(async page=>{
    try{await invoke(page,id=>{if(window.__agyTab?.owner===id)window.__agyTab.destroy()})}
    finally{page.c.close()}
  }));
  clearTimeout(idle);child?.stdin.end();
  if(owns())fs.unlinkSync(lock);
  report('已停止');
}
process.on('SIGTERM',()=>{closing=true});
process.on('SIGINT',()=>{closing=true});
main().catch(()=>{report('宿主退出');process.exit(1)});
