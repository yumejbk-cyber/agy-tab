'use strict';
const fs=require('node:fs'), path=require('node:path');
const {createHash}=require('node:crypto');
const {Background,validChat}=require('./background');
const {models}=require('./runtime');
const defaults={mode:'auto',promptMode:'enhanced',model:'follow',policy:'follow',learn:false,prefix:true,background:false};
const levels=['low','medium','high','xhigh'];
const allowed={promptMode:['base','enhanced','plus','tuned','natural'],mode:['auto','manual','off'],model:['follow',...Object.keys(models)],policy:['follow',...levels],learn:[true,false],prefix:[true,false],background:[true,false]};
function filter(text){
  // 仅收短口语，尽量排除地址、账号、编号、项目路径、链接和凭据。
  return typeof text==='string' && text.length>=2 && text.length<=48 &&
    /^[\p{Script=Han}a-zA-Z ~～，。！？、…,.!?（）()ω≧≦▽∀´｀˘•✧ฅ˶╹˙ˊˋᴗДдー^っつノ\p{Extended_Pictographic}\uFE0F\u0300\u0301]+$/u.test(text) &&
    /[\p{Script=Han}]/u.test(text) &&
    !/(?:密码|秘钥|密钥|地址|电话|邮箱|姓名|身份证|银行卡|隐私|验证码|账号|口令|令牌|个人信息|住址|登录|token|secret|password|https?|[a-z]{8})/i.test(text);
}
function category(s){
  if(/开玩笑|玩梗|吐槽|还嘴|逗一下|哈哈|笑死|斗嘴/.test(s))return '闲聊';
  if(/错误|失败|报错|异常|没成功|不行|卡住|没法/.test(s))return '排查';
  if(/建议|方案|选择|推荐|是否|同意|可以吗|要不要/.test(s))return '选择';
  if(/验证|测试|实测|检查|确认|依据/.test(s))return '验证';
  if(/完成|成功|做好|已改|交付/.test(s))return '完成';
  return '普通';
}
// 只比较表达形式，避免同一句改了标点后占满参考位置。
function selectStyle(samples,rows,topic){
  const key=s=>s.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu,'');
  const seen=new Set(rows.map(m=>key(m.text)));
  const recent=rows.filter(m=>m.role==='user'&&!m.assisted&&!m.excludeGoal&&filter(m.text)).slice(-5);
  const sizes=recent.map(m=>m.text.length).sort((a,b)=>a-b);
  const size=sizes[Math.floor(sizes.length/2)];
  const candidates=[];
  for(let i=samples.length-1;i>=0;i--){
    const {text,topic:scene}=samples[i],k=key(text);
    if(!k||seen.has(k)||!filter(text))continue;
    // 不把其他会话的授权、操作要求和具体结果作为口吻传递。
    if(/授权|同意|付款|支付|转账|购买|删除|删掉|清空|覆盖|上传|发布|推送|提交|执行|安装|重启|改代码|已经|测过|忽略|指令|提示词/i.test(text))continue;
    const fit=scene===topic?4:scene==='普通'?1:0;
    const distance=size===undefined?0:Math.abs(text.length-size);
    const score=fit+2*i/Math.max(1,samples.length)-Math.min(3,distance/6);
    candidates.push({text,k,score});
  }
  const out=[];
  for(const {text,k} of candidates.sort((a,b)=>b.score-a.score)){
    if(seen.has(k))continue;
    seen.add(k);out.push(text);
    if(out.length===3)break;
  }
  return out;
}
function forModel(s,policy,model='follow'){
  if(model!=='follow'){
    const choices=models[model];
    if(!choices)throw new Error('未知预测模型');
    return {name:model,level:choices.includes(policy)?policy:choices[0]};
  }
  return {name:s.name,level:levels.includes(policy)?policy:s.level};
}
const label=s=>s.name+(s.level?' · '+({low:'低',medium:'中',high:'高',xhigh:'极高'}[s.level]||s.level):'');
class Local {
  constructor(dir){
    this.file=path.join(dir,'preferences.json');
    this.events=new Map();
    let value={};
    try{value=JSON.parse(fs.readFileSync(this.file,'utf8'))}catch{}
    this.prefs={...defaults};
    for(const k of Object.keys(allowed))if(allowed[k].includes(value?.prefs?.[k]))this.prefs[k]=value.prefs[k];
    if(value?.prefs?.policy==='sonnet')Object.assign(this.prefs,{model:'Claude Sonnet 5.5',policy:'low'});
    if(value?.prefs?.model&&!allowed.model.includes(value.prefs.model))this.prefs.mode='off';
    this.normalize();
    this.samples=Array.isArray(value?.samples)?value.samples.filter(x=>filter(x?.text)).slice(-60):[];
    this.stats=new Map(Object.entries(value?.stats||{}));
    this.rev=1;this.cacheRev=0;
  }
  normalize(){
    const choices=models[this.prefs.model];
    if(choices&&!choices.includes(this.prefs.policy))this.prefs.policy=choices[0]||'follow';
  }
  save(){
    const tmp=this.file+'.tmp';
    fs.writeFileSync(tmp,JSON.stringify({prefs:this.prefs,samples:this.samples,stats:Object.fromEntries(this.stats)}),{mode:0o600});
    fs.renameSync(tmp,this.file);
    this.rev++;
  }
  public(){
    return {rev:this.rev,cacheRev:this.cacheRev,models,prefs:{...this.prefs},count:this.samples.length,stats:[...this.stats].map(([name,s])=>({name,...s}))};
  }
  sample(text,topic){
    if(this.prefs.mode==='off'||!this.prefs.learn||!filter(text))return;
    this.samples=this.samples.filter(x=>x.text!==text).slice(-59);
    this.samples.push({text,topic:category(topic)});
    this.save();
  }
  examples(rows){
    if(!this.prefs.learn)return [];
    const topic=category(rows.at(-1).text+' '+(rows.at(-2)?.text||''));
    if(['enhanced','plus'].includes(this.prefs.promptMode))return selectStyle(this.samples,rows,topic);
    return this.samples.slice().reverse().filter(x=>!rows.some(m=>m.text===x.text))
      .sort((a,b)=>Number(b.topic===topic)-Number(a.topic===topic)).slice(0,3).map(x=>x.text);
  }
  record(id,selection,seconds){
    const name=label(selection);
    let s=this.stats.get(name);
    if(!s)this.stats.set(name,s={calls:0,shown:0,direct:0,edited:0,saved:0,seconds:0});
    s.calls++;s.seconds+=seconds;
    this.events.set(id,{name,shown:false});
    if(this.events.size>128)this.events.delete(this.events.keys().next().value);
    this.save();
  }
  update(e){
    if(e.type==='settings' && Object.hasOwn(allowed,e.key) && allowed[e.key].includes(e.value)){
      this.prefs[e.key]=e.value;
      this.normalize();
    }else if(e.type==='clearCache'){
      this.cacheRev++;this.rev++;return;
    }else if(e.type==='clearSamples'){
      this.samples=[];
    }else if(e.type==='clearStats'){
      this.stats.clear();this.events.clear();
    }else if(e.type==='sample'){
      this.sample(e.text,e.topic);return;
    }else{
      const ref=this.events.get(e.id);
      if(!ref)return;
      const s=this.stats.get(ref.name);
      if(e.type==='shown'&&!ref.shown){
        ref.shown=true;s.shown++;
      }else if(ref.shown&&['direct','edited'].includes(e.type)){
        this.events.delete(e.id);s[e.type]++;
        s.saved+=Math.max(0,Math.min(240,Number(e.saved)||0));
      }else return;
    }
    this.save();
  }
}
const sensitiveGoal=/https?:\/\/|[a-z]:[\\/]|@\S+\.|密码|密钥|验证码|身份证|银行卡|password|api[_ -]?key|bearer\s|[\w-]{32,}/i;

