/* Elevé — gallery: scroll-through cover, project viewers, full-size pictures. Native scrolling throughout. */
(function(){
  "use strict";
  var $=function(id){ return document.getElementById(id); }, reduce=matchMedia("(prefers-reduced-motion: reduce)").matches;
  function el(t,c,x){ var e=document.createElement(t); if(c) e.className=c; if(x!=null) e.textContent=x; return e; }
  function pic(src,alt,lazy){ var i=el("img"); i.alt=alt||""; if(lazy) i.loading="lazy"; i.decoding="async"; i.draggable=false; i.src=src; return i; }

  /* ---- projects ---- */
  var host=$("projects"), index=$("pindex"), P=window.eleveProjects(), links={};
  P.forEach(function(p,pi){
    var sec=el("section","project"); sec.id=p.slug; sec.setAttribute("aria-label",p.name);
    var show=el("div","show"), view=el("button","view"), strip=el("div","strip"), cur=0, big=[], btns=[], n=p.imgs.length;
    view.type="button";
    var name=function(i){ return p.views[i]||("View "+(i+1)); };
    function set(i){ cur=(i+n)%n; if(!big[cur]){ big[cur]=pic(p.imgs[cur],"",cur===0&&pi>0); view.appendChild(big[cur]); void big[cur].offsetWidth; }
      big.forEach(function(b,k){ if(b) b.classList.toggle("on",k===cur); }); btns.forEach(function(b,k){ b.classList.toggle("on",k===cur); b.setAttribute("aria-pressed",k===cur?"true":"false"); });
      view.setAttribute("aria-label",p.name+", "+name(cur)+". Open full size"); }
    if(n){
      if(n>1) p.imgs.forEach(function(src,i){ var b=el("button"); b.type="button"; b.appendChild(pic(src,"",true)); b.appendChild(document.createTextNode(name(i))); b.addEventListener("click",function(){ set(i); }); strip.appendChild(b); btns.push(b); });
      set(0);
      var x0=null, moved=false;
      view.addEventListener("pointerdown",function(e){ x0=e.clientX; moved=false; });
      view.addEventListener("pointerup",function(e){ if(x0===null) return; var d=e.clientX-x0; x0=null; if(Math.abs(d)>45&&n>1){ moved=true; set(cur+(d<0?1:-1)); } });
      view.addEventListener("pointercancel",function(){ x0=null; });
      view.addEventListener("click",function(){ if(moved){ moved=false; return; } openBox(p,cur,set,name); });
      view.addEventListener("keydown",function(e){ if(n>1&&(e.key==="ArrowRight"||e.key==="ArrowLeft")){ e.preventDefault(); set(cur+(e.key==="ArrowRight"?1:-1)); } });
    } else { view.disabled=true; view.appendChild(el("span","empty","Pictures coming soon")); }
    show.appendChild(view); if(n>1) show.appendChild(strip);
    var info=el("div","info"), h=el("h2"), m=/^(.*) (\S+)$/.exec(p.name);
    if(m){ h.appendChild(document.createTextNode(m[1]+" ")); h.appendChild(el("em","",m[2])); } else h.textContent=p.name;
    info.appendChild(h); info.appendChild(el("p","loc",p.loc)); info.appendChild(el("p","d",p.desc)); if(p.chips.length) info.appendChild(el("p","ch",p.chips.join(", ")));
    var ask=el("a","e-link","Plan something similar"); ask.href="book.html?project="+encodeURIComponent(p.name); info.appendChild(ask);
    sec.appendChild(show); sec.appendChild(info); host.appendChild(sec);
    var a=el("a","",p.name); a.href="#"+p.slug; index.appendChild(a); links[p.slug]=a;
  });
  if("IntersectionObserver" in window){ var io=new IntersectionObserver(function(es){ es.forEach(function(e){ if(!e.isIntersecting) return;
      for(var k in links){ links[k].classList.toggle("on",k===e.target.id); if(k===e.target.id) links[k].setAttribute("aria-current","true"); else links[k].removeAttribute("aria-current"); }
      var a=links[e.target.id]; index.scrollTo({left:a.offsetLeft-index.clientWidth/2+a.offsetWidth/2,behavior:reduce?"auto":"smooth"}); }); },{rootMargin:"-45% 0px -50% 0px"});
    document.querySelectorAll(".project").forEach(function(s){ io.observe(s); }); }
  /* sections are built by script, so honour links such as gallery.html#verde-courtyard once they exist */
  if(location.hash){ var t; try{ t=$(decodeURIComponent(location.hash.slice(1))); }catch(e){} if(t) requestAnimationFrame(function(){ t.scrollIntoView({behavior:"instant",block:"start"}); }); }

  /* ---- full-size viewer: a native dialog, so focus, Escape and the back layer are handled properly ---- */
  var lb=$("lb"), lbImg=lb.querySelector("img"), lbCap=lb.querySelector("span"), now=null;
  function paint(){ lbImg.src=now.p.imgs[now.i]; lbImg.alt=now.p.name+", "+now.name(now.i); lbCap.textContent=now.p.name+", "+now.name(now.i).toLowerCase(); lb.querySelectorAll("[data-d]").forEach(function(b){ b.hidden=now.p.imgs.length<2; }); }
  function openBox(p,i,sync,name){ now={p:p,i:i,sync:sync,name:name}; paint(); lb.showModal(); document.documentElement.style.overflow="hidden"; }
  function step(d){ var n=now.p.imgs.length; now.i=(now.i+d+n)%n; paint(); now.sync(now.i); }
  lb.addEventListener("click",function(e){ var b=e.target.closest("button"); if(b&&b.dataset.d) step(+b.dataset.d); else if(!b||b.hasAttribute("data-x")) lb.close(); });
  lb.addEventListener("keydown",function(e){ if(e.key==="ArrowRight") step(1); if(e.key==="ArrowLeft") step(-1); });
  lb.addEventListener("close",function(){ document.documentElement.style.overflow=""; });

  /* ---- cover: frames load after the page is usable; phones and data-savers get a third of them ---- */
  (function(){
    var cv=$("seq"), cover=$("cover"), title=$("coverTitle"), ctx=cv.getContext("2d"), N=74, frames=[], cw=0, ch=0, idx=0, tick=false;
    var conn=navigator.connection||{}, stepBy=(conn.saveData||reduce)?0:(innerWidth<760?3:1);
    function nm(i){ return "cover/cover_"+("0000"+i).slice(-5)+".jpg"; }
    function draw(){ var i=idx; while(i>0&&!(frames[i]&&frames[i].complete&&frames[i].naturalWidth)) i--; var im=frames[i]; if(!im||!im.complete||!im.naturalWidth) return;
      var sc=Math.max(cw/im.naturalWidth,ch/im.naturalHeight), w=im.naturalWidth*sc, h=im.naturalHeight*sc; ctx.drawImage(im,(cw-w)/2,(ch-h)/2,w,h); }
    function size(){ var d=Math.min(1.5,devicePixelRatio||1); cw=cv.clientWidth; ch=cv.clientHeight; cv.width=cw*d; cv.height=ch*d; ctx.setTransform(d,0,0,d,0,0); draw(); }
    function scroll(){ tick=false; var total=cover.offsetHeight-innerHeight, p=total>0?Math.min(1,Math.max(0,scrollY/total)):0; var k=Math.round(p*(N-1)); if(k!==idx){ idx=k; draw(); }
      title.style.opacity=Math.max(0,1-p*2.4).toFixed(3); title.style.transform="translateY("+(-p*60).toFixed(1)+"px)"; title.style.visibility=p>.45?"hidden":""; }
    function load(i){ var im=new Image(); im.onload=function(){ if(i===0||Math.abs(i-idx)<6) draw(); }; im.src=nm(i); frames[i]=im; }
    load(0); size(); scroll(); addEventListener("resize",size);
    if(!stepBy) return;
    addEventListener("scroll",function(){ if(!tick){ tick=true; requestAnimationFrame(scroll); } },{passive:true});
    var rest=function(){ for(var i=stepBy;i<N;i+=stepBy) load(i); }; if(document.readyState==="complete") rest(); else addEventListener("load",rest);
  })();
})();
