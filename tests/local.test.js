'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {Local,Latest,Suggestions,GoalMemory,filter,forModel}=require('../src/local');
const {Background}=require('../src/background');
const {SavedSuggestions}=require('../src/cache');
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
  for(const v of ['好呀～( •̀ ω •́ )✧','行吧喵🐱','好耶(≧▽≦)'])assert.equal(filter(v),true,v);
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
test('Plus 的旧话来自同一会话，前台与后台共享，不混入助手或采纳稿',()=>{
  const memory=new GoalMemory(),chat='/c/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
  const user=text=>({role:'user',text}),response={role:'assistant',text:'助手的提议'};
  const first={chat,pastUsers:['第一件事','密码 abc','同一句'],messages:[
    user('同一句'),response,user('原来的方向'),response,{...user('采纳过'),assisted:true},user('刚才的灰字'),response]};
  assert.deepEqual(memory.before(first,'刚才的灰字'),['第一件事']);
  const later={chat,messages:[user('换一个方向'),response],background:true};
  assert.deepEqual(memory.before({...later,chat:'/c/bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'}),[]);
  assert.deepEqual(memory.before(later),['第一件事','同一句','原来的方向']);
  assert.deepEqual(memory.before({...later,pastUsers:['采纳过','刚才的灰字']}),['第一件事','同一句','原来的方向']);
  memory.clear();
  assert.deepEqual(memory.before(later),[]);
  memory.before({...first,chat:undefined});
  assert.deepEqual(memory.before({...later,chat:undefined}),[]);
});
test('Plus 长对话滑窗与一次读入一致，旧记录受会话数和单会话条数约束',()=>{
  const mem=new GoalMemory(),chat='/c/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
  const rows=Array.from({length:65},(_,i)=>({role:'user',text:'第'+i+'条'}));
  for(let n=1;n<rows.length;n++)mem.before({chat,messages:rows.slice(0,n).slice(-10)});
  const messages=rows.slice(-10);
  const result=mem.before({chat,messages});
  const cold=new GoalMemory().before({chat,messages,pastUsers:rows.slice(0,-10).map(r=>r.text)});
  assert.deepEqual(result,cold);
  assert.equal(result[0],'第0条');
  assert.equal(result.at(-1),'第54条');
  assert.equal(mem.chats.get(chat).rows.length,48);
  for(let i=0;i<32;i++)mem.before({chat:chat.slice(0,-2)+String(i).padStart(2,'0'),messages});
  assert.equal(mem.chats.size,32);
  assert.equal(mem.chats.has(chat),false);
});
test('文件线索得到的建议不写缓存和历史',async()=>{
  const cache=new Suggestions(async()=>true);
  const req={id:'once',chat:'fake',turn:'turn',review:'本轮测试',selection:{name:'test'},trigger:'手动'};
  cache.begin(req);
  assert.equal(await cache.deliver(req,'建议',true),true);
  assert.equal(cache.items.size,0);
  assert.equal(cache.lastFor(req.chat),null);
  assert.equal(cache.inflight.size,0);
});
test('Plus 只记两条有依据的灰字，跨窗口按会话和展示编号确认，改写不误当原样采纳',()=>{
  const chat='/c/11111111-2222-3333-4444-555566667777',other='/c/11111111-2222-3333-4444-555566668888';
  const shared=new Map(),a=new Suggestions(async()=>true,undefined,new Map(),shared),
    b=new Suggestions(async()=>true,undefined,new Map(),shared);
  const save=(id,turn,text,shown=true)=>a.save(chat,{id,turn,selection:{}},text,shown);
  save('d1','t1','不显示就不记',false);
  a.update({type:'direct',id:'d1',chat});
  assert.equal(b.lastFor(chat),null);
  a.update({type:'shown',id:'d1'});
  a.update({type:'direct',id:'d1',chat:other});
  assert.equal(b.traceFor(chat),null);
  a.update({type:'forget',id:'d1'});
  a.update({type:'edited',id:'d1',chat});
  assert.equal(b.traceFor(chat).kind,'edited');
  assert.equal(b.traceFor(other),null);
  save('d2','t2','灰字的第二句');
  a.update({type:'direct',id:'d1',chat});
  assert.deepEqual(b.traceFor(chat),{kind:undefined,older:{text:'不显示就不记',kind:'edited'}});
  save('d3','t2','同轮手动重新生成');
  assert.equal(b.traceFor(chat).older.kind,'edited');
  a.update({type:'overlap',id:'d3',chat});
  save('d4','t3','新的一句');
  assert.deepEqual(b.traceFor(chat).older,{text:'同轮手动重新生成',kind:'overlap'});
  assert.ok(!JSON.stringify([...shared]).includes('不显示就不记'));
  save('d5','t4','继续后退场');
  assert.equal(b.traceFor(chat),null);
  b.clear();
  assert.equal(a.lastFor(chat),null);
});
test('Plus 不以重复文字推断采纳，不把转述和改写收进长期目标',()=>{
  const mem=new GoalMemory(),chat='/c/11111111-2222-3333-4444-555566667777';
  const draft='这是刚才展示过的台词',older='这是上上次展示过的灰字';
  const manual={role:'user',text:draft,origin:'typed'};
  const edited={role:'user',text:'这是改过的台词',origin:'edited',assisted:true};
  const rows=[manual,edited,{role:'user',text:'引号里是'+draft},{role:'assistant',text:'行'}];
  mem.before({chat,messages:rows,pastUsers:['想做个视频','它刚说'+older]},draft,{older:{text:older,kind:'overlap'}});
  assert.equal(manual.origin,'typed');
  assert.equal(manual.assisted,undefined);
  const next={chat,messages:[{role:'user',text:'现在剪开头'}],pastUsers:[edited.text]};
  assert.deepEqual(mem.before(next),['想做个视频']);
});
test('Plus 保留转述两侧和改写新增的字，不把原稿放回早期目标',()=>{
  const chat='/c/11111111-2222-3333-4444-555566667777';
  const other=chat.replace('7777','8888');
  const draft='原来的安排照旧全部公开';
  for(const [origin,left,right] of [
    ['overlap','它说「','」，我不同意。只做纸质讲义。'],
    ['edited','',' 改主意了，先不要发。'],
    ['edited','我不赞成这个安排：',''],
    ['edited','🐈','，我想再看一遍。']
  ]){
    const text=left+draft+right,part=left+'〔灰字略〕'+right;
    const mem=new GoalMemory(),m={role:'user',text,origin,assisted:true};
    m.draftSpan=[left.length,left.length+draft.length];
    assert.deepEqual(mem.before({chat,messages:[m]}),[]);
    assert.equal(m.draftSpan,undefined);
    assert.equal(m.goalFragment,part);
    const back={role:'user',text};
    assert.deepEqual(mem.before({chat,messages:[back]}),[]);
    assert.equal(back.goalFragment,part);
    assert.equal(back.origin,undefined);
    const later={chat,messages:[{role:'user',text:'再看下一页'}],background:true};
    assert.deepEqual(mem.before({...later,chat:other}),[]);
    assert.deepEqual(mem.before({...later,pastUsers:[text]}),[part]);
    mem.clear();
    assert.deepEqual(mem.before(later),[]);
  }
});
test('Plus 跳过重复、无法定位、仅标点、敏感及伪造的补充',()=>{
  const chat='/c/11111111-2222-3333-4444-555566667777',draft='这段文字来自一条补全';
  for(const [text,span] of [[draft+draft,undefined],['改到只剩三个字',undefined],
    [draft+'。',undefined],[draft+'密码123',undefined],[draft+' https://example.org',undefined],
    [draft+'补充',[-2,8]],[draft+'补充',[0,2000]],[draft+'补充',[0,1.5]]]){
    const mem=new GoalMemory();
    const m={role:'user',text,origin:'edited',assisted:true,draftSpan:span,goalFragment:'伪造内容'};
    mem.before({chat,messages:[m]},draft);
    assert.equal(m.goalFragment,undefined);
    assert.deepEqual(mem.before({chat,messages:[]}),[]);
  }
});
test('只有同会话同编号的手打确认能关联到灰字，不把手打当作角色台词延续',()=>{
  const chat='/c/11111111-2222-3333-4444-555566667777',cache=new Suggestions(async()=>true);
  cache.save(chat,{id:'one',turn:'t1',selection:{}},'手打的原文',true);
  cache.update({type:'typed',chat,id:'wrong'});
  assert.equal(cache.traceFor(chat),null);
  cache.update({type:'typed',chat,id:'one'});
  assert.equal(cache.traceFor(chat).kind,'typed');
  cache.save(chat,{id:'two',turn:'t2',selection:{}},'下一句',true);
  assert.equal(cache.traceFor(chat),null);
});
test('默认使用原句增强版，保留已选的原句版和调整版，忽略未知选项',t=>{
  const l=make(t);
  assert.equal(l.public().prefs.promptMode,'enhanced');
  l.update({type:'settings',key:'promptMode',value:'base'});
  assert.equal(new Local(path.dirname(l.file)).prefs.promptMode,'base');
  l.update({type:'settings',key:'promptMode',value:'tuned'});
  l.update({type:'settings',key:'promptMode',value:'unknown'});
  assert.equal(new Local(path.dirname(l.file)).prefs.promptMode,'tuned');
  assert.equal(l.prefs.policy,'follow');
});
test('原句增强版保留原句版选项与样本，按场景和句长选择，去掉重复与授权',t=>{
  const l=make(t);
  l.update({type:'settings',key:'learn',value:true});
  const rows=[{role:'user',text:'有进展嘛～'},{role:'assistant',text:'完成了'}];
  for(const s of ['先看看','好耶～','这件事情可以帮忙再详细说一下吗','已经改完了','直接发布吧','好耶！','有进展嘛！'])l.sample(s,'完成了');
  l.update({type:'settings',key:'promptMode',value:'base'});
  const base=l.examples(rows);
  assert.deepEqual(base,['有进展嘛！','好耶！','直接发布吧']);
  l.update({type:'settings',key:'promptMode',value:'enhanced'});
  assert.equal(new Local(path.dirname(l.file)).prefs.promptMode,'enhanced');
  assert.deepEqual(l.examples(rows),['好耶！','先看看','这件事情可以帮忙再详细说一下吗']);
  l.update({type:'settings',key:'promptMode',value:'base'});
  assert.deepEqual(l.examples(rows),base);
  l.update({type:'settings',key:'learn',value:false});
  l.update({type:'settings',key:'promptMode',value:'enhanced'});
  assert.deepEqual(l.examples(rows),[]);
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
test('开启后台预测时，排队中被切走的前台自动请求降级入后台队列而不丢弃',async()=>{
  let release;const delay=new Promise(r=>release=r),calls=[],skipped=[];
  const q=new Latest(async j=>{calls.push(j.id);await delay});
  const done=q.push({id:1,req:{chat:'/c/a',background:false},discard:()=>skipped.push(1)});
  q.push({id:2,demote:true,req:{chat:'/c/b',background:false},discard:()=>skipped.push(2)});
  q.push({id:3,demote:true,req:{chat:'/c/c',background:false},discard:()=>skipped.push(3)});
  release();await done;
  assert.deepEqual(calls,[1,3,2]);assert.deepEqual(skipped,[]);
});
test('后台跳过未回调的过渡汇报，多行消息、中途观察、超 512KB 日志与续写均可命中',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'tab-bg-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const bg=new Background(dir),chat='/c/bbbb1111-2222-3333-4444-555566667777',at=Date.now();
  const folder=path.join(dir,chat.slice(3),'.system_generated','logs');
  fs.mkdirSync(folder,{recursive:true});
  const file=path.join(folder,'transcript.jsonl');
  const write=(rows,mtime)=>fs.writeFileSync(file,rows.map(x=>JSON.stringify(x)).join('\n')+'\n')||
    (mtime&&fs.utimesSync(file,mtime/1000,mtime/1000));
  const u={type:'USER_INPUT',step_index:2,source:'USER_EXPLICIT',status:'DONE',created_at:new Date(at).toISOString(),
    content:'<USER_REQUEST>\n第一行\n第二行\n</USER_REQUEST>'};
  const running={type:'GENERIC',step_index:3,source:'MODEL',status:'RUNNING',content:'Tool is running as a background task'};
  const interim={type:'PLANNER_RESPONSE',step_index:4,source:'MODEL',status:'DONE',content:'正在渲染，马上就好'};
  const wake={type:'SYSTEM_MESSAGE',step_index:5,source:'SYSTEM',status:'DONE',content:'done'};
  const big={type:'GENERIC',step_index:6,source:'MODEL',status:'DONE',content:'x'.repeat(600*1024)};
  const final1={type:'PLANNER_RESPONSE',step_index:7,source:'MODEL',status:'DONE',content:'```js\n1\n```\n真正完成了。'};
  const final2={type:'PLANNER_RESPONSE',step_index:9,source:'MODEL',status:'DONE',content:'补充校验也完成了。'};
  // 模拟 Lexical textContent 把两行粘连成无空格字符串
  bg.track({chat,value:'第一行第二行',at,selection:{name:'Gemini Neon',level:'low'}},at);
  // 中途切回瞄一眼（40 秒后 observed），不应覆盖原始 at 或跳过
  bg.track({chat,value:'第一行第二行',at:at+40000,observed:true,selection:{name:'Gemini Neon',level:'low'}},at+40000);
  assert.equal(bg.jobs.get(chat).at,at);
  let now=at+50000;
  write([u,running,interim],now-2000);
  assert.equal(bg.next('/c/other',now),undefined);
  assert.equal(bg.jobs.size,1,'过渡汇报应跳过并保留监控');
  // 真正完成且单轮日志超过 512KB
  write([u,running,interim,wake,big,final1],now);
  now+=2000;
  const req1=bg.next('/c/other',now);
  assert.ok(req1,'超过 512KB 且含历史 RUNNING 行时应命中最终回复');
  assert.equal(req1.messages[0].text,'第一行 第二行');
  assert.equal(req1.messages[1].text,'真正完成了。');
  assert.deepEqual(bg.match(chat,req1.turn),{user:'第一行第二行',prefix:'真正完成了'});
  assert.equal(bg.next('/c/other',now+2000),undefined,'同一最终回复不重复触发');
  // 同一轮后续再次唤醒输出新回复，仍可更新
  write([u,running,interim,wake,final1,{...wake,step_index:8},final2],now+3000);
  const req2=bg.next('/c/other',now+5000);
  assert.ok(req2&&req2.turn!==req1.turn);
  assert.equal(req2.messages[1].text,'补充校验也完成了。');
  // 新建长耗时对话在提问 60 秒后才被 observed，回复落盘晚于观察时刻时仍应命中
  const chat2='/c/cccc1111-2222-3333-4444-555566667777';
  const f2=path.join(dir,chat2.slice(3),'.system_generated','logs','transcript.jsonl');
  fs.mkdirSync(path.dirname(f2),{recursive:true});
  const obsAt=at+60000;
  bg.track({chat:chat2,value:'长任务问题',at:obsAt,observed:true,selection:{name:'Gemini Neon',level:'low'}},obsAt);
  fs.writeFileSync(f2,[
    {type:'USER_INPUT',step_index:0,source:'USER_EXPLICIT',status:'DONE',created_at:new Date(at).toISOString(),content:'<USER_REQUEST>长任务问题</USER_REQUEST>'},
    {type:'PLANNER_RESPONSE',step_index:1,source:'MODEL',status:'DONE',content:'长任务修复完毕。'}
  ].map(x=>JSON.stringify(x)).join('\n')+'\n');
  fs.utimesSync(f2,(obsAt+5000)/1000,(obsAt+5000)/1000);
  const req3=bg.next('/c/other',obsAt+8000);
  assert.equal(req3?.chat,chat2);
});
test('后台匹配兼容有序列表、图片、HTML 注释、GFM Alert 与文件链接',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'tab-md-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const bg=new Background(dir),chat='/c/dddd1111-2222-3333-4444-555566667777',at=Date.now();
  const folder=path.join(dir,chat.slice(3),'.system_generated','logs');
  fs.mkdirSync(folder,{recursive:true});
  const file=path.join(folder,'transcript.jsonl');
  bg.track({chat,value:'帮我检查一下',at,selection:{name:'Gemini Neon',level:'low'}},at);
  fs.writeFileSync(file,[
    {type:'USER_INPUT',step_index:0,source:'USER_EXPLICIT',status:'DONE',created_at:new Date(at).toISOString(),content:'<USER_REQUEST>帮我检查一下</USER_REQUEST>'},
    {type:'PLANNER_RESPONSE',step_index:1,source:'MODEL',status:'DONE',content:'<!-- 注释 -->\n![示意图](demo.png)\n> [!NOTE]\n1. 检查 [host.js](file:///d:/host.js) 完成\n| a | b |\n|---|---|\n```js\n1\n```'}
  ].map(x=>JSON.stringify(x)).join('\n')+'\n');
  const req=bg.next('/c/other',at+4000);
  assert.ok(req);
  assert.equal(req.messages[1].text,'> [!NOTE] 1. 检查 host.js 完成');
  assert.deepEqual(bg.match(chat,req.turn),{user:'帮我检查一下',prefix:'检查hostjs完成'});
});
test('后台空建议清理等待提示，forget 同步移除对应后台监控',async()=>{
  const calls=[];
  const bg=new Background();
  const chat='/c/eeee1111-2222-3333-4444-555566667777',at=Date.now();
  bg.track({chat,value:'你好',at,selection:{name:'Gemini Neon',level:'low'}},at);
  const cache=new Suggestions((fn,...args)=>{calls.push(args);return true},bg);
  cache.chat=chat;cache.visit='tok-1';
  const req={id:'r1',chat,turn:'t1',trigger:'自动',background:true,selection:{name:'Gemini Neon',level:'low'}};
  cache.begin(req);
  assert.equal(bg.jobs.size,1,'后台 begin 保留监控以便后续续写更新');
  assert.equal(await cache.deliver(req,null,true),false);
  assert.equal(calls.at(-1)[2].done,true,'空建议应通知当前页清理等待提示');
  cache.save(chat,req,'好的',true);
  cache.update({type:'forget',id:'r1'},true);
  assert.equal(cache.items.size,0);
  assert.equal(bg.jobs.size,0,'丢弃后台建议后应同步清理监控');
});
test('后台待测任务加密持久化，重启后无缝续盯，清空与改设置同步清除',async t=>{
  const l=make(t),dir=path.dirname(l.file);
  l.update({type:'settings',key:'background',value:true});
  const saved=new SavedSuggestions(dir,l),bg=new Background(dir,saved.jobs);
  const chat='/c/ffff1111-2222-3333-4444-555566667777',at=Date.now();
  const folder=path.join(dir,chat.slice(3),'.system_generated','logs');
  fs.mkdirSync(folder,{recursive:true});
  const file=path.join(folder,'transcript.jsonl');
  bg.track({chat,value:'重启前发出的隐私提问',at,selection:{name:'Gemini Neon',level:'low'}},at);
  assert.equal(bg.next(new Set(['/c/other']),at+500),undefined);
  await saved.flush();
  assert.ok(fs.existsSync(saved.file));
  const raw=fs.readFileSync(saved.file);
  assert.ok(!raw.includes('重启前发出的隐私提问')&&!raw.includes(chat),'磁盘文件不得含明文问题或会话路径');
  // 模拟进程重启，仅从磁盘恢复 jobs
  const l2=new Local(dir),saved2=new SavedSuggestions(dir,l2),bg2=new Background(dir,saved2.jobs);
  assert.equal(saved2.jobs.size,1);
  assert.equal(saved2.jobs.get(chat).away,true);
  fs.writeFileSync(file,[
    {type:'USER_INPUT',step_index:0,source:'USER_EXPLICIT',status:'DONE',created_at:new Date(at).toISOString(),content:'<USER_REQUEST>重启前发出的隐私提问</USER_REQUEST>'},
    {type:'PLANNER_RESPONSE',step_index:1,source:'MODEL',status:'DONE',content:'重启后回复完成了。'}
  ].map(x=>JSON.stringify(x)).join('\n')+'\n');
  const req=bg2.next(new Set(['/c/other']),at+4000);
  assert.equal(req?.chat,chat,'重启后应能继续命中后台回复');
  assert.equal(req?.messages[1].text,'重启后回复完成了。');
  // 超过一小时过期的任务重启后自动忽略
  t.mock.method(Date,'now',()=>at+3700000);
  assert.equal(new SavedSuggestions(dir,l2).jobs.size,0);
  saved2.clear();
  assert.equal(saved2.jobs.size,0);
  assert.ok(!fs.existsSync(saved2.file));
});

