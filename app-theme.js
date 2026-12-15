/* Единая тёмная тема: держим класс dark на <body> всегда, что бы ни
   записала applyTheme() из index.html. Логику приложения не трогаем. */
(function(){
function force(){ var b=document.body; if(b && !b.classList.contains('dark')) b.classList.add('dark'); }
function watch(){ force(); new MutationObserver(force).observe(document.body,{attributes:true,attributeFilter:['class']}); }
if(document.body){ watch(); return; }
var early=new MutationObserver(function(){ if(document.body){ early.disconnect(); watch(); } });
early.observe(document.documentElement,{childList:true,subtree:true});
})();
