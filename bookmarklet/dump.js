/* ===========================================================================
 * 便签脚本 (Bookmarklet) —— 采集【当前标签页】的 token 线索
 * ---------------------------------------------------------------------------
 * 用法：打开 install.html → 把「拖我到书签栏」按钮拖到书签栏 → 在目标站点
 *       点一下书签 → 页面弹出 JSON 面板。
 *
 * ⚠️ 能力边界（务必了解）：
 *   ✔ 当前页面的 localStorage / sessionStorage / document.cookie
 *   ✘ 其它标签页的内容（跨源，网页脚本拿不到）
 *   ✘ HttpOnly Cookie（只有 CDP / 插件 cookies API 能读）
 *   ✘ 网络请求/响应体、控制台日志（= F12 的能力，只有 CDP 能拿）
 *
 * ⚠️ 代码里刻意不含 # % " < > & \ 空格等 URL 敏感字符，
 *    这样直接当书签 href 用、拖拽保存、手动粘贴都不会被截断。
 * =========================================================================== */

window.BM_FULL_NAME = '采集 Token (当前页)';
window.BM_FULL_CODE =
  "javascript:(function(){var K=/(access|refresh|id|user|bearer|session|csrf|xsrf|oauth|auth)?[_-]?token|jwt|authorization|credential|secret|sessionid|sid$/i;var J=/^[A-Za-z0-9_-]{8,}[.][A-Za-z0-9_-]{8,}[.][A-Za-z0-9_-]{4,}$/;function g(s){var o={};try{var L=s.length;for(var i=0;i!==L;i++){var k=s.key(i);o[k]=s.getItem(k)}}catch(e){}return o}function cp(c){var o={};var a=c.split(';');for(var i=0;i!==a.length;i++){var kv=a[i].split('=');var n=kv.shift();o[n.trim()]=kv.join('=')}return o}function w(o,p){var r=[];for(var k in o){if(!Object.prototype.hasOwnProperty.call(o,k))continue;var v=o[k];var q=p?p+'.'+k:k;if(typeof v==='string'){if(K.test(k)||J.test(v))r.push({path:q,value:v.slice(0,300)})}else{if(v!=null){if(typeof v==='object')r=r.concat(w(v,q))}}}return r}var d={url:location.href,title:document.title,at:new Date().toISOString()};d.localStorage=g(localStorage);d.sessionStorage=g(sessionStorage);var ck='';try{ck=document.cookie}catch(e){}d.cookie=ck;d.cookies=cp(ck);d.tokens=w(d.localStorage,'localStorage').concat(w(d.sessionStorage,'sessionStorage')).concat(w(d.cookies,'cookies'));var s=JSON.stringify(d,null,2);var old=document.querySelector('[data-tk-box]');if(old)old.remove();var box=document.createElement('div');box.setAttribute('data-tk-box','1');box.style.cssText='position:fixed;z-index:2147483647;top:0;left:0;width:100vw;height:100vh;background:rgba(2,6,23,.94);padding:24px;box-sizing:border-box;font:12px/1.6 ui-monospace,Menlo,Consolas,monospace';var h=document.createElement('div');h.style.cssText='display:flex;gap:8px;margin-bottom:12px';var b1=document.createElement('button');b1.textContent='复制 JSON';b1.style.cssText='padding:6px 12px;cursor:pointer';b1.onclick=function(){var t=document.createElement('textarea');t.value=s;document.body.appendChild(t);t.select();try{document.execCommand('copy')}catch(e){}document.body.removeChild(t);b1.textContent='已复制'};var b2=document.createElement('button');b2.textContent='关闭';b2.style.cssText='padding:6px 12px;cursor:pointer';b2.onclick=function(){box.remove()};h.appendChild(b1);h.appendChild(b2);var pre=document.createElement('pre');pre.style.cssText='white-space:pre-wrap;word-break:break-all;margin:0;max-height:80vh;overflow:auto;color:rgb(226,232,240)';pre.textContent=s;box.appendChild(h);box.appendChild(pre);document.body.appendChild(box);console.log('[TokenCollector]',d)})()";
window.BM_NAME = window.BM_FULL_NAME;
window.BM_CODE = window.BM_FULL_CODE;
