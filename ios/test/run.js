const { boot } = require("./ios-test.js");
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const KEY_GUESS = null;
(async()=>{
  const res=[]; const ok=(n,c,extra)=>{res.push([c?"PASS":"FAIL",n,extra||""]);};
  // T1 iOS fresh start
  let fsStore={}, log=[];
  let {dom, errs} = await boot("ios", fsStore, {}, log);
  let w=dom.window;
  ok("T1 yk-ios class", w.document.documentElement.classList.contains("yk-ios"));
  ok("T1 YK_IOS.isIOS", w.YK_IOS && w.YK_IOS.isIOS===true);
  const navSim=w.document.querySelector(".nav button[data-tab='sim']");
  ok("T1 sim nav hidden", w.getComputedStyle(navSim).display==="none");
  ok("T1 analysis nav hidden", w.getComputedStyle(w.document.querySelector(".nav button[data-tab='analysis']")).display==="none");
  ok("T1 today nav visible", w.getComputedStyle(w.document.querySelector(".nav button[data-tab='today']")).display!=="none");
  ok("T1 notify desc ios", w.document.querySelector("[data-i18n='appNotifyDesc']").textContent.includes("closed"), w.document.querySelector("[data-i18n='appNotifyDesc']").textContent);
  // find storage key
  const keys=Object.keys(w.localStorage); const KEY="yakhyo_log_v1";
  // add a med with schedule + an event via db then save
  w.eval(`db.meds.push({id:"m1",name:"퍼킨",dose:100,sched:["08:00","13:30"]}); db.events.push({id:"e1",type:"med",ts:Date.now(),name:"퍼킨",dose:100}); db.settings.notify=true; save();`);
  await sleep(800);
  const mk=Object.keys(fsStore).find(k=>k.includes("yakhyo-db.json"));
  ok("T1 mirror written to LIBRARY_NO_CLOUD", mk==="LIBRARY_NO_CLOUD/yakhyo-db.json", mk);
  const mirror=mk? JSON.parse(fsStore[mk]):null;
  ok("T1 mirror has event", mirror && mirror.events.length===1);
  const sched=log.filter(x=>x[0]==="schedule").pop();
  ok("T1 daily reminders scheduled", sched && sched[1].length===2 && sched[1][0].sch.on && sched[1][0].sch.on.hour===8 && sched[1][1].sch.on.minute===30, JSON.stringify(sched&&sched[1]));
  // fireAlarm on iOS should NOT schedule immediate
  const before=log.filter(x=>x[0]==="schedule").length;
  w.eval(`fireAlarm(db.meds[0],"08:00")`); await sleep(100);
  ok("T1 fireAlarm no immediate notif on iOS", log.filter(x=>x[0]==="schedule").length===before);
  // export via share
  w.document.getElementById("exportBtn").click(); await sleep(400);
  const sh=log.find(x=>x[0]==="share");
  ok("T1 export goes to share sheet", sh && sh[1].files && sh[1].files[0].startsWith("file:///CACHE/"), JSON.stringify(sh&&sh[1]));
  // PHS therapeutic window hidden
  ok("T1 phsGatherTherapeuticWindow null", w.eval(`phsGatherTherapeuticWindow({startDate:"2026-12-01",endDate:"2026-12-02"})`)===null);
  // reschedule not repeated when nothing changed
  const nSched=log.filter(x=>x[0]==="schedule").length; w.eval("save()"); await sleep(100);
  ok("T1 no duplicate reschedule", log.filter(x=>x[0]==="schedule").length===nSched);
  ok("T1 errors", errs.length===0, errs.slice(0,3).join(" | "));
  const savedLS={[KEY]: w.localStorage.getItem(KEY)};
  w.close();

  // T2 eviction: localStorage empty, mirror present → restore
  log=[]; ({dom, errs} = await boot("ios", fsStore, {}, log)); w=dom.window; await sleep(500);
  ok("T2 restored events", w.eval("db.events.length")===1 && w.eval("db.meds.length")===1);
  ok("T2 localStorage refilled", !!w.localStorage.getItem(KEY) && JSON.parse(w.localStorage.getItem(KEY)).events.length===1);
  ok("T2 mirror not overwritten by empty", JSON.parse(fsStore["LIBRARY_NO_CLOUD/yakhyo-db.json"]).events.length===1);
  ok("T2 reminders re-scheduled", log.some(x=>x[0]==="schedule"));
  ok("T2 errors", errs.length===0, errs.slice(0,3).join(" | "));
  // T3 reset clears mirror
  w.confirm=()=>true; w.document.getElementById("resetBtn").click(); await sleep(600);
  ok("T3 mirror deleted on reset", !("LIBRARY_NO_CLOUD/yakhyo-db.json" in fsStore) || JSON.parse(fsStore["LIBRARY_NO_CLOUD/yakhyo-db.json"]).events.length===0, Object.keys(fsStore).join(","));
  w.close();
  log=[]; ({dom, errs} = await boot("ios", fsStore, {}, log)); w=dom.window; await sleep(500);
  ok("T3 no resurrection after reset", w.eval("db.events.length")===0);
  w.close();

  // T4 Android: nothing iOS-specific
  let fsA={}, logA=[];
  ({dom, errs} = await boot("android", fsA, {}, logA)); w=dom.window;
  ok("T4 android no yk-ios", !w.document.documentElement.classList.contains("yk-ios"));
  ok("T4 android sim visible", w.getComputedStyle(w.document.querySelector(".nav button[data-tab='sim']")).display!=="none");
  w.eval(`db.events.push({id:"e1",type:"med",ts:Date.now(),name:"퍼킨",dose:100}); db.meds.push({id:"m1",name:"퍼킨",dose:100,sched:["08:00"]}); db.settings.notify=true; save();`); await sleep(600);
  ok("T4 android no mirror", Object.keys(fsA).length===0);
  w.eval(`fireAlarm(db.meds[0],"08:00")`); await sleep(100);
  ok("T4 android immediate notif still sent", logA.some(x=>x[0]==="schedule" && x[1][0].sch && x[1][0].sch.at));
  ok("T4 android notify desc unchanged", w.document.querySelector("[data-i18n='appNotifyDesc']").textContent.includes("while the app is open"));
  w.close();
  // T5 web (no Capacitor plugins)
  ({dom, errs} = await boot("web", {}, {}, [])); w=dom.window;
  ok("T5 web YK_IOS false", w.YK_IOS && w.YK_IOS.isIOS===false);
  ok("T5 web errors", errs.length===0, errs.slice(0,3).join(" | "));
  w.close();
  res.forEach(r=>console.log(r.join("  ")));
  console.log(res.filter(r=>r[0]==="FAIL").length+" failed / "+res.length);
  process.exit(0);
})().catch(e=>{console.error(e);process.exit(1)});
