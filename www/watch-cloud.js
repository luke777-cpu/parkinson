/* 약효일지 애플워치 요약 → 회원판 서버 올리기(iOS 전용) — 2026-12-25
   설정 탭 "애플워치 요약 서버에 올리기" 카드.

   - 기본 꺼짐. 회원판(초대 코드로 가입한 계정)으로 로그인하고, [선택] 동의를 체크하고 켜야만 올라간다.
   - 올리는 것: 시계가 만든 1분 요약(t, src, act, trem, tremAmp, dysk, unk, n)뿐. 50Hz 원자료·약효일지 기록·메모는 보내지 않는다.
   - 서버: public.upload_watch_minutes (supabase/migrations/20261225090000_diary_watch_minutes.sql).
     같은 (분, 출처)는 덮어쓰므로 여러 번 올려도 줄이 늘지 않는다.
   - 언제: 앱을 열 때, 시계 자료가 새로 들어올 때, 앱이 켜져 있는 동안 15분마다, "지금 올리기".
     아이폰 앱 안에 30일 남아 있으니 며칠 안 열어도 다음에 열 때 밀린 것까지 올라간다.
   - AI 전용 계정·다른 사람 계정은 쓸 수 없다(서버 RLS가 막고, 화면에서도 먼저 막는다).
   - 안드로이드·웹(PWA)에서는 카드를 숨기고 아무것도 하지 않는다. */
