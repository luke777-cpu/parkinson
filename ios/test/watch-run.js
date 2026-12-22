// 애플워치 연동 시험: www/watch-bridge.js + index.html 겹쳐보기 그래프, 그리고 떨림 계산(watch-math-ref.js).
//   cd www && python3 -m http.server 8765 &
//   cd ios/test && npm i jsdom@26 && node watch-run.js ../../www
const { JSDOM, VirtualConsole } = require("jsdom");
const path = require("path");
const fs = require("fs");
const { features } = require("./watch-math-ref.js");
const WWW = process.argv[2];
const sleep = ms => new Promise(r => setTimeout(r, ms));
const res = []; const ok = (n, c, extra) => res.push([c ? "PASS" : "FAIL", n, extra || ""]);

function at(h, m){ const d = new Date(); d.setHours(h, m, 0, 0); return d.getTime(); }

async function boot(platform, store){
  const html = fs.readFileSync(path.join(WWW, "index.html"), "utf8");
  const vc = new VirtualConsole(); const errs = [];
  vc.on("jsdomError", e => errs.push(String(e.message || e)));
  const listeners = {};
  const calls = [];
  const YKWatch = {
    getMinutes: async ({ since }) => { calls.push(["getMinutes", since]); return { minutes: store.filter(m => m.t >= since) }; },
    getStatus: async () => ({ supported: true, paired: true, installed: true, count: store.length }),
    requestSync: async () => { calls.push(["requestSync"]); return { sent: true }; },
    addListener: (ev, fn) => { listeners[ev] = fn; return { remove(){} }; }
  };
  const dom = new JSDOM(html, { url: "http://localhost:8765/index.html", runScripts: "dangerously", resources: "usable", pretendToBeVisual: true, virtualConsole: vc,
    beforeParse(win){
      const plugins = platform === "ios" ? { YKWatch, Filesystem: { writeFile: async () => ({ uri: "file:///x" }), readFile: async () => { throw new Error("nf"); }, deleteFile: async () => {} } }
                    : platform === "android" ? {} : {};
      win.Capacitor = {
        getPlatform: () => platform,
        Plugins: plugins,
        isPluginAvailable: n => !!plugins[n],
        registerPlugin: n => plugins[n]
      };
      if(platform === "web") delete win.Capacitor;
      win.matchMedia = win.matchMedia || (() => ({ matches: false, addListener(){}, removeListener(){}, addEventListener(){} }));
      win.HTMLCanvasElement.prototype.getContext = () => null;
      win.scrollTo = () => {};
      win.fetch = async () => ({ ok: false, json: async () => ({}) });
    }
  });
  await new Promise(r => dom.window.addEventListener("load", r));
  await sleep(300);
  return { dom, w: dom.window, errs, listeners, calls };
}

function seedDay(w){
  w.eval(`db.events.push({id:"s1",type:"state",ts:${at(9, 0)},output:40},{id:"s2",type:"state",ts:${at(11, 0)},output:80},{id:"s3",type:"state",ts:${at(15, 0)},output:30}); save();`);
}
function overlayH(w){
  w.eval(`renderOutputOverlay(todayKey())`);
  const svg = w.document.querySelector("#trendOverlayChart svg");
  return svg ? +svg.getAttribute("viewBox").split(" ")[3] : null;
}
function accMinutes(h0, h1, tremAt){
  const out = [];
  for(let t = at(h0, 0); t < at(h1, 0); t += 60000) out.push({ t, src: "acc", act: 0.02, trem: tremAt(t) ? 80 : 0, tremAmp: 0.01, n: 3000 });
  return out;
}

