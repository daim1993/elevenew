/* Elevé — ambient.js: the blueprint grid and the square cursor, on every page.
   One copy for the whole site. The grid sleeps when nothing moves, so an idle page
   costs no battery. Reduced-motion visitors get a still grid and their own cursor. */
(function(){
  "use strict";
  var mq=function(q){ return !!(window.matchMedia && matchMedia(q).matches); };
  var reduce=mq("(prefers-reduced-motion: reduce)"), fine=mq("(hover:hover) and (pointer:fine)");

  function grid(){
    var cv=document.getElementById("gridfx");
    if(!cv){ cv=document.createElement("canvas"); cv.id="gridfx"; document.body.insertBefore(cv,document.body.firstChild); }
    cv.setAttribute("aria-hidden","true");
    var cx=cv.getContext("2d"), dpr=Math.min(2,devicePixelRatio||1), CELL=38, HOVR=76, cw=0, ch=0;
    var tx=-9999,ty=-9999,mx=-9999,my=-9999,cells={},ripples=[],raf=0;
    function wake(){ if(!raf) raf=requestAnimationFrame(frame); }
    function size(){ cw=document.documentElement.clientWidth; ch=innerHeight; cv.width=cw*dpr; cv.height=ch*dpr; cx.setTransform(dpr,0,0,dpr,0,0); wake(); }
    function shade(gx,gy,ox,oy,a){ cx.fillStyle="rgba(23,24,27,"+a.toFixed(3)+")"; cx.fillRect(Math.round(gx*CELL+ox)+1,Math.round(gy*CELL+oy)+1,CELL-1,CELL-1); }
    function frame(){
      raf=0;
      var ox=(((cw/2-CELL/2)%CELL)+CELL)%CELL, oy=(((-(scrollY||0))%CELL)+CELL)%CELL, busy=false, x, y, gx, gy, d;
      if(tx>-500){ mx=mx<-500?tx:mx+(tx-mx)*.18; my=my<-500?ty:my+(ty-my)*.18; if(Math.abs(tx-mx)+Math.abs(ty-my)>.6) busy=true; } else { mx=my=-9999; }
      cx.clearRect(0,0,cw,ch); cx.strokeStyle="rgba(23,24,27,.05)"; cx.lineWidth=1; cx.beginPath();
      for(x=ox;x<=cw+1;x+=CELL){ cx.moveTo(Math.round(x)+.5,0); cx.lineTo(Math.round(x)+.5,ch); }
      for(y=oy;y<=ch+1;y+=CELL){ cx.moveTo(0,Math.round(y)+.5); cx.lineTo(cw,Math.round(y)+.5); }
      cx.stroke();
      if(mx>-500) for(gy=Math.floor((my-HOVR-oy)/CELL);gy<=Math.floor((my+HOVR-oy)/CELL);gy++) for(gx=Math.floor((mx-HOVR-ox)/CELL);gx<=Math.floor((mx+HOVR-ox)/CELL);gx++){
        d=Math.hypot(gx*CELL+ox+CELL/2-mx,gy*CELL+oy+CELL/2-my);
        if(d<HOVR){ var k=gx+","+gy, c=cells[k]||(cells[k]={gx:gx,gy:gy,v:0}); c.v=Math.max(c.v,1-d/HOVR); c.hot=true; }
      }
      for(var key in cells){ var ce=cells[key]; if(!ce.hot){ ce.v*=.955; busy=true; } ce.hot=false; if(ce.v<.02){ delete cells[key]; continue; } shade(ce.gx,ce.gy,ox,oy,ce.v*.09); }
      var now=performance.now(), LIFE=1300, BAND=50;
      ripples=ripples.filter(function(r){ return now-r.t<LIFE; });
      ripples.forEach(function(r){ busy=true; var age=now-r.t, rad=age*.3, fade=1-age/LIFE;
        for(var ry=Math.floor((r.y-rad-BAND-oy)/CELL);ry<=Math.floor((r.y+rad+BAND-oy)/CELL);ry++) for(var rx=Math.floor((r.x-rad-BAND-ox)/CELL);rx<=Math.floor((r.x+rad+BAND-ox)/CELL);rx++){
          var dd=Math.abs(Math.hypot(rx*CELL+ox+CELL/2-r.x,ry*CELL+oy+CELL/2-r.y)-rad); if(dd<BAND) shade(rx,ry,ox,oy,(1-dd/BAND)*fade*.16); } });
      if(busy) wake();
    }
    size(); addEventListener("resize",size); addEventListener("scroll",wake,{passive:true});
    if(fine && !reduce){
      addEventListener("pointermove",function(e){ tx=e.clientX; ty=e.clientY; wake(); },{passive:true});
      document.documentElement.addEventListener("mouseleave",function(){ tx=ty=-9999; wake(); });
      addEventListener("pointerdown",function(e){ ripples.push({x:e.clientX,y:e.clientY,t:performance.now()}); if(ripples.length>6) ripples.shift(); wake(); },{passive:true});
    }
  }

  function cursor(){
    if(!fine || reduce || mq("(forced-colors: active)")) return;
    var d=document.createElement("div"), r=document.createElement("div"); d.id="cur-dot"; r.id="cur-ring"; d.setAttribute("aria-hidden","true"); r.setAttribute("aria-hidden","true");
    document.body.appendChild(d); document.body.appendChild(r);
    var mx=0,my=0,rx=0,ry=0,raf=0,seen=false;
    var HOT="a,button,summary,label,[role=button],.pill,.chip,.book,canvas", TEXT="input:not([type=checkbox]):not([type=range]):not([type=radio]):not([type=file]),textarea,select";
    function put(el,x,y){ el.style.transform="translate3d("+x+"px,"+y+"px,0) translate(-50%,-50%)"; }
    function loop(){ raf=0; rx+=(mx-rx)*.22; ry+=(my-ry)*.22; put(r,rx,ry); if(Math.abs(mx-rx)+Math.abs(my-ry)>.2) raf=requestAnimationFrame(loop); }
    addEventListener("pointermove",function(e){ if(e.pointerType!=="mouse") return; mx=e.clientX; my=e.clientY;
      if(!seen){ seen=true; rx=mx; ry=my; document.documentElement.classList.add("e-cursor"); } /* the system cursor hides only once ours is really there */
      put(d,mx,my); if(!raf) raf=requestAnimationFrame(loop); },{passive:true});
    addEventListener("pointerdown",function(){ r.classList.add("down"); }); addEventListener("pointerup",function(){ r.classList.remove("down"); });
    document.addEventListener("mouseover",function(e){ var t=e.target; if(!t.closest) return; r.classList.toggle("hover",!!t.closest(HOT)); document.documentElement.classList.toggle("e-text",!!t.closest(TEXT)); });
    document.documentElement.addEventListener("mouseleave",function(){ d.style.opacity=r.style.opacity=0; }); document.documentElement.addEventListener("mouseenter",function(){ d.style.opacity=r.style.opacity=1; });
  }

  function start(){ grid(); cursor(); }
  if(document.readyState!=="loading") start(); else document.addEventListener("DOMContentLoaded",start);
})();
