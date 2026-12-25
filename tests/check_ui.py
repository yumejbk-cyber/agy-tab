"""用独立 Chrome 临时目录模拟宿主，不连接真实模型。"""
from pathlib import Path
import tempfile, subprocess
runtime=(Path(__file__).resolve().parent.parent/'src'/'runtime.js').read_text(encoding='utf8')
html="""<!doctype html><meta charset=utf-8>
<div data-testid=conversation-view>
<div data-testid=user-message><div data-testid=user-message-content>先看看吧~</div></div>
<div data-testid=agent-response><div class="leading-relaxed select-text"><p>还没实测</p><pre>过滤代码</pre></div></div>
<div data-testid=agent-input-box><button data-testid=model-selector-trigger aria-label="选择模型，当前：Claude Sonnet 5.5 High">Claude Sonnet 5.5</button><div style="width:273px;position:relative">
<div contenteditable=true data-lexical-editor style="padding:8px;line-height:22px"><br></div>
<p class="pointer-events-none">占位</p></div></div></div>
<script>const module={};""" +runtime+"""
let count=0;
function ok(v){if(!v)throw Error('失败 '+count);count++}
try{
module.exports('test');
const t=window.__agyTab,e=document.querySelector('[contenteditable]'),b=document.querySelector('[data-testid=agent-input-box]');
let now=1000;Date.now=()=>now;
const key=(key,extra={})=>e.dispatchEvent(new KeyboardEvent('keydown',{bubbles:true,cancelable:true,key,...extra}));
const ask=()=>{key('/',{altKey:true,code:'Slash'});return t.tick().id};
e.focus();ok(!t.tick());
const stop=document.createElement('button');stop.dataset.testid='input-cancel-button';
b.append(stop);t.tick();stop.remove();t.tick();now+=900;
const ghost=()=>document.querySelector('.agt-preview');
const edit=value=>{
 e.dispatchEvent(new Event('beforeinput',{bubbles:true}));
 e.textContent=value;
 e.dispatchEvent(new Event('input',{bubbles:true}));
 return t.tick();
};
const r=t.tick();const hint=document.querySelector('.agt-hint');
ok(hint.offsetTop===8 && hint.querySelectorAll('b').length===3);
ok(getComputedStyle(e.nextElementSibling).visibility==='hidden');
const draft='先确认一下吧~~~~~';
ok(r.selection.level==='high' && r.trigger==='自动');ok(r.messages[1].text==='还没实测');ok(!t.tick());ok(t.show(r.id,draft));
ok(ghost()?.firstChild.data===draft);
ok(!e.textContent);ok(e.parentElement.offsetHeight>=document.querySelector('.agt-preview').offsetHeight+16);ok(getComputedStyle(e.nextElementSibling).visibility==='hidden');
ok(!edit('先手写一句'));ok(!ghost());ok(key('Tab'));
ok(!edit(''));ok(ghost()?.firstChild.data===draft);
ok(!edit('再试'));ok(!edit(''));ok(ghost()?.firstChild.data===draft);
ok(key('Tab',{shiftKey:true}));ok(key('Tab',{isComposing:true}));ok(!key('Tab'));ok(e.textContent===draft);
e.innerHTML='<br>';e.focus();let id=ask();key('Escape');ok(!t.show(id,'过期'));
id=ask();e.dispatchEvent(new Event('compositionstart',{bubbles:true}));ok(t.show(id,'不要覆盖')==='cached');ok(!ghost());key('Escape',{isComposing:true});e.dispatchEvent(new Event('compositionend',{bubbles:true}));
t.tick();ok(ghost()?.firstChild.data==='不要覆盖');
id=ask();edit('手写');ok(!document.querySelector('.agt-hint'));ok(t.show(id,'迟到')==='cached');ok(!ghost());ok(!edit(''));ok(ghost()?.firstChild.data==='迟到');
edit('写');key('Escape');edit('');ok(!ghost());
id=ask();t.show(id,'旧消息');edit('写');document.querySelector('.leading-relaxed p').textContent='已更新';edit('');ok(!ghost());
id=ask();edit('写');ok(!edit(''));ok(!!document.querySelector('.agt-hint'));ok(t.show(id,'回复'));
id=ask();ok(t.show(id,'内容'));key('Escape');ok(!document.querySelector('.agt-preview'));
id=ask();document.querySelector('[data-testid=agent-response]').append('计时数据');ok(t.show(id,'不受状态栏影响'));key('Escape');
id=ask();document.querySelector('[data-testid=model-selector-trigger]').setAttribute('aria-label','Claude Sonnet 5.5 Low');ok(!t.show(id,'错误模型'));
e.textContent='刚发出的新问题';key('Enter');e.innerHTML='<br>';
document.querySelector('.leading-relaxed p').textContent='新的一轮回复';
ok(!t.tick());now+=1500;const follow=t.tick();ok(follow.trigger==='自动' && follow.selection.level==='low');key('Escape');
const typed=value=>{
 edit(value);const range=document.createRange();range.selectNodeContents(e);range.collapse(false);
 if(e.firstChild?.nodeType===3)range.setStart(e.firstChild,value.length);range.collapse(true);
 const sel=getSelection();sel.removeAllRanges();sel.addRange(range);return t.tick();
};
id=ask();t.show(id,'那你先试试吧~');ok(!typed('那你'));ok(ghost()?.firstChild.data==='先试试吧~');
ok(!typed('那你来'));ok(!ghost());typed('那你');ok(ghost()?.firstChild.data==='先试试吧~');
ok(!key('Tab'));ok(e.textContent==='那你先试试吧~');
key('Enter');const sentNode=document.createElement('div');sentNode.dataset.testid='user-message';
sentNode.innerHTML='<div data-testid="user-message-content">那你先试试吧~</div>';document.querySelector('[data-testid=agent-response]').before(sentNode);
e.innerHTML='<br>';const records=t.collect().events;
ok(records.some(x=>x.type==='direct'&&x.saved===5));ok(!records.some(x=>x.type==='sample'));
id=ask();t.show(id,'前缀再点一下');typed('前缀');ghost().querySelector('kbd').click();ok(e.textContent==='前缀再点一下');
e.innerHTML='<br>';
id=ask();
const menu=()=>document.querySelector('#agy-tab-settings')?.shadowRoot;
key('.',{code:'Period',altKey:true});ok(!!menu());ok(menu().querySelector('[data-switch=learn]').getAttribute('aria-checked')==='false');
const choice=menu().querySelector('#prompt');
ok(choice.value==='enhanced');
ok(menu().querySelector('#deck').hidden);
choice.value='plus';choice.dispatchEvent(new Event('change'));
ok(t.collect().events.some(ev=>ev.key==='promptMode'&&ev.value==='plus'));
ok(!menu().querySelector('#deck').hidden);
menu().querySelector('#deck-open').click();
ok(!t.collect().events.some(ev=>ev.type==='pickDeck'));
ok(t.deckResult('不匹配',{findings:['泄漏']})===false);
choice.value='base';choice.dispatchEvent(new Event('change'));
ok(t.collect().events.some(ev=>ev.key==='promptMode'&&ev.value==='base'));
choice.value='tuned';choice.dispatchEvent(new Event('change'));
ok(!t.show(id,'上一档的迟到结果'));
ok(t.collect().events.some(ev=>ev.key==='promptMode'&&ev.value==='tuned'));
ok(menu().querySelector('#prompt-note').textContent.includes('原话'));
choice.value='enhanced';choice.dispatchEvent(new Event('change'));
ok(t.collect().events.some(ev=>ev.key==='promptMode'&&ev.value==='enhanced'));
ok(menu().querySelector('#prompt-note').textContent.includes('原文不变'));
choice.value='natural';choice.dispatchEvent(new Event('change'));
ok(t.collect().events.some(ev=>ev.key==='promptMode'&&ev.value==='natural'));
ok(menu().querySelector('#prompt-note').textContent.includes('接梗'));
choice.value='tuned';choice.dispatchEvent(new Event('change'));
ok(menu().querySelector('#model').value==='follow');
const level=menu().querySelector('#level'),model=menu().querySelector('#model');
const select=(el,v)=>{el.value=v;el.dispatchEvent(new Event('change'))};
ok(level.value==='follow'&&!level.disabled);
for(const v of ['low','medium','high','xhigh']){
 select(level,v);ok(t.collect().events.some(x=>x.key==='policy'&&x.value===v)&&model.value==='follow');
}
select(model,'Claude Sonnet 5.5');ok(level.value==='low'&&!level.disabled&&level.options.length===3);
select(model,'Gemini Neon');ok(level.value==='low'&&level.options.length===4);
select(model,'Orchestrator (Neon)');ok(level.disabled&&level.options.length===1);
select(model,'follow');ok(level.value==='follow'&&!level.disabled);
menu().querySelector('#clear-cache').click();ok(!t.collect().events.some(x=>x.type==='clearCache'));
menu().querySelector('#clear-cache').click();ok(t.collect().events.some(x=>x.type==='clearCache'));
menu().querySelector('[data-mode=manual]').click();key('Escape');ok(!menu());
b.append(stop);t.tick();stop.remove();t.tick();now+=3000;ok(!t.tick());
id=ask();t.show(id,'试一下');ok(!!ghost());
e.dispatchEvent(new Event('beforeinput',{bubbles:true}));e.textContent='杂字';ok(!ghost());
e.dispatchEvent(new Event('beforeinput',{bubbles:true}));e.innerHTML='<p><br></p>';document.dispatchEvent(new Event('selectionchange'));
ok(ghost()?.firstChild.data==='试一下');
e.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}));ok(!ghost());
e.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true,data:''}));
key('Escape');t.tick();ok(ghost()?.firstChild.data==='试一下');
key('Escape');ok(!ghost());
id=ask();t.show(id,'换行残渣恢复');e.textContent=String.fromCharCode(10);
e.dispatchEvent(new KeyboardEvent('keyup',{bubbles:true,key:'Backspace'}));t.tick();
ok(ghost()?.firstChild.data==='换行残渣恢复');
e.textContent='草稿';e.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}));
e.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true,data:''}));
key('Escape');e.innerHTML='<br>';e.dispatchEvent(new KeyboardEvent('keyup',{bubbles:true,key:'Backspace'}));t.tick();
ok(ghost()?.firstChild.data==='换行残渣恢复');
const d0=t.diag();
ok(Array.isArray(d0.events)&&Array.isArray(d0.cancels)&&!JSON.stringify(d0).includes('换行残渣恢复'));
key('Escape');
for(let i=0;i<20;i++){
 e.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}));
 e.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true,data:'字'}));
}
e.textContent='';
const d1=t.diag();
ok(d1.events.every(x=>x.ev!=='cancel')&&d1.cancels.some(x=>x.ev==='cancel'&&x.reason==='escape'&&x.pt===true));
id=ask();t.show(id,'快照变化检查');
document.querySelector('.leading-relaxed p').textContent='已更新回复';
t.tick();
ok(t.diag().cancels.at(-1)?.reason==='sameTurn:snapshot'&&!JSON.stringify(t.diag()).includes('快照变化检查'));
// 坑1：代码块按钮汉化/隐藏装饰变化不破坏 turnKey，代码块真实内容变化仍可区分。
const replyBox=document.querySelector('.leading-relaxed');
replyBox.innerHTML='<p>已更新回复</p><pre>const a=1;</pre><button>Copy</button>';
key('/',{altKey:true,code:'Slash'});const t1=t.tick();key('Escape');
replyBox.innerHTML='<p>已更新回复</p><pre>const a=1;</pre><button>复制</button><span aria-hidden="true">badge</span>';
key('/',{altKey:true,code:'Slash'});const t2=t.tick();key('Escape');
ok(t2.turn===t1.turn);
replyBox.innerHTML='<p>已更新回复</p><pre>const a=2;</pre><button>复制</button>';
key('/',{altKey:true,code:'Slash'});const t3=t.tick();
ok(t3.turn!==t1.turn);
// 坑2：非输入区按钮或可见弹窗存在时按 Escape 不误杀灰字。
t.show(t3.id,'Esc护栏测试');
const sideBtn=document.createElement('button');sideBtn.textContent='侧栏';document.body.append(sideBtn);
sideBtn.focus();sideBtn.dispatchEvent(new KeyboardEvent('keydown',{bubbles:true,cancelable:true,key:'Escape'}));
ok(ghost()?.firstChild.data==='Esc护栏测试');
const dlg=document.createElement('div');dlg.setAttribute('role','dialog');dlg.style.cssText='width:80px;height:40px';dlg.textContent='弹窗';document.body.append(dlg);
e.focus();key('Escape');
ok(ghost()?.firstChild.data==='Esc护栏测试');
dlg.remove();sideBtn.remove();
key('Escape');ok(!ghost());
e.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true}));ok(!!menu());
menu().querySelector('[data-mode=off]').click();key('Escape');key('/',{code:'Slash',altKey:true});ok(!t.tick());
key('.',{code:'Period',altKey:true});menu().querySelector('[data-mode=auto]').click();
menu().querySelector('[data-section=stats]').click();ok(menu().textContent.includes('暂无')||menu().textContent.includes('有预测记录'));
t.sync({rev:20,prefs:{mode:'auto',policy:'follow',prefix:true,learn:false},count:0,stats:[{name:'测试机型',calls:10,seconds:20,shown:8,direct:3,edited:1,saved:23}]});
ok(menu().querySelector('.rate').textContent==='50%');ok(menu().querySelector('.models').textContent.includes('测试机型'));
key('Escape');id=ask();location.hash='next';ok(!t.show(id,'串话'));t.destroy();ok(!window.__agyTab);
document.title='通过'+count;
}catch(err){document.title='失败'+count+err.message}
</script>"""
with tempfile.TemporaryDirectory() as d:
    f=Path(d)/'test.html'
    f.write_text(html,encoding='utf8')
    proc=subprocess.run([r'C:\Program Files\Google\Chrome\Application\chrome.exe','--headless','--disable-gpu','--no-first-run','--disable-background-networking','--user-data-dir='+d+'/edge','--dump-dom',f.as_uri()],capture_output=True,timeout=25,creationflags=subprocess.CREATE_NO_WINDOW)
    out=proc.stdout.decode('utf8')
    print(out.split('<title>')[-1].split('</title>')[0])
    assert '<title>通过106</title>' in out
