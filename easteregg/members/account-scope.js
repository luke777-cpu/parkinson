/* 약효일지 회원판: 계정별 저장 칸 (2026-12-18)
 *
 * 다른 어떤 스크립트보다 먼저 실행한다. 예전 "members:" 접두사 shim을 대신한다.
 *
 * 저장 위치
 *  - 계정 칸:  members:v2:account:<uid>:<키>   (localStorage·sessionStorage 모두)
 *  - 손님 칸:  members:v2:guest:<키>           (로그인한 적 없거나 직접 로그아웃한 뒤)
 *  - 공용 칸:  세션·로그인 유지·클라우드 켬, 그리고 이 파일의 관리 키. 예전 위치 그대로라
 *              업데이트해도 로그인이 풀리지 않는다(localStorage는 members:<키>, sessionStorage는 <키>).
 *  - 예전 칸:  members:<키>  업데이트 전 기록. 지우지 않고 그대로 둔다(되돌리기용).
 *
 * 문서(페이지)는 시작할 때의 칸에 고정된다. 칸이 바뀌면(다른 계정 로그인, 직접 로그아웃)
 * 화면을 숨기고 다시 연다. 그 뒤로 이 페이지의 저장·요청 결과는 받아들이지 않는다.
 *
 * 시험판에서 고친 두 곳
 *  1) 로그인이 풀려도(토큰 갱신 실패, '로그인 유지' 끈 채 앱 닫음) 마지막 계정 칸에 머문다.
 *     손님 칸으로 바뀌는 것은 사용자가 '로그아웃'을 직접 눌렀을 때뿐이다(forgetAccount).
 *  2) 업데이트 전 기록(예전 칸)을 빈 화면으로 두지 않는다.
 *     - 업데이트 때 로그인돼 있던 계정, 또는 업데이트 뒤 처음 로그인한 계정의 칸으로 복사한다.
 *       (업데이트 전에도 그 계정 화면에 보이던 기록이다.)
 *     - 다른 계정의 업로드 계획이 예전 칸에 있으면 여러 계정이 쓴 기기로 보고 자동 복사하지 않는다(보류).
 *     - 클라우드를 쓴 흔적이 전혀 없으면(로컬만 사용) 손님 칸으로 복사한다.
 *     - 손님 칸 기록은, 처음 로그인한 계정의 칸이 비어 있을 때 그 계정으로 옮긴다
 *       (업데이트 전 "로그인해도 기록이 그대로"와 같은 흐름). 옮기기 전 사본을 남긴다.
 */
