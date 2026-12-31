/* 약효일지 건강 앱 자료 → 회원판 서버 올리기(iOS 전용) — 2026-12-31
   설정 탭 "회원판 · 건강 앱 자료" 카드. 로그인은 위 "회원판 · 시계 자료" 카드(watch-cloud.js)와 같이 쓴다.

   - 기본 꺼짐. 회원판으로 로그인하고, [선택] 동의를 체크하고 켜야만 올라간다. 시계 요약 동의와 따로다.
   - 켜면 건강 앱 읽기 허락 창이 뜬다(처음 한 번). 무엇을 허락할지는 형이 그 창에서 고른다.
   - 올리는 것: 수면 구간·단계, 심박·안정 심박·심박변이, 걸음 수(1분 합), 걷는 속도·보폭·걸음 비대칭·두 발 지지,
     서 있던 시간, 운동 기록. 건강 앱의 다른 자료·약효일지 기록·메모는 보내지 않는다.
   - 서버: public.upload_health_samples (supabase/migrations/20261231000000_diary_health_samples.sql).
     같은 (종류, 시작, 라벨)은 덮어쓰므로 여러 번 올려도 줄이 늘지 않는다.
   - 아이폰 쪽(ios/App/App/HealthReader.swift)이 종류마다 "어디까지 읽었나"(앵커)를 기억하고,
     여기서 서버에 다 올린 뒤에만 commit해서 앞으로 보낸다. 끊기면 다음에 같은 것부터 다시 올린다.
   - 언제: 앱을 열 때, 앱이 켜져 있는 동안 15분마다, "지금 올리기".
   - 수면 → 일지(2026-12-31 추가, 기본 꺼짐): 켜면 올린 뒤마다 서버 health_sleep_to_diary가 밤잠의 잠든·깬 시각을
     회원판 일지(diary_events, 출처 health_auto)에 '수면' 기록으로 넣는다. 같은 밤에 회원이 직접 적은 잠든·깬 기록이
     있으면 서버가 그쪽을 쓰고 자동 기록은 빼거나 지운다. 끌 때 자동 기록을 지울지 고른다.
     (supabase/migrations/20261231120000_diary_health_sleep_diary.sql)
   - 안드로이드·웹(PWA)에서는 카드를 숨기고 아무것도 하지 않는다. */
