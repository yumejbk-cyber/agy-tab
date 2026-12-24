'use strict';
const fs=require('node:fs'), path=require('node:path');
const defaults={mode:'auto',promptMode:'tuned',policy:'follow',learn:false,prefix:true};
const allowed={promptMode:['base','tuned'],mode:['auto','manual','off'],policy:['follow','low','sonnet'],learn:[true,false],prefix:[true,false]};
function filter(text){
  // 仅收短口语，尽量排除地址、账号、编号、项目路径、链接和凭据。
  return typeof text==='string' && text.length>=2 && text.length<=48 &&
    /^[\p{Script=Han}a-zA-Z ~～，。！？、…,.!?]+$/u.test(text) &&
    /[\p{Script=Han}]/u.test(text) &&
    !/(?:密码|秘钥|密钥|地址|电话|邮箱|姓名|身份证|银行卡|隐私|验证码|账号|口令|令牌|个人信息|住址|登录|token|secret|password|https?|[a-z]{8})/i.test(text);
}
function category(s){
  if(/错误|失败|报错|异常|没成功|不行|卡住|没法/.test(s))return '排查';
  if(/建议|方案|选择|推荐|是否|同意|可以吗|要不要/.test(s))return '选择';
  if(/验证|测试|实测|检查|确认|依据/.test(s))return '验证';
  if(/完成|成功|做好|已改|交付/.test(s))return '完成';
  return '普通';
}
function forModel(s,policy){
  if(policy==='sonnet')return {name:'Claude Sonnet 5.5',level:'low'};
  return {name:s.name,level:policy==='low'?'low':s.level};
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
    this.samples=Array.isArray(value?.samples)?value.samples.filter(x=>filter(x?.text)).slice(-60):[];
    this.stats=new Map(Object.entries(value?.stats||{}));
    this.rev=1;
  }
  save(){
    const tmp=this.file+'.tmp';
    fs.writeFileSync(tmp,JSON.stringify({prefs:this.prefs,samples:this.samples,stats:Object.fromEntries(this.stats)}),{mode:0o600});
    fs.renameSync(tmp,this.file);
    this.rev++;
  }
  public(){
    return {rev:this.rev,prefs:{...this.prefs},count:this.samples.length,stats:[...this.stats].map(([name,s])=>({name,...s}))};
  }
  sample(text,topic){
    if(this.prefs.mode==='off'||!this.prefs.learn||!filter(text))return;
    this.samples=this.samples.filter(x=>x.text!==text).slice(-59);
    this.samples.push({text,topic:category(topic)});
    this.save();
  }
  examples(rows){
    if(!this.prefs.learn)return [];
    const topic=category(rows.at(-1).text);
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
// 单进程串行。等待时只保留最近一条，启动前重新询问页面。
class Latest {
  constructor(run){ this.run=run;this.queued=null;this.busy=false }
  async push(job){
    if(this.queued)this.queued.discard();
    this.queued=job;
    if(this.busy)return;
    this.busy=true;
    try{
      while(this.queued){
        const next=this.queued;this.queued=null;
        try{await this.run(next)}catch{next.discard()}
      }
    }finally{this.busy=false}
  }
}
module.exports={Local,Latest,filter,forModel,category,label};
