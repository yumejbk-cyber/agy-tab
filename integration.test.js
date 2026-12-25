'use strict';
// 独立临时浏览器，只操作测试对话，不启动模型。
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),assert=require('node:assert/strict');
const {spawn}=require('node:child_process');
const {setTimeout:pause}=require('node:timers/promises');
const {connect,inWorkbench}=require('./cdp');
const {Suggestions}=require('./local');
const install=require('./runtime');
const temp=fs.mkdtempSync(path.join(os.tmpdir(),'tab-lab-'));
const chrome=spawn('C:/Program Files/Google/Chrome/Application/chrome.exe',
  ['--headless','--disable-gpu','--no-first-run','--disable-background-networking','--remote-debugging-port=0',
  '--user-data-dir='+temp,'--window-size=620,860','--force-device-scale-factor=2','about:blank'],
  {windowsHide:true,stdio:'ignore'});
// 跑真实宿主、队列和工作台连接。子进程只看临时目录，预测器替换为固定答复。
async function hostTest({run,key,insert,move,focus,ghost,first,second}){
  const home=path.join(temp,'profile'),app=path.join(home,'Antigravity');
  const data=path.join(home,'.gemini','antigravity','plugin_data','agy-tab');
  const logs=path.join(home,'.gemini','antigravity','brain',first.split('/').at(-1),'.system_generated','logs');
  for(const dir of [app,data,logs])fs.mkdirSync(dir,{recursive:true});
  fs.copyFileSync(path.join(temp,'DevToolsActivePort'),path.join(app,'DevToolsActivePort'));
  for(const f of ['host.js','local.js','runtime.js','cdp.js','background.js','cache.js','protect.py'])fs.copyFileSync(path.join(__dirname,f),path.join(home,f));
  fs.writeFileSync(path.join(data,'preferences.json'),JSON.stringify({prefs:{background:true,model:'Gemini Neon',policy:'low'}}));
  fs.writeFileSync(path.join(home,'predictor.py'),[
    'import json,sys',
    'for line in sys.stdin:',
    '    r=json.loads(line)',
    '    assert r["selection"]=={"name":"Gemini Neon","level":"low"} and r["promptMode"]=="base"',
    '    assert len(r["messages"])==2',
    '    with open("calls","a") as f: f.write("1")',
    '    print(json.dumps({"suggestion":"下一步呢"}),flush=True)'
  ].join('\n'));
  const startHost=()=>spawn(process.execPath,['-e','if(require("node:os").homedir()!==process.cwd())process.exit(2);require("./host")'],
    {cwd:home,env:{...process.env,APPDATA:home,LOCALAPPDATA:home,USERPROFILE:home,HOME:home},windowsHide:true,stdio:'ignore'});
  let child=startHost();
  async function stopHost(){
    fs.rmSync(path.join(data,'running'),{force:true});
    for(let i=0;i<50&&child.exitCode===null;i++)await pause(80);
    if(child.exitCode===null)child.kill();
  }
  const waitFor=async(fn,reason)=>{
    for(let i=0;i<100;i++){
      if(await fn())return;
      assert.equal(child.exitCode,null,'测试宿主提前退出');
      await pause(80);
    }
    assert.fail(reason);
  };
  const calls=()=>fs.existsSync(path.join(home,'calls'))?fs.readFileSync(path.join(home,'calls'),'utf8'):'';
  try{
    await waitFor(()=>run('!!window.__agyTab'),'测试宿主未挂载');
    await pause(150);
    assert.equal(calls(),'');
    await focus();await insert('刚刚发出的问题');await key('Enter','Enter');
    await run('document.querySelector("[contenteditable]").innerHTML="<br>";true');
    await move(second);
    fs.writeFileSync(path.join(logs,'transcript.jsonl'),[
      {step_index:2,type:'USER_INPUT',status:'DONE',source:'USER_EXPLICIT',content:'<USER_REQUEST>刚刚发出的问题</USER_REQUEST>',created_at:new Date().toISOString()},
      {step_index:3,type:'PLANNER_RESPONSE',status:'DONE',source:'MODEL',content:'检查完成。'}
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
    assert.deepEqual(await run('Array.from(document.querySelector("#agy-tab-settings").shadowRoot.querySelectorAll("select"),s=>s.value)'),['Gemini Neon','low','base']);
    await run('const clearSaved=document.querySelector("#agy-tab-settings").shadowRoot.querySelector("#clear-cache");clearSaved.click();clearSaved.click();true');
    await waitFor(()=>!fs.existsSync(path.join(data,'suggestions.bin')),'清空操作未生效');
    await key('Escape','Escape');
    await move(second);await pause(120);await move(first);await pause(200);
    assert.equal(await ghost(),'');assert.equal(calls(),'1');
    console.log('主对话 Claude，用 Gemini Neon 低在后台模拟预测，切回两次并重启，调用 1 次、展示计数 1 次，清空后不再出现');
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
      await hostTest({run,key,insert,move,focus,ghost,first,second});
      console.log('通过同窗切换、首页返回、草稿保留、过期响应隔离、自动预测和工作台边界检查');
    }finally{server.close()}
    if(fs.existsSync(path.join(__dirname,'demo.html'))){
      await c.call('Emulation.setDeviceMetricsOverride',{width:1040,height:585,deviceScaleFactor:2,mobile:false});
      await c.call('Page.navigate',{url:require('node:url').pathToFileURL(path.join(__dirname,'demo.html')).href});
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
