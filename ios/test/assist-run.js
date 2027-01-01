// 비서 명령 시험: www/assist.js (설정 카드·동의·가져오기·실행·결과 적기)
//   node ios/test/assist-run.js www
// 패키지 없이 돈다: 아주 작은 가짜 DOM(id로 찾기·innerHTML의 id 읽기)과 가짜 서버·플러그인.
// 서버 쪽 규칙(허락 목록·종류·한도·AI 권한)은 supabase/tests/diary_assist_commands.test.sql(pgTAP)이 본다.
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const WWW = process.argv[2] || path.join(__dirname, "../../www");
const SRC = fs.readFileSync(path.join(WWW, "assist.js"), "utf8");
const sleep = ms => new Promise(r => setTimeout(r, ms));
const res = []; const ok = (n, c, extra) => res.push([c ? "PASS" : "FAIL", n, extra || ""]);

function makeDom(){
  const els = {};
  function el(id){ return els[id] || (els[id] = { id, style: {}, innerHTML: "", textContent: "", value: "", checked: false, onclick: null, onchange: null, scrollIntoView(){} }); }
  ["assistCard", "assistLabel"].forEach(el);
  const card = els.assistCard;
  let html = "";
  Object.defineProperty(card, "innerHTML", { get: () => html, set: v => {
    html = v;
    for(const k of Object.keys(els)) if(k !== "assistCard" && k !== "assistLabel") delete els[k];
    const re = /<(\w+)([^>]*?)\sid="([^"]+)"([^>]*)>/g; let m;
    while((m = re.exec(v))){
      const e = el(m[3]); const attrs = m[2] + m[4];
      e.checked = /\schecked/.test(attrs);
      const val = /value="([^"]*)"/.exec(attrs); if(val) e.value = val[1];
      if(m[1] === "textarea"){ const end = v.indexOf("</textarea>", m.index); e.value = v.slice(re.lastIndex, end).replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"").replace(/&#39;/g, "'"); }
    }
  } });
  const listeners = {};
  return { els, document: { visibilityState: "visible", getElementById: id => els[id] || null, addEventListener: (t, f) => { (listeners[t] = listeners[t] || []).push(f); } }, listeners };
}

function setup(o = {}){
  const dom = makeDom();
  const calls = [];
  const store = {};
  const server = { enabled: !!o.enabled, shortcuts: o.shortcuts || [], queue: o.queue || [], finished: [], created: [], takeError: null };
  const cloud = {
    getSession: () => (o.noSession ? null : { user_id: "u-1", access_token: "AT" }),
    isOn: () => false,
    errText: e => "ERR " + (e && e.message),
    rpc: async (name, args) => {
      calls.push({ name, args });
      if(name === "assist_status") return { enabled: server.enabled, shortcuts: server.shortcuts, allow_notify: true, allow_health: true, allow_status: true, queued: 0, devices: [] };
      if(name === "assist_enable"){ server.enabled = true; server.shortcuts = args.p_shortcuts; return { enabled: true }; }
      if(name === "assist_disable"){ server.enabled = false; return { enabled: false, deleted_commands: args.p_delete_history ? 3 : 0 }; }
      if(name === "assist_commands_take"){
        if(server.takeError) throw Object.assign(new Error(server.takeError), { status: 403 });
        const q = server.queue; server.queue = []; return q;
      }
      if(name === "assist_command_finish"){ server.finished.push(args); return { id: args.p_id, status: args.p_ok ? "done" : "failed" }; }
      if(name === "assist_command_create"){ server.created.push(args); server.queue.push({ id: "cmd-test-0001", kind: args.p_kind, args: args.p_args }); return [{ id: "cmd-test-0001", status: "queued", created: true }]; }
      throw new Error("unknown rpc " + name);
    },
    rest: async (m, p) => { calls.push({ rest: p }); return []; },
  };
  let shortcutListener = null;
  const plugin = {
    deviceInfo: async () => ({ kind: o.kind || "ipad", model: "iPad", system: "iPadOS 26.2", battery: 81, batteryState: "charging", lowPower: false, keepAwake: false, appVersion: "2.17.0 (22)" }),
    setKeepAwake: async a => { calls.push({ awake: a.on }); return { on: a.on }; },
    runShortcut: async a => { calls.push({ shortcut: a }); if(o.shortcutBack) setTimeout(() => shortcutListener && shortcutListener(o.shortcutBack(a)), 20); return { opened: true }; },
    takeResults: async () => ({ results: [] }),
    addListener: (ev, f) => { if(ev === "shortcutResult") shortcutListener = f; },
  };
  const LN = { checkPermissions: async () => ({ display: o.notifyDenied ? "denied" : "granted" }), requestPermissions: async () => ({ display: o.notifyDenied ? "denied" : "granted" }),
    schedule: async a => { calls.push({ notify: a.notifications[0] }); return {}; } };
  const health = { on: !!o.healthOn, isOn(){ return this.on; }, upload: async () => ({ sent: 12, saved: 12 }) };
  const win = {
    Capacitor: o.android ? { getPlatform: () => "android" } : { getPlatform: () => "ios", isPluginAvailable: () => true, registerPlugin: n => (n === "YKAssist" ? plugin : null), Plugins: { LocalNotifications: LN } },
    YK_WATCH_CLOUD: cloud, YK_HEALTH_CLOUD: health, YK_WATCH: { ready: Promise.resolve() },
    confirm: () => true, crypto: { randomUUID: () => "11111111-2222-4333-8444-555555555555" },
  };
  const ctx = { window: win, document: dom.document, localStorage: { getItem: k => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); }, removeItem: k => { delete store[k]; } },
    setTimeout, clearTimeout, setInterval: () => 0, console, Promise, Date, Math, JSON, String, Array, Object, Error };
  ctx.window.document = dom.document;
  vm.createContext(ctx);
  vm.runInContext(SRC, ctx);
  return { win, dom, calls, server, store, fireShortcut: r => shortcutListener && shortcutListener(r) };
}
const card = t => t.dom.els.assistCard.innerHTML;
const click = (t, id) => { const e = t.dom.els[id]; if(!e || !e.onclick) throw new Error("no button " + id); return e.onclick(); };