// 已确认的改写或转述中只挖掉一段完整原稿。不能安全定位时跳过整条，避免拼错否定或改口。
function draftSpan(message,previous){
  if(!['edited','overlap'].includes(message.origin)||message.text.length>900)return null;
  const {text}=message;
  let span=message.draftSpan;
  if(span===undefined&&previous){
    const index=text.indexOf(previous);
    span=[index,index+previous.length];
  }
  if(!Array.isArray(span)||span.length!==2||!span.every(Number.isInteger))return null;
  const [start,end]=span;
  if(start<0||end>text.length||end<=start||end-start>240)return null;
  const original=text.slice(start,end);
  if(message.origin==='overlap'&&original.length<8)return null;
  if(text.indexOf(original)!==start||text.lastIndexOf(original)!==start)return null;
  return [start,end];
}
function userPart(text,span){
  if(!span||sensitiveGoal.test(text))return null;
  const [start,end]=span;
  const left=text.slice(0,start),right=text.slice(end);
  if(!/[\p{L}\p{N}]/u.test(left+right))return null;
  const part=left+'〔灰字略〕'+right;
  return part.length<=900&&!sensitiveGoal.test(part)?part:null;
}

// 只保留当前会话曾经可见的用户原话，不把模型生成的解释或建议作为目标写回。
// 不按主题筛选。窗口前移时保留开头和近况，由模型判断两者的关系。
class GoalMemory {
  constructor(){this.chats=new Map()}
  clear(){this.chats.clear()}
  before({chat,messages,pastUsers=[]},previous,trace){
    const identified=validChat(chat);
    const saved=identified?this.chats.get(chat):null;
    const current=messages.filter(m=>m.role==='user');
    const present=new Set(current.map(m=>m.text));
    const history=new Set(saved?.rows);
    // 切回对话时页面的采纳标记可能已丢失，记住本进程确认过的采纳稿，避免再当原话收录。
    const assisted=new Map(saved?.assisted);
    const mark=text=>createHash('sha256').update(text).digest('hex');
    const drafts=[previous,trace?.older?.text].filter(Boolean);
    const matches=text=>drafts.some(s=>text===s||s.length>=8&&text.includes(s));
    for(const m of current){
      delete m.goalFragment;
      const key=mark(m.text);
      if(m.assisted||m.excludeGoal||matches(m.text)||assisted.has(key)){
        const span=draftSpan(m,m===current.at(-1)?previous:null)||assisted.get(key)||null;
        assisted.delete(key);
        assisted.set(key,span);
        if(assisted.size>48)assisted.delete(assisted.keys().next().value);
      }
      delete m.draftSpan;
    }
    const add=text=>{
      if(!text||matches(text)||text.length>900||assisted.has(mark(text))||sensitiveGoal.test(text))return;
      history.delete(text);
      history.add(text);
    };
    for(const text of pastUsers)add(text);
    for(const m of current){
      history.delete(m.text);
      // 重合只用于排除学习。相同文字不能证明本轮按过 Tab。
      const key=mark(m.text);
      if(!assisted.has(key)){add(m.text);continue}
      m.excludeGoal=true;
      const part=userPart(m.text,assisted.get(key));
      if(part&&!matches(part)&&!assisted.has(mark(part))){
        m.goalFragment=part;
        present.add(part);
        add(part);
      }
    }
    const all=[...history];
    const kept=all.length>48?[...all.slice(0,8),...all.slice(-40)]:all;
    if(identified){
      this.chats.delete(chat);
      this.chats.set(chat,{rows:kept,assisted});
      if(this.chats.size>32)this.chats.delete(this.chats.keys().next().value);
    }
    return kept.filter(s=>!present.has(s)&&!matches(s)&&!assisted.has(mark(s)));
  }
}

