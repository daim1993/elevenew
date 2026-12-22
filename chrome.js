/* Elevé — chrome.js: behaviour of the shared header (menu, scroll state), footer newsletter. */
(function(){
  "use strict";
  var base=/^https?:$/.test(location.protocol)?"":"http://localhost:4000";
  var here=(location.pathname.split("/").pop()||"index.html").replace(/\.html$/,"")||"index";
  var LINKS=[["index.html#services","Services","What we do"],["gallery.html","Gallery","Six projects"],["materials.html","Materials","The library"],["builder.html","Room builder","Draw your space"],["pricing.html","Pricing","Free and Pro"],["portal.html","Client portal","Sign in"]];

  function menu(hdr){
    var btn=hdr.querySelector(".hdr-menu"); if(!btn) return;
    var ov=document.createElement("div"); ov.id="siteMenu"; ov.className="site-menu"; ov.hidden=true; ov.setAttribute("role","dialog"); ov.setAttribute("aria-modal","true"); ov.setAttribute("aria-label","Menu");
    ov.innerHTML='<button class="hdr-menu is-close" type="button" aria-label="Close menu"><i></i><i></i></button><nav aria-label="All pages"><ol>'+
      LINKS.map(function(l,i){ return '<li style="--i:'+i+'"><a href="'+l[0]+'"'+(l[0]===here+".html"?' aria-current="page"':"")+'><span>'+l[1]+'</span><small>'+l[2]+'</small></a></li>'; }).join("")+
      '</ol></nav><div class="site-menu-foot"><a class="e-btn solid" href="book.html">Book a consultation</a><a class="e-link" href="mailto:creative@sentientbyelysian.com">creative@sentientbyelysian.com</a></div>';
    document.body.appendChild(ov);
    var closeBtn=ov.querySelector(".is-close");
    function open(){ ov.hidden=false; void ov.offsetWidth; ov.classList.add("on"); btn.setAttribute("aria-expanded","true"); document.documentElement.classList.add("menu-open"); closeBtn.focus(); }
    function close(refocus){ if(!ov.classList.contains("on")) return; ov.classList.remove("on"); btn.setAttribute("aria-expanded","false"); document.documentElement.classList.remove("menu-open"); setTimeout(function(){ ov.hidden=true; },280); if(refocus!==false) btn.focus(); }
    btn.setAttribute("aria-controls","siteMenu"); btn.setAttribute("aria-expanded","false");
    btn.addEventListener("click",open); closeBtn.addEventListener("click",close);
    ov.addEventListener("click",function(e){ if(e.target.closest("a")) close(false); });
    ov.addEventListener("keydown",function(e){
      if(e.key==="Escape"){ e.stopPropagation(); close(); return; }
      if(e.key!=="Tab") return; var f=ov.querySelectorAll("a,button"), a=f[0], z=f[f.length-1];
      if(e.shiftKey&&document.activeElement===a){ e.preventDefault(); z.focus(); } else if(!e.shiftKey&&document.activeElement===z){ e.preventDefault(); a.focus(); }
    });
    addEventListener("pageshow",function(e){ if(e.persisted) close(false); });
  }

  function newsletter(foot){
    if(foot.querySelector(".nl-form")) return;
    var f=document.createElement("form"); f.className="nl-form"; f.noValidate=false;
    f.innerHTML='<label for="nlEmail">Studio notes, a few times a year</label><div class="nl-row"><input id="nlEmail" name="email" type="email" required autocomplete="email" placeholder="you@email.com">'+
      '<input class="e-hp" name="website" type="text" tabindex="-1" autocomplete="off" aria-hidden="true"><button type="submit">Subscribe</button></div><p class="nl-msg" role="status" aria-live="polite"></p>';
    f.addEventListener("submit",function(e){ e.preventDefault(); var msg=f.querySelector(".nl-msg"), b=f.querySelector("button"); b.disabled=true; msg.textContent="";
      fetch(base+"/api/subscribe",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({email:f.email.value.trim(),website:f.website.value})})
        .then(function(r){ return r.json().then(function(j){ if(!r.ok) throw j; }); })
        .then(function(){ f.reset(); msg.textContent="You're on the list."; })
        .catch(function(x){ msg.textContent=(x&&x.error)||"We couldn't reach the server. Please try again."; })
        .then(function(){ b.disabled=false; }); });
    foot.querySelector(".ef-in").insertBefore(f,foot.querySelector(".ef-bottom"));
  }

  function build(){
    var hdr=document.querySelector(".site-hdr");
    if(hdr){ menu(hdr); hdr.querySelectorAll(".hdr-nav a").forEach(function(a){ if(a.getAttribute("href")===here+".html") a.setAttribute("aria-current","page"); });
      var on=function(){ hdr.classList.toggle("scrolled",scrollY>24); }; on(); addEventListener("scroll",on,{passive:true}); }
    var foot=document.querySelector(".e-footer"); if(foot && !foot.hasAttribute("data-no-news")) newsletter(foot);
  }
  if(document.readyState!=="loading") build(); else document.addEventListener("DOMContentLoaded",build);
})();
