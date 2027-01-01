/* 약효일지 비서 명령(시험, iOS 전용) — 2027-01-01
   설정 탭 "비서 명령 (시험)" 카드. 로그인은 위 "회원판 · 시계 자료" 카드(watch-cloud.js)와 같이 쓴다.

   어떻게 움직이나
   - 회원이 연결한 AI가 MCP(send_device_command)로 회원판 서버에 명령을 적는다.
   - 이 앱이 열려 있을 때 서버에서 명령을 가져와(assist_commands_take) 실행하고 결과를 적는다(assist_command_finish).
     · 앱을 열 때, 화면에 있는 동안 30초마다, "화면 켜 두고 바로 받기"를 켜면 8초마다.
     · 앱이 닫혀 있으면 받지 못한다(애플이 앱끼리·서버가 앱을 깨우는 걸 막음). 그 동안 온 명령은 기한 안에 다음에 연다.
   - 명령 종류(서버 표 제약으로 이 넷뿐): notify(알림), run_shortcut(허락 목록의 단축어), health_refresh(건강 앱 자료 지금 올리기),
     device_status(배터리·충전·앱 상태). 메시지 보내기·전화·결제 같은 명령은 없다.
   - 단축어는 회원이 이 카드에 적은 이름만 실행된다(서버도 같은 목록으로 거른다). 단축어 앱으로 잠깐 넘어갔다가
     끝나면 yakhyoassist:// 로 돌아와 결과(단축어가 돌려준 글)를 적는다.
   - 기본 꺼짐. 켤 때 [선택] 동의. 끄면 남은 명령은 취소, '끄고 기록 지우기'는 서버 명령·기기 기록도 지운다.
   - 서버: supabase/migrations/20270101000000_diary_assist_commands.sql
   - 안드로이드·웹(PWA)에서는 카드를 숨기고 아무것도 하지 않는다. */
