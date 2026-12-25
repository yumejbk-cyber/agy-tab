'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {Local,Latest,Suggestions,filter,forModel}=require('./local');
const {Background}=require('./background');
const {SavedSuggestions}=require('./cache');
function make(t){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'tab-unit-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  return new Local(dir);
}
test('关闭不采集，开启只收口语，按场景优先，样本不回传界面',t=>{
  const l=make(t);
  l.sample('先试试看吧~','失败');
  assert.equal(l.samples.length,0);
  l.update({type:'settings',key:'learn',value:true});
  for(const v of ['密码是秘密','请访问https://example.com','我的邮箱abc@xyz','嗯，123','D:\\文件','多行\n试试','路径/foo'])assert.equal(filter(v),false);
  l.sample('先试试看吧~','失败');l.sample('好耶','完成');l.sample('好耶','完成');
  l.update({type:'settings',key:'mode',value:'off'});l.sample('暂停时别收录','完成');
  assert.equal(l.samples.length,2);l.update({type:'settings',key:'mode',value:'auto'});
  assert.equal(l.examples([{text:'遇到错误'}])[0],'先试试看吧~');
  assert.ok(!JSON.stringify(l.public()).includes('好耶'));
  l.update({type:'settings',key:'learn',value:false});
  assert.deepEqual(l.examples([{text:'失败'}]),[]);
  const fresh=new Local(path.dirname(l.file));
  assert.equal(fresh.samples.length,2);fresh.update({type:'clearSamples'});
  assert.equal(new Local(path.dirname(l.file)).samples.length,0);
});
test('跨模型分组，重复显示、重复采纳、未展示都不重复记数',t=>{
  const l=make(t);
  l.record('A',{name:'Sonnet',level:'low'},1);
  l.record('B',{name:'Sonnet',level:'high'},2);
  for(const type of ['direct','shown','shown','edited','direct'])l.update({id:'A',type,saved:4});
  assert.deepEqual(l.public().stats[0],{name:'Sonnet · 低',calls:1,shown:1,direct:0,edited:1,saved:4,seconds:1});
  assert.equal(l.public().stats.length,2);
  l.update({type:'clearStats'});l.update({type:'shown',id:'B'});assert.equal(l.public().stats.length,0);
});
test('预测强度独立切换，原有低强度设置和固定 Sonnet 兼容',t=>{
  const l=make(t);
  const s={name:'Gemini Hydrogen',level:'high'};
  assert.deepEqual(forModel(s,'follow'),s);
  for(const level of ['low','medium','high','xhigh']){
    l.update({type:'settings',key:'policy',value:level});
    assert.equal(new Local(path.dirname(l.file)).prefs.policy,level);
    assert.deepEqual(forModel(s,level),{name:s.name,level});
    assert.equal(s.level,'high');
  }
  fs.writeFileSync(l.file,JSON.stringify({prefs:{policy:'sonnet'}}));
  const legacy=new Local(path.dirname(l.file));
  assert.deepEqual(forModel(s,legacy.prefs.policy,legacy.prefs.model),{name:'Claude Sonnet 5.5',level:'low'});
  l.update({type:'settings',key:'model',value:'Gemini Carbon'});
  assert.equal(l.prefs.policy,'low');
  l.update({type:'settings',key:'model',value:'Gemini Neon'});
  const fresh=new Local(path.dirname(l.file));
  assert.deepEqual(forModel({name:'Claude Opus 5.5',level:'high'},fresh.prefs.policy,fresh.prefs.model),{name:'Gemini Neon',level:'low'});
  assert.deepEqual(forModel(s,'low','Orchestrator (Carbon)'),{name:'Orchestrator (Carbon)',level:undefined});
  fs.writeFileSync(l.file,JSON.stringify({prefs:{model:'未知模型'}}));
  assert.equal(new Local(path.dirname(l.file)).prefs.mode,'off');
});
test('默认使用原句版，保留用户保存的调整版，忽略未知选项',t=>{
  const l=make(t);
  assert.equal(l.public().prefs.promptMode,'base');
  l.update({type:'settings',key:'promptMode',value:'tuned'});
  l.update({type:'settings',key:'promptMode',value:'unknown'});
  assert.equal(new Local(path.dirname(l.file)).prefs.promptMode,'tuned');
  assert.equal(l.prefs.policy,'follow');
});
test('全局 32 条按访问淘汰，跨重启和一年仍可恢复，统计去重，清空后不回写',async t=>{
  const l=make(t),dir=path.dirname(l.file);
  const disk=new SavedSuggestions(dir,l),cache=new Suggestions(null,undefined,disk);
  const other=new Suggestions(null,undefined,disk);
  const chat=n=>'/c/01234567-aaaa-bbbb-cccc-'+String(n).padStart(12,'0');
  const selection={name:'Gemini Neon',level:'low'},text='私有预测内容'.repeat(40);
  const save=n=>{
    const id='预测编号-'+n;
    l.record(id,selection,1);l.update({type:'shown',id});
    cache.save(chat(n),{id,turn:'123.456/789.012',selection},text,true);
  };
  for(let n=0;n<32;n++)save(n);
  assert.equal(other.get(chat(0)).text,text);
  save(32);
  assert.equal(disk.get(chat(1)),undefined);
  await disk.flush();
  assert.equal(disk.failed,false);
  const bytes=fs.readFileSync(disk.file);
  assert.ok(!bytes.includes('私有预测内容')&&!bytes.includes(chat(0)));
  const nextYear=Date.now()+366*86400000;
  t.mock.method(Date,'now',()=>nextYear);
  const fresh=new Local(dir),loaded=new SavedSuggestions(dir,fresh);
  assert.equal(loaded.size,32);assert.equal(loaded.get(chat(0)).text,text);
  assert.equal(loaded.get(chat(1)),undefined);
  const id=loaded.get(chat(0)).id;
  fresh.update({type:'shown',id});fresh.update({type:'direct',id,saved:3});
  assert.equal(fresh.public().stats[0].shown,33);
  assert.equal(fresh.public().stats[0].direct,1);
  loaded.changed();const writing=loaded.flush();loaded.clear();await writing;
  assert.ok(!fs.existsSync(disk.file));assert.equal(new SavedSuggestions(dir,fresh).size,0);
  console.log('32 条各 240 字的加密缓存大小',bytes.length,'字节');
});
test('损坏的缓存不影响启动，配置不一致时不重放，丢弃操作可持久保存',async t=>{
  const l=make(t),dir=path.dirname(l.file);
  const file=path.join(dir,'suggestions.bin');
  fs.writeFileSync(file,'损坏的缓存');
  const saved=new SavedSuggestions(dir,l);
  assert.equal(saved.size,0);assert.ok(saved.failed);
  const cache=new Suggestions(null,undefined,saved),chat='/c/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
  const put=()=>cache.save(chat,{id:'a',turn:'b',selection:{name:'当前模型'}},'草稿',false);
  put();await saved.flush();
  assert.equal(new SavedSuggestions(dir,l).size,1);
  cache.update({type:'forget',id:'a'});await saved.flush();
  assert.equal(new SavedSuggestions(dir,l).size,0);
  put();await saved.flush();
  l.update({type:'settings',key:'model',value:'Gemini Neon'});
  assert.equal(new SavedSuggestions(dir,l).size,0);
});
test('执行期间只保留最后一项',async()=>{
  let release;const delay=new Promise(r=>release=r),calls=[],skipped=[];
  const q=new Latest(async j=>{calls.push(j.id);await delay});
  const push=id=>q.push({id,discard:()=>skipped.push(id)});
  const done=push(1);push(2);push(3);release();await done;
  assert.deepEqual(calls,[1,3]);assert.deepEqual(skipped,[2]);
});
test('后台仅认发过的新一轮，排除路径越界、旧历史、半行、工具中间步骤和已改动的答复',t=>{
  const l=make(t),dir=path.dirname(l.file),bg=new Background(dir);
  assert.equal(l.prefs.background,false);
  l.update({type:'settings',key:'background',value:true});
  assert.equal(new Local(dir).prefs.background,true);
  const chat='/c/aaaa1111-2222-3333-4444-555566667777',at=Date.now();
  const folder=path.join(dir,chat.slice(3),'.system_generated','logs');
  fs.mkdirSync(folder,{recursive:true});
  const file=path.join(folder,'transcript.jsonl');
  const saved={type:'USER_INPUT',step_index:2,source:'USER_EXPLICIT',status:'DONE',created_at:new Date(at).toISOString(),
    content:'<USER_REQUEST>\n测试一轮\n</USER_REQUEST>\n环境数据'};
  const answer={type:'PLANNER_RESPONSE',step_index:3,source:'MODEL',status:'DONE',
    content:'**完成** [说明](https://example.com)\n~~~私有代码~~~'.replaceAll('~~~','\x60\x60\x60'),thinking:'内部内容'};
  const write=(u,b,extra='')=>fs.writeFileSync(file,[u,b].map(x=>JSON.stringify(x)).join('\n')+'\n'+extra);
  const input={chat,value:'测试一轮',at,selection:{name:'Gemini Neon',level:'high'}};
  let now=at+4000;
  const next=active=>bg.next(active,now+=2000);
  bg.track({...input,chat:'/c/../../'},at);assert.equal(bg.jobs.size,0);
  write(saved,answer);
  assert.equal(next(),undefined);
  bg.track(input,at);
  assert.equal(next(chat),undefined);
  write({...saved,created_at:new Date(at-8000).toISOString()},answer);assert.equal(next(),undefined);
  write(saved,{...answer,tool_calls:[{}]});assert.equal(next(),undefined);
  write(saved,answer,'{"type":');assert.equal(next(),undefined);
  write(saved,{...answer,status:'RUNNING'});assert.equal(next(),undefined);
  write(saved,answer);
  const req=next();
  assert.deepEqual(req.messages,[{role:'user',text:'测试一轮'},{role:'assistant',text:'**完成** 说明'}]);
  assert.equal(next(),undefined);
  assert.deepEqual(bg.match(chat,req.turn),{user:'测试一轮',prefix:'完成说明'});
  write(saved,{...answer,content:'完成，但有变化'});assert.equal(bg.match(chat,req.turn),undefined);
  bg.track({...input,value:'另一个问题'},at);assert.equal(next(),undefined);
  assert.equal(bg.jobs.size,0);
  assert.equal(fs.readFileSync(l.file,'utf8').includes('测试一轮'),false);
});
test('排队时前台优先，后台同一对话只保留最近一轮',async()=>{
  let release;const delay=new Promise(r=>release=r),calls=[],skipped=[];
  const q=new Latest(async j=>{calls.push(j.id);await delay});
  const push=(id,chat)=>q.push({id,req:{chat,background:!!chat},discard:()=>skipped.push(id)});
  const done=push(1);push(2,'A');push(3,'A');push(4,'B');push(5);release();await done;
  assert.deepEqual(calls,[1,5,3,4]);assert.deepEqual(skipped,[2]);
});