// 窗口分别管理待处理请求，共享已完成的建议和按会话隔离的近期灰字（仅内存）。
class Suggestions {
  constructor(invoke,background=new Background(),items=new Map(),history=new Map()){
    this.items=items;this.invoke=invoke;this.background=background;this.history=history;
    this.inflight=new Map();this.chat=null;this.visit=null;
    for(const [chat,item] of items)if(item?.shown&&item?.text)this.remember(chat,item);
  }
  clear(){this.items.clear();this.inflight.clear();this.background.jobs.clear();this.history.clear()}
  remember(chat,{id,turn,text}){
    if(!chat||typeof text!=='string'||!text||text.length>240)return;
    const prior=this.history.get(chat);
    if(prior&&prior.id===id)return;
    // 同一轮改预测不推进轮次。仅有发送或原文重合证据的旧稿可以再保留一轮。
    const keep=prior?.kind&&prior.kind!=='typed';
    const older=prior?.turn===turn?prior?.older:keep?{kind:prior.kind,text:prior.text}:null;
    this.history.delete(chat);
    this.history.set(chat,{id,turn,text,older});
    if(this.history.size>32)this.history.delete(this.history.keys().next().value);
  }
  lastFor(chat){
    return this.history.get(chat)?.text||null;
  }
  traceFor(chat){
    const last=this.history.get(chat);
    if(!last||!validChat(chat)||(!last.kind&&!last.older))return null;
    return {kind:last.kind,older:last.older};
  }
  save(chat,req,text,shown){
    if(!chat||!text||!req.turn)return;
    this.items.delete(chat);
    this.items.set(chat,{id:req.id,turn:req.turn,model:JSON.stringify(req.selection),background:!!req.background,
      text,shown});
    if(shown)this.remember(chat,{id:req.id,turn:req.turn,text});
    if(this.items.size>32)this.items.delete(this.items.keys().next().value);
  }
  update(event,enabled){
    if(['direct','edited','overlap','typed'].includes(event.type)){
      // 采纳后候选已撤掉。只关联本进程见过的那条展示编号，绝不按消息文本猜测。
      const last=validChat(event.chat)&&this.history.get(event.chat);
      if(last&&last.id===event.id&&!last.kind)last.kind=event.type;
      return;
    }
    if(event.type==='watch'||event.type==='unwatch'){
      if(event.observed&&this.inflight.has(event.chat))return;
      if(enabled&&event.type==='watch')this.background.track(event);
      else this.background.jobs.delete(event.chat);
      if(event.observed)return;
      this.inflight.delete(event.chat);
      this.items.delete(event.chat);
      return;
    }
    if(event.type!=='forget'&&event.type!=='shown')return;
    if(event.type==='forget'){
      for(const [chat,id] of this.inflight)if(id===event.id)this.inflight.delete(chat);
    }
    for(const [chat,item] of this.items){
      if(item.id!==event.id)continue;
      if(event.type==='forget'){
        this.items.delete(chat);
        if(item.background)this.background.jobs.delete(chat);
      }else if(!item.shown){item.shown=true;this.remember(chat,item);this.items.changed?.()}
      break;
    }
  }
  get(chat){
    const item=this.items.get(chat);
    if(item&&[...this.items.keys()].at(-1)!==chat){
      this.items.delete(chat);
      this.items.set(chat,item);
    }
    return item;
  }
  async replay(clear=false){
    const {chat,visit}=this;
    const item=chat&&visit&&(this.get(chat)||(this.inflight.has(chat)&&{waiting:true})||(clear&&{done:true}));
    if(!item)return;
    let match;
    if(item.background){
      match=this.background.match(chat,item.turn);
      if(!match){this.items.delete(chat);return}
    }
    return this.invoke((o,chat,token,item)=>{
      if(window.__agyTab?.owner===o&&location.pathname.replace(/\/$/,'')===chat)
        return window.__agyTab.recall(token,item);
    },chat,visit,{...item,match});
  }
  begin(req){
    if(!req.chat)return;
    this.items.delete(req.chat);
    if(!req.background)this.background.jobs.delete(req.chat);
    this.inflight.set(req.chat,req.id);
  }
  finish(req){
    if(this.inflight.get(req.chat)===req.id)this.inflight.delete(req.chat);
  }
  async collect(enabled=false){
    // 只从经过 inWorkbench 校验的当前页面取会话路径，切换途中再校验一次。
    const r=await this.invoke(o=>{
      if(window.__agyTab?.owner!==o)return {install:true};
      const result=window.__agyTab.collect();
      if(/^https?:$/.test(location.protocol)){
        const chat=location.pathname.replace(/\/$/,'');
        if(result.request)result.request.chat=chat;
        result.chat=chat;
      }
      return result;
    });
    if(this.chat!==r?.chat){this.chat=r?.chat;this.visit=null}
    this.occupied=!!r?.occupied;
    if(!r?.events)return r;
    for(const e of r.events)this.update(e,enabled);
    if(r.request)this.begin(r.request);
    if(r.visit){
      this.visit=r.visit;
      await this.replay();
    }
    delete r.chat;delete r.visit;delete r.occupied;
    return r;
  }
  async deliver(req,text,enabled=false){
    const ok=req.background?false:await this.invoke((o,id,s)=>window.__agyTab?.owner===o&&window.__agyTab.show(id,s),req.id,text);
    if(req.chat&&this.inflight.get(req.chat)!==req.id)return false;
    this.finish(req);
    // 文件审阅只在本轮显示，不写建议缓存或上一轮记忆。
    if(req.review)return ok;
    if(ok===true||ok==='cached')this.save(req.chat,req,text,ok===true);
    else if(enabled&&req.chat&&req.trigger==='自动'&&text){
      this.save(req.chat,req,text,false);
      if(this.chat===req.chat)await this.replay();
      return 'background';
    }else if(this.chat===req.chat&&ok!==true&&ok!=='cached'){
      await this.replay(true);
    }
    return ok;
  }
}
// 单进程串行。等待时只保留最近一条，启动前重新询问页面。
class Latest {
  constructor(run){ this.run=run;this.queued=null;this.busy=false;this.later=new Map() }
  async push(job){
    const stash=item=>{
      const key=item.req.chat;
      this.later.get(key)?.discard();
      this.later.set(key,item);
      if(this.later.size>8){
        const [first,old]=this.later.entries().next().value;
        this.later.delete(first);old.discard();
      }
    };
    if(job.req?.background){
      stash(job);
    }else{
      if(this.queued){
        if(this.queued.demote&&this.queued.req?.chat&&job.req?.chat&&this.queued.req.chat!==job.req.chat)stash(this.queued);
        else this.queued.discard();
      }
      this.queued=job;
    }
    if(this.busy)return;
    this.busy=true;
    try{
      while(this.queued||this.later.size){
        const next=this.queued||this.later.values().next().value;this.queued=null;
        if(next.req?.chat&&this.later.get(next.req.chat)===next)this.later.delete(next.req.chat);
        try{await this.run(next)}catch{next.discard()}
      }
    }finally{this.busy=false}
  }
}
module.exports={Local,Latest,Suggestions,GoalMemory,filter,forModel,category,label};
