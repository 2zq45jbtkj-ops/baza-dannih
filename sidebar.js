/* ============================================================
СПИСОК УЧЕНИКОВ ПО ГРУППАМ + «ВЕРНУТЬСЯ К УЧЕНИКУ» + «ЛИЧНОЕ».
Группы: Сегодня (урок по календарю) → Наставничество (из приложения)
→ Индивидуальные → Пробные → Пауза → Завершили → Личное (внизу, свёрнуто).
Отметки хранятся в общей таблице справочников (field_dicts, ключ
__sidebar): pinned = id «личных» записей, added = «id<TAB>заметка» для
отмеченных «вернуться к ученику». Так они видны с любого устройства, а
схему базы трогать не нужно. Порядок внутри группы — как в index.html.
Берёт из index.html: state, apiGet, apiSend, render. Логику не меняет.
============================================================ */
(function(){
var KEY = '__sidebar';
var personal = [], flags = {}, loaded = false;
var today = {}, todayAt = 0, mentors = {};
var collapsed = {};
try{ collapsed = JSON.parse(localStorage.getItem('sb_collapsed')||'{}') || {}; }catch(e){}
if(collapsed.personal===undefined) collapsed.personal = true;
if(collapsed.done===undefined) collapsed.done = true;

function esc(s){ return String(s==null?'':s).replace(/[&<>"]/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c];}); }
function iso(d){ return new Date(d.getTime()-d.getTimezoneOffset()*6e4).toISOString().slice(0,10); }
function hm(m){ return Math.floor(m/60)+':'+('0'+(m%60)).slice(-2); }

function loadMarks(){
apiGet('/api/dicts').then(function(r){
var d = (r && r.dicts && r.dicts[KEY]) || {};
personal = (d.pinned||[]).slice();
flags = {};
(d.added||[]).forEach(function(x){ var i=String(x).indexOf('\t'); if(i>0) flags[x.slice(0,i)] = x.slice(i+1); else if(x) flags[x]=''; });
loaded = true; paint(true);
}).catch(function(){ loaded = true; });
}
function saveMarks(){
var added = Object.keys(flags).map(function(id){ return id+'\t'+(flags[id]||''); });
return apiSend('/api/dicts','POST',{fieldKey:KEY, pinned:personal, added:added});
}
function loadToday(){
var t = iso(new Date());
apiGet('/api/lessons?part=calendar&from='+t+'&to='+t).then(function(r){
var wd = new Date().getDay(), map = {};
(r.events||[]).forEach(function(e){
if(!e.studentId || e.source==='life') return;
var on = e.day===t || (e.repeatWeekly && new Date(e.day+'T12:00').getDay()===wd && e.day<=t && (!e.repeatUntil || e.repeatUntil>=t));
if(!on) return;
if(!map[e.studentId] || e.startMin < map[e.studentId]) map[e.studentId] = e.startMin;
});
today = map; todayAt = Date.now(); paint(true);
}).catch(function(){});
}
function activeMentorIds(){
var s = window.__apsSum, ids = {};
((s && s.mentors) || []).forEach(function(m){
if(m.studentId && (m.status==='receipt_sent' || (m.status==='active' && (!m.endsOn || new Date(m.endsOn) >= new Date(Date.now()-864e5))))) ids[m.studentId] = m.status;
});
return ids;
}

var GROUPS = [
{ k:'today', t:'Сегодня' }, { k:'mentor', t:'Наставничество' }, { k:'active', t:'Индивидуальные' },
{ k:'trial', t:'Пробные' }, { k:'paused', t:'Пауза' }, { k:'done', t:'Завершили' }, { k:'personal', t:'Личное' }
];
function groupOf(s, ment){
if(personal.indexOf(s.id)>=0) return 'personal';
if(today[s.id]!=null) return 'today';
if(ment[s.id]) return 'mentor';
if(s.status==='trial') return 'trial';
if(s.status==='paused') return 'paused';
if(s.status==='done') return 'done';
return 'active';
}

/* ---- список ---- */
function paintList(force){
var wrap = document.getElementById('studentListWrap');
if(!wrap || typeof state==='undefined') return;
var items = [].slice.call(wrap.querySelectorAll('.student-item[data-id]'));
if(!items.length) return;
var ment = activeMentorIds();
var byId = {}; state.data.students.forEach(function(s){ byId[s.id]=s; });
var sig = JSON.stringify([items.map(function(i){return i.dataset.id;}), personal, Object.keys(flags), today, ment, collapsed, state.activeStudentId]);
if(!force && wrap.dataset.sbSig===sig && wrap.querySelector('.sb-group')) return;
var buckets = {}; GROUPS.forEach(function(g){ buckets[g.k]=[]; });
items.forEach(function(el){ var s=byId[el.dataset.id]; if(s) buckets[groupOf(s, ment)].push(el); });
var frag = document.createDocumentFragment();
GROUPS.forEach(function(g){
var list = buckets[g.k]; if(!list.length) return;
if(g.k==='today') list.sort(function(a,b){ return today[a.dataset.id]-today[b.dataset.id]; });
var box = document.createElement('div'); box.className='sb-group sb-'+g.k+(collapsed[g.k]?' closed':'');
var h = document.createElement('button'); h.type='button'; h.className='sb-head'; h.dataset.sbGroup=g.k;
h.innerHTML = '<span>'+g.t+'</span><span class="sb-n">'+list.length+'</span><span class="sb-caret">'+(collapsed[g.k]?'▸':'▾')+'</span>';
box.appendChild(h);
var body = document.createElement('div'); body.className='sb-body';
list.forEach(function(el){
var s = byId[el.dataset.id];
var st = el.querySelector('.s-status');
if(st && g.k==='today' && !st.dataset.sbDone){ st.dataset.sbDone='1'; st.textContent = 'урок в '+hm(today[s.id])+' · '+st.textContent; }
if(st && ment[s.id]==='receipt_sent' && !st.dataset.sbChk){ st.dataset.sbChk='1'; st.textContent = 'чек на проверке · '+st.textContent; }
var f = el.querySelector('.sb-flag');
if(flags[s.id]!==undefined){ if(!f){ f=document.createElement('span'); f.className='sb-flag'; el.insertBefore(f, el.querySelector('.aps-marks')); } f.title='Вернуться: '+(flags[s.id]||'без заметки'); }
else if(f) f.remove();
body.appendChild(el);
});
box.appendChild(body);
frag.appendChild(box);
});
wrap.innerHTML=''; wrap.appendChild(frag);
wrap.dataset.sbSig = sig;
}

/* ---- карточка: кнопки и заметка ---- */
function paintCard(){
var head = document.querySelector('#mainArea > .student-header');
if(!head || typeof state==='undefined') return;
var id = state.activeStudentId; if(!id) return;
var right = head.querySelector('.student-header-right');
var flagged = flags[id]!==undefined, pers = personal.indexOf(id)>=0;
var sig = id+'|'+flagged+'|'+pers+'|'+(flags[id]||'');
var bar = right && right.querySelector('.sb-actions');
if(right && (!bar || bar.dataset.sig!==sig)){
if(!bar){ bar=document.createElement('div'); bar.className='sb-actions'; right.insertBefore(bar, right.firstChild); }
bar.dataset.sig = sig;
bar.innerHTML = '<button type="button" class="sb-btn'+(flagged?' on':'')+'" data-sb-act="flag">'+(flagged?'★ Отмечен':'☆ Вернуться к ученику')+'</button>'
+ '<button type="button" class="sb-btn'+(pers?' on':'')+'" data-sb-act="personal" title="Личное дело в календаре, не ученик — уходит вниз списка">'+(pers?'Личное ✓':'Личное')+'</button>';
}
var note = document.getElementById('sbNote');
if(!flagged){ if(note) note.remove(); return; }
if(note && note.dataset.id===id && note.parentNode) return;
if(!note){ note=document.createElement('div'); note.id='sbNote'; note.className='sb-note'; }
note.dataset.id = id;
note.innerHTML = '<span class="sb-note-ic">★</span><textarea class="sb-note-ta" rows="1" placeholder="О чём подумать: вокальная проблема, что доработать в карточке…">'+esc(flags[id]||'')+'</textarea>'
+ '<button type="button" class="sb-btn" data-sb-act="unflag">Разобрался — снять</button>';
head.parentNode.insertBefore(note, head.nextSibling);
var ta = note.querySelector('textarea');
var t = null;
ta.addEventListener('input', function(){ flags[id] = ta.value; clearTimeout(t); t = setTimeout(function(){ saveMarks(); paintList(true); }, 600); });
}

function paint(force){ if(!loaded) return; try{ paintList(force); }catch(e){} try{ paintCard(); }catch(e){} }

document.addEventListener('click', function(e){
var g = e.target.closest('[data-sb-group]');
if(g){ e.preventDefault(); e.stopPropagation(); var k=g.dataset.sbGroup; collapsed[k]=!collapsed[k]; try{ localStorage.setItem('sb_collapsed', JSON.stringify(collapsed)); }catch(x){} paint(true); return; }
var b = e.target.closest('[data-sb-act]'); if(!b) return;
e.preventDefault(); e.stopPropagation();
var id = state.activeStudentId, a = b.dataset.sbAct;
if(a==='flag'){ if(flags[id]===undefined) flags[id]=''; else delete flags[id]; }
if(a==='unflag'){ delete flags[id]; }
if(a==='personal'){ var i=personal.indexOf(id); if(i>=0) personal.splice(i,1); else personal.push(id); }
saveMarks().catch(function(err){ alert('Не сохранилось: '+(err&&err.message||err)); });
paint(true);
if(a==='flag' && flags[id]!==undefined){ var ta=document.querySelector('#sbNote textarea'); if(ta) ta.focus(); }
}, true);

function start(){
loadMarks(); loadToday();
setInterval(function(){ if(Date.now()-todayAt > 5*60000) loadToday(); }, 60000);
document.addEventListener('aps-sum', function(){ paint(true); });
var t=null;
new MutationObserver(function(){ if(t) return; t=requestAnimationFrame(function(){ t=null; paint(false); }); })
.observe(document.body,{childList:true,subtree:true});
}
if(document.readyState==='loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
