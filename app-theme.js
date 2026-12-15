/* Единая тёмная тема + визуальные доработки (см. app-theme.css).
   Логику index.html не трогаем: только держим класс dark на <body>,
   раскладываем Дневник в две колонки и рисуем клавиатуру диапазона,
   которая пишет значения через ту же функцию, что и Справочник
   (dnApplyDictValue). */
(function(){
function force(){ var b=document.body; if(b && !b.classList.contains('dark')) b.classList.add('dark'); }
function watchBody(){
force();
new MutationObserver(force).observe(document.body,{attributes:true,attributeFilter:['class']});
var t=null;
new MutationObserver(function(){ if(t) return; t=requestAnimationFrame(function(){ t=null; enhance(); }); })
.observe(document.body,{childList:true,subtree:true});
enhance();
}
if(document.body) watchBody();
else { var early=new MutationObserver(function(){ if(document.body){ early.disconnect(); watchBody(); } });
early.observe(document.documentElement,{childList:true,subtree:true}); }

function enhance(){
try{ diaryColumns(); }catch(e){}
try{ rangeKeyboards(); }catch(e){}
}

/* Дневник в две колонки: слева новая запись, справа тренд и прошлые уроки.
   Когда открыто редактирование прошлого урока — одна колонка, ему нужно место. */
function diaryColumns(){
var wrap=document.querySelector('#tabContent > .kb-wrap');
if(!wrap) return;
var form=wrap.firstElementChild;
var isDiary=form && form.tagName==='SECTION' && form.querySelector('[data-dn-ctx="new"]');
if(!isDiary){ wrap.classList.remove('apt-dn'); return; }
var editing=!!wrap.querySelector('[data-dn-ctx^="edit:"]');
var aside=wrap.querySelector(':scope > .apt-dn-aside');
if(editing){
wrap.classList.remove('apt-dn');
if(aside){ while(aside.firstChild) wrap.insertBefore(aside.firstChild, aside); aside.remove(); }
return;
}
if(!aside){
aside=document.createElement('div'); aside.className='apt-dn-aside';
var rest=[].slice.call(wrap.children,1);
rest.forEach(function(n){ aside.appendChild(n); });
wrap.appendChild(aside);
}
wrap.classList.add('apt-dn');
}

/* Диапазон на клавиатуре */
var nextIsHigh={};
function noteList(){ try{ return KB_NOTES.slice(); }catch(e){ return []; } }
function curStudent(){ try{ return state.data.students.find(function(x){ return x.id===state.activeStudentId; }); }catch(e){ return null; } }
function valOf(box,key){
var b=box.querySelector('[data-kb-dict-toggle="'+key+'"]');
if(!b) return '';
var sp=b.querySelector('span:not(.kb-multi-caret):not(.kb-multi-placeholder)');
return sp ? sp.textContent.trim() : '';
}
function rangeKeyboards(){
var notes=noteList(); if(!notes.length) return;
document.querySelectorAll('.dn-field-box').forEach(function(box){
if(!box.querySelector('[data-kb-dict-toggle="dnWorkLow"]')) return;
var ctxEl=box.querySelector('[data-dn-ctx]'); var ctx=ctxEl?ctxEl.dataset.dnCtx:'new';
var lo=valOf(box,'dnWorkLow'), hi=valOf(box,'dnWorkHigh');
var li=notes.indexOf(lo), hiI=notes.indexOf(hi);
var sig=lo+'|'+hi+'|'+(nextIsHigh[ctx]?1:0);
var kb=box.nextElementSibling;
if(kb && kb.classList.contains('apt-piano')){ if(kb.dataset.sig===sig) return; kb.remove(); }
kb=document.createElement('div'); kb.className='apt-piano'; kb.dataset.sig=sig;
var hint=document.createElement('div'); hint.className='apt-piano-hint';
hint.textContent= nextIsHigh[ctx] ? 'теперь нажми верхнюю ноту' : 'нажми нижнюю ноту, затем верхнюю';
var keys=document.createElement('div'); keys.className='apt-piano-keys';
notes.forEach(function(n,i){
var k=document.createElement('button'); k.type='button'; k.className='apt-key';
var short=n.split(' ')[0], oct=n.split(' ')[1]||'';
k.innerHTML='<span class="apt-key-n">'+short+'</span>'+(short==='до'||i===0?'<span class="apt-key-o">'+oct+'</span>':'');
k.title=n;
if(li>=0 && hiI>=0 && i>li && i<hiI) k.classList.add('in');
if(i===li) k.classList.add('lo');
if(i===hiI) k.classList.add('hi');
if(!/^(ми|си)$/.test(short) && i<notes.length-1){ var bk=document.createElement('i'); bk.className='apt-bk'; k.appendChild(bk); }
k.addEventListener('click',function(e){ e.preventDefault(); e.stopPropagation(); pick(ctx,n,lo); });
keys.appendChild(k);
});
kb.appendChild(keys); kb.appendChild(hint);
box.parentNode.insertBefore(kb, box.nextSibling);
});
}
function pick(ctx,n,lo){
var s=curStudent(); if(!s || typeof dnApplyDictValue!=='function') return;
var notes=noteList();
if(!nextIsHigh[ctx]){
nextIsHigh[ctx]=true;
dnApplyDictValue(s,ctx,'dnWorkLow',n);
return;
}
nextIsHigh[ctx]=false;
if(lo && notes.indexOf(n)<notes.indexOf(lo)){
dnApplyDictValue(s,ctx,'dnWorkLow',n);
dnApplyDictValue(s,ctx,'dnWorkHigh',lo);
} else {
dnApplyDictValue(s,ctx,'dnWorkHigh',n);
}
}
})();
