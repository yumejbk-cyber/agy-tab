'use strict';
// 独立临时浏览器，只操作测试对话，不启动模型。
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),assert=require('node:assert/strict');
const {spawn}=require('node:child_process');
const {setTimeout:pause}=require('node:timers/promises');
const {connect}=require('./cdp');
const install=require('./runtime');
const temp=fs.mkdtempSync(path.join(os.tmpdir(),'tab-lab-'));
const chrome=spawn('C:/Program Files/Google/Chrome/Application/chrome.exe',
  ['--headless','--disable-gpu','--no-first-run','--disable-background-networking','--remote-debugging-port=0',
  '--user-data-dir='+temp,'--window-size=620,860','--force-device-scale-factor=2','about:blank'],
  {windowsHide:true,stdio:'ignore'});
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
    await run('('+install.toString()+')("lab",null,'+JSON.stringify({rev:1,prefs,count:0,stats:[]})+')');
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
    await run("document.querySelectorAll('[data-testid=user-message],[data-testid=agent-response]').forEach(n=>n.style.visibility='hidden');menu().querySelector('[data-mode=auto]').click();menu().querySelector('[data-switch=learn]').click()");
    await capture('dark');
    await run("menu().querySelector('[data-section=stats]').click();menu().querySelector('section').classList.add('light');document.body.style.background='#eff2ef'");
    await run('t.sync('+JSON.stringify({rev:2,prefs,count:1,stats:[{name:'Claude Sonnet 5.5 · 低',calls:18,shown:16,direct:7,edited:2,saved:108,seconds:110},{name:'Gemini Neon · 低',calls:8,shown:7,direct:2,edited:1,saved:48,seconds:37}]})+')');
    await capture('light');
    await key('Escape','Escape');assert.equal(await run("!!document.querySelector('#agy-tab-settings')"),false);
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
