'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {spawn,execFile}=require('node:child_process');
const {randomUUID}=require('node:crypto');
const {discover,connect,inWorkbench}=require('./cdp');
const install=require('./runtime');
const {Local,Latest,Suggestions,GoalMemory,forModel}=require('./local');
const {Background}=require('./background');
const {SavedSuggestions}=require('./cache');
const ROOT=path.resolve(__dirname,'..');
const dir=path.join(os.homedir(),'.gemini','antigravity','plugin_data','agy-tab');
fs.mkdirSync(dir,{recursive:true});
const local=new Local(dir),limits=new Map();
const background=()=>local.prefs.background&&local.prefs.mode==='auto';
function snapshot(){
  return {...local.public(),cacheError:saved.failed,customPrompt:fs.existsSync(path.join(ROOT,'codex-5.3.txt'))};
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
const saved=new SavedSuggestions(dir,local);
const bg=new Background(undefined,saved.jobs);
const prevHistory=new Map(),goals=new GoalMemory();
function owns(){try{return fs.readFileSync(lock,'utf8')===String(process.pid)}catch{return false}}
function fail(proc){
  if(proc!==child)return;
  child=null;proc.stdin.end();
  if(waiting){waiting(null)}
  setTimeout(()=>{if(proc.exitCode===null)proc.kill()},8000).unref();
}
function start(){
  const proc=spawn('python',['-B','-u',path.join(__dirname,'predictor.py'),'--live'],
    {cwd:ROOT,windowsHide:true,stdio:['pipe','pipe','ignore'],env:{...process.env,PYTHONUTF8:'1'}});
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
function predict(messages,selection,prevSuggestion=null,review=null,pastUsers=null,draftTrace=null){
  clearTimeout(idle);
  const proc=child||start();
  report('预测中',{model:selection.name,promptMode:local.prefs.promptMode,level:selection.level,usage:null,seconds:null,
    setupSeconds:null,promptSeconds:null,resume:null});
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
    const payload={messages,selection,promptMode:local.prefs.promptMode,examples:local.examples(messages)};
    if(pastUsers?.length)payload.pastUsers=pastUsers;
    if(draftTrace)payload.draftTrace=draftTrace;
    if(prevSuggestion)payload.prevSuggestion=prevSuggestion;
    if(review)payload.review=review;
    proc.stdin.write(JSON.stringify(payload)+'\n');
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
async function runJob({page,req}){
  const {id,messages,selection,trigger}=req;
  if(closing||page.c.closed)return;
  if(req.chat&&page.cache.inflight.get(req.chat)!==id)return;
  const actual=process.argv.includes('--test-sonnet-low')?{name:'Claude Sonnet 5.5',level:'low'}:
    forModel(selection,local.prefs.policy,local.prefs.model);
  const key=actual.name;
  const limit=limits.get(key);
  if(limit?.until>Date.now() && trigger!=='手动'){
    return deliver(page,id,null,'当前模型暂停中');
  }
  let valid;
  if(req.background){
    valid=background()&&!!page.cache.background.match(req.chat,req.turn);
  }else{
    const state=await invoke(page,(o,id,chat)=>window.__agyTab?.owner===o&&window.__agyTab.ready(id,chat),id,req.chat);
    valid=state===true||((state==='away'||state?.state==='outside')&&req.trigger==='自动'&&!!req.chat&&background()&&page.cache.inflight.get(req.chat)===id);
  }
  if(valid!==true)return deliver(page,id,null,'输入状态已变化');
  if(closing||local.prefs.mode==='off'||(trigger==='自动'&&local.prefs.mode!=='auto'))return deliver(page,id,null,'已暂停');
  const start=Date.now();
  if(req.review&&(trigger!=='手动'||req.background||local.prefs.promptMode!=='plus'||
      typeof req.review!=='string'||req.review.length>480))return deliver(page,id,null,'审阅已过期');
  const previous=page.cache.lastFor(req.chat);
  const plus=local.prefs.promptMode==='plus';
  const trace=plus?page.cache.traceFor(req.chat):null;
  const pastUsers=plus?goals.before(req,previous,trace):null;
  const result=await predict(messages,actual,req.review?null:previous,req.review,pastUsers,req.review?null:trace);
  if(!result||result.error){
    const count=(limit?.count||0)+1;
    const quota=result?.error==='quota';
    const until=Date.now()+((quota||count>=2)?3600000:60000);
    limits.set(key,{count,until});
    const msg=quota?'额度或速率受限':result?.error||'预测失败';
    report(msg,{resume:new Date(until).toISOString(),seconds:(Date.now()-start)/1000});
    if(page.cache.chat===req.chat){
      page.cache.finish(req);
      void page.cache.replay(true).catch(()=>{});
    }
    return deliver(page,id,null,msg);
  }
  limits.delete(key);
  const seconds=(Date.now()-start)/1000;
  local.record(id,actual,seconds);
  const ok=await page.cache.deliver(req,result.suggestion,background());
  report(!result.suggestion?'本轮无建议':ok===true?'灰字已显示':ok==='background'?'后台建议已暂存':ok==='cached'?'已暂存，等待显示':'建议已过期',
    {trigger,seconds,setupSeconds:result.setupSeconds,promptSeconds:result.promptSeconds,usage:result.usage});
  sync();
}
const queue=new Latest(async job=>{
  try{await runJob(job)}finally{job.page.cache.finish(job.req)}
});
function enqueue(page,req){
  const demote=!req.background&&req.trigger==='自动'&&!!req.chat&&background();
  void queue.push({page,req,demote,discard:()=>{
    page.cache.finish(req);
    if(!req.background)return deliver(page,req.id,null,'已跳过旧请求').catch(()=>{});
  }});
}
function checkBackground(page,user){
  if(!background()||closing||page.c.closed)return;
  const active=new Set([...pages.values()].map(p=>p.cache.chat).filter(Boolean));
  const occupied=new Set([...pages.values()].filter(p=>p.cache.occupied&&p.cache.chat).map(p=>p.cache.chat));
  const probe=user?{chat:page.cache.chat,user}:null;
  const req=page.cache.background.next(active,Date.now(),occupied,local.prefs.promptMode==='natural',probe);
  if(!req)return;
  const target=[...pages.values()].find(p=>p.cache.chat===req.chat)||page;
  target.cache.begin(req);
  if(target.cache.chat===req.chat)void target.cache.replay().catch(()=>{});
  enqueue(target,req);
}
// 工作台只可请求打开系统选择器，不能指定路径。助手消息及链接不会触发读盘。
function pickDeck(page,token){
  if(local.prefs.promptMode!=='plus'||local.prefs.mode==='off'||typeof token!=='string'||token.length>64)return;
  const reply=result=>invoke(page,(o,t,r)=>window.__agyTab?.owner===o&&window.__agyTab.deckResult(t,r),
    token,result).catch(()=>{});
  if(page.picker)return void reply({error:true});
  page.picker=execFile('python',['-B',path.join(__dirname,'deck.py')],
    {windowsHide:true,cwd:ROOT,timeout:120000,maxBuffer:16384,env:{...process.env,PYTHONUTF8:'1'}},
    (err,out)=>{
      page.picker=null;
      if(closing||page.c.closed)return;
      let result={error:true};
      try{if(!err)result=JSON.parse(out)}catch{}
      void reply(result);
    });
}
async function poll(page){
  if(closing||!page.wake)return;
  if(page.polling){page.again=true;return}
  page.polling=true;
  try{
    const r=await page.cache.collect(background());
    page.lastPoll=Date.now();
    if(r?.state==='outside'){
      if(page.mounted!==null){
        page.mounted=null;
        if(![...pages.values()].some(p=>p.mounted))report('等待对话');
      }
      checkBackground(page);return;
    }
    const editor=r?.install?await invoke(page,install,page.wake,snapshot()):r?.mounted;
    if(typeof editor==='boolean'&&(r?.install||editor!==page.mounted)){
      page.mounted=editor;
      if(editor)report('已挂载');
      else if(![...pages.values()].some(p=>p.mounted))report('等待输入框');
    }
    if(r?.events?.length){
      const before=local.rev;
      for(const e of r.events){
        if(['forget','watch','unwatch','overlap','typed'].includes(e.type))continue;
        if(e.type==='pickDeck'){pickDeck(page,e.token);continue}
        if(e.type==='clearCache'||e.type==='clearSamples'||(e.type==='settings'&&e.key!=='prefix')){
          goals.clear();
          for(const other of pages.values())other.cache.clear();
        }
        local.update(e);
        if(e.type==='clearStats')saved.changed();
      }
      if(local.rev!==before)sync();
    }
    const req=r?.request;
    if(req){
      const {id,messages,selection}=req;
      if(!selection?.name || selection.name.length>80 || typeof id!=='string')return;
      if(!Array.isArray(messages)||messages.length>20||!messages.every(m=>['user','assistant'].includes(m.role)&&typeof m.text==='string'&&m.text.length<=900&&!m.silent))return;
      if(req.pastUsers!==undefined&&(!Array.isArray(req.pastUsers)||req.pastUsers.length>48||
          !req.pastUsers.every(s=>typeof s==='string'&&s.length<=900)))return;
      enqueue(page,req);
    }
    if(!r?.install)checkBackground(page,r?.probe);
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
          page.cache=new Suggestions((fn,...args)=>invoke(page,fn,...args),bg,saved,prevHistory);
          c.on('close',()=>{page.picker?.kill();pages.delete(t.socket)});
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
    const now=Date.now(),hasBg=background()&&bg.jobs.size>0;
    for(const page of pages.values()){
      if(hasBg||page.mounted!==true||!page.lastPoll||now-page.lastPoll>=8000)void poll(page);
    }
    await delay(2200);
  }
  closing=true;
  await Promise.allSettled([...pages.values()].map(async page=>{
    page.picker?.kill();
    try{await invoke(page,id=>{if(window.__agyTab?.owner===id)window.__agyTab.destroy()})}
    finally{page.c.close()}
  }));
  clearTimeout(idle);child?.stdin.end();
  await saved.flush();
  if(owns())fs.unlinkSync(lock);
  report('已停止');
}
process.on('SIGTERM',()=>{closing=true});
process.on('SIGINT',()=>{closing=true});
main().catch(()=>{report('宿主退出');process.exit(1)});