test('活人版只认本轮明确完成的空回复，排除误判、旧记录和重复请求',t=>{
  const l=make(t),dir=path.dirname(l.file),bg=new Background(dir);
  l.update({type:'settings',key:'promptMode',value:'natural'});
  assert.equal(new Local(dir).prefs.promptMode,'natural');
  const chat='/c/aaaa1111-2222-3333-4444-555566667777',at=Date.now();
  const folder=path.join(dir,chat.slice(3),'.system_generated','logs');
  fs.mkdirSync(folder,{recursive:true});
  const user='先别说话',ask={type:'USER_INPUT',step_index:2,source:'USER_EXPLICIT',status:'DONE',
    created_at:new Date(at).toISOString(),content:'<USER_REQUEST>'+user+'</USER_REQUEST>'};
  const answer={type:'PLANNER_RESPONSE',step_index:3,source:'MODEL',status:'DONE',content:''};
  const write=(...rows)=>fs.writeFileSync(path.join(folder,'transcript.jsonl'),rows.map(x=>JSON.stringify(x)).join('\n')+'\n');
  const input={chat,value:user,at,selection:{name:'Gemini Neon',level:'medium'}};
  let now=at;
  const probe=(value=user)=>bg.next(chat,now+=2000,true,true,{chat,user:value});
  bg.track(input,at);
  write(ask,answer);
  assert.equal(bg.next(chat,now+=2000,true,false,{chat,user}),undefined);
  assert.equal(probe('不同的发言'),undefined);
  for(const patch of [{error:'失败'},{status:'RUNNING'},{cancelled:true},{images:[{}]},{content:' ' + '\x60\x60\x60代码\x60\x60\x60'},
    {content:'|只有表格|'},{tool_calls:[{}]},{content:'<!--遮住了-->'},{content:'有回复'}]){
    write(ask,{...answer,...patch});assert.equal(probe(),undefined);
  }
  write(ask,{type:'GENERIC',status:'RUNNING'},answer);assert.equal(probe(),undefined);
  write(ask,answer);
  const req=probe();
  assert.deepEqual(req.messages.at(-1),{role:'assistant',text:'',silent:true});
  assert.deepEqual(bg.match(chat,req.turn),{user,silent:true});
  assert.equal(probe(),undefined);
  write(ask,{...answer,content:'刚才漏了'});assert.equal(bg.match(chat,req.turn),undefined);
  bg.track({...input,at:at+10000},at+10000);
  write(ask,answer);assert.equal(probe(),undefined);
});

test('同对话记住上一轮已展示预测，不串对话，清空时同步清除',()=>{
  const s=new Suggestions(async()=>true);
  const c1='/c/11111111-2222-3333-4444-555566667777',c2='/c/22222222-2222-3333-4444-555566667777';
  const req={id:'r1',turn:'t1',selection:{name:'Gemini Neon',level:'medium'}};
  s.save(c1,req,'未展示先不记',false);
  assert.equal(s.lastFor(c1),null);
  s.update({type:'shown',id:'r1'});
  assert.equal(s.lastFor(c1),'未展示先不记');
  assert.equal(s.lastFor(c2),null);
  // 发送新消息或丢弃旧候选（forget）时仍保留上一轮已展示预测供下一轮参考
  s.update({type:'forget',id:'r1'});
  assert.equal(s.lastFor(c1),'未展示先不记');
  s.save(c1,{...req,id:'r2',turn:'t2'},'这一轮直接展示',true);
  assert.equal(s.lastFor(c1),'这一轮直接展示');
  s.clear();
  assert.equal(s.lastFor(c1),null);
});