(async () => {
  /* M: 떨림 계산 기준 구현 */
  let seed = 1; const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648 - 0.5; };
  const gen = (f, amp, noise, secs = 60) => Array.from({ length: 50 * secs }, (_, i) => 1 + amp * Math.sin(2 * Math.PI * f * i / 50) + noise * rnd());
  const rest = features(gen(0, 0, 0.004)), trem = features(gen(5, 0.02, 0.004)), walk = features(gen(2, 0.3, 0.02));
  const walkH = features(gen(2, 0.3, 0.02).map((v, i) => v + 0.1 * Math.sin(2 * Math.PI * 4 * i / 50)));
  ok("M1 rest → no tremor", rest.trem === 0, JSON.stringify(rest));
  ok("M2 5Hz 20mg → tremor 100%", trem.trem === 100 && Math.abs(trem.tremAmp - 0.0141) < 0.001, JSON.stringify(trem));
  ok("M3 2Hz arm swing → not tremor", walk.trem === 0 && walk.act > 0.2, JSON.stringify(walk));
  ok("M4 arm swing + small 4Hz harmonic → not tremor", walkH.trem === 0);
  ok("M5 6Hz 10mg → tremor", features(gen(6, 0.01, 0.002)).trem === 100);
  ok("M6 9Hz (outside band) → not tremor", features(gen(9, 0.02, 0.002)).trem === 0);
  ok("M7 <30s → null", features(gen(5, 0.02, 0.004, 25)) === null);
  ok("M8 30s → computed", features(gen(5, 0.02, 0.004, 30)) !== null);
  const halfTrem = features(gen(0, 0, 0.003, 30).concat(gen(5, 0.02, 0.003, 30)));
  ok("M9 half-minute tremor ≈ 50%", halfTrem.trem >= 41 && halfTrem.trem <= 59, String(halfTrem.trem));

  /* W1 웹: 시계 줄 없음, 그래프 크기 그대로 */
  {
    const { w, errs } = await boot("web", []);
    seedDay(w);
    ok("W1 web YK_WATCH present, not iOS", w.YK_WATCH && w.YK_WATCH.isIOS === false);
    const h = overlayH(w);
    ok("W1 web overlay height unchanged (164)", h === 164, String(h));
    ok("W1 web no watch rects", !w.document.querySelector(".ykw-cov"));
    ok("W1 web errors", errs.length === 0, errs.join(" | "));
  }
  /* W2 안드로이드: 플러그인 없음 */
  {
    const { w, errs } = await boot("android", []);
    seedDay(w);
    ok("W2 android overlay height unchanged", overlayH(w) === 164);
    ok("W2 android errors", errs.length === 0, errs.join(" | "));
  }
  /* W3 iOS, 시계 자료 없음 */
  {
    const { w, errs, calls } = await boot("ios", []);
    seedDay(w);
    ok("W3 ios no data → height unchanged", overlayH(w) === 164);
    ok("W3 ios pulled 14 days on start", calls.some(c => c[0] === "getMinutes" && Date.now() - c[1] > 13 * 86400000));
    ok("W3 ios errors", errs.length === 0, errs.join(" | "));
  }
  /* W4 iOS, 가속도 추정 자료(10~12시, 10:30~11:00 떨림) */
  {
    const store = accMinutes(10, 12, t => t >= at(10, 30) && t < at(11, 0));
    const { w, errs, listeners, calls } = await boot("ios", store);
    await w.YK_WATCH.ready;
    seedDay(w);
    ok("W4 minutes loaded", w.YK_WATCH._count() === 120, String(w.YK_WATCH._count()));
    const h = overlayH(w);
    ok("W4 one watch row → height 176", h === 176, String(h));
    const tremRects = w.document.querySelectorAll(".ykw-trem").length, cov = w.document.querySelectorAll(".ykw-cov").length;
    ok("W4 6 tremor slots (5-min) in 10:30~11:00", tremRects === 6, String(tremRects));
    ok("W4 24 worn slots in 10~12", cov === 24, String(cov));
    ok("W4 no dysk row for acc", !w.document.querySelector(".ykw-dysk"));
    const leg = w.document.getElementById("trendOverlayLegend").textContent;
    ok("W4 legend marks estimate", /시계 떨림\(추정\)|Watch tremor \(est\.\)/.test(leg), leg.slice(-60));
    w.eval(`showOverlayDetail(todayKey(), ${at(10, 30)})`);
    const det = w.document.getElementById("trendOverlayDetail").textContent;
    ok("W4 detail shows watch tremor", det.includes("⌚") && /80%/.test(det), det);
    /* db에는 시계 자료가 안 들어간다 */
    const saved = w.localStorage.getItem("yakhyo_log_v1");
    ok("W4 record format untouched (no watch data in db)", !/"src":"acc"|tremAmp/.test(saved));
    /* 새 자료 도착 이벤트 → 다시 읽기 */
    store.push(...accMinutes(12, 13, () => true));
    listeners.minutes && listeners.minutes({ count: 60 });
    await sleep(100);
    ok("W4 'minutes' event merges new data", w.YK_WATCH._count() === 180, String(w.YK_WATCH._count()));
    const lastPull = calls.filter(c => c[0] === "getMinutes").pop();
    ok("W4 incremental pull (since last-10min)", lastPull && lastPull[1] >= at(11, 49), String(lastPull && new Date(lastPull[1])));
    ok("W4 errors", errs.length === 0, errs.join(" | "));
  }
  /* W5 iOS, 애플 API 자료(이상운동증 포함) + 같은 분 acc는 mda가 이긴다 */
  {
    const store = [];
    for(let t = at(14, 0); t < at(15, 0); t += 60000){
      store.push({ t, src: "mda", trem: 0, unk: 0, dysk: t >= at(14, 20) && t < at(14, 40) ? 90 : 0 });
      store.push({ t, src: "acc", act: 0.02, trem: 100, tremAmp: 0.02, n: 3000 });
    }
    const { w, errs } = await boot("ios", store);
    await w.YK_WATCH.ready;
    seedDay(w);
    ok("W5 two rows → height 188", overlayH(w) === 188);
    ok("W5 4 dysk slots", w.document.querySelectorAll(".ykw-dysk").length === 4, String(w.document.querySelectorAll(".ykw-dysk").length));
    ok("W5 mda wins over acc (no tremor drawn)", w.document.querySelectorAll(".ykw-trem").length === 0);
    const leg = w.document.getElementById("trendOverlayLegend").textContent;
    ok("W5 legend has dyskinesia, no estimate mark", /시계 이상운동증|Watch dyskinesia/.test(leg) && !/추정\)|est\.\)/.test(leg), leg.slice(-60));
    ok("W5 errors", errs.length === 0, errs.join(" | "));
  }
  /* W6 다른 날은 영향 없음 */
  {
    const yesterday = accMinutes(10, 11, () => true).map(m => ({ ...m, t: m.t - 86400000 }));
    const { w } = await boot("ios", yesterday);
    await w.YK_WATCH.ready;
    seedDay(w);
    ok("W6 other-day data doesn't add rows today", overlayH(w) === 164);
  }

  let fail = 0;
  for(const r of res){ if(r[0] === "FAIL") fail++; console.log(r[0] + "  " + r[1] + "  " + r[2]); }
  console.log(`${fail} failed / ${res.length}`);
  process.exit(fail ? 1 : 0);
})();
