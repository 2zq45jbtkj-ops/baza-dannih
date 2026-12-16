/* ============================================================
СИНХРОН С ПРИЛОЖЕНИЕМ «СЕПТ · ДЗ» — интерфейс.
Сервер: api/lessons.js?part=app → api/_appsync.js (читает приложение на лету).
Что показывает:
- в списке учеников: счётчик непроверенных сдач ДЗ и метку «Н» у наставничества;
- в Дневнике (правая колонка): «Сдано в приложении» — сдачи ученика с файлами,
отметка «проверено» и ответ ученику (уходит в бот, как из админ-режима);
заявки и действующее наставничество с подтверждением оплаты.
Берёт из index.html: state, apiGet, apiSend. Логику index.html не меняет.
============================================================ */
(function(){
var API = '/api/lessons?part=app';
var CAT = { lecture:'Лекция', song:'Песня', warmup:'Распевки', karaoke:'Караоке' };
var sum = null, sumAt = 0, perStudent = {}, loading = {}, openReply = {}, expanded = {};

function esc(s){ return String(s==null?'':s).replace(/[&<>"]/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c];}); }
function ruDate(d){ if(!d) return ''; var x=new Date(d); if(isNaN(x)) return String(d).slice(0,10); return ('0'+x.getDate()).slice(-2)+'.'+('0'+(x.getMonth()+1)).slice(-2)+(x.getFullYear()!==new Date().getFullYear()?'.'+x.getFullYear():''); }
function ruTime(d){ var x=new Date(d); return isNaN(x)?'':('0'+x.getHours()).slice(-2)+':'+('0'+x.getMinutes()).slice(-2); }
function activeMentor(list){ return (list||[]).find(function(m){ return m.status==='active' && (!m.endsOn || new Date(m.endsOn) >= new Date(Date.now()-864e5)); }); }
function pendingMentor(list){ return (list||[]).find(function(m){ return m.status==='receipt_sent'; }); }

function loadSummary(force){
if(typeof apiGet!=='function') return;
if(!force && sum && Date.now()-sumAt < 60000) return;
if(loading.sum) return; loading.sum = true;
apiGet(API+'&view=summary').then(function(d){ sum=d; sumAt=Date.now(); window.__apsSum=d; try{ document.dispatchEvent(new Event('aps-sum')); }catch(x){} paint(); })
.catch(function(){}).then(function(){ loading.sum=false; });
}
function loadStudent(id, force){
if(!id || typeof apiGet!=='function') return;
var c = perStudent[id];
if(!force && c && Date.now()-c.at < 60000) return;
if(loading[id]) return; loading[id] = true;
apiGet(API+'&view=student&studentId='+encodeURIComponent(id)).then(function(d){ perStudent[id]={at:Date.now(), d:d}; paint(); })
.catch(function(e){ perStudent[id]={at:Date.now(), d:{ok:false, appError:String(e.message||e)}}; paint(); })
.then(function(){ loading[id]=false; });
}

/* ---- список учеников: счётчики и наставничество ---- */
function paintSidebar(){
if(!sum) return;
document.querySelectorAll('.student-item[data-id]').forEach(function(el){
var id = el.dataset.id, info = (sum.byStudent||{})[id];
var ment = activeMentor((sum.mentors||[]).filter(function(m){ return m.studentId===id; }));
var sig = (info?info.fresh:0)+'|'+(ment?1:0);
var box = el.querySelector('.aps-marks');
if(box && box.dataset.sig===sig) return;
if(!box){ box=document.createElement('div'); box.className='aps-marks'; el.appendChild(box); }
box.dataset.sig = sig;
box.innerHTML = (ment?'<span class="aps-ment" title="Наставничество: '+esc(ment.planTitle)+(ment.endsOn?' · до '+ruDate(ment.endsOn):'')+'">Н</span>':'')
+ (info && info.fresh ? '<span class="aps-fresh" title="Непроверенных сдач ДЗ в приложении">'+info.fresh+'</span>' : '');
});
}

/* ---- Дневник: блок «Сдано в приложении» ---- */
function itemHtml(it){
var media = '';
if(it.src){
if(it.fileType==='video') media='<video class="aps-media" src="'+esc(it.src)+'" controls preload="none" playsinline></video>';
else if(it.fileType==='audio') media='<audio class="aps-media" src="'+esc(it.src)+'" controls preload="none"></audio>';
else if(it.fileType==='photo') media='<a href="'+esc(it.src)+'" target="_blank" rel="noopener"><img class="aps-media aps-photo" src="'+esc(it.src)+'" loading="lazy" alt=""></a>';
else media='<a class="aps-file" href="'+esc(it.src)+'" target="_blank" rel="noopener">Открыть файл</a>';
}
var body = it.body ? '<div class="aps-body">'+esc(it.body).replace(/\n/g,'<br>')+'</div>' : '';
var reply = it.reply ? '<div class="aps-reply-was"><b>Твой ответ:</b> '+esc(it.reply).replace(/\n/g,'<br>')+'</div>' : '';
var lesson = it.topic ? (it.lessonNo ? 'урок '+esc(it.lessonNo)+' · ' : '')+esc(it.topic) : '';
var isNew = it.status==='new'; var full = isNew || expanded[it.id];
return '<div class="aps-item'+(isNew?' new':'')+'" data-aps-id="'+esc(it.id)+'">'
+ '<div class="aps-item-head"><span class="aps-cat aps-cat-'+esc(it.cat)+'">'+(CAT[it.cat]||esc(it.cat))+'</span>'
+ '<span class="aps-title">'+esc(it.title||'Сдача')+'</span>'
+ '<span class="aps-when">'+ruDate(it.at)+' '+ruTime(it.at)+'</span></div>'
+ (lesson?'<div class="aps-lesson">'+lesson+'</div>':'')
+ (full ? body + media + reply : '')
+ '<div class="aps-actions">'
+ '<button type="button" class="aps-btn'+(isNew?' primary':'')+'" data-aps-act="'+(isNew?'check':'uncheck')+'">'+(isNew?'✓ Проверено':'Вернуть в новые')+'</button>'
+ (!isNew?'<button type="button" class="aps-btn" data-aps-act="toggle">'+(full?'Свернуть':'Развернуть')+'</button>':'') + (it.canReply?'<button type="button" class="aps-btn" data-aps-act="replyOpen">Ответить в бот</button>':'')
+ '</div>'
+ (openReply[it.id] ? '<div class="aps-reply"><textarea class="aps-ta" rows="3" placeholder="Комментарий ученику — придёт ему в Telegram от бота"></textarea>'
+ '<button type="button" class="aps-btn primary" data-aps-act="replySend">Отправить</button></div>' : '')
+ '</div>';
}
function mentorHtml(list){
var a = activeMentor(list), p = pendingMentor(list), h = '';
if(p) h += '<div class="aps-ment-card pending"><div><b>Заявка на наставничество</b> · '+esc(p.planTitle)+' · '+esc(p.amount)+' ₽</div>'
+ '<div class="aps-sub">чек отправлен '+ruDate(p.createdAt)+'</div>'
+ '<div class="aps-actions"><button type="button" class="aps-btn primary" data-aps-ment="mentorConfirm" data-aps-mid="'+p.id+'">Подтвердить оплату</button>'
+ '<button type="button" class="aps-btn" data-aps-ment="mentorReject" data-aps-mid="'+p.id+'">Не нашёл перевод</button></div></div>';
if(a) h += '<div class="aps-ment-card"><div><b>Наставничество</b> · '+esc(a.planTitle)+' · '+a.reviews+' разборов</div>'
+ '<div class="aps-sub">действует до '+ruDate(a.endsOn)+'</div></div>';
return h;
}
function diaryBlock(){
var wrap = document.querySelector('#tabContent > .kb-wrap');
var aside = document.querySelector('.apt-dn-aside') || wrap;
var isDiary = document.querySelector('#tabContent [data-dn-ctx="new"]');
var sid = (typeof state!=='undefined') ? state.activeStudentId : null;
if(!aside || !isDiary || !sid){ return; }
var c = perStudent[sid]; loadStudent(sid);
var html;
if(!c){ html = '<div class="aps-empty">Загружаю сдачи из приложения…</div>'; }
else if(!c.d || c.d.ok===false){ html = '<div class="aps-empty">Нет связи с приложением'+(c.d&&c.d.appError?': '+esc(c.d.appError):'')+'.</div>'; }
else {
var items = c.d.items||[], fresh = items.filter(function(i){return i.status==='new';}).length;
html = mentorHtml(c.d.mentor)
+ (!c.d.linked ? '<div class="aps-empty">Ученик ещё не открывал приложение через бота — сдач нет, связать не с чем.</div>'
: !items.length ? '<div class="aps-empty">Сдач из приложения пока нет.</div>'
: (fresh>1?'<button type="button" class="aps-btn aps-all" data-aps-act="checkAll">✓ Отметить все '+fresh+' проверенными</button>':'')
+ items.map(itemHtml).join(''));
var head = '<span class="aps-count">'+(fresh?fresh+' на проверку':'всё проверено')+'</span>';
}
var sig = sid+'|'+(c?c.at:0)+'|'+JSON.stringify(openReply)+JSON.stringify(expanded);
var box = document.getElementById('apsDiary');
if(box && box.parentNode===aside && box.dataset.sig===sig) return;
if(!box){ box=document.createElement('section'); box.id='apsDiary'; box.className='aps-card'; }
box.dataset.sig = sig;
box.innerHTML = '<div class="aps-card-head"><div class="aps-h">Сдано в приложении</div>'+(head||'')
+ '<button type="button" class="aps-refresh" data-aps-act="refresh" title="Обновить">↻</button></div>' + html;
if(box.parentNode!==aside){
if(aside===wrap) wrap.insertBefore(box, wrap.firstElementChild ? wrap.firstElementChild.nextSibling : null);
else aside.insertBefore(box, aside.firstChild);
}
}

function paint(){ try{ paintSidebar(); }catch(e){} try{ diaryBlock(); }catch(e){} }

/* ---- действия ---- */
document.addEventListener('click', function(e){
var b = e.target.closest('[data-aps-act],[data-aps-ment]'); if(!b) return;
e.preventDefault(); e.stopPropagation();
var sid = state.activeStudentId, act = b.dataset.apsAct, item = b.closest('[data-aps-id]'), id = item && item.dataset.apsId;
function done(){ loadStudent(sid, true); loadSummary(true); }
function fail(err){ alert('Не получилось: '+(err && err.message || err)); b.disabled=false; }
if(act==='refresh'){ loadStudent(sid,true); loadSummary(true); return; }
if(act==='toggle'){ expanded[id] = !expanded[id]; paint(); return; } if(act==='replyOpen'){ openReply[id] = !openReply[id]; paint(); return; }
b.disabled = true;
if(act==='check' || act==='uncheck'){ delete expanded[id]; apiSend(API,'POST',{action:act,id:id}).then(done,fail); return; }
if(act==='checkAll'){ apiSend(API,'POST',{action:'checkAll',studentId:sid}).then(done,fail); return; }
if(act==='replySend'){
var t = item.querySelector('.aps-ta').value.trim();
if(!t){ b.disabled=false; return; }
apiSend(API,'POST',{action:'reply',id:id,text:t}).then(function(){ delete openReply[id]; done(); },fail); return;
}
if(b.dataset.apsMent){
if(b.dataset.apsMent==='mentorReject' && !confirm('Отклонить заявку? Ученику уйдёт сообщение, что перевод не найден.')){ b.disabled=false; return; }
apiSend(API,'POST',{action:b.dataset.apsMent,id:b.dataset.apsMid}).then(done,fail);
}
}, true);

/* ---- запуск: перерисовываемся после каждого render() основной страницы ---- */
function start(){
var busy=false, mo=new MutationObserver(function(){ if(busy) return; busy=true; try{ paint(); } finally { mo.takeRecords(); busy=false; } });
mo.observe(document.body,{childList:true,subtree:true});
loadSummary(); setInterval(function(){ loadSummary(true); }, 120000);
paint();
}
if(document.readyState==='loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