(function(){
  "use strict";
  var CFG = {
    url: "https://hvfqujnazjlofjcxbeft.supabase.co",
    key: "sb_publishable_giZSWsc7mnrtfb745S2S-w_TyzkzhYA",   /* 공개 값(회원판 cloud-config.js와 같음) */
    membersUrl: "https://luke777-cpu.github.io/parkinson/easteregg/members/"
  };
  var CONSENT_VERSION = "watch-2026-12-25";
  var ON_KEY = "yk_watch_cloud_on_v1";
  var SESSION_KEY = "yk_watch_cloud_session_v1";
  var LAST_KEY = "yk_watch_cloud_last_v1";        /* {t: 올린 가장 늦은 분(ms), at: 올린 시각(ms), saved: 마지막 저장 수} */
  var BATCH = 1000;
  var OVERLAP_MS = 26 * 3600000;                   /* 늦게 도착한 분(애플 API 결과 등)도 다시 올리도록 겹쳐 올림 */
  var KEEP_MS = 30 * 86400000;                     /* 아이폰 앱이 30일만 보관 */
  var PERIOD_MS = 15 * 60000;

  var watch = window.YK_WATCH;
  if(!watch || !watch.isIOS) return;

  function tr(ko, en){ try{ return (typeof currentLang === "function" && currentLang() === "en") ? en : ko; }catch(e){ return ko; } }
  function esc(s){ return String(s == null ? "" : s).replace(/[&<>"']/g, function(c){ return {"&":"&amp;","<":"&lt;",">":"&gt;","\"":"&quot;","'":"&#39;"}[c]; }); }
  function readJson(k){ try{ return JSON.parse(localStorage.getItem(k)); }catch(e){ return null; } }
  function writeJson(k, v){ try{ if(v == null) localStorage.removeItem(k); else localStorage.setItem(k, JSON.stringify(v)); }catch(e){} }
  function isOn(){ try{ return localStorage.getItem(ON_KEY) === "1"; }catch(e){ return false; } }
  function setOn(v){ try{ if(v) localStorage.setItem(ON_KEY, "1"); else localStorage.removeItem(ON_KEY); }catch(e){} }

  /* ---------- 네트워크 ---------- */
  function netFetch(url, init){
    var ctrl = (typeof AbortController !== "undefined") ? new AbortController() : null;
    var t = ctrl ? setTimeout(function(){ ctrl.abort(); }, 15000) : null;
    init = init || {}; if(ctrl) init.signal = ctrl.signal; init.cache = "no-store";
    return fetch(url, init).finally(function(){ if(t) clearTimeout(t); });
  }
  function readBody(r){
    return r.text().then(function(t){ var j = null; try{ j = t ? JSON.parse(t) : null; }catch(e){}
      if(!r.ok){ var e = new Error((j && (j.message || j.msg || j.error_description)) || ("HTTP_" + r.status)); e.status = r.status; throw e; }
      return j; });
  }
  function authCall(path, body){
    return netFetch(CFG.url + "/auth/v1" + path, { method: "POST", headers: { apikey: CFG.key, "content-type": "application/json" }, body: JSON.stringify(body) }).then(readBody);
  }
  function storeToken(j){
    var s = { access_token: j.access_token, refresh_token: j.refresh_token, expires_at: j.expires_at || Math.floor(Date.now() / 1000) + (j.expires_in || 3600),
              user_id: j.user && j.user.id, email: j.user && j.user.email };
    writeJson(SESSION_KEY, s); return s;
  }
  function getSession(){ return readJson(SESSION_KEY); }
  var refreshing = null;
  function ensureSession(){
    var s = getSession();
    if(!s) return Promise.reject(Object.assign(new Error("NO_SESSION"), { status: 401 }));
    if(s.expires_at && s.expires_at * 1000 > Date.now() + 60000) return Promise.resolve(s);
    if(!refreshing){
      refreshing = authCall("/token?grant_type=refresh_token", { refresh_token: s.refresh_token }).then(storeToken, function(e){
        if(e && e.status >= 400 && e.status < 500) writeJson(SESSION_KEY, null);
        throw e;
      }).finally(function(){ refreshing = null; });
    }
    return refreshing;
  }
  function rest(method, path, body){
    return ensureSession().then(function(s){
      return netFetch(CFG.url + "/rest/v1" + path, { method: method,
        headers: { apikey: CFG.key, authorization: "Bearer " + s.access_token, "content-type": "application/json", accept: "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body) }).then(readBody);
    });
  }
  function rpc(name, args){ return rest("POST", "/rpc/" + name, args || {}); }

  function signIn(email, pw){
    return authCall("/token?grant_type=password", { email: email, password: pw }).then(storeToken).then(function(s){
      /* AI 전용 계정이면 쓰지 않는다(서버도 막는다) */
      return rest("GET", "/diary_agent_links?select=agent_id&agent_id=eq." + encodeURIComponent(s.user_id) + "&limit=1").then(function(rows){
        if(rows && rows.length){ signOut(); throw Object.assign(new Error("AGENT_ACCOUNT"), { status: 403 }); }
        return s;
      });
    });
  }
  function signOut(){
    var s = getSession(); writeJson(SESSION_KEY, null); setOn(false);
    if(!s) return Promise.resolve();
    return netFetch(CFG.url + "/auth/v1/logout", { method: "POST", headers: { apikey: CFG.key, authorization: "Bearer " + s.access_token } }).catch(function(){});
  }

  function errText(e){
    if(!e) return tr("알 수 없는 오류", "Unknown error");
    if(e.message === "AGENT_ACCOUNT") return tr("AI 전용 계정으로는 쓸 수 없어요. 본인 회원 계정으로 로그인하세요.", "AI-only accounts can't be used. Sign in with your own account.");
    if(e.name === "AbortError" || e.name === "TypeError") return tr("연결할 수 없어요. 시계 자료는 아이폰에 그대로 있고, 다음에 올라가요.", "Can't connect. Data stays on the phone and will upload later.");
    if(e.status === 401 || e.message === "NO_SESSION") return tr("로그인이 필요해요", "Please sign in");
    if(e.status === 400 && /invalid login credentials/i.test(e.message)) return tr("이메일 또는 비밀번호를 확인하세요", "Check email or password");
    if(/WATCH_UPLOAD_OFF/.test(e.message)) return tr("서버에서 올리기가 꺼져 있어요. 다시 켜 주세요.", "Upload is off on the server. Turn it on again.");
    if(e.status === 403) return tr("권한이 없어요", "Not allowed");
    if(e.status === 429) return tr("요청이 많아요. 잠시 후 다시 해 주세요.", "Rate limited. Try later.");
    if(e.status >= 500) return tr("서버가 응답하지 않아요. 다음에 다시 올라가요.", "Server unavailable. Will retry later.");
    return tr("요청이 실패했어요", "Request failed");
  }

  /* ---------- 올리기 ---------- */
  function clean(m){
    var o = { t: m.t, src: m.src };
    ["act", "trem", "tremAmp", "dysk", "unk", "n"].forEach(function(k){ if(typeof m[k] === "number" && isFinite(m[k])) o[k] = m[k]; });
    return o;
  }
  var uploading = null;
  var ui = { msg: "", busy: false, server: null, consent: false };

  function upload(manual){
    if(!isOn() || !getSession()) return Promise.resolve(null);
    if(uploading) return uploading;
    var last = readJson(LAST_KEY) || {};
    var since = last.t ? Math.max(0, last.t - OVERLAP_MS) : Date.now() - KEEP_MS;
    uploading = watch.fetchMinutes(since).then(function(list){
      list = (list || []).filter(function(m){ return m && typeof m.t === "number" && (m.src === "acc" || m.src === "mda"); })
        .sort(function(a, b){ return a.t - b.t; }).map(clean);
      var saved = 0, maxT = last.t || 0, i = 0;
      function next(){
        if(i >= list.length) return Promise.resolve();
        var part = list.slice(i, i + BATCH); i += BATCH;
        return rpc("upload_watch_minutes", { p_items: part }).then(function(r){
          saved += (r && r.saved) || 0;
          maxT = Math.max(maxT, part[part.length - 1].t);
          writeJson(LAST_KEY, { t: maxT, at: Date.now(), saved: saved });  /* 중간에 끊겨도 여기까지는 다음에 안 다시 함 */
          return next();
        });
      }
      return next().then(function(){
        writeJson(LAST_KEY, { t: maxT || last.t || 0, at: Date.now(), saved: saved, sent: list.length });
        if(manual) ui.msg = list.length ? tr(list.length + "분치를 올렸어요", "Uploaded " + list.length + " minutes") : tr("새로 올릴 시계 자료가 없어요", "Nothing new to upload");
        return { sent: list.length, saved: saved };
      });
    }).catch(function(e){
      if(e && /WATCH_UPLOAD_OFF/.test(e.message)) setOn(false);
      if(e && e.status === 401) { /* 세션 만료 → 다시 로그인 */ }
      ui.msg = errText(e);
      return null;
    }).finally(function(){ uploading = null; render(); });
    return uploading;
  }

  function refreshServerStatus(){
    if(!getSession()) return Promise.resolve();
    return rpc("watch_upload_status").then(function(st){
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
  function host(){ return document.getElementById("watchCloudCard"); }
  function render(){
    var h = host(); if(!h) return;
    var lbl = document.getElementById("watchCloudLabel");
    if(lbl){ lbl.style.display = ""; lbl.textContent = tr("회원판 · 시계 자료", "Members · Watch data"); }
    h.style.display = "";
    var s = getSession(), on = isOn(), last = readJson(LAST_KEY) || {};
    var html = '<div class="li"><div class="grow"><div class="name">' + tr("회원판에 시계 자료 올리기", "Upload watch data to the members server") + '</div><div class="meta">' +
      tr("켜면 시계가 만든 1분 요약(움직임·떨림 추정치)만 회원판 서버에 올라가, 복약·상태 기록과 함께 볼 수 있어요. 원자료·약효일지 기록·메모는 보내지 않아요. 기본은 꺼짐이에요.",
         "When on, only the watch's 1-minute summary (movement/tremor estimates) is uploaded to the members server. Raw data, diary records and notes are never sent. Off by default.") +
      ' <a href="privacy.html" target="_blank" rel="noopener">' + tr("개인정보 처리방침", "Privacy policy") + '</a></div></div>' +
      (s ? '<div class="toggle' + (on ? ' on' : '') + '" id="wcToggle" role="switch" aria-checked="' + on + '"></div>' : '') + '</div>';
    if(!s){
      html += '<div class="li" style="flex-wrap:wrap; gap:6px"><div class="meta" style="width:100%">' +
        tr("약효일지 회원판에서 가입한 계정으로 로그인하세요. 가입은 초대 코드로 회원판에서 해요.", "Sign in with your members account (sign-up is on the members site with an invite code).") + '</div>' +
        '<input id="wcEmail" type="email" autocomplete="username" placeholder="' + tr("이메일", "Email") + '" style="flex:1; min-width:150px">' +
        '<input id="wcPw" type="password" autocomplete="current-password" placeholder="' + tr("비밀번호", "Password") + '" style="flex:1; min-width:130px">' +
        '<button class="btn" id="wcLogin" style="width:auto"' + (ui.busy ? " disabled" : "") + '>' + tr("로그인", "Sign in") + '</button></div>';
    } else {
      html += '<div class="li"><div class="grow"><div class="meta">' + tr("로그인됨", "Signed in") + ': ' + esc(s.email || "") + '</div></div>' +
        '<button class="btn ghost" id="wcLogout" style="width:auto">' + tr("로그아웃", "Sign out") + '</button></div>';
      if(!on){
        html += '<div class="li" id="wcConsentRow" style="flex-wrap:wrap; gap:6px"><label for="wcConsent" style="display:flex; gap:12px; align-items:flex-start; width:100%; cursor:pointer"><input id="wcConsent" type="checkbox" style="flex:0 0 28px; width:28px; height:28px; min-width:28px; margin:2px 0 0; accent-color:var(--accent)"' + (ui.consent ? " checked" : "") + '><span class="meta" style="flex:1; min-width:0">' +
          tr("[선택] 애플워치 요약 서버 저장 동의 — 항목: 1분마다의 움직임 양·떨림 비율과 세기 추정치(애플 떨림 API 허가 뒤에는 이상운동증 비율도), 시각. " +
             "목적: 내 복약·상태 기록과 겹쳐 보기, 내가 연결한 AI의 조회. 보관: '끄고 서버 자료 지우기'를 누르거나 탈퇴하면 삭제. 동의하지 않아도 앱과 시계는 그대로 쓸 수 있어요.",
             "[Optional] Consent to store watch summaries — per-minute movement and tremor estimates (and dyskinesia ratio once Apple's API is approved) with times; " +
             "to view with your diary and for AIs you link; deleted when you choose 'Turn off and delete' or leave. The app and watch work without it.") +
          '</span></label><button class="btn" id="wcOn" style="width:auto"' + (ui.busy ? " disabled" : "") + '>' + tr("켜기", "Turn on") + '</button></div>';
      } else {
        var st = ui.server;
        html += '<div class="li"><div class="grow"><div class="meta">' +
          tr("마지막으로 올린 때", "Last upload") + ': ' + fmtTime(last.at) +
          (st && typeof st.minutes === "number" ? ' · ' + tr("서버에 " + st.minutes + "분", st.minutes + " min on server") : '') +
          (st && st.last_minute ? ' · ' + tr("가장 최근 분 ", "latest ") + fmtTime(Date.parse(st.last_minute)) : '') +
          '</div></div><button class="btn" id="wcNow" style="width:auto"' + (ui.busy || uploading ? " disabled" : "") + '>' + tr("지금 올리기", "Upload now") + '</button></div>' +
          '<div class="li" style="gap:6px"><button class="btn ghost" id="wcOff" style="width:auto">' + tr("끄기", "Turn off") + '</button>' +
          '<button class="btn ghost" id="wcOffDelete" style="width:auto">' + tr("끄고 서버 자료 지우기", "Turn off and delete") + '</button></div>';
      }
    }
    if(ui.msg) html += '<div class="li"><div class="meta" id="wcMsg">' + esc(ui.msg) + '</div></div>';
    h.innerHTML = html;
    bind();
    /* 같은 로그인을 쓰는 건강 앱 자료 카드(health-cloud.js)도 다시 그린다 */
    try{ if(window.YK_HEALTH_CLOUD) window.YK_HEALTH_CLOUD.render(); }catch(e){}
    try{ if(window.YK_APP_SYNC) window.YK_APP_SYNC.render(); }catch(e){}
  }
  function click(id, fn){ var b = document.getElementById(id); if(b) b.onclick = fn; }
  function busy(p){ ui.busy = true; render(); return p.finally(function(){ ui.busy = false; render(); }); }
  function bind(){
    click("wcLogin", function(){
      var em = (document.getElementById("wcEmail").value || "").trim(), pw = document.getElementById("wcPw").value || "";
      if(!em || !pw){ ui.msg = tr("이메일과 비밀번호를 넣어 주세요", "Enter email and password"); render(); return; }
      ui.msg = "";
      busy(signIn(em, pw).then(function(){ ui.msg = tr("로그인했어요", "Signed in"); return refreshServerStatus(); }, function(e){ ui.msg = errText(e); }));
    });
    click("wcLogout", function(){ ui.server = null; ui.msg = ""; busy(signOut()); });
    var c = document.getElementById("wcConsent"); if(c) c.onchange = function(){ ui.consent = c.checked; };
    click("wcOn", function(){
      if(!ui.consent){ pointAtConsent(); return; }
      busy(rpc("watch_upload_enable", { p_consent_version: CONSENT_VERSION }).then(function(){
        setOn(true); ui.msg = tr("켰어요. 지금 올리는 중이에요.", "On. Uploading now.");
        return upload(true).then(refreshServerStatus);
      }, function(e){ ui.msg = errText(e); }));
    });
    click("wcNow", function(){ ui.msg = tr("올리는 중…", "Uploading…"); render(); upload(true).then(refreshServerStatus); });
    click("wcToggle", function(){
      if(!isOn() && !ui.consent){ pointAtConsent(); return; }
      var b = document.getElementById(isOn() ? "wcOff" : "wcOn"); if(b) b.click();
    });
    click("wcOff", function(){ turnOff(false); });
    click("wcOffDelete", function(){
      if(!window.confirm(tr("서버에 올라간 시계 요약을 모두 지울까요? 아이폰 안의 자료는 그대로예요. 되돌릴 수 없어요.",
                             "Delete all uploaded watch summaries from the server? Data on this phone stays. This can't be undone."))) return;
      turnOff(true);
    });
  }
  /* 동의 안 하고 켜기·스위치를 누르면: 안내 문구 + 동의 칸으로 스크롤 + 잠깐 강조 */
  function pointAtConsent(){
    ui.msg = tr("아래 동의 칸에 체크한 뒤 켜기를 눌러 주세요", "Tick the consent box below, then press Turn on");
    render();
    var row = document.getElementById("wcConsentRow");
    if(row){
      try{ row.scrollIntoView({ behavior: "smooth", block: "center" }); }catch(e){}
      row.style.outline = "2px solid var(--accent)"; row.style.borderRadius = "10px";
      setTimeout(function(){ var r = document.getElementById("wcConsentRow"); if(r) r.style.outline = ""; }, 2500);
    }
  }
  function turnOff(del){
    busy(rpc("watch_upload_disable", { p_delete_data: !!del }).then(function(r){
      setOn(false); ui.consent = false;
      if(del) writeJson(LAST_KEY, null);
      ui.msg = del ? tr("껐고, 서버 자료 " + ((r && r.deleted_minutes) || 0) + "분을 지웠어요", "Off; deleted " + ((r && r.deleted_minutes) || 0) + " minutes") : tr("껐어요. 서버 자료는 남아 있어요.", "Off. Server data kept.");
      return refreshServerStatus();
    }, function(e){ ui.msg = errText(e); }));
  }

  /* ---------- 언제 올리나 ---------- */
  var debounce = null;
  function soon(ms){ clearTimeout(debounce); debounce = setTimeout(function(){ upload(false).then(function(r){ if(r) refreshServerStatus(); }); }, ms); }
  if(watch.onMinutes) watch.onMinutes(function(){ soon(20000); });
  document.addEventListener("visibilitychange", function(){ if(document.visibilityState === "visible") soon(8000); });
  setInterval(function(){ if(document.visibilityState !== "hidden") soon(0); }, PERIOD_MS);

  window.YK_WATCH_CLOUD = { upload: upload, isOn: isOn, render: render, _cfg: CFG, _consentVersion: CONSENT_VERSION,
    /* health-cloud.js가 같은 회원판 로그인으로 서버를 부를 때 쓴다 */
    rpc: rpc, rest: rest, getSession: getSession, errText: errText };
  Promise.resolve(watch.ready).then(function(){ render(); if(getSession()) refreshServerStatus(); if(isOn()) soon(5000); });
})();
