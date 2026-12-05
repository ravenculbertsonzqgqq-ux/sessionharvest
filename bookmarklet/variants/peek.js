/* 便签变体 · PEEK —— 极简版：只列出疑似 token 的键值，代码最短
 * 用法：把 BM_CODE 拖到书签栏，点一下即在控制台/右上角浮层列出 token。
 * 适用：只想快速确认「这个站点把 token 放在哪」。
 */
window.BM_PEEK_NAME = 'PEEK · 找 Token';
window.BM_PEEK_CODE =
  "javascript:(function(){var NL=String.fromCharCode(10);var K=/token|jwt|auth|credential|secret|apikey|sessionid|sid$/i;var J=/^[A-Za-z0-9_-]{8,}[.][A-Za-z0-9_-]{8,}[.][A-Za-z0-9_-]{4,}$/;function g(s){var o={};try{var L=s.length;for(var i=0;i!==L;i++){var k=s.key(i);o[k]=s.getItem(k)}}catch(e){}return o}function w(o,p){var r=[];for(var k in o){if(!Object.prototype.hasOwnProperty.call(o,k))continue;var v=o[k];var q=p?p+'.'+k:k;if(typeof v==='string'){if(K.test(k)||J.test(v))r.push(q+' = '+v.slice(0,120))}else{if(v!=null){if(typeof v==='object')r=r.concat(w(v,q))}}}return r}var a=[].concat(w(g(localStorage),'LS'),w(g(sessionStorage),'SS'),w({c:document.cookie},'CK'));var t=a.length?a.join(NL):'(没有找到 token)';console.log('[PEEK]'+NL+t);var p=document.createElement('div');p.setAttribute('data-tk-box','1');p.style.cssText='position:fixed;z-index:2147483647;top:10px;right:10px;max-width:92vw;max-height:80vh;overflow:auto;background:rgba(2,6,23,.95);color:rgb(226,232,240);padding:14px;border-radius:10px;font:12px/1.6 monospace';var pre=document.createElement('pre');pre.style.cssText='margin:0;white-space:pre-wrap;word-break:break-all';pre.textContent=t;p.appendChild(pre);document.body.appendChild(p)})()";
window.BM_NAME = window.BM_PEEK_NAME;
window.BM_CODE = window.BM_PEEK_CODE;
