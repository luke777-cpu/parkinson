// 수면 → 일지 토글·동기화(www/health-cloud.js)와 곡선 아래 건강 앱 층(www/health-layer.js) 시험.
//   cd ios/test && node health-sleep-layer-run.js ../../www
// 패키지 없이 돈다(아주 작은 가짜 DOM·가짜 Capacitor·가짜 서버). 서버 규칙은 supabase/tests/diary_health_sleep_diary.test.sql(pgTAP).
"use strict";
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const WWW = process.argv[2] || "../../www";
const res = []; const ok = (n, c, extra) => res.push([c ? "PASS" : "FAIL", n, extra || ""]);
const sleep = ms => new Promise(r => setTimeout(r, ms));

function makeEnv({ sessionOn = true, serverSleep = false, ios = true } = {}){
  const els = {};
  const el = id => els[id] || (els[id] = { id, innerHTML: "", style: {}, textContent: "", value: "", checked: false, onclick: null, onchange: null, scrollIntoView(){} });
  const store = {};
  const calls = [];
  const server = { sleep_to_diary: serverSleep, sleep_events: serverSleep ? 2 : 0, healthRows: [] };
  let confirmAnswer = true;
  const window = {
    Capacitor: { getPlatform: () => (ios ? "ios" : "android"), isPluginAvailable: () => true, registerPlugin: () => plugin },
    confirm: () => confirmAnswer,
    YK_WATCH: { ready: Promise.resolve() },
  };
  const plugin = {
    requestAuthorization: async () => ({ ok: true }),
    fetch: async () => ({ items: [{ k: "steps", s: 1767139200000, e: 1767139260000, v: 12 }], anchors: { a: 1 }, more: false }),
    commit: async () => ({}), reset: async () => ({}),
  };
  async function rpc(name, args){
    calls.push({ name, args });
    if(name === "health_upload_status") return { enabled: true, samples: 10, last_at: null, kinds: {}, sleep_to_diary: server.sleep_to_diary, sleep_events: server.sleep_events };
    if(name === "upload_health_samples") return { saved: args.p_items.length };
    if(name === "health_sleep_diary_set"){
      server.sleep_to_diary = args.p_on; let n = 0;
      if(!args.p_on && args.p_delete){ n = server.sleep_events; server.sleep_events = 0; }
      return { sleep_to_diary: args.p_on, deleted_events: n };
    }
    if(name === "health_sleep_to_diary"){
      if(!server.sleep_to_diary) return { enabled: false };
      server.sleep_events = 14;
      return { enabled: true, nights: 7, written: 14, kept: 0, removed: 0, user_first: 0, items: [] };
    }
    if(name === "get_health_samples") return server.healthRows;
    const e = new Error("nf"); e.status = 404; throw e;
  }
  window.YK_WATCH_CLOUD = { getSession: () => (sessionOn ? { access_token: "x" } : null), rpc, errText: e => "ERR " + (e && e.message) };
  const document = {
    getElementById: el,
    visibilityState: "visible",
    addEventListener(){},
  };
  const localStorage = { getItem: k => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); }, removeItem: k => { delete store[k]; } };
  const ctx = { window, document, localStorage, console, setTimeout, clearTimeout, setInterval: () => 0, Promise, Date, Math, JSON, Intl, Object, Array, String, Number, isFinite };
  ctx.self = ctx.window; Object.assign(window, { document, localStorage });
  vm.createContext(ctx);
  // 전역 이름(window.X)을 그대로 쓰도록
  ctx.Capacitor = window.Capacitor;
  return { ctx, window, els, el, store, calls, server, setConfirm: v => { confirmAnswer = v; }, run: file => vm.runInContext(fs.readFileSync(path.join(WWW, file), "utf8"), ctx, { filename: file }) };
}

