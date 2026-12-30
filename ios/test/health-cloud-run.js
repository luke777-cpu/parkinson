// 건강 앱 자료 서버 올리기 시험: www/health-cloud.js (설정 카드·동의·허락 창·올리기·앵커·끄기)
//   cd www && python3 -m http.server 8765 &
//   cd ios/test && npm i jsdom@26 && node health-cloud-run.js ../../www
// 실제 서버에 닿지 않는다(가짜 fetch). 서버 쪽 규칙은 supabase/tests/diary_health_samples.test.sql(pgTAP)이 본다.
const { JSDOM, VirtualConsole } = require("jsdom");
const path = require("path");
const fs = require("fs");
const WWW = process.argv[2];
const sleep = ms => new Promise(r => setTimeout(r, ms));
const res = []; const ok = (n, c, extra) => res.push([c ? "PASS" : "FAIL", n, extra || ""]);

function fakeServer(opts = {}){
  const calls = [];
  const server = { enabled: false, rows: new Map(), hRows: new Map(), agent: !!opts.agent };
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
    if(u.pathname === "/rest/v1/rpc/health_upload_enable"){ server.hEnabled = true; server.hConsent = body.p_consent_version; return json(200, { enabled: true }); }
    if(u.pathname === "/rest/v1/rpc/health_upload_disable"){
      server.hEnabled = false; const n = body.p_delete_data ? server.hRows.size : 0; if(body.p_delete_data) server.hRows.clear();
      return json(200, { enabled: false, deleted_samples: n });
    }
    if(u.pathname === "/rest/v1/rpc/health_upload_status") return json(200, { enabled: !!server.hEnabled, samples: server.hRows.size, last_at: null, kinds: {} });
    if(u.pathname === "/rest/v1/rpc/upload_health_samples"){
      if(!server.hEnabled) return json(403, { code: "42501", message: "HEALTH_UPLOAD_OFF" });
      if(server.failHealthOnce){ server.failHealthOnce = false; return json(503, { message: "down" }); }
      body.p_items.forEach(m => server.hRows.set(m.k + "|" + m.s + "|" + (m.l || ""), m));
      return json(200, { received: body.p_items.length, saved: body.p_items.length, skipped: 0 });
    }
    if(u.pathname === "/rest/v1/rpc/upload_watch_minutes"){
      if(!server.enabled) return json(403, { code: "42501", message: "WATCH_UPLOAD_OFF" });
      body.p_items.forEach(m => server.rows.set(m.t + "|" + m.src, m));
      return json(200, { received: body.p_items.length, saved: body.p_items.length, skipped: 0 });
    }
    return json(404, { message: "nf" });
  }
  return { f, calls, server };
}