(async () => {
  // 1. 안드로이드·웹에서는 아무것도 안 함
  let t = setup({ android: true }); await sleep(30);
  ok("안드로이드: YK_ASSIST 없음·카드 숨김", !t.win.YK_ASSIST && card(t) === "");

  // 2. 꺼짐: 동의 칸, 동의 없이 켜기 → 안내, 동의 후 켜기 → 허락 목록 저장
  t = setup(); await sleep(50);
  ok("꺼짐: 동의 칸 보임", /asConsent/.test(card(t)) && /asOn/.test(card(t)));
  click(t, "asOn"); await sleep(10);
  ok("동의 없이 켜기 → 서버 안 부름", !t.calls.some(c => c.name === "assist_enable") && /동의 칸/.test(card(t)));
  t.dom.els.asShortcuts.value = "거실 불 켜기\n  약 먹을 시간 알림 \n거실 불 켜기\n";
  t.dom.els.asConsent.checked = true; t.dom.els.asConsent.onchange();
  t.dom.els.asHealth.checked = false;
  click(t, "asOn"); await sleep(60);
  const en = t.calls.find(c => c.name === "assist_enable");
  ok("켜기: 단축어 줄마다·앞뒤 공백 빼고·중복 빼고", en && JSON.stringify(en.args.p_shortcuts) === JSON.stringify(["거실 불 켜기", "약 먹을 시간 알림"]), JSON.stringify(en && en.args));
  ok("켜기: 허락 종류 체크 그대로(건강 끔)", en && en.args.p_allow_health === false && en.args.p_allow_notify === true && en.args.p_consent_version === "assist-2027-01-01");
  ok("켜진 뒤 카드: 시험 알림·화면 켜 두기", /asTest/.test(card(t)) && /asAwake/.test(card(t)));
  const take = t.calls.find(c => c.name === "assist_commands_take");
  ok("가져가기: 기기 id·종류(ipad)·이름·판", take && /^[A-Za-z0-9_-]{8,64}$/.test(take.args.p_device_id) && take.args.p_kind === "ipad" && take.args.p_label === "아이패드" && take.args.p_app_version === "2.17.0 (22)");

  // 3. 알림 명령
  t = setup({ enabled: true, queue: [{ id: "cmd-n-000001", kind: "notify", args: { title: "수빈이", body: "약 드실 시간이에요" } }] }); await sleep(3200);
  const n = t.calls.find(c => c.notify);
  ok("notify → 알림 예약(제목·내용 그대로)", n && n.notify.title === "수빈이" && n.notify.body === "약 드실 시간이에요");
  ok("notify → 완료 적기", t.server.finished.length === 1 && t.server.finished[0].p_ok === true && t.server.finished[0].p_result.shown === true);

  // 4. 알림 권한 거절 → 실패 적기
  t = setup({ enabled: true, notifyDenied: true, queue: [{ id: "cmd-n-000002", kind: "notify", args: { body: "x" } }] }); await sleep(3200);
  ok("알림 권한 없음 → failed NOTIFY_DENIED", t.server.finished[0] && t.server.finished[0].p_ok === false && t.server.finished[0].p_error === "NOTIFY_DENIED");

  // 5. 허락된 단축어 → 실행·돌아온 결과 적기
  t = setup({ enabled: true, shortcuts: ["거실 불 켜기"], shortcutBack: a => ({ id: a.id, status: "success", output: "켰어요" }),
    queue: [{ id: "cmd-s-000001", kind: "run_shortcut", args: { name: "거실 불 켜기", input: "밝게" } }] }); await sleep(3300);
  const sc = t.calls.find(c => c.shortcut);
  ok("run_shortcut → 플러그인에 id·이름·넘길 글", sc && sc.shortcut.id === "cmd-s-000001" && sc.shortcut.name === "거실 불 켜기" && sc.shortcut.input === "밝게");
  ok("단축어 결과 글을 적음", t.server.finished[0] && t.server.finished[0].p_ok && t.server.finished[0].p_result.output === "켰어요");

  // 6. 허락 목록에 없는 단축어 → 실행 안 함
  t = setup({ enabled: true, shortcuts: ["거실 불 켜기"], queue: [{ id: "cmd-s-000002", kind: "run_shortcut", args: { name: "문자 보내기" } }] }); await sleep(3200);
  ok("허락 안 한 단축어 → 실행 안 하고 failed", !t.calls.some(c => c.shortcut) && t.server.finished[0] && t.server.finished[0].p_error === "SHORTCUT_NOT_ALLOWED");

  // 7. 단축어 취소 → failed, 모르는 id 결과는 무시
  t = setup({ enabled: true, shortcuts: ["a"], shortcutBack: a => ({ id: a.id, status: "cancel" }), queue: [{ id: "cmd-s-000003", kind: "run_shortcut", args: { name: "a" } }] }); await sleep(3300);
  ok("단축어 취소 → SHORTCUT_CANCELLED", t.server.finished[0] && t.server.finished[0].p_error === "SHORTCUT_CANCELLED");
  t.fireShortcut({ id: "forged-id-0001", status: "success", output: "가짜" }); await sleep(20);
  ok("내가 실행하지 않은 id 결과는 무시", t.server.finished.length === 1);

  // 8. 건강 새로 올리기: 꺼져 있으면 실패, 켜져 있으면 올림
  t = setup({ enabled: true, queue: [{ id: "cmd-h-000001", kind: "health_refresh", args: {} }] }); await sleep(3200);
  ok("건강 올리기 꺼짐 → HEALTH_UPLOAD_OFF", t.server.finished[0] && t.server.finished[0].p_error === "HEALTH_UPLOAD_OFF");
  t = setup({ enabled: true, healthOn: true, queue: [{ id: "cmd-h-000002", kind: "health_refresh", args: {} }] }); await sleep(3200);
  ok("건강 올리기 켜짐 → sent·saved", t.server.finished[0] && t.server.finished[0].p_ok && t.server.finished[0].p_result.sent === 12);

  // 9. 기기 상태
  t = setup({ enabled: true, queue: [{ id: "cmd-d-000001", kind: "device_status", args: {} }] }); await sleep(3200);
  const ds = t.server.finished[0] && t.server.finished[0].p_result;
  ok("기기 상태 → 배터리·충전·앱 판", ds && ds.battery === 81 && ds.battery_state === "charging" && ds.app_version === "2.17.0 (22)" && ds.kind === "ipad");

  // 10. 시험 알림 버튼 → 본인 명령 만들고 바로 실행
  t = setup({ enabled: true }); await sleep(3200);
  click(t, "asTest"); await sleep(80);
  ok("시험 알림: notify 명령을 만들고 실행", t.server.created.length === 1 && t.server.created[0].p_kind === "notify" && t.calls.some(c => c.notify));

  // 11. 화면 켜 두기 토글
  click(t, "asAwake"); await sleep(30);
  ok("화면 켜 두기 켜짐 → setKeepAwake(true) 저장", t.calls.some(c => c.awake === true) && t.store.yk_assist_awake_v1 === "1");

  // 12. 서버에서 꺼졌으면(ASSIST_OFF) 카드가 꺼짐 상태로
  t = setup({ enabled: true }); await sleep(50); t.server.takeError = "ASSIST_OFF";
  await t.win.YK_ASSIST.tick(); await sleep(20);
  ok("ASSIST_OFF → 꺼짐 화면", /asConsent/.test(card(t)));

  // 13. 끄고 기록 지우기
  t = setup({ enabled: true }); await sleep(3200);
  click(t, "asOffDelete"); await sleep(60);
  ok("끄고 지우기 → assist_disable(true)", t.calls.some(c => c.name === "assist_disable" && c.args.p_delete_history === true));

  // 14. 로그인 안 했으면 안내만
  t = setup({ noSession: true }); await sleep(30);
  ok("로그인 전: 로그인 안내", /먼저 로그인/.test(card(t)) && !t.calls.some(c => c.name));

  let fail = 0;
  for(const [s, n, e] of res){ console.log(s, n, e); if(s !== "PASS") fail++; }
  console.log(`${res.length - fail}/${res.length} 통과`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
