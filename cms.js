/* Elevé — applies published CMS content to [data-cms] and [data-cms-img].
   content.js (sent by the server) carries what is live. A newer unpublished "Apply" made in the
   CMS on this same browser wins, so the studio can preview edits before publishing them. */
(function(){
  var live=window.__CMS_LIVE||{}, mine={};
  try{ mine=JSON.parse(localStorage.getItem("eleve_cms")||"{}")||{}; }catch(e){}
  var d=(+mine.__ts||0)>(+live.__ts||0)?mine:live;
  d.text=d.text||{}; d.img=d.img||{}; d.gallery=d.gallery||{};
  window.__CMS=d;
  /* only plain image addresses may enter a CSS url() */
  window.eleveImg=function(u){ return typeof u==="string" && /^(data:image\/(png|jpe?g|webp|gif|avif);base64,[A-Za-z0-9+\/=]+|(https:\/\/|\.{0,2}\/|[\w-]+\/)[^\s"'()<>\\;]+)$/.test(u) ? u : ""; };
  function apply(){
    document.querySelectorAll("[data-cms]").forEach(function(el){ var v=d.text[el.getAttribute("data-cms")]; if(typeof v==="string"&&v) el.textContent=v; });
    document.querySelectorAll("[data-cms-img]").forEach(function(el){ var u=window.eleveImg(d.img[el.getAttribute("data-cms-img")]); if(u) el.style.background="center/cover no-repeat url('"+u+"')"; });
  }
  if(document.readyState!=="loading") apply(); else document.addEventListener("DOMContentLoaded",apply);
})();
