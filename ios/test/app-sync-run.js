// 앱 기록 ↔ 회원판 일지 맞추기(www/app-sync.js) 끝에서 끝까지 시험 — 진짜 로컬 PostgreSQL(서버 마이그레이션 적용)에 붙는다.
//   TZ=Asia/Seoul node ios/test/app-sync-run.js www <psql 접속 문자열>
//   예: node ios/test/app-sync-run.js www "host=/tmp port=54399 user=postgres dbname=yke2e"
// 패키지 없이 돈다. 아이폰·아이패드 두 기기를 따로 흉내 내고(각자 localStorage·db), 서버 함수는 psql로 회원 A로 부른다.
// GitHub 빌드에는 넣지 않는다(PostgreSQL이 필요). 서버 규칙 자체는 supabase/tests/diary_app_sync.local-test.sql.
"use strict";
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const { execFileSync } = require("child_process");
const WWW = process.argv[2] || "www";
const CONN = process.argv[3] || "host=/tmp port=54399 user=postgres dbname=yke2e";
const res = []; const ok = (n, c, extra) => res.push([c ? "PASS" : "FAIL", n, extra || ""]);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const A = "aaaaaaaa-0000-0000-0000-00000000000a";

function psql(sql, vars){
  const args = [CONN, "-X", "-q", "-At", "-v", "ON_ERROR_STOP=1"];
  Object.entries(vars || {}).forEach(([k, v]) => args.push("-v", k + "=" + v));
  return execFileSync("psql", args, { input: sql, encoding: "utf8" }).trim();
}
function asA(expr, a){
  const out = psql("begin; set local role authenticated; select set_config('request.jwt.claims', '{\"sub\":\"" + A + "\",\"role\":\"authenticated\"}', true) \\g /dev/null\nselect coalesce(to_jsonb(" + expr + ")::text, 'null'); commit;", { a: JSON.stringify(a || {}) });
  return JSON.parse(out.split("\n").filter(Boolean).pop());
}
const RPC = {
  app_sync_set: "public.app_sync_set(((:'a'::jsonb)->>'p_on')::boolean, (:'a'::jsonb)->>'p_dedupe', ((:'a'::jsonb)->>'p_window_min')::int, coalesce(((:'a'::jsonb)->>'p_delete')::boolean, false))",
  app_sync_status: "public.app_sync_status()",
  app_sync_push: "public.app_sync_push((:'a'::jsonb)->'p_items', (:'a'::jsonb)->'p_deletes', (:'a'::jsonb)->>'p_tz')",
  app_sync_pull: "(select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) from public.app_sync_pull(((:'a'::jsonb)->>'p_from')::timestamptz, ((:'a'::jsonb)->>'p_after_at')::timestamptz, ((:'a'::jsonb)->>'p_after_id')::uuid, ((:'a'::jsonb)->>'p_limit')::int) x)",
};
const calls = [];
async function rpc(name, args){
  calls.push(name);
  if(!RPC[name]){ const e = new Error("nf"); e.status = 404; throw e; }
  try{ return asA(RPC[name], args); }
  catch(e){ const err = new Error(String(e.stderr || e.message)); err.status = 400; throw err; }
}

function makeDevice(name, events){
  const els = {};
  const el = id => els[id] || (els[id] = { id, innerHTML: "", style: {}, textContent: "", value: "", checked: false, onclick: null, onchange: null });
  const store = {};
  const ctx = {
    console, setTimeout, clearTimeout, setInterval: () => 0, Promise, Date, Math, JSON, Intl, Object, Array, String, Number, isFinite,
    Capacitor: { getPlatform: () => "ios" },
    confirm: () => true,
    localStorage: { getItem: k => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); }, removeItem: k => { delete store[k]; } },
    document: { getElementById: el, visibilityState: "visible", readyState: "complete", addEventListener(){} },
    YK_WATCH_CLOUD: { getSession: () => ({ access_token: "x", user_id: A, email: "a@x" }), rpc, errText: e => "ERR " + (e && e.message) },
    saves: 0, renders: 0,
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext("var db = { events: [] }; function save(){ saves++; } function renderAll(){ renders++; }", ctx);
  ctx.db.events = events || [];
  vm.runInContext(fs.readFileSync(path.join(WWW, "app-sync.js"), "utf8"), ctx, { filename: "app-sync.js" });
  return { name, ctx, els, el, store, S: () => ctx.YK_APP_SYNC, events: () => ctx.db.events, appSave: () => vm.runInContext("save()", ctx) };
}
const kst = s => Date.parse(s + "+09:00");