(function(){
  "use strict";
  var CONSENT_VERSION = "assist-2027-01-01";
  var DEVICE_KEY = "yk_assist_device_v1";   /* {id, label} */
  var AWAKE_KEY = "yk_assist_awake_v1";
  var POLL_MS = 30000, POLL_AWAKE_MS = 8000;
  var SHORTCUT_WAIT_MS = 10 * 60000;        /* 단축어가 이 안에 돌아오지 않으면 실패로 적음 */

  var C = window.Capacitor;
  var isIOS = false;
  try{ isIOS = !!(C && typeof C.getPlatform === "function" && C.getPlatform() === "ios"); }catch(e){}
  if(!isIOS) return;
  function getPlugin(name){
    try{
      if(typeof C.isPluginAvailable === "function" && !C.isPluginAvailable(name)) return null;
      if(typeof C.registerPlugin === "function") return C.registerPlugin(name);
    }catch(e){}
    try{ return (C.Plugins && C.Plugins[name]) || null; }catch(e){ return null; }
  }
  var plugin = getPlugin("YKAssist");
  if(!plugin) return;
  function notifier(){ try{ return (C.Plugins && C.Plugins.LocalNotifications) || null; }catch(e){ return null; } }

  function cloud(){ return window.YK_WATCH_CLOUD || null; }
  function tr(ko, en){ try{ return (typeof currentLang === "function" && currentLang() === "en") ? en : ko; }catch(e){ return ko; } }
  function esc(s){ return String(s == null ? "" : s).replace(/[&<>"']/g, function(c){ return {"&":"&amp;","<":"&lt;",">":"&gt;","\"":"&quot;","'":"&#39;"}[c]; }); }
  function readJson(k){ try{ return JSON.parse(localStorage.getItem(k)); }catch(e){ return null; } }
  function writeJson(k, v){ try{ if(v == null) localStorage.removeItem(k); else localStorage.setItem(k, JSON.stringify(v)); }catch(e){} }
  function session(){ var c = cloud(); return c && c.getSession ? c.getSession() : null; }
  function rpc(name, args){ var c = cloud(); return c && c.rpc ? c.rpc(name, args) : Promise.reject(Object.assign(new Error("NO_SESSION"), { status: 401 })); }
  function rest(method, path, body){ var c = cloud(); return c && c.rest ? c.rest(method, path, body) : Promise.reject(new Error("NO_SESSION")); }
  function errText(e){
    var m = (e && e.message) || "";
    if(/ASSIST_OFF/.test(m)) return tr("서버에서 비서 명령이 꺼져 있어요. 다시 켜 주세요.", "Assistant commands are off on the server.");
    if(/SHORTCUTS_INVALID/.test(m)) return tr("단축어 이름을 확인해 주세요(한 줄에 하나, 60자까지, 같은 이름 두 번 안 됨, 20개까지).", "Check shortcut names (one per line, up to 60 chars, no duplicates, up to 20).");
    var c = cloud(); return c && c.errText ? c.errText(e) : tr("요청이 실패했어요", "Request failed");
  }
  function randId(){
    try{ if(window.crypto && crypto.randomUUID) return crypto.randomUUID(); }catch(e){}
    var s = ""; for(var i = 0; i < 32; i++) s += Math.floor(Math.random() * 16).toString(16);
    return s;
  }
  function hashId(s){ var h = 0; for(var i = 0; i < s.length; i++){ h = (h * 31 + s.charCodeAt(i)) | 0; } return (Math.abs(h) % 2000000000) + 1; }

  /* ---------- 이 기기 ---------- */
  var devInfo = null;   /* plugin.deviceInfo() 결과 */
  function device(){
    var d = readJson(DEVICE_KEY);
    if(!d || typeof d.id !== "string" || !/^[A-Za-z0-9_-]{8,64}$/.test(d.id)){ d = { id: randId(), label: null }; writeJson(DEVICE_KEY, d); }
    return d;
  }
  function deviceKind(){ return (devInfo && (devInfo.kind === "ipad" || devInfo.kind === "iphone")) ? devInfo.kind : "other"; }
  function defaultLabel(){ return deviceKind() === "ipad" ? tr("아이패드", "iPad") : deviceKind() === "iphone" ? tr("아이폰", "iPhone") : tr("이 기기", "This device"); }
  function label(){ var d = device(); return (d.label && String(d.label).trim()) || defaultLabel(); }
  function appVersion(){ var v = devInfo && devInfo.appVersion ? String(devInfo.appVersion) : ""; v = v.replace(/[^A-Za-z0-9 ._()+-]/g, "").slice(0, 40); return v || null; }
  function awakeOn(){ try{ return localStorage.getItem(AWAKE_KEY) === "1"; }catch(e){ return false; } }
  function setAwake(v){
    try{ if(v) localStorage.setItem(AWAKE_KEY, "1"); else localStorage.removeItem(AWAKE_KEY); }catch(e){}
    return Promise.resolve(plugin.setKeepAwake({ on: !!v && enabled() })).catch(function(){});
  }

  var ui = { server: null, msg: "", busy: false, consent: false, recent: null };
  function enabled(){ return !!(ui.server && ui.server.enabled); }
  function allowedShortcuts(){ return (ui.server && Array.isArray(ui.server.shortcuts)) ? ui.server.shortcuts : []; }

  /* ---------- 단축어 결과 기다리기 ---------- */
  var waiting = {};   /* 명령 id → {resolve, timer} */
  function onShortcutResult(r){
    if(!r || typeof r.id !== "string") return;
    var w = waiting[r.id]; if(!w) return;   /* 내가 실행하지 않은 id는 무시(다른 앱이 이 주소를 열어도 소용없음) */
    delete waiting[r.id]; clearTimeout(w.timer); w.resolve(r);
  }
  try{ if(plugin.addListener) plugin.addListener("shortcutResult", onShortcutResult); }catch(e){}
  function drainResults(){
    return Promise.resolve(plugin.takeResults ? plugin.takeResults() : null).then(function(r){
      ((r && r.results) || []).forEach(onShortcutResult);
    }).catch(function(){});
  }
  function waitShortcut(id){
    return new Promise(function(resolve){
      waiting[id] = { resolve: resolve, timer: setTimeout(function(){ delete waiting[id]; resolve({ id: id, status: "timeout" }); }, SHORTCUT_WAIT_MS) };
    });
  }

  /* ---------- 명령 실행 ---------- */
  function notifyNow(args){
    var LN = notifier();
    if(!LN) return Promise.reject(new Error("NOTIFY_UNAVAILABLE"));
    return Promise.resolve(LN.checkPermissions ? LN.checkPermissions() : { display: "granted" }).then(function(p){
      if(p && p.display === "granted") return p;
      return LN.requestPermissions ? LN.requestPermissions() : p;
    }).then(function(p){
      if(!p || p.display !== "granted") throw new Error("NOTIFY_DENIED");
      return LN.schedule({ notifications: [{
        id: hashId("assist|" + Date.now() + "|" + Math.random()),
        title: args.title || tr("약효일지 비서", "Yakhyo assistant"),
        body: String(args.body || ""),
        schedule: { at: new Date(Date.now() + 1500), allowWhileIdle: true },
        extra: { kind: "yk-assist" }
      }] });
    }).then(function(){ return { shown: true }; });
  }
  function runShortcut(cmd){
    var name = cmd.args && cmd.args.name;
    if(typeof name !== "string" || allowedShortcuts().indexOf(name) < 0) return Promise.reject(new Error("SHORTCUT_NOT_ALLOWED"));
    var done = waitShortcut(cmd.id);
    var a = { id: cmd.id, name: name }; if(typeof cmd.args.input === "string") a.input = cmd.args.input;
    return Promise.resolve(plugin.runShortcut(a)).then(function(r){
      if(!r || !r.opened){ onShortcutResult({ id: cmd.id, status: "error", error: "SHORTCUTS_APP_NOT_OPENED" }); }
      return done;
    }).then(function(r){
      if(r.status === "success") return r.output != null ? { ran: true, output: String(r.output).slice(0, 2000) } : { ran: true };
      if(r.status === "cancel") throw new Error("SHORTCUT_CANCELLED");
      if(r.status === "timeout") throw new Error("SHORTCUT_NO_CALLBACK");
      throw new Error("SHORTCUT_ERROR" + (r.error ? ": " + String(r.error).slice(0, 150) : ""));
    });
  }
  function healthRefresh(){
    var H = window.YK_HEALTH_CLOUD;
    if(!H || !H.isOn || !H.isOn()) return Promise.reject(new Error("HEALTH_UPLOAD_OFF"));
    return H.upload(true).then(function(r){
      if(!r) throw new Error("HEALTH_UPLOAD_FAILED");
      return { sent: r.sent || 0, saved: r.saved || 0 };
    });
  }
  function deviceStatus(){
    return Promise.resolve(plugin.deviceInfo()).then(function(d){
      devInfo = d || devInfo;
      var o = { device: label(), kind: deviceKind(), keep_awake: awakeOn() };
      if(d){
        if(typeof d.battery === "number") o.battery = d.battery;
        o.battery_state = d.batteryState; o.low_power = !!d.lowPower; o.system = d.system; o.app_version = d.appVersion;
      }
      var H = window.YK_HEALTH_CLOUD, W = window.YK_WATCH_CLOUD;
      o.health_upload_on = !!(H && H.isOn && H.isOn());
      o.watch_upload_on = !!(W && W.isOn && W.isOn());
      return o;
    });
  }
  function execute(cmd){
    if(cmd.kind === "notify") return notifyNow(cmd.args || {});
    if(cmd.kind === "run_shortcut") return runShortcut(cmd);
    if(cmd.kind === "health_refresh") return healthRefresh();
    if(cmd.kind === "device_status") return deviceStatus();
    return Promise.reject(new Error("KIND_UNKNOWN"));
  }
  function finish(cmd, ok, result, err){
    return rpc("assist_command_finish", { p_id: cmd.id, p_device_id: device().id, p_ok: ok, p_result: ok ? (result || {}) : null,
      p_error: ok ? null : String(err || "FAILED").slice(0, 200) }).catch(function(){ /* 15분 뒤 서버가 NO_RESULT로 정리 */ });
  }

  /* ---------- 가져오기 ---------- */
  var running = null, lastTick = 0;
  function tick(){
    if(running || !session() || !enabled()) return Promise.resolve(null);
    lastTick = Date.now();
    running = rpc("assist_commands_take", { p_device_id: device().id, p_kind: deviceKind(), p_label: label(),
      p_app_version: appVersion(), p_keep_awake: awakeOn(), p_max: 5 }).then(function(rows){
      rows = Array.isArray(rows) ? rows : [];
      var n = 0;
      function next(){
        if(!rows.length) return Promise.resolve(n);
        var cmd = rows.shift(); n++;
        return execute(cmd).then(function(r){ return finish(cmd, true, r); }, function(e){ return finish(cmd, false, null, (e && e.message) || "FAILED"); }).then(next);
      }
      return next();
    }).then(function(n){
      if(n) loadRecent();
      return n;
    }).catch(function(e){
      if(e && /ASSIST_OFF/.test(e.message)){ ui.server = Object.assign({}, ui.server, { enabled: false }); setAwake(awakeOn()); render(); }
      return null;
    }).finally(function(){ running = null; });
    return running;
  }
  function period(){ return awakeOn() ? POLL_AWAKE_MS : POLL_MS; }
  setInterval(function(){
    if(document.visibilityState === "hidden") return;
    if(Date.now() - lastTick >= period() - 500) tick();
  }, 4000);
  document.addEventListener("visibilitychange", function(){
    if(document.visibilityState !== "visible") return;
    drainResults().then(function(){ setTimeout(tick, 1500); });
    if(awakeOn() && enabled()) setAwake(true);
  });

  /* ---------- 서버 상태 ---------- */
  function refreshServerStatus(){
    if(!session()) return Promise.resolve();
    return rpc("assist_status").then(function(st){ ui.server = st; }).catch(function(){}).then(function(){
      setAwake(awakeOn());
      render();
      if(enabled()) loadRecent();
    });
  }
  function loadRecent(){
    if(!session() || !enabled()) return Promise.resolve();
    var s = session();
    return rest("GET", "/diary_assist_commands?select=id,kind,args,status,error,created_at,finished_at,from_agent&user_id=eq." + encodeURIComponent(s.user_id) +
      "&order=created_at.desc&limit=5").then(function(rows){ ui.recent = Array.isArray(rows) ? rows : []; render(); }).catch(function(){});
  }

  /* ---------- 화면 ---------- */
  function fmtTime(ms){
    if(!ms) return "-";
    var d = new Date(ms); function p(n){ return ("0" + n).slice(-2); }
    return (d.getMonth() + 1) + "/" + d.getDate() + " " + p(d.getHours()) + ":" + p(d.getMinutes());
  }
  var KIND_NAME = { notify: ["알림", "Notification"], run_shortcut: ["단축어", "Shortcut"], health_refresh: ["건강 자료 올리기", "Health upload"], device_status: ["기기 상태", "Device status"] };
  var STATUS_NAME = { queued: ["대기", "queued"], taken: ["실행 중", "running"], done: ["완료", "done"], failed: ["실패", "failed"], expired: ["기한 지남", "expired"], cancelled: ["취소", "cancelled"] };
  function nm(map, k){ var v = map[k]; return v ? tr(v[0], v[1]) : k; }
  function kindChecks(st){
    st = st || {};
    function box(id, on, ko, en){
      return '<label for="' + id + '" style="display:flex; gap:10px; align-items:center; cursor:pointer"><input id="' + id + '" type="checkbox" style="width:22px; height:22px; accent-color:var(--accent)"' + (on ? " checked" : "") + '><span class="meta">' + tr(ko, en) + '</span></label>';
    }
    return box("asNotify", st.allow_notify !== false, "알림 띄우기", "Show notifications") +
      box("asHealth", st.allow_health !== false, "건강 앱 자료 지금 올리기", "Upload Health app data now") +
      box("asStatus", st.allow_status !== false, "배터리·앱 상태 알려 주기", "Report battery and app status");
  }
  function shortcutBox(list){
    return '<div class="meta" style="margin-top:6px">' + tr("실행을 허락할 단축어 이름(한 줄에 하나, 단축어 앱의 이름과 글자까지 같게, 20개까지). 메시지 보내기·전화·결제를 하는 단축어는 넣지 마세요.",
      "Shortcut names allowed to run (one per line, exactly as in the Shortcuts app, up to 20). Do not add shortcuts that send messages, call or pay.") + '</div>' +
      '<textarea id="asShortcuts" rows="3" style="width:100%; box-sizing:border-box; margin-top:4px; font-size:16px; padding:8px; border-radius:10px; border:1px solid var(--line, #ccc); background:transparent; color:inherit">' + esc((list || []).join("\n")) + '</textarea>';
  }
  function readForm(){
    var names = [];
    var ta = document.getElementById("asShortcuts");
    String(ta ? ta.value : "").split(/\r?\n/).forEach(function(x){ x = x.trim(); if(x && names.indexOf(x) < 0) names.push(x); });
    function on(id){ var e = document.getElementById(id); return !!(e && e.checked); }
    return { names: names.slice(0, 20), notify: on("asNotify"), health: on("asHealth"), status: on("asStatus"), tooMany: names.length > 20 };
  }
  function render(){
    var h = document.getElementById("assistCard"); if(!h) return;
    var lbl = document.getElementById("assistLabel");
    if(lbl){ lbl.style.display = ""; lbl.textContent = tr("비서 명령 (시험)", "Assistant commands (test)"); }
    h.style.display = "";
    var s = session(), st = ui.server, on = enabled();
    var html = '<div class="li"><div class="grow"><div class="name">' + tr("AI 비서 명령 받기", "Receive AI assistant commands") + '</div><div class="meta">' +
      tr("켜면 내가 연결한 AI가 회원판 서버에 남긴 명령을 이 기기가 앱이 열려 있을 때 가져와 실행해요: 알림 띄우기, 아래에 적은 단축어 실행, 건강 앱 자료 올리기, 배터리·앱 상태 알려 주기. 메시지 보내기·전화·결제 명령은 없어요. 앱이 닫혀 있으면 다음에 열 때 받아요. 기본은 꺼짐이에요.",
         "When on, this device fetches commands your linked AI left on the members server while the app is open: notifications, the shortcuts listed below, Health uploads and battery/app status. There are no message, call or payment commands. If the app is closed, commands arrive next time you open it. Off by default.") +
      '</div></div></div>';
    if(!s){
      html += '<div class="li"><div class="meta">' + tr("위 '회원판 · 시계 자료' 칸에서 회원판에 먼저 로그인하세요.", "Sign in first in the 'Members · Watch data' card above.") + '</div></div>';
    } else if(!on){
      html += '<div class="li" style="flex-direction:column; align-items:stretch; gap:6px">' + kindChecks(st) + shortcutBox(st && st.shortcuts) + '</div>';
      html += '<div class="li" id="asConsentRow" style="flex-wrap:wrap; gap:6px"><label for="asConsent" style="display:flex; gap:12px; align-items:flex-start; width:100%; cursor:pointer"><input id="asConsent" type="checkbox" style="flex:0 0 28px; width:28px; height:28px; min-width:28px; margin:2px 0 0; accent-color:var(--accent)"' + (ui.consent ? " checked" : "") + '><span class="meta" style="flex:1; min-width:0">' +
        tr("[선택] 비서 명령 기록 동의 — 항목: AI가 보낸 명령 내용(알림 글·단축어 이름·넘길 글), 실행 결과(단축어가 돌려준 글, 올린 건강 자료 수, 배터리·충전·앱 판), 이 기기 이름·종류·마지막 접속 시각. 목적: 명령 실행과 내가 연결한 AI의 결과 확인. 보관: 30일 뒤 자동 삭제, '끄고 기록 지우기'나 탈퇴 때 바로 삭제.",
           "[Optional] Consent to store assistant commands — command contents (notification text, shortcut name, input), results (shortcut output, health items uploaded, battery/charging/app version), this device's name, type and last seen time; to run commands and let your linked AI see results; deleted after 30 days, or at once when you turn off and delete or leave.") +
        '</span></label><button class="btn" id="asOn" style="width:auto"' + (ui.busy ? " disabled" : "") + '>' + tr("켜기", "Turn on") + '</button></div>';
    } else {
      var awake = awakeOn();
      html += '<div class="li"><div class="grow"><div class="meta">' + tr("이 기기 이름", "This device") + '</div>' +
        '<input id="asLabel" maxlength="40" value="' + esc(label()) + '" style="width:100%; box-sizing:border-box; font-size:16px; padding:6px 8px; border-radius:8px; border:1px solid var(--line, #ccc); background:transparent; color:inherit"></div></div>';
      html += '<div class="li"><div class="grow"><div class="name">' + tr("화면 켜 두고 바로 받기", "Keep screen on and receive right away") + '</div><div class="meta">' +
        tr("켜면 이 앱이 화면에 있는 동안 화면이 꺼지지 않고 8초마다 명령을 확인해요. 아이패드를 충전기에 꽂아 두고 쓸 때 좋아요. 배터리를 더 써요.",
           "While this app is on screen, the screen stays on and checks every 8 seconds. Good for an iPad on a charger. Uses more battery.") +
        '</div></div><div class="toggle' + (awake ? ' on' : '') + '" id="asAwake" role="switch" aria-checked="' + awake + '"></div></div>';
      html += '<div class="li" style="flex-direction:column; align-items:stretch; gap:6px">' + kindChecks(st) + shortcutBox(st.shortcuts) +
        '<button class="btn ghost" id="asSave" style="width:auto; align-self:flex-start"' + (ui.busy ? " disabled" : "") + '>' + tr("허락 저장", "Save") + '</button></div>';
      html += '<div class="li" style="gap:6px; flex-wrap:wrap"><button class="btn" id="asTest" style="width:auto"' + (ui.busy ? " disabled" : "") + '>' + tr("시험 알림 보내기", "Send test notification") + '</button>' +
        '<button class="btn ghost" id="asNow" style="width:auto">' + tr("지금 확인", "Check now") + '</button></div>';
      var rec = ui.recent || [];
      if(rec.length){
        html += '<div class="li" style="flex-direction:column; align-items:stretch"><div class="meta">' + tr("최근 명령", "Recent commands") + '</div>' +
          rec.map(function(r){
            var what = r.kind === "run_shortcut" && r.args && r.args.name ? ' · ' + esc(r.args.name) : (r.kind === "notify" && r.args && r.args.body ? ' · ' + esc(String(r.args.body).slice(0, 30)) : '');
            return '<div class="meta">' + fmtTime(Date.parse(r.created_at)) + ' ' + esc(nm(KIND_NAME, r.kind)) + what + ' — ' + esc(nm(STATUS_NAME, r.status)) +
              (r.error ? ' (' + esc(r.error) + ')' : '') + (r.from_agent ? '' : ' · ' + tr("내가 보냄", "by me")) + '</div>';
          }).join("") + '</div>';
      }
      html += '<div class="li" style="gap:6px"><button class="btn ghost" id="asOff" style="width:auto">' + tr("끄기", "Turn off") + '</button>' +
        '<button class="btn ghost" id="asOffDelete" style="width:auto">' + tr("끄고 기록 지우기", "Turn off and delete") + '</button></div>';
    }
    if(ui.msg) html += '<div class="li"><div class="meta" id="asMsg">' + esc(ui.msg) + '</div></div>';
    h.innerHTML = html;
    bind();
  }
  function click(id, fn){ var b = document.getElementById(id); if(b) b.onclick = fn; }
  function busy(p){ ui.busy = true; render(); return p.finally(function(){ ui.busy = false; render(); }); }
  function saveSettings(){
    var f = readForm();
    if(f.tooMany){ ui.msg = tr("단축어는 20개까지예요.", "Up to 20 shortcuts."); render(); return Promise.resolve(false); }
    return rpc("assist_enable", { p_consent_version: CONSENT_VERSION, p_allow_notify: f.notify, p_allow_health: f.health,
      p_allow_status: f.status, p_shortcuts: f.names }).then(function(){ return true; });
  }
  function bind(){
    var c = document.getElementById("asConsent"); if(c) c.onchange = function(){ ui.consent = c.checked; };
    var lb = document.getElementById("asLabel");
    if(lb) lb.onchange = function(){ var d = device(); var v = String(lb.value || "").replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 40); d.label = v || null; writeJson(DEVICE_KEY, d); };
    click("asOn", function(){
      if(!ui.consent){
        ui.msg = tr("아래 동의 칸에 체크한 뒤 켜기를 눌러 주세요", "Tick the consent box, then press Turn on"); render();
        var row = document.getElementById("asConsentRow"); if(row){ try{ row.scrollIntoView({ behavior: "smooth", block: "center" }); }catch(e){} }
        return;
      }
      busy(saveSettings().then(function(okSaved){
        if(!okSaved) return;
        ui.msg = tr("켰어요. 이 기기가 앱이 열려 있을 때 명령을 받아요.", "On. This device receives commands while the app is open.");
        return refreshServerStatus().then(tick);
      }, function(e){ ui.msg = errText(e); }));
    });
    click("asSave", function(){
      busy(saveSettings().then(function(okSaved){
        if(okSaved) ui.msg = tr("저장했어요. 허락에서 뺀 단축어·종류의 대기 명령은 취소돼요.", "Saved. Queued commands no longer allowed are cancelled.");
        return refreshServerStatus();
      }, function(e){ ui.msg = errText(e); }));
    });
    click("asAwake", function(){ setAwake(!awakeOn()).then(function(){ render(); tick(); }); });
    click("asTest", function(){
      busy(rpc("assist_command_create", { p_request_id: "app-test-" + randId(), p_kind: "notify",
        p_args: { title: tr("약효일지 비서", "Yakhyo assistant"), body: tr("시험 알림이에요. 명령 받기가 잘 돼요.", "Test notification. Commands are working.") },
        p_target: "any", p_ttl_min: 10 }).then(function(){
        ui.msg = tr("시험 명령을 넣었어요. 곧 알림이 떠요.", "Test command queued. A notification will appear shortly.");
        return tick();
      }, function(e){ ui.msg = errText(e); }));
    });
    click("asNow", function(){ ui.msg = ""; tick().then(function(n){ ui.msg = n ? tr(n + "개를 실행했어요", "Ran " + n) : tr("새 명령이 없어요", "No new commands"); render(); }); });
    click("asOff", function(){ turnOff(false); });
    click("asOffDelete", function(){
      if(!window.confirm(tr("비서 명령을 끄고 서버의 명령·기기 기록을 모두 지울까요? 되돌릴 수 없어요.", "Turn off and delete all command and device records from the server? This can't be undone."))) return;
      turnOff(true);
    });
  }
  function turnOff(del){
    busy(rpc("assist_disable", { p_delete_history: !!del }).then(function(r){
      ui.server = Object.assign({}, ui.server, { enabled: false }); ui.consent = false; ui.recent = null;
      ui.msg = del ? tr("껐고, 명령 기록 " + ((r && r.deleted_commands) || 0) + "개를 지웠어요", "Off; deleted " + ((r && r.deleted_commands) || 0) + " commands") : tr("껐어요. 남은 명령은 취소했어요.", "Off. Remaining commands cancelled.");
      return setAwake(awakeOn()).then(refreshServerStatus);
    }, function(e){ ui.msg = errText(e); }));
  }

  window.YK_ASSIST = { tick: tick, render: render, refresh: refreshServerStatus, _consentVersion: CONSENT_VERSION,
    _state: ui, _device: device, _onShortcutResult: onShortcutResult };
  Promise.resolve(window.YK_WATCH && window.YK_WATCH.ready).then(function(){
    return Promise.resolve(plugin.deviceInfo()).then(function(d){ devInfo = d; }).catch(function(){});
  }).then(function(){
    render();
    if(session()) return refreshServerStatus().then(drainResults).then(function(){ setTimeout(tick, 3000); });
  });
})();
