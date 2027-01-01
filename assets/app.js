
const $=id=>document.getElementById(id);
const esc=s=>String(s).replace(/[<>&"]/g,'');
const state={running:false,enabled:true,fresh:false,lifecycle:'UNKNOWN',risk:'Unknown',known:false,hasCache:false,cacheAt:null,checkFailed:false,score:null,lastScore:null,uptime:null,uptimeStatus:'unavailable',lastSource:null,updatedAt:null,lastSeenAt:null,busy:false,log:[],activity:[],tpl:'Text',
 miners:[{n:'alpha-01 · UID 1',s:'NetUID 824 · Validator UID 2',score:'—',up:'—',hb:'live agent',main:true}],
 subnets:[{n:'TaoPocket (testnet)',t:'Developer tools',uid:'824',st:'Live testnet'}],
 deployments:[{n:'TaoPocket · NetUID 824',when:'Registered block 8,775,234 · extrinsic 8775234-0006',st:'LIVE · testnet',real:true}],
 notes:[{t:'Welcome to TaoPocket',d:'Live testnet miner and subnet. Test TAO only — nothing here touches real TAO.',read:false}]};
const TPLS=[['Text','Chat & language tasks','i-message'],['Image','Image generation','i-image'],
            ['Prediction','Forecasting tasks','i-chart'],['Data','Scraping & datasets','i-database']];
const STEPS=['Check testnet connection','Verify owner wallet (no keys asked)','Check registration cost',
 'Create subnet on testnet','Apply safe default rules','Register validator + starter miners','Start subnet'];

/* ---------- toasts / modal ---------- */
function toast(title,body,warn){
 document.querySelectorAll('#toasts .toast').forEach(e=>e.remove());
 const t=document.createElement('div');t.className='toast'+(warn?' warn':'');
 t.innerHTML='<svg class="ic"><use href="#'+(warn?'i-alert':'i-check')+'"/></svg><div><b>'+esc(title)+'</b>'+esc(body||'')+'</div>';
 $('toasts').appendChild(t);
 setTimeout(()=>{t.classList.add('out');setTimeout(()=>t.remove(),320);},4200);}
let modalCb=null;
function confirmAction(cmd){
 const isStop=cmd==='STOP';
 if(isStop&&state.known&&!state.enabled){toast('Already disabled','Miner alpha-01 (UID 1) is already disabled ('+state.lifecycle+'). Reply RESTART to enable it.',true);return;}
 if(!isStop&&state.known&&state.running){toast('Already running','Miner alpha-01 (UID 1) is running with a fresh heartbeat.',false);return;}
 if(!isStop&&state.known&&state.enabled&&!state.fresh){/* serverless tick on RESTART revives + acknowledges */}
 $('modalTitle').textContent=isStop?'Stop the testnet miner?':'Restart the testnet miner?';
 $('modalText').textContent=isStop
  ?'This will pause miner alpha-01 (UID 1) on NetUID 824. Estimated emissions loss while stopped: test TAO only, no cash value — no per-hour figure is claimed. The agent acknowledges and pauses its work loop; dashboard, Telegram and WhatsApp then report the same state.'
  :'This saves RESTART for the real testnet Miner alpha-01 (UID 1). It is only reported RUNNING after the agent acknowledges and its heartbeat is fresh — if the process is offline, TaoPocket will say so instead of claiming recovery. Test TAO only.';
 const btn=$('modalConfirm');btn.textContent=isStop?'Stop miner':'Restart miner';
 btn.className='btn '+(isStop?'danger':'primary');
 modalCb=()=>{closeModal();isStop?stopMiner():sendCmd('RESTART');};
 $('modalBack').classList.add('open');btn.focus();}
function closeModal(){$('modalBack').classList.remove('open');modalCb=null;}
$('modalConfirm').addEventListener('click',()=>{if(modalCb)modalCb();});
$('modalBack').addEventListener('click',e=>{if(e.target.id==='modalBack')closeModal();});
addEventListener('keydown',e=>{if(e.key==='Escape'){closeModal();$('moreSheet').classList.remove('open');}});

/* ---------- chat / log / activity ---------- */
function msg(text,me,alert){if(state._lastMsg===text+(me?'|me':''))return;state._lastMsg=text+(me?'|me':'');document.querySelectorAll('.chat').forEach(c=>{const d=document.createElement('div');
 d.className='msg'+(me?' me':'')+(alert?' alert':'');d.textContent=text;c.appendChild(d);c.scrollTop=c.scrollHeight;});}
function logCmd(c){if(state.log[0]&&state.log[0].c===c)return;state.log.unshift({t:new Date().toLocaleTimeString([],{hour:'2-digit',minute:'2-digit',second:'2-digit'}),c});
 const cl=$('cmdLog');if(cl)cl.innerHTML=state.log.slice(0,8).map(x=>'<div style="padding:8px 0;border-bottom:1px solid var(--line)"><span style="font-family:var(--mono);font-size:12px;color:var(--sky-faint)">'+x.t+'</span> — '+esc(x.c)+'</div>').join('');}
function addActivity(icon,title,detail){
 state.activity.unshift({icon,title,detail,t:new Date().toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'})});
 $('activityList').innerHTML=state.activity.slice(0,6).map(a=>
  '<div class="activity-item"><div class="a-ic"><svg class="ic sm"><use href="#'+a.icon+'"/></svg></div><div><b>'+esc(a.title)+'</b><small>'+esc(a.detail)+'</small></div><time>'+a.t+'</time></div>').join('');}
function notify(t,d){try{const p=JSON.parse(localStorage.getItem('taopocket-prefs-v1')||'{}');if(p.chatAlerts===false)return;}catch(e){}if(state.notes[0]&&state.notes[0].t===t)return;state.notes.unshift({t,d,read:false,at:new Date().toISOString()});renderNotes();if(typeof persistNotes==='function')persistNotes();}
/* Cross-channel notifications: server persists one entry per real
   control change (any source). First known poll seeds the panel
   silently; later polls toast only genuinely new ids. */
function mergeServerNotes(list,announce){
 if(!Array.isArray(list)||!list.length)return false;
 const known=new Set(state.notes.map(n=>n.id).filter(Boolean));
 const fresh=list.filter(n=>n&&n.id&&!known.has(n.id));
 if(!fresh.length)return false;
 const firstSeed=!state._serverNotesSeeded;
 state._serverNotesSeeded=true;
 fresh.slice().reverse().forEach(n=>{
  state.notes.unshift({id:n.id,t:n.title,d:n.detail+' · '+new Date(n.at).toLocaleString([],{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'}),read:false,at:n.at});});
 state.notes=state.notes.slice(0,30);renderNotes();
 if(typeof persistNotes==='function')persistNotes();
 if(announce&&!firstSeed){
  const n=fresh[fresh.length-1];
  let inSite=true;try{inSite=JSON.parse(localStorage.getItem('taopocket-prefs-v1')||'{}').chatAlerts!==false;}catch(e){}
  if(inSite)toast(n.title,n.detail,n.command==='STOP');
  if(typeof pushFallbackPopup==='function')pushFallbackPopup(n);
  addActivity(n.command==='STOP'?'i-alert':'i-refresh',n.title,'Cross-channel notification · NetUID 824');
  return true;
 }
 return false;
}
function renderNotes(){const un=state.notes.filter(n=>!n.read).length;
 [$('noteBdg')].forEach(b=>{if(b){b.textContent=un;b.style.display=un?'':'none';}});
 document.querySelectorAll('.more-sheet .bdg').forEach(b=>{b.textContent=un;b.style.display=un?'':'none';});
 $('noteList').innerHTML=state.notes.length?state.notes.map((n,i)=>
  '<div class="note-item"><div><b>'+esc(n.t)+'</b><small>'+esc(n.d)+'</small></div>'+
  (n.read?'<span class="pill sky" style="margin-left:auto">READ</span>'
         :'<button class="btn secondary sm" onclick="readNote('+i+')">Mark read</button>')+'</div>').join('')
  :'<div class="empty"><svg class="ic lg"><use href="#i-bell"/></svg><b>All caught up</b>No notifications right now.</div>';}
function readNote(i){state.notes[i].read=true;renderNotes();}
function toggleSetting(el,name){el.classList.toggle('on');
 const on=el.classList.contains('on');el.setAttribute('aria-pressed',on);
 toast(name+(on?' on':' off'),'Saved on this device.');}

function syncControlButtons(){
 document.querySelectorAll('[data-control]').forEach(b=>{
  const cmd=b.dataset.control;
  b.disabled=!!state.busy||(cmd==='STOP'&&state.known&&!state.enabled)||(cmd==='RESTART'&&state.known&&state.running);
  b.setAttribute('aria-disabled',b.disabled?'true':'false');
 });
}
/* ---------- render ---------- */
function minerAction(m){
 if(!m.main)return '<span class="mode offline"><i></i>OFFLINE</span>';
 return state.enabled
  ?'<button class="btn danger sm op-btn" data-control="STOP" onclick="confirmAction(\'STOP\')">Stop miner</button>'
  :'<button class="btn primary sm op-btn" data-control="RESTART" onclick="confirmAction(\'RESTART\')">Restart miner</button>';}
function scoreLabel(){return state.score!=null?state.score+'/100':state.lastScore!=null?state.lastScore+'/100 last known':'First measurement in progress';}
function uptimeLabel(){return state.uptime!=null?state.uptime+'%':state.uptimeStatus==='collecting'?'Collecting '+(state.agent?Math.min(state.agent.uptimeSampleIntervals||0,10):0)+'/10':'First measurement in progress';}
function cacheSet(k,v){try{localStorage.setItem(k,JSON.stringify(v));}catch(e){}}
function cacheGet(k){try{return JSON.parse(localStorage.getItem(k)||'null');}catch(e){return null;}}
function render(){
 const r=state.running, disp=state.known||state.hasCache, lc=disp?state.lifecycle:(state.checkFailed?'API ERROR':'CHECKING');
 document.querySelectorAll('.agent-mode').forEach(e=>{e.className=e.className.replace(/\b(live|offline)\b/g,'').trim()+' '+(r?'live':'offline');e.innerHTML='<i></i>'+(!disp?'CHECKING':r?'LIVE · TESTNET':lc);});
 const mm=$('minerMode');if(mm){mm.className='mode '+(r?'live':'offline');mm.innerHTML='<i></i>'+(!disp?'CHECKING miner':r?'LIVE miner':lc+' miner');}
 document.querySelectorAll('.agent-mode-text').forEach(e=>e.textContent=!disp?'checking heartbeat…':r?'live heartbeat · NetUID 824':state.hasCache&&!state.known?'last known · refreshing… · NetUID 824':lc.toLowerCase()+' · desired '+(state.enabled?'running':'stopped')+' · NetUID 824');
 const seen=state.lastSeenAt?new Date(state.lastSeenAt).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit',second:'2-digit'}):null;
 $('pvStatus').textContent=!disp?'Checking…':r?'Running':lc;
 $('pvDot').className='dot pulse'+(r?'':' off');
 $('pvSince').textContent=!disp?'alpha-01 · Miner UID 1 · checking heartbeat':'alpha-01 · Miner UID 1 · '+(state.fresh?'fresh heartbeat':'last heartbeat '+(seen||'not recorded'));
 $('pvRiskD').textContent=!disp?'checking':r?'fresh heartbeat + validator score':lc.toLowerCase()+' · not a live reading';
 $('pvScore').textContent=scoreLabel();$('pvUp').textContent=uptimeLabel();
 $('pvRisk').textContent=disp?state.risk:'Unknown';
 $('kStatus').textContent=!disp?'Checking…':r?'Running':lc;$('kDot').className='dot pulse'+(r?'':' off');
 $('kSince').innerHTML=!disp?'Checking heartbeat…':r?'Live agent heartbeat · acknowledged':'<span class="last-known">'+lc+' · desired '+(state.enabled?'RUNNING':'STOPPED')+' · last heartbeat '+(seen||'not recorded')+'</span>';
 $('kScore').textContent=state.score!=null?state.score:state.lastScore!=null?state.lastScore:'First measurement in progress';$('kScore').style.fontSize=state.score!=null||state.lastScore!=null?'':'15px';const _sp=$('kScoreProg');if(_sp)_sp.style.width=(state.score!=null?100:state.lastScore!=null?70:25)+'%';
 $('kScoreD').textContent=state.score!=null?(state.score>=80?'▲ healthy range':'Validator score is live'):state.lastScore!=null?'Last known score · not live':'Score unavailable yet';
 $('kScoreD').className=state.score!=null&&state.score>=80?'up':'down';
 $('kScoreSrc').textContent=state.score!=null?'Validator UID 2 score from real challenge answers + heartbeat freshness':'Shown only as last known when heartbeat or validator score is stale';
 $('kUp').textContent=uptimeLabel();$('kUpD').textContent=state.uptime!=null?'Measured this agent epoch':state.uptimeStatus==='collecting'?'Collecting heartbeat intervals this epoch':'Uptime unavailable — no measured epoch yet';
 $('kRisk').textContent=disp?state.risk:'Unknown';$('kRiskD').textContent=r?'Heartbeat fresh':lc==='OFFLINE'?'Agent offline — serverless tick revives on poll/STATUS':lc==='STOPPED'?'Disabled by operator':'Waiting for acknowledgement';
 const kv=$('kVal');if(kv){const vs=state.agent&&state.agent.validatorScore;kv.textContent=vs!=null?vs+'/100':'First measurement in progress';kv.style.fontSize=vs!=null?'':'15px';$('kValD').textContent=state.agent&&state.agent.validatorFresh?'Validator UID 2 · fresh':'Validator UID 2 · last known / stale';}
 const kh=$('kHb');if(kh){kh.textContent=seen||'First measurement in progress';kh.style.fontSize=seen?'20px':'15px';$('kHbD').textContent=!disp?'Checking…':state.fresh?'Fresh heartbeat':'Stale / offline — last recorded';}
 $('rRisk').textContent=disp?state.risk:'Unknown';$('rRiskD').textContent=r?'Miner UID 1 running':lc==='OFFLINE'?'Agent offline — tick revives on poll/STATUS':'Restart miner to clear risk';
 $('rEarn').textContent=r?'Testnet only':'At risk';
 $('liveText').textContent=!disp?'Checking Miner alpha-01 (UID 1) heartbeat on NetUID 824…':r?'Miner alpha-01 (UID 1) is running on NetUID 824. Health is the fresh Validator UID 2 score, uptime is measured this agent epoch, and chain proof is live.'
  :'Miner alpha-01 (UID 1) is '+lc+'. Desired state is '+(state.enabled?'RUNNING':'STOPPED')+'. Any score shown is last known, not a live reading.';
 $('insight').textContent=(()=>{const u=state.uptime;if(u!=null&&u>95)return 'Your miner is healthy ('+u.toFixed(1)+'% measured uptime). The remaining '+(100-u).toFixed(1)+'% downtime is exactly what chat alerts catch in ~30s. Test TAO only — no cash loss claimed.';
 if(u!=null&&u<80)return 'Measured uptime is '+u.toFixed(1)+'% this epoch — significant downtime has been recorded (missed beats count honestly). '+(state.running?'Miner is running now; keep Telegram alerts on.':'Reply RESTART / tap Restart to recover, then wait for fresh heartbeat.');
 if(u!=null)return 'Measured uptime is '+u.toFixed(1)+'% this epoch. Heartbeat is '+(state.fresh?'fresh':'stale')+'; chat alerts prevent silent downtime.';
 return 'First uptime measurement in progress — collecting heartbeat intervals before claiming a percentage.';})();
 let _miners=state.miners;
 $('minerRows').innerHTML=_miners.length?_miners.map(m=>{const off=m.main&&!r;
  const hb=m.main?(!disp?'checking':state.fresh?'fresh · '+(seen||'just now'):'last '+(seen||'not recorded')):m.hb;
  const st=m.main?('<span class="mode '+(r?'live':'offline')+'"><i></i>'+lc+'</span>'):'<span class="mode offline"><i></i>OFFLINE</span>';
  return '<tr'+(off?' class="stale"':'')+'><td><b>'+m.n+'</b></td><td>1</td><td>824</td>'+
   '<td>'+st+'</td><td>'+(m.main?scoreLabel():m.score+'/100')+'</td><td>'+(m.main?uptimeLabel():m.up)+'</td><td>'+hb+'</td><td>'+minerAction(m)+'</td></tr>';}).join(''):'<tr><td colspan="8">Miner unavailable.</td></tr>';
 $('minerCards').innerHTML=_miners.length?_miners.map(m=>{const off=m.main&&!r;
  return '<div class="miner-card'+(off?' stale':'')+'"><div class="mc-head"><span class="dot'+(off?' off':' pulse')+'"></span><b>'+m.n+'</b>'+(m.main&&r?' <span class="mode live"><i></i>LIVE</span>':' <span class="mode offline"><i></i>'+(m.main?lc:'OFFLINE')+'</span>')+
  '</div>'+
  '<div class="mc-sub">'+m.s+'</div>'+
  '<div class="mc-grid"><div><small>Health'+(state.score==null&&state.lastScore!=null?' · last known':'')+'</small><b>'+(m.main?scoreLabel():m.score+'/100')+'</b></div>'+
  '<div><small>Uptime</small><b>'+(m.main?uptimeLabel():m.up)+'</b></div>'+
  '<div><small>Heartbeat</small><b style="font-size:13px">'+(m.main?(!disp?'checking':state.fresh?'fresh':('last '+(seen||'not recorded'))):m.hb)+'</b></div>'+
  '<div><small>Risk</small><b style="font-size:13px">'+(m.main?state.risk:'—')+'</b></div></div>'+
  (m.main?'<div class="mc-actions">'+minerAction(m)+'<button class="btn secondary sm op-btn" onclick="sendCmd(\'STATUS\')">Status</button></div>':'')+'</div>';}).join(''):'<div class="empty"><b>Miner unavailable</b></div>';
 const _ms=$('mStatus');if(_ms){_ms.textContent=!disp?'Checking…':r?'Running':lc;$('mDot').className='dot pulse'+(r?'':' off');const mm2=$('mMode');mm2.className='mode '+(r?'live':'offline');mm2.innerHTML='<i></i>'+(!disp?'CHECKING':r?'LIVE · RUNNING':lc);
 $('mSince').textContent=!disp?'Checking heartbeat…':r?'Fresh heartbeat · acknowledged · Validator UID 2 scoring':lc+' · desired '+(state.enabled?'RUNNING':'STOPPED')+' · last heartbeat '+(seen||'not recorded')+' · figures last known';
 $('mHealth').textContent=scoreLabel();$('mHealthD').textContent=state.score!=null?'live validator score':'last known / collecting';
 const _vs=state.agent&&state.agent.validatorScore;$('mVal').textContent=_vs!=null?_vs+'/100':'Collecting';$('mValD').textContent=state.agent&&state.agent.validatorFresh?'fresh challenge score':'last known / stale';
 $('mUp').textContent=uptimeLabel();$('mHb').textContent=seen||'Collecting';$('mHbD').textContent=state.fresh?'fresh heartbeat':'stale / stopped';$('mRisk').textContent=disp?state.risk:'Unknown';
 const _hist=(state.agent&&state.agent.history)||[];$('mChartMeta').textContent=_hist.length?_hist.length+' recorded validator rounds':'Collecting recorded rounds';}
 $('deployList').innerHTML=state.deployments.map(d=>
  '<div class="note-item"><div><b>'+esc(d.n)+'</b><small>'+esc(d.when)+'</small></div>'+
  '<span class="mode '+(d.real?'live':'demo')+'" style="margin-left:auto"><i></i>'+esc(d.st)+'</span></div>').join('');
 const pl=$('productLive');if(pl)pl.innerHTML='<div><small>Miner UID 1</small><b>'+lc+'</b><span>'+(state.fresh?'fresh heartbeat':seen?'last heartbeat '+seen:'checking')+'</span></div><div><small>Health</small><b>'+scoreLabel()+'</b><span>Validator UID 2</span></div><div><small>Uptime</small><b>'+uptimeLabel()+'</b><span>heartbeat-measured</span></div><div><small>NetUID 824</small><b>'+(chartState.proof?esc(chartState.proof.subnetState):'Verifying')+'</b><span>'+(chartState.proof?'block '+fmtN(chartState.proof.currentBlock):'testnet RPC')+'</span></div>';
 syncControlButtons();
 drawAll();
}

/* ---------- shared live testnet-miner state (/api/state) ---------- */
function applySharedState(d,announce,isCache){const tc=$('tgSubCount');if(tc&&typeof d.alertSubscribers==='number')tc.textContent=d.alertSubscribers?('Alerts currently ON for '+d.alertSubscribers+' Telegram chat'+(d.alertSubscribers===1?'':'s')+'.'):('No Telegram chats have alerts on yet — tap Start in the bot.');
 if(!d||!d.state||!d.agent)return;
 const wasKnown=state.known, wasLifecycle=state.lifecycle;
 const a=d.agent;
 state.known=!isCache; if(isCache){state.hasCache=true;state.cacheAt=d.at||null;}else state.checkFailed=false;
 state.running=!isCache&&!!a.running;state.enabled=a.enabled!==false;state.fresh=!!a.heartbeatFresh;
 state.lifecycle=a.lifecycle||d.state.lifecycle||'UNKNOWN';
 state.risk=a.rewardsRisk||'Unknown';
 state.score=a.healthScore!=null?a.healthScore:null;
 state.lastScore=a.lastKnownHealthScore!=null?a.lastKnownHealthScore:null;
 state.uptime=a.uptimePct!=null?a.uptimePct:null;
 state.uptimeStatus=a.uptimeStatus||'unavailable';
 state.agent=a;
 state.lastSource=d.state.lastSource;
 state.updatedAt=d.state.updatedAt||null;
 if(a.heartbeatAt)state.lastSeenAt=a.heartbeatAt;
 const noteToasted=mergeServerNotes(d.state.notifications,announce&&wasKnown);
 // Never announce on the first poll: opening/touching tabs did not
 // change the miner. Only real lifecycle transitions after a known
 // baseline produce toast/notification/activity.
 if(announce&&wasKnown&&wasLifecycle!==state.lifecycle&&!noteToasted){
  const src=d.state.lastSource||'shared state';
  logCmd(state.lifecycle+' — via '+src);
  msg(state.running?'✅ Miner alpha-01 (UID 1) is RUNNING on NetUID 824.\nHealth '+scoreLabel()+'.'
   :'⚠ TaoPocket alert\nMiner alpha-01 (UID 1) is now '+state.lifecycle+' on NetUID 824 (desired '+(state.enabled?'RUNNING':'STOPPED')+').',false,!state.running);
  notify('Miner alpha-01 (UID 1) '+state.lifecycle,'Live testnet agent state changed via '+src+'.');
  addActivity(state.running?'i-refresh':'i-alert','Miner '+state.lifecycle,'Live agent state via '+src);
  toast('Testnet miner '+state.lifecycle,'Live agent state updated via '+src+'.',!state.running);
 }
 if(!state._activitySeeded){state._activitySeeded=true;const ev=[];
  if(a.lastCommandAt)ev.push({icon:'i-refresh',title:'Miner '+a.lastCommand,detail:'via '+(a.lastSource||'shared state')+' · lifecycle '+state.lifecycle,t:new Date(a.lastCommandAt).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'})});
  (a.history||[]).slice(-4).reverse().forEach(h=>ev.push({icon:h.correct===false?'i-alert':'i-check',title:'Validator round '+(h.score!=null?h.score+'/100':''),detail:(h.correct===false?'Wrong answer':'Correct answer')+(typeof h.latencyMs==='number'?' · '+h.latencyMs+' ms':''),t:new Date(h.at).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'})}));
  if(a.heartbeatAt)ev.unshift({icon:'i-activity',title:'Heartbeat '+(a.heartbeatFresh?'fresh':'last recorded'),detail:'Miner UID 1 · '+(a.heartbeatAgeS!=null?a.heartbeatAgeS+'s ago':''),t:new Date(a.heartbeatAt).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'})});
  ev.push({icon:'i-layers',title:'Miner alpha-01 registered',detail:'NetUID 824 · registered block 8,775,234 · extrinsic 8775234-0006',t:'chain'});
  if(a.firstSeenAt)ev.push({icon:'i-activity',title:'First heartbeat received',detail:'Miner UID 1 agent first seen',t:new Date(a.firstSeenAt).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'})});
  if(a.history&&a.history[0])ev.push({icon:'i-check',title:'Validator UID 2 first score',detail:(a.history[0].score!=null?a.history[0].score+'/100':'recorded round'),t:new Date(a.history[0].at).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'})});
  state.activity=ev.slice(0,6);
  $('activityList').innerHTML=state.activity.length?state.activity.map(x=>'<div class="activity-item"><div class="a-ic"><svg class="ic sm"><use href="#'+x.icon+'"/></svg></div><div><b>'+esc(x.title)+'</b><small>'+esc(x.detail)+'</small></div><time>'+x.t+'</time></div>').join(''):'<div class="empty"><b>No activity yet</b>Validator rounds will appear here.</div>';}
 cacheSet('taopocket-last-state',{at:new Date().toISOString(),agent:a,state:d.state,alertSubscribers:d.alertSubscribers});
 render();}
async function postSharedCommand(command){
 try{
  const r=await fetch('/api/state',{method:'POST',credentials:'same-origin',
   headers:{'Content-Type':'application/json','X-TaoPocket-Control':'1'},
   body:JSON.stringify({command:command,source:'dashboard'}),cache:'no-store'});
  const d=await r.json().catch(()=>({}));
  if(r.ok&&d.ok){applySharedState(d,false);return d;}
  return {_error:d.error||('Control request failed ('+r.status+').'),_status:r.status,_code:d.code||null};
 }catch(e){return {_error:'Could not reach the miner control API. Status was not changed locally.'};}}
async function pollSharedState(){
 try{
  const r=await fetch('/api/state',{cache:'no-store',credentials:'same-origin'});
  const d=await r.json().catch(()=>({}));
  if(r.ok&&d.ok)applySharedState(d,true);
  else{state.checkFailed=true;render();const k=$('kSince');if(k)k.innerHTML='API ERROR — state unavailable, values shown are last known'+(state.lastSeenAt?' (heartbeat '+new Date(state.lastSeenAt).toLocaleTimeString()+')':'')+'. <button class="btn secondary sm" onclick="pollSharedState()">Retry</button>';}
 }catch(e){state.checkFailed=true;render();const k=$('kSince');if(k)k.innerHTML='API ERROR — could not reach miner state, values shown are last known. <button class="btn secondary sm" onclick="pollSharedState()">Retry</button>';}}
function setBusy(busy,label){
 state.busy=busy;
 syncControlButtons();
 const b=$('topRestart');
 if(b)b.innerHTML=busy?'<span class="spin"></span>'+(label||'Working…'):'<svg class="ic sm"><use href="#i-refresh"/></svg>Restart miner';
 const sb=$('topStop');
 if(sb)sb.innerHTML=busy?'<span class="spin"></span>'+(label||'Working…'):'<svg class="ic sm"><use href="#i-alert"/></svg>Stop miner';}
function alertResult(d){
 if(!d||d._error)return '';
 if(!d.alerts)return '';
 if(d.alerts.sent)return 'Telegram alert sent to '+d.alerts.sent+' subscriber'+(d.alerts.sent===1?'':'s')+'. ';
 if(d.alerts.skipped==='no_subscribers')return 'No Telegram alerts ON yet — open @Taopocketbot and tap Start. ';
 return '';}
function stopMiner(){
 if(state.known&&!state.enabled){toast('Already disabled','Miner alpha-01 (UID 1) is already disabled ('+state.lifecycle+').',true);return;}
 logCmd('STOP — testnet miner');setBusy(true,'Saving STOP…');
 postSharedCommand('STOP').then(d=>{setBusy(false);
  if(!d||d._error){toast('Stop not confirmed',(d&&d._error)||'Could not reach the miner control API.',true);render();return;}
  msg(d.reply||'STOP saved.',false,true);
  notify('Miner alpha-01 (UID 1) '+state.lifecycle,'STOP saved to the authoritative miner state.');
  addActivity('i-alert','Miner '+state.lifecycle,'STOP saved · acknowledgement '+(state.lifecycle==='STOPPING'?'pending':'confirmed'));
  toast(state.lifecycle==='STOPPING'?'STOP saved — waiting for agent':'Testnet miner stopped',alertResult(d)+'Lifecycle: '+state.lifecycle+'.',true);
  [3000,8000,15000].forEach(t=>setTimeout(pollSharedState,t));});}
function sendCmd(raw){
 const c=(raw||'').trim().toUpperCase();if(!c)return;
 msg(c,true);logCmd(c);
 if(['RESTART','STOP','STATUS','HELP'].includes(c)){
  if(c==='STOP'){stopMiner();return;}
  setBusy(true,c==='RESTART'?'Saving RESTART…':'Checking miner…');
  postSharedCommand(c).then(d=>{setBusy(false);
   if(d&&d._error){msg('⚠ '+d._error,false,true);toast('Command not applied',d._error,true);}
   else if(d&&d.reply)msg(d.reply);
   else if(c==='STATUS')msg('📊 Miner alpha-01 (UID 1) '+state.lifecycle+' on NetUID 824\nHealth '+scoreLabel()+' · Uptime '+uptimeLabel());
   else if(c==='HELP')msg('Commands:\nRESTART — enable miner\nSTATUS — health summary\nSTOP — stop miner agent\nHELP — this list');
   if(c==='RESTART'&&d&&!d._error){addActivity('i-refresh','Restart saved','Miner UID 1 · lifecycle '+state.lifecycle);
    toast(state.running?'Testnet miner running':'Restart saved — not recovered yet',alertResult(d)+(state.running?'Fresh heartbeat confirmed.':'Lifecycle: '+state.lifecycle+'. Waiting for acknowledgement + fresh heartbeat.'),!state.running);
    [3000,8000,15000,25000,40000].forEach(t=>setTimeout(pollSharedState,t));}
   render();});}
 else msg('Unknown command. Try RESTART, STATUS, STOP or HELP.');
 render();}
function sendFromInput(){sendCmd($('chatIn').value);$('chatIn').value='';}

/* ---------- deployer live checks ---------- */
async function runLiveChecks(){
 const box=$('liveChecks');box.style.display='block';box.textContent='Checking live testnet…';
 try{
  const params=new URLSearchParams();
  const name=$('subnetName').value.trim(); if(name)params.set('name',name);
  const ck=$('deployColdkey')?$('deployColdkey').value.trim():''; if(ck)params.set('coldkey',ck);
  const hk=$('deployHotkey')?$('deployHotkey').value.trim():''; if(hk)params.set('hotkey',hk);
  const w=$('deployWallet')?$('deployWallet').value.trim():''; if(w)params.set('wallet',w);
  const hn=$('deployHotkeyName')?$('deployHotkeyName').value.trim():''; if(hn)params.set('hotkeyName',hn);
  const r=await fetch('/api/deployer?'+params.toString());const d=await r.json();
  if(!d.ok)throw new Error(d.error||'check failed');
  window._deployCost=d.registrationCostTestTao;window._deployCommands=d.commands;
  const checks=(d.checks||[]).map(c=>'<div>'+(c.pass===true?'✅':c.pass===false?'⏳':'ℹ️')+' <b>'+esc(c.label)+'</b>'+(c.value?' — '+esc(String(c.value)):'')+'</div>').join('');
  box.innerHTML='<b>'+esc(d.dryRun)+'</b><br>Live cost: <b>'+d.registrationCostTestTao+' test TAO</b> · Balance ('+esc(d.balanceFor)+'): <b>'+Number(d.balanceTestTao).toFixed(3)+' test TAO</b><br>Rate limit: one registration per '+d.rateLimitBlocks+' blocks per coldkey · current block '+d.currentBlock+' · total testnet subnets '+d.totalNetworks+'<div style="margin-top:8px">'+checks+'</div><small>LIVE chain data · checked '+new Date(d.checkedAt).toLocaleTimeString()+' · Checking spends nothing. You sign in btcli; TaoPocket holds no keys.</small>';
  const dc=$('deployCommands');
  if(dc&&d.commands){dc.style.display=d.ready?'block':'none';
   $('deployCmdText').textContent='# 1) Dry-run first (free, catches problems)\n'+d.commands.dryRun+'\n\n# 2) Register — btcli asks your password + confirmation\n'+d.commands.register+'\n\n# 3) After the chain delay, start it (use your new NetUID)\n'+d.commands.start;}
 }catch(e){box.innerHTML='Live check unavailable: '+esc(e.message);}
}
function copyDeployCommands(){const t=$('deployCmdText').textContent;if(navigator.clipboard)navigator.clipboard.writeText(t).then(()=>toast('Commands copied','Dry-run first. You sign in btcli.'));else toast('Copy failed','Select the commands and copy manually.');}
async function verifyDeployment(){
 const box=$('verifyResult');box.style.display='block';box.textContent='Reading subnet owner from chain…';
 try{
  const params=new URLSearchParams({verifyNetuid:$('verifyNetuid').value.trim()});
  const ck=$('deployColdkey').value.trim(); if(ck)params.set('coldkey',ck);
  const r=await fetch('/api/deployer?'+params.toString());const d=await r.json();
  if(!d.ok)throw new Error(d.error||'verify failed');
  box.innerHTML=d.registered
   ?(d.matchesColdkey===true?'✅ <b>Verified yours.</b> NetUID '+d.verifyNetuid+' owner on chain matches your coldkey.<br>Owner: <code>'+esc(d.owner)+'</code><br>Owner hotkey: <code>'+esc(d.ownerHotkey||'—')+'</code><br><small>Block '+d.currentBlock+' · checked '+new Date(d.checkedAt).toLocaleTimeString()+' · '+esc(d.note)+'</small>'
     :'ℹ️ <b>Registered, owner differs.</b> NetUID '+d.verifyNetuid+' owner: <code>'+esc(d.owner)+'</code>'+(d.matchesColdkey===false?'<br>That is not the coldkey you pasted.':'')+'<br><small>Block '+d.currentBlock+' · '+esc(d.note)+'</small>')
   :'⏳ <b>Not registered yet.</b> '+esc(d.note)+'<br><small>Block '+d.currentBlock+'</small>';
 }catch(e){box.innerHTML='Verify unavailable: '+esc(e.message);}
}
runLiveChecks();
/* ---------- deployer simulation ---------- */
$('tpls').innerHTML=TPLS.map(t=>'<button class="tpl'+(t[0]===state.tpl?' sel':'')+'" role="radio" aria-checked="'+(t[0]===state.tpl)+'" onclick="pickTpl(\''+t[0]+'\',this)"><span class="tic"><svg class="ic lg"><use href="#'+t[2]+'"/></svg></span><b>'+t[0]+'</b><small>'+t[1]+'</small></button>').join('');
function pickTpl(t,el){state.tpl=t;document.querySelectorAll('.tpl').forEach(x=>{x.classList.remove('sel');x.setAttribute('aria-checked','false');});
 el.classList.add('sel');el.setAttribute('aria-checked','true');}
const STEP_WHY=['Verifies RPC endpoint test.finney.opentensor.ai responds. Fails if: network down, wrong endpoint, rate limited.','Confirms owner wallet exists without asking for seed phrase/private keys. Fails if wallet is missing or locked.','Reads live registration cost + owner balance. Fails if balance is below cost + fee.','The real registration extrinsic. NetUID 824 completed this at block 8,775,234; rehearsal registers nothing.','Applies safe default hyperparameters. Fails if values are out of chain bounds.','Registers validator + starter miners (UID 2 / UID 1 on 824). Fails if hotkeys are already registered.','Starts the subnet so tempo/emission rounds run. Fails if subnet is not yet active.'];
$('workflowSteps').innerHTML=STEPS.map((s,i)=>
 '<details class="judge-details" style="margin:6px 0"><summary><span class="st" style="display:inline-grid;place-items:center;width:22px;height:22px;border:1px solid var(--line-2);border-radius:50%;margin-right:9px">✓</span>'+s+' <span class="pill '+(i===3?'ok':'sky')+'" style="margin-left:6px">'+(i===3?'DONE · NETUID 824':'CHECK')+'</span></summary><p>'+STEP_WHY[i]+'</p></details>').join('');
let deploying=false;
function deploy(){
 if(deploying)return;
 const raw=$('subnetName').value.trim();
 const hint=$('nameHint');
 if(raw.length<2||raw.length>32||!/^[A-Za-z0-9 ]+$/.test(raw)){hint.textContent='Enter 2–32 letters, numbers and spaces.';hint.className='hint err';$('subnetName').focus();return;}
 hint.textContent='Letters, numbers and spaces, 2–32 characters. Live check validates the name; rehearsal registers nothing.';hint.className='hint';
 const name=esc(raw);
 deploying=true;
 const btn=$('deployBtn');btn.disabled=true;
 btn.innerHTML='<span class="spin"></span>Running rehearsal checks…';
 $('deployResult').style.display='none';
 $('steps').innerHTML=STEPS.map((s,i)=>'<div class="flow-step" id="st'+i+'"><span class="st">'+(i+1)+'</span><span>Simulation: '+s.charAt(0).toLowerCase()+s.slice(1)+'</span></div>').join('');
 STEPS.forEach((s,i)=>{
  setTimeout(()=>{const el=$('st'+i);el.classList.add('running');el.querySelector('.st').innerHTML='<i></i>';},420*i);
  setTimeout(()=>{const el=$('st'+i);el.classList.remove('running');el.classList.add('done');el.querySelector('.st').textContent='✓';
   if(i===STEPS.length-1){
    const uid='sim-'+Math.floor(100+Math.random()*900);
    state.subnets.unshift({n:name+' (simulated)',t:state.tpl,uid,st:'DEMO · simulated'});
    state.deployments.unshift({n:name+' · '+state.tpl+' · Simulation ID '+uid,when:'Just now · guided simulation',st:'DEMO · simulated',real:false});
    const r=$('deployResult');r.style.display='block';
    r.innerHTML='🧪 <b>Rehearsal complete.</b> In production, this would register your subnet for <b>τ'+(window._deployCost!=null?window._deployCost:'— (run live checks)')+' test TAO</b> plus fee, only after separate approval.<br>No real subnet was created. Template: '+state.tpl+' · Simulation ID: <b>'+uid+'</b><br>Real TaoPocket subnet remains <b>NetUID 824</b>.<br><a href="#" onclick="openApp(\'subnets\');return false">View in Dashboard → Subnets</a>';
    notify('Deploy simulation complete',name+' · Simulation ID '+uid);
    addActivity('i-rocket','Deploy simulation complete',name+' · '+state.tpl);
    toast('Simulation complete','No real subnet created. NetUID 824 remains the real one.');
    deploying=false;btn.disabled=false;
    btn.innerHTML='<svg class="ic sm"><use href="#i-rocket"/></svg>Start rehearsal again';
    render();}
  },420*(i+1));});}

/* ---------- navigation ---------- */
const SUBS={overview:'LIVE miner · LIVE NetUID 824 proof',miners:'LIVE testnet agent · last known shown when stopped',subnets:'LIVE NetUID 824',deployments:'LIVE registration · guided simulation separated',rewards:'Testnet figures · no profit promise',analytics:'Measured agent history · sources labelled',whatsappP:'Telegram LIVE now · WhatsApp coming soon',notes:'Only events that matter',settings:'Preferences and safety locks'};
const TITLES={overview:'Overview',miners:'Miners',subnets:'Subnets',deployments:'Deploy a subnet',rewards:'Rewards',
 analytics:'Analytics',whatsappP:'Chat control',notes:'Notifications',settings:'Settings'};
const ICONS={overview:'i-grid',miners:'i-cpu',subnets:'i-layers',deployments:'i-rocket',rewards:'i-wallet',
 analytics:'i-chart',whatsappP:'i-send',notes:'i-bell',settings:'i-settings'};
function showPanel(p){
 document.querySelectorAll('.panel').forEach(x=>x.classList.remove('on'));
 $('p-'+p).classList.add('on');$('panelTitle').textContent=TITLES[p];$('panelSub').textContent=SUBS[p]||'';
 document.querySelectorAll('.snav,.mnav button,.more-sheet button').forEach(b=>b.classList.toggle('on',b.dataset.p===p));
 $('moreSheet').classList.remove('open');
 window.scrollTo(0,0);drawAll();}
const MNAV_MAIN=['overview','miners','subnets','whatsappP'];
$('mnav').innerHTML=MNAV_MAIN.map(p=>'<button data-p="'+p+'" class="'+(p==='overview'?'on':'')+'" onclick="showPanel(\''+p+'\')"><svg class="ic"><use href="#'+ICONS[p]+'"/></svg><span>'+TITLES[p]+'</span></button>').join('')
 +'<button id="moreBtn" onclick="toggleMore()" aria-haspopup="true"><svg class="ic"><use href="#i-more"/></svg><span>More</span></button>';
$('moreSheet').innerHTML=Object.keys(TITLES).filter(p=>!MNAV_MAIN.includes(p)).map(p=>
 '<button data-p="'+p+'" onclick="showPanel(\''+p+'\')"><svg class="ic"><use href="#'+ICONS[p]+'"/></svg>'+TITLES[p]+
 (p==='notes'?'<span class="bdg">2</span>':'')+'</button>').join('')
 +'<button onclick="closeApp()"><svg class="ic"><use href="#i-arrow"/></svg>Back to website</button>';
function toggleMore(){$('moreSheet').classList.toggle('open');}
function openApp(panel){document.body.classList.remove('splash');$('site').style.display='none';$('app').style.display='block';
 if(panel)showPanel(panel);render();}
function closeApp(){$('app').style.display='none';$('site').style.display='block';if(!LANDING_TABS.includes(location.hash.replace('#','')))showSplash();
 $('moreSheet').classList.remove('open');drawAll();}

/* ---------- mining analytics charts (real data, no dependencies) ---------- */
const chartState={rangeS:0,hidden:{},proof:null};
const fmtTime=t=>new Date(t).toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'});
const fmtTimeS=t=>new Date(t).toLocaleTimeString([], {hour:'2-digit',minute:'2-digit',second:'2-digit'});
function histPoints(){
 const hist=(state.agent&&state.agent.history)||[];
 let pts=hist.filter(h=>h.at).map(h=>({t:Date.parse(h.at),score:h.score,uptime:h.uptimePct,
   latency:(typeof h.latencyMs==='number'?h.latencyMs:null),
   correct:(typeof h.correct==='boolean'?h.correct:null),
   hbAge:(typeof h.heartbeatAgeS==='number'?h.heartbeatAgeS:null)}));
 const a=state.agent;
 if(pts.length<2&&a&&a.validatorAt&&typeof a.validatorScore==='number')
  pts=[...pts,{t:Date.parse(a.validatorAt),score:a.validatorScore,uptime:a.uptimePct,
   latency:a.lastTask?.latencyMs??null,correct:a.lastTask?.correct??null,hbAge:a.heartbeatAgeS}];
 if(chartState.rangeS>0&&pts.length){
  const cut=Date.now()-chartState.rangeS*1000;
  const f=pts.filter(p=>p.t>=cut);
  pts=f;}
 return pts;}
/* series: [{key,label,color,unit,axis:'l'|'r',fmt}] points:[{t,...}] */
function lineChart(id,points,series,opts){
 opts=opts||{};const c=$(id);if(!c)return;
 const vis=series.filter(sr=>!chartState.hidden[id+':'+sr.key]);
 c._cfg={points,series,opts};
 const dpr=devicePixelRatio||1,w=c.clientWidth,h=c.clientHeight;
 if(!w||!h)return;
 c.width=w*dpr;c.height=h*dpr;
 const x=c.getContext('2d');x.scale(dpr,dpr);
 const padL=38,padR=series.some(sr=>sr.axis==='r')?38:12,padT=12,padB=22;
 const iw=w-padL-padR,ih=h-padT-padB;
 const font='11px '+getComputedStyle(document.body).fontFamily;
 const mono='11px '+getComputedStyle(document.documentElement).getPropertyValue('--mono');
 if(points.length<2){
  x.fillStyle='rgba(150,157,170,.9)';x.font=font;
  x.fillText(points.length?'Collecting rounds — chart draws after 2+ recorded points':'No recorded rounds yet',padL,padT+16);
  return;}
 const t0=points[0].t,t1=points[points.length-1].t||t0+1;
 const px=t=>padL+iw*(t1===t0?0.5:(t-t0)/(t1-t0));
 const scales={};
 ['l','r'].forEach(ax=>{
  const vals=[];
  vis.filter(sr=>(sr.axis||'l')===ax).forEach(sr=>points.forEach(p=>{if(typeof p[sr.key]==='number')vals.push(p[sr.key]);}));
  if(opts[ax+'Min']!=null)vals.push(opts[ax+'Min']);
  if(opts[ax+'Max']!=null)vals.push(opts[ax+'Max']);
  if(!vals.length){scales[ax]={min:0,max:1};return;}
  let mn=Math.min(...vals),mx=Math.max(...vals);
  if(mn===mx){mn-=Math.max(1,Math.abs(mn)*0.05);mx+=Math.max(1,Math.abs(mx)*0.05);}
  const pad=(mx-mn)*0.08;scales[ax]={min:mn-pad,max:mx+pad};});
 const py=(ax,v)=>padT+ih*(1-(v-scales[ax].min)/(scales[ax].max-scales[ax].min));
 /* grid + y axes */
 x.font=mono;
 for(let i=0;i<=4;i++){
  const gy=padT+ih*i/4;
  x.strokeStyle=i===4?'rgba(255,255,255,.16)':'rgba(255,255,255,.06)';x.lineWidth=1;
  x.beginPath();x.moveTo(padL,gy);x.lineTo(w-padR,gy);x.stroke();
  const lv=scales.l.max-(scales.l.max-scales.l.min)*i/4;
  x.fillStyle='rgba(150,157,170,.95)';x.textAlign='right';
  x.fillText(fmtAxis(lv,opts.lUnit),padL-6,gy+3);
  if(series.some(sr=>sr.axis==='r')){
   const rv=scales.r.max-(scales.r.max-scales.r.min)*i/4;
   x.textAlign='left';x.fillText(fmtAxis(rv,opts.rUnit),w-padR+6,gy+3);}}
 /* x axis time ticks */
 x.textAlign='center';x.fillStyle='rgba(150,157,170,.9)';x.font=font;
 const ticks=Math.min(5,Math.max(2,Math.floor(iw/90)));
 for(let i=0;i<ticks;i++){
  const t=t0+(t1-t0)*i/(ticks-1);
  x.fillText(fmtTime(t),px(t),h-7);
  x.strokeStyle='rgba(255,255,255,.05)';x.beginPath();x.moveTo(px(t),padT);x.lineTo(px(t),padT+ih);x.stroke();}
 /* threshold line */
 if(opts.threshold!=null){
  const ty=py('l',opts.threshold);
  x.strokeStyle='rgba(224,101,95,.65)';x.setLineDash([4,4]);
  x.beginPath();x.moveTo(padL,ty);x.lineTo(w-padR,ty);x.stroke();x.setLineDash([]);
  x.fillStyle='rgba(224,101,95,.95)';x.textAlign='left';x.fillText(opts.thresholdLabel||'',padL+4,ty-4);}
 /* series */
 vis.forEach(sr=>{
  const ax=sr.axis||'l';
  if(sr.fill){
   const grad=x.createLinearGradient(0,padT,0,padT+ih);
   grad.addColorStop(0,sr.color+'30');grad.addColorStop(1,sr.color+'00');
   x.beginPath();let started=false,lastX=0;
   points.forEach(p=>{if(typeof p[sr.key]!=='number')return;
    const X=px(p.t),Y=py(ax,p[sr.key]);
    started?x.lineTo(X,Y):x.moveTo(X,Y);started=true;lastX=X;});
   if(started){x.lineTo(lastX,padT+ih);x.lineTo(px(points.find(p=>typeof p[sr.key]==='number').t),padT+ih);
    x.closePath();x.fillStyle=grad;x.fill();}}
  x.beginPath();let pen=false;
  points.forEach(p=>{
   if(typeof p[sr.key]!=='number'){pen=false;return;}
   const X=px(p.t),Y=py(ax,p[sr.key]);
   pen?x.lineTo(X,Y):x.moveTo(X,Y);pen=true;});
  x.strokeStyle=sr.color;x.lineWidth=1.9;x.lineJoin='round';x.lineCap='round';x.stroke();
  /* points: correctness-coloured when requested */
  const step=Math.max(1,Math.floor(points.length/60));
  points.forEach((p,i)=>{
   if(typeof p[sr.key]!=='number'||i%step)return;
   x.beginPath();x.arc(px(p.t),py(ax,p[sr.key]),sr.dots?3:2.2,0,7);
   x.fillStyle=sr.dots?(p.correct===false?'#E0655F':p.correct===true?'#3FB68B':sr.color):'#0D0F13';
   x.fill();x.strokeStyle=sr.color;x.lineWidth=1.4;x.stroke();});
  /* last value callout */
  const last=[...points].reverse().find(p=>typeof p[sr.key]==='number');
  if(last){
   x.beginPath();x.arc(px(last.t),py(ax,last[sr.key]),4,0,7);
   x.fillStyle=sr.color;x.fill();x.strokeStyle='#0D0F13';x.lineWidth=1.6;x.stroke();}});
 c._px=px;c._py=py;c._pad={padL,padR,padT,padB,iw,ih};
 if(!c._tipBound){c._tipBound=true;
  const show=e=>{
   const cfg=c._cfg;if(!cfg||!c._px)return;
   const rect=c.getBoundingClientRect();
   const cx=(e.touches?e.touches[0].clientX:e.clientX)-rect.left;
   let best=null,bd=1e18;
   cfg.points.forEach(p=>{const d=Math.abs(c._px(p.t)-cx);if(d<bd){bd=d;best=p;}});
   if(!best)return;
   const lines=[fmtTimeS(best.t)];
   cfg.series.forEach(sr=>{
    if(chartState.hidden[id+':'+sr.key])return;
    const v=best[sr.key];
    lines.push(sr.label+': '+(typeof v==='number'?(sr.fmt?sr.fmt(v):v)+(sr.unit||''):'not recorded'));});
   if(best.correct!=null)lines.push('Answer: '+(best.correct?'correct':'wrong'));
   const tip=$(id+'Tip');if(!tip)return;
   tip.textContent=lines.join('\n');
   tip.style.left=Math.min(Math.max(c._px(best.t),70),rect.width-70)+'px';
   const first=cfg.series.find(sr=>typeof best[sr.key]==='number');
   tip.style.top=(first?c._py(first.axis||'l',best[first.key]):40)+'px';
   tip.classList.add('show');
   /* crosshair redraw */
   lineChart(id,cfg.points,cfg.series,cfg.opts);
   const x2=c.getContext('2d');const dpr2=devicePixelRatio||1;
   x2.save();x2.scale(dpr2,dpr2);
   x2.strokeStyle='rgba(255,255,255,.28)';x2.setLineDash([3,3]);
   x2.beginPath();x2.moveTo(c._px(best.t),c._pad.padT);x2.lineTo(c._px(best.t),c._pad.padT+c._pad.ih);x2.stroke();
   x2.restore();};
  const hide=()=>{const tip=$(id+'Tip');if(tip)tip.classList.remove('show');
   if(c._cfg)lineChart(id,c._cfg.points,c._cfg.series,c._cfg.opts);};
  c.addEventListener('mousemove',show);c.addEventListener('touchstart',show,{passive:true});
  c.addEventListener('touchmove',show,{passive:true});
  c.addEventListener('mouseleave',hide);c.addEventListener('touchend',hide);}}
function fmtAxis(v,unit){
 const a=Math.abs(v);
 const s=a>=1000?(v/1000).toFixed(1)+'k':a>=100?v.toFixed(0):a>=10?v.toFixed(1):v.toFixed(2).replace(/0+$/,'').replace(/\.$/,'');
 return s+(unit||'');}
function legend(elId,chartId,series){
 const el=$(elId);if(!el)return;
 el.innerHTML=series.map(sr=>'<button data-k="'+sr.key+'" class="'+(chartState.hidden[chartId+':'+sr.key]?'off':'')+'" style="color:'+sr.color+'" aria-pressed="'+(!chartState.hidden[chartId+':'+sr.key])+'"><i></i><span style="color:var(--mut)">'+sr.label+'</span></button>').join('');
 el.querySelectorAll('button').forEach(b=>b.onclick=()=>{
  const k=chartId+':'+b.dataset.k;chartState.hidden[k]=!chartState.hidden[k];drawAll();});}
function barChart(id,items,unit){
 const c=$(id);if(!c)return;c._cfg=null;
 const dpr=devicePixelRatio||1,w=c.clientWidth,h=c.clientHeight;
 if(!w||!h)return;c.width=w*dpr;c.height=h*dpr;
 const x=c.getContext('2d');x.scale(dpr,dpr);
 const padL=44,padR=12,padT=14,padB=26,iw=w-padL-padR,ih=h-padT-padB;
 const font='11px '+getComputedStyle(document.body).fontFamily;
 if(!items.length){x.fillStyle='rgba(150,157,170,.9)';x.font=font;
  x.fillText('Waiting for metagraph from testnet RPC…',padL,padT+16);return;}
 const mx=Math.max(...items.map(i=>i.value),0.000001)*1.15;
 x.font=font;
 for(let i=0;i<=4;i++){
  const gy=padT+ih*i/4,v=mx*(1-i/4);
  x.strokeStyle=i===4?'rgba(255,255,255,.16)':'rgba(255,255,255,.06)';
  x.beginPath();x.moveTo(padL,gy);x.lineTo(w-padR,gy);x.stroke();
  x.fillStyle='rgba(150,157,170,.95)';x.textAlign='right';
  x.fillText(fmtAxis(v,unit),padL-6,gy+3);}
 const bw=Math.min(72,iw/items.length*0.52);
 items.forEach((it,i)=>{
  const cx=padL+iw*(i+0.5)/items.length;
  const bh=ih*it.value/mx;
  x.fillStyle=it.color;
  x.beginPath();
  const bx=cx-bw/2,by=padT+ih-bh;
  if(x.roundRect)x.roundRect(bx,Math.min(by,padT+ih-2),bw,Math.max(bh,2),[4,4,0,0]);else x.rect(bx,by,bw,Math.max(bh,2));
  x.fill();
  x.fillStyle='#F4F4F5';x.textAlign='center';x.font='600 11px '+getComputedStyle(document.body).fontFamily;
  x.fillText(fmtAxis(it.value,unit),cx,Math.max(by-6,12));
  x.fillStyle='rgba(150,157,170,.95)';x.font=font;
  x.fillText(it.label,cx,h-8);});}
const SCORE_SERIES=[
 {key:'score',label:'Validator score',color:'#FF8A3D',unit:'/100',axis:'l',fill:true},
 {key:'uptime',label:'Uptime',color:'#7FB3E8',unit:'%',axis:'r',fmt:v=>v.toFixed(1)}];
const LAT_SERIES=[{key:'latency',label:'Latency',color:'#3FB68B',unit:' ms',axis:'l',fill:true,dots:true}];
const HB_SERIES=[{key:'hbAge',label:'Heartbeat age',color:'#E8A04C',unit:'s',axis:'l',fill:true}];
function renderAnStats(pts){
 const el=$('anStats');if(!el)return;
 const a=state.agent||{};
 const scores=pts.map(p=>p.score).filter(v=>typeof v==='number');
 const lats=pts.map(p=>p.latency).filter(v=>typeof v==='number');
 const corr=pts.filter(p=>p.correct!=null);
 const avg=arr=>arr.length?arr.reduce((x,y)=>x+y,0)/arr.length:null;
 const cells=[
  ['Score now',a.validatorScore!=null?a.validatorScore+'/100':'—','Validator UID 2'],
  ['Avg score',avg(scores)!=null?avg(scores).toFixed(1):'—',scores.length+' rounds'],
  ['Uptime',a.uptimePct!=null?a.uptimePct.toFixed(1)+'%':'—','heartbeat-measured'],
  ['Avg latency',avg(lats)!=null?Math.round(avg(lats))+' ms':'—',lats.length?lats.length+' answers':'recording…'],
  ['Correct',corr.length?Math.round(corr.filter(p=>p.correct).length/corr.length*100)+'%':'—',corr.length?corr.length+' answers':'recording…'],
  ['Heartbeats',a.beats!=null?fmtN(a.beats):'—',a.heartbeatAgeS!=null?'last '+a.heartbeatAgeS+'s ago':'—']];
 el.innerHTML=cells.map(c=>'<div class="an-stat"><small>'+c[0]+'</small><b>'+c[1]+'</b><span>'+c[2]+'</span></div>').join('');
 const sn=$('sampleNote');
 if(sn)sn.textContent=pts.length?(pts.length+' recorded rounds · '+fmtTime(pts[0].t)+' → '+fmtTime(pts[pts.length-1].t)+' · no synthetic points'):'No recorded rounds in this range — choose All or wait for validator rounds';}
function renderMetagraph(d){
 chartState.proof=d;
 const mg=d&&d.metagraph;if(!mg)return;
 const meta=$('mgMeta');
 if(meta)meta.innerHTML='Block <b>'+fmtN(d.currentBlock)+'</b> · tempo <b>'+fmtN(mg.tempo)+' blocks</b> · step progress <b>'+fmtN(mg.blocksSinceLastStep)+' / '+fmtN(mg.tempo)+'</b> · neurons <b>'+mg.neurons.length+'</b> · source: SubtensorModule storage via testnet RPC';
 const tf=$('tempoFill');
 if(tf&&mg.tempo)tf.style.width=Math.min(100,mg.blocksSinceLastStep/mg.tempo*100)+'%';
 const role=uid=>uid===1?'<span class="role-tag miner">MINER</span>':uid===2?'<span class="role-tag val">VALIDATOR</span>':'<span class="role-tag owner">OWNER</span>';
 const rows=$('mgRows');
 if(rows)rows.innerHTML=mg.neurons.map(n=>'<tr><td data-label="UID"><b>'+n.uid+'</b></td><td data-label="Role" style="text-align:left">'+role(n.uid)+'</td><td data-label="Hotkey" title="'+(n.hotkey||'')+'">'+shortA(n.hotkey)+'</td><td data-label="Active">'+(n.active?'● active':'○ inactive')+'</td><td data-label="Emission (test TAO)"><b>'+(n.emissionTestTao!=null?'τ'+n.emissionTestTao.toFixed(4):'—')+'</b></td><td data-label="Incentive">'+(n.incentive!=null?n.incentive.toFixed(4):'—')+'</td><td data-label="Consensus">'+(n.consensus!=null?n.consensus.toFixed(4):'—')+'</td><td data-label="Dividends">'+(n.dividends!=null?n.dividends.toFixed(4):'—')+'</td><td data-label="Validator trust">'+(n.validatorTrust!=null?n.validatorTrust.toFixed(4):'—')+'</td><td data-label="Weights">'+(n.weights&&n.weights.length?n.weights.map(w=>'UID '+w.uid+' · '+(w.weight*100).toFixed(0)+'%').join(', '):'—')+'</td><td data-label="Last update block">'+fmtN(n.lastUpdateBlock)+'</td></tr>').join('');
 const totalEm=mg.neurons.reduce((a,n)=>a+(n.emissionTestTao||0),0);
 const share=uid=>totalEm>0?((mg.neurons.find(n=>n.uid===uid)?.emissionTestTao||0)/totalEm*100):0;
 const segs=[['Owner',share(0),'#A1A7B3'],['Miner',share(1),'#FF8A3D'],['Validator',share(2),'#7FB3E8']];
 const splitHtml='<div class="split-wrap"><div class="split-labels">'+segs.map(g=>'<span style="color:'+g[2]+'">'+g[0]+' '+g[1].toFixed(1)+'%</span>').join('')+'</div><div class="split-bar">'+segs.map(g=>'<i style="width:'+g[1]+'%;background:'+g[2]+'"></i>').join('')+'</div></div>';
 const sr=$('subnetRows');
 if(sr){const pool=mg.pool||{};
  sr.innerHTML='<tr><td data-label="Rank">1</td><td data-label="Subnet" style="text-align:left"><b>TaoPocket</b><br><span style="color:var(--faint)">SN824 · testnet</span></td><td data-label="Emission split" style="text-align:left">'+splitHtml+'</td><td data-label="Alpha price"><b>'+(pool.priceTaoPerAlpha!=null?'τ'+pool.priceTaoPerAlpha.toFixed(6):'—')+'</b></td><td data-label="Pool TAO">'+(pool.tao!=null?'τ'+pool.tao.toFixed(3):'—')+'</td><td data-label="Neurons">'+mg.neurons.length+' active</td><td data-label="Tempo">'+fmtN(mg.tempo)+' blocks<br><span style="color:var(--faint)">'+fmtN(mg.blocksSinceLastStep)+' elapsed</span></td><td data-label="Status"><span class="mode live"><i></i>'+esc(d.subnetState||'Started')+'</span></td></tr>';}
 barChart('cReward',mg.neurons.map(n=>({label:'UID '+n.uid+(n.uid===1?' miner':n.uid===2?' validator':' owner'),
  value:n.emissionTestTao||0,color:n.uid===1?'#FF8A3D':n.uid===2?'#7FB3E8':'#6E7582'})),'τ');
 const en=$('emissionNote');
 if(en){const miner=mg.neurons.find(n=>n.uid===1);
  en.textContent='Miner UID 1 emission on chain now: τ'+(miner?miner.emissionTestTao.toFixed(4):'—')+' test TAO. Distribution updates at tempo steps ('+fmtN(mg.blocksSinceLastStep)+'/'+fmtN(mg.tempo)+' blocks). Test TAO has no cash value.';}}
function drawAll(){
 const pts=histPoints();
 legend('lgScore','cScore',SCORE_SERIES);
 legend('lgMiner','cMiner',SCORE_SERIES);
 legend('lgMain','cMain',SCORE_SERIES);
 legend('lgLat','cLat',LAT_SERIES);
 legend('lgHb','cHb',HB_SERIES);
 lineChart('pvChart',pts,[SCORE_SERIES[0]],{lMin:0,lMax:100});
 lineChart('cScore',pts,SCORE_SERIES,{lMin:0,lMax:100,rMin:0,rMax:100});
 lineChart('cMiner',pts,SCORE_SERIES,{lMin:0,lMax:100,rMin:0,rMax:100});
 lineChart('cMain',pts,SCORE_SERIES,{lMin:0,lMax:100,rMin:0,rMax:100});
 lineChart('cLat',pts,LAT_SERIES,{lMin:0,lUnit:'ms'});
 lineChart('cHb',pts,HB_SERIES,{lMin:0,lUnit:'s',threshold:90,thresholdLabel:'stale 90s'});
 renderAnStats(pts);
 if(chartState.proof)renderMetagraph(chartState.proof);}
document.querySelectorAll('#rangeGroup button').forEach(b=>b.onclick=()=>{
 chartState.rangeS=Number(b.dataset.range);
 document.querySelectorAll('#rangeGroup button').forEach(x=>x.classList.toggle('on',x===b));
 const r=$('cScoreRange');
 if(r)r.textContent=chartState.rangeS===0?'All recorded rounds':'Last '+(chartState.rangeS===900?'15 min':chartState.rangeS===3600?'1 hour':'6 hours');
 drawAll();});
let resizeT;addEventListener('resize',()=>{clearTimeout(resizeT);resizeT=setTimeout(drawAll,120);});

/* ---------- WhatsApp sandbox polling (/api/poll, ~12s) ---------- */
let pollBusy=false;
async function pollOnce(){
 const run=async()=>{
  if(pollBusy)return;pollBusy=true;
  try{
   let since=localStorage.getItem('taopocketPollSince');
   if(!since){since=new Date(Date.now()-10*60*1000).toISOString();localStorage.setItem('taopocketPollSince',since);}
   const r=await fetch('/api/poll?since='+encodeURIComponent(since),{cache:'no-store'});
   const d=await r.json().catch(()=>({}));
   const el=$('pollStatus');
   if(r.ok&&d.ok){
    if(d.latest&&Date.parse(d.latest)>Date.parse(since))localStorage.setItem('taopocketPollSince',d.latest);
    if(el)el.textContent=(d.answered&&d.answered.length)
     ?'✅ WhatsApp sandbox replied to '+d.answered.map(a=>a.command).join(', ')+'. Keep this page open.'
     :'✅ WhatsApp sandbox check on — send STATUS to +1 737 250 8034. Keep this page open.';
   }else if(el)el.textContent='WhatsApp sandbox check will retry… keep this page open.';
  }catch(e){const el=$('pollStatus');if(el)el.textContent='WhatsApp sandbox check will retry… keep this page open.';}
  finally{pollBusy=false;}};
 if(navigator.locks&&navigator.locks.request){await navigator.locks.request('taopocket-poll',run);}
 else await run();}

/* ---------- live testnet proof (/api/testnet-proof) ---------- */
const proofData={owner:'5CRvXCyHsoDaeay4p7QG9cjTLfUBSJUqcrJJbNyhPqki5hVB',
 hotkey:'5DF3xxfs7sVaporL4Z6jZNmXMWocC27jzXpCYG1paDReZJbZ',
 tx:'0xa3c4e43067a7b1675fd036b0a721b3a20e7d3802c94d86fa7b11905751126999'};
let lastBlock=null;
const fmtN=n=>n==null?'—':Number(n).toLocaleString('en-US');
const shortA=a=>a?a.slice(0,6)+'…'+a.slice(-5):'—';
let proofBusy=false;async function loadProof(){if(proofBusy)return;proofBusy=true;try{return await loadProofInner();}finally{proofBusy=false;}}
async function loadProofInner(){
 const badge=$('proofBadge'),bt=$('proofBadgeText'),err=$('proofError');
 try{
  const r=await fetchTimeout('/api/testnet-proof',10000);
  const d=await r.json();
  if(!r.ok||!d.ok)throw new Error(d.error||'RPC unavailable');
  proofData.owner=d.ownerColdkey;proofData.hotkey=d.ownerHotkey;proofData.tx=d.registration&&d.registration.txHash;
  const verifiedAt=(d.verification&&d.verification.checkedAt)||d.checkedAt;
  const proofSource=(d.verification&&d.verification.source)||d.rpc||d.source||'Bittensor testnet RPC';
  d.checkedAt=verifiedAt;d.source=proofSource;
  badge.classList.remove('err');
  bt.textContent=d.active?'LIVE · Started':'LIVE · '+d.subnetState;
  $('proofChecked').textContent='Last checked: '+new Date(verifiedAt).toLocaleTimeString()+' · Source: '+proofSource;
  const cm=$('chainMode');if(cm){cm.className='mode live';cm.innerHTML='<i></i>LIVE · NetUID 824';}
  ['proofState','proofBlock','proofBalance'].forEach(id=>$(id).classList.remove('skeleton'));
  $('proofState').textContent=d.subnetState;
  const blk=$('proofBlock');blk.textContent=fmtN(d.currentBlock);
  if(lastBlock!==null&&d.currentBlock!==lastBlock){blk.classList.add('flash');setTimeout(()=>blk.classList.remove('flash'),700);}
  lastBlock=d.currentBlock;
  $('proofPeers').textContent=(d.peers!=null?d.peers+' peers · ':'')+(d.isSyncing?'syncing':'in sync');
  $('proofRegBlock').textContent=fmtN(d.registeredBlock);
  $('proofAge').textContent=d.blocksSinceRegistration!=null?fmtN(d.blocksSinceRegistration)+' blocks ago':'—';
  $('proofBalance').textContent=d.ownerBalanceTestTao!=null?'τ'+d.ownerBalanceTestTao.toFixed(3):'—';
  $('proofOwner').textContent=shortA(d.ownerColdkey);
  $('proofHotkey').textContent=shortA(d.ownerHotkey);
  if(d.identity){
   if(d.identity.name)$('proofName').textContent=d.identity.name+' · NetUID '+d.netuid;
   $('proofDesc').textContent='Live testnet subnet · Miner UID 1 · Validator UID 2';
   if(d.identity.website){$('proofSite').href=d.identity.website;try{$('proofSite').textContent=new URL(d.identity.website).hostname;}catch(_){}}
   if(d.identity.githubRepo)$('proofRepo').href=d.identity.githubRepo;}
  const su=$('subnetUpdated');if(su)su.textContent='Chain data last updated: '+new Date(verifiedAt).toLocaleTimeString();
  cacheSet('taopocket-last-proof',d);renderMetagraph(d);
  err.style.display='none';
 }catch(e){
  badge.classList.add('err');bt.textContent=chartState.proof?'LAST VERIFIED · '+chartState.proof.subnetState:'OFFLINE · chain check failed';
  const cm=$('chainMode');if(cm){cm.className='mode offline';cm.innerHTML='<i></i>OFFLINE · chain check';}
  ['proofState','proofBlock','proofBalance'].forEach(id=>$(id).classList.remove('skeleton'));
  $('proofState').textContent=chartState.proof?chartState.proof.subnetState:'Unverified now';
  $('proofChecked').textContent=chartState.proof?('Last verified: '+new Date(chartState.proof.checkedAt).toLocaleTimeString()+' · Source: '+(chartState.proof.source||'Bittensor testnet RPC')+' · refresh failed '+new Date().toLocaleTimeString()):('Last checked: '+new Date().toLocaleTimeString()+' · RPC unreachable');
  err.innerHTML='⚠ RPC unreachable — showing registration record only (NetUID 824, block 8,775,234). <button class="btn secondary sm" onclick="loadProof()">Retry</button>';
  err.style.display='block';
  const su=$('subnetUpdated');if(su)su.innerHTML='Chain data unavailable. <button class="btn secondary sm" onclick="loadProof()">Retry</button>';
  ['subnetRows','mgRows'].forEach(id=>{const el=$(id);if(el&&el.querySelector('.skel-row'))el.innerHTML='<tr><td colspan="11" class="chain-err">RPC unreachable. <button class="btn secondary sm" onclick="loadProof()">Retry</button></td></tr>';});}}
document.querySelectorAll('.copy-btn').forEach(b=>b.addEventListener('click',async()=>{
 const v=proofData[b.dataset.copy];if(!v)return;
 try{await navigator.clipboard.writeText(v);b.textContent='Copied ✓';toast('Copied','Value copied to clipboard.');}
 catch(e){const ta=document.createElement('textarea');ta.value=v;document.body.appendChild(ta);ta.select();try{document.execCommand('copy');b.textContent='Copied ✓';}catch(_){b.textContent='Copy failed';}ta.remove();}
 setTimeout(()=>b.textContent=b.dataset.copy==='tx'?'Copy tx':'Copy',1600);}));
$('proofRefresh').addEventListener('click',()=>{loadProof();toast('Refreshing proof','Reading Bittensor testnet chain…');});

function toggleJudge(){const on=document.body.classList.toggle('judge');document.querySelectorAll('.judge-toggle').forEach(b=>{b.setAttribute('aria-pressed',on);const l=b.querySelector('.js-label');if(l)l.textContent=on?'Dev View':'Judge View';else b.textContent=on?'Dev View':'Judge View';});const d=$('judgeDesc');if(d)d.textContent=on?'Simulation & sandbox hidden — tap Dev View to show all':'Hide simulation & sandbox — show only what works now';if(on)closeMenu();window.scrollTo({top:0,behavior:'smooth'});toast(on?'Judge View on':'Dev View on',on?'Simulation & sandbox hidden — only what works now.':'Everything shown, simulation labelled.');}
function toggleMenu(b){const m=$('mobileLinks');const open=m.classList.toggle('open');b.setAttribute('aria-expanded',open);const bd=$('menuBackdrop');if(bd)bd.classList.toggle('open',open);document.body.style.overflow=open?'hidden':'';}
function closeMenu(){const m=$('mobileLinks');if(m)m.classList.remove('open');const bd=$('menuBackdrop');if(bd)bd.classList.remove('open');document.body.style.overflow='';const b=document.querySelector('.hamb');if(b)b.setAttribute('aria-expanded','false');}
document.addEventListener('keydown',e=>{if(e.key==='Escape')closeMenu();});
async function fetchTimeout(url,ms){const c=new AbortController();const t=setTimeout(()=>c.abort(),ms||10000);try{return await fetch(url,{cache:'no-store',signal:c.signal});}finally{clearTimeout(t);}}

const LANDING_TABS=['product','features','how','whatsapp','deploy','security'];
function showSplash(){document.body.classList.add('splash');closeMenu();try{history.replaceState(null,'','#welcome');}catch(e){}window.scrollTo(0,0);}
function enterSite(tab){document.body.classList.remove('splash');showLanding(tab||'product');}
function showLanding(tab){
 if(tab==='welcome'){showSplash();return;}
 if(!LANDING_TABS.includes(tab))tab='product';
 document.body.classList.remove('splash');
 document.querySelectorAll('[data-landing]').forEach(el=>{el.hidden=el.dataset.landing!==tab;});
 document.querySelectorAll('.landing-welcome').forEach(el=>{el.hidden=true;});
 document.querySelectorAll('[data-ltab]').forEach(b=>{const on=b.dataset.ltab===tab;b.classList.toggle('on',on);if(b.getAttribute('role')==='tab')b.setAttribute('aria-selected',on);});
 closeMenu();
 try{history.replaceState(null,'','#'+tab);}catch(e){}
 window.scrollTo({top:0,behavior:'instant'});
 if(tab==='deploy')loadProof();
}
window.addEventListener('hashchange',()=>{const t=location.hash.replace('#','');if(t==='welcome')showSplash();else if(LANDING_TABS.includes(t))showLanding(t);});
/* ---------- init ---------- */
if(LANDING_TABS.includes(location.hash.replace('#','')))showLanding(location.hash.replace('#',''));else showSplash();
render();
const _cachedState=cacheGet('taopocket-last-state');if(_cachedState&&_cachedState.agent)applySharedState(_cachedState,false,true);
const _cachedProof=cacheGet('taopocket-last-proof');if(_cachedProof&&_cachedProof.metagraph){chartState.proof=_cachedProof;renderMetagraph(_cachedProof);const bt=$('proofBadgeText');if(bt)bt.textContent='LAST VERIFIED · '+_cachedProof.subnetState;const pc=$('proofChecked');if(pc)pc.textContent='Last checked: '+new Date((_cachedProof.verification&&_cachedProof.verification.checkedAt)||_cachedProof.checkedAt).toLocaleTimeString()+' · Source: '+((_cachedProof.verification&&_cachedProof.verification.source)||_cachedProof.rpc||_cachedProof.source||'Bittensor testnet RPC')+' · refreshing…';const ps=$('proofState');if(ps){ps.textContent=_cachedProof.subnetState;ps.classList.remove('skeleton');}const pb=$('proofBlock');if(pb){pb.textContent=fmtN(_cachedProof.currentBlock);pb.classList.remove('skeleton');}}
loadProof();setInterval(loadProof,20000);
pollOnce();setInterval(pollOnce,20000);
pollSharedState();setInterval(pollSharedState,10000);
msg('👋 Welcome to TaoPocket.\nMiner alpha-01 (UID 1) reports live heartbeats and Validator UID 2 scores on NetUID 824.\nTelegram is live now — use @Taopocketbot. WhatsApp was the original idea and is coming after Meta review (sandbox preview meanwhile).');
renderNotes();render();

/* redesign: persisted prefs + notes, app panel deep link */
function openAppPanel(p){closeMenu();openApp();showPanel(p);}
function openDeployer(){closeMenu();$('app').style.display='none';$('site').style.display='block';showLanding('deploy');setTimeout(()=>{const el=$('deployForm');if(el)window.scrollTo({top:el.getBoundingClientRect().top+window.scrollY-76,behavior:'smooth'});},80);}
const PREF_KEY='taopocket-prefs-v1',NOTE_KEY='taopocket-notes-read-v1';
function loadPrefs(){try{const p=JSON.parse(localStorage.getItem(PREF_KEY)||'{}');
 document.querySelectorAll('[data-pref]').forEach(el=>{const on=p[el.dataset.pref];if(typeof on==='boolean'){el.classList.toggle('on',on);el.setAttribute('aria-pressed',on);}});}catch(e){}}
const _toggleSetting=toggleSetting;
toggleSetting=function(el,name){_toggleSetting(el,name);try{const p=JSON.parse(localStorage.getItem(PREF_KEY)||'{}');p[el.dataset.pref]=el.classList.contains('on');localStorage.setItem(PREF_KEY,JSON.stringify(p));}catch(e){}};
function persistNotes(){try{localStorage.setItem(NOTE_KEY,JSON.stringify(state.notes.slice(0,20)));}catch(e){}}
const _readNote=readNote;readNote=function(i){_readNote(i);persistNotes();};
function readAllNotes(){state.notes.forEach(n=>n.read=true);renderNotes();persistNotes();toast('Notifications','All marked read.');}
try{const saved=JSON.parse(localStorage.getItem(NOTE_KEY)||'[]');if(Array.isArray(saved)&&saved.length&&typeof saved[0]==='object')state.notes=saved;}catch(e){}
loadPrefs();renderNotes();

/* ===== polish pass functions ===== */
function toggleSys(btn){const ex=btn.parentElement.querySelector('.sys-expand');const open=ex.hidden;ex.hidden=!open;btn.setAttribute('aria-expanded',open);}
function toggleTheme(){const on=document.body.classList.toggle('light');const b=$('themeToggle');if(b)b.setAttribute('aria-pressed',on);try{localStorage.setItem('taopocket-theme',on?'light':'dark');}catch(e){}drawAll();}
try{if(localStorage.getItem('taopocket-theme')==='light')document.body.classList.add('light');}catch(e){}
function openInfo(title,html){$('infoTitle').textContent=title;$('infoBody').innerHTML=html;$('infoModal').classList.add('open');}
function closeInfo(){$('infoModal').classList.remove('open');}
$('infoModal').addEventListener('click',e=>{if(e.target.id==='infoModal')closeInfo();});
function openTrust(){openInfo("What's live vs what's demo",'<p>✅ <b style="color:#fff">LIVE:</b> NetUID 824 testnet subnet, Miner UID 1 heartbeat, Validator UID 2 scoring, Telegram bot alerts/control.</p><p style="margin-top:10px">⏳ <b style="color:#fff">COMING SOON:</b> WhatsApp public number — the original idea, waiting on Meta review. Twilio sandbox works only while this page stays open.</p><p style="margin-top:10px">🚀 <b style="color:#fff">DEPLOYER:</b> Live cost/balance checks for your public coldkey, then you sign the real testnet registration in btcli. TaoPocket holds no keys. A labelled rehearsal is still available.</p><p style="margin-top:10px">Test TAO has no cash value. No profit is promised.</p>');}
async function watchBlock(){const b=$('watchBtn');const before=chartState.proof?chartState.proof.currentBlock:null;
 if(b){b.disabled=true;b.textContent='Watching chain…';}
 toast('Watching NetUID 824','Refreshing live RPC — no transaction is sent.');
 for(let i=0;i<6;i++){await loadProof();const now=chartState.proof?chartState.proof.currentBlock:null;
  if(before!=null&&now!=null&&now>before){toast('Block advanced','NetUID 824 chain moved '+fmtN(before)+' → '+fmtN(now)+'.');break;}
  await new Promise(r=>setTimeout(r,4000));}
 if(b){b.disabled=false;b.textContent='Watch it change';}}
function toggleEli5(btn){const box=btn.closest('.box');const el=box.querySelector('.eli5');const open=el.hidden;el.hidden=!open;btn.textContent=open?"Hide simple version":"Explain like I’m 5";
 if(open){const mg=chartState.proof&&chartState.proof.metagraph;const miner=mg&&mg.neurons.find(n=>n.uid===1);
  el.textContent=mg?('UID 1 (the worker) has τ'+(miner?miner.emissionTestTao.toFixed(4):'—')+' test TAO allocated on chain because UID 2 (the checker) scored its answers '+(state.score!=null?state.score+'/100':'—')+'. UID 0 is the owner who created the subnet. Test TAO is practice money — no cash value.')
   :'Still reading the chain — tap again in a few seconds. UID 1 is the worker, UID 2 is the checker, UID 0 is the owner.';}}
function sendTestAlert(){const el=$('testAlertPrev');
 el.innerHTML='Preview: “⚠️ TaoPocket test alert — Miner alpha-01 (UID 1) is '+esc(state.lifecycle)+' on NetUID 824.”<br>To receive real alerts, open <a href="https://t.me/Taopocketbot?start=alerts" target="_blank" rel="noopener" style="color:var(--tang-2);font-weight:600">@Taopocketbot</a> and tap Start (alerts turn on automatically). We cannot message a chat that has not started the bot.';
 toast('Test alert preview','Open @Taopocketbot and tap Start to receive real alerts.');}
function syncPolish(){const now=new Date().toLocaleTimeString();
 document.querySelectorAll('.lp-status').forEach(e=>e.textContent=state.lifecycle==='UNKNOWN'?'Checking…':state.lifecycle);
 document.querySelectorAll('.lp-health').forEach(e=>e.textContent='Health '+scoreLabel());
 document.querySelectorAll('.lp-up').forEach(e=>e.textContent='Uptime '+uptimeLabel());
 document.querySelectorAll('.lp-tg').forEach(e=>e.textContent='Miner UID 1: '+state.lifecycle+' · Health '+scoreLabel());
 document.querySelectorAll('.lp-hb').forEach(e=>e.textContent=state.fresh?'fresh heartbeat':state.lastSeenAt?('last '+new Date(state.lastSeenAt).toLocaleTimeString()):'checking');
 const d=chartState.proof;
 if(d){const bb=$('bannerBlock');if(bb){bb.textContent=fmtN(d.currentBlock);bb.classList.remove('skeleton');}
  const bs=$('bannerState');if(bs)bs.textContent=(d.subnetState||'').toUpperCase();
  const bv=$('bannerVerified');if(bv){const t=(d.verification&&d.verification.checkedAt)||d.checkedAt;const ago=t?Math.max(0,Math.round((Date.now()-Date.parse(t))/1000)):null;bv.textContent='Verified '+(ago!=null?ago+'s ago':'')+' · RPC';}
  document.querySelectorAll('.lp-block').forEach(e=>e.textContent='Block '+fmtN(d.currentBlock)+' · '+d.subnetState);
  document.querySelectorAll('.trust-chain').forEach(e=>e.textContent=new Date((d.verification&&d.verification.checkedAt)||d.checkedAt).toLocaleTimeString());}
 document.querySelectorAll('.trust-agent').forEach(e=>e.textContent=state.known?now+' · '+state.lifecycle:'checking…');
 document.querySelectorAll('.sys-label').forEach(e=>e.textContent=state.running?'Core systems live':state.known?('Core live · miner '+state.lifecycle):'Core systems live');
 document.querySelectorAll('.sys-dot').forEach(e=>e.className='dot pulse sys-dot'+(state.known&&!state.running?' off':''));
 const lu=$('lastUpdated');if(lu)lu.textContent='Last checked: '+now+' · live APIs';
 const up=$('kUpProg');if(up)up.style.width=(state.uptime!=null?100:state.agent?Math.min(100,(state.agent.uptimeSampleIntervals||0)*10):15)+'%';}
setInterval(syncPolish,2000);syncPolish();

/* ---------- Web Push pop-up notifications ----------
   Real phone pop-ups (like Telegram) for miner STOP/RESTART, even
   when the site is closed. Needs the user's browser permission;
   iOS additionally needs Add to Home Screen first. */
const pushState={supported:false,permission:'default',subscribed:false,configured:null,busy:false,error:null,endpoint:null};
function pushEls(){return{btns:document.querySelectorAll('.js-push-btn'),stats:document.querySelectorAll('.js-push-status'),tests:document.querySelectorAll('.js-push-test-btn')};}
function pushRender(msg){
 const{btns,stats,tests}=pushEls();
 const ios=window.TaoPWA?TaoPWA.isIOS(navigator.userAgent):/iphone|ipad|ipod/i.test(navigator.userAgent);
 const standalone=window.TaoPWA?TaoPWA.isStandaloneDisplay(matchMedia('(display-mode: standalone)').matches,navigator.standalone):(matchMedia('(display-mode: standalone)').matches||navigator.standalone===true);
 let label,status,disabled=false;
 if(!pushState.supported){
  label='Pop-ups not supported here';disabled=true;
  status=ios&&!standalone
   ?'On iPhone: Share → Add to Home Screen, open TaoPocket there, then turn on alerts.'
   :'This browser cannot show pop-ups. Telegram alerts still work.';
 }else if(pushState.subscribed){
  label='Pop-up alerts ON ✓ — tap to turn off';
  status='ON ✓ STOP/RESTART will pop up on this phone like Telegram.';
 }else if(pushState.permission==='denied'){
  // One short line + Check again. Long settings journeys lose
  // normal people; the button re-checks and subscribes itself.
  label='Check again';
  status=standalone
   ?'Blocked. Long-press the TaoPocket icon → App info → Notifications → Allow, then tap Check again.'
   :ios?'Blocked. iPhone Settings → Notifications → TaoPocket → Allow, then tap Check again.'
   :'Blocked. Allow notifications for this site in Chrome (tune icon → Permissions), then tap Check again.';
 }else if(pushState.error){
  label='Try again — turn on pop-up alerts';
  status='Could not turn on: '+pushState.error+' Tap Try again.';
 }else{
  label='Turn on pop-up alerts';
  status='One tap, then Allow. STOP/RESTART will pop up like Telegram.';
 }
 if(msg)status=msg;
 btns.forEach(b=>{b.textContent=label;b.disabled=disabled||pushState.busy;});
 stats.forEach(s=>{s.textContent=status;});
 tests.forEach(b=>{b.hidden=!pushState.subscribed;b.disabled=pushState.busy||!pushState.subscribed;});
}
function b64uToBytes(s){const pad='='.repeat((4-s.length%4)%4);const raw=atob((s+pad).replace(/-/g,'+').replace(/_/g,'/'));return Uint8Array.from(raw,c=>c.charCodeAt(0));}
async function pushApi(action,extra){
 const send=()=>fetch('/api/push',{method:'POST',credentials:'include',
  headers:{'Content-Type':'application/json','x-taopocket-control':'1'},
  body:JSON.stringify({action,...extra})});
 let r=await send();
 if(r.status===401){ // session cookie missing/expired: GET re-issues it, retry once
  await fetch('/api/push',{credentials:'include'}).catch(()=>{});
  r=await send();
 }
 const d=await r.json().catch(()=>({}));
 if(!r.ok||d.ok===false){const e=new Error(d.error||'Pop-up alert request failed.');e.code=d.code||('http_'+r.status);throw e;}
 return d;
}
async function pushRegister(reg,opts){
 opts=opts||{};
 let sub=await reg.pushManager.getSubscription();
 if(!sub){
  const cfg=await(await fetch('/api/push',{credentials:'include'})).json();
  if(!cfg.configured||!cfg.publicKey)throw new Error('Pop-up alerts are not configured on the server yet.');
  sub=await reg.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:b64uToBytes(cfg.publicKey)});
 }
 await pushApi('subscribe',{subscription:sub.toJSON()});
 pushState.subscribed=true;pushState.endpoint=sub.endpoint;pushState.error=null;
 if(opts.test){ // immediate proof pop-up, seconds after Allow
  try{await pushApi('test',{endpoint:sub.endpoint});}
  catch(e){toast('Alerts ON, test failed',String(e&&e.message||e),true);}
 }
 return sub;
}
async function pushAutoSubscribe(){
 // Permission already granted: finish the job with no tap and no
 // settings journey. This was the missing step — granted with no
 // browser subscription used to do nothing on load.
 if(!pushState.supported||pushState.busy||pushState.subscribed)return;
 if(!('Notification'in window)||Notification.permission!=='granted')return;
 pushState.busy=true;
 try{
  const reg=await navigator.serviceWorker.register('/sw.js',{scope:'/'});
  await pushRegister(reg);
 }catch(e){pushState.error=String(e&&e.message||e);}
 finally{pushState.busy=false;pushState.permission=Notification.permission;pushRender();}
}
async function pushInit(){
 pushState.supported=('serviceWorker'in navigator)&&('PushManager'in window)&&('Notification'in window);
 if(pushState.supported){
  pushState.permission=Notification.permission;
  try{
   const reg=await navigator.serviceWorker.register('/sw.js',{scope:'/'});
   const sub=await reg.pushManager.getSubscription();
   if(sub&&pushState.permission==='granted'){
    // Re-register (idempotent): a browser subscription the server
    // never stored shows ON but receives nothing.
    try{await pushRegister(reg);}
    catch(e){pushState.subscribed=false;pushState.error=String(e&&e.message||e);}
   }
  }catch(e){pushState.error=String(e&&e.message||e);} // never mislabel as unsupported
 }
 pushRender();
 if(pushState.permission==='granted'&&!pushState.subscribed)pushAutoSubscribe();
}
async function togglePush(){
 if(pushState.busy||!pushState.supported)return;
 pushState.busy=true;pushState.error=null;pushRender('Working…');
 try{
  const reg=await navigator.serviceWorker.register('/sw.js',{scope:'/'});
  const existing=await reg.pushManager.getSubscription();
  if(existing&&pushState.subscribed){
   await pushApi('unsubscribe',{endpoint:existing.endpoint});
   await existing.unsubscribe();
   pushState.subscribed=false;pushState.endpoint=null;
   toast('Pop-ups off','This phone will no longer get TaoPocket pop-ups. Telegram alerts are separate.');
  }else if(Notification.permission==='denied'){
   pushState.permission=Notification.permission;
   toast('Still blocked','Allow TaoPocket notifications in settings, then tap Check again.',true);
  }else{
   const perm=await Notification.requestPermission();
   pushState.permission=perm;
   if(perm!=='granted'){toast('Pop-ups not enabled','Tap Allow on the permission prompt so pop-ups can reach this phone.',true);return;}
   await pushRegister(reg,{test:true});
   toast('Pop-up alerts ON ✓','Test pop-up sent — check your phone screen.');
  }
 }catch(e){
  pushState.error=String(e&&e.message||e);
  toast('Pop-ups failed',pushState.error,true);
 }finally{
  pushState.busy=false;pushState.permission=('Notification'in window)?Notification.permission:pushState.permission;pushRender();
 }
}
async function sendTestPush(){
 if(pushState.busy||!pushState.subscribed)return;
 pushState.busy=true;pushRender('Sending test pop-up…');
 try{
  const reg=await navigator.serviceWorker.ready;
  const sub=await reg.pushManager.getSubscription();
  if(!sub)throw new Error('This phone is not subscribed yet. Tap Turn on pop-up alerts.');
  await pushApi('test',{endpoint:sub.endpoint});
  toast('Test pop-up sent','It should be on your phone screen now.');
 }catch(e){
  pushState.error=String(e&&e.message||e);
  toast('Test pop-up failed',pushState.error,true);
 }finally{pushState.busy=false;pushRender();}
}
/* Open-tab fallback: permission granted but no push subscription yet
   still gets a system pop-up for new control changes while the tab
   is open. This is NOT closed-site push and is never labelled so. */
function pushFallbackPopup(n){
 try{
  if(pushState.subscribed||!('Notification'in window)||Notification.permission!=='granted')return;
  new Notification('TaoPocket — '+n.title,{body:n.detail,icon:'/assets/taopocket-logo.jpg',tag:n.id});
 }catch(e){}
}
pushInit();
/* Returning from phone/app settings: re-read permission. If it was
   just allowed there, subscribe automatically (no extra tap needed);
   never request permission without a user tap. */
document.addEventListener('visibilitychange',()=>{
 if(document.visibilityState!=='visible'||!pushState.supported)return;
 pushState.permission=Notification.permission;
 pushRender();
 // Back from settings with permission allowed: subscribe by
 // itself, no hunting for the button again.
 if(pushState.permission==='granted'&&!pushState.subscribed)pushAutoSubscribe();
});

/* ---------- Smart install TaoPocket prompt ----------
   Not a dumb timer: shows when the benefit is obvious (engaged
   with a core surface, or returning visitor), never interrupts
   Judge View, a modal/drawer, or typing; max 1 per visit and
   3 ever; dismissal snoozes 7 days; copy adapts to context.
   Decision rules live in assets/pwa-logic.js (unit-tested). */
const installState={prompt:null,visibleMs:0,shown:false,engaged:false,alertsInterest:false,installedNext:false,visitCount:1};
try{
 if(!sessionStorage.getItem('taopocket-visit-counted')){
  installState.visitCount=Number(localStorage.getItem('taopocket-visit-count')||0)+1;
  localStorage.setItem('taopocket-visit-count',String(installState.visitCount));
  sessionStorage.setItem('taopocket-visit-counted','1');
 }else installState.visitCount=Number(localStorage.getItem('taopocket-visit-count')||1);
}catch(e){}
function installEls(){return{box:$('installBanner'),btn:$('installBtn'),sub:$('installSub'),title:$('installTitle')};}
function installBlockedUi(){
 const open=id=>{const el=$(id);return !!(el&&el.classList.contains('open'));};
 if(open('modalBack')||open('infoModal')||open('mobileLinks')||open('moreSheet'))return true;
 const ae=document.activeElement;
 if(ae&&/^(INPUT|TEXTAREA|SELECT)$/.test(ae.tagName))return true; // typing (deployer form)
 return false;
}
function installContext(){
 const ios=window.TaoPWA?TaoPWA.isIOS(navigator.userAgent):/iphone|ipad|ipod/i.test(navigator.userAgent);
 const standalone=window.TaoPWA?TaoPWA.isStandaloneDisplay(matchMedia('(display-mode: standalone)').matches,navigator.standalone):(matchMedia('(display-mode: standalone)').matches||navigator.standalone===true);
 let dismissedAt=0,promptCount=0;
 try{dismissedAt=Number(localStorage.getItem('taopocket-install-dismissed-at')||0);
     promptCount=Number(localStorage.getItem('taopocket-install-prompt-count')||0);}catch(e){}
 return{ios,standalone,hasPrompt:!!installState.prompt,dismissedAt,promptCount,
  now:Date.now(),elapsedMs:installState.visibleMs,visitCount:installState.visitCount,
  engaged:installState.engaged,alertsInterest:installState.alertsInterest,
  pushEnabled:!!pushState.subscribed,shownThisVisit:installState.shown,
  blockedUi:installBlockedUi(),judgeActive:document.body.classList.contains('judge')};
}
function maybeShowInstall(){
 const{box,btn,sub,title}=installEls();if(!box||installState.shown||!window.TaoPWA)return;
 const d=TaoPWA.installDecision(installContext());
 if(!d.show)return;
 title.textContent='Install TaoPocket';
 btn.textContent=d.mode==='ios'?'How to install':'Install';
 sub.textContent=TaoPWA.installCopy(d.copy);
 box.hidden=false;installState.shown=true;
 try{localStorage.setItem('taopocket-install-prompt-count',String(Number(localStorage.getItem('taopocket-install-prompt-count')||0)+1));}catch(e){}
 requestAnimationFrame(()=>box.classList.add('open'));
}
function dismissInstall(){
 const{box}=installEls();if(box){box.classList.remove('open');box.hidden=true;}
 installState.installedNext=false;
 try{localStorage.setItem('taopocket-install-dismissed-at',String(Date.now()));
     localStorage.setItem('taopocket-install-last-outcome','dismissed');}catch(e){}
}
async function doInstall(){
 if(installState.installedNext){ // onboarding chain: installed -> enable pop-ups
  const{box}=installEls();if(box){box.classList.remove('open');box.hidden=true;}
  installState.installedNext=false;openAppPanel('notes');return;
 }
 const ctx=installContext();const mode=window.TaoPWA?TaoPWA.installMode(ctx):'none';
 if(mode==='ios'){toast('Install TaoPocket','Tap the Share button, then “Add to Home Screen”. TaoPocket will sit on your home screen like an app.');return;}
 if(mode!=='prompt'||!installState.prompt)return;
 const evt=installState.prompt;installState.prompt=null;
 try{
  await evt.prompt();
  const choice=await evt.userChoice;
  try{localStorage.setItem('taopocket-install-last-outcome',choice&&choice.outcome||'unknown');}catch(e){}
  if(choice&&choice.outcome==='accepted'){const{box}=installEls();if(box){box.classList.remove('open');box.hidden=true;}toast('Installing TaoPocket','TaoPocket is being added to your home screen.');}
  else dismissInstall();
 }catch(e){dismissInstall();}
}
window.addEventListener('beforeinstallprompt',(e)=>{e.preventDefault();installState.prompt=e;maybeShowInstall();});
window.addEventListener('appinstalled',()=>{
 installState.prompt=null;
 try{localStorage.setItem('taopocket-install-last-outcome','installed');}catch(e){}
 // Onboarding chain: installed -> now enable pop-up notifications.
 const{box,btn,sub,title}=installEls();
 if(box&&!pushState.subscribed){
  title.textContent='Installed ✓';btn.textContent='Turn on pop-up alerts';
  sub.textContent='Now enable pop-up notifications so STOP/RESTART buzz this phone.';
  box.hidden=false;installState.installedNext=true;
  requestAnimationFrame(()=>box.classList.add('open'));
 }else if(box){box.classList.remove('open');box.hidden=true;}
});
/* Engagement signals: core surfaces make the install benefit obvious. */
document.addEventListener('click',(e)=>{
 const el=e.target.closest?e.target.closest('a,button'):null;if(!el)return;
 const oc=el.getAttribute('onclick')||'';
 if(/enterSite|openAppPanel|openDeployer|showLanding/.test(oc))installState.engaged=true;
 if(/togglePush/.test(oc)||el.classList.contains('tg-cta')){installState.engaged=true;installState.alertsInterest=true;}
 if(installState.engaged)maybeShowInstall();
},true);
/* Visible-time clock: timer pauses while tab is hidden. */
setInterval(()=>{if(document.visibilityState==='visible'){installState.visibleMs+=1000;maybeShowInstall();}},1000);
