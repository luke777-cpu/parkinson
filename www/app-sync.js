/* 약효일지 앱 기록 ↔ 회원판 일지 맞추기(iOS 전용) — 2027-01-01
   설정 탭 "회원판 · 앱 기록 맞추기" 카드. 로그인은 "회원판 · 시계 자료" 카드(watch-cloud.js)와 같이 쓴다.

   - 기본 꺼짐. 회원판으로 로그인하고 켜야만 움직인다. 켤 때 "지난 기록도 올리기"와 "겹치면 하나만"을 고른다.
   - 올리는 것: 이 기기에서 누른 복약·상태·생활 기록(약 이름·용량, 상태·출력·추세·보행·이상운동증·증상, 생활 종류·단계·끼니 등).
     자유 메모·사용자 정의 증상·운동 이름은 보내지 않는다. 약 목록·알림·설정·임시 메모도 보내지 않는다.
   - 고치면 서버 줄도 고치고, 지우면 서버 줄도 지운다. 같은 기록(백업으로 옮긴 것)은 id가 같아 한 줄이다.
   - 겹침(기본 "하나만"): 서버에 같은 종류·10분 안 기록(보통 AI가 넣은 것)이 먼저 있으면 올리지 않고 연결만 한다.
   - 내려받기(켜면 같이): 서버의 AI 기록·다른 기기에서 누른 기록·건강 앱 수면 기록을 이 기기 기록에 넣는다(최근 90일).
     AI·건강 앱 기록은 이 기기에서 지워도 서버에 남아 다음 맞추기 때 다시 내려온다(서버에서 취소해야 사라짐).
     (2027-01-01 고침: 예전엔 '넣은 적 있음' 표시로 다시 안 받았는데, 백업 불러오기 등으로 기기 기록이 바뀌면 영영 안 내려오는 문제가 있었다.)
   - 서버: public.app_sync_set / app_sync_push / app_sync_pull / app_sync_status
     (supabase/migrations/20270101120000_diary_app_sync.sql). 직접 로그인만 쓰기, AI 전용 계정·OAuth는 못 씀.
   - 언제: 기록을 저장하면 20초 뒤 올리기, 앱을 열 때·켜져 있는 동안 10분마다 올리기+내려받기, "지금 맞추기".
   - 오프라인·오류여도 이 기기 기록은 그대로다. 안드로이드·웹(PWA)에서는 아무것도 하지 않는다. */
