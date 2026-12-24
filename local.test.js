'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {Local,Latest,filter,forModel}=require('./local');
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
test('跟随、同模型低强度、固定 Sonnet',()=>{
  const s={name:'Gemini Hydrogen',level:'high'};
  assert.deepEqual(forModel(s,'follow'),s);
  assert.deepEqual(forModel(s,'low'),{name:s.name,level:'low'});
  assert.deepEqual(forModel(s,'sonnet'),{name:'Claude Sonnet 5.5',level:'low'});
});
test('旧安装默认调整版，原句版持久化，忽略未知选项',t=>{
  const l=make(t);
  assert.equal(l.public().prefs.promptMode,'tuned');
  l.update({type:'settings',key:'promptMode',value:'base'});
  l.update({type:'settings',key:'promptMode',value:'unknown'});
  assert.equal(new Local(path.dirname(l.file)).prefs.promptMode,'base');
  assert.equal(l.prefs.policy,'follow');
});
test('执行期间只保留最后一项',async()=>{
  let release;const delay=new Promise(r=>release=r),calls=[],skipped=[];
  const q=new Latest(async j=>{calls.push(j.id);await delay});
  const push=id=>q.push({id,discard:()=>skipped.push(id)});
  const done=push(1);push(2);push(3);release();await done;
  assert.deepEqual(calls,[1,3]);assert.deepEqual(skipped,[2]);
});
