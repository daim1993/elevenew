/* Elevé — home page behaviour: hero slideshow, project grid, voices, contact form, playground loader. */
(function(){
  "use strict";
  var $=function(id){ return document.getElementById(id); };
  var reduce=matchMedia("(prefers-reduced-motion: reduce)").matches;
  var base=/^https?:$/.test(location.protocol)?"":"http://localhost:4000";
  var P=window.eleveProjects(), shown=P.filter(function(p){ return p.imgs[0]; });
  function el(tag,cls,text){ var e=document.createElement(tag); if(cls) e.className=cls; if(text!=null) e.textContent=text; return e; }
  function img(src,alt,lazy){ var i=el("img"); i.alt=alt||""; i.width=1120; i.height=840; if(lazy) i.loading="lazy"; i.decoding="async"; i.src=src; return i; }
  var link=function(p){ return "gallery.html#"+p.slug; };

  /* ---- hero slideshow: first image is in the HTML, the rest load only when needed ---- */
  (function(){
    var frames=$("heroFrames"), cap=$("heroCap"), bars=$("heroBars"), pause=$("heroPause"), stage=$("heroStage"), DUR=6500;
    if(!shown.length) return;
    var pics=[], i=0, timer=0, paused=reduce, hold=false;
    var first=frames.querySelector("img"); if(first.getAttribute("src")!==shown[0].imgs[0]) first.src=shown[0].imgs[0]; first.alt=shown[0].name; pics[0]=first;
    function get(k){ if(!pics[k]){ pics[k]=img(shown[k].imgs[0],shown[k].name); frames.appendChild(pics[k]); } return pics[k]; }
    shown.forEach(function(p,k){ var b=el("button"); b.type="button"; b.setAttribute("aria-label","Show "+p.name); b.appendChild(el("i")); b.addEventListener("click",function(){ go(k); }); bars.appendChild(b); });
    function label(){ cap.href=link(shown[i]); cap.querySelector(".n").textContent=shown[i].name; cap.querySelector(".l").textContent=shown[i].loc;
      Array.prototype.forEach.call(bars.children,function(b,k){ b.className=k===i?"on":(k<i?"done":""); b.setAttribute("aria-current",k===i?"true":"false"); }); }
    function go(k){ var next=get(k), show=function(){ pics.forEach(function(p){ if(p) p.classList.toggle("on",p===next); }); i=k; label(); play(); };
      clearTimeout(timer); if(next.complete) show(); else { next.onload=show; next.onerror=function(){ if(k!==(k+1)%shown.length) go((k+1)%shown.length); }; } }
    function play(){ clearTimeout(timer); stage.classList.toggle("paused",paused||hold); if(paused||hold||shown.length<2) return; get((i+1)%shown.length); timer=setTimeout(function(){ go((i+1)%shown.length); },DUR); }
    function setPause(v){ paused=v; pause.classList.toggle("is-paused",v); pause.setAttribute("aria-label",v?"Play slideshow":"Pause slideshow"); label(); play(); }
    pause.addEventListener("click",function(){ setPause(!paused); });
    stage.addEventListener("focusin",function(){ hold=true; play(); }); stage.addEventListener("focusout",function(){ hold=false; label(); play(); });
    document.addEventListener("visibilitychange",function(){ hold=document.hidden; play(); });
    setPause(paused);
  })();

  /* ---- project grid + the featured project (the newest one in the list) ---- */
  (function(){
    var grid=$("projGrid"), feat=P[P.length-1], rest=P.slice(0,-1).slice(0,5);
    rest.forEach(function(p,k){
      var a=el("a","work"); a.href=link(p); a.setAttribute("data-reveal",""); a.style.setProperty("--d",(k%3*.08)+"s");
      var f=el("div","work-img"); if(p.imgs[0]) f.appendChild(img(p.imgs[0],"",true)); if(p.imgs[1]){ var h=img(p.imgs[1],"",true); h.className="alt"; f.appendChild(h); }
      var c=el("div","work-cap"); c.appendChild(el("h3","",p.name)); c.appendChild(el("p","",p.loc)); a.appendChild(f); a.appendChild(c); grid.appendChild(a);
    });
    if(!feat){ $("featured").remove(); $("portfolio").remove(); return; }
    $("featTitle").textContent=feat.name; $("featLoc").textContent=feat.loc; $("featDesc").textContent=feat.desc; $("featCard").href=link(feat); if(feat.imgs[0]) $("featImg").src=feat.imgs[0]; $("featImg").alt=feat.name;
  })();

  /* ---- client voices: the reader sets the pace ---- */
  (function(){
    var Q=[["Elevé didn't decorate our home — they understood how we wanted to feel in it. Every room breathes.","Anais R.","Penthouse owner, Lisbon"],
      ["The facade they designed completely redefined our building's presence on the street. Bold, but timeless.","Marcus T.","Developer, Rotterdam"],
      ["Working with the studio felt effortless. They balanced light, material and budget without a single compromise.","Priya N.","Retail founder, Singapore"],
      ["Our office finally feels like us. People linger, conversations happen — the space does the work now.","Daniel K.","Studio director, Berlin"],
      ["They turned an awkward rooftop into the part of the house we never want to leave. Pure calm.","Sofia M.","Homeowner, Barcelona"],
      ["Every detail was considered, nothing was loud. That restraint is exactly what made it feel luxurious.","Hannah L.","Gallery owner, Copenhagen"]];
    var i=0, box=$("quoteBox");
    function set(){ $("qText").textContent=Q[i][0]; $("qName").textContent=Q[i][1]; $("qRole").textContent=Q[i][2]; $("qNum").textContent=(i+1)+" / "+Q.length; }
    function go(d){ i=(i+d+Q.length)%Q.length; $("qText").setAttribute("aria-live","polite"); if(reduce) return set(); box.classList.add("swap"); setTimeout(function(){ set(); box.classList.remove("swap"); },220); }
    $("qPrev").addEventListener("click",function(){ go(-1); }); $("qNext").addEventListener("click",function(){ go(1); });
    var x0=null; box.addEventListener("touchstart",function(e){ x0=e.touches[0].clientX; },{passive:true}); box.addEventListener("touchend",function(e){ var d=e.changedTouches[0].clientX-x0; if(Math.abs(d)>50) go(d<0?1:-1); },{passive:true});
    set();
  })();

  /* ---- contact details stay clickable after a CMS edit ---- */
  var T=(window.__CMS&&window.__CMS.text)||{}; if(T.c_email&&/^\S+@\S+$/.test(T.c_email)) $("cMail").href="mailto:"+T.c_email; if(T.c_phone) $("cTel").href="tel:"+T.c_phone.replace(/[^\d+]/g,"");

  /* ---- contact form: says "sent" only once the server has really stored it ---- */
  $("contactForm").addEventListener("submit",function(e){ e.preventDefault();
    var f=e.target, b=$("submitBtn"), st=$("cStatus"), name=f.elements.name.value.trim(); if(b.disabled) return;
    b.disabled=true; b.textContent="Sending…"; st.className=""; st.textContent="";
    fetch(base+"/api/contact",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({name:name,email:f.elements.email.value.trim(),message:f.elements.message.value.trim(),website:f.elements.website.value})})
      .then(function(r){ return r.json().then(function(j){ if(!r.ok) throw j; }); })
      .then(function(){ f.reset(); st.textContent="Thank you, "+name+". Your message is with the studio and we'll reply by email."; })
      .catch(function(x){ st.className="bad"; st.textContent=(x&&x.error)||"Your message wasn't sent because we couldn't reach the server. Your text is still here — try again, or email us."; })
      .then(function(){ b.disabled=false; b.textContent="Send message"; });
  });

  /* ---- playground: about 2 MB of 3D, fetched only when the visitor gets near it ---- */
  var wrap=$("cubeWrap"), io=new IntersectionObserver(function(es){ if(!es[0].isIntersecting) return; io.disconnect();
    import("./playground.js").catch(function(){ $("cubeLoad").textContent="The 3D blocks need a browser with WebGL. The room builder works without it."; }); },{rootMargin:"500px"}); io.observe(wrap);
})();