(function(){
  "use strict";
  var ON_KEY = "yk_app_sync_on_v1";                 /* {uid, pull, at} */
  var LEDGER_PREFIX = "yk_app_sync_ledger_v1:";      /* + uid → {id: {h, t: server|matched|skip|pre, ev}} */
  var MIRROR_PREFIX = "yk_app_sync_mirror_v1:";      /* + uid → {cloudId: 1} 내려받아 넣은 AI·건강 앱 기록 */
  var LAST_KEY = "yk_app_sync_last_v1";              /* {push, pull, pushed, pulled, removed} */
  var BATCH = 200;
  var PULL_DAYS = 90;
  var PULL_PAGE = 1000;
  var WINDOW_MIN = 10;
  var PERIOD_MS = 10 * 60000;
  var SAVE_DEBOUNCE_MS = 20000;
  var ID_RE = /^[A-Za-z0-9_.:-]{1,64}$/;

  var C = window.Capacitor;
  var isIOS = false;
  try{ isIOS = !!(C && typeof C.getPlatform === "function" && C.getPlatform() === "ios"); }catch(e){}
  if(!isIOS) return;

  var SCHEMA = {
    STATE_VALUES: ["wake","off","rising","on","falling","signal","partial","dysk","dyst","wearoff"],
    TREND_VALUES: ["rising","stable","falling"],
    SYMPTOM_VALUES: ["dysk","dyst","tremor","freeze","rigid","pain","toecurl","gait_unstable"],
    LIFE_KINDS: ["sleep","meal","exercise","bowel","body"],
    LIFE_PHASES: ["start","end","nap"],
    MEAL_TYPES: ["아침","점심","저녁","간식"],
    MEAL_AMOUNTS: ["소량","보통","과식"],
    LIFE_EXTRAS: ["단백질 많음","기름진 식사","힘들었음","잔변감"],
    SLEEP_QUALITY: ["숙면","자주 깸","잠들기 어려움","REM 행동 의심"],
    EXERCISE_TYPES: ["걷기","실내자전거","근력","탁구","등산"],
    EXERCISE_INTENSITY: ["가벼움","보통","강함"],
    BOWEL_CONSISTENCY: ["딱딱함","보통","묽음"],
    BODY_SYMPTOMS: ["이상 없음","어지럼","기립 시 어지럼","소변 급박","빈뇨","땀 증가","침 흘림","메스꺼움","극심한 피로","불안","졸림","통증"]
  };

  function tr(ko, en){ try{ return (typeof currentLang === "function" && currentLang() === "en") ? en : ko; }catch(e){ return ko; } }
  function esc(s){ return String(s == null ? "" : s).replace(/[&<>"']/g, function(c){ return {"&":"&amp;","<":"&lt;",">":"&gt;","\"":"&quot;","'":"&#39;"}[c]; }); }
  function readJson(k){ try{ return JSON.parse(localStorage.getItem(k)); }catch(e){ return null; } }
  function writeJson(k, v){ try{ if(v == null) localStorage.removeItem(k); else localStorage.setItem(k, JSON.stringify(v)); }catch(e){} }
  function cloud(){ return window.YK_WATCH_CLOUD || null; }
  function session(){ var c = cloud(); return c && c.getSession ? c.getSession() : null; }
  function rpc(name, args){ return cloud().rpc(name, args); }
  function getOn(){ var o = readJson(ON_KEY); var s = session(); return (o && s && o.uid === s.user_id) ? o : null; }
  function ledgerKey(uid){ return LEDGER_PREFIX + uid; }
  function mirrorKey(uid){ return MIRROR_PREFIX + uid; }
  function getDb(){ try{ return (typeof db !== "undefined" && db && Array.isArray(db.events)) ? db : null; }catch(e){ return null; } }
  function tz(){ try{ var z = Intl.DateTimeFormat().resolvedOptions().timeZone; if(z && /^[A-Za-z0-9_+\/-]{1,64}$/.test(z)) return z; }catch(e){} return "Asia/Seoul"; }

  /* ---------- 앱 기록 → 서버 모양(회원판 cloud-bridge.js의 convertEvent와 같은 규칙) ---------- */
  function isNum(v){ return typeof v === "number" && isFinite(v); }
  function inList(v, list){ return typeof v === "string" && list.indexOf(v) >= 0; }
  function enumArray(v, list, max){
    if(v == null) return { ok: true };
    if(!Array.isArray(v)) return { ok: false };
    if(!v.length) return { ok: true };
    if(v.length > max) return { ok: false };
    for(var i = 0; i < v.length; i++){ if(!inList(v[i], list)) return { ok: false }; }
    return { ok: true, value: v.filter(function(x, i){ return v.indexOf(x) === i; }) };
  }
  function convert(e){
    if(!e || typeof e !== "object") return null;
    if(!isNum(e.ts) || e.ts < Date.UTC(2000, 0, 1) || e.ts > Date.now() + 5 * 60000) return null;
    var p = {}, a;
    if(e.type === "med"){
      var drug = typeof e.drug === "string" ? e.drug.trim() : "";
      if(!drug || drug.length > 80 || /[\u0000-\u001f\u007f]/.test(drug)) return null;
      p.drug = drug;
      var d = e.dose;
      if(d === null || d === undefined || d === ""){}
      else if(isNum(d) && d > 0 && d <= 5000) p.dose_mg = d;
      else if(typeof d === "string" && /^\d+(\.\d+)?$/.test(d.trim()) && +d > 0 && +d <= 5000) p.dose_mg = +d;
      else return null;
      return { kind: "med", payload: p };
    }
    if(e.type === "state"){
      if(!inList(e.state, SCHEMA.STATE_VALUES)) return null;
      p.state = e.state;
      if(e.output != null){ if(!isNum(e.output) || e.output < 0 || e.output > 100) return null; p.output = e.output; }
      if(e.trend != null){ if(!inList(e.trend, SCHEMA.TREND_VALUES)) return null; p.trend = e.trend; }
      if(e.gait != null){ if(!isNum(e.gait) || e.gait < 0 || e.gait > 10) return null; p.gait = e.gait; }
      if(e.dysk != null){ if(!isNum(e.dysk) || e.dysk < 0 || e.dysk > 10) return null; p.dysk = e.dysk; }
      a = enumArray(e.symptoms, SCHEMA.SYMPTOM_VALUES, 8); if(!a.ok) return null; if(a.value) p.symptoms = a.value;
      return { kind: "state", payload: p };
    }
    if(e.type === "life"){
      if(!inList(e.kind, SCHEMA.LIFE_KINDS)) return null;
      p.kind = e.kind;
      if(e.phase != null){ if(!inList(e.phase, SCHEMA.LIFE_PHASES)) return null; p.phase = e.phase; }
      if(e.mealType != null){ if(!inList(e.mealType, SCHEMA.MEAL_TYPES)) return null; p.meal_type = e.mealType; }
      if(e.amount != null){ if(!inList(e.amount, SCHEMA.MEAL_AMOUNTS)) return null; p.amount = e.amount; }
      a = enumArray(e.extras, SCHEMA.LIFE_EXTRAS, 4); if(!a.ok) return null; if(a.value) p.extras = a.value;
      a = enumArray(e.quality, SCHEMA.SLEEP_QUALITY, 4); if(!a.ok) return null; if(a.value) p.quality = a.value;
      if(e.exType != null){
        if(inList(e.exType, SCHEMA.EXERCISE_TYPES)) p.ex_type = e.exType;
        else if(e.exType !== "기타") return null;              /* 사용자 정의 운동 이름은 보내지 않음 */
      }
      if(e.intensity != null){ if(!inList(e.intensity, SCHEMA.EXERCISE_INTENSITY)) return null; p.intensity = e.intensity; }
      if(e.durationMin != null){ if(!isNum(e.durationMin) || e.durationMin < 0 || e.durationMin > 1440 || Math.round(e.durationMin) !== e.durationMin) return null; p.duration_min = e.durationMin; }
      if(e.consistency != null){ if(!inList(e.consistency, SCHEMA.BOWEL_CONSISTENCY)) return null; p.consistency = e.consistency; }
      a = enumArray(e.kind === "body" ? e.symptoms : null, SCHEMA.BODY_SYMPTOMS, 12); if(!a.ok) return null; if(a.value) p.body_symptoms = a.value;
      return { kind: "life", payload: p };
    }
    return null;
  }
  function canon(v){
    if(v === null || typeof v !== "object") return JSON.stringify(v);
    if(Array.isArray(v)) return "[" + v.map(canon).join(",") + "]";
    return "{" + Object.keys(v).sort().map(function(k){ return JSON.stringify(k) + ":" + canon(v[k]); }).join(",") + "}";
  }
  /* 이 기기에서 올릴 수 있는 기록인가: 복약·상태·생활, 서버에서 내려받은 AI 기록(cloudId)이 아님, id가 있음 */
  function ownEvent(e){
    return e && (e.type === "med" || e.type === "state" || e.type === "life") && !e.cloudId &&
      e.id != null && ID_RE.test(String(e.id)) && !/^cloud-/.test(String(e.id));
  }
  function toItem(e){
    var c = convert(e); if(!c) return null;
    var item = { id: String(e.id), kind: c.kind, occurred_at: new Date(e.ts).toISOString(), payload: c.payload };
    item.h = canon([item.kind, item.occurred_at, item.payload]);
    return item;
  }
  function matchKey(kind, p){
    p = p || {};
    if(kind === "med") return "med|" + String(p.drug || "").replace(/\s+/g, "").toLowerCase();
    if(kind === "state") return "state|" + (p.state || "");
    return "life|" + (p.kind || "") + "|" + (p.phase || "") + "|" + (p.meal_type || "");
  }

  /* 서버 줄 → 앱 기록 모양(회원판 remoteToLocal과 같은 필드). 값을 추정해 채우지 않는다. */
  function arr(v){ return Array.isArray(v) ? v.slice() : []; }
  function rowToLocal(row, id, extra){
    var p = row.payload || {}, ts = Date.parse(row.occurred_at);
    if(!isFinite(ts)) return null;
    var base = Object.assign({ id: id, ts: ts, memo: "" }, extra || {});
    if(row.kind === "med"){
      if(typeof p.drug !== "string" || !p.drug) return null;
      return Object.assign(base, { type: "med", drug: p.drug, dose: isNum(p.dose_mg) ? p.dose_mg : null });
    }
    if(row.kind === "state"){
      if(SCHEMA.STATE_VALUES.indexOf(p.state) < 0) return null;
      return Object.assign(base, { type: "state", state: p.state,
        output: isNum(p.output) ? p.output : null, trend: p.trend || null, gait: isNum(p.gait) ? p.gait : null, dysk: isNum(p.dysk) ? p.dysk : null, dyst: null,
        symptoms: arr(p.symptoms), customSymptom: "", riseResult: null, inputMethod: "cloud_sync", retrospective: true });
    }
    if(row.kind === "life"){
      if(SCHEMA.LIFE_KINDS.indexOf(p.kind) < 0) return null;
      return Object.assign(base, { type: "life", kind: p.kind, phase: p.phase || null, mealType: p.meal_type || null, protein: false,
        quality: arr(p.quality), exType: p.ex_type || null, exTypeCustom: "", intensity: p.intensity || null,
        durationMin: isNum(p.duration_min) ? p.duration_min : null, amount: p.amount || null, extras: arr(p.extras),
        consistency: p.consistency || null, firstToday: false, symptoms: arr(p.body_symptoms), customSymptom: "" });
    }
    return null;
  }

  /* ---------- 맞추기 ---------- */
  var running = null, applying = false;
  var ui = { msg: "", busy: false, server: null, backfill: true, keepFirst: true };

  function saveDb(){
    applying = true;
    try{ if(typeof save === "function") save(); }catch(e){}
    applying = false;
    try{ if(typeof renderAll === "function") renderAll(); }catch(e){}
  }

  /* 올리기: 바뀐 것만(원장 해시 비교), 지운 것은 서버에서도 지움 */
  function push(on){
    var d = getDb(); if(!d) return Promise.resolve({ pushed: 0 });
    var uid = on.uid, L = readJson(ledgerKey(uid)) || {};
    var items = [], present = {};
    d.events.forEach(function(e){
      if(!ownEvent(e)) return;
      var id = String(e.id); present[id] = true;
      var it = toItem(e), led = L[id];
      if(!it){ if(!led) L[id] = { h: "", t: "skip" }; return; }
      if(led && led.t === "pre") return;                        /* 켤 때 "새 기록만" 고른 지난 기록 */
      if(led && led.h === it.h && led.t !== "retry") return;    /* 그대로 */
      items.push(it);
    });
    var deletes = Object.keys(L).filter(function(id){ return !present[id] && (L[id].t === "server" || L[id].t === "matched"); });
    Object.keys(L).forEach(function(id){ if(!present[id] && (L[id].t === "skip" || L[id].t === "pre" || L[id].t === "retry")) delete L[id]; });
    if(!items.length && !deletes.length){ writeJson(ledgerKey(uid), L); return Promise.resolve({ pushed: 0, gone: 0 }); }
    var pushed = 0, goneIds = [], i = 0, j = 0;
    function next(){
      if(i >= items.length && j >= deletes.length) return Promise.resolve();
      var part = items.slice(i, i + BATCH), dels = deletes.slice(j, j + BATCH); i += BATCH; j += BATCH;
      var byId = {}; part.forEach(function(it){ byId[it.id] = it; });
      return rpc("app_sync_push", { p_items: part.map(function(it){ return { id: it.id, kind: it.kind, occurred_at: it.occurred_at, payload: it.payload }; }),
                                    p_deletes: dels, p_tz: tz() }).then(function(r){
        (r && r.results || []).forEach(function(x){
          var it = byId[x.id]; if(!it) return;
          if(x.result === "inserted" || x.result === "updated" || x.result === "same"){ L[x.id] = { h: it.h, t: "server", ev: x.event_id }; pushed++; }
          else if(x.result === "matched"){ L[x.id] = { h: it.h, t: "matched", ev: x.event_id }; pushed++; }
          else if(x.result === "gone"){ goneIds.push(x.id); delete L[x.id]; }
          else L[x.id] = { h: it.h, t: "skip" };               /* other_source·invalid: 다시 보내지 않음 */
        });
        (r && r.deletes || []).forEach(function(x){ delete L[x.id]; });
        writeJson(ledgerKey(uid), L);                            /* 중간에 끊겨도 여기까지는 다시 안 함 */
        return next();
      });
    }
    return next().then(function(){
      if(goneIds.length){                                        /* 다른 기기에서 지운 기록 → 이 기기에서도 지움 */
        var g = {}; goneIds.forEach(function(id){ g[id] = true; });
        var dd = getDb(); if(dd){ dd.events = dd.events.filter(function(e){ return !(ownEvent(e) && g[String(e.id)]); }); saveDb(); }
      }
      return { pushed: pushed, gone: goneIds.length };
    });
  }

  function pullAll(from){
    var rows = [];
    function page(afterAt, afterId){
      return rpc("app_sync_pull", { p_from: from, p_after_at: afterAt, p_after_id: afterId, p_limit: PULL_PAGE }).then(function(part){
        part = part || []; rows = rows.concat(part);
        if(part.length < PULL_PAGE) return rows;
        var last = part[part.length - 1];
        return page(last.occurred_at, last.id);
      });
    }
    return page(null, null);
  }

  /* 내려받기: 다른 기기 앱 기록은 같은 id로, AI·건강 앱 기록은 cloud-<id>로. 서버에서 사라진 것은 정리. */
  function pull(on){
    var d = getDb(); if(!d) return Promise.resolve({ pulled: 0, removed: 0 });
    var fromMs = Date.now() - PULL_DAYS * 86400000;
    return pullAll(new Date(fromMs).toISOString()).then(function(rows){
      d = getDb(); if(!d) return { pulled: 0, removed: 0 };
      var uid = on.uid, L = readJson(ledgerKey(uid)) || {}, M = readJson(mirrorKey(uid)) || {};
      var local = {}, byCloud = {}, own = [];
      d.events.forEach(function(e){
        if(!e) return;
        if(e.id != null) local[String(e.id)] = e;
        if(e.cloudId) byCloud[e.cloudId] = e;
        if(ownEvent(e)){ var c = convert(e); if(c) own.push({ ts: e.ts, key: matchKey(c.kind, c.payload), id: String(e.id) }); }
      });
      var serverApp = {}, serverIds = {}, linked = {}, added = 0, removed = 0, changed = false;
      rows.forEach(function(r){ serverIds[r.id] = true; (r.linked_ids || []).forEach(function(x){ linked[x] = r.id; }); if(r.source === "app_sync" && r.legacy_id) serverApp[r.legacy_id] = r; });
      var usedOwn = {};
      rows.forEach(function(r){
        if(r.source === "app_sync"){
          var lid = r.legacy_id;
          if(!lid) return;
          if(local[lid]){
            /* 다른 기기에서 고친 것: 이 기기에서 안 고쳤으면(원장 해시 = 지금 해시) 서버 내용으로 바꿈. 메모는 이 기기 것 유지 */
            var cur = local[lid], led = L[lid], curIt = toItem(cur);
            var srv = rowToLocal(r, lid, { syncFrom: cur.syncFrom || "server", memo: cur.memo || "" }), srvIt = srv && toItem(srv);
            if(srvIt && curIt && led && led.t === "server" && led.h === curIt.h && srvIt.h !== curIt.h){
              var idx = d.events.indexOf(cur); if(idx >= 0){ d.events[idx] = srv; local[lid] = srv; }
              L[lid] = { h: srvIt.h, t: "server", ev: r.id }; changed = true; added++;
            }
            return;
          }
          if(L[lid]) return;                                     /* 이 기기에서 지워서 지우기 대기 */
          var ev = rowToLocal(r, lid, { syncFrom: "server" });
          if(!ev) return;
          d.events.push(ev); local[lid] = ev; added++; changed = true;
          var it = toItem(ev); if(it) L[lid] = { h: it.h, t: "server", ev: r.id };
          return;
        }
        if(byCloud[r.id] || local["cloud-" + r.id]) return;            /* 이미 있음 */
        if((r.linked_ids || []).some(function(x){ return local[x]; })) return;   /* 이 기기 기록과 연결됨(겹침) */
        if(on.keepFirst !== false){                              /* 올리지 않은 지난 기록과 겹치면 넣지 않음 */
          var k = matchKey(r.kind, r.payload), t = Date.parse(r.occurred_at);
          var hit = own.filter(function(o){ return !usedOwn[o.id] && o.key === k && Math.abs(o.ts - t) <= WINDOW_MIN * 60000 && !linked[o.id]; })[0];
          if(hit){ usedOwn[hit.id] = true; return; }
        }
        var m = rowToLocal(r, "cloud-" + r.id, { cloudId: r.id, cloudSource: r.source });
        if(!m) return;
        d.events.push(m); M[r.id] = 1; added++; changed = true;
      });
      /* 서버에서 사라진 것 */
      var keep = d.events.filter(function(e){
        if(!e || !isNum(e.ts) || e.ts < fromMs) return true;
        if(e.cloudId){
          if(serverIds[e.cloudId]) return true;
          if(M[e.cloudId]){ delete M[e.cloudId]; removed++; return false; }   /* AI가 취소한 기록 등 */
          return true;
        }
        if(!ownEvent(e)) return true;
        var id = String(e.id), led = L[id];
        if(!led) return true;
        if(led.t === "server" && !serverApp[id]) led.t = "retry";           /* 다음 올리기에서 확인: 지워졌으면 gone */
        if(led.t === "matched" && !linked[id]) led.t = "retry";
        return true;
      });
      if(removed){ d.events = keep; changed = true; }
      writeJson(ledgerKey(uid), L); writeJson(mirrorKey(uid), M);
      if(changed){ d.events.sort(function(a, b){ return a.ts - b.ts; }); saveDb(); }
      return { pulled: added, removed: removed };
    });
  }

  function sync(manual, opts){
    var on = getOn();
    if(!on) return Promise.resolve(null);
    if(running) return running;
    opts = opts || {};
    var out = {};
    running = push(on).then(function(r){
      out.pushed = r.pushed; out.gone = r.gone;
      if(opts.pushOnly || on.pull === false) return null;
      return pull(on).then(function(p){ out.pulled = p.pulled; out.removed = p.removed; });
    }).then(function(){
      /* pull이 retry로 바꾼 것이 있으면 한 번 더 올려 확인 */
      var L = readJson(ledgerKey(on.uid)) || {};
      if(Object.keys(L).some(function(k){ return L[k].t === "retry"; })) return push(on).then(function(r){ out.pushed += r.pushed; out.gone += r.gone; });
    }).then(function(){
      var last = readJson(LAST_KEY) || {};
      last.push = Date.now(); if(!opts.pushOnly) last.pull = Date.now();
      writeJson(LAST_KEY, last);
      if(manual) ui.msg = tr("맞췄어요 · 올림 " + (out.pushed || 0) + " · 내려받음 " + (out.pulled || 0) + (out.gone || out.removed ? " · 정리 " + ((out.gone || 0) + (out.removed || 0)) : ""),
                             "Synced · up " + (out.pushed || 0) + " · down " + (out.pulled || 0));
      return out;
    }).catch(function(e){
      if(e && /APP_SYNC_OFF/.test(e.message)){ writeJson(ON_KEY, null); ui.msg = tr("다른 곳에서 꺼져 있어요. 다시 켜 주세요.", "Sync was turned off elsewhere. Turn it on again."); }
      else { var c = cloud(); ui.msg = (c && c.errText ? c.errText(e) : "") + " (" + String(e && (e.name + ": " + e.message) || e).slice(0, 160) + ")"; }
      return null;
    }).finally(function(){ running = null; render(); });
    return running;
  }

  function refreshServerStatus(){
    if(!session()) return Promise.resolve();
    return rpc("app_sync_status").then(function(st){
      ui.server = st;
      if(st && st.enabled === false && getOn()) writeJson(ON_KEY, null);
    }).catch(function(){}).finally(render);
  }

  /* ---------- 켜기·끄기 ---------- */
  function enable(){
    var s = session(); if(!s) return Promise.resolve();
    return rpc("app_sync_set", { p_on: true, p_dedupe: ui.keepFirst ? "keep_first" : "keep_both", p_window_min: WINDOW_MIN }).then(function(){
      var uid = s.user_id, L = readJson(ledgerKey(uid)) || {}, d = getDb();
      if(!ui.backfill && d){                                   /* 새 기록만: 지금 있는 기록은 올리지 않음 */
        d.events.forEach(function(e){ if(ownEvent(e) && !L[String(e.id)]){ var it = toItem(e); L[String(e.id)] = { h: it ? it.h : "", t: "pre" }; } });
      }
      writeJson(ledgerKey(uid), L);
      writeJson(ON_KEY, { uid: uid, pull: true, keepFirst: ui.keepFirst, at: Date.now() });
      ui.msg = tr("켰어요. 맞추는 중이에요.", "On. Syncing now.");
      return sync(true).then(refreshServerStatus);
    });
  }
  function disable(del){
    var s = session();
    return rpc("app_sync_set", { p_on: false, p_delete: !!del }).then(function(r){
      writeJson(ON_KEY, null);
      if(s && del){ writeJson(ledgerKey(s.user_id), null); }
      ui.msg = del ? tr("껐고, 서버에 올린 앱 기록 " + ((r && r.deleted_events) || 0) + "개를 지웠어요. 이 기기 기록은 그대로예요.", "Off; deleted " + ((r && r.deleted_events) || 0) + " uploaded records. This device keeps its records.")
                   : tr("껐어요. 서버 기록과 이 기기 기록은 그대로예요.", "Off. Records stay on the server and this device.");
      return refreshServerStatus();
    });
  }

  /* ---------- 화면 ---------- */
  function fmtTime(ms){
    if(!ms) return "-";
    var d = new Date(ms); function p(n){ return ("0" + n).slice(-2); }
    return (d.getMonth() + 1) + "/" + d.getDate() + " " + p(d.getHours()) + ":" + p(d.getMinutes());
  }
  /* 문제 찾기용: 이 기기 기록 수, 그중 서버에서 받은 것 수 */
  function countsText(){
    var d = getDb(); if(!d) return ' · ' + tr("이 기기 기록을 못 읽음", "can't read device records");
    var own = 0, got = 0;
    d.events.forEach(function(e){ if(!e) return; if(e.cloudId || e.syncFrom) got++; else if(ownEvent(e)) own++; });
    return ' · ' + tr("이 기기 기록 " + own + "개, 서버에서 받은 것 " + got + "개", own + " own, " + got + " from server");
  }
  function host(){ return document.getElementById("appSyncCard"); }
  function render(){
    var h = host(); if(!h) return;
    var lbl = document.getElementById("appSyncLabel");
    var s = session();
    if(!s){ h.style.display = "none"; if(lbl) lbl.style.display = "none"; return; }   /* 로그인은 위 시계 자료 카드에서 */
    h.style.display = ""; if(lbl){ lbl.style.display = ""; lbl.textContent = tr("회원판 · 앱 기록 맞추기", "Members · Sync app records"); }
    var on = getOn(), last = readJson(LAST_KEY) || {}, st = ui.server;
    var html = '<div class="li"><div class="grow"><div class="name">' + tr("앱에서 누른 기록을 회원판에 맞추기", "Sync records from this app with the members server") + '</div><div class="meta">' +
      tr("켜면 이 기기에서 누른 복약·상태·생활 기록이 회원판 서버에 올라가고, 서버의 AI 기록·다른 기기 기록도 이 기기에 내려받아 아이폰·아이패드·AI가 같은 기록을 봐요. 고치거나 지우면 서버에도 반영돼요. 메모·약 목록·설정은 보내지 않아요. 기본은 꺼짐이에요.",
         "When on, medication/state/daily-life records you enter here go to the members server, and records from your AI and other devices come down here. Edits and deletions sync too. Notes, medication list and settings are never sent. Off by default.") +
      ' <a href="privacy.html" target="_blank" rel="noopener">' + tr("개인정보 처리방침", "Privacy policy") + '</a></div></div></div>';
    if(!on){
      html += '<div class="li" style="flex-wrap:wrap; gap:8px">' +
        '<label style="display:flex; gap:10px; align-items:flex-start; width:100%; cursor:pointer"><input id="apsKeep" type="checkbox" style="flex:0 0 24px; width:24px; height:24px; margin:2px 0 0; accent-color:var(--accent)"' + (ui.keepFirst ? " checked" : "") + '><span class="meta" style="flex:1">' +
        tr("겹치면 하나만 두기(추천) — 같은 약·같은 상태·같은 생활 기록이 10분 안에 서버에 먼저 있으면(보통 AI가 넣은 것) 앱 기록은 올리지 않아요. 끄면 두 줄로 남아 곡선에 두 번 잡혀요.",
           "Keep one when they overlap (recommended) — if the same record already exists on the server within 10 minutes, this app's copy isn't uploaded.") + '</span></label>' +
        '<label style="display:flex; gap:10px; align-items:flex-start; width:100%; cursor:pointer"><input id="apsBackfill" type="checkbox" style="flex:0 0 24px; width:24px; height:24px; margin:2px 0 0; accent-color:var(--accent)"' + (ui.backfill ? " checked" : "") + '><span class="meta" style="flex:1">' +
        tr("이 기기에 이미 있는 지난 기록도 올리기 — 끄면 켠 뒤 새로 누른 기록만 올라가요.", "Also upload records already on this device — otherwise only new ones.") + '</span></label>' +
        '<button class="btn" id="apsOn" style="width:auto"' + (ui.busy ? " disabled" : "") + '>' + tr("켜기", "Turn on") + '</button></div>';
    } else {
      html += '<div class="li"><div class="grow"><div class="meta">' +
        tr("마지막으로 맞춘 때", "Last sync") + ': ' + fmtTime(last.pull || last.push) +
        (st && typeof st.events === "number" ? ' · ' + tr("서버의 앱 기록 " + st.events + "개", st.events + " app records on server") : '') +
        (st && typeof st.links === "number" && st.links ? ' · ' + tr("겹쳐서 연결 " + st.links + "개", st.links + " linked") : '') +
        (on.keepFirst === false ? ' · ' + tr("겹쳐도 둘 다", "keep both") : '') +
        countsText() +
        '</div></div><button class="btn" id="apsNow" style="width:auto"' + (ui.busy || running ? " disabled" : "") + '>' + tr("지금 맞추기", "Sync now") + '</button></div>' +
        '<div class="li"><div class="meta">' + tr("AI·건강 앱이 넣은 기록은 이 기기에서 지워도 서버에 남아 다시 내려와요. 지우려면 회원판에서 취소하세요.", "Records added by your AI or Health come back if deleted here; cancel them on the members site.") + '</div></div>' +
        '<div class="li" style="gap:6px"><button class="btn ghost" id="apsOff" style="width:auto">' + tr("끄기", "Turn off") + '</button>' +
        '<button class="btn ghost" id="apsOffDelete" style="width:auto">' + tr("끄고 올린 앱 기록 지우기", "Turn off and delete uploads") + '</button></div>';
    }
    if(ui.msg) html += '<div class="li"><div class="meta" id="apsMsg">' + esc(ui.msg) + '</div></div>';
    h.innerHTML = html;
    bind();
  }
  function click(id, fn){ var b = document.getElementById(id); if(b) b.onclick = fn; }
  function busy(p){ ui.busy = true; render(); return p.catch(function(e){ var c = cloud(); ui.msg = c && c.errText ? c.errText(e) : String(e); }).finally(function(){ ui.busy = false; render(); }); }
  function bind(){
    var k = document.getElementById("apsKeep"); if(k) k.onchange = function(){ ui.keepFirst = k.checked; };
    var b = document.getElementById("apsBackfill"); if(b) b.onchange = function(){ ui.backfill = b.checked; };
    click("apsOn", function(){ ui.msg = ""; busy(enable()); });
    click("apsNow", function(){ ui.msg = tr("맞추는 중…", "Syncing…"); render(); sync(true).then(refreshServerStatus); });
    click("apsOff", function(){ busy(disable(false)); });
    click("apsOffDelete", function(){
      if(!window.confirm(tr("서버에 올린 앱 기록을 모두 지울까요? AI·건강 앱 기록과 이 기기 기록은 그대로예요. 되돌릴 수 없어요.",
                             "Delete all records this app uploaded? AI/Health records and this device's records stay. This can't be undone."))) return;
      busy(disable(true));
    });
  }

  /* ---------- 언제 맞추나 ---------- */
  var debounce = null;
  function soon(ms, pushOnly){ clearTimeout(debounce); debounce = setTimeout(function(){ sync(false, { pushOnly: !!pushOnly }); }, ms); }
  function hookSave(){
    if(typeof save !== "function" || save.__ykAppSync) return false;
    var orig = save;
    var wrapped = function(){ var r = orig.apply(this, arguments); if(!applying && getOn()) soon(SAVE_DEBOUNCE_MS, true); return r; };
    wrapped.__ykAppSync = true;
    try{ window.save = wrapped; }catch(e){ return false; }
    return true;
  }
  function start(){
    hookSave();
    render(); if(session()) refreshServerStatus();
    if(getOn()) soon(6000);
  }
  document.addEventListener("visibilitychange", function(){ if(document.visibilityState === "visible" && getOn()) soon(8000); });
  setInterval(function(){ if(document.visibilityState !== "hidden" && getOn()) soon(0); }, PERIOD_MS);
  if(document.readyState === "loading") document.addEventListener("DOMContentLoaded", start); else setTimeout(start, 0);

  window.YK_APP_SYNC = { sync: sync, render: render, isOn: function(){ return !!getOn(); },
    _convert: convert, _toItem: toItem, _matchKey: matchKey, _hookSave: hookSave };
})();
