/* Elevé — the built-in projects. One list, read by the home page, the gallery and the CMS,
   so names, order and images can never drift apart. eleveProjects() returns it with every
   edit published from the CMS applied (renames, new photos, hidden and added projects). */
(function(){
  var P=function(slug,name,loc,tag,desc,chips,views){ return {slug:slug,name:name,loc:loc,tag:tag,desc:desc,chips:chips,views:views,imgs:[1,2,3].map(function(n){ return "assets/projects/"+slug.split("-")[0]+"-"+n+".jpg"; })}; };
  window.__PROJECTS=[
    P("aurora-penthouse","Aurora Penthouse","Residential · Lisbon","Interior","A top-floor residence reworked around morning light — pale oak, brushed stone and a lounge that opens fully to the terrace.",["Residential","Lighting","Joinery"],["Living","Kitchen","Terrace"]),
    P("meridian-facade","Meridian Facade","Commercial · Rotterdam","Exterior","A rhythmic glass-and-fin facade that redefines a 1970s office block, tuned for shade, reflection and a quiet civic presence.",["Facade","Daylight","Civic"],["Street","Fins","Dusk"]),
    P("lumen-retail","Lumen Retail","Flagship · Singapore","Interior","A flagship store as a lantern — layered translucency, hidden coves and a central stair that doubles as a stage.",["Retail","Lighting","Stair"],["Atrium","Stair","Display"]),
    P("skyline-terrace","Skyline Terrace","Rooftop · Barcelona","Exterior","A rooftop garden room with pergola shade, planted thresholds and a long stone bench that follows the city horizon.",["Rooftop","Landscape","Pergola"],["Pergola","Bench","Evening"]),
    P("atelier-office","Atelier Office","Workplace · Berlin","Interior","A studio workplace built on calm — felt acoustics, warm timber desks and a library wall that anchors the social core.",["Workplace","Acoustics","Library"],["Open plan","Library","Meeting"]),
    P("verde-courtyard","Verde Courtyard","Landscape · Seville","Exterior","A forgotten patio returned to the house — lime-washed arches, two trees for shade and a long basin that cools the air.",["Courtyard","Planting","Water"],["Arcade","Basin","Night"])
  ];
  var slugify=function(s){ return String(s).toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g,"").replace(/[^a-z0-9]+/g,"-").replace(/^-|-$/g,"")||"project"; };
  window.eleveProjects=function(){
    var C=window.__CMS||{}, G=C.gallery||{}, del=C.galleryDel||[], photos=function(o){ return (o.imgs&&o.imgs.length)?o.imgs.slice():(o.img?[o.img]:null); };
    var out=window.__PROJECTS.map(function(p,i){ var o=G[i]||{}, q={}; for(var k in p) q[k]=p[k]; if(o.name)q.name=o.name; if(o.loc)q.loc=o.loc; if(o.desc)q.desc=o.desc; var ph=photos(o); if(ph){ q.imgs=ph; q.views=[]; } return q; }).filter(function(p,i){ return del.indexOf(i)<0; });
    (C.galleryAdd||[]).forEach(function(o,i){ out.push({slug:slugify(o.name)+"-"+(i+1),name:o.name||"Untitled",loc:o.loc||"",tag:"Project",desc:o.desc||"",chips:[],views:[],imgs:photos(o)||[]}); });
    return out;
  };
})();
