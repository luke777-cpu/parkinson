// 애플워치 요약 서버 올리기 시험: www/watch-cloud.js (설정 카드·로그인·동의·올리기·끄기)
//   cd www && python3 -m http.server 8765 &
//   cd ios/test && npm i jsdom@26 && node watch-cloud-run.js ../../www
// 실제 서버에 닿지 않는다(가짜 fetch). 서버 쪽 규칙은 supabase/tests/diary_watch_minutes.test.sql(pgTAP)이 본다.
const { JSDOM, VirtualConsole } = require("jsdom");
const path = require("path");
const fs = require("fs");
const WWW = process.argv[2];
const sleep = ms => new Promise(r => setTimeout(r, ms));
const res = []; const ok = (n, c, extra) => res.push([c ? "PASS" : "FAIL", n, extra || ""]);

function fakeServer(opts = {}){
  const calls = [];
  const server = { enabled: false, rows: new Map(), agent: !!opts.agent };
  const json = (status, body) => ({ ok: status < 400, status, text: async () => JSON.stringify(body), json: async () => body });
  async function f(url, init = {}){
    const u = new URL(url); const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ path: u.pathname + u.search, method: init.method || "GET", body, auth: (init.headers || {}).authorization });
    if(!/hvfqujnazjlofjcxbeft\.supabase\.co$/.test(u.host)) return json(500, { message: "wrong host" });
    if(u.pathname === "/auth/v1/token" && u.search.includes("password")){
      if(body.password !== "pw-ok") return json(400, { msg: "Invalid login credentials" });
      return json(200, { access_token: "AT1", refresh_token: "RT1", expires_in: 3600, user: { id: "u-1", email: body.email } });
    }
    if(u.pathname === "/auth/v1/logout") return json(204, {});
    if(u.pathname === "/rest/v1/diary_agent_links") return json(200, server.agent ? [{ agent_id: "u-1" }] : []);
    if(u.pathname === "/rest/v1/rpc/watch_upload_enable"){ server.enabled = true; server.consent = body.p_consent_version; return json(200, { enabled: true }); }
    if(u.pathname === "/rest/v1/rpc/watch_upload_disable"){
      server.enabled = false; const n = body.p_delete_data ? server.rows.size : 0; if(body.p_delete_data) server.rows.clear();
      return json(200, { enabled: false, deleted_minutes: n });
    }
    if(u.pathname === "/rest/v1/rpc/watch_upload_status") return json(200, { enabled: server.enabled, minutes: server.rows.size, last_minute: null });
    if(u.pathname === "/rest/v1/rpc/upload_watch_minutes"){
      if(!server.enabled) return json(403, { code: "42501", message: "WATCH_UPLOAD_OFF" });
      body.p_items.forEach(m => server.rows.set(m.t + "|" + m.src, m));
      return json(200, { received: body.p_items.length, saved: body.p_items.length, skipped: 0 });
    }
    return json(404, { message: "nf" });
  }
  return { f, calls, server };
}

async function boot(platform, store, fake, preset){
  const html = fs.readFileSync(path.join(WWW, "index.html"), "utf8");
  const vc = new VirtualConsole(); const errs = [];
  vc.on("jsdomError", e => errs.push(String(e.message || e)));
  const listeners = {};
  const YKWatch = {
    getMinutes: async ({ since }) => ({ minutes: store.filter(m => m.t >= since) }),
    getStatus: async () => ({ supported: true, count: store.length }),
    requestSync: async () => ({ sent: true }),
    addListener: (ev, fn) => { listeners[ev] = fn; return { remove(){} }; }
  };
  const dom = new JSDOM(html, { url: "http://localhost:8765/index.html", runScripts: "dangerously", resources: "usable", pretendToBeVisual: true, virtualConsole: vc,
    beforeParse(win){
      const plugins = platform === "ios" ? { YKWatch, Filesystem: { writeFile: async () => ({ uri: "file:///x" }), readFile: async () => { throw new Error("nf"); }, deleteFile: async () => {} } } : {};
      win.Capacitor = { getPlatform: () => platform, Plugins: plugins, isPluginAvailable: n => !!plugins[n], registerPlugin: n => plugins[n] };
      if(platform === "web") delete win.Capacitor;
      win.matchMedia = win.matchMedia || (() => ({ matches: false, addListener(){}, removeListener(){}, addEventListener(){} }));
      win.HTMLCanvasElement.prototype.getContext = () => null;
      win.scrollTo = () => {};
      win.fetch = fake.f;
      win.confirm = () => true;
      for(const [k, v] of Object.entries(preset || {})) win.localStorage.setItem(k, v);
    }
  });
  await new Promise(r => dom.window.addEventListener("load", r));
  await sleep(400);
  return { dom, w: dom.window, errs, listeners };
}
const $ = (w, id) => w.document.getElementById(id);
async function waitFor(fn, ms = 3000){ const t0 = Date.now(); while(Date.now() - t0 < ms){ if(fn()) return true; await sleep(50); } return false; }
function minutes(n, startAgoMin){
  const base = Math.floor((Date.now() - startAgoMin * 60000) / 60000) * 60000;
  return Array.from({ length: n }, (_, i) => ({ t: base + i * 60000, src: "acc", act: 0.02, trem: i % 3 ? 0 : 40, tremAmp: 0.01, n: 3000 }));
}

