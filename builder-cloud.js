/* Elevé builder — autosave/recovery + cloud projects (save, list, share).
   Requires the backend (server/). Falls back to local autosave when offline. */
(function(){
  var base=(location.protocol==="http:"||location.protocol==="https:")?"":"http://localhost:4000";
  var AK="eleve_builder_autosave", PK="eleve_builder_pid", TK="eleve_token";
  function B(){ return window.__BUILDER; }
  function toast(msg,ms){ var t=document.createElement("div"); t.textContent=msg; t.setAttribute("role","status"); t.style.cssText="position:fixed;left:50%;bottom:20px;transform:translateX(-50%);z-index:1600;background:#17181b;color:#fff;font:500 .8rem Inter,system-ui,sans-serif;padding:.7rem 1rem;letter-spacing:.03em"; document.body.appendChild(t); setTimeout(function(){t.remove();}, ms||2200); }
  function api(path,method,body,tok){ return fetch(base+"/api"+path,{method:method||"GET",headers:Object.assign({"Content-Type":"application/json"},tok?{Authorization:"Bearer "+tok}:{}),body:body?JSON.stringify(body):undefined}); }
  /* one place for replies: an expired session signs out and asks again, everything else carries its real message */
  function reply(r,again){ if(r.status===401){ try{localStorage.removeItem(TK);}catch(e){} toast("Please sign in again"); again(); throw {handled:true}; }
    return r.json().catch(function(){ return {}; }).then(function(j){ if(!r.ok) throw Object.assign({status:r.status},j); return j; }); }
  function fail(title,msg){ return function(e){ if(e&&e.handled) return; eleveUI.alert((e&&e.error)||msg||"We couldn't reach the server. Your work is still saved in this browser.",{title:title}); }; }
  function token(){ try{return localStorage.getItem(TK);}catch(e){return null;} }

  /* autosave + crash recovery (works offline) */
  /* `pristine` is the untouched starter plan: it is never written, so opening the page can't wipe earlier work.
     While viewing somebody's share link nothing is autosaved and the link to your own cloud project is let go,
     so "Cloud save" makes a new project instead of overwriting yours. */
  var last="", pristine=null, viewing=false;
  function autosave(){ if(!B()||viewing||pristine===null)return; try{ var snap=JSON.stringify(B().serialize()); if(snap!==last&&(last||snap!==pristine)){ last=snap; localStorage.setItem(AK, JSON.stringify({t:Date.now(),data:snap})); } }catch(e){} }
  setInterval(autosave, 4000);
  window.addEventListener("beforeunload", autosave);
  function offerRecovery(){
    var raw; try{ raw=localStorage.getItem(AK); }catch(e){}
    var again=null; try{ again=sessionStorage.getItem("eleve_builder_session"); sessionStorage.setItem("eleve_builder_session","1"); }catch(e){}
    if(!raw) return;
    var rec; try{ rec=JSON.parse(raw); }catch(e){ return; } if(!rec||!rec.data||rec.data===pristine) return;
    if(again){ try{ if(B().load(JSON.parse(rec.data))){ last=rec.data; toast("Picked up where you left off"); } }catch(e){} return; } /* same tab, page refreshed: just carry on */
    var bar=document.createElement("div");
    bar.style.cssText="position:fixed;left:50%;top:74px;transform:translateX(-50%);z-index:1600;background:rgba(246,247,249,.98);border:1px solid #17181b;padding:.7rem .9rem;display:flex;gap:.7rem;align-items:center;font:500 .8rem Inter,system-ui,sans-serif;color:#17181b";
    bar.innerHTML='<span>Recover unsaved work from '+new Date(rec.t).toLocaleString()+'?</span>';
    function mk(t,solid){var b=document.createElement("button");b.textContent=t;b.style.cssText="font:inherit;font-size:.82rem;text-transform:uppercase;letter-spacing:.06em;padding:.45rem .7rem;border:1px solid #17181b;cursor:pointer;background:"+(solid?"#17181b":"transparent")+";color:"+(solid?"#fff":"#17181b");return b;}
    var yes=mk("Restore",true), no=mk("Dismiss",false);
    yes.addEventListener("click",function(){ try{ if(B().load(JSON.parse(rec.data))){ last=rec.data; toast("Your work is back"); } }catch(e){} bar.remove(); });
    no.addEventListener("click",function(){ bar.remove(); });
    bar.appendChild(yes); bar.appendChild(no); document.body.appendChild(bar);
  }

  /* auth (sign-in only — accounts are issued by the studio) — branded dialogs */
  function ensureAuth(cb){
    var t=token(); if(t) return cb(t);
    eleveUI.prompt("Email — the account the studio set up for you.",{title:"Cloud account",type:"email",placeholder:"you@email.com",ok:"Continue"}).then(function(email){
      if(!email) return;
      eleveUI.prompt("Password — use the sign-in details from the studio.",{title:"Cloud account",type:"password",ok:"Sign in"}).then(function(pw){
        if(!pw) return;
        fetch(base+"/api/auth/login",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({email:email,password:pw})})
          .then(function(r){ return r.json().then(function(j){ if(!r.ok) throw j; return j; }); })
          .then(function(j){ localStorage.setItem(TK,j.token); toast("Signed in"); cb(j.token); })
          .catch(function(e){ eleveUI.alert((e&&e.error==="Invalid credentials")?"Unknown email or wrong password — cloud accounts are set up by the studio.":((e&&e.error)||"Sign-in failed. We couldn't reach the server."),{title:"Cloud account"}); });
      });
    });
  }

  function pidGet(){ try{ return viewing?null:localStorage.getItem(PK); }catch(e){ return null; } }
  function pidSet(v){ try{ if(v) localStorage.setItem(PK,v); else localStorage.removeItem(PK); }catch(e){} }
  function cloudSave(){ ensureAuth(function(tok){ var data=B().serialize(), pid=pidGet();
    if(pid){ api("/projects/"+pid,"PUT",{data:data},tok).then(function(r){ if(r.status===404){ pidSet(null); cloudSave(); throw {handled:true}; } return reply(r,cloudSave); }).then(function(){ toast("Saved to the cloud, with a new version"); }).catch(fail("Cloud save")); return; }
    eleveUI.prompt("Name this project",{title:"Cloud save",value:"Elevé plan",ok:"Save"}).then(function(nm){
      if(nm===null) return; nm=(nm||"").trim()||"Elevé plan";
      api("/projects","POST",{name:nm,data:data},tok).then(function(r){ return reply(r,cloudSave); }).then(function(j){ if(viewing){ viewing=false; var n=document.querySelector(".share-note"); if(n) n.remove(); history.replaceState(null,"","builder.html"); } pidSet(j.id); toast("Saved to the cloud"); }).catch(fail("Cloud save"));
    });
  }); }
  function myProjects(){ ensureAuth(function(tok){ api("/projects","GET",null,tok).then(function(r){ return reply(r,myProjects); }).then(function(j){ var list=j.projects||[];
    if(!list.length){ eleveUI.alert("You have no cloud projects yet. Use Cloud save to make the first one.",{title:"Projects"}); return; }
    var items=list.map(function(p){ return p.name+", "+new Date(p.updatedAt).toLocaleDateString(); });
    return eleveUI.choose("Pick a project to open.",items,{title:"Your projects"}).then(function(idx){
      if(idx==null||!list[idx]) return; var id=list[idx].id;
      return api("/projects/"+id,"GET",null,tok).then(function(r){ return reply(r,myProjects); }).then(function(pj){ if(!B().load(pj.project.data)) throw {error:"This project couldn't be read."}; viewing=false; pidSet(id); toast("Opened "+pj.project.name); });
    }); }).catch(fail("Projects")); }); }
  function shareProj(){ ensureAuth(function(tok){ var pid=pidGet(); if(!pid){ eleveUI.alert("Save the plan to the cloud first, then you can share it.",{title:"Share link"}); return; }
    /* share what is on the sheet now, not the version from the last save */
    api("/projects/"+pid,"PUT",{data:B().serialize()},tok).then(function(r){ return reply(r,shareProj); }).then(function(){ return api("/projects/"+pid+"/share","POST",null,tok); }).then(function(r){ return reply(r,shareProj); }).then(function(j){
      var url=location.origin+"/builder.html?share="+j.shareId, done=function(ok){ eleveUI.prompt(ok?"Anyone with this link can view the plan. It's on your clipboard.":"Anyone with this link can view the plan.",{title:"Share link",value:url,readonly:true,ok:"Done",cancel:"Stop sharing"}).then(function(v){ if(v===null) api("/projects/"+pid+"/share","DELETE",null,tok).then(function(r){ if(r.ok) toast("The link no longer works"); }); }); };
      if(navigator.clipboard) navigator.clipboard.writeText(url).then(function(){ done(true); },function(){ done(false); }); else done(false);
    }).catch(fail("Share link")); }); }

  function onboard(){
    var ov=document.createElement("div");
    ov.style.cssText="position:fixed;inset:0;z-index:1700;background:rgba(20,21,24,.55);display:flex;align-items:center;justify-content:center;padding:1rem";
    var box=document.createElement("div");
    box.style.cssText="max-width:440px;background:#f6f7f9;border:1px solid #17181b;padding:1.8rem;font:400 .9rem Inter,system-ui,sans-serif;color:#17181b;box-shadow:10px 10px 0 rgba(23,24,27,.12)";
    box.innerHTML="<p style=\"font-family:'Playfair Display',serif;font-size:1.4rem;margin:0 0 .2rem\">Welcome to the room builder</p>"+
      "<p style=\"color:#5c6068;margin:0 0 1rem;font-size:.85rem\">A 60-second orientation:</p>"+
      "<ul style=\"margin:0 0 1.2rem;padding-left:1.1rem;line-height:1.7;font-size:.86rem\">"+
      "<li><b>Draw a room</b> - press <b>R</b> and drag on the sheet.</li>"+
      "<li><b>Add furniture</b> - pick a category, click an item; drag to place, <b>R</b> to rotate.</li>"+
      "<li><b>Door / Window / Opening</b> - press D / W, then click a wall.</li>"+
      "<li><b>See it in 3D</b> - the 3D view button; right-drag moves the light.</li>"+
      "<li><b>Save</b> - Cloud save keeps versions; work also autosaves locally.</li>"+
      "<li><b>Export</b> - PDF spec, DXF (CAD) or OBJ (3D).</li></ul>"+
      "<button id=\"obGo\" style=\"font:inherit;font-size:.82rem;letter-spacing:.1em;text-transform:uppercase;padding:.7rem 1.1rem;border:1px solid #17181b;background:#17181b;color:#fff;cursor:pointer\">Start designing</button>";
    ov.appendChild(box); document.body.appendChild(ov);
    function done(){ try{localStorage.setItem("eleve_onboarded","1");}catch(e){} ov.remove(); }
    box.querySelector("#obGo").addEventListener("click",done);
    ov.addEventListener("click",function(e){ if(e.target===ov) done(); });
  }
  function wire(){
    var s=document.getElementById("cloudSave"), m=document.getElementById("myProjects"), sh=document.getElementById("shareProj");
    if(s)s.addEventListener("click",cloudSave); if(m)m.addEventListener("click",myProjects); if(sh)sh.addEventListener("click",shareProj);
    try{ pristine=JSON.stringify(B().serialize()); }catch(e){ pristine=""; }
    var hb=document.createElement("button"); hb.type="button"; hb.className="btn btn-soft"; hb.textContent="Show me how it works"; hb.style.width="100%";
    hb.addEventListener("click",function(){ onboard(); });
    var pt=document.querySelector(".panel .ptitle"); if(pt){ pt.insertAdjacentElement("afterend",hb); hb.style.margin=".5rem 0 1.3rem"; }
    var q=null; try{ q=new URLSearchParams(location.search).get("share"); }catch(e){}
    if(q){ viewing=true; api("/shared/"+encodeURIComponent(q),"GET").then(function(r){return r.ok?r.json():null;}).then(function(j){ if(j&&j.data&&B()&&B().load(j.data)){ viewing=true; var n=document.createElement("p"); n.className="share-note"; n.setAttribute("role","status"); n.textContent="You're viewing “"+(j.name||"a shared plan")+"”. Change anything you like: the original stays as it is, and Cloud save makes your own copy."; var st=document.querySelector(".stage"); st.insertBefore(n,st.firstChild); } else throw 0; }).catch(function(){ eleveUI.alert("This share link no longer works. Ask the person who sent it for a new one.",{title:"Shared plan"}); }); }
    else { var seen=null; try{seen=localStorage.getItem("eleve_onboarded");}catch(e){} if(!seen) setTimeout(onboard,600); offerRecovery(); }
  }
  if(document.readyState!=="loading") wire(); else document.addEventListener("DOMContentLoaded",wire);
})();
