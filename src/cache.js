'use strict';
const fs=require('node:fs'),path=require('node:path');
const {spawnSync,execFile}=require('node:child_process');
const script=path.join(__dirname,'protect.py');
const options={windowsHide:true,encoding:'buffer',timeout:5000,maxBuffer:512*1024};
function seal(input){
  return new Promise((resolve,reject)=>{
    const child=execFile('python',['-B',script,'seal'],options,(error,data)=>{
      if(error||!data?.length)reject(error||new Error('未生成缓存'));
      else resolve(data);
    });
    child.stdin.on('error',reject);
    child.stdin.end(input);
  });
}

class TrackedMap extends Map {
  constructor(onChange){super();this.onChange=onChange}
  changed(){this.onChange?.()}
  set(k,v){super.set(k,v);this.onChange?.();return this}
  delete(k){if(!super.delete(k))return false;this.onChange?.();return true}
  clear(){if(!this.size)return;super.clear();this.onChange?.()}
}

// 整个插件共享 32 条建议与最多 16 条后台待测跟踪。读取命中走内存，连续操作合并为一次异步加密写入。
class SavedSuggestions extends Map {
  constructor(dir,local){
    super();
    this.file=path.join(dir,'suggestions.bin');
    this.local=local;
    this.jobs=new TrackedMap(()=>this.changed());
    this.failed=false;this.generation=0;this.dirty=false;this.lastPayload=null;
    if(!fs.existsSync(this.file))return;
    try{
      if(fs.statSync(this.file).size>options.maxBuffer)throw new Error('文件过大');
      const r=spawnSync('python',['-B',script,'open'],{...options,input:fs.readFileSync(this.file)});
      if(r.status!==0)throw new Error('无法读取缓存');
      const saved=JSON.parse(r.stdout);
      if(saved.version!==1||saved.profile!==this.profile()||local.prefs.mode==='off')return this.clear();
      for(const [chat,item] of (saved.entries||[]).slice(-32)){
        if(!/^\/c\/[a-f0-9-]{36}$/i.test(chat)||typeof item?.id!=='string'||typeof item.text!=='string'||
           item.text.length>240||!item.text||typeof item.turn!=='string'||typeof item.model!=='string')continue;
        super.set(chat,item);
        if(item.statsName&&local.stats.has(item.statsName))
          local.events.set(item.id,{name:item.statsName,shown:!!item.shown});
      }
      if(local.prefs.mode==='auto'&&local.prefs.background&&Array.isArray(saved.jobs)){
        const now=Date.now();
        for(const [chat,job] of saved.jobs.slice(-16)){
          if(!/^\/c\/[a-f0-9-]{36}$/i.test(chat)||typeof job?.user!=='string'||!/^[a-f0-9]{64}$/i.test(job.user)||
             typeof job.selection?.name!=='string'||!job.selection.name||job.selection.name.length>80||
             !Number.isFinite(job.at)||!Number.isFinite(job.until)||job.until<=now||job.until>now+3660000)continue;
          Map.prototype.set.call(this.jobs,chat,{
            user:job.user,selection:job.selection,at:job.at,observed:!!job.observed,
            away:!!job.away,until:job.until,next:0,done:typeof job.done==='string'?job.done:null
          });
        }
      }
    }catch{this.failed=true}
  }
  profile(){
    const {model,policy,promptMode,learn,background}=this.local.prefs;
    return JSON.stringify([model,policy,promptMode,learn,background]);
  }
  changed(){
    this.generation++;this.dirty=true;
    clearTimeout(this.timer);
    this.timer=setTimeout(()=>void this.flush(),1500);
  }
  set(chat,item){
    super.delete(chat);
    super.set(chat,item);
    if(this.size>32)super.delete(this.keys().next().value);
    this.changed();return this;
  }
  delete(chat){
    if(!super.delete(chat))return false;
    this.changed();return true;
  }
  clear(){
    super.clear();Map.prototype.clear.call(this.jobs);this.generation++;this.dirty=false;this.lastPayload=null;
    clearTimeout(this.timer);
    try{fs.rmSync(this.file,{force:true});this.failed=false}catch{this.failed=true}
  }
  async flush(){
    clearTimeout(this.timer);
    if(this.writing)await this.writing;
    if(!this.dirty)return;
    const now=Date.now();
    for(const [chat,job] of this.jobs)if(!Number.isFinite(job?.until)||job.until<=now)Map.prototype.delete.call(this.jobs,chat);
    if(!this.size&&!this.jobs.size){this.clear();return}
    const generation=this.generation,tmp=this.file+'.tmp';
    this.dirty=false;
    this.writing=(async()=>{
      try{
        const entries=[...this].map(([chat,item])=>[chat,{...item,statsName:this.local.events.get(item.id)?.name}]);
        const jobs=this.local.prefs.mode==='auto'&&this.local.prefs.background?
          [...this.jobs].map(([chat,j])=>[chat,{user:j.user,selection:j.selection,at:j.at,observed:!!j.observed,away:!!j.away,until:j.until,done:j.done||null}]):[];
        const payload=JSON.stringify({version:1,profile:this.profile(),entries,jobs});
        if(payload===this.lastPayload&&fs.existsSync(this.file)){
          this.failed=false;
          return;
        }
        const encrypted=await seal(payload);
        if(generation!==this.generation)return;
        fs.writeFileSync(tmp,encrypted,{mode:0o600});
        fs.renameSync(tmp,this.file);
        this.lastPayload=payload;
        this.failed=false;
      }catch{
        this.lastPayload=null;
        this.failed=true;
        // 保存失败时不允许旧文件在下次启动时恢复已经丢弃的建议。
        for(const file of [tmp,this.file])try{fs.rmSync(file,{force:true})}catch{}
      }
    })();
    await this.writing;
  }
}
module.exports={SavedSuggestions};