(async () => {
  /* ---------- health-cloud.js: 수면 → 일지 ---------- */
  {
    const env = makeEnv({ serverSleep: false });
    env.window.YK_WATCH_CLOUD = env.window.YK_WATCH_CLOUD; env.ctx.window = env.window;
    env.store["yk_health_cloud_on_v1"] = "1";
    env.run("health-cloud.js");
    await sleep(30);
    const card = () => env.els.healthCloudCard.innerHTML;
    ok("켜진 카드에 '수면을 일지에 자동 기록' 줄", /수면을 일지에 자동 기록/.test(card()));
    ok("서버가 꺼짐이면 토글 꺼짐", /id="hcSleepToggle" role="switch" aria-checked="false"/.test(card()));
    ok("회원 기록 우선 안내", /직접 적은 잠든·깬 기록이 있으면 그 기록을 쓰고/.test(card()));

    // 꺼져 있으면 올린 뒤 수면 동기화 호출 안 함
    env.calls.length = 0;
    await env.window.YK_HEALTH_CLOUD.upload(true);
    ok("올리기 됨", env.calls.some(c => c.name === "upload_health_samples"));
    ok("꺼져 있으면 수면 → 일지 안 부름", !env.calls.some(c => c.name === "health_sleep_to_diary"));

    // 켜기: 설정 → 지난 2주 맞추기. 바꾸는 중 다시 눌러도 무시(형 신고: 켜면 조금 뒤 꺼짐)
    env.calls.length = 0;
    const slowRpc = env.window.YK_WATCH_CLOUD.rpc;
    let release; const gate = new Promise(r => { release = r; });
    env.window.YK_WATCH_CLOUD.rpc = async (n, a) => { if(n === "health_sleep_to_diary") await gate; return slowRpc(n, a); };
    const p1 = env.els.hcSleepToggle.onclick();
    await sleep(20);
    ok("켜는 중엔 토글이 바로 켜진 모양 + 흐리게", /id="hcSleepToggle" role="switch" aria-checked="true" aria-disabled="true"/.test(card()));
    ok("켜는 중 안내", /켜는 중… 지난 2주를 맞추느라/.test(card()));
    let confirms = 0; const realConfirm = env.window.confirm; env.window.confirm = () => { confirms++; return true; };
    await env.els.hcSleepToggle.onclick();     // 두 번째 탭
    await env.els.hcToggle.onclick();          // 위 큰 스위치 탭
    ok("바꾸는 중 두 번째 탭·큰 스위치 탭은 무시(끄기·지우기 안 감)", confirms === 0 && env.calls.filter(c => c.name === "health_sleep_diary_set").length === 1 && !env.calls.some(c => c.name === "health_upload_disable"));
    env.window.confirm = realConfirm;
    release(); await p1; await sleep(30);
    env.window.YK_WATCH_CLOUD.rpc = slowRpc;
    const setCall = env.calls.find(c => c.name === "health_sleep_diary_set");
    ok("켜기 → health_sleep_diary_set(true)", setCall && setCall.args.p_on === true);
    const sync = env.calls.find(c => c.name === "health_sleep_to_diary");
    ok("켤 때 지난 14일 맞춤", sync && sync.args.p_days === 14);
    ok("시간대 보냄", sync && typeof sync.args.p_tz === "string" && /^[A-Za-z0-9_+\/-]+$/.test(sync.args.p_tz));
    ok("켠 뒤 안내 문구", /지난 2주 밤잠 7번을 일지에 맞췄어요/.test(card()));
    ok("토글 켜짐 + 개수 표시", /aria-checked="true"/.test(card()) && /자동 수면 기록 14개/.test(card()));

    // 켜진 뒤 올리기 → 최근 3일 동기화
    env.calls.length = 0;
    await env.window.YK_HEALTH_CLOUD.upload(false);
    const s2 = env.calls.find(c => c.name === "health_sleep_to_diary");
    ok("올린 뒤 최근 3일 수면 → 일지", s2 && s2.args.p_days === 3);
    ok("수면 동기화는 올리기 뒤", env.calls.findIndex(c => c.name === "upload_health_samples") < env.calls.findIndex(c => c.name === "health_sleep_to_diary"));

    // 끄기: 묻고 '취소'면 그대로
    env.setConfirm(false); env.calls.length = 0;
    await env.els.hcSleepToggle.onclick(); await sleep(30);
    ok("끄기 물음에 취소 → 아무것도 안 바뀜", !env.calls.some(c => c.name === "health_sleep_diary_set") && /aria-checked="true"/.test(card()));
    // 끄기: 확인 → 끄고 기록은 남김(지우기 없음)
    env.setConfirm(true); env.calls.length = 0;
    await env.els.hcSleepToggle.onclick(); await sleep(30);
    const off = env.calls.find(c => c.name === "health_sleep_diary_set");
    ok("끄기 → p_on false, p_delete false(기록 남김)", off && off.args.p_on === false && off.args.p_delete === false);
    ok("남겨 둔다는 안내", /이미 들어간 기록은 남아 있어요/.test(card()));

    // 위 큰 스위치로 끌 때는 묻는다. 취소면 그대로
    env.setConfirm(false); env.calls.length = 0;
    await env.els.hcToggle.onclick(); await sleep(30);
    ok("큰 스위치 끄기 물음에 취소 → 올리기 그대로", !env.calls.some(c => c.name === "health_upload_disable"));
    env.setConfirm(true);

    // 서버가 아직 옛 판(함수 없음)이어도 올리기는 그대로
    env.server.sleep_to_diary = true;
    const realRpc = env.window.YK_WATCH_CLOUD.rpc;
    env.window.YK_WATCH_CLOUD.rpc = async (n, a) => { if(n === "health_sleep_to_diary") { const e = new Error("Could not find the function"); e.status = 404; throw e; } return realRpc(n, a); };
    const r = await env.window.YK_HEALTH_CLOUD.upload(true);
    ok("수면 함수가 없어도 올리기 성공", r && r.sent === 1);
  }

  /* ---------- health-layer.js: 곡선 아래 층 ---------- */
  {
    const env = makeEnv({});
    const day = "2026-12-30";
    const kst = (d, hm) => new Date(`${d}T${hm}:00+09:00`).toISOString();
    env.server.healthRows = [
      // 그날 아침에 깬 밤잠(시계 단계) + 아이폰 추정(겹쳐 그리지 않음)
      { kind: "sleep", start_at: kst("2026-12-30", "00:52"), end_at: kst("2026-12-30", "03:02"), label: "core", src: "watch" },
      { kind: "sleep", start_at: kst("2026-12-30", "03:02"), end_at: kst("2026-12-30", "03:04"), label: "awake", src: "watch" },
      { kind: "sleep", start_at: kst("2026-12-30", "03:04"), end_at: kst("2026-12-30", "05:44"), label: "deep", src: "watch" },
      { kind: "sleep", start_at: kst("2026-12-30", "00:30"), end_at: kst("2026-12-30", "06:30"), label: "asleep", src: "phone" },
      { kind: "sleep", start_at: kst("2026-12-29", "22:00"), end_at: kst("2026-12-30", "07:00"), label: "in_bed", src: "phone" },
      { kind: "steps", start_at: kst("2026-12-30", "06:00"), end_at: kst("2026-12-30", "06:15"), label: "", value: 121, src: "watch" },
      { kind: "steps", start_at: kst("2026-12-30", "11:00"), end_at: kst("2026-12-30", "11:15"), label: "", value: 900, src: "mix" },
      { kind: "steps", start_at: kst("2026-12-30", "04:00"), end_at: kst("2026-12-30", "04:15"), label: "", value: 64, src: "watch" },   // 05시 전: 그림 밖
      { kind: "workout", start_at: kst("2026-12-30", "14:26"), end_at: kst("2026-12-30", "15:10"), label: "cardio_dance", value: 44, src: "watch" },
    ];
    env.run("health-layer.js");
    await sleep(20);
    env.window.YK_HEALTH_LAYER.draw(day);
    await sleep(30);
    const h = env.els.curveHealth.innerHTML;
    const req = env.calls.find(c => c.name === "get_health_samples");
    ok("서버에서 걸음·운동·잠 15분 칸으로 읽음", req && req.args.p_bucket_min === 15 && req.args.p_kinds.join() === "steps,workout,sleep");
    ok("읽는 범위: 전날 17시 ~ 다음 날 02시(서울)", req && req.args.p_from === kst("2026-12-29", "17:00").replace(".000Z", ".000Z") && req.args.p_to === kst("2026-12-31", "02:00"));
    ok("요약: 걸음 합(05시 이후만)", /걸음 1,021/.test(h), h.slice(0, 200));
    ok("요약: 지난밤 잠 00:52~05:44, 깸 뺀 잔 시간", /지난밤 잠 00:52~05:44 \(4시간 50분\)/.test(h));
    ok("요약: 운동 댄스 14:26 44분", /운동 댄스 14:26 44분/.test(h));
    ok("걸음 막대 2개(05시 전 칸은 안 그림)", (h.match(/fill="#2A9D8F" opacity/g) || []).length === 2);
    ok("운동 띠 1개", (h.match(/fill="#E07A3C"/g) || []).length === 1);
    ok("잠 띠: 05시 이후 시계 것만(아이폰 추정·누운 시간 안 그림)", (h.match(/fill="#5B6FA8" opacity/g) || []).length === 1);
    ok("범례에 '빈 곳은 자료 없음'", /빈 곳은 자료 없음/.test(h));

    // 캐시: 바로 다시 그려도 다시 묻지 않음
    const n0 = env.calls.filter(c => c.name === "get_health_samples").length;
    env.window.YK_HEALTH_LAYER.draw(day); await sleep(20);
    ok("같은 날짜는 캐시", env.calls.filter(c => c.name === "get_health_samples").length === n0);

    // 자료 없는 날
    env.server.healthRows = [];
    env.window.YK_HEALTH_LAYER.draw("2026-12-20"); await sleep(30);
    ok("자료 없는 날 안내", /건강 앱 자료가 이 날은 없어요/.test(env.els.curveHealth.innerHTML));
  }
  {
    const env = makeEnv({ sessionOn: false });
    env.run("health-layer.js"); await sleep(10);
    env.el("curveHealth").innerHTML = "old";
    env.window.YK_HEALTH_LAYER.draw("2026-12-30"); await sleep(10);
    ok("로그인 안 하면 아무것도 안 그림", env.els.curveHealth.innerHTML === "" && !env.calls.length);
  }
  {
    const env = makeEnv({ ios: false });
    env.run("health-layer.js"); env.run("health-cloud.js"); await sleep(10);
    ok("안드로이드·웹에서는 꺼짐", !env.window.YK_HEALTH_LAYER && !env.window.YK_HEALTH_CLOUD);
  }

  /* ---------- 기록 탭: 건강 앱 자동 수면 줄 ---------- */
  {
    // 아주 작은 DOM: 이 시험에 쓰는 선택자만
    class El {
      constructor(tag){ this.tagName = tag; this.children = []; this.attrs = {}; this.dataset = {}; this.className = ""; this._html = ""; this.parentNode = null; }
      set innerHTML(v){ this._html = v; this.children = []; } get innerHTML(){ return this._html + this.children.map(c => c.outer()).join(""); }
      outer(){ return `<${this.tagName} class="${this.className}" day="${this.dataset.day || ""}" ${Object.entries(this.attrs).map(([k, v]) => `${k}="${v}"`).join(" ")}>${this.innerHTML}</${this.tagName}>`; }
      setAttribute(k, v){ this.attrs[k] = String(v); } getAttribute(k){ return k in this.attrs ? this.attrs[k] : null; }
      appendChild(c){ return this.insertBefore(c, null); }
      insertBefore(c, ref){ if(c.parentNode) c.parentNode.removeChild(c); const i = ref ? this.children.indexOf(ref) : -1; if(i < 0) this.children.push(c); else this.children.splice(i, 0, c); c.parentNode = this; return c; }
      removeChild(c){ const i = this.children.indexOf(c); if(i >= 0) this.children.splice(i, 1); c.parentNode = null; return c; }
      get firstChild(){ return this.children[0] || null; }
      get nextSibling(){ if(!this.parentNode) return null; const a = this.parentNode.children; return a[a.indexOf(this) + 1] || null; }
      all(){ return this.children.flatMap(c => [c, ...c.all()]); }
      matches(sel){
        let m;
        if((m = sel.match(/^\.([\w-]+)\[data-day="([^"]+)"\]$/))) return this.className.split(" ").includes(m[1]) && this.dataset.day === m[2];
        if((m = sel.match(/^\.([\w-]+)$/))) return this.className.split(" ").includes(m[1]);
        if((m = sel.match(/^\[([\w-]+)\]$/))) return m[1] in this.attrs;
        return false;
      }
      querySelectorAll(sel){ return this.all().filter(e => e.matches(sel)); }
      querySelector(sel){ return this.querySelectorAll(sel)[0] || null; }
    }
    const env = makeEnv({});
    env.ctx.document.createElement = t => new El(t);
    const kst = (d, hm) => new Date(`${d}T${hm}:00+09:00`).toISOString();
    env.window.YK_WATCH_CLOUD.rest = async (m, path) => { env.calls.push({ name: "rest", args: { m, path } }); return [
      { id: "a", occurred_at: kst("2026-12-31", "00:17"), payload: { kind: "sleep", phase: "start" } },
      { id: "b", occurred_at: kst("2026-12-30", "05:44"), payload: { kind: "sleep", phase: "end", duration_min: 266 } },
      { id: "c", occurred_at: kst("2026-12-30", "00:52"), payload: { kind: "sleep", phase: "start" } },
      { id: "d", occurred_at: kst("2026-12-25", "04:23"), payload: { kind: "sleep", phase: "end", duration_min: 225 } },
    ]; };
    env.ctx.fmtDateK = k => "D" + k;
    env.run("health-layer.js"); await sleep(10);
    // 기록 탭 모양: 날짜 카드(새 날짜 위), 카드 안 줄은 늦은 시각 위
    const body = new El("div");
    const mk = (day, times) => { const c = new El("div"); c.className = "daycard"; c.dataset.day = day; times.forEach(t => { const r = new El("div"); r.className = "evrow"; r.setAttribute("data-hm", t); c.appendChild(r); }); body.appendChild(c); return c; };
    const c31 = mk("2026-12-31", ["09:10", "07:03", "06:00"]);
    const c30 = mk("2026-12-30", ["20:00", "06:10"]);
    const n = await env.window.YK_HEALTH_SLEEP_LOG.decorate(body);
    const req = env.calls.find(c => c.name === "rest");
    ok("서버에서 health_auto 수면만 읽음", req && /source=eq\.health_auto/.test(req.args.path) && req.args.m === "GET");
    ok("4줄 끼워 넣음", n === 4);
    const order31 = c31.children.map(x => x.getAttribute("data-hm"));
    ok("12/31 카드: 00:17 잠듦이 맨 아래", JSON.stringify(order31) === JSON.stringify(["09:10", "07:03", "06:00", "00:17"]), JSON.stringify(order31));
    const order30 = c30.children.map(x => x.getAttribute("data-hm"));
    ok("12/30 카드: 05:44 깸·00:52 잠듦이 시각 순서", JSON.stringify(order30) === JSON.stringify(["20:00", "06:10", "05:44", "00:52"]), JSON.stringify(order30));
    const wake = c30.children.find(x => x.getAttribute("data-hm") === "05:44");
    ok("깸 줄에 잔 시간 4시간 26분 + '건강 앱 자동 · 읽기 전용'", /☀️ 깸 · 잔 시간 4시간 26분/.test(wake._html) && /건강 앱 자동 · 읽기 전용/.test(wake._html));
    ok("지우기 버튼 없음", !/del|삭제|button/.test(wake._html));
    const days = body.children.map(c => c.dataset.day);
    ok("앱 기록 없는 날(12/25)은 새 카드로, 날짜 순서 맞게", JSON.stringify(days) === JSON.stringify(["2026-12-31", "2026-12-30", "2026-12-25"]) && /건강 앱 수면만/.test(body.children[2]._html));
    await env.window.YK_HEALTH_SLEEP_LOG.decorate(body);
    ok("다시 그려도 줄이 두 번 생기지 않음", body.querySelectorAll("[data-health-auto]").filter(e => e.className === "evrow").length === 4);
  }

  const fail = res.filter(r => r[0] === "FAIL");
  res.forEach(r => console.log(r[0], r[1], r[2] ? "— " + r[2] : ""));
  console.log(`\n${res.length - fail.length}/${res.length} 통과`);
  process.exit(fail.length ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
