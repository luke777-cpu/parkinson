// jsdom test for iOS-only paths in www/index.html + www/ios-native.js
const { JSDOM, VirtualConsole } = require("jsdom");
const path = require("path");
const fs = require("fs");
const WWW = process.argv[2];

function makeCap(platform, fsStore, log){
  return function(win){
    const Filesystem = {
      writeFile: async ({path:p, data, directory}) => { fsStore[directory+"/"+p] = data; log.push(["write", directory, p, data.length]); return { uri: "file:///"+directory+"/"+p }; },
      readFile: async ({path:p, directory}) => { const k=directory+"/"+p; if(!(k in fsStore)) throw new Error("not found"); return { data: fsStore[k] }; },
      deleteFile: async ({path:p, directory}) => { delete fsStore[directory+"/"+p]; log.push(["delete", directory, p]); },
    };
    const pending = [];
    const LocalNotifications = {
      checkPermissions: async()=>({display:"granted"}), requestPermissions: async()=>({display:"granted"}),
      createChannel: async()=>{ throw new Error("not implemented on ios"); },
      schedule: async ({notifications}) => { notifications.forEach(n=>pending.push(n)); log.push(["schedule", notifications.map(n=>({id:n.id, sch:n.schedule, extra:n.extra}))]); },
      getPending: async()=>({notifications: pending.slice()}),
      cancel: async ({notifications}) => { const ids=new Set(notifications.map(n=>n.id)); for(let i=pending.length-1;i>=0;i--) if(ids.has(pending[i].id)) pending.splice(i,1); log.push(["cancel", notifications.length]); },
      addListener: ()=>{},
      _pending: pending,
    };
    const Share = { share: async (o) => { log.push(["share", o]); return {}; } };
    win.Capacitor = { getPlatform: ()=>platform, Plugins: platform==="web"? {} : { Filesystem, LocalNotifications, Share } };
  };
}

async function boot(platform, fsStore, lsStore, log){
  const html = fs.readFileSync(path.join(WWW,"index.html"),"utf8");
  const vc = new VirtualConsole();
  const errs = [];
  vc.on("jsdomError", e => errs.push(String(e.message||e)));
  const dom = new JSDOM(html, { url: "http://localhost:8765/index.html", runScripts: "dangerously", resources: "usable", pretendToBeVisual: true, virtualConsole: vc,
    beforeParse(win){
      for(const [k,v] of Object.entries(lsStore)) win.localStorage.setItem(k,v);
      makeCap(platform, fsStore, log)(win);
      win.matchMedia = win.matchMedia || (()=>({matches:false, addListener(){}, removeListener(){}, addEventListener(){}}));
      win.HTMLCanvasElement.prototype.getContext = ()=>null;
      win.scrollTo = ()=>{};
      win.fetch = async ()=>({ ok:false, json: async()=>({}) });
    }
  });
  await new Promise(r=>dom.window.addEventListener("load", r));
  await new Promise(r=>setTimeout(r,300));
  return { dom, errs };
}
module.exports = { boot };
