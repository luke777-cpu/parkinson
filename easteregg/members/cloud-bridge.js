/* 약효일지 클라우드 연동(시험, B단계) — 기본 비활성.
 *
 * 원칙
 *  - 로컬 원본(localStorage "yakhyo_log_v1")에 쓰는 경로는 둘뿐이다.
 *    (1) 사용자가 고른 "원문 백업 복구" — 바이트 수·SHA-256 검증 통과 시에만.
 *    (2) 사용자가 미리보기 후 누른 "서버 기록 가져오기" — 직전 원문을 별도 키에 자동 백업(SHA-256)한 뒤,
 *        앱의 기존 저장 경로(db.events 추가 → save())로 "추가만" 한다. 기존 기록은 수정·삭제하지 않고,
 *        가져온 기록에는 cloudId를 붙여 다시 올리지 않으며, 같은 서버 기록을 두 번 가져오지 않는다.
 *  - 원격에는 사용자가 미리보기 후 고른 복약·상태·생활 이벤트만 추가한다. 자유 메모·사용자 정의
 *    텍스트는 보내지 않는다. 약 목록·알림·질문·설정은 브라우저에 둔다.
 *  - 로컬 편집·삭제는 원격에 자동 전파하지 않고, 원격 기록은 별도 읽기 영역에만 보여준다.
 *  - 로그인 실패·오프라인·한도 초과여도 로컬 기록·조회는 그대로 동작한다(이 파일의 오류는 여기서 끝난다).
 *  - 세션 토큰: '이 기기에서 로그인 유지'(기본 켬)면 localStorage, 끄면 sessionStorage(이 탭)에만 둔다.
 *    공개 설정에는 Supabase URL과 publishable key만 있다.
 *  - 허용 값 목록은 supabase/migrations/*_diary_bridge.sql, workers/mcp/src/schema.ts와 같다
 *    (tests/bridge-schema-sync.test.js가 대조).
 */
