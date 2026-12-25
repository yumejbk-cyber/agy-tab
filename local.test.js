'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {Local,Latest,Suggestions,filter,forModel}=require('./local');
const {Background}=require('./background');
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
  assert.deepEqual(forModel(s,'sonnet'),{name:'Claude Sonnet 5.5',level:'low'});
});
test('默认使用原句版，保留用户保存的调整版，忽略未知选项',t=>{
  const l=make(t);
  assert.equal(l.public().prefs.promptMode,'base');
  l.update({type:'settings',key:'promptMode',value:'tuned'});
  l.update({type:'settings',key:'promptMode',value:'unknown'});
  assert.equal(new Local(path.dirname(l.file)).prefs.promptMode,'tuned');
  assert.equal(l.prefs.policy,'follow');
});
test('每个窗口最多 32 条，按访问淘汰，一小时过期，读取不续期',t=>{
  const cache=new Suggestions(),other=new Suggestions();
  const start=Date.now();
  let now=start;
  t.mock.method(Date,'now',()=>now);
  const save=id=>cache.save('c'+id,{id,turn:'本轮',selection:{name:'测试'}},'建议'+id,true);
  for(let i=0;i<32;i++)save(i);
  assert.equal(other.get('c0'),undefined);
  assert.equal(cache.get('c0').text,'建议0');
  save(32);
  assert.equal(cache.get('c1'),undefined);
  now+=3599999;assert.ok(cache.get('c0'));
  now+=1;assert.equal(cache.get('c0'),undefined);
  assert.equal(cache.items.size,0);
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
