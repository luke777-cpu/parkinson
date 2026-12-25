/* 약효일지 애플워치 연동(iOS 개인용) — 2026-12-22
   시계 앱(ios/App/YakhyoWatch)이 1분마다 만든 떨림·움직임 요약을 아이폰 앱이 받아 두면
   (ios/App/App/WatchReceiver.swift), 여기서 꺼내 "추이 → 출력 겹쳐보기" 그래프 아래에 띠로 그린다.

   - 안드로이드·웹(PWA)에는 YKWatch 플러그인이 없어서 아무것도 하지 않는다(rowsFor가 늘 0).
   - 시계 자료는 약효일지 기록(db, localStorage yakhyo_log_v1)에 넣지 않는다.
     기록 형식·백업 파일·다른 기기와의 호환은 그대로다. 시계 자료는 아이폰 앱 폴더 파일에만 30일 남는다.
   - 이 파일은 서버로 아무것도 올리지 않는다. 서버 올리기는 watch-cloud.js가 따로, 켰을 때만 한다.
   - "acc"(가속도 원자료) 값은 우리가 계산한 추정치라 검증되지 않았다. "mda"는 애플 알고리즘 결과. */
(function(){
  "use strict";
  var C = window.Capacitor;
  var isIOS = false;
  try{ isIOS = !!(C && typeof C.getPlatform === "function" && C.getPlatform() === "ios"); }catch(e){}

  var SLOT_MIN = 5;            /* 그래프 한 칸 = 5분 */
  var LOAD_DAYS = 14;          /* 앱을 열 때 불러오는 기간 */
  var TREM_SHOW = 5;           /* 이 % 미만이면 떨림 칸을 칠하지 않는다 */
  var ROW_H = 12;

  var minutes = [];            /* 시간순 [{t, src, act, trem, tremAmp, dysk, unk, n}] */
  var extraListeners = [];     /* 새 분 요약이 들어왔을 때 부를 함수들(watch-cloud.js) */
  var plugin = null;

  function getPlugin(){
    if(!isIOS || !C) return null;
    try{
      if(typeof C.isPluginAvailable === "function" && !C.isPluginAvailable("YKWatch")) return null;
      if(typeof C.registerPlugin === "function") return C.registerPlugin("YKWatch");
    }catch(e){}
    try{ return (C.Plugins && C.Plugins.YKWatch) || null; }catch(e){ return null; }
  }

  function setMinutes(list){
    var byKey = {};
    minutes.concat(list || []).forEach(function(m){
      if(!m || typeof m.t !== "number" || !m.src) return;
      byKey[m.t + "|" + m.src] = m;
    });
    minutes = Object.keys(byKey).map(function(k){ return byKey[k]; }).sort(function(a, b){ return a.t - b.t; });
  }

  /* 같은 분에 mda와 acc가 둘 다 있으면 mda를 쓴다 */
  function inRange(start, end){
    var out = [], seen = {};
    for(var i = 0; i < minutes.length; i++){
      var m = minutes[i];
      if(m.t < start || m.t > end) continue;
      if(seen[m.t] && seen[m.t].src === "mda") continue;
      if(seen[m.t] && m.src !== "mda") continue;
      seen[m.t] = m;
    }
    Object.keys(seen).forEach(function(k){ out.push(seen[k]); });
    return out.sort(function(a, b){ return a.t - b.t; });
  }

  function mean(a){ if(!a.length) return null; var s = 0; for(var i = 0; i < a.length; i++) s += a[i]; return s / a.length; }

  /* [start, end] 을 slotMin 분 칸으로 묶는다. 값이 없는 칸은 빠진다. */
  function aggregate(start, end, slotMin){
    var ms = (slotMin || SLOT_MIN) * 60000;
    var slots = {};
    inRange(start, end).forEach(function(m){
      var k = start + Math.floor((m.t - start) / ms) * ms;
      var s = slots[k] || (slots[k] = { t: k, n: 0, trem: [], dysk: [], act: [], src: m.src });
      s.n++;
      if(m.trem != null) s.trem.push(m.trem);
      if(m.dysk != null) s.dysk.push(m.dysk);
      if(m.act != null) s.act.push(m.act);
      if(m.src === "mda") s.src = "mda";
    });
    return Object.keys(slots).map(function(k){
      var s = slots[k];
      return { t: s.t, n: s.n, src: s.src, trem: mean(s.trem), dysk: mean(s.dysk), act: mean(s.act) };
    }).sort(function(a, b){ return a.t - b.t; });
  }

  /* 그래프에 더할 줄 수: 0(자료 없음) / 1(떨림) / 2(떨림 + 이상운동증, 애플 API 자료가 있을 때) */
  function rowsFor(start, end){
    var list = inRange(start, end);
    if(!list.length) return 0;
    for(var i = 0; i < list.length; i++) if(list[i].dysk != null) return 2;
    return 1;
  }

  function op(v, full){ return (0.25 + 0.75 * Math.min(1, v / full)).toFixed(2); }

  /* o: {start, end, xOf, y} → SVG 문자열 */
  function svg(o){
    var rows = rowsFor(o.start, o.end); if(!rows) return "";
    var slots = aggregate(o.start, o.end, SLOT_MIN);
    var ms = SLOT_MIN * 60000, out = "";
    slots.forEach(function(s){
      var x1 = o.xOf(s.t), x2 = o.xOf(Math.min(o.end, s.t + ms));
      var w = Math.max(1, x2 - x1).toFixed(1), x = x1.toFixed(1);
      /* 시계를 차고 있던 칸(자료가 있는 칸)은 회색 밑줄 → 빈칸과 "떨림 없음"을 구별 */
      out += '<rect x="' + x + '" y="' + (o.y + 3) + '" width="' + w + '" height="2" fill="var(--line)" class="ykw-cov"/>';
      if(s.trem != null && s.trem >= TREM_SHOW)
        out += '<rect x="' + x + '" y="' + (o.y - 3) + '" width="' + w + '" height="8" rx="1" fill="var(--wearoff)" opacity="' + op(s.trem, 60) + '" class="ykw-trem"/>';
      if(rows > 1){
        var y2 = o.y + ROW_H;
        out += '<rect x="' + x + '" y="' + (y2 + 3) + '" width="' + w + '" height="2" fill="var(--line)" class="ykw-cov"/>';
        if(s.dysk != null && s.dysk >= TREM_SHOW)
          out += '<rect x="' + x + '" y="' + (y2 - 3) + '" width="' + w + '" height="8" rx="1" fill="var(--dysk)" opacity="' + op(s.dysk, 60) + '" class="ykw-dysk"/>';
      }
    });
    return out;
  }

  function legend(start, end, L){
    var rows = rowsFor(start, end); if(!rows) return "";
    var src = inRange(start, end).some(function(m){ return m.src === "mda"; });
    var h = '<span><i style="background:var(--wearoff)"></i>' + L(src ? "시계 떨림" : "시계 떨림(추정)", src ? "Watch tremor" : "Watch tremor (est.)") + '</span>';
    if(rows > 1) h += '<span><i style="background:var(--dysk)"></i>' + L("시계 이상운동증", "Watch dyskinesia") + '</span>';
    h += '<span><i style="background:var(--line)"></i>' + L("시계 착용", "Watch worn") + '</span>';
    return h;
  }

  /* 한 칸(5분 단위) 자세히 보기용 */
  function slotAt(ts){
    var s = aggregate(ts, ts + 30 * 60000, 30);
    return s.length ? s[0] : null;
  }

  function rerender(){
    try{
      var sel = document.getElementById("trendOverlayDate");
      var tab = document.getElementById("tab-trend");
      if(sel && sel.value && typeof window.renderOutputOverlay === "function" && (!tab || tab.classList.contains("active")))
        window.renderOutputOverlay(sel.value);
    }catch(e){}
  }

  function pull(since){
    if(!plugin) return Promise.resolve(0);
    return Promise.resolve(plugin.getMinutes({ since: since })).then(function(r){
      var list = (r && r.minutes) || [];
      setMinutes(list);
      return list.length;
    }).catch(function(e){ try{ console.warn("[YK_WATCH] getMinutes failed", e); }catch(_){} return 0; });
  }

  function refresh(){
    var last = minutes.length ? minutes[minutes.length - 1].t - 10 * 60000 : Date.now() - LOAD_DAYS * 86400000;
    return pull(last).then(function(n){ if(n) rerender(); return n; });
  }

  function init(){
    plugin = getPlugin();
    if(!plugin) return Promise.resolve(false);
    try{
      if(typeof plugin.addListener === "function") plugin.addListener("minutes", function(){
        refresh();
        extraListeners.forEach(function(fn){ try{ fn(); }catch(e){} });
      });
    }catch(e){}
    /* 앱으로 돌아올 때 시계에 "지금 보내 줘"를 부탁하고, 조금 뒤 새 자료를 읽는다 */
    document.addEventListener("visibilitychange", function(){
      if(document.visibilityState !== "visible") return;
      try{ Promise.resolve(plugin.requestSync()).catch(function(){}); }catch(e){}
      setTimeout(refresh, 4000);
    });
    return pull(Date.now() - LOAD_DAYS * 86400000).then(function(n){ if(n) rerender(); return true; });
  }

  window.YK_WATCH = {
    isIOS: isIOS,
    rowsFor: rowsFor,
    rowHeight: ROW_H,
    svg: svg,
    legend: legend,
    slotAt: slotAt,
    aggregate: aggregate,
    refresh: refresh,
    status: function(){ return plugin ? Promise.resolve(plugin.getStatus()) : Promise.resolve({ supported: false }); },
    /* watch-cloud.js(서버 올리기)용: 아이폰 앱 폴더의 분 요약을 그대로 꺼낸다 */
    fetchMinutes: function(since){
      if(!plugin) return Promise.resolve([]);
      return Promise.resolve(plugin.getMinutes({ since: since })).then(function(r){ return (r && r.minutes) || []; });
    },
    onMinutes: function(fn){ if(typeof fn === "function") extraListeners.push(fn); },
    _setMinutes: function(list){ minutes = []; setMinutes(list); },
    _count: function(){ return minutes.length; },
    ready: null
  };
  window.YK_WATCH.ready = isIOS ? init() : Promise.resolve(false);
})();
