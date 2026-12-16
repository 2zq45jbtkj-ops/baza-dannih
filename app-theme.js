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
// 16.12: доработки делаем СРАЗУ в колбэке наблюдателя (он срабатывает до отрисовки кадра),
// а не в requestAnimationFrame — иначе на долю секунды виден «сырой» вид и страница прыгает.
var busy=false, mo=new MutationObserver(function(){ if(busy) return; busy=true; try{ enhance(); } finally { mo.takeRecords(); busy=false; } });
mo.observe(document.body,{childList:true,subtree:true});
enhance();
}
if(document.body) watchBody();
else { var early=new MutationObserver(function(){ if(document.body){ early.disconnect(); watchBody(); } });
early.observe(document.documentElement,{childList:true,subtree:true}); }

// Смена вкладки: помечаем клик, а после перерисовки даём содержимому мягко проявиться.
var tabSwitchAt=0;
document.addEventListener('click',function(e){ var t=e.target.closest&&e.target.closest('.tab[data-tab]'); if(t && !t.classList.contains('active')) tabSwitchAt=Date.now(); },true);
function tabFade(){
if(!tabSwitchAt || Date.now()-tabSwitchAt>1500) return;
var c=document.getElementById('tabContent'); if(!c || !c.firstElementChild || c.classList.contains('apt-tabin')) return;
tabSwitchAt=0; c.classList.add('apt-tabin'); setTimeout(function(){ c.classList.remove('apt-tabin'); },320);
}
function enhance(){
try{ tabFade(); }catch(e){}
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

/* Диапазон на клавиатуре — как настоящий рояль: белые клавиши из списка нот
Справочника, чёрные — диезы между ними (кроме ми–фа и си–до). Значение
пишется через dnApplyDictValue, как при выборе из выпадающего списка. */
var nextIsHigh={};
function naturals(){ var o=[]; ['б.о.','м.о.','1.о.','2.о.'].forEach(function(oc){ ['до','ре','ми','фа','соль','ля','си'].forEach(function(n){ o.push(n+' '+oc); }); }); o.push('до 3.о.'); return o; }
function chromatic(){
var n=naturals(), out=[];
n.forEach(function(x,i){ out.push(x); var p=x.split(' '); if(i<n.length-1 && !/^(ми|си)$/.test(p[0])) out.push(p[0]+'# '+(p[1]||'')); });
return out;
}
function curStudent(){ try{ return state.data.students.find(function(x){ return x.id===state.activeStudentId; }); }catch(e){ return null; } }
function valOf(box,key){
var b=box.querySelector('[data-kb-dict-toggle="'+key+'"]');
if(!b) return '';
var sp=b.querySelector('span:not(.kb-multi-caret):not(.kb-multi-placeholder)');
return sp ? sp.textContent.trim() : '';
}
function keyState(note,ch,li,hi){
var i=ch.indexOf(note);
if(i===li) return ' lo'; if(i===hi) return ' hi';
if(li>=0 && hi>=0 && i>li && i<hi) return ' in';
return '';
}
function rangeKeyboards(){
var nat=naturals(); if(!nat.length) return;
var ch=chromatic();
document.querySelectorAll('.dn-field-box').forEach(function(box){
if(!box.querySelector('[data-kb-dict-toggle="dnWorkLow"]')) return;
var ctxEl=box.querySelector('[data-dn-ctx]'); var ctx=ctxEl?ctxEl.dataset.dnCtx:'new';
var lo=valOf(box,'dnWorkLow'), hi=valOf(box,'dnWorkHigh');
var li=ch.indexOf(lo), hiI=ch.indexOf(hi);
var sig='v2|'+lo+'|'+hi+'|'+(nextIsHigh[ctx]?1:0);
var kb=box.nextElementSibling;
if(kb && kb.classList.contains('apt-piano')){ if(kb.dataset.sig===sig) return; kb.remove(); }
kb=document.createElement('div'); kb.className='apt-piano'; kb.dataset.sig=sig;
var body=document.createElement('div'); body.className='apt-piano-keys';
var inner=document.createElement('div'); inner.className='apt-pk'; body.appendChild(inner);
var N=nat.length, w=100/N;
nat.forEach(function(n,i){
var p=n.split(' ');
var k=document.createElement('button'); k.type='button'; k.className='apt-key'+keyState(n,ch,li,hiI);
k.title=n;
k.innerHTML=(p[0]==='до'?'<span class="apt-key-n">до</span><span class="apt-key-o">'+(p[1]||'')+'</span>':'');
k.addEventListener('click',function(e){ e.preventDefault(); e.stopPropagation(); pick(ctx,n,lo); });
inner.appendChild(k);
if(i<N-1 && !/^(ми|си)$/.test(p[0])){
var sn=p[0]+'# '+(p[1]||'');
var b=document.createElement('button'); b.type='button'; b.className='apt-bk'+keyState(sn,ch,li,hiI);
b.title=sn; b.style.left=((i+1)*w - w*0.31)+'%'; b.style.width=(w*0.62)+'%';
b.addEventListener('click',function(e){ e.preventDefault(); e.stopPropagation(); pick(ctx,sn,lo); });
inner.appendChild(b);
}
});
var hint=document.createElement('div'); hint.className='apt-piano-hint';
hint.textContent= nextIsHigh[ctx] ? 'теперь нажми верхнюю ноту' : 'нажми нижнюю ноту, затем верхнюю · чёрные клавиши — диезы';
kb.appendChild(body); kb.appendChild(hint);
box.parentNode.insertBefore(kb, box.nextSibling);
});
}
function pick(ctx,n,lo){
var s=curStudent(); if(!s || typeof dnApplyDictValue!=='function') return;
var ch=chromatic();
if(!nextIsHigh[ctx]){
nextIsHigh[ctx]=true;
dnApplyDictValue(s,ctx,'dnWorkLow',n);
return;
}
nextIsHigh[ctx]=false;
if(lo && ch.indexOf(lo)>=0 && ch.indexOf(n)<ch.indexOf(lo)){
dnApplyDictValue(s,ctx,'dnWorkLow',n);
dnApplyDictValue(s,ctx,'dnWorkHigh',lo);
} else {
dnApplyDictValue(s,ctx,'dnWorkHigh',n);
}
}
})();
