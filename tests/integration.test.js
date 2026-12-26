'use strict';
// 独立临时浏览器，只操作测试对话，不启动模型。
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),assert=require('node:assert/strict');
const {spawn}=require('node:child_process');
const {setTimeout:pause}=require('node:timers/promises');
const {connect,inWorkbench}=require('../src/cdp');
const {Suggestions}=require('../src/local');
const install=require('../src/runtime');
const ROOT=path.resolve(__dirname,'..');
const temp=fs.mkdtempSync(path.join(os.tmpdir(),'tab-lab-'));
const chrome=spawn('C:/Program Files/Google/Chrome/Application/chrome.exe',
  ['--headless','--disable-gpu','--no-first-run','--disable-background-networking','--remote-debugging-port=0',
  '--user-data-dir='+temp,'--window-size=620,860','--force-device-scale-factor=2','about:blank'],
  {windowsHide:true,stdio:'ignore'});
// 跑真实宿主、队列和工作台连接。子进程只看临时目录，预测器替换为固定答复。
async function hostTest({run,key,insert,move,focus,ghost,first,second,c}){
  const home=path.join(temp,'profile'),app=path.join(home,'Antigravity');
  const data=path.join(home,'.gemini','antigravity','plugin_data','agy-tab');
  const logsFor=url=>{
    const dir=path.join(home,'.gemini','antigravity','brain',url.split('/').at(-1),'.system_generated','logs');
    fs.mkdirSync(dir,{recursive:true});
    return path.join(dir,'transcript.jsonl');
  };
  const third=first.replace(/a+$/,'cccccccccccc');
  const log1=logsFor(first),log2=logsFor(second);
  const homeSrc=path.join(home,'src');
  for(const dir of [app,data,homeSrc])fs.mkdirSync(dir,{recursive:true});
  fs.copyFileSync(path.join(temp,'DevToolsActivePort'),path.join(app,'DevToolsActivePort'));
  for(const f of ['host.js','local.js','runtime.js','cdp.js','background.js','cache.js','protect.py'])fs.copyFileSync(path.join(ROOT,'src',f),path.join(homeSrc,f));
  fs.writeFileSync(path.join(data,'preferences.json'),JSON.stringify({prefs:{background:true,model:'Gemini Neon',policy:'low'}}));
  fs.writeFileSync(path.join(homeSrc,'predictor.py'),[
    'import json,sys,time',
    'for line in sys.stdin:',
    '    r=json.loads(line)',
    '    assert r["selection"]=={"name":"Gemini Neon","level":"low"} and r["promptMode"] in ("enhanced","natural","plus")',
    '    if r.get("review"): assert r["promptMode"]=="plus" and r["review"]=="第3页图示不连贯" and not r.get("prevSuggestion")',
    '    if r["promptMode"]!="plus": assert "pastUsers" not in r and "draftTrace" not in r',
    '    assert len(r["messages"])>=2',
    '    last=r["messages"][-1]["text"]',
    '    if last=="检查早期原话":',
    '        assert r["promptMode"]=="plus" and len(r["messages"])==20',
    '        assert r["pastUsers"]==["旧问题0","旧问题1"]',
    '    if last=="缓存已清空": assert "pastUsers" not in r and "draftTrace" not in r',
    '    if last.startswith("来源验证"):',
    '        m=r["messages"][-2]',
    '        k=last.split()[-1]',
    '        assert m["origin"]==k, m',
    '        d=r.get("draftTrace",{})',
    '        if k=="typed":',
    '            assert d["kind"]=="typed" and not m.get("assisted") and d["older"]["kind"]=="overlap"',
    '        else: assert d["kind"]==k and m["assisted"]',
    '        if k=="edited":',
    '            assert d["older"]=={"kind":"direct","text":"下一步呢"}',
    '            assert m["goalFragment"]=="〔灰字略〕我再补充几个字"',
    '        if k=="overlap": assert m["goalFragment"]=="我引用刚才的「〔灰字略〕」"',
    '        assert "draftSpan" not in m',
    '        if k=="overlap": assert d["older"]["kind"]=="edited"',
    '    if "慢一点" in last: time.sleep(1.5)',
    '    with open("calls","a") as f: f.write("1")',
    '    s=None if "无建议" in last else ("排完啦" if "排队二" in last else ("瞄完啦" if "瞄一眼" in last else ("续盯啦" if "重启续盯" in last else "下一步呢")))',
    '    if last.startswith("来源验证"): s="候选草稿的原文为"+k',
    '    print(json.dumps({"suggestion":s}),flush=True)'
  ].join('\n'));
  const startHost=()=>spawn(process.execPath,['-e','if(require("node:os").homedir()!==process.cwd())process.exit(2);require("./src/host")'],
    {cwd:home,env:{...process.env,APPDATA:home,LOCALAPPDATA:home,USERPROFILE:home,HOME:home},windowsHide:true,stdio:'ignore'});
  let child=startHost();
  async function stopHost(){
    fs.rmSync(path.join(data,'running'),{force:true});
    for(let i=0;i<50&&child.exitCode===null;i++)await pause(80);
    if(child.exitCode===null)child.kill();
  }
  const waitFor=async(fn,reason)=>{
    for(let i=0;i<120;i++){
      if(await fn())return;
      assert.equal(child.exitCode,null,'测试宿主提前退出');
      await pause(80);
    }
    assert.fail(reason);
  };
  const calls=()=>fs.existsSync(path.join(home,'calls'))?fs.readFileSync(path.join(home,'calls'),'utf8'):'';
  const hint=()=>run('document.querySelector(".agt-hint")?.textContent||""');
  try{
    await waitFor(()=>run('!!window.__agyTab'),'测试宿主未挂载');
    await pause(150);
    assert.equal(calls(),'');
    await focus();await insert('刚刚发出的问题');await key('Enter','Enter');
    await run('document.querySelector("[contenteditable]").innerHTML="<br>";true');
    await move(second);
    // 先写入后台任务进行中的过渡汇报，不应抢跑也不应删监控。
    const startedAt=new Date().toISOString();
    fs.writeFileSync(log1,[
      {step_index:2,type:'USER_INPUT',status:'DONE',source:'USER_EXPLICIT',content:'<USER_REQUEST>刚刚发出的问题</USER_REQUEST>',created_at:startedAt},
      {step_index:3,type:'GENERIC',status:'RUNNING',source:'MODEL',content:'Tool is running as a background task'},
      {step_index:4,type:'PLANNER_RESPONSE',status:'DONE',source:'MODEL',content:'正在处理，马上就好'}
    ].map(v=>JSON.stringify(v)).join('\n')+'\n');
    await pause(2600);
    assert.equal(calls(),'','过渡汇报不应触发后台预测');
    // 后台任务完成唤醒并写出最终回复，此时恰好预测一次。
    fs.writeFileSync(log1,[
      {step_index:2,type:'USER_INPUT',status:'DONE',source:'USER_EXPLICIT',content:'<USER_REQUEST>刚刚发出的问题</USER_REQUEST>',created_at:startedAt},
      {step_index:3,type:'GENERIC',status:'RUNNING',source:'MODEL',content:'Tool is running as a background task'},
      {step_index:4,type:'PLANNER_RESPONSE',status:'DONE',source:'MODEL',content:'正在处理，马上就好'},
      {step_index:5,type:'SYSTEM_MESSAGE',status:'DONE',source:'SYSTEM',content:'completed'},
      {step_index:6,type:'PLANNER_RESPONSE',status:'DONE',source:'MODEL',content:'检查完成。'}
    ].map(v=>JSON.stringify(v)).join('\n')+'\n');
    await waitFor(()=>calls()==='1','切走后应恰好预测一次');
    assert.equal(await ghost(),'');
    await move(first);
    await run('document.querySelector("[data-testid=user-message-content]").textContent="刚刚发出的问题";document.querySelector(".leading-relaxed p").textContent="检查完成。";true');
    await waitFor(async()=>await ghost()==='下一步呢','切回后没有找回后台结果');
    await move(second);await pause(100);assert.equal(await ghost(),'');
    await move(first);await waitFor(async()=>await ghost()==='下一步呢','第二次切回未命中');
    await waitFor(()=>Object.values(JSON.parse(fs.readFileSync(path.join(data,'preferences.json'),'utf8')).stats||{})[0]?.shown===1,'采纳统计未更新');
    assert.equal(calls(),'1');
    await stopHost();
    assert.equal(await ghost(),'');
    assert.ok(fs.existsSync(path.join(data,'suggestions.bin')));
    child=startHost();
    await waitFor(async()=>await ghost()==='下一步呢','重启后没有命中加密缓存');
    await pause(150);
    assert.equal(calls(),'1');
    const stats=JSON.parse(fs.readFileSync(path.join(data,'preferences.json'),'utf8')).stats;
    assert.equal(stats['Gemini Neon · 低'].shown,1);
    assert.equal(stats['Gemini Neon · 低'].calls,1);
    await focus();await key('.','Period',1);
    assert.deepEqual(await run('Array.from(document.querySelector("#agy-tab-settings").shadowRoot.querySelectorAll("select"),s=>s.value)'),['Gemini Neon','low','enhanced']);
    await run('const clearSaved=document.querySelector("#agy-tab-settings").shadowRoot.querySelector("#clear-cache");clearSaved.click();clearSaved.click();true');
    await waitFor(()=>!fs.existsSync(path.join(data,'suggestions.bin')),'清空操作未生效');
    await key('Escape','Escape');
    await move(second);await pause(120);await move(first);await pause(200);
    assert.equal(await ghost(),'');assert.equal(calls(),'1');
    // 场景：发消息切走后中途切回瞄一眼运行中进度再切走，完成后仍能正常命中并恢复。
    await move(second);await pause(120);
    const ask2At=new Date().toISOString();
    await focus();await insert('中途瞄一眼测试');await key('Enter','Enter');
    await run('document.querySelector("[contenteditable]").innerHTML="<br>";true');
    await move(first);await pause(200);
    await move(second);
    await run('(()=>{document.querySelector("[data-testid=user-message-content]").textContent="中途瞄一眼测试";const b=document.createElement("button");b.dataset.testid="input-cancel-button";b.id="tmp-stop";document.querySelector("[data-testid=agent-input-box]").append(b);return true})()');
    await pause(300);
    await move(first);
    await run('document.querySelector("#tmp-stop")?.remove();true');
    fs.writeFileSync(log2,[
      {step_index:1,type:'USER_INPUT',status:'DONE',source:'USER_EXPLICIT',content:'<USER_REQUEST>中途瞄一眼测试</USER_REQUEST>',created_at:ask2At},
      {step_index:2,type:'PLANNER_RESPONSE',status:'DONE',source:'MODEL',content:'瞄一眼任务完成了。'}
    ].map(v=>JSON.stringify(v)).join('\n')+'\n');
    await waitFor(()=>calls()==='11','中途切回观察后仍应触发后台预测');
    await move(second);
    await run('document.querySelector("[data-testid=user-message-content]").textContent="中途瞄一眼测试";document.querySelector(".leading-relaxed p").textContent="瞄一眼任务完成了。";true');
    await waitFor(async()=>await ghost()==='瞄完啦','中途观察后切回未恢复灰字');
    await key('Escape','Escape');await pause(120);
    // 场景：前台自动预测在队列等待期间切走，降级后台完成并入缓存；随后验证空建议清除等待提示。
    await move(first);await pause(120);
    await run('(()=>{document.querySelector("[data-testid=user-message-content]").textContent="排队一";document.querySelector(".leading-relaxed p").textContent="请慢一点返回";const b=document.createElement("button");b.dataset.testid="input-cancel-button";b.id="q1";document.querySelector("[data-testid=agent-input-box]").append(b);return true})()');
    await pause(200);await run('document.querySelector("#q1")?.remove();true');
    await waitFor(async()=>await hint()==='预测中','第一条未进入预测');
    await move(second);await pause(150);
    await run('(()=>{document.querySelector("[data-testid=user-message-content]").textContent="排队二";document.querySelector(".leading-relaxed p").textContent="排队二已完成";const b=document.createElement("button");b.dataset.testid="input-cancel-button";b.id="q2";document.querySelector("[data-testid=agent-input-box]").append(b);return true})()');
    await pause(200);await run('document.querySelector("#q2")?.remove();true');
    await waitFor(async()=>await hint()==='预测中','第二条未排队');
    await move(third);
    await waitFor(()=>calls()==='1111','排队中被切走的前台自动请求应降级完成');
    await move(second);
    await run('document.querySelector("[data-testid=user-message-content]").textContent="排队二";document.querySelector(".leading-relaxed p").textContent="排队二已完成";true');
    await waitFor(async()=>await ghost()==='排完啦','排队降级后的建议切回未恢复');
    await key('Escape','Escape');await pause(120);
    // 后台返回无建议时，切回看到的“预测中”应自动清理，不残留。
    await move(first);await pause(120);
    const ask3At=new Date().toISOString();
    await focus();await insert('无建议验证');await key('Enter','Enter');
    await run('document.querySelector("[contenteditable]").innerHTML="<br>";true');
    await move(third);await pause(180);
    fs.writeFileSync(log1,[
      {step_index:8,type:'USER_INPUT',status:'DONE',source:'USER_EXPLICIT',content:'<USER_REQUEST>无建议验证</USER_REQUEST>',created_at:ask3At},
      {step_index:9,type:'PLANNER_RESPONSE',status:'DONE',source:'MODEL',content:'请慢一点并且无建议。'}
    ].map(v=>JSON.stringify(v)).join('\n')+'\n');
    await pause(1600);
    await move(first);
    await run('document.querySelector("[data-testid=user-message-content]").textContent="无建议验证";document.querySelector(".leading-relaxed p").textContent="请慢一点并且无建议。";true');
    await waitFor(()=>calls()==='11111','无建议任务应完成调用');
    await waitFor(async()=>await hint()==='','后台无建议结束后等待提示未清除');
    assert.equal(await ghost(),'');
    // 场景：发消息切走后在回复完成前重启宿主，新进程仍从加密缓存续盯并在回复完成后给出灰字。
    await move(second);await pause(120);
    const ask4At=new Date().toISOString();
    await focus();await insert('重启前发出');await key('Enter','Enter');
    await run('document.querySelector("[contenteditable]").innerHTML="<br>";true');
    await move(third);await pause(550);
    await stopHost();
    child=startHost();
    await waitFor(()=>run('!!window.__agyTab'),'重启后测试宿主未挂载');
    fs.writeFileSync(log2,[
      {step_index:4,type:'USER_INPUT',status:'DONE',source:'USER_EXPLICIT',content:'<USER_REQUEST>重启前发出</USER_REQUEST>',created_at:ask4At},
      {step_index:5,type:'PLANNER_RESPONSE',status:'DONE',source:'MODEL',content:'重启续盯完成了。'}
    ].map(v=>JSON.stringify(v)).join('\n')+'\n');
    await waitFor(()=>calls()==='111111','宿主重启后应续盯并触发后台预测');
    await move(second);
    await run('document.querySelector("[data-testid=user-message-content]").textContent="重启前发出";document.querySelector(".leading-relaxed p").textContent="重启续盯完成了。";true');
    await waitFor(async()=>await ghost()==='续盯啦','宿主重启续盯的结果切回后未恢复');
    await stopHost();
    fs.writeFileSync(path.join(data,'preferences.json'),JSON.stringify({prefs:{background:true,model:'Gemini Neon',policy:'low',promptMode:'natural'}}));
    child=startHost();
    await waitFor(()=>run('!!window.__agyTab'),'活人版未挂载');
    await pause(180);
    await focus();await insert('这次别出声');await key('Enter','Enter');
    const sentAt=new Date().toISOString();
    await run('document.querySelector("[contenteditable]").innerHTML="<br>";document.querySelector("[data-testid=user-message-content]").textContent="这次别出声";document.querySelector(".leading-relaxed").innerHTML="<p></p>";document.querySelector("[data-testid=agent-response]").dataset.streaming="true";true');
    fs.writeFileSync(log2,[
      {step_index:6,type:'USER_INPUT',status:'DONE',source:'USER_EXPLICIT',content:'<USER_REQUEST>这次别出声</USER_REQUEST>',created_at:sentAt},
      {step_index:7,type:'PLANNER_RESPONSE',status:'DONE',source:'MODEL',content:''}
    ].map(v=>JSON.stringify(v)).join('\n')+'\n');
    await pause(1600);
    assert.equal(calls(),'111111','界面仍显示生成中，不得预测');
    await run('document.querySelector("[data-testid=agent-response]").dataset.streaming="false";true');
    await waitFor(()=>calls()==='1111111','前台已核实的空回复未调用预测器');
    await waitFor(async()=>await ghost()==='下一步呢','前台已核实的空回复没有显示建议');
    assert.equal(calls(),'1111111');
    await run('document.querySelector(".leading-relaxed p").textContent="迟到的正文";true');
    await waitFor(async()=>await ghost()==='','出现迟到正文后空回复建议还在');
    console.log('已确认的沉默只触发一次，迟到的正文会撤掉建议');
    // 测试进程只返回静态摘要，不打开系统对话框。用浏览器的真实点击验证预览和确认分离。
    fs.writeFileSync(path.join(homeSrc,'deck.py'),'import json; print(json.dumps({"findings":["第3页图示不连贯"]}))');
    await focus();await key('.','Period',1);
    const menu='document.querySelector("#agy-tab-settings")?.shadowRoot';
    const clickControl=async selector=>{
      const pt=await run('(()=>{const e='+menu+'.querySelector('+JSON.stringify(selector)+');e.scrollIntoView({block:"center"});const r=e.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()');
      for(const type of ['mousePressed','mouseReleased'])await c.call('Input.dispatchMouseEvent',{type,...pt,button:'left',clickCount:1});
    };
    await run('(()=>{const q='+menu+'.querySelector("#prompt");q.value="plus";q.dispatchEvent(new Event("change"));return true})()');
    await waitFor(()=>JSON.parse(fs.readFileSync(path.join(data,'preferences.json'),'utf8')).prefs.promptMode==='plus','Plus 设置没有保存');
    await clickControl('#deck-open');
    const previewed=()=>run('!!'+menu+'?.querySelector(".finding button")');
    await waitFor(previewed,'没有展示文件摘要');
    assert.equal(calls(),'1111111','预览不应请求模型');
    await run('document.querySelector(".leading-relaxed p").textContent="换了一轮";true');
    await clickControl('.finding button');
    await pause(300);
    assert.equal(calls(),'1111111','轮次已改变仍发出了文件摘要');
    assert.equal(await previewed(),false);
    await clickControl('#deck-open');
    await waitFor(previewed,'第二次预览失败');
    await clickControl('.finding button');
    await waitFor(async()=>await ghost()==='下一步呢','文件审阅未产生预测');
    assert.equal(calls(),'11111111');
    assert.ok(!JSON.stringify(await run('window.__agyTab.diag()')).includes('第3页'));
    await move(first);await pause(220);await move(second);await pause(320);
    assert.equal(await ghost(),'','文件建议不应随切换恢复');
    assert.equal(calls(),'11111111');
    console.log('Plus 检查通过，预览不发请求、换轮丢弃、确认一次预测一次、切回不重放');
    // 超过 20 个节点后，较早用户原话走单独字段，助手回复、代码块与隐藏控件不应混入。
    await move(third);await pause(300);
    await run(`(()=>{
      const anchor=document.querySelector('[data-testid=user-message]');
      const old=document.createElement('section');old.id='early-turns';
      for(let i=0;i<11;i++)old.insertAdjacentHTML('beforeend',
        '<div data-testid="user-message"><div data-testid="user-message-content">旧问题'+i+
        '<pre>不可见代码</pre><span aria-hidden="true">标记</span></div></div>'+
        '<div data-testid="agent-response"><div class="leading-relaxed select-text">旧建议'+i+'</div></div>');
      anchor.before(old);
      document.querySelector('.leading-relaxed p').textContent='检查早期原话';return true
    })()`);
    await focus();await key('/','Slash',1);
    await waitFor(async()=>await ghost()==='下一步呢','较早的用户原话没有传到预测器');
    assert.equal(calls().length,9);
    assert.ok(!JSON.stringify(await run('window.__agyTab.diag()')).includes('旧问题'));
    await key('.','Period',1);
    await run('(()=>{const clear='+menu+'.querySelector("#clear-cache");clear.click();clear.click();return true})()');
    await key('Escape','Escape');await pause(240);
    await run('document.querySelector("#early-turns").remove();document.querySelector(".leading-relaxed p").textContent="缓存已清空";true');
    await focus();await key('/','Slash',1);
    await waitFor(async()=>await ghost()==='下一步呢','清空缓存后仍传入已移出页面的用户原话');
    assert.equal(calls().length,10);
    console.log('Plus 回看旧用户原话、清空与单次请求测试通过');
    // 真实浏览器发送事件经渲染层、宿主到隔离预测器，验证来源不会被相同文字混淆。
    const submitPlus=async(kind,count)=>{
      await key('Enter','Enter');
      await run(`(()=>{
        const e=document.querySelector('[contenteditable]');
        const text=e.innerText.trim();e.innerHTML='<br>';
        const tail=[...document.querySelectorAll('[data-testid=agent-response]')].at(-1);
        const node=document.querySelector('[data-testid=user-message]').cloneNode(true);
        node.querySelector('[data-testid=user-message-content]').textContent=text;
        const answer=tail.cloneNode(true);
        answer.querySelector('.leading-relaxed').textContent='来源验证 '+${JSON.stringify(kind)};
        tail.after(node,answer);return true;
      })()`);
      await waitFor(async()=>await ghost()==='候选草稿的原文为'+kind,'Plus 来源未传给隔离预测器 '+kind);
      assert.equal(calls().length,count);
    };
    await focus();await key('Tab','Tab');await submitPlus('direct',11);
    await focus();await key('Tab','Tab');await insert('我再补充几个字');await submitPlus('edited',12);
    await focus();await insert('我引用刚才的「候选草稿的原文为edited」');await submitPlus('overlap',13);
    await focus();await insert('候选草稿的原文为overlap');await submitPlus('typed',14);
    assert.ok(!JSON.stringify(await run('window.__agyTab.diag()')).includes('候选草稿'));
    console.log('Plus 原样补全、改写、含原文、同文手输和两轮记忆通过，每轮一次请求');
    console.log('真实宿主通过过渡汇报跳过、中途瞄一眼、排队切走降级、无建议清提示、重启续盯与清空缓存检查');
  }finally{await stopHost()}
}
async function main(){
  let c;
  try{
    const file=path.join(temp,'DevToolsActivePort');
    for(let i=0;i<100&&!fs.existsSync(file);i++)await pause(80);
    const port=Number(fs.readFileSync(file,'utf8').split('\n')[0]);
    const list=await (await fetch('http://127.0.0.1:'+port+'/json/list')).json();
    c=await connect({socket:list.find(x=>x.url==='about:blank').webSocketDebuggerUrl});
    const run=code=>c.evaluate(code);
    const key=async (key,code,modifiers=0)=>{
      for(const type of ['rawKeyDown','keyUp'])await c.call('Input.dispatchKeyEvent',{type,key,code,modifiers});
    };
    const insert=text=>c.call('Input.insertText',{text});
    const fixture=fs.readFileSync(path.join(__dirname,'check_ui.py'),'utf8').split('html="""')[1].split('<script>')[0];
    fs.writeFileSync(path.join(temp,'sample.html'),fixture+'<style>body{background:#111b19;color:#edece2;font:14px/22px system-ui;margin:35px} [data-testid=agent-input-box]{position:absolute;bottom:8px}p.pointer-events-none{position:absolute;top:0} [contenteditable]{outline:none;background:#1c2925}</style>');
    await c.call('Page.navigate',{url:require('node:url').pathToFileURL(path.join(temp,'sample.html')).href});
    await pause(300);
    const prefs={mode:'manual',policy:'follow',learn:true,prefix:true};
    await run('('+install.toString()+')("lab",null,'+JSON.stringify({rev:1,prefs,models:install.models,count:0,stats:[]})+')');
    await run(`window.e=document.querySelector('[contenteditable]');window.t=window.__agyTab;t.tick();e.focus();
      window.commit=()=>{
        let next=document.createElement('div');next.dataset.testid='user-message';
        let text=document.createElement('div');text.dataset.testid='user-message-content';text.textContent=e.innerText.trim();next.append(text);
        document.querySelector('[data-testid=agent-response]').before(next);e.innerHTML='<br>';return t.collect().events;
      };
      document.addEventListener('keydown',ev=>{if(ev.key==='Enter')ev.preventDefault()});
      window.ask=()=>{const r=t.tick();return t.show(r.id,'你先看看吧~')};
      window.menu=()=>document.querySelector('#agy-tab-settings').shadowRoot;`);
    const submit=async()=>{await key('Enter','Enter');return run('commit()')};
    await insert('先试试看吧~');
    const direct=await submit();
    assert.ok(direct.some(x=>x.type==='sample'&&x.text==='先试试看吧~'),JSON.stringify(direct));
    await run("e.dispatchEvent(new Event('paste',{bubbles:true}))");
    await insert('这是粘贴模拟');
    assert.ok(!(await submit()).some(x=>x.type==='sample'));
    await key('/','Slash',1);
    assert.equal(await run("ask()"),true);
    await insert('你先');
    await pause(150);
    assert.equal(await run("document.querySelector('.agt-preview')?.firstChild?.data"),'看看吧~');
    await key('Tab','Tab');
    assert.equal(await run('e.innerText.trim()'),'你先看看吧~');
    await insert('喵');
    const edits=await submit();
    assert.ok(edits.some(x=>x.type==='edited'&&x.saved===4),JSON.stringify(edits));
    assert.ok(!edits.some(x=>x.type==='sample'));
    await key('.','Period',1);
    assert.equal(await run("!!menu()"),true);
    const preview=process.argv[2];
    async function capture(name){
      if(!preview)return;
      await pause(120);
      const clip=await run("(()=>{const {x,y,width,height}=document.querySelector('#agy-tab-settings').getBoundingClientRect();return {x:x-6,y:y-6,width:width+12,height:height+12,scale:1}})()");
      const res=await c.call('Page.captureScreenshot',{format:'png',clip});
      fs.writeFileSync(path.join(preview,name+'.png'),Buffer.from(res.data,'base64'));
    }
    await run("document.querySelectorAll('[data-testid=user-message],[data-testid=agent-response]').forEach(n=>n.style.visibility='hidden');menu().querySelector('[data-mode=auto]').click();menu().querySelector('[data-switch=learn]').click();const pick=menu().querySelector('#model');pick.value='Gemini Neon';pick.dispatchEvent(new Event('change'))");
    assert.equal(await run("menu().querySelector('#model').value"),'Gemini Neon');
    assert.equal(await run("menu().querySelector('#level').value"),'low');
    await capture('dark');
    await run("menu().querySelector('[data-section=stats]').click();menu().querySelector('section').classList.add('light');document.body.style.background='#eff2ef'");
    await run('t.sync('+JSON.stringify({rev:2,prefs,count:1,stats:[{name:'Claude Sonnet 5.5 · 低',calls:18,shown:16,direct:7,edited:2,saved:108,seconds:110},{name:'Gemini Neon · 低',calls:8,shown:7,direct:2,edited:1,saved:48,seconds:37}]})+')');
    await capture('light');
    await key('Escape','Escape');assert.equal(await run("!!document.querySelector('#agy-tab-settings')"),false);
    // 同一标签页切换历史对话时，调试连接地址和原始目标不变。
    const server=require('node:http').createServer((req,res)=>{
      res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'});
      res.end(fixture);
    });
    await new Promise((resolve,reject)=>server.once('error',reject).listen(0,'127.0.0.1',resolve));
    try{
      const origin='http://127.0.0.1:'+server.address().port;
      const first=origin+'/c/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
      const second=origin+'/c/bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
      const invoke=(fn,...args)=>run(inWorkbench({url:first},fn,...args));
      await c.call('Page.navigate',{url:first});
      await pause(300);
      assert.equal(await invoke(install,'switch',null,{rev:1,prefs:{...prefs,mode:'auto'},count:0,stats:[]}),true);
      const cache=new Suggestions((fn,...args)=>invoke(fn,'switch',...args));
      const collect=()=>cache.collect();
      const move=async url=>run('history.pushState({}, "", '+JSON.stringify(url)+');true');
      const focus=()=>run('document.querySelector("[contenteditable]").focus();true');
      const ask=async()=>{await focus();await key('/','Slash',1);return (await collect()).request};
      const show=(req,text)=>cache.deliver(req,text);
      const ghost=()=>run('document.querySelector(".agt-preview")?.firstChild?.data||""');
      assert.equal((await collect()).request,undefined);
      const old=await ask();
      await move(second);
      assert.deepEqual(await collect(),{events:[],mounted:true},'同窗切到旧对话后应保持挂载且不追补');
      assert.equal(await show(old,'上一轮'),false);
      const here=await ask();
      assert.equal(await show(here,'当前对话'),true);
      assert.equal(await ghost(),'当前对话');
      assert.deepEqual((await collect()).events,[{type:'shown',id:here.id}]);
      await move(origin+'/');
      assert.equal((await collect()).state,'outside');
      assert.equal(await ghost(),'');
      // 在首页长时间停留会触发页面自清理，回到旧会话仍应能重装。
      await run('window.__agyTab.destroy()');
      await move(second);
      assert.equal(await invoke(install,'switch',null,{rev:1,prefs:{...prefs,mode:'auto'},count:0,stats:[]}),true);
      assert.deepEqual(await collect(),{events:[],mounted:true});
      assert.equal(await ghost(),'当前对话','首页停留导致页面重装后，也能从宿主恢复');
      await move(first);
      assert.deepEqual(await collect(),{events:[],mounted:true});
      assert.equal(await ghost(),'');
      await move(second);
      await run('const prev=document.querySelector("[contenteditable]");prev.replaceWith(prev.cloneNode(true));true');
      await focus();
      await insert('保留我的草稿');
      assert.equal((await collect()).request,undefined);
      assert.equal(await ghost(),'');
      assert.equal(await run('document.querySelector("[contenteditable]").innerText.trim()'),'保留我的草稿');
      await run('document.querySelector("[contenteditable]").innerHTML="<br>";true');
      assert.deepEqual(await collect(),{events:[],mounted:true});
      assert.equal(await ghost(),'当前对话');
      // 两个会话有完全相同的正文和模型，仍须分别恢复，整个往返无请求和重复计数。
      await move(first);await collect();
      const a=await ask();
      assert.equal(await show(a,'第一条建议'),true);
      assert.deepEqual((await collect()).events,[{type:'shown',id:a.id}]);
      const begin=performance.now();
      for(let i=0;i<5;i++){
        for(const [url,text] of [[second,'当前对话'],[first,'第一条建议']]){
          await move(url);
          assert.deepEqual(await collect(),{events:[],mounted:true});
          assert.equal(await ghost(),text);
          assert.deepEqual(await collect(),{events:[],mounted:true});
        }
      }
      console.log('隔离 Chrome 同窗切换 10 次，额外请求 0，含测试断言平均耗时',((performance.now()-begin)/10).toFixed(1),'毫秒');
      await focus();await key('Escape','Escape');
      await move(second);await collect();assert.equal(await ghost(),'当前对话');
      await focus();await insert('当前');await collect();assert.equal(await ghost(),'对话');
      await key('Tab','Tab');
      assert.equal(await run('document.querySelector("[contenteditable]").innerText.trim()'),'当前对话');
      await run('document.querySelector("[contenteditable]").innerHTML="<br>";true');
      for(const url of [first,second]){
        await move(url);assert.equal((await collect()).request,undefined);
        assert.equal(await ghost(),'','已丢弃或已采纳的建议不能再出现');
      }
      // 后台结果返回时已经开始打字，首次真正可见时只统计一次。
      const hidden=await ask();
      await insert('别改草稿');
      assert.equal(await show(hidden,'另一句话'),'cached');
      await move(first);await collect();await move(second);await collect();
      assert.equal(await ghost(),'');
      await run('document.querySelector("[contenteditable]").innerHTML="<br>";true');
      assert.deepEqual((await collect()).events,[{type:'shown',id:hidden.id}]);
      assert.equal(await ghost(),'另一句话');
      await move(first);await collect();
      const editCode=text=>run('document.querySelector(".leading-relaxed pre").textContent='+JSON.stringify(text));
      await editCode('只修改了原本会被过滤的代码');
      await move(second);await collect();assert.equal(await ghost(),'');
      await editCode('过滤代码');await collect();
      assert.equal(await ghost(),'另一句话','路由先变，正文稍晚就绪时应恢复');
      await move(first);await collect();
      const changeLevel=level=>run('document.querySelector("[data-testid=model-selector-trigger]").setAttribute("aria-label","选择模型，当前：Claude Sonnet 5.5 '+level+'")');
      await changeLevel('Low');await move(second);await collect();assert.equal(await ghost(),'');
      await changeLevel('High');await collect();assert.equal(await ghost(),'另一句话');
      const fresh=await ask();
      assert.notEqual(fresh.id,hidden.id);
      assert.equal(await show(fresh,null),false);
      await move(first);await collect();await move(second);await collect();
      assert.equal(await ghost(),'','手动刷新没有新结果时，不得找回旧结果');
      await move(first);
      await collect();
      const late=await ask();
      await move(second);await move(first);
      assert.equal(await show(late,'绕回原对话也不能串入'),false);
      await collect();
      await run('let stopButton=document.createElement("button");stopButton.dataset.testid="input-cancel-button";document.querySelector("[data-testid=agent-input-box]").append(stopButton);true');
      await collect();
      await run('stopButton.remove();true');await collect();await pause(400);
      const auto=(await collect()).request;
      assert.equal(auto.trigger,'自动');
      assert.equal((await collect()).request,undefined);
      await move(second);await collect();
      assert.equal(await cache.deliver(auto,'切走前已在预测',true),'background');
      await move(first);await collect();
      assert.equal(await ghost(),'切走前已在预测');
      await key('Escape','Escape');await collect();
      // 后台自动预测只用临时目录中的模拟会话和手工返回的测试结果。
      cache.background.root=temp;
      const poll=()=>cache.collect(true);
      await invoke(p=>window.__agyTab.sync({rev:3,prefs:p,count:0,stats:[]}),{...prefs,mode:'auto',background:true});
      await run('document.addEventListener("keydown",ev=>{if(ev.key==="Enter")ev.preventDefault()});true');
      await focus();await insert('测试一轮');await key('Enter','Enter');
      await run('document.querySelector("[contenteditable]").innerHTML="<br>";true');
      await move(second);await poll();
      assert.equal(cache.background.jobs.size,1);
      const folder=path.join(temp,first.split('/').at(-1),'.system_generated','logs');
      fs.mkdirSync(folder,{recursive:true});
      fs.writeFileSync(path.join(folder,'transcript.jsonl'),[
        {step_index:2,type:'USER_INPUT',status:'DONE',source:'USER_EXPLICIT',content:'<USER_REQUEST>测试一轮</USER_REQUEST>',created_at:new Date().toISOString()},
        {step_index:3,type:'PLANNER_RESPONSE',status:'DONE',source:'MODEL',content:'**检查通过**。'}
      ].map(v=>JSON.stringify(v)).join('\n')+'\n');
      const bg=cache.background.next(cache.chat,Date.now()+2000);
      assert.equal(bg.chat,new URL(first).pathname);assert.equal(bg.background,true);
      cache.begin(bg);
      assert.equal(await cache.deliver(bg,'那你再测一次吧',true),'background');
      assert.equal(await ghost(),'');
      await move(first);
      assert.equal((await poll()).request,undefined);
      assert.equal(await ghost(),'','旧正文尚未卸载时不应显示');
      await run('document.querySelector("[data-testid=user-message-content]").textContent="测试一轮";document.querySelector(".leading-relaxed p").textContent="检查通过。"; true');
      assert.deepEqual(await poll(),{mounted:true,events:[{type:'shown',id:bg.id}]});
      assert.equal(await ghost(),'那你再测一次吧');
      await key('Escape','Escape');await poll();
      await move(second);await poll();await move(first);await poll();assert.equal(await ghost(),'');
      // 多行用户消息 + 代码块开头回复，后台进行中切回显示等待，完成后直接接回灰字。
      await run('document.querySelector("[contenteditable]").innerHTML="<p>第一行</p><p>第二行</p>";true');
      await focus();await key('Enter','Enter');
      await run('document.querySelector("[contenteditable]").innerHTML="<br>";true');
      await move(second);await poll();
      fs.writeFileSync(path.join(folder,'transcript.jsonl'),[
        {step_index:4,type:'USER_INPUT',status:'DONE',source:'USER_EXPLICIT',content:'<USER_REQUEST>\n第一行\n第二行\n</USER_REQUEST>',created_at:new Date().toISOString()},
        {step_index:5,type:'PLANNER_RESPONSE',status:'DONE',source:'MODEL',content:'```js\nconst a=1;\n```\n修复完成了。'}
      ].map(v=>JSON.stringify(v)).join('\n')+'\n');
      const bg2=cache.background.next(cache.chat,Date.now()+2000);
      assert.ok(bg2,'多行消息应被后台命中');
      cache.begin(bg2);
      await move(first);
      await run('document.querySelector("[data-testid=user-message-content]").innerHTML="<p>第一行</p><p>第二行</p>";document.querySelector(".leading-relaxed").innerHTML="<pre>const a=1;</pre><p>修复完成了。</p>";true');
      await poll();
      assert.equal(await run('document.querySelector(".agt-hint")?.textContent||""'),'预测中');
      assert.equal(await cache.deliver(bg2,'那我去验一下',true),'background');
      assert.equal(await ghost(),'那我去验一下','多行消息与代码块开头回复切回后应恢复灰字');
      await key('Escape','Escape');await poll();
      await move(second);await poll();await move(first);await poll();assert.equal(await ghost(),'');
      // 真实多段 DOM（前段 planner-response-text + 末段 leading-relaxed 含文件芯片、有序列表与图片）。
      await run('document.querySelector("[contenteditable]").innerHTML="检查多段回复";true');
      await focus();await key('Enter','Enter');
      await run('document.querySelector("[contenteditable]").innerHTML="<br>";true');
      await move(second);await poll();
      fs.writeFileSync(path.join(folder,'transcript.jsonl'),[
        {step_index:6,type:'USER_INPUT',status:'DONE',source:'USER_EXPLICIT',content:'<USER_REQUEST>检查多段回复</USER_REQUEST>',created_at:new Date().toISOString()},
        {step_index:7,type:'PLANNER_RESPONSE',status:'DONE',source:'MODEL',content:'![图](a.png)\n> [!NOTE]\n1. 已修复 [host.js](file:///d:/host.js) 里的边界问题'}
      ].map(v=>JSON.stringify(v)).join('\n')+'\n');
      const bg3=cache.background.next(cache.chat,Date.now()+2000);
      assert.ok(bg3,'多段回复日志应被后台命中');
      cache.begin(bg3);
      assert.equal(await cache.deliver(bg3,'好的我测测',true),'background');
      await move(first);
      await run(`document.querySelector("[data-testid=user-message-content]").textContent="检查多段回复";
        document.querySelector("[data-testid=agent-response]").innerHTML=
          '<div data-testid="planner-response-text"><div class="leading-relaxed select-text"><p>收到！我去改一下</p></div></div>'+
          '<div class="leading-relaxed select-text"><p>正在运行，稍等</p></div>'+
          '<div class="leading-relaxed select-text"><img alt="图"><ol><li>已修复 <button class="select-none inline-flex">host.js</button> 里的边界问题</li></ol><pre>code</pre><button>复制</button></div>';true`);
      await poll();
      assert.equal(await ghost(),'好的我测测','前段有 planner-response-text 时仍应取末段最终回复并恢复灰字');
      const multiManual=await ask();
      assert.equal(multiManual.messages.at(-1).text,'已修复 host.js 里的边界问题','前台也应取末段并保留文件芯片文本、过滤块级按钮');
      // 坑1切回恢复回归：按钮文字从「复制」变为「已复制」且新增 aria-hidden 装饰后，切回仍应恢复前台灰字。
      assert.equal(await cache.deliver(multiManual,'按钮变字也该恢复',true),true);
      await move(second);await poll();
      await run(`document.querySelector("[data-testid=agent-response]").innerHTML=
        '<div data-testid="planner-response-text"><div class="leading-relaxed select-text"><p>收到！我去改一下</p></div></div>'+
        '<div class="leading-relaxed select-text"><p>正在运行，稍等</p></div>'+
        '<div class="leading-relaxed select-text"><img alt="图"><ol><li>已修复 <button class="select-none inline-flex">host.js</button> 里的边界问题</li></ol><pre>code</pre><button>已复制</button><span aria-hidden="true">icon</span></div>';true`);
      await move(first);await poll();
      assert.equal(await ghost(),'按钮变字也该恢复','代码块按钮汉化/状态变化后切回仍应恢复灰字');
      await key('Escape','Escape');await poll();
      await run('document.querySelector("[data-testid=agent-response]").innerHTML=\'<div class="leading-relaxed select-text"><p>还没实测</p><pre>过滤代码</pre></div>\';true');
      await move(second);await poll();await move(first);await poll();assert.equal(await ghost(),'');
      await run('Object.defineProperty(document,"hidden",{value:true,configurable:true});document.querySelector("[data-testid=agent-input-box]").append(stopButton);true');
      await poll();
      await run('stopButton.remove();true');await poll();await pause(380);
      const hiddenReq=(await poll()).request;
      assert.equal(hiddenReq.trigger,'自动');
      assert.equal(await invoke(id=>window.__agyTab.ready(id),hiddenReq.id),true);
      assert.equal(await cache.deliver(hiddenReq,'后台窗口拿到的建议',true),'cached');
      assert.equal(await ghost(),'');
      await run('delete document.hidden;true');
      assert.deepEqual(await poll(),{mounted:true,events:[{type:'shown',id:hiddenReq.id}]});
      assert.equal(await ghost(),'后台窗口拿到的建议');
      assert.equal(cache.background.jobs.size,0);
      console.log('通过在途切换、后台新回复、渲染延迟、隐藏窗口和丢弃后不重放检查');
      await move(second+'?extensionView=1');
      assert.equal((await collect()).state,'outside');
      await move(origin+'/c/bad');
      assert.equal((await collect()).state,'outside');
      await move(second);
      assert.equal((await run(inWorkbench({url:first.replace('127.0.0.1','localhost')},()=>true))).state,'outside');
      await invoke(()=>window.__agyTab.destroy());
      await move(first);
      await hostTest({run,key,insert,move,focus,ghost,first,second,c});
      console.log('通过同窗切换、首页返回、草稿保留、过期响应隔离、自动预测和工作台边界检查');
    }finally{server.close()}
    const demoFile=path.join(ROOT,'docs','demo.html');
    if(fs.existsSync(demoFile)){
      await c.call('Emulation.setDeviceMetricsOverride',{width:1040,height:585,deviceScaleFactor:2,mobile:false});
      await c.call('Page.navigate',{url:require('node:url').pathToFileURL(demoFile).href});
      await pause(1450);
      assert.equal(await run("document.querySelector('.agt-preview')?.firstChild.data"),'那你先测一下呀，别光猜~');
      await insert('那你');
      await pause(300);
      assert.equal(await run("document.querySelector('.agt-preview')?.firstChild.data"),'先测一下呀，别光猜~');
      if(preview){
        const shot=await c.call('Page.captureScreenshot',{format:'png'});
        fs.writeFileSync(path.join(preview,'demo.png'),Buffer.from(shot.data,'base64'));
      }
      await key('Tab','Tab');
      assert.equal(await run("document.querySelector('[contenteditable]').innerText.trim()"),'那你先测一下呀，别光猜~');
    }
    console.log('隔离浏览器通过手打入库、粘贴过滤、前缀、Tab 改写排除、采纳统计和面板检查');
  }finally{
    if(c){try{await c.call('Browser.close')}catch{}c.close()}
    await pause(400);
    if(chrome.exitCode===null)chrome.kill();
    fs.rmSync(temp,{recursive:true,force:true,maxRetries:6,retryDelay:250});
  }
}
main().catch(err=>{console.error(err);process.exitCode=1});
