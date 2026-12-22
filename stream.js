/* Elevé — stream.js: live updates that survive sleep, restarts and lost connections.
   Each connection asks for a fresh one-minute ticket, so the session token never appears in a URL. */
window.eleveStream=function(base,path,getToken,onMessage){
  var es=null, timer=0, wait=1500, dead=false;
  function again(){ if(dead) return; clearTimeout(timer); timer=setTimeout(open,wait); wait=Math.min(60000,wait*2); }
  function open(){ var t=getToken(); if(dead||!t||!window.EventSource) return;
    fetch(base+"/api/stream-ticket",{method:"POST",headers:{Authorization:"Bearer "+t}})
      .then(function(r){ if(r.status===401||r.status===403){ dead=true; throw 0; } if(!r.ok) throw 0; return r.json(); })
      .then(function(j){ if(dead) return; es=new EventSource(base+path+"?t="+encodeURIComponent(j.ticket)); es.onopen=function(){ wait=1500; }; es.onmessage=onMessage; es.onerror=function(){ es.close(); again(); }; })
      .catch(again); }
  open();
  return { close:function(){ dead=true; clearTimeout(timer); if(es) es.close(); } };
};