(function(){
"use strict";

var scope = window.AccountScope;
if(!scope) throw new Error("ACCOUNT_SCOPE_REQUIRED");
/* 계정 칸이 바뀌어 화면을 다시 열 때, 다음 화면에 보여 줄 안내(이 탭에만, 한 번). */
var PENDING_KEY = "yakhyo_cloud_pending_ui_v1";
function setPending(o){ try{ sessionStorage.setItem(PENDING_KEY, JSON.stringify(o)); }catch(e){} }
function takePending(){ var o=null; try{ o=JSON.parse(sessionStorage.getItem(PENDING_KEY)); sessionStorage.removeItem(PENDING_KEY); }catch(e){} return o; }
function confirmLogout(){
  return confirm(tr("로그아웃하면 이 기기에서 손님 화면으로 바뀌어요. 이 계정의 기록은 지우지 않고, 같은 계정으로 다시 로그인하면 그대로 보여요. 로그아웃할까요?",
    "Signing out switches this device to a guest view. This account's records stay and come back when you sign in again. Sign out?"));
}
var LOCAL_KEY = "yakhyo_log_v1";
var ENABLED_KEY = "yakhyo_cloud_enabled_v1";
var IDMAP_KEY = "yakhyo_cloud_idmap_v1";
var UPLOAD_KEY_PREFIX = "yakhyo_cloud_upload_v1:";
var SESSION_KEY = "yakhyo_cloud_session_v1";
var REMEMBER_KEY = "yakhyo_cloud_remember_v1"; /* "0"이면 이 탭에만(로그인 유지 끔) */
var BACKUP_FORMAT = "yakhyo-raw-backup";
var BACKUP_FORMAT_VERSION = 1;
var BATCH_SIZE = 100;
var IMPORT_BACKUP_KEY = "yakhyo_log_v1_before_cloud_import";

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
var LEGACY_ID_RE = /^[A-Za-z0-9_.:-]{1,64}$/;

function tr(ko, en){ try{ return (typeof currentLang==="function" && currentLang()==="en") ? en : ko; }catch(e){ return ko; } }
function esc(s){ return String(s==null?"":s).replace(/[&<>"']/g, function(c){ return {"&":"&amp;","<":"&lt;",">":"&gt;","\"":"&quot;","'":"&#39;"}[c]; }); }
function cfg(){ var c = window.YAKHYO_CLOUD_CONFIG || {}; return { url: String(c.supabaseUrl||"").replace(/\/+$/,""), key: String(c.publishableKey||""), prod: c.stage==="prod" }; }
function cardTitle(){ return cfg().prod ? tr("클라우드 연동","Cloud sync") : tr("클라우드 연동 (시험)","Cloud sync (beta)"); }
function serverWord(ko){ return cfg().prod ? (ko ? "약효일지 서버(Supabase, 서울)" : "the Yakhyo server (Supabase, Seoul)") : (ko ? "시험 서버(Supabase)" : "a test server (Supabase)"); }
function configured(){ var c=cfg(); return /^https?:\/\//.test(c.url) && /^sb_publishable_/.test(c.key); }
function isEnabled(){ try{ return localStorage.getItem(ENABLED_KEY)==="1"; }catch(e){ return false; } }

/* ---------- 바이트·해시 ---------- */
function utf8Bytes(s){ return new TextEncoder().encode(s); }
function sha256Hex(s){
  var subtle = (window.crypto && window.crypto.subtle);
  if(!subtle) return Promise.reject(new Error("crypto.subtle unavailable"));
  return subtle.digest("SHA-256", utf8Bytes(s)).then(function(buf){
    return Array.prototype.map.call(new Uint8Array(buf), function(b){ return ("0"+b.toString(16)).slice(-2); }).join("");
  });
}

/* ---------- 원문 백업·복구 ---------- */
function makeRawBackup(){
  var raw = localStorage.getItem(LOCAL_KEY);
  if(raw==null) return Promise.reject(new Error("NO_LOCAL_DATA"));
  return sha256Hex(raw).then(function(h){
    return { format: BACKUP_FORMAT, format_version: BACKUP_FORMAT_VERSION, storage_key: LOCAL_KEY,
      account_scope:scope.scope, created_at: new Date().toISOString(), byte_length: utf8Bytes(raw).length, sha256: h, raw: raw };
  });
}
/* 검증만 한다. 통과해야 restoreRawBackup이 쓴다. */
function verifyRawBackup(text){
  var b;
  try{ b = JSON.parse(text); }catch(e){ return Promise.resolve({ok:false, reason:"JSON_PARSE"}); }
  if(!b || b.format!==BACKUP_FORMAT) return Promise.resolve({ok:false, reason:"FORMAT"});
  if(b.format_version!==BACKUP_FORMAT_VERSION) return Promise.resolve({ok:false, reason:"FORMAT_VERSION"});
  if(b.storage_key!==LOCAL_KEY) return Promise.resolve({ok:false, reason:"STORAGE_KEY"});
  /* 다른 계정 칸에서 만든 백업은 막는다. 계정 표시가 없는 예전 백업은 화면에서 한 번 더 확인받고 지금 칸으로 복구한다. */
  if(b.account_scope!==undefined && b.account_scope!==scope.scope) return Promise.resolve({ok:false, reason:"OTHER_ACCOUNT_BACKUP"});
  if(typeof b.raw!=="string") return Promise.resolve({ok:false, reason:"RAW_MISSING"});
  if(utf8Bytes(b.raw).length!==b.byte_length) return Promise.resolve({ok:false, reason:"BYTE_LENGTH"});
  return sha256Hex(b.raw).then(function(h){
    if(h!==b.sha256) return {ok:false, reason:"SHA256"};
    var d; try{ d=JSON.parse(b.raw); }catch(e){ return {ok:false, reason:"RAW_JSON"}; }
    if(!d || !Array.isArray(d.events)) return {ok:false, reason:"RAW_SHAPE"};
    return {ok:true, backup:b, eventCount:d.events.length, untagged:b.account_scope===undefined};
  });
}
function restoreRawBackup(text){
  return verifyRawBackup(text).then(function(v){
    if(!v.ok) return v;
    scope.assert(); scope.preserveCurrent();
    localStorage.setItem(LOCAL_KEY, v.backup.raw);
    var back = localStorage.getItem(LOCAL_KEY);
    if(back===v.backup.raw && typeof load==="function" && typeof db!=="undefined")db=load();
    return back===v.backup.raw ? {ok:true, eventCount:v.eventCount} : {ok:false, reason:"WRITE_VERIFY"};
  });
}

/* ---------- 로컬 이벤트 → 원격 형식 (값을 추정해 채우지 않는다) ---------- */
function isNum(v){ return typeof v==="number" && isFinite(v); }
function inList(v, list){ return typeof v==="string" && list.indexOf(v)>=0; }
function sourceTz(){
  try{ var z=Intl.DateTimeFormat().resolvedOptions().timeZone; if(z && /^[A-Za-z0-9_+\/-]{1,64}$/.test(z)) return z; }catch(e){}
  return "Asia/Seoul";
}
function enumArray(v, list, max){
  if(v==null) return {ok:true, value:undefined};
  if(!Array.isArray(v)) return {ok:false};
  if(!v.length) return {ok:true, value:undefined};
  if(v.length>max) return {ok:false};
  for(var i=0;i<v.length;i++){ if(!inList(v[i], list)) return {ok:false}; }
  var uniq = v.filter(function(x,i){ return v.indexOf(x)===i; });
  return {ok:true, value:uniq};
}
/* 반환: {ok:true, kind, payload, excludedText:boolean} | {ok:false, reason} */
function convertEvent(e){
  if(!e || typeof e!=="object") return {ok:false, reason:"shape"};
  if(!isNum(e.ts) || e.ts < Date.UTC(2000,0,1) || e.ts > Date.now() + 86400000) return {ok:false, reason:"time"};
  var excluded = !!((e.memo && String(e.memo).trim()) || (e.customSymptom && String(e.customSymptom).trim()) || (e.exTypeCustom && String(e.exTypeCustom).trim()));
  var p = {}, a;
  if(e.type==="med"){
    var drug = typeof e.drug==="string" ? e.drug.trim() : "";
    if(!drug || drug.length>80 || /[\u0000-\u001f\u007f]/.test(drug)) return {ok:false, reason:"drug"};
    p.drug = drug;
    var d = e.dose;
    if(d===null || d===undefined || d==="") { /* 용량 없음 — 비워 둔다 */ }
    else if(isNum(d) && d>0 && d<=5000) p.dose_mg = d;
    else if(typeof d==="string" && /^\d+(\.\d+)?$/.test(d.trim()) && +d>0 && +d<=5000) p.dose_mg = +d;
    else return {ok:false, reason:"dose_unit"};
    return {ok:true, kind:"med", payload:p, excludedText:excluded};
  }
  if(e.type==="state"){
    if(!inList(e.state, SCHEMA.STATE_VALUES)) return {ok:false, reason:"state"};
    p.state = e.state;
    if(e.output!=null){ if(!isNum(e.output)||e.output<0||e.output>100) return {ok:false, reason:"output"}; p.output=e.output; }
    if(e.trend!=null){ if(!inList(e.trend, SCHEMA.TREND_VALUES)) return {ok:false, reason:"trend"}; p.trend=e.trend; }
    if(e.gait!=null){ if(!isNum(e.gait)||e.gait<0||e.gait>10) return {ok:false, reason:"gait"}; p.gait=e.gait; }
    if(e.dysk!=null){ if(!isNum(e.dysk)||e.dysk<0||e.dysk>10) return {ok:false, reason:"dysk"}; p.dysk=e.dysk; }
    a = enumArray(e.symptoms, SCHEMA.SYMPTOM_VALUES, 8); if(!a.ok) return {ok:false, reason:"symptoms"}; if(a.value) p.symptoms=a.value;
    return {ok:true, kind:"state", payload:p, excludedText:excluded};
  }
  if(e.type==="life"){
    if(!inList(e.kind, SCHEMA.LIFE_KINDS)) return {ok:false, reason:"life_kind"};
    p.kind = e.kind;
    if(e.phase!=null){ if(!inList(e.phase, SCHEMA.LIFE_PHASES)) return {ok:false, reason:"phase"}; p.phase=e.phase; }
    if(e.mealType!=null){ if(!inList(e.mealType, SCHEMA.MEAL_TYPES)) return {ok:false, reason:"meal_type"}; p.meal_type=e.mealType; }
    if(e.amount!=null){ if(!inList(e.amount, SCHEMA.MEAL_AMOUNTS)) return {ok:false, reason:"amount"}; p.amount=e.amount; }
    a = enumArray(e.extras, SCHEMA.LIFE_EXTRAS, 4); if(!a.ok) return {ok:false, reason:"extras"}; if(a.value) p.extras=a.value;
    a = enumArray(e.quality, SCHEMA.SLEEP_QUALITY, 4); if(!a.ok) return {ok:false, reason:"quality"}; if(a.value) p.quality=a.value;
    if(e.exType!=null){
      if(inList(e.exType, SCHEMA.EXERCISE_TYPES)) p.ex_type=e.exType;
      else if(e.exType==="기타") excluded = true; /* 사용자 정의 종류는 자유 텍스트 — 보내지 않음 */
      else return {ok:false, reason:"ex_type"};
    }
    if(e.intensity!=null){ if(!inList(e.intensity, SCHEMA.EXERCISE_INTENSITY)) return {ok:false, reason:"intensity"}; p.intensity=e.intensity; }
    if(e.durationMin!=null){ if(!isNum(e.durationMin)||e.durationMin<0||e.durationMin>1440||Math.round(e.durationMin)!==e.durationMin) return {ok:false, reason:"duration"}; p.duration_min=e.durationMin; }
    if(e.consistency!=null){ if(!inList(e.consistency, SCHEMA.BOWEL_CONSISTENCY)) return {ok:false, reason:"consistency"}; p.consistency=e.consistency; }
    a = enumArray(e.kind==="body" ? e.symptoms : null, SCHEMA.BODY_SYMPTOMS, 12); if(!a.ok) return {ok:false, reason:"body_symptoms"}; if(a.value) p.body_symptoms=a.value;
    return {ok:true, kind:"life", payload:p, excludedText:excluded};
  }
  return {ok:false, reason:"type"};
}

function canonicalJson(v){
  if(v===null || typeof v!=="object") return JSON.stringify(v);
  if(Array.isArray(v)) return "["+v.map(canonicalJson).join(",")+"]";
  return "{"+Object.keys(v).sort().map(function(k){ return JSON.stringify(k)+":"+canonicalJson(v[k]); }).join(",")+"}";
}
function readLocalDb(){
  try{ var d = JSON.parse(localStorage.getItem(LOCAL_KEY)); return (d && Array.isArray(d.events)) ? d : {events:[]}; }catch(e){ return {events:[]}; }
}
function readIdMap(){ try{ return JSON.parse(localStorage.getItem(IDMAP_KEY)) || {}; }catch(e){ return {}; } }

/* 로컬 분류: 범위 안의 med/state/life만. 원격 조회 없이 결정 가능한 것(ID 없음·ID 중복·변환 불가)을 먼저 가른다. */
function classifyLocal(events, fromMs, toMs){
  var inRange = events.filter(function(e){ return e && !e.cloudId && (e.type==="med"||e.type==="state"||e.type==="life") && isNum(e.ts) && e.ts>=fromMs && e.ts<toMs; });
  var idCount = {};
  events.forEach(function(e){ if(e && e.id!=null) { var k=String(e.id); idCount[k]=(idCount[k]||0)+1; } });
  var idmap = readIdMap();
  var out = { candidates:[], localConflict:[], invalid:[], needsId:[], excludedText:0 };
  return Promise.all(inRange.map(function(e){
    var conv = convertEvent(e);
    if(!conv.ok){ out.invalid.push({event:e, reason:conv.reason}); return null; }
    if(conv.excludedText) out.excludedText++;
    if(e.id==null || e.id===""){
      return sha256Hex(canonicalJson(e)).then(function(fp){
        if(idmap[fp]) out.candidates.push({event:e, legacy_id:idmap[fp], conv:conv});
        else out.needsId.push({event:e, fingerprint:fp, conv:conv});
      });
    }
    var id = String(e.id);
    if(idCount[id]>1){ out.localConflict.push({event:e, reason:"duplicate_local_id"}); return null; }
    if(!LEGACY_ID_RE.test(id)){ out.invalid.push({event:e, reason:"id_format"}); return null; }
    out.candidates.push({event:e, legacy_id:id, conv:conv});
    return null;
  })).then(function(){ return out; });
}
function toItem(c){
  return { legacy_id:c.legacy_id, kind:c.conv.kind, occurred_at:new Date(c.event.ts).toISOString(), source_tz:sourceTz(), payload:c.conv.payload };
}
/* ID가 없는 항목: 사용자가 확인한 뒤 별도 가져오기 목록에 안정적인 ID를 저장(원본은 건드리지 않음) */
function assignIds(needsId){
  var m = readIdMap();
  needsId.forEach(function(n){ if(!m[n.fingerprint]) m[n.fingerprint] = "noid-" + n.fingerprint.slice(0,24); });
  localStorage.setItem(IDMAP_KEY, JSON.stringify(m));
  return m;
}

/* ---------- 서버 기록 → 앱 기록 (가져오기) ---------- */
function arr(v){ return Array.isArray(v) ? v.slice() : []; }
/* 서버 행 → 앱의 기존 이벤트 모양(addMed/addState/addLife와 같은 필드). 값을 추정해 채우지 않는다. */
function remoteToLocal(row){
  var p = row && row.payload || {}, ts = Date.parse(row && row.occurred_at);
  if(!row || !row.id || !isFinite(ts)) return null;
  var base = { id:"cloud-"+row.id, ts:ts, memo:"", cloudId:row.id, cloudSource:row.source||null };
  if(row.kind==="med"){
    if(typeof p.drug!=="string" || !p.drug) return null;
    return Object.assign(base, { type:"med", drug:p.drug, dose:isNum(p.dose_mg)?p.dose_mg:null });
  }
  if(row.kind==="state"){
    if(SCHEMA.STATE_VALUES.indexOf(p.state)<0) return null;
    return Object.assign(base, { type:"state", state:p.state,
      output:isNum(p.output)?p.output:null, trend:p.trend||null, gait:isNum(p.gait)?p.gait:null, dysk:isNum(p.dysk)?p.dysk:null, dyst:null,
      symptoms:arr(p.symptoms), customSymptom:"", riseResult:null, inputMethod:"cloud_import", retrospective:true });
  }
  if(row.kind==="life"){
    if(SCHEMA.LIFE_KINDS.indexOf(p.kind)<0) return null;
    return Object.assign(base, { type:"life", kind:p.kind, phase:p.phase||null, mealType:p.meal_type||null, protein:false,
      quality:arr(p.quality), exType:p.ex_type||null, exTypeCustom:"", intensity:p.intensity||null,
      durationMin:isNum(p.duration_min)?p.duration_min:null, amount:p.amount||null, extras:arr(p.extras),
      consistency:p.consistency||null, firstToday:false, symptoms:arr(p.body_symptoms), customSymptom:"" });
  }
  return null;
}
function sameContent(a, b){
  if(a.type!==b.type || a.ts!==b.ts) return false;
  if(a.type==="med") return String(a.drug||"").trim()===String(b.drug||"").trim() && (a.dose==null?null:+a.dose)===(b.dose==null?null:+b.dose);
  if(a.type==="state") return a.state===b.state && (a.output==null?null:a.output)===(b.output==null?null:b.output);
  if(a.type==="life") return a.kind===b.kind && (a.phase||null)===(b.phase||null) && (a.mealType||null)===(b.mealType||null);
  return false;
}
/* 서버 행 분류: new(가져올 수 있음) / already(이미 이 기기에 있음) / dupe(같은 시각·내용 기록이 있어 확인 필요) / invalid */
function classifyRemote(rows, localEvents){
  var byId = {}, byCloud = {}, idmapVals = {};
  localEvents.forEach(function(e){ if(!e) return; if(e.id!=null) byId[String(e.id)] = true; if(e.cloudId) byCloud[e.cloudId] = true; });
  var m = readIdMap(); Object.keys(m).forEach(function(k){ idmapVals[m[k]] = true; });
  var out = { add:[], already:[], dupe:[], invalid:[] };
  rows.forEach(function(r){
    if(byCloud[r.id] || byId["cloud-"+r.id]) { out.already.push({row:r}); return; }
    if(r.source==="browser_upload" && r.legacy_id && (byId[r.legacy_id] || idmapVals[r.legacy_id])) { out.already.push({row:r}); return; }
    var ev = remoteToLocal(r);
    if(!ev){ out.invalid.push({row:r}); return; }
    if(localEvents.some(function(e){ return e && sameContent(e, ev); })) { out.dupe.push({row:r, ev:ev}); return; }
    out.add.push({row:r, ev:ev});
  });
  return out;
}
/* 앱 메모리의 db(index.html의 전역)와 저장 경로를 그대로 쓴다. 직전 원문은 별도 키에 백업. */
function importLocalEvents(evs){
  if(!scope.valid()) return Promise.resolve({ok:false, reason:"ACCOUNT_CHANGED"});
  if(!evs.length) return Promise.resolve({ok:true, added:0});
  var appDb = (typeof db!=="undefined") ? db : null;
  if(!appDb || !Array.isArray(appDb.events) || typeof save!=="function") return Promise.resolve({ok:false, reason:"APP_NOT_READY"});
  var have = new Set(appDb.events.filter(Boolean).map(function(e){return e.cloudId;}).filter(Boolean));
  var fresh = evs.filter(function(e){ if(!e || !e.cloudId || have.has(e.cloudId))return false; have.add(e.cloudId); return true; });
  if(!fresh.length) return Promise.resolve({ok:true, added:0});
  var raw = localStorage.getItem(LOCAL_KEY), originalEvents=appDb.events;
  var memBefore=JSON.stringify(appDb);
  return sha256Hex(raw===null?"":raw).then(function(h){
    if(!scope.valid()) return {ok:false,reason:"ACCOUNT_CHANGED"};
    if(appDb!==db || JSON.stringify(appDb)!==memBefore || localStorage.getItem(LOCAL_KEY)!==raw)
      return {ok:false,reason:"LOCAL_CHANGED_RETRY"};
    // Every snapshot belongs to the pinned account. Keep previous restore points too.
    var next = originalEvents.concat(fresh).sort(function(a,b){return a.ts-b.ts;});
    var afterRaw=JSON.stringify(Object.assign({},appDb,{events:next}));
    var backup=JSON.stringify({account_scope:scope.scope,created_at:new Date().toISOString(),
      byte_length:utf8Bytes(raw===null?"":raw).length,sha256:h,raw:raw,after_raw:afterRaw});
    try{
      var old=localStorage.getItem(IMPORT_BACKUP_KEY);
      if(old!==null) localStorage.setItem(IMPORT_BACKUP_KEY+":"+crypto.randomUUID(),old);
      localStorage.setItem(IMPORT_BACKUP_KEY,backup);
      if(localStorage.getItem(IMPORT_BACKUP_KEY)!==backup) throw new Error("BACKUP_FAILED");
    }catch(e){return {ok:false,reason:"BACKUP_FAILED"};}
    appDb.events=next;
    try{
      save();
      if(localStorage.getItem(LOCAL_KEY)!==afterRaw) throw new Error("WRITE_VERIFY");
    }catch(e){ appDb.events=originalEvents; return {ok:false,reason:"WRITE_VERIFY"}; }
    try{if(typeof renderAll==="function")renderAll();}catch(e){}
    return {ok:true,added:fresh.length};
  }).catch(function(){return {ok:false,reason:"IMPORT_FAILED"};});
}
function undoImport(){
  if(!scope.valid())return Promise.resolve({ok:false,reason:"ACCOUNT_CHANGED"});
  var b;try{b=JSON.parse(localStorage.getItem(IMPORT_BACKUP_KEY));}catch(e){b=null;}
  if(!b || b.account_scope!==scope.scope || (b.raw!==null && typeof b.raw!=="string"))
    return Promise.resolve({ok:false,reason:"NO_OWNED_BACKUP"});
  var raw=b.raw===null?"":b.raw;
  return sha256Hex(raw).then(function(h){
    if(!scope.valid())return {ok:false,reason:"ACCOUNT_CHANGED"};
    if(h!==b.sha256 || utf8Bytes(raw).length!==b.byte_length)return {ok:false,reason:"BACKUP_CORRUPT"};
    if(localStorage.getItem(LOCAL_KEY)!==b.after_raw)return {ok:false,reason:"NEWER_RECORDS_PRESENT"};
    scope.preserveCurrent();
    if(b.raw===null)localStorage.removeItem(LOCAL_KEY);else localStorage.setItem(LOCAL_KEY,b.raw);
    localStorage.removeItem(IMPORT_BACKUP_KEY);
    // Sync memory before caller's reload; no stale write window.
    if(typeof load==="function" && typeof db!=="undefined")db=load();
    return {ok:true};
  }).catch(function(){return {ok:false,reason:"UNDO_FAILED"};});
}

/* ---------- 네트워크 ---------- */
/* 로그인 유지: 기본 켬 → 앱을 닫았다 열어도 로그인된 채로(어르신이 매번 비밀번호를 넣지 않게).
   끄면 예전처럼 이 탭에만 두어, 탭을 닫으면 로그아웃된다. */
function rememberOn(){ try{ return localStorage.getItem(REMEMBER_KEY)!=="0"; }catch(e){ return false; } }
function setRemember(on){ try{ if(on) localStorage.removeItem(REMEMBER_KEY); else localStorage.setItem(REMEMBER_KEY, "0"); }catch(e){} }
function readStored(st){ try{ return JSON.parse(st.getItem(SESSION_KEY)); }catch(e){ return null; } }
function getSession(){ return readStored(sessionStorage) || (rememberOn() ? readStored(localStorage) : null); }
function setSession(s){
  scope.assert();
  if(s && (typeof s.user_id!=="string" || !/^[A-Za-z0-9_-]{1,128}$/.test(s.user_id)))throw new Error("INVALID_ACCOUNT");
  try{ sessionStorage.removeItem(SESSION_KEY); }catch(e){}
  try{ localStorage.removeItem(SESSION_KEY); }catch(e){}
  if(s){
    var v=JSON.stringify(s), stored=false;
    if(rememberOn()){try{localStorage.setItem(SESSION_KEY,v);stored=true;}catch(e){}}
    if(!stored)sessionStorage.setItem(SESSION_KEY,v);
  }
  scope.afterSessionChange();
}
function netFetch(url, init){
  var ctrl = (typeof AbortController!=="undefined") ? new AbortController() : null;
  var t = ctrl ? setTimeout(function(){ ctrl.abort(); }, 10000) : null;
  init = init || {}; if(ctrl) init.signal = ctrl.signal;
  init.cache = "no-store";
  return fetch(url, init).finally(function(){ if(t) clearTimeout(t); });
}
function authCall(path, body){
  var c = cfg();
  return netFetch(c.url+"/auth/v1"+path, { method:"POST", headers:{ apikey:c.key, "content-type":"application/json" }, body:JSON.stringify(body) })
    .then(function(r){ return r.json().catch(function(){ return {}; }).then(function(j){ if(!r.ok) { var e=new Error("AUTH_"+r.status); e.status=r.status; e.detail=(j && (j.msg || j.error_description || j.message)) || ""; throw e; } return j; }); });
}
var CONSENT_VERSION = "2026-12-12";
function appUrl(){ return location.href.split("#")[0].split("?")[0]; }
/* 초대 가입: 서버 훅이 초대 코드·동의를 확인한다. 메일 인증이 켜져 있으면 세션 없이 돌아온다. */
function signUp(email, password, invite){
  return authCall("/signup?redirect_to="+encodeURIComponent(appUrl()), {
    email:email, password:password,
    data:{ invite_code:invite, consent_privacy:true, consent_health:true, consent_version:CONSENT_VERSION }
  }).then(function(j){
    if(j && j.access_token){ storeTokenResponse(j); return {session:true}; }
    return {session:false};
  });
}
function recoverPassword(email){ return authCall("/recover?redirect_to="+encodeURIComponent(appUrl()), {email:email}); }
function updatePassword(pw){
  return ensureSession().then(function(s){
    var c = cfg();
    return netFetch(c.url+"/auth/v1/user", { method:"PUT", headers:{ apikey:c.key, authorization:"Bearer "+s.access_token, "content-type":"application/json" }, body:JSON.stringify({password:pw}) })
      .then(function(r){ return r.json().catch(function(){ return {}; }).then(function(j){ if(!r.ok){ var e=new Error("AUTH_"+r.status); e.status=r.status; e.detail=(j && (j.msg||j.message))||""; throw e; } return j; }); });
  });
}
/* 메일 링크(가입 인증·비밀번호 재설정)로 돌아왔을 때: 주소의 #access_token을 세션으로 받고 주소에서 지운다. */
function consumeAuthRedirect(){
  var h = location.hash || "";
  if(h.indexOf("access_token=")<0 && h.indexOf("error_description=")<0) return null;
  var q = new URLSearchParams(h.replace(/^#/, ""));
  try{ history.replaceState(null, "", appUrl()); }catch(e){}
  if(q.get("error_description")) return {error:q.get("error_description")};
  if(q.get("type")==="recovery") setPending({mode:"newpw", msg:tr("새 비밀번호를 정하세요(설정 → 클라우드).","Set a new password (Settings → Cloud).")});
  else setPending({msg:tr("이메일 인증이 끝나 로그인됐어요","Email confirmed and signed in")});
  var at = q.get("access_token"), rt = q.get("refresh_token"), exp = parseInt(q.get("expires_in")||"3600",10);
  if(!at || !rt) return null;
  var claims = {}; try{ claims = JSON.parse(atob(at.split(".")[1].replace(/-/g,"+").replace(/_/g,"/"))); }catch(e){}
  setSession({ access_token:at, refresh_token:rt, expires_at:Math.floor(Date.now()/1000)+exp, user_id:claims.sub, email:claims.email });
  return {type:q.get("type")||""};
}
function storeTokenResponse(j){
  var s = { access_token:j.access_token, refresh_token:j.refresh_token, expires_at:j.expires_at, user_id:j.user && j.user.id, email:j.user && j.user.email };
  setSession(s); return s;
}
function signIn(email, password){
  scope.assert();
  return authCall("/token?grant_type=password", {email:email,password:password}).then(function(j){
    scope.assert();
    var sess={ access_token:j.access_token,refresh_token:j.refresh_token,expires_at:j.expires_at,user_id:j.user&&j.user.id,email:j.user&&j.user.email };
    if(!sess.user_id)throw new Error("INVALID_ACCOUNT");
    var c=cfg();
    return netFetch(c.url+"/rest/v1/diary_agent_links?select=agent_id&agent_id=eq."+encodeURIComponent(sess.user_id)+"&limit=1",{method:"GET",headers:{apikey:c.key,authorization:"Bearer "+sess.access_token}}).then(function(r){
      if(!r.ok)throw new Error("ACCOUNT_TYPE_CHECK_FAILED");
      return r.json();
    }).then(function(rows){ sess.is_agent=!!(rows&&rows.length); }, function(){ /* 확인 실패해도 로그인은 진행(예전과 같음). 서버가 승인·업로드를 막는다. */ })
    .then(function(){
      scope.assert();
      if(scope.scope!=="account:"+sess.user_id) setPending({msg:tr("로그인했어요","Signed in")});
      setSession(sess); return sess;
    });
  });
}
function ensureSession(){
  if(!scope.valid())return Promise.reject(new Error("ACCOUNT_CHANGED"));
  var s=getSession();
  if(!s || scope.scope!=="account:"+s.user_id)return Promise.reject(Object.assign(new Error("NO_SESSION"),{status:401}));
  if(s.expires_at && s.expires_at*1000>Date.now()+60000)return Promise.resolve(s);
  return authCall("/token?grant_type=refresh_token",{refresh_token:s.refresh_token}).then(function(j){
    scope.assert();
    var current=getSession();if(!current || current.user_id!==s.user_id)throw new Error("ACCOUNT_CHANGED");
    if(j.user && j.user.id!==s.user_id)throw new Error("ACCOUNT_CHANGED");
    if(current.refresh_token!==s.refresh_token)return current;
    var n={access_token:j.access_token,refresh_token:j.refresh_token,expires_at:j.expires_at,user_id:s.user_id,email:s.email,is_agent:s.is_agent};
    setSession(n);return n;
  }).catch(function(e){
    scope.assert();
    var n=getSession();
    if(n && n.user_id===s.user_id && n.refresh_token!==s.refresh_token && n.expires_at*1000>Date.now()+60000)return n;
    if(e.status>=400&&e.status<500)setSession(null);
    throw e;
  });
}
/* opts.forget: 사용자가 '로그아웃'을 직접 눌렀을 때만 true → 다음부터 손님 칸(이 계정 기록은 지우지 않음).
   클라우드 끄기·로그인 만료는 마지막 계정 칸에 머문다. */
function signOut(opts){
  var s = getSession(), c = cfg();
  if(opts && opts.forget){ scope.forgetAccount(); setPending({msg:tr("로그아웃했어요. 같은 계정으로 다시 로그인하면 이 기기 기록이 그대로 보여요.","Signed out. Sign in with the same account to see this device's records again.")}); }
  setSession(null);
  if(!s || !configured()) return Promise.resolve();
  return netFetch(c.url+"/auth/v1/logout", { method:"POST", headers:{ apikey:c.key, authorization:"Bearer "+s.access_token } }).catch(function(){});
}
function api(method, path, body){
  if(!scope.valid())return Promise.reject(new Error("ACCOUNT_CHANGED"));
  return ensureSession().then(function(s){
    scope.assert(); if(scope.scope!=="account:"+s.user_id)throw new Error("ACCOUNT_CHANGED");
    var c = cfg();
    return netFetch(c.url+"/rest/v1"+path, { method:method, headers:{ apikey:c.key, authorization:"Bearer "+s.access_token, "content-type":"application/json", accept:"application/json" }, body: body===undefined?undefined:JSON.stringify(body) })
      .then(function(r){ return r.text().then(function(t){ var j=null; try{ j=t?JSON.parse(t):null; }catch(e){}
        scope.assert(); if(scope.scope!=="account:"+s.user_id)throw new Error("ACCOUNT_CHANGED");
        if(!r.ok){ var err=new Error((j&&j.message)||("HTTP_"+r.status)); err.status=r.status; throw err; } return j; }); });
  });
}
function errText(e){
  if(!e) return tr("알 수 없는 오류","Unknown error");
  if(e.name==="AbortError" || e.name==="TypeError") return tr("연결할 수 없어요. 로컬 기록은 그대로예요.","Can't connect. Local records still work.");
  if(e.status===401 || e.message==="NO_SESSION") return tr("로그인이 필요해요","Please sign in");
  if(/AUTH_/.test(e.message) && e.detail && !/invalid login credentials/i.test(e.detail)) return e.detail;
  if(e.status===400 && /AUTH_/.test(e.message)) return tr("이메일 또는 비밀번호를 확인하세요","Check email or password");
  if(e.status===403) return tr("권한이 없어요","Not allowed");
  if(e.status===409) return tr("같은 요청 키로 다른 내용이 이미 보내졌어요. 업로드 계획을 다시 만드세요.","Request key conflict. Rebuild the upload plan.");
  if(e.status===429) return tr("요청 한도를 넘었어요. 잠시 후 다시 시도하세요.","Rate limited. Try later.");
  if(e.status>=500) return tr("서버가 응답하지 않아요. 로컬 기록은 그대로예요.","Server unavailable. Local records still work.");
  return tr("요청이 실패했어요","Request failed");
}

/* ---------- 업로드 계획·실행(재개 가능) ---------- */
function uploadKey(uid){ return UPLOAD_KEY_PREFIX + uid; }
function readUpload(uid){ try{ return JSON.parse(localStorage.getItem(uploadKey(uid))) || null; }catch(e){ return null; } }
function writeUpload(uid, st){ localStorage.setItem(uploadKey(uid), JSON.stringify(st)); }
function randomKey(){
  var a = new Uint8Array(12); window.crypto.getRandomValues(a);
  return "imp-" + Array.prototype.map.call(a, function(b){ return ("0"+b.toString(16)).slice(-2); }).join("");
}
function makePlan(uid, items){
  scope.assert(); if(scope.scope!=="account:"+uid)throw new Error("ACCOUNT_CHANGED");
  var batches = [];
  for(var i=0;i<items.length;i+=BATCH_SIZE) batches.push({ request_key:randomKey(), items:items.slice(i,i+BATCH_SIZE), status:"pending", results:null });
  var st = { created_at:new Date().toISOString(), batches:batches };
  writeUpload(uid, st); return st;
}
/* 대기 중인 배치를 같은 요청 키·같은 항목으로 순서대로 보낸다. 중간 실패 시 그 지점에서 멈추고 다음에 재개. */
function runPlan(uid, onProgress){
  if(!scope.valid() || scope.scope!=="account:"+uid)return Promise.reject(new Error("ACCOUNT_CHANGED"));
  var st = readUpload(uid); if(!st) return Promise.resolve(null);
  var i = 0;
  function next(){
    scope.assert();
    while(i<st.batches.length && st.batches[i].status==="done") i++;
    if(i>=st.batches.length) return Promise.resolve(st);
    var b = st.batches[i];
    return api("POST", "/rpc/import_diary_events", { p_request_key:b.request_key, p_items:b.items }).then(function(res){
      b.status = "done"; b.results = res; delete b.error; writeUpload(uid, st);
      if(onProgress) onProgress(st);
      i++; return next();
    }, function(e){ b.status = "error"; b.error = e.status||"network"; writeUpload(uid, st); throw e; });
  }
  return next();
}
function summarizePlan(st){
  var s = {inserted:0, already:0, conflict:0, invalid:0, pending:0};
  (st && st.batches || []).forEach(function(b){
    if(b.status!=="done"){ s.pending += b.items.length; return; }
    (b.results||[]).forEach(function(r){ if(s[r.result]!=null) s[r.result]++; });
  });
  return s;
}

/* ---------- UI ---------- */
var ui = { preview:null, msg:"", busy:false, mode:"login" };
function el(id){ return document.getElementById(id); }
function fmtKst(iso){
  var d = new Date(Date.parse(iso) + 9*3600000);
  function p(n){ return ("0"+n).slice(-2); }
  return d.getUTCFullYear()+"-"+p(d.getUTCMonth()+1)+"-"+p(d.getUTCDate())+" "+p(d.getUTCHours())+":"+p(d.getUTCMinutes());
}
function kindLabel(kind){ return kind==="med"?tr("복약","Medication"):kind==="state"?tr("상태","State"):kind==="life"?tr("생활","Daily life"):kind; }
/* 화면 표시는 앱의 기존 이름표(stateName·lifeLabel·tagLabel)를 그대로 쓴다. 저장 값은 바꾸지 않는다. */
function payloadText(kind, p){
  p = p || {};
  function st(k){ try{ return typeof stateName==="function" ? stateName(k) : k; }catch(e){ return k; } }
  function lf(k){ try{ return typeof lifeLabel==="function" ? lifeLabel(k) : k; }catch(e){ return k; } }
  function tg(k){ try{ return typeof tagLabel==="function" ? tagLabel(k) : k; }catch(e){ return k; } }
  var body;
  if(kind==="med") body = (p.drug||"") + (p.dose_mg!=null ? " "+p.dose_mg+"mg" : "");
  else if(kind==="state") body = st(p.state||"") + (p.output!=null ? " · "+tr("출력","output")+" "+p.output : "");
  else if(kind==="life"){
    var ph = p.phase==="nap" ? tr("낮잠","Nap") : p.phase==="start" ? (p.kind==="sleep"?tr("취침","Bedtime"):tr("시작","Start")) : p.phase==="end" ? (p.kind==="sleep"?tr("기상","Wake up"):tr("종료","End")) : null;
    body = [lf(p.kind), ph, p.meal_type&&tg(p.meal_type), p.ex_type&&tg(p.ex_type), p.amount&&tg(p.amount)].filter(Boolean).join(" · ");
  } else body = "";
  return kindLabel(kind) + " · " + body;
}
/* 결과는 카드 아래 상태줄과 함께 앱의 기존 토스트로도 알린다(누른 버튼에서 먼 곳만 바뀌면 반응을 놓친다). */
function setMsg(t){ ui.msg = t; var m = el("cbMsg"); if(m) m.textContent = t; try{ if(t && typeof toast==="function") toast(t.length>30 ? t.split(/\. |\(/)[0] : t); }catch(e){} } /* 토스트는 한 줄이라 첫 문장만, 전체 문장은 카드 상태줄에 */
function todayIso(offsetDays){ var d=new Date(Date.now()+9*3600000+(offsetDays||0)*86400000); return d.toISOString().slice(0,10); }
function kstStart(dateStr){ return Date.parse(dateStr+"T00:00:00+09:00"); }

function render(){
  if(!scope.valid())return;
  var host = el("cloudBridgeCard"); if(!host) return;
  if(!configured()){
    host.innerHTML = '<div class="li"><div class="grow"><div class="name">'+cardTitle()+'</div><div class="meta">'+tr("이 빌드에는 클라우드 설정이 없어 꺼져 있어요. 기록은 이 기기에만 저장됩니다.","Not configured in this build. Records stay on this device.")+'</div></div></div>' + backupRowHtml();
    bindBackup(); return;
  }
  var on = isEnabled(), s = getSession();
  var h = '<div class="li"><div class="grow"><div class="name">'+cardTitle()+'</div><div class="meta">'+
    tr("켜고 로그인하면 미리보기에서 고른 복약·상태·생활 기록만 "+serverWord(true)+"에 저장할 수 있어요. 자동으로 보내지는 기록은 없고, 메모·약 목록·알림·설정은 보내지 않아요. 연결한 AI 에이전트는 여기 저장된 기록을 읽고 추가 요청을 보낼 수 있어요(확정은 승인할 때만. ④에서 '바로 기록'을 켠 AI는 한도 안에서 바로 기록되고 24시간 안에 ⑥에서 취소할 수 있어요). 로그인해 두면 AI 기록은 이 기기 기록에 자동으로 추가돼요.","When on and signed in, only the med/state/life records you pick in the preview can be stored on "+serverWord(false)+". Nothing is sent automatically; notes, med list, reminders and settings are never sent. A linked AI agent can read the stored records and send add requests (confirmed only when you approve, unless you turn on direct recording for that AI in ④ — undo within 24h in ⑥). While signed in, AI records are added to this device automatically.")+' <a href="privacy.html" target="_blank" rel="noopener">'+tr("개인정보 처리방침","Privacy policy")+'</a>'+
    '</div></div><button class="btn ghost" id="cbToggle" style="width:auto">'+(on?tr("끄기","Turn off"):tr("켜기","Turn on"))+'</button></div>';
  h += backupRowHtml();
  h += legacyRowHtml();
  if(on){
    if(!s){
      if(ui.mode==="signup"){
        h += '<div class="li" style="flex-wrap:wrap; gap:6px"><div class="name" style="width:100%">'+tr("초대 코드로 가입","Sign up with invite code")+'</div>'+
          '<input id="cbSuEmail" type="email" autocomplete="username" placeholder="'+tr("이메일","Email")+'" style="flex:1; min-width:160px">'+
          '<input id="cbSuPw" type="password" autocomplete="new-password" placeholder="'+tr("비밀번호(12자 이상)","Password (12+ chars)")+'" style="flex:1; min-width:140px">'+
          '<input id="cbSuPw2" type="password" autocomplete="new-password" placeholder="'+tr("비밀번호 확인","Confirm password")+'" style="flex:1; min-width:140px">'+
          '<input id="cbSuCode" type="text" autocomplete="off" placeholder="'+tr("초대 코드","Invite code")+'" style="flex:1; min-width:120px; text-transform:uppercase"></div>'+
          '<div class="li" style="flex-wrap:wrap; gap:6px"><label style="display:flex; gap:8px; align-items:flex-start"><input id="cbSuConsentP" type="checkbox" style="width:auto; margin-top:3px"><span class="meta">'+
          tr("[필수] 개인정보 수집·이용 동의 — 항목: 이메일, 비밀번호(암호화 저장), 접속 기록. 목적: 회원 확인, 로그인, 문의 응대. 보관: 탈퇴 시 즉시 삭제. 동의하지 않을 수 있지만 그러면 가입할 수 없어요.",
             "[Required] Consent to collect personal information — email, password (stored hashed), access logs; for sign-in and support; deleted when you leave.")+
          '</span></label>'+
          '<label style="display:flex; gap:8px; align-items:flex-start"><input id="cbSuConsent" type="checkbox" style="width:auto; margin-top:3px"><span class="meta">'+
          tr("[필수] 건강정보(민감정보) 처리 동의 — 항목: 내가 올리거나 내가 승인·허용한 AI가 기록한 복약·상태·생활 기록. 목적: 기록 보관, 내가 연결한 AI의 조회·기록 요청. 보관: 탈퇴 시 즉시 삭제. 동의하지 않을 수 있지만 그러면 클라우드 기능을 쓸 수 없어요.",
             "[Required] Consent to process health (sensitive) information — medication/state/life records you upload or AIs you allow record; stored and shown to AIs you link; deleted when you leave.")+
          '</span></label>'+
          '<div class="meta" style="width:100%">'+tr("만 14세 미만은 가입할 수 없어요. 기록과 요약은 참고용이며 진단이나 처방을 대신하지 않아요. 약을 바꿀 때는 주치의와 상의하세요.",
             "Not for under-14s. Records and summaries are for reference only and do not replace diagnosis or prescriptions.")+
          ' <a href="privacy.html" target="_blank" rel="noopener">'+tr("처리방침","Privacy policy")+'</a></div></div>'+
          '<div class="li" style="gap:6px"><button class="btn" id="cbSignup" style="width:auto">'+tr("가입","Sign up")+'</button><button class="btn ghost" id="cbToLogin" style="width:auto">'+tr("로그인으로","Back to sign in")+'</button></div>';
      } else if(ui.mode==="recover"){
        h += '<div class="li" style="flex-wrap:wrap; gap:6px"><div class="name" style="width:100%">'+tr("비밀번호 재설정 메일 받기","Get a password reset email")+'</div>'+
          '<input id="cbRcEmail" type="email" autocomplete="username" placeholder="'+tr("가입한 이메일","Your email")+'" style="flex:1; min-width:160px">'+
          '<button class="btn" id="cbRecover" style="width:auto">'+tr("메일 보내기","Send")+'</button><button class="btn ghost" id="cbToLogin" style="width:auto">'+tr("로그인으로","Back")+'</button></div>';
      } else {
        h += '<div class="li" style="flex-wrap:wrap; gap:6px"><input id="cbEmail" type="email" autocomplete="username" placeholder="email" style="flex:1; min-width:140px">'+
          '<input id="cbPw" type="password" autocomplete="current-password" placeholder="password" style="flex:1; min-width:120px">'+
          '<button class="btn" id="cbLogin" style="width:auto">'+tr("로그인","Sign in")+'</button>'+
          '<label style="display:flex; gap:6px; align-items:center; width:100%"><input id="cbRemember" type="checkbox" style="width:auto"'+(rememberOn()?' checked':'')+'><span class="meta">'+
          tr("이 기기에서 로그인 유지 (여럿이 쓰는 기기라면 끄세요)","Stay signed in on this device (turn off on shared devices)")+'</span></label></div>'+
          '<div class="li" style="gap:6px"><button class="btn ghost" id="cbToSignup" style="width:auto">'+tr("초대 코드로 가입","Sign up with invite")+'</button><button class="btn ghost" id="cbToRecover" style="width:auto">'+tr("비밀번호를 잊었어요","Forgot password")+'</button></div>';
      }
    } else {
      h += '<div class="li"><div class="grow"><div class="meta">'+tr("로그인됨","Signed in")+': '+esc(s.email||"")+'</div></div><button class="btn ghost" id="cbLogout" style="width:auto">'+tr("로그아웃","Sign out")+'</button></div>';
      if(ui.mode==="newpw"){
        h += '<div class="li" style="flex-wrap:wrap; gap:6px"><div class="name" style="width:100%">'+tr("새 비밀번호 정하기","Set a new password")+'</div>'+
          '<input id="cbNpw" type="password" autocomplete="new-password" placeholder="'+tr("새 비밀번호(12자 이상)","New password (12+)")+'" style="flex:1; min-width:140px">'+
          '<input id="cbNpw2" type="password" autocomplete="new-password" placeholder="'+tr("확인","Confirm")+'" style="flex:1; min-width:140px">'+
          '<button class="btn" id="cbNewPw" style="width:auto">'+tr("저장","Save")+'</button></div>';
      }
      if(s.is_agent){
        h += '<div class="li" id="cbAgentNotice"><div class="grow"><div class="name">'+tr("이 계정은 AI 에이전트 전용이에요","This is an AI-agent-only account")+'</div><div class="meta">'+
          tr("승인·기록 올리기·연결 관리는 본인(사용자) 계정으로 로그인해야 해요. 로그아웃 후 다시 로그인하세요.","Approving, uploading and managing links need your own (user) account. Sign out and sign in again.")+'</div></div></div>';
        h += '<div class="meta" id="cbMsg" role="status" style="padding:8px 12px">'+esc(ui.msg)+'</div>';
        host.innerHTML = h; bindBackup();
        var lo0 = el("cbLogout"); if(lo0) lo0.onclick = function(){ if(!confirmLogout()) return; signOut({forget:true}).then(function(){ setMsg(""); render(); }); };
        var t0 = el("cbToggle"); if(t0) t0.onclick = function(){ localStorage.removeItem(ENABLED_KEY); signOut(); render(); };
        return;
      }
      h += '<div class="li" style="flex-wrap:wrap; gap:6px"><div class="name" style="width:100%">'+tr("① 기록 올리기(미리보기 후 선택)","① Upload (preview first)")+'</div>'+
        '<input id="cbFrom" type="date" value="'+todayIso(-6)+'"> ~ <input id="cbTo" type="date" value="'+todayIso(0)+'">'+
        '<button class="btn ghost" id="cbPreview" style="width:auto">'+tr("미리보기","Preview")+'</button></div><div id="cbPreviewBox"></div>';
      h += '<div class="li" style="flex-wrap:wrap; gap:6px"><div class="name" style="width:100%">'+tr("② 에이전트 추가 요청 승인","② Approve agent requests")+'</div><button class="btn ghost" id="cbPending" style="width:auto">'+tr("요청 불러오기","Load requests")+'</button></div><div id="cbPendingBox"></div>';
      h += '<div class="li" style="flex-wrap:wrap; gap:6px"><div class="name" style="width:100%">'+tr("③ 공유된 기록 보기(원격, 읽기 전용)","③ Shared records (remote, read-only)")+'</div><input id="cbDay" type="date" value="'+todayIso(0)+'"><button class="btn ghost" id="cbRemote" style="width:auto">'+tr("보기","View")+'</button></div><div id="cbRemoteBox"></div>';
      h += '<div class="li" style="flex-wrap:wrap; gap:6px"><div class="name" style="width:100%">'+tr("④ 연결된 AI","④ Linked AIs")+'</div><button class="btn ghost" id="cbLinks" style="width:auto">'+tr("연결 보기","Show links")+'</button></div><div id="cbLinksBox"></div>';
      h += '<div class="li" style="flex-wrap:wrap; gap:6px"><div class="name" style="width:100%">'+tr("⑤ 서버 기록 가져오기(내 앱 기록에 추가)","⑤ Import server records into this app")+'</div>'+
        '<input id="cbImpFrom" type="date" value="'+todayIso(-6)+'"> ~ <input id="cbImpTo" type="date" value="'+todayIso(0)+'">'+
        '<button class="btn ghost" id="cbImpPreview" style="width:auto">'+tr("미리보기","Preview")+'</button>'+
        (localStorage.getItem(IMPORT_BACKUP_KEY) ? '<button class="btn ghost" id="cbImpUndo" style="width:auto">'+tr("직전 가져오기 되돌리기","Undo last import")+'</button>' : '')+
        '</div><div id="cbImpBox"></div>';
      h += '<div class="li" style="flex-wrap:wrap; gap:6px"><div class="name" style="width:100%">'+tr("⑥ 바로 기록된 것(24시간 안 취소)","⑥ Direct records (undo within 24h)")+'</div><button class="btn ghost" id="cbAuto" style="width:auto">'+tr("목록 보기","Show")+'</button></div><div id="cbAutoBox"></div>';
      h += '<div class="li" style="flex-wrap:wrap; gap:6px"><div class="name" style="width:100%">'+tr("⑦ 내 서버 기록 내려받기 · 탈퇴","⑦ Download my server records · Leave")+'</div>'+
        '<div class="meta" style="width:100%">'+tr("탈퇴하면 서버의 내 기록·AI 연결·계정이 바로 지워지고 되돌릴 수 없어요. 이 기기에 저장된 기록은 그대로예요. 먼저 내려받기를 권해요.","Leaving deletes your server records, AI links and account at once and can't be undone. Records on this device stay. Download first.")+'</div>'+
        '<button class="btn ghost" id="cbExport" style="width:auto">'+tr("내려받기","Download")+'</button><button class="btn ghost" id="cbLeave" style="width:auto; color:#b91c1c">'+tr("탈퇴","Leave")+'</button></div>';
    }
  }
  h += '<div class="meta" id="cbMsg" role="status" style="padding:8px 12px">'+esc(ui.msg)+'</div>';
  host.innerHTML = h;
  bindBackup(); bindLegacy();
  var t = el("cbToggle"); if(t) t.onclick = function(){
    if(on){ localStorage.removeItem(ENABLED_KEY); signOut(); }
    else if(confirm(tr(cardTitle()+"을 켤까요? 켜도 자동으로 보내지는 기록은 없어요.","Turn on "+cardTitle()+"? Nothing is sent automatically."))) localStorage.setItem(ENABLED_KEY, "1");
    render();
  };
  var lg = el("cbLogin"); if(lg) lg.onclick = function(){
    var em = el("cbEmail").value.trim(), pw = el("cbPw").value;
    var rm = el("cbRemember"); if(rm) setRemember(!!rm.checked);
    el("cbPw").value = "";
    setMsg(tr("로그인 중…","Signing in…"));
    signIn(em, pw).then(function(){ setMsg(tr("로그인했어요","Signed in")); lastSync = 0; render(); }).catch(function(e){ setMsg(errText(e)); });
  };
  var lo = el("cbLogout"); if(lo) lo.onclick = function(){ if(!confirmLogout()) return; ui.mode = "login"; signOut({forget:true}).then(function(){ setMsg(""); render(); }); };
  function go(m){ return function(){ ui.mode = m; setMsg(""); render(); }; }
  var ts = el("cbToSignup"); if(ts) ts.onclick = go("signup");
  var tr2 = el("cbToRecover"); if(tr2) tr2.onclick = go("recover");
  var tl = el("cbToLogin"); if(tl) tl.onclick = go("login");
  var su = el("cbSignup"); if(su) su.onclick = function(){
    var em = el("cbSuEmail").value.trim(), pw = el("cbSuPw").value, pw2 = el("cbSuPw2").value, code = el("cbSuCode").value.trim().toUpperCase();
    if(!em || !pw || !code){ setMsg(tr("이메일·비밀번호·초대 코드를 모두 입력하세요","Fill in email, password and invite code")); return; }
    if(pw.length < 12){ setMsg(tr("비밀번호는 12자 이상이어야 해요","Password must be 12+ characters")); return; }
    if(pw !== pw2){ setMsg(tr("비밀번호 확인이 달라요","Passwords don't match")); return; }
    if(!el("cbSuConsentP").checked){ setMsg(tr("개인정보 수집·이용에 동의해야 가입할 수 있어요","Consent is required to sign up")); return; }
    if(!el("cbSuConsent").checked){ setMsg(tr("건강정보 처리에 동의해야 가입할 수 있어요","Consent is required to sign up")); return; }
    su.disabled = true; setMsg(tr("가입 중…","Signing up…"));
    signUp(em, pw, code).then(function(r){
      el("cbSuPw").value = ""; el("cbSuPw2").value = "";
      if(r.session){ return signIn(em, pw).catch(function(){}).then(function(){ ui.mode = "login"; setMsg(tr("가입했어요","Signed up")); render(); }); }
      ui.mode = "login"; setMsg(tr("가입 신청됐어요. 메일함의 인증 링크를 누른 뒤 로그인하세요.","Check your email to confirm, then sign in.")); render();
    }).catch(function(e){ su.disabled = false; setMsg(errText(e)); });
  };
  var rc = el("cbRecover"); if(rc) rc.onclick = function(){
    var em = el("cbRcEmail").value.trim(); if(!em){ setMsg(tr("이메일을 입력하세요","Enter your email")); return; }
    rc.disabled = true;
    recoverPassword(em).then(function(){ ui.mode = "login"; setMsg(tr("메일을 보냈어요. 메일의 링크를 누르면 이 화면에서 새 비밀번호를 정할 수 있어요.","Email sent. Open the link to set a new password here.")); render(); })
      .catch(function(e){ rc.disabled = false; setMsg(errText(e)); });
  };
  var np = el("cbNewPw"); if(np) np.onclick = function(){
    var a = el("cbNpw").value, b = el("cbNpw2").value;
    if(a.length < 12){ setMsg(tr("비밀번호는 12자 이상이어야 해요","Password must be 12+ characters")); return; }
    if(a !== b){ setMsg(tr("비밀번호 확인이 달라요","Passwords don't match")); return; }
    updatePassword(a).then(function(){ ui.mode = "login"; setMsg(tr("새 비밀번호를 저장했어요","Password updated")); render(); }).catch(function(e){ setMsg(errText(e)); });
  };
  var pv = el("cbPreview"); if(pv) pv.onclick = doPreview;
  var pe = el("cbPending"); if(pe) pe.onclick = loadPending;
  var rm = el("cbRemote"); if(rm) rm.onclick = loadRemoteDay;
  var lk = el("cbLinks"); if(lk) lk.onclick = loadLinks;
  var au = el("cbAuto"); if(au) au.onclick = loadAutoEvents;
  var xp = el("cbExport"); if(xp) xp.onclick = exportServerRecords;
  var lv = el("cbLeave"); if(lv) lv.onclick = leaveAccount;
  if(on && s && !s.is_agent) syncAgentRecords(false);
  var ip = el("cbImpPreview"); if(ip) ip.onclick = previewImport;
  var iu = el("cbImpUndo"); if(iu) iu.onclick = function(){
    if(!confirm(tr("직전 '서버 기록 가져오기' 전 상태로 되돌릴까요? 새로 적은 기록이 있으면 되돌리기를 차단합니다.","Restore the state before the last import? Undo is blocked if newer records exist."))) return;
    undoImport().then(function(r){
      if(r.ok){ setMsg(tr("되돌렸어요. 화면을 새로 고칩니다.","Restored. Reloading.")); setTimeout(function(){ location.reload(); }, 300); }
      else setMsg(tr("되돌리지 못했어요","Could not undo")+" ("+r.reason+")");
    });
  };
}

/* ⑦ 내 서버 기록 내려받기: 확정 기록·요청·AI 연결 목록을 JSON 파일로(서버에서 읽기만) */
function fetchAllRows(path){
  var out = [], page = 1000;
  function next(off){
    return api("GET", path+"&limit="+page+"&offset="+off).then(function(rows){
      rows = rows || []; out = out.concat(rows);
      return rows.length < page ? out : next(off + page);
    });
  }
  return next(0);
}
function exportServerRecords(){
  var s = getSession(); if(!s){ setMsg(tr("로그인이 필요해요","Sign in first")); return; }
  setMsg(tr("서버 기록을 모으는 중…","Collecting server records…"));
  Promise.all([
    fetchAllRows("/diary_events?select=id,kind,occurred_at,source_tz,payload,source,created_at&order=occurred_at.asc"),
    fetchAllRows("/diary_pending_events?select=id,kind,occurred_at,source_tz,payload,status,created_at,decided_at&order=created_at.asc"),
    api("POST", "/rpc/list_my_ai_links", {})
  ]).then(function(r){
    var doc = { format:"yakhyo-server-export", version:1, exported_at:new Date().toISOString(), email:s.email||"",
                events:r[0], requests:r[1], ai_links:r[2]||[] };
    var name = "yakhyo_server_records_"+doc.exported_at.replace(/[:.]/g,"-")+".json";
    var blob = new Blob([JSON.stringify(doc, null, 1)], {type:"application/json"});
    if(typeof saveFileSafely==="function") return saveFileSafely(blob, name, {title:name, mimeType:"application/json"}).then(function(){ return doc; });
    var a=document.createElement("a"); a.href=URL.createObjectURL(blob); a.download=name; a.click(); return doc;
  }).then(function(doc){ setMsg(tr("내려받았어요: 기록 ","Downloaded: ")+doc.events.length+tr("건, 요청 "," records, ")+doc.requests.length+tr("건"," requests")); })
    .catch(function(e){ setMsg(errText(e)); });
}
/* ⑦ 탈퇴: 비밀번호로 다시 로그인 → '탈퇴' 입력 → 서버가 기록·연결·계정을 지운다 */
function leaveAccount(){
  var s = getSession(); if(!s || s.is_agent){ setMsg(tr("회원 본인 계정으로 로그인해야 해요","Sign in with your own account")); return; }
  if(!confirm(tr("탈퇴하면 서버의 내 기록·AI 연결·계정이 바로 지워지고 되돌릴 수 없어요. 이 기기 기록은 남아요. 계속할까요?","Leaving deletes your server records, AI links and account and can't be undone. Continue?"))) return;
  var pw = prompt(tr("본인 확인을 위해 비밀번호를 입력하세요","Enter your password to confirm"));
  if(!pw) return;
  var word = prompt(tr("정말 탈퇴하려면 '탈퇴' 두 글자를 입력하세요","Type 탈퇴 to confirm"));
  if((word||"").trim() !== "탈퇴"){ setMsg(tr("탈퇴를 취소했어요","Cancelled")); return; }
  setMsg(tr("탈퇴 처리 중…","Leaving…"));
  signIn(s.email, pw).then(function(){
    return api("POST", "/rpc/delete_my_account", {p_confirm:"탈퇴"});
  }).then(function(r){
    scope.forgetAccount(); setPending({msg:tr("탈퇴했어요. 이 기기 기록은 지우지 않았어요.","Account deleted. Local records were kept.")});
    setSession(null); localStorage.removeItem(ENABLED_KEY); ui.mode = "login";
    setMsg(tr("탈퇴했어요. 서버에서 지운 기록 ","Done. Deleted ")+((r&&r.events)||0)+tr("건, AI 연결 "," records, ")+((r&&r.ai_links)||0)+tr("개. 이 기기 기록은 그대로예요."," AI links. Local records stay."));
    render();
  }).catch(function(e){ setMsg(errText(e)); });
}

/* 여러 계정이 쓴 기기라 자동으로 옮기지 않은 업데이트 전 기록(보류)을 사용자가 직접 처리한다. */
function legacyRowHtml(){
  var st = scope.legacyState && scope.legacyState();
  if(!st || st.status!=="held" || st.owner || !scope.uid()) return "";
  return '<div class="li" style="flex-wrap:wrap; gap:6px"><div class="grow"><div class="name">'+tr("업데이트 전 기록 보류 중","Pre-update records on hold")+'</div><div class="meta">'+
    tr("이 기기를 여러 계정이 쓴 흔적이 있어 업데이트 전 기록 "+(st.events||0)+"건을 어느 계정에도 자동으로 넣지 않았어요. 내 기록이 맞을 때만 가져오세요. 다른 분 기록이 섞여 있을 수 있어요.",
      "This device was used by more than one account, so "+(st.events||0)+" pre-update records were not assigned. Import only if they are yours.")+
    '</div></div><button class="btn ghost" id="cbLegacyExport" style="width:auto">'+tr("파일로 내보내기","Export file")+'</button>'+
    '<button class="btn ghost" id="cbLegacyAdopt" style="width:auto">'+tr("내 기록으로 가져오기","Import as mine")+'</button></div>';
}
function bindLegacy(){
  var ex = el("cbLegacyExport"); if(ex) ex.onclick = function(){
    var raw = scope.legacyRaw(); if(raw==null) return;
    sha256Hex(raw).then(function(h){
      var data = JSON.stringify({format:"yakhyo-unassigned-legacy", owner:"UNVERIFIED", byte_length:utf8Bytes(raw).length, sha256:h, raw:raw});
      var name = "약효일지_업데이트전기록_소유자미확인.json";
      if(typeof saveFileSafely==="function") return saveFileSafely(new Blob([data],{type:"application/json"}), name, {title:name, mimeType:"application/json"});
    }).catch(function(e){ setMsg(errText(e)); });
  };
  var ad = el("cbLegacyAdopt"); if(ad) ad.onclick = function(){
    if(!confirm(tr("업데이트 전 기록을 지금 계정의 기록으로 가져올까요? 지금 계정 기록은 따로 보관한 뒤 바뀌어요. 다른 분 기록이 섞여 있으면 가져오지 마세요.",
      "Import the pre-update records into this account? Current records are kept aside first. Don't import if someone else's records are mixed in."))) return;
    try{ scope.adoptLegacy(); setMsg(tr("가져왔어요. 화면을 새로 고칩니다.","Imported. Reloading.")); setTimeout(function(){ location.reload(); }, 300); }
    catch(e){ setMsg(tr("가져오지 못했어요","Could not import")+" ("+e.message+")"); }
  };
}

function backupRowHtml(){
  return '<div class="li"><div class="grow"><div class="name">'+tr("원문 백업(복구용)","Raw backup (for restore)")+'</div><div class="meta">'+
    tr("이 기기의 기록 원문을 그대로 파일로 저장해요(바이트 수·SHA-256 포함). 서버로 보내지 않아요.","Saves the exact local data with byte count and SHA-256. Never uploaded.")+
    '</div></div><button class="btn ghost" id="cbRawExport" style="width:auto">'+tr("저장","Save")+'</button><button class="btn ghost" id="cbRawRestore" style="width:auto">'+tr("복구","Restore")+'</button>'+
    '<input type="file" id="cbRawFile" accept="application/json,.json,text/plain" style="display:none"></div>';
}
function bindBackup(){
  var ex = el("cbRawExport"); if(ex) ex.onclick = function(){
    makeRawBackup().then(function(b){
      var name = "yakhyo_raw_backup_"+b.created_at.replace(/[:.]/g,"-")+".json";
      var blob = new Blob([JSON.stringify(b)], {type:"application/json"});
      if(typeof saveFileSafely==="function") return saveFileSafely(blob, name, {title:name, mimeType:"application/json"});
      var a=document.createElement("a"); a.href=URL.createObjectURL(blob); a.download=name; a.click();
    }).then(function(){ setMsg(tr("원문 백업 파일을 만들었어요","Raw backup created")); })
      .catch(function(e){ setMsg(e && e.message==="NO_LOCAL_DATA" ? tr("저장된 기록이 없어요","No local data") : tr("백업을 만들지 못했어요","Backup failed")); });
  };
  var rs = el("cbRawRestore"), f = el("cbRawFile");
  if(rs && f){
    rs.onclick = function(){ f.click(); };
    f.onchange = function(){
      var file = f.files[0]; f.value=""; if(!file) return;
      file.text().then(function(text){ return verifyRawBackup(text).then(function(v){
        if(!v.ok){ setMsg(tr("손상되었거나 올바르지 않은 백업이라 복구하지 않았어요","Backup invalid or corrupted — not restored")+" ("+v.reason+")"); return; }
        var q = v.untagged
          ? tr("이 백업("+v.eventCount+"건)에는 계정 표시가 없어요. 지금 칸의 기록을 이 백업으로 덮어쓸까요?","This backup ("+v.eventCount+" events) has no account tag. Overwrite the current records with it?")
          : tr("검증된 백업("+v.eventCount+"건)으로 이 기기의 기록을 덮어쓸까요?","Overwrite local records with verified backup ("+v.eventCount+" events)?");
        if(!confirm(q)) return;
        return restoreRawBackup(text).then(function(r){
          if(r.ok){ setMsg(tr("복구했어요. 화면을 새로 고칩니다.","Restored. Reloading.")); setTimeout(function(){ location.reload(); }, 300); }
          else setMsg(tr("복구 실패","Restore failed")+" ("+r.reason+")");
        });
      }); });
    };
  }
}

function doPreview(){
  var from = kstStart(el("cbFrom").value), to = kstStart(el("cbTo").value) + 86400000;
  var box = el("cbPreviewBox");
  if(!isFinite(from) || !isFinite(to) || to<=from){ setMsg(tr("날짜 범위를 확인하세요","Check the date range")); return; }
  setMsg(tr("미리보기 계산 중…","Building preview…"));
  classifyLocal(readLocalDb().events, from, to).then(function(local){
    var items = local.candidates.map(toItem);
    var chunks = []; for(var i=0;i<items.length;i+=500) chunks.push(items.slice(i,i+500));
    return Promise.all(chunks.map(function(ch){ return api("POST", "/rpc/preview_import_diary_events", {p_items:ch}); })).then(function(res){
      var flat = [].concat.apply([], res);
      var byId = {}; flat.forEach(function(r){ byId[r.legacy_id] = r.result; });
      var p = { add:[], already:[], conflict:local.localConflict.slice(), invalid:local.invalid.slice(), needsId:local.needsId, excludedText:local.excludedText };
      local.candidates.forEach(function(c, k){
        var r = byId[c.legacy_id];
        if(r==="new") p.add.push({c:c, item:items[k]});
        else if(r==="already") p.already.push(c);
        else if(r==="conflict") p.conflict.push(c);
        else p.invalid.push({event:c.event, reason:"server_invalid"});
      });
      ui.preview = p; renderPreview(box); setMsg("");
    });
  }).catch(function(e){ setMsg(errText(e)); });
}
function renderPreview(box){
  var p = ui.preview; if(!p || !box) return;
  var h = '<div class="meta" style="padding:6px 12px">'+
    tr("추가 가능","Can add")+' <b id="cbCntAdd">'+p.add.length+'</b> · '+tr("이미 등록","Already")+' <b id="cbCntAlready">'+p.already.length+'</b> · '+
    tr("충돌","Conflict")+' <b id="cbCntConflict">'+p.conflict.length+'</b> · '+tr("변환 불가","Cannot convert")+' <b id="cbCntInvalid">'+p.invalid.length+'</b>'+
    (p.needsId.length ? ' · '+tr("ID 없음","No ID")+' <b id="cbCntNoId">'+p.needsId.length+'</b>' : '')+
    (p.excludedText ? '<br>'+tr("메모·자유 텍스트는 보내지 않아요","Notes/free text are not sent")+' ('+p.excludedText+')' : '')+'</div>';
  if(p.add.length){
    h += '<div style="max-height:220px; overflow:auto; padding:0 12px">' + p.add.slice(0,500).map(function(x,i){
      return '<label style="display:block"><input type="checkbox" class="cbPick" data-i="'+i+'" checked> '+esc(fmtKst(x.item.occurred_at))+' · '+esc(payloadText(x.item.kind, x.item.payload))+'</label>';
    }).join("") + '</div><button class="btn" id="cbUpload" style="margin:6px 12px; width:auto">'+tr("선택한 기록 올리기","Upload selected")+'</button>';
  }
  if(p.needsId.length) h += '<button class="btn ghost" id="cbAssign" style="margin:6px 12px; width:auto">'+tr("ID 없는 "+p.needsId.length+"건에 ID 부여(확인)","Assign IDs to "+p.needsId.length+" items")+'</button>';
  box.innerHTML = h;
  var up = el("cbUpload"); if(up) up.onclick = function(){
    var picks = Array.prototype.filter.call(document.querySelectorAll(".cbPick"), function(c){ return c.checked; }).map(function(c){ return p.add[+c.dataset.i].item; });
    if(!picks.length) return;
    if(!confirm(tr(picks.length+"건을 "+serverWord(true)+"에 추가할까요? 로컬 기록은 바뀌지 않아요.","Add "+picks.length+" records to "+serverWord(false)+"? Local data is unchanged."))) return;
    var s = getSession(); if(!s) return;
    makePlan(s.user_id, picks);
    resumeUpload();
  };
  var as = el("cbAssign"); if(as) as.onclick = function(){
    if(!confirm(tr("ID가 없는 기록에 업로드용 ID를 부여할까요? 원본 기록은 바뀌지 않고 별도 목록에 저장돼요.","Assign upload IDs? Stored in a separate list; original data unchanged."))) return;
    assignIds(p.needsId); doPreview();
  };
}
function resumeUpload(){
  var s = getSession(); if(!s) return;
  setMsg(tr("올리는 중…","Uploading…"));
  runPlan(s.user_id, function(st){ var sm=summarizePlan(st); setMsg(tr("진행: 추가 ","Progress: added ")+sm.inserted+" · "+tr("남음 ","left ")+sm.pending); })
    .then(function(st){ var sm=summarizePlan(st); setMsg(tr("완료: 추가 "+sm.inserted+" · 이미 등록 "+sm.already+" · 충돌 "+sm.conflict+" · 변환 불가 "+sm.invalid,"Done: added "+sm.inserted+", already "+sm.already+", conflict "+sm.conflict+", invalid "+sm.invalid)); })
    .catch(function(e){ setMsg(errText(e)+" "+tr("(이어서 올리기 가능)","(resumable)")); renderResume(); });
}
function renderResume(){
  var box = el("cbPreviewBox"); if(!box) return;
  var b = document.createElement("button"); b.className="btn ghost"; b.id="cbResume"; b.style.cssText="margin:6px 12px; width:auto";
  b.textContent = tr("이어서 올리기","Resume upload"); b.onclick = resumeUpload; box.appendChild(b);
}

function loadPending(){
  var box = el("cbPendingBox");
  fetchLinks().catch(function(){}).then(function(){ return api("POST", "/rpc/list_my_pending_events", {}); }).then(function(rows){
    if(!rows || !rows.length){ box.innerHTML = '<div class="meta" style="padding:6px 12px">'+tr("대기 중인 요청이 없어요","No pending requests")+'</div>'; return; }
    box.innerHTML = rows.map(function(r){
      var dup = r.duplicate_event_id || r.duplicate_pending_count>0;
      return '<div class="li" data-pid="'+esc(r.id)+'"><div class="grow"><div class="name">'+esc(fmtKst(r.occurred_at))+' · '+esc(payloadText(r.kind, r.payload))+'</div>'+
        '<div class="meta">'+esc(agentName(r.agent_id, r.client_key))+' · '+(r.status==="expired"?tr("만료됨","Expired"):tr("승인 대기","Pending"))+(dup?' · <b>'+tr("중복 후보","Possible duplicate")+'</b>':'')+'</div></div>'+
        (r.status==="pending" ? '<button class="btn ghost cbApprove" style="width:auto" data-id="'+esc(r.id)+'">'+tr("승인","Approve")+'</button><button class="btn ghost cbReject" style="width:auto" data-id="'+esc(r.id)+'">'+tr("거절","Reject")+'</button>' : '')+'</div>';
    }).join("");
    Array.prototype.forEach.call(box.querySelectorAll(".cbApprove"), function(b){ b.onclick = function(){ decide("approve_pending_event", b.dataset.id); }; });
    Array.prototype.forEach.call(box.querySelectorAll(".cbReject"), function(b){ b.onclick = function(){ decide("reject_pending_event", b.dataset.id); }; });
  }).catch(function(e){ setMsg(errText(e)); });
}
/* 승인한 기록을 이 기기 기록에도 바로 추가(같은 기록이 이미 있으면 건너뜀). 실패해도 승인은 유지되고 ⑤로 다시 가져올 수 있다. */
function addApprovedToLocal(eventId){
  if(typeof eventId!=="string" || !/^[0-9a-f-]{36}$/i.test(eventId)) return Promise.resolve({ok:false, reason:"NO_EVENT_ID"});
  return api("GET", "/diary_events?select=id,kind,occurred_at,payload,source,legacy_id&id=eq."+encodeURIComponent(eventId)).then(function(rows){
    var localEvents = (typeof db!=="undefined" && db && Array.isArray(db.events)) ? db.events : readLocalDb().events; // eslint-disable-line no-undef
    var c = classifyRemote(rows||[], localEvents);
    if(c.already.length || c.dupe.length) return {ok:true, added:0, skipped:true};
    return importLocalEvents(c.add.map(function(x){ return x.ev; }));
  }).catch(function(){ return {ok:false, reason:"FETCH"}; });
}
function decide(fn, id){
  api("POST", "/rpc/"+fn, {p_pending_id:id}).then(function(res){
    if(fn!=="approve_pending_event"){ setMsg(tr("거절했어요","Rejected")); loadPending(); return; }
    return addApprovedToLocal(res).then(function(r){
      setMsg(r.ok && r.added ? tr("승인했고 내 기록에 추가했어요","Approved and added to your records")
        : r.ok ? tr("승인했어요(같은 기록이 이미 있어 추가하지 않았어요)","Approved (same record already here)")
        : tr("승인했어요. 내 기록 추가는 ⑤ 서버 기록 가져오기로 해 주세요","Approved. Use ⑤ Import to add it to your records"));
      loadPending();
    });
  })
    .catch(function(e){ setMsg(e.status===410 ? tr("만료되었거나 이미 처리된 요청이에요","Expired or already decided") : errText(e)); loadPending(); });
}
function loadRemoteDay(){
  var d = el("cbDay").value, start = kstStart(d), box = el("cbRemoteBox");
  if(!isFinite(start)) return;
  api("GET", "/diary_events?select=id,kind,occurred_at,payload,source&occurred_at=gte."+encodeURIComponent(new Date(start).toISOString())+
    "&occurred_at=lt."+encodeURIComponent(new Date(start+86400000).toISOString())+"&order=occurred_at.asc,id.asc&limit=200").then(function(rows){
    box.innerHTML = (rows && rows.length) ? rows.map(function(r){
      return '<div class="li"><div class="grow"><div class="name">'+esc(fmtKst(r.occurred_at))+' · '+esc(payloadText(r.kind, r.payload))+'</div><div class="meta">'+(r.source==="agent_request"?tr("에이전트 요청 승인","Agent request"):r.source==="agent_auto"?tr("AI 바로 기록","AI direct"):tr("기기에서 올림","Uploaded"))+'</div></div></div>';
    }).join("") : '<div class="meta" style="padding:6px 12px">'+tr("공유된 기록이 없어요","No shared records")+'</div>';
  }).catch(function(e){ setMsg(errText(e)); });
}
var agentLabels = {}, clientLabels = {};
function agentName(id, clientKey){
  if(clientKey) return clientLabels[clientKey] || tr("AI 앱","AI app");
  return agentLabels[id] || (String(id||"").slice(0,8)+"…");
}
/* 연결된 AI: 예전 방식(AI 전용 계정) + 본인 계정 연결(client). 옛 DB면 예전 방식만. */
function fetchLinks(){
  var s = getSession();
  return api("POST", "/rpc/list_my_ai_links", {}).then(function(rows){
    return (rows||[]).map(function(r){
      if(r.link_type==="client"){ if(r.label) clientLabels[r.link_id] = r.label; }
      else if(r.label) agentLabels[r.link_id] = r.label;
      return r;
    });
  }, function(e){
    if(e.status!==404) throw e;
    return api("GET", "/diary_agent_links?select=agent_id,label,scopes,created_at,expires_at,revoked_at,auto_write&owner_id=eq."+encodeURIComponent(s.user_id)+"&order=created_at.asc").then(function(rows){
      return (rows||[]).map(function(r){ if(r.label) agentLabels[r.agent_id] = r.label;
        return {link_type:"agent_account", link_id:r.agent_id, label:r.label, auto_write:r.auto_write, created_at:r.created_at, expires_at:r.expires_at, revoked_at:r.revoked_at}; });
    });
  });
}
function loadLinks(){
  var box = el("cbLinksBox");
  fetchLinks().then(function(rows){
    box.innerHTML = rows.length ? rows.map(function(r){
      var active = !r.revoked_at && Date.parse(r.expires_at) > Date.now();
      var name = r.label || (r.link_type==="client" ? tr("AI 앱","AI app") : String(r.link_id).slice(0,8)+"…");
      var d = ' data-type="'+esc(r.link_type)+'" data-id="'+esc(r.link_id)+'" data-name="'+esc(name)+'"';
      return '<div class="li" style="flex-wrap:wrap; gap:6px"><div class="grow"><div class="name">'+esc(name)+'</div><div class="meta">'+
        (active ? tr("만료","Expires")+' '+esc(fmtKst(r.expires_at))+' · '+(r.auto_write?'<b>'+tr("바로 기록 켜짐","Direct record ON")+'</b>':tr("승인 후 기록","Approve first"))
                : (r.revoked_at?tr("폐기됨 — 다시 쓰려면 AI 앱에서 다시 연결","Revoked — reconnect from the AI app"):tr("만료됨 — AI 앱에서 다시 연결","Expired — reconnect from the AI app")))+'</div></div>'+
        (active ? '<button class="btn ghost cbAuto" style="width:auto"'+d+' data-on="'+(r.auto_write?"1":"0")+'">'+(r.auto_write?tr("바로 기록 끄기","Turn off direct"):tr("바로 기록 켜기","Turn on direct"))+'</button>'+
                  '<button class="btn danger cbRevoke" style="width:auto"'+d+'>'+tr("연결 폐기","Revoke")+'</button>' : '')+'</div>';
    }).join("") : '<div class="meta" style="padding:6px 12px">'+tr("연결된 AI가 없어요. AI 앱(Claude·ChatGPT 등)에서 약효일지 연결을 추가하고 내 계정으로 승인하세요.","No AI linked yet. Add the Yakhyo connector in your AI app and approve with your account.")+'</div>';
    Array.prototype.forEach.call(box.querySelectorAll(".cbRevoke"), function(b){ b.onclick = function(){
      if(!confirm(tr(b.dataset.name+" 연결을 폐기할까요? 즉시 접근이 막혀요.","Revoke "+b.dataset.name+"? Access stops immediately."))) return;
      var call = b.dataset.type==="client" ? api("POST", "/rpc/revoke_client_link", {p_client_id:b.dataset.id}) : api("POST", "/rpc/revoke_agent_link", {p_agent_id:b.dataset.id});
      call.then(function(){ setMsg(tr("연결을 폐기했어요","Link revoked")); loadLinks(); }).catch(function(e){ setMsg(errText(e)); });
    }; });
    Array.prototype.forEach.call(box.querySelectorAll(".cbAuto"), function(b){ b.onclick = function(){
      var turnOn = b.dataset.on!=="1", name = b.dataset.name;
      if(turnOn && !confirm(tr(
        name+"에 '바로 기록'을 켤까요?\n\n· 이 AI의 요청이 승인 없이 바로 기록됩니다(복용 포함).\n· 다음은 자동으로 승인 대기로 보냅니다: 24시간보다 오래되거나 미래인 시각, 용량 없음·1000mg 초과, 같은 기록, 가까운 시각의 비슷한 기록(같은 약 30분·상태 10분), 1시간 20건 초과.\n· 바로 기록된 것은 24시간 안에 ⑥에서 취소할 수 있어요.\n· AI가 잘못 알아들은 내용도 그대로 들어갈 수 있어요.",
        "Turn on direct recording for "+name+"?\n\nIts requests (including medications) will be recorded without approval, except: times older than 24h or in the future, missing dose or >1000 mg, duplicates, similar records close in time, >20/hour — those still wait for approval. You can undo direct records within 24 hours in ⑥."))) return;
      var call = b.dataset.type==="client" ? api("POST", "/rpc/set_client_auto_write", {p_client_id:b.dataset.id, p_on:turnOn})
                                           : api("POST", "/rpc/set_agent_auto_write", {p_agent_id:b.dataset.id, p_on:turnOn});
      call.then(function(v){
        setMsg(v ? tr(name+": 바로 기록을 켰어요","Direct recording on") : tr(name+": 바로 기록을 껐어요(승인 후 기록)","Direct recording off")); loadLinks();
      }).catch(function(e){ setMsg(errText(e)); });
    }; });
  }).catch(function(e){ setMsg(errText(e)); });
}

/* ---------- ⑥ 바로 기록된 것(24시간 안 취소) ---------- */
function removeLocalByCloudId(cloudId){
  if(!scope.valid())return false;
  var appDb = (typeof db!=="undefined") ? db : null; // eslint-disable-line no-undef
  if(!appDb || !Array.isArray(appDb.events) || typeof save!=="function") return false; // eslint-disable-line no-undef
  var before = appDb.events.length;
  appDb.events = appDb.events.filter(function(e){ return !(e && e.cloudId===cloudId); });
  if(appDb.events.length===before) return false;
  save(); // eslint-disable-line no-undef
  try{ if(typeof renderAll==="function") renderAll(); }catch(e){} // eslint-disable-line no-undef
  return true;
}
function loadAutoEvents(){
  var box = el("cbAutoBox");
  fetchLinks().catch(function(){}).then(function(){ return api("POST", "/rpc/list_my_auto_events", {}); }).then(function(rows){
    box.innerHTML = (rows && rows.length) ? rows.map(function(r){
      return '<div class="li"><div class="grow"><div class="name">'+esc(fmtKst(r.occurred_at))+' · '+esc(payloadText(r.kind, r.payload))+'</div><div class="meta">'+
        esc(agentName(r.agent_id, r.client_key))+' · '+tr("취소 가능","Undo until")+' '+esc(fmtKst(r.undo_until))+'</div></div>'+
        '<button class="btn danger cbUndo" style="width:auto" data-id="'+esc(r.event_id)+'">'+tr("취소","Undo")+'</button></div>';
    }).join("") : '<div class="meta" style="padding:6px 12px">'+tr("최근 24시간 바로 기록된 것이 없어요","Nothing recorded directly in the last 24 hours")+'</div>';
    Array.prototype.forEach.call(box.querySelectorAll(".cbUndo"), function(b){ b.onclick = function(){
      if(!confirm(tr("이 기록을 취소할까요? 서버와 이 기기 기록에서 함께 지워져요.","Undo this record? It will be removed from the server and this device."))) return;
      api("POST", "/rpc/undo_auto_event", {p_event_id:b.dataset.id}).then(function(){
        removeLocalByCloudId(b.dataset.id); setMsg(tr("취소했어요","Undone")); loadAutoEvents();
      }).catch(function(e){
        if(e.status===404){ removeLocalByCloudId(b.dataset.id); setMsg(tr("이미 취소된 기록이에요","Already undone")); loadAutoEvents(); }
        else setMsg(e.status===410 ? tr("24시간이 지나 취소할 수 없어요","More than 24 hours passed") : errText(e));
      });
    }; });
  }).catch(function(e){ setMsg(errText(e)); });
}

/* ---------- 자동 받아오기: 로그인 상태에서 화면을 열거나 돌아올 때 AI 기록을 내 기록에 추가 ---------- */
var lastSync = 0, syncing = false;
var SYNC_MIN_GAP_MS = 5*60*1000;
function syncAgentRecords(force){
  if(!scope.valid())return Promise.resolve(null);
  var s = getSession();
  if(!configured() || !isEnabled() || !s || scope.scope!=="account:"+s.user_id || s.is_agent || syncing) return Promise.resolve(null);
  if(window.CLOUD_BRIDGE_NO_AUTOSYNC && !force) return Promise.resolve(null); /* 시험 도구 전용 */
  if(!force && Date.now()-lastSync < SYNC_MIN_GAP_MS) return Promise.resolve(null);
  syncing = true; lastSync = Date.now();
  var since = new Date(Date.now()-7*86400000).toISOString();
  return api("GET", "/diary_events?select=id,kind,occurred_at,payload,source,legacy_id&source=in.(agent_request,agent_auto)&created_at=gte."+encodeURIComponent(since)+"&order=occurred_at.asc,id.asc&limit=500").then(function(rows){
    var localEvents = (typeof db!=="undefined" && db && Array.isArray(db.events)) ? db.events : readLocalDb().events; // eslint-disable-line no-undef
    var c = classifyRemote(rows||[], localEvents);
    return importLocalEvents(c.add.map(function(x){ return x.ev; }));
  }).then(function(r){
    return api("POST", "/rpc/list_my_pending_events", {}).catch(function(){ return []; }).then(function(p){
      var n = (p||[]).filter(function(x){ return x.status==="pending"; }).length, parts = [];
      if(r && r.ok && r.added) parts.push(tr("AI 기록 "+r.added+"건을 내 기록에 추가했어요","Added "+r.added+" AI record(s)"));
      if(n) parts.push(tr("승인 대기 "+n+"건","Pending "+n));
      if(parts.length) setMsg(parts.join(" · "));
      return {added: r && r.added || 0, pending: n};
    });
  }).catch(function(){ return null; }).finally(function(){ syncing = false; });
}
try{ document.addEventListener("visibilitychange", function(){ if(document.visibilityState==="visible") syncAgentRecords(false); }); }catch(e){}

function previewImport(){
  var from = kstStart(el("cbImpFrom").value), to = kstStart(el("cbImpTo").value) + 86400000, box = el("cbImpBox");
  if(!isFinite(from) || !isFinite(to) || to<=from){ setMsg(tr("날짜 범위를 확인하세요","Check the date range")); return; }
  setMsg(tr("서버 기록을 확인하는 중…","Checking server records…"));
  api("GET", "/diary_events?select=id,kind,occurred_at,payload,source,legacy_id&occurred_at=gte."+encodeURIComponent(new Date(from).toISOString())+
    "&occurred_at=lt."+encodeURIComponent(new Date(to).toISOString())+"&order=occurred_at.asc,id.asc&limit=1000").then(function(rows){
    var localEvents = (typeof db!=="undefined" && db && Array.isArray(db.events)) ? db.events : readLocalDb().events; // eslint-disable-line no-undef
    var c = classifyRemote(rows||[], localEvents);
    ui.importPreview = c;
    var h = '<div class="meta" style="padding:6px 12px">'+tr("가져올 수 있음","Can import")+' <b id="cbImpCntAdd">'+c.add.length+'</b> · '+
      tr("이미 있음","Already here")+' <b id="cbImpCntAlready">'+c.already.length+'</b> · '+tr("중복 후보","Possible duplicate")+' <b id="cbImpCntDupe">'+c.dupe.length+'</b>'+
      (c.invalid.length ? ' · '+tr("변환 불가","Cannot convert")+' <b>'+c.invalid.length+'</b>' : '')+
      ((rows||[]).length>=1000 ? '<br>'+tr("기간이 길어 1,000건까지만 확인했어요. 기간을 나눠 주세요.","Only the first 1,000 checked — use a shorter range.") : '')+
      '<br>'+tr("가져오기 전 현재 기록을 자동 백업하고, 기존 기록은 바꾸지 않아요.","Current records are backed up first; existing records are never changed.")+'</div>';
    var list = c.add.map(function(x,i){ return {x:x, i:i, kind:"add"}; }).concat(c.dupe.map(function(x,i){ return {x:x, i:i, kind:"dupe"}; }));
    if(list.length){
      h += '<div style="max-height:220px; overflow:auto; padding:0 12px">'+list.map(function(o){
        return '<label style="display:block"><input type="checkbox" class="cbImpPick" data-k="'+o.kind+'" data-i="'+o.i+'"'+(o.kind==="add"?' checked':'')+'> '+
          esc(fmtKst(o.x.row.occurred_at))+' · '+esc(payloadText(o.x.row.kind, o.x.row.payload))+
          (o.kind==="dupe" ? ' <b>('+tr("같은 기록이 이미 있음","same record exists")+')</b>' : '')+
          (o.x.row.source==="agent_request" ? ' · '+tr("에이전트","agent") : '')+'</label>';
      }).join("")+'</div><button class="btn" id="cbImpRun" style="margin:6px 12px; width:auto">'+tr("선택한 기록 가져오기","Import selected")+'</button>';
    }
    box.innerHTML = h; setMsg("");
    var run = el("cbImpRun"); if(run) run.onclick = runImport;
  }).catch(function(e){ setMsg(errText(e)); });
}
function runImport(){
  if(!scope.valid())return;
  var c = ui.importPreview; if(!c) return;
  var evs = Array.prototype.filter.call(document.querySelectorAll(".cbImpPick"), function(b){ return b.checked; })
    .map(function(b){ return (b.dataset.k==="add" ? c.add : c.dupe)[+b.dataset.i].ev; });
  if(!evs.length) return;
  if(!confirm(tr(evs.length+"건을 이 기기 기록에 추가할까요? 가져오기 전 상태는 자동 백업돼 되돌릴 수 있어요.","Add "+evs.length+" records to this device? A backup is kept so you can undo."))) return;
  importLocalEvents(evs).then(function(r){
    if(r.ok){ setMsg(tr(r.added+"건을 가져왔어요","Imported "+r.added)); ui.importPreview = null; render(); }
    else setMsg(tr("가져오지 못했어요","Import failed")+" ("+r.reason+")");
  });
}

window.CloudBridge = {
  syncAgentRecords:syncAgentRecords, removeLocalByCloudId:removeLocalByCloudId,
  SCHEMA:SCHEMA, LOCAL_KEY:LOCAL_KEY, ENABLED_KEY:ENABLED_KEY, IDMAP_KEY:IDMAP_KEY, SESSION_KEY:SESSION_KEY, REMEMBER_KEY:REMEMBER_KEY, UPLOAD_KEY_PREFIX:UPLOAD_KEY_PREFIX,
  configured:configured, isEnabled:isEnabled, sha256Hex:sha256Hex,
  makeRawBackup:makeRawBackup, verifyRawBackup:verifyRawBackup, restoreRawBackup:restoreRawBackup,
  convertEvent:convertEvent, classifyLocal:classifyLocal, toItem:toItem, assignIds:assignIds,
  signIn:signIn, signOut:signOut, api:api, makePlan:makePlan, runPlan:runPlan, readUpload:readUpload, summarizePlan:summarizePlan,
  remoteToLocal:remoteToLocal, classifyRemote:classifyRemote, importLocalEvents:importLocalEvents, undoImport:undoImport, IMPORT_BACKUP_KEY:IMPORT_BACKUP_KEY,
  render:render, _ui:ui, _api:api
};
function boot(){
  try{
    var pend = takePending();
    if(pend){ if(pend.mode) ui.mode = pend.mode; if(pend.msg) ui.msg = pend.msg; }
    var note = scope.takeNotice(); if(note){ ui.msg = note; try{ if(typeof toast==="function") toast(note); }catch(e){} }
    var r = configured() ? consumeAuthRedirect() : null;
    if(r){
      localStorage.setItem(ENABLED_KEY, "1");
      if(r.error) ui.msg = tr("메일 링크를 처리하지 못했어요: ","Could not use the email link: ")+r.error;
      else if(r.type==="recovery"){ ui.mode = "newpw"; ui.msg = tr("새 비밀번호를 정하세요(설정 → 클라우드).","Set a new password (Settings → Cloud)."); }
      else ui.msg = tr("이메일 인증이 끝나 로그인됐어요","Email confirmed and signed in");
      /* 다른 계정 칸으로 바뀌어 다시 열리면 이 안내를 다음 화면에 넘긴다. */
      if(!scope.valid()) setPending({mode:ui.mode, msg:ui.msg});
    }
  }catch(e){}
  render();
}
try{ if(document.readyState==="loading") document.addEventListener("DOMContentLoaded", boot); else boot(); }catch(e){}
})();
