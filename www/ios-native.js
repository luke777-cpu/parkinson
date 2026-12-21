/* 약효일지 iOS(Capacitor) 전용 보조 모듈 — 2026-12-21
   안드로이드·웹(PWA)에서는 isIOS가 false라서 아래 기능이 전부 꺼진 채로 그냥 지나간다.

   하는 일
   1) 기록 이중 저장: iOS는 저장 공간이 부족하면 웹뷰의 localStorage를 지울 수 있다
      (Capacitor 공식 문서 "Storage" 안내). 그래서 save() 때마다 같은 JSON을
      앱 Library 폴더 파일에도 써 두고, 시작할 때 localStorage가 비어 있으면 파일에서 되살린다.
      - 앱이 직접 iCloud로 올리지 않는다(앱스토어 가이드라인 5.1.3(ii)).
      - 되살리기 확인이 끝나기 전에는 파일을 덮어쓰지 않는다(빈 기록으로 덮는 사고 방지).
      - 기록이 있던 파일을 빈 기록으로 덮는 건 "초기화" 때만 허용한다.
   2) 파일 내보내기(백업 JSON·PDF): 아이폰은 다운로드 폴더가 없어서 공유 시트로 넘긴다.
   3) 약 알림 예약: 앱이 닫혀 있어도 울리도록 복용 시각마다 매일 반복 알림을 미리 예약한다.
   4) 앱스토어 1차판 정리: 시뮬·분석 탭과 PHS 보고서의 후보안 비교를 숨긴다
      (가이드라인 1.4.2 "약 용량 계산기" 위험 회피). 기능 코드는 그대로 두고 화면만 막는다. */