/* 아이폰 YKHealth 흉내: 앵커는 "몇 번째까지 읽었나" 숫자, commit해야 앞으로 간다 */
function fakeHealth(items, opts = {}){
  const st = { anchor: 0, asked: false, authCalls: 0, commits: 0, resets: 0 };
  const plugin = {
    getStatus: async () => ({ available: true, asked: st.asked }),
    requestAuthorization: async () => { st.authCalls++; st.asked = true; return { ok: true }; },
    fetch: async ({ max }) => { const m = Math.min(max, opts.page || max); const part = items.slice(st.anchor, st.anchor + m);
      return { items: part, anchors: { hr: String(st.anchor + part.length) }, more: st.anchor + part.length < items.length }; },
    commit: async ({ anchors }) => { st.commits++; if(anchors.hr) st.anchor = +anchors.hr; return { saved: 1 }; },
    reset: async () => { st.resets++; st.anchor = 0; return { ok: true }; }
  };
  return { plugin, st };
}
async function boot(platform, store, fake, preset, health){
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
      const plugins = platform === "ios" ? { ...(health ? { YKHealth: health.plugin } : {}), YKWatch, Filesystem: { writeFile: async () => ({ uri: "file:///x" }), readFile: async () => { throw new Error("nf"); }, deleteFile: async () => {} } } : {};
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
async function waitFor(fn, ms = 4000){ const t0 = Date.now(); while(Date.now() - t0 < ms){ if(fn()) return true; await sleep(50); } return false; }
const SESSION = JSON.stringify({ access_token: "AT1", refresh_token: "RT1", expires_at: Math.floor(Date.now() / 1000) + 3600, user_id: "u-1", email: "me@example.test" });
function samples(n){
  const base = Date.now() - 86400000;
  const out = [];
  for(let i = 0; i < n; i++){
    const s = base + i * 60000;
    if(i % 3 === 0) out.push({ k: "hr", s, e: s, v: 70 + (i % 20), d: "watch" });
    else if(i % 3 === 1) out.push({ k: "steps", s, e: s + 60000, v: 40, d: "mix" });
    else out.push({ k: "sleep", s, e: s + 60000, v: 1, l: "core", d: "watch" });
  }
  return out;
}

(async () => {
  /* H1 웹·안드로이드: 카드 숨김, 서버 호출 없음 */
  for(const plat of ["web", "android"]){
    const fake = fakeServer();
    const { w, errs } = await boot(plat, [], fake);
    ok(`H1 ${plat}: card hidden`, $(w, "healthCloudCard").style.display === "none" && !w.YK_HEALTH_CLOUD);
    ok(`H1 ${plat}: no network`, fake.calls.length === 0, JSON.stringify(fake.calls));
    ok(`H1 ${plat}: errors`, errs.length === 0, errs.join(" | "));
  }

  /* H2 iOS인데 YKHealth 플러그인이 없는 예전 빌드: 카드 숨김 */
  {
    const fake = fakeServer();
    const { w, errs } = await boot("ios", [], fake);
    await w.YK_WATCH.ready; await sleep(100);
    ok("H2 old build without plugin: card hidden", $(w, "healthCloudCard").style.display === "none" && !w.YK_HEALTH_CLOUD);
    ok("H2 watch card still works", $(w, "watchCloudCard").style.display === "");
    ok("H2 errors", errs.length === 0, errs.join(" | "));
  }

  /* H3 로그인 전: 위 칸에서 로그인하라는 안내, 서버·허락 창 없음 */
  {
    const fake = fakeServer(); const hk = fakeHealth(samples(10));
    const { w, errs } = await boot("ios", [], fake, null, hk);
    await w.YK_WATCH.ready; await sleep(150);
    ok("H3 card shown, asks to sign in above", $(w, "healthCloudCard").style.display === "" && /먼저 로그인|Sign in first/.test($(w, "healthCloudCard").textContent) && !$(w, "hcToggle"));
    ok("H3 no Health prompt, no network", hk.st.authCalls === 0 && fake.calls.length === 0);
    // 위 칸에서 로그인하면 건강 칸이 동의 칸으로 바뀐다
    $(w, "wcEmail").value = "me@example.test"; $(w, "wcPw").value = "pw-ok"; $(w, "wcLogin").click();
    await waitFor(() => !!$(w, "hcOn"));
    ok("H3 after watch-card login, health card shows consent + 켜기", !!$(w, "hcConsent") && !!$(w, "hcOn") && !$(w, "hcConsent").checked);
    ok("H3 still nothing uploaded", !fake.calls.some(c => c.path.includes("upload_health_samples")) && hk.st.authCalls === 0);
    ok("H3 errors", errs.length === 0, errs.join(" | "));
  }

  /* H4 동의·켜기 → 허락 창 → 여러 바퀴 올림 → 끄기·지우기 */
  {
    const fake = fakeServer(); const items = samples(2500); const hk = fakeHealth(items, { page: 900 });
    const { w, errs } = await boot("ios", [], fake, { yk_watch_cloud_session_v1: SESSION }, hk);
    await w.YK_WATCH.ready; await waitFor(() => !!$(w, "hcOn"));
    $(w, "hcOn").click(); await sleep(50);
    ok("H4 turn on without consent blocked", /동의 칸에 체크|Tick the consent box/.test(($(w, "hcMsg")||{}).textContent) && !fake.server.hEnabled && hk.st.authCalls === 0);
    $(w, "hcToggle").click(); await sleep(50);
    ok("H4 toggle without consent points at consent", !fake.server.hEnabled && !!$(w, "hcConsentRow"));
    const cb = $(w, "hcConsent");
    ok("H4 consent checkbox has fixed size", /flex:\s*0 0 28px/.test(cb.getAttribute("style")));
    cb.checked = true; cb.onchange(); $(w, "hcOn").click();
    await waitFor(() => fake.server.hRows.size === 2500, 6000);
    ok("H4 enabled with consent version", fake.server.hEnabled && fake.server.hConsent === "health-2026-12-31");
    ok("H4 Health permission prompt shown once", hk.st.authCalls === 1);
    ok("H4 all 2500 items uploaded over several rounds", fake.server.hRows.size === 2500, String(fake.server.hRows.size));
    const ups = fake.calls.filter(c => c.path.includes("upload_health_samples"));
    ok("H4 batches ≤ 1000", ups.every(c => c.body.p_items.length <= 1000) && ups.length >= 3, ups.map(c => c.body.p_items.length).join(","));
    ok("H4 anchor advanced to the end", hk.st.anchor === 2500 && hk.st.commits >= 3);
    const keys = [...new Set(ups.flatMap(c => c.body.p_items.flatMap(o => Object.keys(o))))].sort().join(",");
    ok("H4 only k,s,e,v,l,d sent", keys === "d,e,k,l,s,v", keys);
    ok("H4 bearer token used", ups[0].auth === "Bearer AT1");
    ok("H4 watch upload not turned on by this", !fake.server.enabled && !fake.calls.some(c => c.path.includes("watch_upload_enable")));
    await waitFor(() => !!$(w, "hcNow"));
    ok("H4 on: 지금 올리기 / 끄기 / 끄고 지우기 + 허락 바꾸는 곳 안내", !!$(w, "hcNow") && !!$(w, "hcOff") && !!$(w, "hcOffDelete") && /데이터 접근 및 기기|Data Access/.test($(w, "healthCloudCard").textContent));
    // 새 자료가 없으면 다시 올려도 0
    const r = await w.YK_HEALTH_CLOUD.upload(true);
    ok("H4 nothing new → nothing sent", r && r.sent === 0);
    // 서버가 잠깐 안 되면 앵커가 안 움직이고, 다음에 같은 것부터
    items.push(...samples(5).map(o => ({ ...o, s: o.s + 7, e: o.e + 7 })));
    fake.server.failHealthOnce = true;
    const a0 = hk.st.anchor;
    await w.YK_HEALTH_CLOUD.upload(true);
    ok("H4 server error: anchor not advanced", hk.st.anchor === a0, String(hk.st.anchor));
    await w.YK_HEALTH_CLOUD.upload(true);
    ok("H4 retry uploads the missed 5", hk.st.anchor === a0 + 5 && fake.server.hRows.size === 2505, hk.st.anchor + " " + fake.server.hRows.size);
    // 끄기(자료 둠)
    $(w, "hcOff").click(); await waitFor(() => !!$(w, "hcOn"));
    ok("H4 off keeps server data", !fake.server.hEnabled && fake.server.hRows.size === 2505);
    const n0 = fake.calls.filter(c => c.path.includes("upload_health_samples")).length;
    await w.YK_HEALTH_CLOUD.upload(true);
    ok("H4 no upload while off", fake.calls.filter(c => c.path.includes("upload_health_samples")).length === n0);
    // 다시 켰다가 끄고 지우기 → 앵커도 처음으로
    $(w, "hcConsent").checked = true; $(w, "hcConsent").onchange(); $(w, "hcOn").click();
    await waitFor(() => !!$(w, "hcOffDelete"));
    $(w, "hcOffDelete").click(); await waitFor(() => /지웠어요|deleted/.test(($(w, "hcMsg") || {}).textContent || ""));
    ok("H4 off + delete clears server and resets anchors", !fake.server.hEnabled && fake.server.hRows.size === 0 && hk.st.resets === 1 && hk.st.anchor === 0);
    ok("H4 diary records untouched", w.localStorage.getItem("yakhyo_log_v1") === null || !/"hr"/.test(w.localStorage.getItem("yakhyo_log_v1")));
    ok("H4 errors", errs.length === 0, errs.join(" | "));
  }

  /* H5 다른 기기에서 꺼졌으면 로컬도 꺼짐 */
  {
    const fake = fakeServer(); const hk = fakeHealth(samples(3));
    const { w } = await boot("ios", [], fake, { yk_watch_cloud_session_v1: SESSION, yk_health_cloud_on_v1: "1" }, hk);
    await w.YK_WATCH.ready;
    await waitFor(() => !!$(w, "hcOn"));
    ok("H5 server says off → local off", !w.YK_HEALTH_CLOUD.isOn() && !!$(w, "hcOn"));
  }

  let fail = 0;
  for(const r of res){ if(r[0] === "FAIL") fail++; console.log(r[0] + "  " + r[1] + "  " + r[2]); }
  console.log(`${fail} failed / ${res.length}`);
  process.exit(fail ? 1 : 0);
})();