(async () => {
  /* C1 웹·안드로이드: 카드 숨김, 서버 호출 없음 */
  for(const plat of ["web", "android"]){
    const fake = fakeServer();
    const { w, errs } = await boot(plat, [], fake);
    ok(`C1 ${plat}: card hidden`, $(w, "watchCloudCard").style.display === "none" && !w.YK_WATCH_CLOUD);
    ok(`C1 ${plat}: no network`, fake.calls.length === 0, JSON.stringify(fake.calls));
    ok(`C1 ${plat}: errors`, errs.length === 0, errs.join(" | "));
  }

  /* C2 iOS: 처음엔 꺼짐·로그인 칸, 서버 호출 없음 */
  {
    const fake = fakeServer();
    const store = minutes(30, 60);
    const { w, errs } = await boot("ios", store, fake);
    await w.YK_WATCH.ready; await sleep(100);
    ok("C2 card shown with login form", $(w, "watchCloudCard").style.display === "" && !!$(w, "wcEmail") && !$(w, "wcToggle"));
    ok("C2 nothing sent before login", fake.calls.length === 0);
    // 틀린 비밀번호
    $(w, "wcEmail").value = "me@example.test"; $(w, "wcPw").value = "bad"; $(w, "wcLogin").click();
    await waitFor(() => /비밀번호를 확인|Check email or password/.test(($(w, "wcMsg") || {}).textContent || ""));
    ok("C2 wrong password message", /비밀번호를 확인|Check email or password/.test(($(w, "wcMsg")||{}).textContent), $(w, "watchCloudCard").textContent.slice(-80));
    // 로그인
    $(w, "wcEmail").value = "me@example.test"; $(w, "wcPw").value = "pw-ok"; $(w, "wcLogin").click();
    await waitFor(() => !!$(w, "wcOn"));
    ok("C2 signed in, still off (consent box + 켜기)", !!$(w, "wcConsent") && !!$(w, "wcOn") && !$(w, "wcConsent").checked);
    ok("C2 no upload after login alone", !fake.calls.some(c => c.path.includes("upload_watch_minutes")));
    // 동의 없이 켜기 → 막힘
    $(w, "wcOn").click(); await sleep(50);
    ok("C2 turn on without consent blocked", /동의 칸에 체크|Tick the consent box/.test(($(w, "wcMsg")||{}).textContent) && !fake.server.enabled, $(w, "watchCloudCard").textContent.slice(-80));
    // 스위치를 눌러도(동의 전) 동의 칸을 가리킴, 켜지지 않음
    $(w, "wcToggle").click(); await sleep(50);
    ok("C2 toggle without consent points at consent", /동의 칸에 체크|Tick the consent box/.test(($(w, "wcMsg")||{}).textContent) && !fake.server.enabled && !!$(w, "wcConsentRow"));
    const cb = $(w, "wcConsent");
    ok("C2 consent checkbox has fixed size (not shrinkable)", /flex:\s*0 0 28px/.test(cb.getAttribute("style")) && /width:\s*28px/.test(cb.getAttribute("style")));
    ok("C2 title says members server", /회원판에 시계 자료 올리기|members server/.test($(w, "watchCloudCard").textContent));
    // 동의하고 켜기 → 바로 올림
    $(w, "wcConsent").checked = true; $(w, "wcConsent").onchange(); $(w, "wcOn").click();
    await waitFor(() => fake.server.rows.size === 30);
    ok("C2 enabled with consent version", fake.server.enabled && fake.server.consent === "watch-2026-12-25");
    ok("C2 uploaded all 30 minutes", fake.server.rows.size === 30, String(fake.server.rows.size));
    const up = fake.calls.find(c => c.path.includes("upload_watch_minutes"));
    const keys = Object.keys(up.body.p_items[0]).sort().join(",");
    ok("C2 only summary fields sent", keys === "act,n,src,t,trem,tremAmp", keys);
    ok("C2 bearer token used", up.auth === "Bearer AT1");
    await waitFor(() => !!$(w, "wcNow"));
    ok("C2 on: shows 지금 올리기 / 끄기", !!$(w, "wcNow") && !!$(w, "wcOff") && !!$(w, "wcOffDelete"));
    // 새 분이 들어오면 겹쳐서 다시 올림(줄 수는 덮어쓰기)
    store.push(...minutes(5, 20).map(m => ({ ...m, t: m.t + 3600000 * 0 })));
    const before = fake.calls.filter(c => c.path.includes("upload_watch_minutes")).length;
    await w.YK_WATCH_CLOUD.upload(true);
    ok("C2 second upload sent", fake.calls.filter(c => c.path.includes("upload_watch_minutes")).length === before + 1);
    // 끄기(자료 둠)
    $(w, "wcOff").click(); await waitFor(() => !!$(w, "wcOn"));
    ok("C2 off keeps server data", !fake.server.enabled && fake.server.rows.size > 0);
    const n0 = fake.calls.filter(c => c.path.includes("upload_watch_minutes")).length;
    await w.YK_WATCH_CLOUD.upload(true);
    ok("C2 no upload while off", fake.calls.filter(c => c.path.includes("upload_watch_minutes")).length === n0);
    // 다시 켰다가 끄고 지우기
    $(w, "wcConsent").checked = true; $(w, "wcConsent").onchange(); $(w, "wcOn").click();
    await waitFor(() => !!$(w, "wcOffDelete"));
    $(w, "wcOffDelete").click(); await waitFor(() => /지웠어요|deleted/.test(($(w, "wcMsg") || {}).textContent || ""));
    ok("C2 off + delete clears server", !fake.server.enabled && fake.server.rows.size === 0);
    ok("C2 diary records untouched", w.localStorage.getItem("yakhyo_log_v1") === null || !/watch/.test(w.localStorage.getItem("yakhyo_log_v1")));
    ok("C2 errors", errs.length === 0, errs.join(" | "));
  }

  /* C3 AI 전용 계정은 거절 */
  {
    const fake = fakeServer({ agent: true });
    const { w } = await boot("ios", minutes(3, 10), fake);
    await w.YK_WATCH.ready; await sleep(100);
    $(w, "wcEmail").value = "ai@example.test"; $(w, "wcPw").value = "pw-ok"; $(w, "wcLogin").click();
    await waitFor(() => /AI 전용 계정|AI-only accounts/.test(($(w, "wcMsg") || {}).textContent || ""));
    ok("C3 agent account refused, logged out", /AI 전용 계정|AI-only accounts/.test($(w, "wcMsg").textContent) && !!$(w, "wcEmail") && !w.localStorage.getItem("yk_watch_cloud_session_v1"));
  }

  /* C4 다른 기기에서 꺼졌으면 로컬도 꺼짐 */
  {
    const fake = fakeServer();
    const session = JSON.stringify({ access_token: "AT1", refresh_token: "RT1", expires_at: Math.floor(Date.now() / 1000) + 3600, user_id: "u-1", email: "me@example.test" });
    const { w } = await boot("ios", minutes(3, 10), fake, { yk_watch_cloud_session_v1: session, yk_watch_cloud_on_v1: "1" });
    await w.YK_WATCH.ready;
    await waitFor(() => !!$(w, "wcOn"));
    ok("C4 server says off → local off", !w.YK_WATCH_CLOUD.isOn() && !!$(w, "wcOn"));
  }

  let fail = 0;
  for(const r of res){ if(r[0] === "FAIL") fail++; console.log(r[0] + "  " + r[1] + "  " + r[2]); }
  console.log(`${fail} failed / ${res.length}`);
  process.exit(fail ? 1 : 0);
})();
