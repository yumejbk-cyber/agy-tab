'use strict';
module.exports = function install(owner,wakeName,initial) {
  window.__agyTab?.destroy();
  const events = new AbortController();
  const on = (type, fn) => window.addEventListener(type, fn, {capture:true, signal:events.signal});
  const view = '[data-testid="conversation-view"]';
  const box = '[data-testid="agent-input-box"]';
  const editor = box + ' [data-lexical-editor][contenteditable="true"]';
  const busy = '[data-testid=input-cancel-button],[data-testid=stop-button],[data-testid=stop-generation-button],button[aria-label^="Stop" i],button[aria-label^="停止"],button[aria-label="Cancel generation" i],button[aria-label="取消生成"]';
  const style = document.createElement('style');
  style.textContent = `
    [data-agy-tab-wrap] > p.pointer-events-none,
    [data-agt-wait] > p.pointer-events-none {visibility:hidden!important}
    [data-agy-tab-wrap] {min-height:var(--agt-height)!important}
    .agt-preview,.agt-hint {position:absolute;z-index:2;pointer-events:none;user-select:none;
      overflow-wrap:anywhere;white-space:pre-wrap;color:color-mix(in srgb,currentColor 72%,transparent)}
    .agt-preview kbd {display:inline-block;text-indent:0;pointer-events:auto;cursor:pointer;font:500 11px/16px system-ui;
      border:1px solid color-mix(in srgb,currentColor 24%,transparent);
      background:color-mix(in srgb,currentColor 7%,transparent);
      border-radius:5px;padding:0 5px;margin-left:7px;white-space:nowrap;vertical-align:1px}
    .agt-preview kbd:hover {background:color-mix(in srgb,currentColor 16%,transparent)}
    .agt-hint {display:flex;align-items:center;gap:8px;white-space:nowrap;overflow:hidden;
      font-weight:400;letter-spacing:.02em}
    .agt-hint i {display:flex;gap:3px;align-items:center}
    .agt-hint b {width:4px;height:4px;background:currentColor;border-radius:50%}
    .agt-hint b:nth-child(2) {animation-delay:.16s}
    .agt-hint b:nth-child(3) {animation-delay:.32s}
    @media (prefers-reduced-motion:no-preference){
      .agt-enter {animation:agt-appear .15s ease-out}
      @keyframes agt-appear {from{opacity:0}to{opacity:1}}
      .agt-hint b {animation:agt-breathe 1.35s ease-in-out infinite}
    }
    @keyframes agt-breathe {0%,65%,100%{opacity:.36} 32%{opacity:1}}
  `;
  document.head.append(style);
  let current, path, armed=false, due=0, pending=null, ghost, composing=false, serial=0, last=Date.now();
  const visible = n => n?.isConnected && n.getClientRects().length && n.offsetWidth>0;
  const empty = e => !e.textContent.replace(/[\u200b-\u200d\ufeff\r\n]/g,'') && !e.querySelector('img,[contenteditable=false]');
  const running = e => [...e.closest(box).querySelectorAll(busy)].some(visible) ||
    !!e.closest(view)?.querySelector('[data-streaming=true],[data-is-streaming=true],[data-testid=streaming-response]');
  let manual=false, retries=0, notice, hide, previous='', submitted=0;
  function model(e){
    if(prefs.model!=='follow')return {name:prefs.model,level:prefs.policy==='follow'?undefined:prefs.policy};
    const root=e.closest(box);
    const button=root.querySelector('[data-testid=model-selector-trigger]');
    const label=button?.getAttribute('aria-label')||'';
    const name=button?.innerText.trim().replace(/\s*\((Low|Medium|High|Extra|XHigh)\)$/i,'')||'';
    const hint=label.match(/(extra high|xhigh|extra|low|medium|high|极高|超高|高|中|低)\)?$/i)?.[1] ||
      [...root.querySelectorAll('button')].find(b=>/推理强度|reasoning effort/i.test(b.getAttribute('aria-label')))?.innerText.trim();
    const value=hint?.toLowerCase();
    const level=({'高':'high','中':'medium','低':'low','极高':'xhigh','超高':'xhigh','extra high':'xhigh',extra:'xhigh'})[value]||value;
    return {name,level:prefs.policy==='follow'?level:prefs.policy};
  }
  function align(node,small=false){
    const s=getComputedStyle(current);
    Object.assign(node.style,{left:s.paddingLeft,right:s.paddingRight,top:s.paddingTop,
      fontFamily:s.fontFamily,fontSize:small?Math.max(12,parseFloat(s.fontSize)-1)+'px':s.fontSize,
      lineHeight:s.lineHeight});
  }
  function clearNotice(){
    clearTimeout(hide);
    notice?.parentElement?.removeAttribute('data-agt-wait');
    notice?.remove();notice=null;
  }
  function hint(text,ms=3000,loading=false){
    clearNotice();
    if(!current || composing || !empty(current))return;
    notice=document.createElement('span');
    notice.setAttribute('role','status');
    notice.className='agt-hint';
    align(notice,true);
    if(loading){
      const dots=document.createElement('i');
      dots.setAttribute('aria-hidden','true');
      for(let i=0;i<3;i++)dots.append(document.createElement('b'));
      notice.append(dots);
    }
    notice.append(text);
    current.parentElement.setAttribute('data-agt-wait','');
    current.parentElement.append(notice);
    hide=setTimeout(clearNotice,ms);
  }
  // 暂时让出输入框，保留本轮请求与已收到的预测。
  function conceal(){
    clearNotice();
    if(ghost){
      const wrap=ghost.parentElement || current?.parentElement;
      wrap?.removeAttribute('data-agy-tab-wrap');
      wrap?.style.removeProperty('--agt-height');
      ghost.remove();ghost=null;
    }
  }
  let lookup, candidate, visit=0;
  const trace=[], cancels=[];
  function log(ev,extra={}){
    const entry={t:Date.now(),ev,p:!!pending,pt:!!pending?.text,g:!!ghost,emp:current?empty(current):null,cmp:composing,...extra};
    trace.push(entry);
    if(trace.length>30)trace.shift();
    if(ev==='cancel'){
      cancels.push(entry);
      if(cancels.length>20)cancels.shift();
    }
  }
  function cancel(leaving=false,reason=''){
    // 切页和编辑器卸载只撤掉当前显示。主动丢弃、采纳及新一轮则同步撤销旧记录。
    const item=pending||candidate;
    if(item||due||armed)log('cancel',{leaving,reason});
    if(!leaving&&item)emit({type:'forget',id:item.id});
    lookup=candidate=null;approved=null;
    manual=false;retries=0;armed=false;due=0;pending=null;conceal();
  }
  function size(){
    if(!ghost) return;
    const wrap=ghost.parentElement;
    if(!wrap || !visible(current)) return conceal();
    wrap.style.setProperty('--agt-height', (ghost.offsetTop + ghost.offsetHeight + 8)+'px');
  }
  const ro=new ResizeObserver(place);
  const bodies=new WeakMap();
  const clipText=text=>text.length>900?text.slice(0,420)+'…'+text.slice(-470):text;
  function messages(e,brief=false,sources,pastUsers) {
    const v=e.closest(view);
    const all=[...v.querySelectorAll('[data-testid=user-message],[data-testid=agent-response]')];
    const nodes=all.slice(brief?-2:-20),rows=[];
    function read(n){
      const user=n.dataset.testid==='user-message';
      const body=user ? n.querySelector('[data-testid=user-message-content] [data-quotable=true]') || n.querySelector('[data-testid=user-message-content]') :
        [...n.querySelectorAll('[data-testid=planner-response-text], .leading-relaxed.select-text')].filter(visible).at(-1);
      if(!body)return;
      const source=body.textContent;
      const cached=bodies.get(body);
      if(cached?.source===source)return cached;
      const clone=body.cloneNode(true);
      // 先剥离纯 UI 控件噪声（脚本、图标、隐藏装饰与独立操作按钮），保留完整正文、代码块和表格用于生成稳定的 turnKey。
      clone.querySelectorAll('script,style,svg,[aria-hidden=true]').forEach(x=>x.remove());
      // 保留正文段落与列表中的文件链接芯片文本，仅移除独立操作按钮（如代码块复制/换行按钮）。
      clone.querySelectorAll('button').forEach(x=>{if(!x.closest('p,li,h1,h2,h3,h4,h5,h6,blockquote'))x.remove()});
      clone.querySelectorAll('p,li,br').forEach(x=>x.append(' '));
      const key=clone.textContent.replace(/\s+/g,' ').trim();
      clone.querySelectorAll('pre,[data-testid*=code-block],table').forEach(x=>x.remove());
      const raw=clone.textContent.replace(/\s+/g,' ').trim();
      if(!raw)return;
      const text=clipText(raw);
      const item={source,text,key:key||raw};
      bodies.set(body,item);
      return item;
    }
    // 只有实际发起 Plus 预测才回看已渲染的早期用户节点，保持时间顺序。
    if(pastUsers){
      const older=all.slice(0,-20).filter(n=>n.dataset.testid==='user-message');
      for(const n of older.length>48?[...older.slice(0,8),...older.slice(-40)]:older){
        const text=read(n)?.text;
        if(text&&!assisted.has(text)&&!sourceFor(n,text)?.assisted)pastUsers.push(text);
      }
    }
    for(const n of nodes){
      const user=n.dataset.testid==='user-message',item=read(n);
      if(!item?.text){if(n===nodes.at(-1))return [];continue}
      if(sources)sources.push(item.key);
      const row={role:user?'user':'assistant',text:item.text};
      const origin=!brief&&user&&prefs.promptMode==='plus'?sourceFor(n,item.text):null;
      if(origin?.kind)row.origin=origin.kind;
      if(origin?.span)row.draftSpan=origin.span;
      if(origin?.assisted||(user&&assisted.has(item.text)&&prefs.promptMode!=='plus'))row.assisted=true;
      if(!brief&&user&&prefs.promptMode==='plus'&&assisted.has(item.text))row.excludeGoal=true;
      rows.push(row);
    }
    return rows.at(-1)?.role==='assistant' && rows.some(x=>x.role==='user') ? rows : [];
  }
  // 仅在生成和恢复时比较完整的末轮正文，避免长回复中段、代码块被裁掉后看起来相同。
  // 不将原文放入缓存。此处只用于检测界面内容变化。
  function turnKey(sources){
    return sources.map(s=>{
      let a=0,b=0;
      for(let i=0;i<s.length;i++){
        const c=s.charCodeAt(i);
        a=(Math.imul(a,31)+c)|0;
        b=Math.imul(b^c,16777619);
      }
      return [s.length,a,b].join('.');
    }).join('/');
  }
  const models=initial?.models||install.models||{};
  let prefs={mode:'auto',promptMode:'enhanced',model:'follow',policy:'follow',prefix:true,learn:false,background:false,...initial?.prefs};
  const background=()=>prefs.mode==='auto'&&prefs.background;
  const chat=()=>location.pathname.replace(/\/$/,'');
  let data=initial||{count:0,stats:[],rev:0},outbox=[],waker,wakeDue,closed=false;
  let accepted, sent, hand=false, dirty=false, lastAuto, panel, section='prefs';
  const assisted=new Set(),session=crypto.randomUUID();
  // 只认发送后新出现且内容一致的节点。相同文字可能在另一轮被手打或粘贴。
  let origins=new WeakMap(),shownDraft=null;
  function resetOrigins(){
    origins=new WeakMap();shownDraft=null;
    if(sent)sent.draft=null;
  }
  function sourceFor(node,text){
    const body=node.querySelector('[data-testid=user-message-content]');
    const record=body&&origins.get(body);
    return record?.text===text?record:null;
  }
  // 页面只通知宿主有变化，消息与设置一律经工作台校验后读取。
  function wake(ms=30){
    if(closed||!wakeName||typeof window[wakeName]!=='function')return;
    if(waker && wakeDue<=Date.now()+ms)return;
    clearTimeout(waker);wakeDue=Date.now()+ms;
    waker=setTimeout(()=>{waker=null;window[wakeName]?.('')},ms);
  }
  function emit(event){outbox.push(event);wake()}
  function sync(next){
    if(next.rev<data.rev)return;
    const reset=next.cacheRev!==data.cacheRev;
    const change=reset||prefs.mode!==next.prefs.mode||prefs.policy!==next.prefs.policy||prefs.learn!==next.prefs.learn||
      prefs.model!==(next.prefs.model||'follow')||
      !!prefs.background!==!!next.prefs.background||
      prefs.promptMode!==(next.prefs.promptMode||'enhanced');
    if(change||next.count<data.count)resetOrigins();
    data=next;
    prefs={model:'follow',promptMode:'enhanced',...next.prefs};
    if(change){cancel(false,reset?'cacheRev':'sync');submitted=0;resetDeck()}
    if(!prefs.learn||prefs.mode==='off'){hand=false;if(sent)sent.learn=false}
    if(panel && section==='stats')paint();
    if(panel && section==='prefs')refresh();
    restore();
  }
  const plain=e=>e.textContent.replace(/[\u200b-\u200d\ufeff]/g,'');
  function lastUser(){
    return [...current.closest(view).querySelectorAll('[data-testid=user-message-content]')].at(-1);
  }
  function track(value,at,observed=false){
    if(!background()||!value||value.length>4096||!/^https?:$/.test(location.protocol)||path!==location.href)return;
    emit({type:'watch',chat:chat(),value,selection:model(current),at,observed});
    wake(0);
  }
  function confirm(){
    if(prefs.mode==='off'){sent=null;return}
    if(!sent)return;
    if(Date.now()>sent.until){sent=null;return}
    const node=lastUser();
    if(!node||node===sent.before)return;
    const el=node.querySelector('[data-quotable=true]')||node;
    const raw=el.innerText.trim().replace(/\s+/g,' ');
    if(!raw||raw!==sent.value)return;
    const plus=prefs.promptMode==='plus';
    const draft=plus&&sent.draft;
    // 仅描述原文重合，不通过称呼或话题猜测是否在扮演。短口头禅容易偶合。
    const embedded=draft&&draft.text.length>=8&&raw!==draft.text&&raw.includes(draft.text);
    let kind=embedded?'overlap':sent.typed?'typed':null;
    if(sent.accepted){
      if(!plus)assisted.add(raw);
      const {id,text,added}=sent.accepted;
      const direct=raw===text;
      // 只把仍保留补全内容的发送算作修改采纳，删掉重写不计。
      const rest=Array.from(added),out=Array.from(raw).slice(Array.from(text.slice(0,sent.accepted.prefix)).length,480);
      const lengths=new Uint16Array(out.length+1);
      // 估算补全里仍按原顺序保留的字数，不计用户已输入的前缀。
      for(const ch of rest){
        let prior=0;
        for(let i=1;i<=out.length;i++){
          const tmp=lengths[i];
          lengths[i]=ch===out[i-1]?prior+1:Math.max(lengths[i],lengths[i-1]);
          prior=tmp;
        }
      }
      const retained=lengths[out.length];
      if(direct||retained>=Math.min(rest.length,Math.max(2,Math.ceil(rest.length/2)))){
        kind=direct?'direct':'edited';
        emit({type:kind,id,saved:direct?rest.length:retained,...(plus?{chat:chat()}:{})});
      }
    }else if(embedded){
      emit({type:'overlap',id:draft.id,chat:chat()});
    }else if(kind==='typed'&&draft&&raw===draft.text){
      emit({type:'typed',id:draft.id,chat:chat()});
    }else if(sent.learn && prefs.learn && !assisted.has(raw)&&raw!==draft?.text){
      emit({type:'sample',text:raw,topic:sent.topic});
    }
    if(plus&&(kind||sent.accepted)){
      // 只传完整原稿在已发送正文中的区间，不把被删掉的文字另存一份。
      const source=sent.accepted?.text||draft?.text;
      const start=source?raw.indexOf(source):-1;
      const span=(kind==='edited'||kind==='overlap')&&raw.length<=900&&start>=0&&
        start===raw.lastIndexOf(source)?[start,start+source.length]:null;
      origins.set(node,{text:clipText(raw),kind,assisted:!!sent.accepted||!!embedded,span});
    }
    shownDraft=null;
    sent=null;accepted=null;hand=dirty=false;
  }
  function mark(){
    if(prefs.mode==='off'||!current||empty(current)||composing)return;
    const value=plain(current).trim().replace(/\s+/g,' ');
    const rows=messages(current);
    const topic=rows.at(-1)?.text||'';
    const learn=prefs.learn && hand && !dirty && !accepted && !current.querySelector('img,[contenteditable=false]') &&
      !/[\r\n]/.test(current.innerText.trim()) && value.length<=48;
    sent={value,before:lastUser(),accepted,learn,draft:shownDraft,typed:hand&&!dirty&&!accepted,until:Date.now()+30000,
      topic:['开玩笑','玩梗','吐槽','还嘴','逗一下','哈哈','笑死','斗嘴','错误','失败','报错','建议','方案','选择','验证','测试','确认','完成','成功'].find(x=>topic.includes(x))||''};
    cancel(false,'send');previous=JSON.stringify(rows.slice(-2));submitted=Date.now()+90000;
    track(value,Date.now());
    wake(150);
  }
  // 这里只识别页面最后一条用户消息。是否已完成空回复，由宿主核实本轮记录。
  function unanswered(){
    if(!background()||prefs.promptMode!=='natural'||!current)return '';
    const nodes=current.closest(view).querySelectorAll('[data-testid=user-message],[data-testid=agent-response]');
    let last=nodes[nodes.length-1];
    if(last?.dataset.testid==='agent-response'){
      if(compact(last.textContent)||last.querySelector('img,pre,table,[role=alert]'))return '';
      last=nodes[nodes.length-2];
    }
    if(last?.dataset.testid!=='user-message')return '';
    const user=last.querySelector('[data-testid=user-message-content]');
    if(!user||user.querySelector('img,pre,table'))return '';
    const value=compact((user.querySelector('[data-quotable=true]')||user).textContent);
    return value.length<=4096?value:'';
  }
  function turnDiff(){
    if(!pending)return 'noPending';
    if(location.href!==path)return 'href';
    if(!visible(current))return 'hidden';
    if(running(current))return 'running';
    if(pending.model!==JSON.stringify(model(current)))return 'model';
    if(pending.silent)return pending.silent===unanswered()&&pending.node===lastUser()?'':'silent';
    return pending.snapshot===JSON.stringify(messages(current,true).slice(-2))?'':'snapshot';
  }
  const sameTurn=()=>!turnDiff();
  // 仅在普通纯文本末尾续写。中间编辑、选区、附件和中文组词交由宿主处理。
  function suffix(){
    if(!pending?.text||!current||composing)return '';
    if(empty(current))return pending.text;
    const typed=plain(current);
    if(!typed)return '';
    if(!prefs.prefix||!pending.text.startsWith(typed)||current.querySelector('img,[contenteditable=false],pre,code')||
       current.querySelectorAll('p').length>1||current.scrollTop||current.scrollLeft)return '';
    const sel=window.getSelection();
    if(!sel?.isCollapsed || !sel.rangeCount || !current.contains(sel.anchorNode))return '';
    const r=sel.getRangeAt(0).cloneRange();
    r.selectNodeContents(current);r.setEnd(sel.anchorNode,sel.anchorOffset);
    if(r.toString().replace(/[\u200b-\u200d\ufeff]/g,'')!==typed)return '';
    return pending.text.slice(typed.length);
  }
  function place(){
    if(!ghost)return;
    if(empty(current))return size();
    const typed=plain(current);
    if(!typed)return size();
    const selection=getSelection();
    if(!selection?.rangeCount)return conceal();
    const rect=selection.getRangeAt(0).getClientRects()[0];
    const outer=current.getBoundingClientRect(),s=getComputedStyle(current);
    const line=parseFloat(s.lineHeight)||22,pad=parseFloat(s.paddingTop);
    if(!rect || rect.top<outer.top-1 || rect.bottom>outer.bottom+1)return conceal();
    const lineNo=Math.max(0,Math.round((rect.top-outer.top-pad)/line));
    const indent=rect.left-outer.left-parseFloat(s.paddingLeft);
    ghost.style.top=pad+lineNo*line+'px';
    ghost.style.textIndent=Math.max(0,indent)+'px';
    size();
  }
  function restore(){
    if(!pending||!current||closed)return;
    if(composing||document.hidden){conceal();return}
    const diff=turnDiff();
    if(diff){cancel(path!==location.href||!visible(current),'sameTurn:'+diff);return}
    if(!pending.text){
      if(!empty(current))return conceal();
      if(!notice?.isConnected)hint('预测中',65000,true);
      return;
    }
    const rest=suffix();
    if(!rest){if(ghost)log('hide',{len:plain(current).length});conceal();return}
    if(ghost?.isConnected && ghost.firstChild.data===rest)return;
    conceal();
    const wrap=current.parentElement;
    ghost=document.createElement('div');ghost.className='agt-preview';
    ghost.setAttribute('aria-hidden','true');align(ghost);
    ghost.textContent=rest;
    const key=document.createElement('kbd');key.textContent='Tab';key.title='点击采纳 · 右键打开设置';
    key.onmousedown=ev=>ev.preventDefault();
    key.onclick=ev=>{ev.preventDefault();ev.stopPropagation();accept()};
    ghost.append(key);
    wrap.setAttribute('data-agy-tab-wrap','');
    wrap.append(ghost);place();
    if(ghost&&prefs.promptMode==='plus'&&!pending.review)shownDraft={id:pending.id,text:pending.text};
    if(ghost&&!pending.shown){
      pending.shown=true;ghost.classList.add('agt-enter');
      emit({type:'shown',id:pending.id});
    }
  }
  function accept(){
    if(!ghost||!sameTurn()||panel)return false;
    const added=suffix();
    if(!added||added!==ghost.firstChild.data)return false;
    if([...document.querySelectorAll('[role=listbox],[role=menu],[role=dialog]')].some(visible))return false;
    const record={id:pending.id,text:pending.text,prefix:plain(current).length,added};
    if(!current.contains(document.activeElement))current.focus({preventScroll:true});
    if(!empty(current)&&added!==suffix())return false;
    if(empty(current)){
      const r=document.createRange();r.selectNodeContents(current);r.collapse(false);
      const sel=getSelection();sel.removeAllRanges();sel.addRange(r);
    }
    accepted=record;dirty=true;
    if(prefs.promptMode!=='plus')assisted.add(record.text);
    cancel(false,'accept');
    const ok=document.execCommand('insertText',false,added);
    if(!ok)accepted=null;
    else if(!matchMedia('(prefers-reduced-motion: reduce)').matches)current.animate([{opacity:.77},{opacity:1}],{duration:140});
    return true;
  }
  function ready(id,expectedChat){
    if(outbox.some(e=>e.type==='forget'&&e.id===id))return false;
    if(expectedChat&&location.pathname.replace(/\/$/,'')!==expectedChat)return 'away';
    return pending?.id===id && !pending.text && (!document.hidden||background()) && !composing && empty(current) && sameTurn();
  }
  function show(id,text,error){
    if(!pending || pending.id!==id || pending.text)return false;
    const diff=turnDiff();
    if(diff){cancel(false,'show:'+diff);return false}
    if(!text){
      const notify=pending.manual;cancel(false,error?'showError':'emptyResult');
      if(notify)hint(error||'本次暂无建议');
      return false;
    }
    pending.text=text;
    restore();return ghost?true:'cached';
  }
  function recall(token,item){
    if(!lookup||token!==lookup.token||path!==location.href||closed||pending||prefs.mode==='off')return false;
    if(item.done){lookup.waiting=false;if(!candidate)clearNotice();return true}
    if(item.waiting){
      candidate=null;lookup.waiting=true;
      if(current&&!running(current)&&empty(current)&&!composing&&!document.hidden)hint('预测中',65000,true);
      return true;
    }
    lookup.waiting=false;clearNotice();
    candidate={...item,waitUntil:Date.now()+8000};
    resume();
    return true;
  }
  const compact=s=>s.replace(/[\u200b\ufeff\s]+/g,'');
  const norm=s=>s.replace(/[^\p{L}\p{N}]/gu,'');
  function resume(){
    if(!candidate||!current||path!==location.href)return;
    if(candidate.waitUntil<=Date.now()){log('resumeTimeout',{bg:!!candidate.background});candidate=null;return}
    if(!visible(current)||running(current))return;
    const sources=[],rows=messages(current,true,sources);
    // 路由常在正文、模型按钮之前更新。短暂等待正确的内容，期间不显示、不发请求。
    const match=candidate.match;
    const valid=match?.silent?match.user===unanswered():rows.length&&(match?
      compact(sources[0])===compact(match.user)&&
      (norm(rows[1].text).startsWith(match.prefix)||norm(sources[1]).startsWith(match.prefix)):
      turnKey(sources)===candidate.turn);
    if(!valid||JSON.stringify(model(current))!==candidate.model){
      wake(250);return;
    }
    pending={id:candidate.id,model:candidate.model,text:candidate.text,shown:candidate.shown,snapshot:JSON.stringify(rows),
      ...(match?.silent?{silent:match.user,node:lastUser()}:{})};
    lookup=candidate=null;armed=false;due=submitted=0;
    lastAuto={key:pending.snapshot+pending.model,node:lastUser()};
    restore();
  }
  const watch=new MutationObserver(changes=>{
    if(changes.some(m=>m.type==='attributes'||[...m.addedNodes,...m.removedNodes].some(n=>
      n.nodeType===1&&!n.matches('.agt-hint,.agt-preview') &&
      (n.matches(busy+', [data-testid=user-message], [data-testid=agent-response], [data-lexical-editor]')||
       n.querySelector(busy+', [data-testid=user-message], [data-testid=agent-response], [data-lexical-editor]')))))wake(60);
  });
  const editorWatch=new MutationObserver(()=>{
    if(!current||prefs.mode==='off'||composing)return;
    if(empty(current)&&!sent){accepted=null;hand=false;dirty=false}
    if(pending)queueMicrotask(restore);
    else if(empty(current))wake(120);
  });
  function clearTurn(){
    assisted.clear();
    resetOrigins();
    previous='';submitted=0;lastAuto=sent=accepted=null;hand=dirty=false;closePanel();
  }
  function bindEditor(){
    const e=[...document.querySelectorAll(editor)].find(x=>visible(x) && x.closest(view));
    const changed=path!==location.href;
    if(changed||e!==current){
      const carry=!changed&&armed,remaining=due;
      if(changed||!e||!pending)cancel(true,changed?'route':!e?'noEditor':'rebind');else conceal();
      if(!changed&&remaining&&e&&empty(e))due=remaining;
      composing=false;ro.disconnect();watch.disconnect();editorWatch.disconnect();current=e;path=location.href;
      if(e){
        if(!pending&&!carry&&!due&&/^https?:$/.test(location.protocol))lookup={token:session+':'+ ++visit};
        ro.observe(e);
        editorWatch.observe(e,{childList:true,characterData:true,subtree:true});
        watch.observe(e.closest(view),{childList:true,subtree:true,attributes:true,
          attributeFilter:['data-streaming','data-is-streaming','data-testid','aria-label']});
      }
      if(changed)clearTurn();
      armed=carry;
    }
    return e;
  }
  // SPA 不一定重建输入框。立刻撤销旧请求，处理在两次宿主轮询之间切走又返回的情形。
  function routeChanged(){
    if(path===location.href)return;
    cancel(true,'routeChanged');clearTurn();ro.disconnect();watch.disconnect();editorWatch.disconnect();
    current=null;path=undefined;composing=false;
    wake(0);
  }
  window.navigation?.addEventListener('currententrychange',routeChanged,{signal:events.signal});
  // 页面可能先更新地址，稍后才把新编辑器插入 DOM。
  on('focusin',ev=>{if(ev.target!==current&&ev.target.matches?.(editor))wake(0)});
  on('popstate',routeChanged);
  on('hashchange',routeChanged);
  function tick(){
    last=Date.now();
    const e=bindEditor();
    if(!e)return;
    if(approved&&(approved.scope!==deckTurn()||approved.node!==lastUser())){
      cancel(false,'deckChanged');hint('对话已变化，本次未使用文件线索');return;
    }
    confirm();
    if(prefs.mode==='off'){cancel(false,'modeOff');hand=false;sent=null;return}
    if(running(e)){
      // 新建对话可能从首页进入，第一条消息的发送按钮位于尚未挂载的页面。
      if(!armed&&background()&&!submitted){
        const user=lastUser();
        if(user)track((user.querySelector('[data-quotable=true]')||user).textContent,Date.now(),true);
      }
      if(pending||due)cancel(false,'running');
      armed=prefs.mode==='auto';submitted=0;return;
    }
    if(armed){
      armed=false;
      if(!lookup?.waiting){due=Date.now()+300;wake(310)}
    }
    if(pending){restore();return}
    if(lookup?.waiting&&lookup.probing)return;
    if(candidate){resume();return}
    if(composing||!empty(e)||(document.hidden&&!background()))return;
    if(submitted&&Date.now()>submitted){submitted=0;previous=''}
    if(submitted&&!due&&prefs.mode==='auto'){
      const rows=messages(e,true);
      if(rows.length&&JSON.stringify(rows.slice(-2))!==previous){
        submitted=0;due=Date.now()+550;wake(560);
      }else if(!rows.length&&unanswered()){
        // 极短的一轮可能完全错过生成指示，仍需宿主核对真实结束状态。
        submitted=0;due=Date.now()+550;wake(560);
      }
    }
    if(!due || Date.now()<due){if(due)wake(due-Date.now()+5);return}
    due=0;
    if(!manual&&prefs.mode!=='auto')return;
    const pastUsers=prefs.promptMode==='plus'?[]:null;
    const rows=messages(e,false,null,pastUsers);
    if(!rows.length){
      if(!manual&&retries++<12){
        due=Date.now()+500;wake(510);
        if(!lookup?.waiting&&retries%3===1){
          const probe=unanswered();
          if(probe){
            if(!lookup)lookup={token:session+':'+ ++visit};
            lookup.probing=true;
            return {probe};
          }
        }
        return;
      }
      const requested=manual;cancel(false,'noRows');if(requested)hint('暂无可读取的回复');return;
    }
    const selection=model(e);
    if(!selection.name){const requested=manual;cancel(false,'noModel');if(requested)hint('无法识别当前模型');return}
    const sources=[];
    const snapshot=JSON.stringify(messages(e,true,sources).slice(-2));
    if(!snapshot || snapshot==="[]")return;
    const key=snapshot+JSON.stringify(selection);
    if(!manual&&lastAuto?.key===key&&lastAuto.node===lastUser())return;
    lastAuto={key,node:lastUser()};
    const trigger=manual?'手动':'自动';
    pending={id:session+'-'+ ++serial,snapshot,manual,model:JSON.stringify(selection)};
    manual=false;submitted=0;retries=0;
    hint('预测中',65000,true);
    const review=approved?.text;
    if(review){pending.review=true;shownDraft=null}
    approved=null;
    return {id:pending.id,messages:rows,selection,trigger,turn:turnKey(sources),
      ...(pastUsers?.length?{pastUsers}:{}),...(review?{review}:{})};
  }
  function collect(){
    const next=tick();
    const result={request:next?.probe?undefined:next,probe:next?.probe,events:outbox.splice(0),mounted:!!current};
    if(armed||due||pending||submitted)result.occupied=true;
    if(lookup&&!lookup.sent){lookup.sent=true;result.visit=lookup.token}
    return result;
  }
  on('click',ev=>{
    if(!panel?.contains(ev.target)&&current?.closest(box)?.contains(ev.target)&&
      ev.target.closest?.('[data-testid=send-button],[data-testid=input-send-button],button[aria-label^="发送消息"],button[aria-label^="Send message" i]'))mark();
  });
  let compCanceled=false,compCommitted=false,compTimer,commitTimer,restoreTimer;
  const scheduleRestore=()=>{
    queueMicrotask(restore);
    if(typeof requestAnimationFrame==='function')requestAnimationFrame(()=>restore());
    clearTimeout(restoreTimer);
    if(pending?.text&&!composing)restoreTimer=setTimeout(restore,60);
  };
  on('compositionstart',ev=>{
    if(current?.contains(ev.target)){
      composing=true;compCanceled=false;compCommitted=false;clearTimeout(compTimer);clearTimeout(commitTimer);
      log('compStart');conceal();
    }
  });
  on('compositionend',ev=>{
    composing=false;
    compCanceled=!ev.data;
    compCommitted=!!ev.data;
    clearTimeout(compTimer);clearTimeout(commitTimer);
    if(compCanceled)compTimer=setTimeout(()=>{compCanceled=false},150);
    if(compCommitted)commitTimer=setTimeout(()=>{compCommitted=false},60);
    log('compEnd',{hasData:!!ev.data});
    scheduleRestore();
  });
  on('selectionchange',()=>{if(pending?.text&&!composing&&current)restore()});
  on('visibilitychange',()=>{if(document.hidden)conceal();else wake()});
  for(const event of ['beforeinput','input','paste','drop','cut'])on(event,ev=>{
    if(!current?.contains(ev.target)||prefs.mode==='off')return;
    if(event==='input'&&ev.isComposing===false)composing=false;
    if(event==='beforeinput'&&ev.inputType&&!/delete/i.test(ev.inputType))compCanceled=false;
    conceal();
    if(!ev.isTrusted||event==='paste'||event==='drop'||/paste|drop|history|replacement/i.test(ev.inputType||''))dirty=true;
    if(event==='beforeinput'&&ev.isTrusted&&empty(current)&&/^(insertText|insertCompositionText)$/.test(ev.inputType))hand=true;
    if(!composing){
      if(event==='input'&&empty(current)&&!sent){accepted=null;hand=false;dirty=false}
      scheduleRestore();
      if(!pending && empty(current))wake(120);
    }
  });
  on('keyup',ev=>{
    if(!current?.contains(ev.target)||prefs.mode==='off')return;
    if(ev.isComposing||ev.keyCode===229||ev.key==='Process')return;
    if(composing&&empty(current))composing=false;
    if(empty(current)&&!sent){accepted=null;hand=false;dirty=false}
    if(pending&&!composing)scheduleRestore();
  });
  on('keydown',ev=>{
    if(panel){
      if(ev.key==='Escape'){ev.preventDefault();ev.stopImmediatePropagation();closePanel(true);return}
      if(ev.composedPath().includes(panel))return;
    }
    if(ev.key==='Escape'&&!composing&&!ev.isComposing&&ev.keyCode!==229){
      if(compCanceled){compCanceled=false;log('escIgnored');scheduleRestore();return}
      const inBox=!!(current&&(current.contains(ev.target)||current.closest(box)?.contains(ev.target)));
      const bare=!ev.target||ev.target===document||ev.target===document.body||ev.target===document.documentElement;
      const overlay=[...document.querySelectorAll('[role=dialog],[role=alertdialog],[role=menu],[role=listbox]')].some(visible);
      if(overlay||(!inBox&&!bare))return;
      if(pending||candidate||due||armed||submitted){
        if(background()&&current&&path===location.href)emit({type:'unwatch',chat:chat()});
        submitted=0;cancel(false,'escape');
      }
      return;
    }
    if(composing&&ev.isComposing===false&&ev.keyCode!==229&&ev.key!=='Process')composing=false;
    if(!current?.contains(ev.target)||ev.isComposing||composing||ev.keyCode===229||ev.repeat)return;
    if(ev.key!=='Escape')compCanceled=false;
    if(ev.altKey&&ev.code==='Period'&&!ev.ctrlKey&&!ev.metaKey){
      ev.preventDefault();ev.stopImmediatePropagation();openPanel();return;
    }
    if(ev.key==='Enter'&&!ev.shiftKey&&!ev.altKey){
      if(compCommitted){compCommitted=false;return}
      mark();
    }
    if(ev.key!=='Enter')compCommitted=false;
    if(ev.altKey&&ev.code==='Slash'&&!ev.ctrlKey&&!ev.metaKey&&!ev.shiftKey&&empty(current)&&!running(current)){
      ev.preventDefault();ev.stopImmediatePropagation();
      if(prefs.mode==='off'){hint('已暂停 · Alt + . 打开设置');return}
      cancel(false,'manual');manual=true;due=Date.now();wake(0);return;
    }
    if(ev.key==='Tab'&&ghost&&!ev.altKey&&!ev.metaKey&&!ev.shiftKey&&!ev.ctrlKey&&accept()){
      ev.preventDefault();ev.stopImmediatePropagation();
    }
  });


  let root,backFocus,deckPreview,approved;
  function deckTurn(){
    if(!current||path!==location.href||!visible(current)||prefs.mode==='off'||prefs.promptMode!=='plus'||
       running(current)||!empty(current)||composing||document.hidden)return '';
    const sources=[];
    if(!messages(current,true,sources).length)return '';
    return JSON.stringify([path,turnKey(sources),model(current)]);
  }
  function deckResult(token,result){
    if(!panel||section!=='prefs'||!deckPreview||deckPreview.token!==token)return false;
    const state=deckPreview;
    if(state.scope!==deckTurn()||state.node!==lastUser())return resetDeck('对话已变化，请重新选取');
    if(result?.cancelled)return resetDeck('');
    if(result?.error||!Array.isArray(result?.findings))return resetDeck('检查失败，请确认 PPTX 未加密且不超过 128 MB。');
    if(!result.findings.length)return resetDeck('没有找到支持的衔接问题，本次未请求模型。');
    const area=root.querySelector('#deck-findings');
    area.replaceChildren();
    root.querySelector('#deck-open').disabled=false;
    root.querySelector('#deck-status').textContent='只将选中的一条线索连同当前对话发给预测模型。';
    for(const text of result.findings.slice(0,3)){
      if(typeof text!=='string'||!text||text.length>480)continue;
      const card=document.createElement('div'),desc=document.createElement('p'),apply=document.createElement('button');
      card.className='finding';desc.textContent=text;apply.textContent='用这条预测一次';
      apply.onclick=ev=>{
        if(!ev.isTrusted)return;
        if(state!==deckPreview||state.scope!==deckTurn()||state.node!==lastUser())return resetDeck('对话已变化，请重新选取');
        cancel(false,'deckApply');submitted=0;closePanel(true);
        approved={scope:state.scope,node:state.node,text};
        manual=true;due=Date.now();wake(0);
      };
      card.append(desc,apply);area.append(card);
    }
    placePanel();
    return true;
  }
  function resetDeck(message=''){
    deckPreview=null;
    if(!root||section!=='prefs'||!root.querySelector('#deck-open'))return false;
    root.querySelector('#deck-open').disabled=prefs.mode==='off';
    root.querySelector('#deck-status').textContent=message;
    root.querySelector('#deck-findings').replaceChildren();
    placePanel();
    return false;
  }
  function pickDeck(ev){
    if(!ev.isTrusted)return;
    const scope=deckTurn();
    if(!scope)return resetDeck('请在有完整回复的对话中，清空输入框后重试。');
    if(!wakeName)return resetDeck('请在已安装的插件中使用此功能。');
    resetDeck('等待选择文件…');
    deckPreview={scope,node:lastUser(),token:crypto.randomUUID()};
    root.querySelector('#deck-open').disabled=true;
    emit({type:'pickDeck',token:deckPreview.token});
  }
  function closePanel(focus=false){
    if(!panel)return;
    deckPreview=null;panel.remove();panel=root=null;
    if(focus&&backFocus?.isConnected)backFocus.focus({preventScroll:true});
  }
  function placePanel(){
    if(!panel||!current)return;
    const r=current.closest(box).getBoundingClientRect(),w=panel.offsetWidth;
    panel.style.left=Math.max(10,Math.min(innerWidth-w-10,r.left+8))+'px';
    const top=r.top-panel.offsetHeight-7;
    panel.style.top=Math.max(10,Math.min(innerHeight-panel.offsetHeight-10,top<10?current.getBoundingClientRect().top-panel.offsetHeight-10:top))+'px';
  }
  function openPanel(){
    if(panel){closePanel(true);return}
    if(!current)return;
    backFocus=document.activeElement;
    panel=document.createElement('div');
    panel.id='agy-tab-settings';
    const rgb=getComputedStyle(current).color.match(/[\d.]+/g)?.map(Number)||[255,255,255];
    const dark=rgb[0]*.21+rgb[1]*.72+rgb[2]*.07>140;
    panel.style.cssText='position:fixed;z-index:2147483646;width:min(352px,calc(100vw - 20px));';
    root=panel.attachShadow({mode:'open'});
    root.innerHTML=`<style>
      :host{all:initial;color-scheme:${dark?'dark':'light'}}
      *{box-sizing:border-box}section{--paper:#182421;--field:#263632;--ink:#f2f2e9;--muted:#afc2b9;--line:#394c45;--accent:#a4e1ca;--pen:#15382e;
        color:var(--ink);background:var(--paper);border:1px solid var(--line);border-radius:17px;
        box-shadow:0 12px 38px #0003;max-height:calc(100vh - 24px);overflow:auto;padding:15px 17px;
        font:13px/1.55 "Google Sans Flex","Microsoft YaHei UI",sans-serif;font-variant-numeric:tabular-nums}
      section.light{--paper:#fffefa;--field:#ecf2ee;--ink:#192d27;--muted:#4f645e;--line:#d8e2dd;--accent:#216453;--pen:#fff}
      header,nav,.line,.pair,.switchrow,footer{display:flex;align-items:center;justify-content:space-between;gap:8px}
      header strong{font-size:16px;letter-spacing:.03em;margin-right:auto}
      header svg{color:var(--accent)}
      button,select{font:inherit;cursor:pointer;color:inherit;border:0;background:none;padding:0}
      button:focus-visible,select:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
      button:hover{color:var(--accent)}
      select:disabled,.switch:disabled{opacity:.65;cursor:default}
      .close{font-size:21px;line-height:24px;width:25px;color:var(--muted)}
      nav{border-bottom:1px solid var(--line);justify-content:flex-start;gap:22px;margin:5px 0 13px}
      nav button:focus-visible{outline:0;text-decoration:underline;text-underline-offset:4px;text-decoration-thickness:1px}nav button{color:var(--muted);padding:7px 1px;border-bottom:2px solid transparent}
      nav button[aria-pressed=true]{color:var(--accent);border-color:var(--accent);font-weight:600}
      .mode{display:flex;background:var(--field);border-radius:9px;padding:3px;margin-bottom:12px}
      .mode button{flex:1;padding:5px 2px;border-radius:7px}
      .mode button[aria-pressed=true],.switch[aria-checked=true]{background:var(--accent);color:var(--pen);font-weight:600}
      select{max-width:70%;border-radius:7px;background:var(--field);padding:6px;color:var(--ink)}
      .switchrow,.line{min-height:40px}
      .switch{width:33px;height:19px;background:var(--muted);border-radius:20px;flex:none}
      .switch:after{content:"";display:block;width:13px;height:13px;margin:3px;border-radius:50%;background:var(--paper)}
      .switch[aria-checked=true]:after{transform:translateX(14px);background:var(--pen)}
      p,small,footer{font-size:12px;color:var(--muted);margin:0}
      .note{border-top:1px solid var(--line);margin-top:8px;padding-top:6px}
      footer{margin-top:14px;min-height:20px;flex-wrap:wrap}
      footer button{color:var(--accent)}footer button:disabled{opacity:.55;cursor:default}
      .rate{font-size:29px;font-weight:550;color:var(--accent);line-height:1.2}
      .pair{margin:8px 0 4px}.pair strong{font-weight:550}
      .track{height:5px;border-radius:5px;background:var(--field);overflow:hidden;margin:8px 0 12px}
      .track i{display:block;background:var(--accent);height:100%}
      .models{margin-top:12px;border-top:1px solid var(--line);padding-top:4px}
      .models strong{font-size:12px;overflow-wrap:anywhere}
      .models .pair span{white-space:nowrap;color:var(--accent)}
      .models .track{height:3px}
      .empty{margin:14px 0 0}
      #deck{background:var(--field);border-radius:10px;margin:9px 0;padding:8px 11px}
      #deck .line{min-height:29px}#deck button{color:var(--accent);font-weight:600}
      #deck button:disabled{color:var(--muted);cursor:default}
      #deck-status:not(:empty),.finding{display:block;margin-top:7px}
      .finding{border-top:1px solid var(--line);padding-top:8px}
      .finding p{color:var(--ink)}.finding button{margin-top:6px}
      #deck[hidden]{display:none}
    </style>
    <section class="${dark?'dark':'light'}" role="dialog" aria-label="下一句设置与统计">
      <header><svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M2 5h11M2 11h7M2 17h4M10 16h8m-3-3 3 3-3 3m6-7v8"/></svg>
      <strong>下一句</strong><small>Alt + .</small><button class="close" aria-label="关闭">×</button></header>
      <nav><button data-section="prefs">预测设置</button><button data-section="stats">使用统计</button></nav>
      <main></main>
    </section>`;
    root.querySelector('.close').onclick=()=>closePanel(true);
    for(const b of root.querySelectorAll('nav button'))b.onclick=()=>{section=b.dataset.section;paint()};
    root.addEventListener('keydown',ev=>{
      if(ev.key==='Tab'){
        const items=[...root.querySelectorAll('button:not(:disabled),select')];
        const edge=ev.shiftKey?0:items.length-1;
        if(root.activeElement===items[edge]||root.activeElement===root.querySelector('section')){ev.preventDefault();items[ev.shiftKey?items.length-1:0].focus()}
      }
      ev.stopPropagation();
    });
    document.body.append(panel);paint();
    root.querySelector('section').tabIndex=-1;root.querySelector('section').style.outline='none';root.querySelector('section').focus({preventScroll:true});
  }
  function refresh(){
    if(!root||section!=='prefs')return;
    for(const b of root.querySelectorAll('[data-mode]'))b.setAttribute('aria-pressed',b.dataset.mode===prefs.mode);
    for(const b of root.querySelectorAll('[data-switch]'))b.setAttribute('aria-checked',!!prefs[b.dataset.switch]);
    const level=root.querySelector('#level'),choices=models[prefs.model];
    root.querySelector('#model').value=prefs.model;
    const labels={follow:choices?'模型默认':'跟随主对话',low:'低',medium:'中',high:'高',xhigh:'超高'};
    const values=!choices?Object.keys(labels):choices.length?choices:['follow'];
    if(level.dataset.model!==prefs.model){
      level.replaceChildren(...values.map(v=>new Option(labels[v],v)));
      level.dataset.model=prefs.model;
    }
    level.value=prefs.policy;
    level.disabled=values.length===1;
    root.querySelector('.cache-note').textContent=data.cacheError?'当前仅用内存，无法保存到本机':'最近 32 个对话 · 本机加密保存';
    root.querySelector('[data-switch=background]').disabled=prefs.mode!=='auto';
    root.querySelector('#prompt').value=prefs.promptMode;
    root.querySelector('#deck').hidden=prefs.promptMode!=='plus';
    if(!deckPreview)root.querySelector('#deck-open').disabled=prefs.mode==='off';
    root.querySelector('#prompt-note').textContent=prefs.promptMode==='plus'?
      '回看本对话较早的原话，判断你此刻还想完成什么。':prefs.promptMode==='natural'?
      '顺着上文接话、接梗，工作时保留你的限制。':(data.customPrompt?'本机底稿':'内置中文底稿')+
      (prefs.promptMode==='enhanced'?' · 原文不变，保留更多上下文，精选语气样本。':prefs.promptMode==='base'?' · 沿用原句，不追加调整。':' · 参考你的原话，保留任务限制。');
    root.querySelector('.count').textContent='本机已保存 '+data.count+' / 60 条';
    root.querySelector('footer button').disabled=!data.count;
  }
  function change(key,value){
    if(prefs[key]===value)return;
    prefs[key]=value;
    if(key==='model'){
      const choices=models[value];
      if(choices&&!choices.includes(prefs.policy))prefs.policy=choices[0]||'follow';
    }
    if(key!=='prefix'){cancel(false,'change:'+key);submitted=0;resetDeck();resetOrigins()}
    if(key==='learn'||value==='off'){hand=false;if(sent)sent.learn=false}
    if(key==='prefix')restore();
    emit({type:'settings',key,value});refresh();
  }
  function clearButton(type,b=root.querySelector('footer button')){
    b.onclick=()=>{
      if(b.dataset.confirm==='yes'){
        if(type==='clearSamples'||type==='clearCache'){cancel(false,type);resetOrigins()}
        emit({type});b.disabled=true;b.textContent='已清空';
      }else{
        const old=b.textContent;b.textContent='确认清空？';b.dataset.confirm='yes';
        setTimeout(()=>{if(b.isConnected){b.textContent=old;b.dataset.confirm='no'}},3000);
      }
    };
  }
  function paint(){
    deckPreview=null;
    const main=root.querySelector('main');
    for(const b of root.querySelectorAll('[data-section]'))b.setAttribute('aria-pressed',b.dataset.section===section);
    if(section==='prefs'){
      main.innerHTML=`<div class="mode" role="group" aria-label="预测方式"><button data-mode="auto">自动</button><button data-mode="manual">仅手动</button><button data-mode="off">暂停</button></div>
        <div class="line"><label for="model">预测模型</label><select id="model"><option value="follow">跟随当前模型</option></select></div>
        <div class="line"><label for="level">预测强度</label><select id="level"></select></div>
        <p>仅用于预测，不改变主对话。不可用时停止请求。</p>
        <div class="line"><label for="prompt">预测提示词</label><select id="prompt" aria-describedby="prompt-note"><option value="base">原句版</option><option value="enhanced">原句增强版</option><option value="plus">原句增强版 Plus</option><option value="tuned">调整版</option><option value="natural">活人版</option></select></div>
        <p id="prompt-note"></p>
        <div id="deck" hidden>
          <div class="line"><strong>检查演示稿衔接</strong><button id="deck-open">选择 PPTX…</button></div>
          <p>本机检查，预览后再决定是否用于本轮。每次预测消耗一次模型额度。</p>
          <p id="deck-status" role="status"></p><div id="deck-findings"></div>
        </div>
        <div class="switchrow"><span>后台预测</span><button class="switch" role="switch" data-switch="background" aria-label="后台预测" aria-describedby="background-note"></button></div>
        <p id="background-note">仅自动模式。切走后读取本轮记录供预测，活人版也用它确认空回复。会消耗额度。</p>
        <div class="switchrow"><span>输入时续写匹配的后半句</span><button class="switch" role="switch" data-switch="prefix" aria-label="前缀续写"></button></div>
        <p>空输入框按 Alt + / 重新预测，Esc 丢弃建议。</p>
        <div class="note"><div class="switchrow"><span>跨会话语气库</span><button class="switch" role="switch" data-switch="learn" aria-label="跨会话语气库"></button></div>
        <p>仅收录手打并发送的短句，跳过粘贴和 Tab 改写。开启后，预测时最多发送 3 条给所选模型。关闭后保留本地样本。</p></div>
        <footer><span class="count"></span><button>清空语气库</button></footer>
        <footer class="note"><span class="cache-note"></span><button id="clear-cache">清空预测缓存</button></footer>`;
      for(const b of main.querySelectorAll('[data-mode]'))b.onclick=()=>change('mode',b.dataset.mode);
      for(const b of main.querySelectorAll('[data-switch]'))b.onclick=()=>change(b.dataset.switch,!prefs[b.dataset.switch]);
      main.querySelector('#deck-open').onclick=pickDeck;
      main.querySelector('#prompt').onchange=ev=>change('promptMode',ev.target.value);
      const select=main.querySelector('#model');
      for(const name of Object.keys(models))select.add(new Option(name,name));
      select.onchange=ev=>change('model',ev.target.value);
      main.querySelector('#level').onchange=ev=>change('policy',ev.target.value);
      clearButton('clearSamples');clearButton('clearCache',main.querySelector('#clear-cache'));refresh();
    }else{
      const list=data.stats;
      const sum=k=>list.reduce((a,b)=>a+b[k],0);
      const shown=sum('shown'),used=sum('direct')+sum('edited'),calls=sum('calls');
      const pct=(a,b)=>b?Math.round(100*a/b)+'%':'—';
      main.innerHTML=`<div class="pair"><div><small>发送采纳率</small><div class="rate">${pct(used,shown)}</div></div><div>展示 ${shown} 次 · 采纳 ${used} 次</div></div>
        <div class="track"><i style="width:${shown?pct(used,shown):'0'}"></i></div>
        <div class="pair"><span>直接发送</span><strong>${sum('direct')} 次</strong></div>
        <div class="pair"><span>修改后发送</span><strong>${sum('edited')} 次</strong></div>
        <div class="pair"><span>估计少打</span><strong>${sum('saved')} 字</strong></div>
        <div class="pair"><span>平均等待</span><strong>${calls?(sum('seconds')/calls).toFixed(1)+' 秒':'—'}</strong></div>
        <div class="models"></div>
        <p>按实际发出的消息计入采纳，删空重现不重复统计。</p>
        <footer><span>累计成功请求 ${calls} 次</span><button>清空统计</button></footer>`;
      const models=main.querySelector('.models');
      if(!calls)models.innerHTML='<p class="empty">有预测记录后，这里会按模型和强度比较。</p>';
      for(const s of [...list].sort((a,b)=>b.shown-a.shown)){
        const block=document.createElement('div'),n=s.direct+s.edited;
        block.innerHTML=`<div class="pair"><strong></strong><span>${pct(n,s.shown)}</span></div>
          <small>采纳 ${n} / 展示 ${s.shown} 次 · 平均 ${(s.seconds/s.calls).toFixed(1)} 秒</small>
          <div class="track"><i style="width:${s.shown?pct(n,s.shown):'0'}"></i></div>`;
        block.querySelector('strong').textContent=s.name;models.append(block);
      }
      clearButton('clearStats');root.querySelector('footer button').disabled=!calls;
    }
    placePanel();
  }
  on('contextmenu',ev=>{
    if(!current||ev.shiftKey||composing)return;
    if((current.contains(ev.target)&&empty(current))||ghost?.contains(ev.target)){
      ev.preventDefault();ev.stopImmediatePropagation();openPanel();
    }
  });
  on('pointerdown',ev=>{if(panel&&!ev.composedPath().includes(panel))closePanel()});
  on('resize',placePanel);

  const timer=setInterval(()=>{if(Date.now()-last>20000)destroy()},5000);
  function destroy(){
    closed=true;clearTimeout(waker);clearTimeout(compTimer);clearTimeout(commitTimer);clearTimeout(restoreTimer);cancel(true,'destroy');closePanel();watch.disconnect();editorWatch.disconnect();ro.disconnect();
    events.abort();clearInterval(timer);style.remove();delete window.__agyTab;
  }
  window.__agyTab={owner,tick,deckResult,collect,sync,ready,show,recall,destroy,diag:()=>({events:trace.slice(),cancels:cancels.slice()})};
  // 热升级只在同页、同轮、未开始编辑时接回旧版仍可见的建议。
  const carry=window.__agyTabUpgrade;
  if(carry){
    delete window.__agyTabUpgrade;
    tick();
    if(carry.until>Date.now()&&current&&empty(current)&&!running(current)&&
       carry.href===location.href&&carry.node===lastUser()&&carry.model===JSON.stringify(model(current))&&
       prefs.mode!=='off'&&carry.text){
      pending={id:session+'-carry',model:carry.model,snapshot:JSON.stringify(messages(current,true).slice(-2)),text:carry.text,shown:true};
      restore();
    }
  }
  wake();
  return !!document.querySelector(editor);
};
// 桌面面板和离线演示共用这份候选表。实际请求前还须通过当前账号的 ACP 能力校验。
const four=['low','medium','high','xhigh'],three=['low','medium','high'];
module.exports.models={
  'Gemini Neon':four,'Gemini Carbon':three,'Gemini Helium':four,'Gemini Hydrogen':four,
  'Claude Sonnet 5.5':three,'Claude Opus 5.5':three,'Orchestrator (Neon)':[],'Orchestrator (Carbon)':[]
};