(function(){
  "use strict";
  var C = window.Capacitor;
  var isIOS = false;
  try{ isIOS = !!(C && typeof C.getPlatform === "function" && C.getPlatform() === "ios"); }catch(e){}

  function plugin(name){
    try{ return (C && C.Plugins && C.Plugins[name]) || null; }catch(e){ return null; }
  }
  var DIR = "LIBRARY_NO_CLOUD";  /* 앱 전용 폴더, iCloud 백업 제외(5.1.3) */
  var MIRROR = "yakhyo-db.json";
  var EXPORT_DIR = "CACHE";       /* 공유용 임시 파일 */

  /* ---------- 1) 기록 이중 저장 ---------- */
  var ready = false;              /* 시작 시 되살리기 확인이 끝났는가 */
  var pendingJson = null;         /* 확인 전에 들어온 마지막 저장 요청 */
  var timer = null;
  var writing = Promise.resolve();
  var lastWritten = null;
  var mirrorEventCount = null;    /* 파일에 들어 있는 기록 수(모르면 null) */
  var allowEmptyOnce = false;

  function countEvents(json){
    try{ var d = JSON.parse(json); return (d && d.events) ? d.events.length : 0; }catch(e){ return -1; }
  }

  function writeMirrorNow(json){
    var FS = plugin("Filesystem"); if(!FS) return Promise.resolve(false);
    if(json === lastWritten) return Promise.resolve(true);
    var n = countEvents(json);
    if(n < 0) return Promise.resolve(false);
    if(n === 0 && mirrorEventCount && !allowEmptyOnce) return Promise.resolve(false);
    allowEmptyOnce = false;
    writing = writing.then(function(){
      return FS.writeFile({ path: MIRROR, data: json, directory: DIR, encoding: "utf8" })
        .then(function(){ lastWritten = json; mirrorEventCount = n; return true; })
        .catch(function(e){ try{ console.warn("[YK_IOS] mirror write failed", e); }catch(_){} return false; });
    });
    return writing;
  }

  function mirrorSave(json){
    if(!isIOS) return;
    if(!ready){ pendingJson = json; return; }
    clearTimeout(timer);
    timer = setTimeout(function(){ writeMirrorNow(json); }, 400);
  }

  function readMirror(){
    var FS = plugin("Filesystem"); if(!FS) return Promise.resolve(null);
    return FS.readFile({ path: MIRROR, directory: DIR, encoding: "utf8" })
      .then(function(r){ var s = r && typeof r.data === "string" ? r.data : null; if(s){ mirrorEventCount = countEvents(s); lastWritten = s; } return s; })
      .catch(function(){ return null; });
  }

  /* 시작할 때 한 번. currentJson = 지금 localStorage 값(없으면 null).
     파일에 기록이 있고 localStorage가 비었으면 파일 JSON을 돌려준다(호출한 쪽이 되살림).
     그렇지 않으면 null을 돌려주고, 지금 기록을 파일에 맞춰 둔다. */
  function checkRestore(currentJson){
    if(!isIOS){ ready = true; return Promise.resolve(null); }
    return readMirror().then(function(saved){
      var cur = currentJson ? countEvents(currentJson) : 0;
      var have = saved ? countEvents(saved) : 0;
      ready = true;
      if(have > 0 && cur <= 0){ pendingJson = null; return saved; }
      var latest = pendingJson || currentJson;
      pendingJson = null;
      if(latest) writeMirrorNow(latest);
      return null;
    });
  }

  function clearMirror(){
    if(!isIOS) return Promise.resolve();
    clearTimeout(timer); pendingJson = null; lastWritten = null; mirrorEventCount = null;
    var FS = plugin("Filesystem"); if(!FS) return Promise.resolve();
    return FS.deleteFile({ path: MIRROR, directory: DIR }).catch(function(){});
  }

  /* ---------- 2) 공유 시트로 내보내기 ---------- */
  function blobToBase64(blob){
    return new Promise(function(resolve, reject){
      var fr = new FileReader();
      fr.onloadend = function(){ var s = String(fr.result || ""); var i = s.indexOf(","); resolve(i >= 0 ? s.slice(i + 1) : s); };
      fr.onerror = function(){ reject(fr.error || new Error("read failed")); };
      fr.readAsDataURL(blob);
    });
  }
  /* 결과: {status:"shared"} | {status:"cancelled"} | null(이 경로를 못 씀 → 원래 경로로) */
  function shareFile(blob, filename, title){
    if(!isIOS) return Promise.resolve(null);
    var FS = plugin("Filesystem"), SH = plugin("Share");
    if(!FS || !SH) return Promise.resolve(null);
    var safe = String(filename || "file").replace(/[\/\\:]/g, "_");
    return blobToBase64(blob)
      .then(function(b64){ return FS.writeFile({ path: safe, data: b64, directory: EXPORT_DIR }); })
      .then(function(w){ return SH.share({ title: title || safe, files: [w.uri] }); })
      .then(function(){ return { status: "shared" }; })
      .catch(function(e){
        var msg = String((e && (e.message || e.errorMessage)) || e || "");
        if(/cancel/i.test(msg)) return { status: "cancelled" };
        try{ console.warn("[YK_IOS] share failed", e); }catch(_){}
        return null;
      });
  }

  /* ---------- 3) 약 알림 미리 예약(매일 반복) ---------- */
  var DAILY_KIND = "yk-daily";
  var lastSig = null;
  function hashId(s){ var h = 0; for(var i = 0; i < s.length; i++){ h = (h * 31 + s.charCodeAt(i)) | 0; } return (Math.abs(h) % 2000000000) + 1; }
  function parseHM(t){ var m = /^(\d{1,2}):(\d{2})$/.exec(String(t || "")); if(!m) return null; var h = +m[1], mi = +m[2]; if(h > 23 || mi > 59) return null; return { hour: h, minute: mi }; }

  /* meds: db.meds, enabled: db.settings.notify, text: {title, body(med,t)} */
  function syncReminders(meds, enabled, text){
    if(!isIOS) return Promise.resolve();
    var LN = plugin("LocalNotifications"); if(!LN) return Promise.resolve();
    var list = [];
    if(enabled){
      (meds || []).forEach(function(m){
        (m.sched || []).forEach(function(t){
          var hm = parseHM(t); if(!hm) return;
          list.push({ m: m, t: t, hm: hm });
        });
      });
    }
    list = list.slice(0, 60); /* iOS는 앱당 예약 알림 64개까지 */
    var sig = JSON.stringify(list.map(function(x){ return [x.m.id, x.m.name, x.m.dose || "", x.t]; })) + "|" + (text && text.lang || "");
    if(sig === lastSig) return Promise.resolve();
    lastSig = sig;
    return LN.getPending().then(function(res){
      var mine = ((res && res.notifications) || []).filter(function(n){ return n && n.extra && n.extra.kind === DAILY_KIND; })
        .map(function(n){ return { id: n.id }; });
      return mine.length ? LN.cancel({ notifications: mine }) : null;
    }).catch(function(){}).then(function(){
      if(!list.length) return;
      return LN.schedule({ notifications: list.map(function(x){
        return {
          id: hashId("daily|" + x.m.id + "|" + x.t),
          title: text.title,
          body: text.body(x.m, x.t),
          schedule: { on: { hour: x.hm.hour, minute: x.hm.minute }, allowWhileIdle: true },
          extra: { kind: DAILY_KIND, medId: x.m.id, schedTime: x.t }
        };
      }) });
    }).catch(function(e){ lastSig = null; try{ console.warn("[YK_IOS] reminder sync failed", e); }catch(_){} });
  }

  /* ---------- 4) 화면 정리 ---------- */
  function applyStoreLayout(){
    if(!isIOS) return;
    try{
      document.documentElement.classList.add("yk-ios");
      var st = document.createElement("style");
      st.textContent =
        ".yk-ios .nav button[data-tab='sim'], .yk-ios .nav button[data-tab='analysis']{display:none !important}" +
        ".yk-ios .app-head{padding-top:calc(14px + env(safe-area-inset-top))}";
      document.head.appendChild(st);
    }catch(e){}
  }

  window.YK_IOS = {
    isIOS: isIOS,
    hideDoseTools: isIOS,
    mirrorSave: mirrorSave,
    checkRestore: checkRestore,
    clearMirror: clearMirror,
    shareFile: shareFile,
    syncReminders: syncReminders,
    applyStoreLayout: applyStoreLayout
  };
  if(isIOS){
    if(document.readyState === "loading") document.addEventListener("DOMContentLoaded", applyStoreLayout);
    else applyStoreLayout();
  }
})();