(function(){
  "use strict";
  var ls, ss;
  try{ ls = window.localStorage; ss = window.sessionStorage; }catch(e){ return; }
  var S = Storage.prototype, get = S.getItem, put = S.setItem, del = S.removeItem, key = S.key, clr = S.clear;

  var OLD = "members:";                 /* 예전 shim 접두사(공용 칸·예전 칸) */
  var V2 = OLD + "v2:";
  var SESSION = "yakhyo_cloud_session_v1", REMEMBER = "yakhyo_cloud_remember_v1", ENABLED = "yakhyo_cloud_enabled_v1";
  var PIN = "yakhyo_scope_pin_v1";       /* 마지막으로 로그인한 계정 uid */
  var LEGACY = "yakhyo_scope_legacy_v1"; /* 예전 칸 처리 상태 JSON */
  var HANDOFF = "yakhyo_scope_guest_handoff_v1"; /* 손님 칸 → 계정 칸 이동 기록 JSON */
  var NOTICE = "yakhyo_scope_notice_v1"; /* 다음 화면에 띄울 안내(한 번) */
  var PENDING_UI = "yakhyo_cloud_pending_ui_v1"; /* 다시 열 때 넘길 안내(cloud-bridge.js) */
  var GLOBAL = {}; [SESSION, REMEMBER, ENABLED, PENDING_UI].forEach(function(k){ GLOBAL[k] = true; });
  var MANAGED = {}; [PIN, LEGACY, HANDOFF, NOTICE].forEach(function(k){ MANAGED[k] = true; });
  var UPLOAD_PREFIX = "yakhyo_cloud_upload_v1:";
  var LOG = "yakhyo_log_v1";
  var UID_RE = /^[A-Za-z0-9_-]{1,128}$/;

  /* 공용 칸 실제 이름 */
  function ctlName(st, k){ return st===ls ? OLD+k : k; }
  function ctlGet(st, k){ return get.call(st, ctlName(st, k)); }
  function ctlPut(st, k, v){ return put.call(st, ctlName(st, k), v); }
  function ctlDel(st, k){ return del.call(st, ctlName(st, k)); }
  function parse(x){ try{ return JSON.parse(x); }catch(e){ return null; } }
  function rawKeys(st){ var a = []; for(var i=0;i<st.length;i++){ var n = key.call(st, i); if(n!=null) a.push(n); } return a; }

  function session(){
    var s = parse(ctlGet(ss, SESSION));
    if(!s && ctlGet(ls, REMEMBER)!=="0") s = parse(ctlGet(ls, SESSION));
    return s && typeof s==="object" ? s : null;
  }
  function identity(){
    var s = session();
    if(s){
      if(typeof s.user_id!=="string" || !UID_RE.test(s.user_id)) return "invalid";
      return "account:"+s.user_id;
    }
    var pin = ctlGet(ls, PIN);
    if(pin && UID_RE.test(pin)) return "account:"+pin;   /* 로그인이 풀려도 마지막 계정 칸 */
    return "guest";
  }
  function prefixOf(sc){ return V2 + sc + ":"; }

  /* ---------- 예전 칸 → 새 칸 (시작할 때 한 번, 앱 코드보다 먼저) ---------- */
  function legacyKeys(){
    return rawKeys(ls).filter(function(n){
      if(n.indexOf(OLD)!==0 || n.indexOf(V2)===0) return false;
      var k = n.slice(OLD.length);
      return !GLOBAL[k] && !MANAGED[k];
    }).map(function(n){ return n.slice(OLD.length); });
  }
  function foreignUploadUids(keys, uid){
    var out = [];
    keys.forEach(function(k){
      if(k.indexOf(UPLOAD_PREFIX)!==0) return;
      var u = k.slice(UPLOAD_PREFIX.length);
      if(u && u!==uid && out.indexOf(u)<0) out.push(u);
    });
    return out;
  }
  function usedCloud(keys){
    if(get.call(ls, OLD+ENABLED)==="1") return true;
    if(keys.some(function(k){ return k.indexOf(UPLOAD_PREFIX)===0; })) return true;
    var d = parse(get.call(ls, OLD+LOG));
    return !!(d && Array.isArray(d.events) && d.events.some(function(e){ return e && e.cloudId; }));
  }
  /* 예전 칸 → 대상 칸 복사. 대상에 이미 있는 키는 건드리지 않는다. 다른 계정의 업로드 계획은 옮기지 않는다. */
  function copyLegacy(keys, target, uid){
    var p = prefixOf(target), n = 0;
    keys.forEach(function(k){
      if(k.indexOf(UPLOAD_PREFIX)===0 && k.slice(UPLOAD_PREFIX.length)!==uid) return;
      if(get.call(ls, p+k)!==null) return;
      var v = get.call(ls, OLD+k);
      put.call(ls, p+k, v);
      if(get.call(ls, p+k)!==v) throw new Error("COPY_VERIFY");
      n++;
    });
    return n;
  }
  function eventCount(raw){ var d = parse(raw); return d && Array.isArray(d.events) ? d.events.length : 0; }
  function setNotice(text){ try{ ctlPut(ls, NOTICE, JSON.stringify({text:text, at:Date.now()})); }catch(e){} }

  function migrateLegacy(sc){
    var st = parse(ctlGet(ls, LEGACY));
    if(st && (st.owner || st.status==="empty")) return;     /* 이미 처리함 */
    var keys = legacyKeys();
    if(!keys.length){ try{ ctlPut(ls, LEGACY, JSON.stringify({status:"empty", at:Date.now()})); }catch(e){} return; }
    var uid = sc.indexOf("account:")===0 ? sc.slice(8) : null;
    var rec = {at:Date.now(), keys:keys.length, events:eventCount(get.call(ls, OLD+LOG))};
    if(uid){
      var foreign = foreignUploadUids(keys, uid);
      if(foreign.length){ rec.status = "held"; rec.reason = "other_account_upload_plan"; rec.seen = uid; ctlPut(ls, LEGACY, JSON.stringify(rec)); return; }
      copyLegacy(keys, sc, uid);
      rec.owner = sc; ctlPut(ls, LEGACY, JSON.stringify(rec));
      if(rec.events) setNotice("업데이트 전 기록 "+rec.events+"건을 이 계정 기록으로 이어 붙였어요.");
      return;
    }
    if(sc==="guest" && !usedCloud(keys)){
      copyLegacy(keys, sc, null);
      rec.owner = "guest"; ctlPut(ls, LEGACY, JSON.stringify(rec));
      return;
    }
    /* 클라우드를 쓴 흔적은 있는데 로그인이 없다: 처음 로그인하는 계정을 기다린다. 화면은 예전 칸을 그대로 보여 준다. */
    rec.status = "waiting"; ctlPut(ls, LEGACY, JSON.stringify(rec));
  }
  /* 손님 칸 → 처음 로그인한 계정 칸(계정 칸이 비어 있을 때만) */
  function handoffGuest(sc){
    if(sc.indexOf("account:")!==0) return;
    var g = prefixOf("guest"), p = prefixOf(sc);
    var graw = get.call(ls, g+LOG);
    var gd = parse(graw);
    if(!gd || !((Array.isArray(gd.events) && gd.events.length) || (Array.isArray(gd.meds) && gd.meds.length))) return;
    if(get.call(ls, p+LOG)!==null) return;                   /* 계정 칸에 이미 기록이 있으면 섞지 않는다 */
    var gkeys = rawKeys(ls).filter(function(n){ return n.indexOf(g)===0; }).map(function(n){ return n.slice(g.length); });
    var stamp = Date.now(), backup = V2+"guest-handoff-backup:"+stamp+":";
    gkeys.forEach(function(k){
      if(k.indexOf(UPLOAD_PREFIX)===0) return;
      var v = get.call(ls, g+k);
      put.call(ls, backup+k, v);
      if(get.call(ls, p+k)===null) put.call(ls, p+k, v);
      if(get.call(ls, p+k)!==v) throw new Error("COPY_VERIFY");
    });
    gkeys.forEach(function(k){ if(k.indexOf(UPLOAD_PREFIX)!==0) del.call(ls, g+k); });
    var n = eventCount(graw);
    ctlPut(ls, HANDOFF, JSON.stringify({to:sc, at:stamp, events:n, backup:backup}));
    if(n) setNotice("로그인 전에 적은 기록 "+n+"건을 이 계정으로 옮겼어요.");
  }

  var scope = identity();
  var legacyView = false;
  try{
    if(scope.indexOf("account:")===0){ var sNow = session(); if(sNow) ctlPut(ls, PIN, sNow.user_id); }
    if(scope!=="invalid"){ migrateLegacy(scope); handoffGuest(scope); }
    var lst = parse(ctlGet(ls, LEGACY));
    legacyView = !!(lst && lst.status==="waiting" && scope==="guest");
  }catch(e){
    /* 옮기다 실패하면 예전 칸을 그대로 쓴다(업데이트 전과 같은 동작, 빈 화면보다 낫다). 예전 칸은 지우지 않았다. */
    legacyView = true;
    try{ console.warn("account-scope migration failed", e); }catch(_){}
  }
  /* 클라우드를 쓰던 기기인데 아직 아무도 로그인하지 않았으면, 첫 로그인 때까지 예전 칸을 업데이트 전처럼 쓴다.
     첫 로그인 계정이 그 사이 기록까지 이어받는다. */
  var prefix = legacyView ? OLD : prefixOf(scope);

  var locked = false;
  function invalidate(){
    if(locked) return;
    locked = true;
    try{ document.documentElement.style.visibility = "hidden"; }catch(e){}
    try{ location.reload(); }catch(e){}
  }
  function valid(){
    if(locked || scope==="invalid") return false;
    var now = identity();
    if(now!==scope){
      /* 같은 계정이 다시 로그인한 것은 칸이 같다. 손님 → 계정, 계정 → 다른 계정, 계정 → 손님(직접 로그아웃)만 다시 연다. */
      invalidate(); return false;
    }
    return true;
  }
  function assert(){ if(!valid()) throw new Error("ACCOUNT_CHANGED"); }
  function route(st, k){
    k = String(k);
    if(GLOBAL[k]) return ctlName(st, k);
    assert();
    return prefix + k;
  }
  function scoped(st){ return st===ls || st===ss; }
  S.getItem = function(k){ return scoped(this) ? get.call(this, route(this, k)) : get.call(this, k); };
  S.setItem = function(k, v){ return scoped(this) ? put.call(this, route(this, k), v) : put.call(this, k, v); };
  S.removeItem = function(k){ return scoped(this) ? del.call(this, route(this, k)) : del.call(this, k); };
  S.clear = function(){
    if(!scoped(this)) return clr.call(this);
    assert();
    var me = this;
    rawKeys(this).filter(function(n){ return n.indexOf(prefix)===0; }).forEach(function(n){ del.call(me, n); });
  };
  /* 키 나열은 이 칸 안만 보이게 한다(앱은 쓰지 않지만 다른 칸이 새지 않도록). */
  S.key = function(i){
    if(!scoped(this)) return key.call(this, i);
    assert();
    var list = rawKeys(this).filter(function(n){ return n.indexOf(prefix)===0 && (prefix!==OLD || n.indexOf(V2)!==0); })
      .map(function(n){ return n.slice(prefix.length); });
    return list[i]===undefined ? null : list[i];
  };

  window.addEventListener("storage", function(e){
    if(e.key===null || e.key===OLD+SESSION || e.key===OLD+REMEMBER || e.key===OLD+PIN) valid();
    /* 같은 계정의 다른 탭이 기록을 바꿨다: 낡은 메모리로 덮어쓰지 않도록 다시 연다. */
    if(e.key===prefix+LOG) invalidate();
  });
  window.addEventListener("pageshow", function(){ valid(); });
  try{ document.addEventListener("visibilitychange", function(){ if(document.visibilityState==="visible") valid(); }); }catch(e){}

  function uidOf(sc){ return sc.indexOf("account:")===0 ? sc.slice(8) : null; }
  window.AccountScope = Object.freeze({
    scope: scope, legacyView: legacyView, valid: valid, assert: assert, session: session,
    uid: function(){ return uidOf(scope); },
    afterSessionChange: function(){
      var s = session();
      if(s && typeof s.user_id==="string" && UID_RE.test(s.user_id)) try{ ctlPut(ls, PIN, s.user_id); }catch(e){}
      return valid();
    },
    /* 사용자가 '로그아웃'을 직접 눌렀을 때만: 다음부터 손님 칸. 이 계정 기록은 지우지 않는다. */
    forgetAccount: function(){ try{ ctlDel(ls, PIN); }catch(e){} },
    legacyState: function(){ return parse(ctlGet(ls, LEGACY)); },
    /* 보류된 예전 기록(여러 계정이 쓴 기기): 사용자가 확인한 뒤에만 지금 계정 칸으로 복사한다. */
    legacyRaw: function(){ assert(); return get.call(ls, OLD+LOG); },
    adoptLegacy: function(){
      assert();
      var st = parse(ctlGet(ls, LEGACY));
      var uid = uidOf(scope);
      if(!uid || !st || st.status!=="held" || st.owner) throw new Error("NOT_HELD");
      if(get.call(ls, prefix+LOG)!==null){ var cur = get.call(ls, prefix+LOG); put.call(ls, prefix+"yakhyo_before_restore_v1", cur); }
      del.call(ls, prefix+LOG);
      var n = copyLegacy(legacyKeys(), scope, uid);
      st.owner = scope; st.adopted_by_user = true; st.adopted_at = Date.now();
      ctlPut(ls, LEGACY, JSON.stringify(st));
      return n;
    },
    takeNotice: function(){ var n = parse(ctlGet(ls, NOTICE)); try{ ctlDel(ls, NOTICE); }catch(e){} return n && n.text || ""; },
    /* 덮어쓰기(백업 불러오기·초기화) 전에 지금 칸의 기록을 별도 키에 보존한다. 실패하면 멈춘다. */
    preserveCurrent: function(){
      assert();
      var raw = localStorage.getItem(LOG);
      if(raw!==null){
        var name = "yakhyo_before_restore_v1"; /* 마지막 한 번만 보관(용량) */
        localStorage.setItem(name, raw);
        if(localStorage.getItem(name)!==raw) throw new Error("BACKUP_FAILED");
      }
    }
  });
})();