(async () => {
  // 서버 준비: 회원 A, A의 AI가 바로 기록한 줄 3개(09:00 퍼킨, 09:40 상태 on, 07:03 깸)
  psql(`delete from auth.users where id = '${A}'; insert into auth.users(id,email) values ('${A}','a@x');
        select set_config('diary.auto','on',false);
        insert into public.diary_events(user_id,kind,occurred_at,source_tz,payload,source) values
          ('${A}','med','2027-01-01 09:00+09','Asia/Seoul','{"drug":"퍼킨","dose_mg":150}','agent_auto'),
          ('${A}','state','2027-01-01 09:40+09','Asia/Seoul','{"state":"on","output":70}','agent_auto'),
          ('${A}','life','2027-01-01 07:03+09','Asia/Seoul','{"kind":"sleep","phase":"end"}','agent_auto');`);

  // 아이폰: 지난 기록 5개
  const phone = makeDevice("phone", [
    { id: "p1", type: "med", drug: "퍼킨", dose: 150, ts: kst("2027-01-01T09:03"), memo: "" },        // AI 09:00과 겹침
    { id: "p2", type: "med", drug: "미라펙스", dose: 0.75, ts: kst("2027-01-01T12:00"), memo: "" },
    { id: "p3", type: "state", state: "on", output: 80, ts: kst("2027-01-01T10:30"), memo: "좋음", symptoms: [] },
    { id: "p4", type: "tempnote", ts: kst("2027-01-01T11:00"), memo: "비밀 메모" },                     // 안 보냄
    { id: "p5", type: "life", kind: "exercise", phase: "end", exType: "기타", exTypeCustom: "수영", durationMin: 30, ts: kst("2027-01-01T13:00"), memo: "" },
  ]);
  await sleep(20);
  ok("card hidden content before on shows choices", /apsKeep/.test(phone.el("appSyncCard").innerHTML) && /apsBackfill/.test(phone.el("appSyncCard").innerHTML));
  ok("save hooked", phone.ctx.save.__ykAppSync === true);

  // 켜기(겹치면 하나만 + 지난 기록도)
  phone.el("apsOn").onclick(); await sleep(50);
  for(let i = 0; i < 40 && !phone.S().isOn(); i++) await sleep(25);
  await phone.S().sync(true);
  const rows1 = JSON.parse(psql(`select coalesce(jsonb_agg(jsonb_build_object('src',source,'lid',legacy_id,'p',payload) order by occurred_at),'[]') from public.diary_events where user_id='${A}'`));
  const app1 = rows1.filter(r => r.src === "app_sync");
  ok("phone uploaded 3 (p2,p3,p5), p1 matched to AI", app1.map(r => r.lid).sort().join(",") === "p2,p3,p5", JSON.stringify(app1));
  ok("memo not sent", !JSON.stringify(rows1).includes("좋음") && !JSON.stringify(rows1).includes("비밀"));
  ok("custom exercise name not sent", !JSON.stringify(rows1).includes("수영") && app1.find(r => r.lid === "p5").p.kind === "exercise");
  ok("link for p1", psql(`select count(*) from public.diary_app_sync_links where user_id='${A}' and legacy_id='p1'`) === "1");
  const pEv = phone.events();
  ok("phone pulled AI state + sleep, not AI 퍼킨", pEv.filter(e => e.cloudId).length === 2 && !pEv.some(e => e.cloudId && e.type === "med"), JSON.stringify(pEv.filter(e => e.cloudId).map(e => e.type)));
  ok("phone keeps 5 own + 2 mirrors", pEv.length === 7);

  // 아이패드: 빈 기기, 켜기(지난 기록 없음)
  const pad = makeDevice("pad", []);
  await sleep(20);
  pad.el("apsBackfill").checked = false; pad.el("apsBackfill").onchange(); pad.el("apsOn").onclick();
  for(let i = 0; i < 40 && !pad.S().isOn(); i++) await sleep(25);
  await pad.S().sync(true);
  const dEv = pad.events();
  ok("pad got phone records p2,p3,p5 with same ids", ["p2", "p3", "p5"].every(id => dEv.some(e => e.id === id)));
  ok("pad got AI 퍼킨 (the one phone matched) once", dEv.filter(e => e.type === "med" && e.drug === "퍼킨").length === 1);
  ok("pad total 6 (3 app + 3 AI)", dEv.length === 6, String(dEv.length));
  ok("pad mirrors not re-uploaded", psql(`select count(*) from public.diary_events where user_id='${A}' and source='app_sync'`) === "3");

  // 아이폰에서 고치기(p2 용량) → 20초 기다리지 않고 바로 맞추기 → 아이패드에 반영
  phone.events().find(e => e.id === "p2").dose = 1.5; phone.appSave();
  await phone.S().sync(false);
  ok("server p2 updated", psql(`select payload->>'dose_mg' from public.diary_events where user_id='${A}' and legacy_id='p2'`) === "1.5");
  await pad.S().sync(false);
  ok("pad p2 updated from server", pad.events().find(e => e.id === "p2").dose === 1.5);

  // 아이패드에서 새로 누르기 → 아이폰에 보임
  pad.events().push({ id: "d1", type: "life", kind: "meal", mealType: "점심", ts: kst("2027-01-01T12:30"), memo: "" }); pad.appSave();
  await pad.S().sync(false); await phone.S().sync(false);
  ok("phone sees pad meal d1", phone.events().some(e => e.id === "d1" && e.mealType === "점심"));

  // 아이폰에서 p3 지우기 → 서버에서 지워짐 → 아이패드에서도 사라짐
  phone.ctx.db.events = phone.events().filter(e => e.id !== "p3"); phone.appSave();
  await phone.S().sync(false);
  ok("server p3 deleted", psql(`select count(*) from public.diary_events where user_id='${A}' and legacy_id='p3'`) === "0");
  await pad.S().sync(false);
  ok("pad p3 removed", !pad.events().some(e => e.id === "p3"));

  // 아이패드가 다시 p3를 가진 채 올려도 되살아나지 않음(지운 id)
  ok("p3 tombstoned", psql(`select count(*) from public.diary_app_sync_tombstones where user_id='${A}' and legacy_id='p3'`) === "1");

  // AI가 09:40 상태를 취소(서버에서 지움) → 두 기기에서 사라짐
  psql(`delete from public.diary_events where user_id='${A}' and source='agent_auto' and kind='state'`);
  await phone.S().sync(false); await pad.S().sync(false);
  ok("AI-cancelled state removed on both", !phone.events().some(e => e.cloudId && e.type === "state") && !pad.events().some(e => e.cloudId && e.type === "state"));

  // 아이폰에서 AI 수면 기록을 지워도 서버에 남아 있으니 다시 내려옴(2027-01-01 고침)
  phone.ctx.db.events = phone.events().filter(e => !(e.cloudId && e.type === "life")); phone.appSave();
  await phone.S().sync(false);
  ok("deleted mirror comes back from server", phone.events().filter(e => e.cloudId && e.type === "life").length === 1);
  ok("AI sleep still on server", psql(`select count(*) from public.diary_events where user_id='${A}' and source='agent_auto' and kind='life'`) === "1");

  // 백업 불러오기처럼 기기 기록이 통째로 바뀌어도 서버 기록이 다시 내려옴(형 아이폰에서 생긴 문제)
  const keepOwn = phone.events().filter(e => !e.cloudId);
  phone.ctx.db = { events: keepOwn.slice() }; vm.runInContext("db = this.db", phone.ctx);
  await phone.S().sync(false);
  ok("after db replaced, AI rows come back", phone.events().filter(e => e.cloudId && e.type === "life").length === 1);
  ok("card shows counts", /서버에서 받은 것 \d+개/.test(phone.el("appSyncCard").innerHTML));

  // 비서 명령 카드와 버튼 id가 겹치지 않음
  const assistIds = (fs.readFileSync(path.join(WWW, "assist.js"), "utf8").match(/id=\\?"(as[A-Za-z]+)/g) || []).map(x => x.replace(/.*"/, ""));
  const mine = (fs.readFileSync(path.join(WWW, "app-sync.js"), "utf8").match(/id=\\?"(aps[A-Za-z]+)/g) || []).map(x => x.replace(/.*"/, ""));
  ok("no id clash with assist card", mine.length >= 5 && !mine.some(x => assistIds.includes(x)), mine.join(","));

  // AI가 p1과 겹쳤던 퍼킨을 취소하면 p1이 앱 기록으로 올라감
  psql(`delete from public.diary_events where user_id='${A}' and source='agent_auto' and kind='med'`);
  await phone.S().sync(false);
  ok("p1 uploaded after AI row removed", psql(`select count(*) from public.diary_events where user_id='${A}' and legacy_id='p1' and source='app_sync'`) === "1");

  // 같은 것을 또 맞춰도 서버 줄 수 그대로
  const before = psql(`select count(*) from public.diary_events where user_id='${A}'`);
  await phone.S().sync(false); await pad.S().sync(false); await phone.S().sync(false);
  ok("idempotent", psql(`select count(*) from public.diary_events where user_id='${A}'`) === before, before);
  ok("no duplicate ids on devices", [phone, pad].every(dev => { const ids = dev.events().map(e => e.id); return ids.length === new Set(ids).size; }));

  // 끄고 올린 앱 기록 지우기 → app_sync 줄만 지워짐, 기기 기록 그대로
  const padCount = pad.events().length;
  phone.el("apsOffDelete").onclick();
  for(let i = 0; i < 40 && phone.S().isOn(); i++) await sleep(25);
  await sleep(50);
  ok("off+delete removes app rows", psql(`select count(*) from public.diary_events where user_id='${A}' and source='app_sync'`) === "0");
  ok("AI rows kept", psql(`select count(*) from public.diary_events where user_id='${A}' and source='agent_auto'`) === "1");
  ok("phone records kept", phone.events().some(e => e.id === "p2"));
  const r = await pad.S().sync(false);
  ok("pad stops syncing after off elsewhere", r === null && !pad.S().isOn() && pad.events().length === padCount);

  // 안드로이드에서는 아무것도 안 함
  const ctxA = { window: null, Capacitor: { getPlatform: () => "android" }, document: { addEventListener(){} } }; ctxA.window = ctxA; vm.createContext(ctxA);
  vm.runInContext(fs.readFileSync(path.join(WWW, "app-sync.js"), "utf8"), ctxA);
  ok("android no-op", !ctxA.YK_APP_SYNC);

  psql(`delete from auth.users where id = '${A}'`);
  res.forEach(r => console.log(r.join("  ")));
  const bad = res.filter(r => r[0] === "FAIL").length;
  console.log(bad ? `FAILED ${bad}/${res.length}` : `ALL PASS ${res.length}`);
  process.exit(bad ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