(function(){
  "use strict";
  var CONSENT_VERSION = "health-2026-12-31";
  var ON_KEY = "yk_health_cloud_on_v1";
  var LAST_KEY = "yk_health_cloud_last_v1";     /* {at: 올린 시각(ms), sent, saved} */
  var SLEEP_LAST_KEY = "yk_health_sleep_last_v1"; /* {at, written, removed} 마지막 수면 → 일지 결과 */
  var SLEEP_DAYS = 3;                             /* 보통은 최근 3일 밤만 다시 맞춘다 */
  var SLEEP_BACKFILL_DAYS = 14;                   /* 처음 켤 때 지난 2주 */
  var BATCH = 1000;
  var MAX_ROUNDS = 25;                            /* 한 번에 최대 25바퀴(처음 30일치도 보통 몇 바퀴면 끝) */
  var PERIOD_MS = 15 * 60000;
  var KINDS = { sleep: 1, hr: 1, hr_rest: 1, hrv: 1, steps: 1, walk_speed: 1, step_len: 1, walk_asym: 1, double_support: 1, stand: 1, workout: 1 };

  var C = window.Capacitor;
  var isIOS = false;
  try{ isIOS = !!(C && typeof C.getPlatform === "function" && C.getPlatform() === "ios"); }catch(e){}
  if(!isIOS) return;
  function getPlugin(){
    try{
      if(typeof C.isPluginAvailable === "function" && !C.isPluginAvailable("YKHealth")) return null;
      if(typeof C.registerPlugin === "function") return C.registerPlugin("YKHealth");
    }catch(e){}
    try{ return (C.Plugins && C.Plugins.YKHealth) || null; }catch(e){ return null; }
  }
  var plugin = getPlugin();
  if(!plugin) return;

  function cloud(){ return window.YK_WATCH_CLOUD || null; }
  function tr(ko, en){ try{ return (typeof currentLang === "function" && currentLang() === "en") ? en : ko; }catch(e){ return ko; } }
  function esc(s){ return String(s == null ? "" : s).replace(/[&<>"']/g, function(c){ return {"&":"&amp;","<":"&lt;",">":"&gt;","\"":"&quot;","'":"&#39;"}[c]; }); }
  function readJson(k){ try{ return JSON.parse(localStorage.getItem(k)); }catch(e){ return null; } }
  function writeJson(k, v){ try{ if(v == null) localStorage.removeItem(k); else localStorage.setItem(k, JSON.stringify(v)); }catch(e){} }
  function isOn(){ try{ return localStorage.getItem(ON_KEY) === "1"; }catch(e){ return false; } }
  function setOn(v){ try{ if(v) localStorage.setItem(ON_KEY, "1"); else localStorage.removeItem(ON_KEY); }catch(e){} }
  function session(){ var c = cloud(); return c && c.getSession ? c.getSession() : null; }
  function rpc(name, args){ var c = cloud(); return c && c.rpc ? c.rpc(name, args) : Promise.reject(Object.assign(new Error("NO_SESSION"), { status: 401 })); }
  function errText(e){
    if(e && /HEALTH_UPLOAD_OFF/.test(e.message)) return tr("서버에서 건강 앱 자료 올리기가 꺼져 있어요. 다시 켜 주세요.", "Health upload is off on the server. Turn it on again.");
    var c = cloud(); return c && c.errText ? c.errText(e) : tr("요청이 실패했어요", "Request failed");
  }

  /* 서버 규칙에 맞는 것만 보낸다(틀린 것은 서버도 건너뛰지만 미리 거른다) */
  function clean(it){
    if(!it || !KINDS[it.k] || typeof it.s !== "number" || typeof it.e !== "number" || typeof it.v !== "number" || !isFinite(it.v)) return null;
    var o = { k: it.k, s: it.s, e: Math.max(it.e, it.s), v: it.v };
    if(typeof it.l === "string" && it.l) o.l = it.l;
    if(it.d === "watch" || it.d === "phone" || it.d === "other" || it.d === "mix") o.d = it.d;
    return o;
  }

  function tzName(){ try{ var z = Intl.DateTimeFormat().resolvedOptions().timeZone; return /^[A-Za-z0-9_+\/-]{1,64}$/.test(z || "") ? z : "Asia/Seoul"; }catch(e){ return "Asia/Seoul"; } }
  /* 수면 → 일지. 서버가 켜짐 여부·회원 기록 우선·중복을 모두 판단한다. 실패해도 올리기에는 영향 없음. */
  function syncSleep(days){
    if(!session()) return Promise.resolve(null);
    if(ui.server && ui.server.sleep_to_diary === false) return Promise.resolve(null);
    return rpc("health_sleep_to_diary", { p_days: days || SLEEP_DAYS, p_tz: tzName() }).then(function(r){
      if(r && r.enabled) writeJson(SLEEP_LAST_KEY, { at: Date.now(), written: r.written || 0, removed: r.removed || 0, nights: r.nights || 0 });
      if(r && (r.written || r.removed) && window.YK_HEALTH_SLEEP_LOG) window.YK_HEALTH_SLEEP_LOG._reset();   /* 기록 탭 다시 읽게 */
      return r;
    }).catch(function(){ return null; });
  }

  var uploading = null;
  var ui = { msg: "", busy: false, server: null, consent: false, sleepWant: null };  /* sleepWant: 서버에 바꾸는 중인 수면 토글 값 */

  function sendAll(items){
    var saved = 0, i = 0;
    function next(){
      if(i >= items.length) return Promise.resolve(saved);
      var part = items.slice(i, i + BATCH); i += BATCH;
      return rpc("upload_health_samples", { p_items: part }).then(function(r){ saved += (r && r.saved) || 0; return next(); });
    }
    return next();
  }

  function upload(manual){
    if(!isOn() || !session()) return Promise.resolve(null);
    if(uploading) return uploading;
    var sent = 0, saved = 0, rounds = 0;
    function round(){
      rounds++;
      return plugin.fetch({ max: 2000 }).then(function(r){
        var items = ((r && r.items) || []).map(clean).filter(Boolean);
        return sendAll(items).then(function(n){
          sent += items.length; saved += n;
          /* 서버에 다 올라간 뒤에만 "여기까지 읽었음"을 저장 */
          return plugin.commit({ anchors: (r && r.anchors) || {} });
        }).then(function(){
          if(r && r.more && rounds < MAX_ROUNDS) return round();
        });
      });
    }
    uploading = round().then(function(){
      writeJson(LAST_KEY, { at: Date.now(), sent: sent, saved: saved });
      if(manual) ui.msg = sent ? tr(sent + "개를 올렸어요", "Uploaded " + sent + " items") : tr("새로 올릴 건강 앱 자료가 없어요", "Nothing new to upload");
      return syncSleep(SLEEP_DAYS).then(function(){ return { sent: sent, saved: saved }; });
    }).catch(function(e){
      if(e && /HEALTH_UPLOAD_OFF/.test(e.message)) setOn(false);
      ui.msg = errText(e);
      return null;
    }).finally(function(){ uploading = null; render(); });
    return uploading;
  }

  function refreshServerStatus(){
    if(!session()) return Promise.resolve();
    return rpc("health_upload_status").then(function(st){
      ui.server = st;
      if(st && st.enabled === false && isOn()) setOn(false);   /* 다른 기기에서 끈 경우 */
    }).catch(function(){}).finally(render);
  }

  /* ---------- 화면 ---------- */
  function fmtTime(ms){
    if(!ms) return "-";
    var d = new Date(ms); function p(n){ return ("0" + n).slice(-2); }
    return (d.getMonth() + 1) + "/" + d.getDate() + " " + p(d.getHours()) + ":" + p(d.getMinutes());
  }
  function render(){
    var h = document.getElementById("healthCloudCard"); if(!h) return;
    var lbl = document.getElementById("healthCloudLabel");
    if(lbl){ lbl.style.display = ""; lbl.textContent = tr("회원판 · 건강 앱 자료", "Members · Health app data"); }
    h.style.display = "";
    var s = session(), on = isOn(), last = readJson(LAST_KEY) || {};
    var html = '<div class="li"><div class="grow"><div class="name">' + tr("회원판에 건강 앱 자료 올리기", "Upload Health app data to the members server") + '</div><div class="meta">' +
      tr("켜면 건강 앱의 수면·심박·걸음·서 있던 시간·운동 기록을 회원판 서버에 올려, 복약·상태 기록과 시각을 겹쳐 볼 수 있어요. 건강 앱의 다른 자료·약효일지 기록·메모는 보내지 않아요. 기본은 꺼짐이에요.",
         "When on, sleep, heart rate, steps, stand time and workouts from the Health app are uploaded to the members server to view alongside your diary. Other Health data, diary records and notes are never sent. Off by default.") +
      ' <a href="privacy.html" target="_blank" rel="noopener">' + tr("개인정보 처리방침", "Privacy policy") + '</a></div></div>' +
      (s ? '<div class="toggle' + (on ? ' on' : '') + '" id="hcToggle" role="switch" aria-checked="' + on + '"></div>' : '') + '</div>';
    if(!s){
      html += '<div class="li"><div class="meta">' + tr("위 '회원판 · 시계 자료' 칸에서 회원판에 먼저 로그인하세요.", "Sign in first in the 'Members · Watch data' card above.") + '</div></div>';
    } else if(!on){
      html += '<div class="li" id="hcConsentRow" style="flex-wrap:wrap; gap:6px"><label for="hcConsent" style="display:flex; gap:12px; align-items:flex-start; width:100%; cursor:pointer"><input id="hcConsent" type="checkbox" style="flex:0 0 28px; width:28px; height:28px; min-width:28px; margin:2px 0 0; accent-color:var(--accent)"' + (ui.consent ? " checked" : "") + '><span class="meta" style="flex:1; min-width:0">' +
        tr("[선택] 건강 앱 자료 서버 저장 동의 — 항목: 건강 앱에서 읽기를 허락한 수면(시각·단계), 심박(측정값·안정 시 심박·심박변이), 걸음(수·걷는 속도·보폭·비대칭·두 발 지지), 서 있던 시간, 운동 기록과 각 시각·측정 기기 종류. " +
           "목적: 내 복약·상태 기록과 겹쳐 보기, 내가 연결한 AI의 조회. 보관: '끄고 서버 자료 지우기'를 누르거나 탈퇴하면 삭제. 동의하지 않아도 앱과 시계는 그대로 쓸 수 있어요.",
           "[Optional] Consent to store Health app data — sleep (times, stages), heart rate (samples, resting, HRV), walking (steps, speed, step length, asymmetry, double support), stand time and workouts you allow in the Health prompt, with times and device type; " +
           "to view with your diary and for AIs you link; deleted when you choose 'Turn off and delete' or leave. The app and watch work without it.") +
        '</span></label><button class="btn" id="hcOn" style="width:auto"' + (ui.busy ? " disabled" : "") + '>' + tr("켜기", "Turn on") + '</button></div>';
    } else {
      var st = ui.server;
      html += '<div class="li"><div class="grow"><div class="meta">' +
        tr("마지막으로 올린 때", "Last upload") + ': ' + fmtTime(last.at) +
        (st && typeof st.samples === "number" ? ' · ' + tr("서버에 " + st.samples + "개", st.samples + " items on server") : '') +
        (st && st.last_at ? ' · ' + tr("가장 최근 ", "latest ") + fmtTime(Date.parse(st.last_at)) : '') +
        '</div></div><button class="btn" id="hcNow" style="width:auto"' + (ui.busy || uploading ? " disabled" : "") + '>' + tr("지금 올리기", "Upload now") + '</button></div>' +
        sleepRowHtml() +
        '<div class="li"><div class="meta">' + tr("무엇을 읽을지 바꾸려면: 아이폰 설정 → 건강 → 데이터 접근 및 기기 → 약효일지", "To change what is read: iPhone Settings → Health → Data Access & Devices → 약효일지") + '</div></div>' +
        '<div class="li" style="gap:6px"><button class="btn ghost" id="hcOff" style="width:auto">' + tr("끄기", "Turn off") + '</button>' +
        '<button class="btn ghost" id="hcOffDelete" style="width:auto">' + tr("끄고 서버 자료 지우기", "Turn off and delete") + '</button></div>';
    }
    if(ui.msg) html += '<div class="li"><div class="meta" id="hcMsg">' + esc(ui.msg) + '</div></div>';
    h.innerHTML = html;
    bind();
  }
  function sleepRowHtml(){
    /* 2026-12-31 고침: 서버에 바꾸는 동안에도 누른 쪽으로 바로 보이고, 끝날 때까지 다시 눌리지 않게 */
    var st = ui.server || {}, pending = ui.sleepWant !== null, on = pending ? ui.sleepWant : st.sleep_to_diary === true, last = readJson(SLEEP_LAST_KEY) || {};
    return '<div class="li"><div class="grow"><div class="name">' + tr("수면을 일지에 자동 기록", "Add sleep to the diary automatically") + '</div><div class="meta">' +
      tr("켜면 건강 앱의 밤잠(잠든·깬 시각, 잔 시간)을 회원판 일지에 '수면' 기록으로 넣어요. 출처가 '건강 앱 자동'으로 따로 표시돼요. 같은 밤에 직접 적은 잠든·깬 기록이 있으면 그 기록을 쓰고 자동 기록은 빼요. 낮잠은 넣지 않아요.",
         "When on, your night sleep from the Health app (fell asleep, woke up, minutes asleep) is added to the members diary as a sleep record, marked as 'Health app auto'. If you logged sleep yourself that night, yours is used instead. Naps are not added.") +
      (pending ? '<br>' + (ui.sleepWant ? tr("켜는 중… 지난 2주를 맞추느라 몇 초 걸려요.", "Turning on… matching the last 2 weeks takes a few seconds.") : tr("끄는 중…", "Turning off…")) :
       on && typeof st.sleep_events === "number" ? '<br>' + tr("일지에 들어간 자동 수면 기록 " + st.sleep_events + "개", st.sleep_events + " automatic sleep records in the diary") + (last.at ? ' · ' + tr("마지막 확인 ", "last checked ") + fmtTime(last.at) : '') : '') +
      '</div></div><div class="toggle' + (on ? ' on' : '') + '" id="hcSleepToggle" role="switch" aria-checked="' + on + '"' + (pending || ui.busy ? ' aria-disabled="true" style="opacity:.55"' : '') + '></div></div>';
  }
  function setSleep(on){
    if(ui.busy || ui.sleepWant !== null) return Promise.resolve();   /* 바꾸는 중에는 다시 누른 것 무시 */
    if(on){
      ui.sleepWant = true;
      return busy(rpc("health_sleep_diary_set", { p_on: true }).then(function(){
        ui.server = Object.assign({}, ui.server, { sleep_to_diary: true });
        return syncSleep(SLEEP_BACKFILL_DAYS);
      }).then(function(r){
        var n = (r && r.nights) || 0;
        ui.msg = n ? tr("켰어요. 지난 2주 밤잠 " + n + "번을 일지에 맞췄어요.", "On. Matched " + n + " nights from the last 2 weeks.")
                   : tr("켰어요. 밤잠 자료가 올라오면 일지에 넣을게요.", "On. Sleep will be added once night sleep data arrives.");
        return refreshServerStatus();
      }, function(e){ ui.msg = errText(e); }).finally(function(){ ui.sleepWant = null; }));
    }
    /* 끌 때는 묻기만 하고 기록은 남긴다(지우기는 '끄고 서버 자료 지우기'). 한 번 더 누른 것이 기록 삭제로 가지 않게 */
    if(!window.confirm(tr("수면 자동 기록을 끌까요? 이미 일지에 들어간 수면 기록은 그대로 남아요.",
                          "Turn off automatic sleep records? Records already in the diary stay."))) return Promise.resolve();
    ui.sleepWant = false;
    return busy(rpc("health_sleep_diary_set", { p_on: false, p_delete: false }).then(function(){
      ui.msg = tr("껐어요. 이미 들어간 기록은 남아 있어요.", "Off. Existing records kept.");
      return refreshServerStatus();
    }, function(e){ ui.msg = errText(e); }).finally(function(){ ui.sleepWant = null; }));
  }
  function click(id, fn){ var b = document.getElementById(id); if(b) b.onclick = fn; }
  function busy(p){ ui.busy = true; render(); return p.finally(function(){ ui.busy = false; render(); }); }
  function bind(){
    var c = document.getElementById("hcConsent"); if(c) c.onchange = function(){ ui.consent = c.checked; };
    click("hcOn", function(){
      if(!ui.consent){ pointAtConsent(); return; }
      busy(rpc("health_upload_enable", { p_consent_version: CONSENT_VERSION }).then(function(){
        /* 건강 앱 허락 창(처음 한 번). 허락 안 한 종류는 그냥 비어서 나온다 */
        return plugin.requestAuthorization().catch(function(){ return null; });
      }).then(function(){
        setOn(true); ui.msg = tr("켰어요. 지금 올리는 중이에요.", "On. Uploading now.");
        return upload(true).then(refreshServerStatus);
      }, function(e){ ui.msg = errText(e); }));
    });
    click("hcNow", function(){ ui.msg = tr("올리는 중…", "Uploading…"); render(); upload(true).then(refreshServerStatus); });
    click("hcToggle", function(){
      if(ui.busy || ui.sleepWant !== null) return;
      if(!isOn() && !ui.consent){ pointAtConsent(); return; }
      if(isOn()){   /* 2026-12-31 고침: 위 큰 스위치는 바로 아래 수면 스위치와 헷갈려서, 끌 때 한 번 묻는다 */
        if(!window.confirm(tr("건강 앱 자료 올리기를 끌까요? 수면 자동 기록도 같이 멈춰요. 서버 자료는 남아요.",
                              "Turn off Health app upload? Automatic sleep records stop too. Server data stays."))) return;
        turnOff(false); return;
      }
      var b = document.getElementById("hcOn"); if(b) b.click();
    });
    click("hcSleepToggle", function(){ setSleep(!(ui.server && ui.server.sleep_to_diary === true)); });
    click("hcOff", function(){ if(!ui.busy) turnOff(false); });
    click("hcOffDelete", function(){
      if(!window.confirm(tr("서버에 올라간 건강 앱 자료를 모두 지울까요? 일지에 자동으로 넣은 수면 기록도 같이 지워져요. 건강 앱 안의 자료는 그대로예요. 되돌릴 수 없어요.",
                             "Delete all uploaded Health app data from the server? Automatic sleep records in the diary are deleted too. Data in the Health app stays. This can't be undone."))) return;
      turnOff(true);
    });
  }
  function pointAtConsent(){
    ui.msg = tr("아래 동의 칸에 체크한 뒤 켜기를 눌러 주세요", "Tick the consent box below, then press Turn on");
    render();
    var row = document.getElementById("hcConsentRow");
    if(row){
      try{ row.scrollIntoView({ behavior: "smooth", block: "center" }); }catch(e){}
      row.style.outline = "2px solid var(--accent)"; row.style.borderRadius = "10px";
      setTimeout(function(){ var r = document.getElementById("hcConsentRow"); if(r) r.style.outline = ""; }, 2500);
    }
  }
  function turnOff(del){
    busy(rpc("health_upload_disable", { p_delete_data: !!del }).then(function(r){
      setOn(false); ui.consent = false;
      if(del){ writeJson(LAST_KEY, null); return Promise.resolve(plugin.reset()).catch(function(){}).then(function(){ return r; }); }
      return r;
    }).then(function(r){
      ui.msg = del ? tr("껐고, 서버 자료 " + ((r && r.deleted_samples) || 0) + "개" + ((r && r.deleted_sleep_events) ? "와 자동 수면 기록 " + r.deleted_sleep_events + "개" : "") + "를 지웠어요", "Off; deleted " + ((r && r.deleted_samples) || 0) + " items") : tr("껐어요. 서버 자료는 남아 있어요.", "Off. Server data kept.");
      return refreshServerStatus();
    }, function(e){ ui.msg = errText(e); }));
  }

  /* ---------- 언제 올리나 ---------- */
  var debounce = null;
  function soon(ms){ clearTimeout(debounce); debounce = setTimeout(function(){ upload(false).then(function(r){ if(r) refreshServerStatus(); }); }, ms); }
  document.addEventListener("visibilitychange", function(){ if(document.visibilityState === "visible") soon(10000); });
  setInterval(function(){ if(document.visibilityState !== "hidden") soon(0); }, PERIOD_MS);

  window.YK_HEALTH_CLOUD = { upload: upload, isOn: isOn, render: render, syncSleep: syncSleep, _consentVersion: CONSENT_VERSION };
  Promise.resolve(window.YK_WATCH && window.YK_WATCH.ready).then(function(){ render(); if(session()) refreshServerStatus(); if(isOn()) soon(7000); });
})();
