/* 회원판 계정별 저장 칸 시험 (2026-12-18)
 * easteregg/members/의 실제 account-scope.js, index.html의 load/save, cloud-bridge.js 전문을
 * Node vm에서 실행한다. 저장소·세션·서버는 이 파일 안의 가짜로만 만든다(외부 연결 없음, 패키지 없음).
 * 실제 브라우저(DOM·화면) 시험은 아니다.
 * 실행: node tests/members-account-isolation.test.js
 */
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const assert = require('node:assert/strict'), { webcrypto } = require('node:crypto');
const DIR = path.join(__dirname, '..', 'easteregg', 'members');
const read = n => fs.readFileSync(path.join(DIR, n), 'utf8');
const html = read('index.html'), scopeJs = read('account-scope.js'), bridgeJs = read('cloud-bridge.js');
assert.ok(html.indexOf('<script src="account-scope.js"></script>') > 0 && html.indexOf('<script src="account-scope.js"></script>') < html.indexOf('<script src="shared-profile.js">'), 'account-scope.js must load first');
assert.ok(!/var P="members:"/.test(html), 'old shim removed');
function appFunctions(h){ const a = h.indexOf('function detectInitialLang(){'), b = h.indexOf('/* v0.9.21: 본체', a); assert.ok(a > 0 && b > a); return h.slice(a, b); }
const appJs = appFunctions(html);

/* 가짜 서버: synthetic.invalid 밖으로는 나가지 않는다. */
const MOCK = `(function(){
  const now=Date.now();
  const accounts={A:{uid:"uid-A",email:"a@example.invalid"},B:{uid:"uid-B",email:"b@example.invalid"}};
  const rows={A:[{id:"11111111-1111-4111-8111-111111111111",kind:"med",occurred_at:new Date(now-3600000).toISOString(),payload:{drug:"TEST-A",dose_mg:11},source:"agent_auto",legacy_id:null}],
              B:[{id:"22222222-2222-4222-8222-222222222222",kind:"med",occurred_at:new Date(now-1800000).toISOString(),payload:{drug:"TEST-B",dose_mg:22},source:"agent_request",legacy_id:null}]};
  let delay=null; const calls=[];
  function resp(v,status=200){return new Response(JSON.stringify(v),{status,headers:{"content-type":"application/json"}});}
  function token(a,exp){return {access_token:"tok-"+a,refresh_token:"ref-"+a+"-"+Math.random(),expires_at:Math.floor(Date.now()/1000)+(exp==null?3600:exp),user:{id:accounts[a].uid,email:accounts[a].email}};}
  window.YAKHYO_CLOUD_CONFIG={supabaseUrl:"https://synthetic.invalid",publishableKey:"sb_publishable_TEST_ONLY",stage:"test"};
  window.fetch=async function(url,init={}){
    const u=new URL(url);
    if(u.origin!=="https://synthetic.invalid") throw new Error("NETWORK_DISABLED_IN_TEST");
    const auth=(init.headers&&init.headers.authorization)||"", a=auth.replace("Bearer tok-","");
    const body=init.body?JSON.parse(init.body):{};
    calls.push({path:u.pathname,account:a});
    if(u.pathname==="/auth/v1/token"){
      if(u.searchParams.get("grant_type")==="refresh_token"){ if(window.Mock.refreshFails) return resp({message:"refresh failed"},400); const x=String(body.refresh_token).split("-")[1]; return resp(token(x)); }
      const x=Object.keys(accounts).find(k=>accounts[k].email===body.email);
      if(!x||body.password!=="pw") return resp({message:"Invalid login credentials"},400);
      return resp(token(x, window.Mock.nextExpiry)); }
    if(u.pathname==="/auth/v1/logout") return resp({});
    if(!accounts[a]) return resp({},401);
    if(u.pathname==="/rest/v1/diary_agent_links") return resp([]);
    if(u.pathname==="/rest/v1/diary_events"){
      const captured=JSON.parse(JSON.stringify(rows[a]));
      if(delay){const d=delay;delay=null;await d.promise;}
      return resp(captured); }
    if(u.pathname==="/rest/v1/rpc/import_diary_events") return resp((body.p_items||[]).map(x=>({legacy_id:x.legacy_id,result:"inserted"})));
    if(u.pathname==="/rest/v1/rpc/preview_import_diary_events") return resp((body.p_items||[]).map(x=>({legacy_id:x.legacy_id,result:"new"})));
    if(u.pathname.startsWith("/rest/v1/rpc/")) return resp([]);
    return resp({},404);
  };
  window.Mock={accounts,calls,refreshFails:false,nextExpiry:null,delayNext(){let r;const p=new Promise(x=>r=x);delay={promise:p};return r;}};
})();`;

function makeDevice(){ return { local: new Map() }; }
function makePage(device, tab){
  tab = tab || { session: new Map() };
  class Storage {
    constructor(map){ this.map = map; }
    getItem(k){ return this.map.has(String(k)) ? this.map.get(String(k)) : null; }
    setItem(k, v){ this.map.set(String(k), String(v)); }
    removeItem(k){ this.map.delete(String(k)); }
    key(i){ return [...this.map.keys()][i] ?? null; }
    clear(){ this.map.clear(); }
    get length(){ return this.map.size; }
  }
  const page = { reloaded: false, tab, events: {} };
  const local = new Storage(device.local), session = new Storage(tab.session);
  const document = { getElementById(){ return null; }, addEventListener(){}, readyState: 'loading', documentElement: { style: {} } };
  const location = { href: 'https://example.invalid/parkinson/easteregg/members/', hash: '', reload(){ page.reloaded = true; } };
  const c = vm.createContext({ Storage, localStorage: local, sessionStorage: session, document, location, history: { replaceState(){} },
    crypto: webcrypto, TextEncoder, TextDecoder, URL, URLSearchParams, Response, AbortController, Date, Intl, setTimeout, clearTimeout,
    console, navigator: { language: 'ko' }, atob, addEventListener: (t, f) => (page.events[t] ??= []).push(f), confirm: () => true });
  c.window = c; c.globalThis = c;
  page.c = c; page.local = local; page.run = e => vm.runInContext(e, c);
  vm.runInContext(scopeJs, c);
  vm.runInContext(MOCK, c);
  vm.runInContext('const KEY="yakhyo_log_v1"; function defaultQuestions(){return []}; function currentLang(){return "ko"}; function syncSharedProfile(){}; function toast(){}; function L(x){return x}; function renderAll(){};', c);
  vm.runInContext(appJs, c);
  vm.runInContext(bridgeJs, c);
  return page;
}
const reload = (p, d) => makePage(d, p.tab);
const newTab = d => makePage(d, { session: new Map() });
const json = (p, e) => JSON.parse(p.run('JSON.stringify(' + e + ')'));
const logs = p => json(p, 'db.events.map(e=>e.drug)');
const seed = (p, name) => p.run('db.events.push({id:"local-' + name + '",type:"med",ts:Date.now()-7200000,drug:"LOCAL-' + name + '",dose:1});save()');
const enable = p => p.run('localStorage.setItem(CloudBridge.ENABLED_KEY,"1")');
const login = (p, a) => p.run('CloudBridge.signIn("' + a.toLowerCase() + '@example.invalid","pw")');
const sync = p => p.run('CloudBridge.syncAgentRecords(true)');
const scopeOf = p => p.run('AccountScope.scope');
const K = (uid, k) => 'members:v2:account:' + uid + ':' + (k || 'yakhyo_log_v1');
const delay = ms => new Promise(r => setTimeout(r, ms));
const oldDb = drugs => JSON.stringify({ events: drugs.map((d, i) => ({ id: 'old-' + i, type: 'med', ts: Date.now() - 86400000 + i, drug: d, dose: 1 })), meds: [], settings: { theme: 'light' } });
/* 로그인하면 칸이 바뀌어 다시 열린다(같은 계정이면 그대로) */
async function signInAs(p, d, a){ enable(p); await login(p, a); return p.reloaded ? reload(p, d) : p; }

const results = [];
async function test(name, fn){
  try{ const r = await fn(); results.push({ name, pass: true }); console.log('  ✔', name, r ? JSON.stringify(r) : ''); }
  catch(e){ results.push({ name, pass: false }); console.log('  ✘ FAIL:', name, '\n', e.stack); process.exitCode = 1; }
}

(async () => {
  console.log('회원판 계정별 저장 칸');
  await test('A·B·손님 기록이 서로 섞이지 않고, A로 돌아오면 A 기록이 그대로', async () => {
    const d = makeDevice(); let p = makePage(d);
    p = await signInAs(p, d, 'A'); seed(p, 'A'); await sync(p); assert.deepEqual(logs(p), ['LOCAL-A', 'TEST-A']);
    p.run('CloudBridge.signOut({forget:true})'); assert.ok(p.reloaded); p = reload(p, d);
    assert.equal(scopeOf(p), 'guest'); assert.deepEqual(logs(p), []);
    p = await signInAs(p, d, 'B'); assert.deepEqual(logs(p), []); seed(p, 'B'); await sync(p); assert.deepEqual(logs(p), ['LOCAL-B', 'TEST-B']);
    const bk = json(p, 'JSON.parse(JSON.parse(localStorage.getItem(CloudBridge.IMPORT_BACKUP_KEY)).raw||"{\\"events\\":[]}").events.map(e=>e.drug)');
    assert.deepEqual(bk, ['LOCAL-B'], 'B의 가져오기 백업에 A 기록 없음');
    p = await signInAs(p, d, 'A'); assert.deepEqual(logs(p), ['LOCAL-A', 'TEST-A']);
    return { A: logs(p) };
  });
  await test('A의 늦은 서버 응답은 B로 바꾼 뒤 어디에도 들어가지 않음', async () => {
    const d = makeDevice(); let a = makePage(d); a = await signInAs(a, d, 'A');
    a.run('var release=Mock.delayNext(); var flight=CloudBridge.syncAgentRecords(true)'); await delay(20);
    await login(a, 'B'); assert.ok(a.reloaded); const b = reload(a, d);
    a.run('release()'); await a.run('flight'); await sync(b);
    assert.deepEqual(logs(b), ['TEST-B']); assert.equal(d.local.has(K('uid-A')), false);
    return { B: logs(b) };
  });
  await test('B의 올리기 후보·계획에 A 기록이 없음', async () => {
    const d = makeDevice(); let p = makePage(d); p = await signInAs(p, d, 'A'); seed(p, 'A');
    p.run('CloudBridge.makePlan("uid-A",[{legacy_id:"local-A"}])');
    p = await signInAs(p, d, 'B');
    const r = await p.run('CloudBridge.classifyLocal(db.events,0,Date.now()+1000)');
    assert.equal(r.candidates.length, 0);
    await assert.rejects(p.run('CloudBridge.runPlan("uid-A")'), /ACCOUNT_CHANGED/);
    return { BCandidates: 0 };
  });
  await test('[빈틈 2] 토큰 갱신 실패로 로그인이 풀려도 A 칸에 머물고, 그 사이 기록도 A에 남음', async () => {
    const d = makeDevice(); let p = makePage(d); p.run('Mock.nextExpiry=30'); p = await signInAs(p, d, 'A'); seed(p, 'A');
    p.run('Mock.refreshFails=true');
    await assert.rejects(p.run('CloudBridge.api("GET","/diary_events")'));
    assert.equal(p.run('AccountScope.session()'), null, '세션은 지워짐');
    assert.equal(p.reloaded, false, '다시 열지 않음'); assert.equal(scopeOf(p), 'account:uid-A');
    seed(p, 'OFFLINE'); p = reload(p, d); assert.equal(scopeOf(p), 'account:uid-A'); assert.deepEqual(logs(p), ['LOCAL-A', 'LOCAL-OFFLINE']);
    p.run('Mock.refreshFails=false; Mock.nextExpiry=null'); await login(p, 'A'); assert.equal(p.reloaded, false, '같은 계정 재로그인은 칸 그대로');
    assert.deepEqual(logs(p), ['LOCAL-A', 'LOCAL-OFFLINE']);
    return { A: logs(p) };
  });
  await test('[빈틈 2] 로그인 유지 끄고 앱을 닫았다 열어도 A 칸', async () => {
    const d = makeDevice(); let p = makePage(d); p.run('localStorage.setItem(CloudBridge.REMEMBER_KEY,"0")');
    p = await signInAs(p, d, 'A'); seed(p, 'A');
    const t = newTab(d); assert.equal(t.run('AccountScope.session()'), null); assert.equal(scopeOf(t), 'account:uid-A'); assert.deepEqual(logs(t), ['LOCAL-A']);
    return { reopened: logs(t) };
  });
  await test('클라우드 끄기는 A 칸 유지, 직접 로그아웃만 손님 칸', async () => {
    const d = makeDevice(); let p = makePage(d); p = await signInAs(p, d, 'A'); seed(p, 'A');
    p.run('localStorage.removeItem(CloudBridge.ENABLED_KEY); CloudBridge.signOut()'); assert.equal(p.reloaded, false);
    p = reload(p, d); assert.deepEqual(logs(p), ['LOCAL-A']);
    return { kept: logs(p) };
  });
  await test('[빈틈 1] 업데이트 때 로그인돼 있던 계정이 예전 기록을 이어받음(로그인 유지, 예전 칸은 그대로)', async () => {
    const d = makeDevice(); const old = oldDb(['OLD-1', 'OLD-2']);
    d.local.set('members:yakhyo_log_v1', old); d.local.set('members:yakhyo_cloud_enabled_v1', '1');
    d.local.set('members:yakhyo_cloud_session_v1', JSON.stringify({ access_token: 'tok-A', refresh_token: 'ref-A-x', expires_at: Math.floor(Date.now() / 1000) + 3600, user_id: 'uid-A', email: 'a@example.invalid' }));
    d.local.set('members:yakhyo_cloud_upload_v1:uid-A', '{"batches":[]}'); d.local.set('yakhyo_log_v1', 'LIVE-APP-SENTINEL');
    const p = makePage(d);
    assert.equal(scopeOf(p), 'account:uid-A'); assert.ok(p.run('AccountScope.session()'), '업데이트해도 로그인 유지');
    assert.deepEqual(logs(p), ['OLD-1', 'OLD-2']); assert.equal(d.local.get('members:yakhyo_log_v1'), old, '예전 칸 원문 그대로');
    assert.equal(d.local.get(K('uid-A', 'yakhyo_cloud_upload_v1:uid-A')), '{"batches":[]}');
    assert.equal(d.local.get('yakhyo_log_v1'), 'LIVE-APP-SENTINEL', '라이브 앱 키 안 건드림');
    assert.match(p.run('AccountScope.takeNotice()'), /2건/);
    p.run('CloudBridge.signOut({forget:true})'); const q = makePage(d); const g = await signInAs(q, d, 'B');
    assert.deepEqual(logs(g), [], 'B는 예전 기록을 받지 않음');
    return { A: logs(p) };
  });
  await test('[빈틈 1] 클라우드를 쓴 적 없는 기기: 예전 기록이 손님 칸으로, 첫 로그인 계정으로 옮겨짐', async () => {
    const d = makeDevice(); d.local.set('members:yakhyo_log_v1', oldDb(['LOCAL-ONLY']));
    let p = makePage(d); assert.equal(scopeOf(p), 'guest'); assert.deepEqual(logs(p), ['LOCAL-ONLY']); seed(p, 'GUEST');
    p = await signInAs(p, d, 'A'); assert.deepEqual(logs(p), ['LOCAL-ONLY', 'LOCAL-GUEST']);
    assert.match(p.run('AccountScope.takeNotice()'), /로그인 전/);
    return { A: logs(p) };
  });
  await test('[빈틈 1] 클라우드를 쓰다 로그인이 풀린 채 업데이트: 첫 로그인까지 예전처럼 쓰고 그 계정이 이어받음', async () => {
    const d = makeDevice(); d.local.set('members:yakhyo_log_v1', oldDb(['OLD-1'])); d.local.set('members:yakhyo_cloud_enabled_v1', '1');
    let p = makePage(d); assert.equal(p.run('AccountScope.legacyView'), true); assert.deepEqual(logs(p), ['OLD-1']);
    seed(p, 'WAIT'); p = await signInAs(p, d, 'A'); assert.deepEqual(logs(p), ['OLD-1', 'LOCAL-WAIT']);
    assert.equal(json(p, 'AccountScope.legacyState()').owner, 'account:uid-A');
    return { A: logs(p) };
  });
  await test('[빈틈 1] 여러 계정이 쓴 흔적이 있으면 자동으로 넣지 않고, 사용자가 확인해야 가져옴', async () => {
    const d = makeDevice(); const old = oldDb(['MIXED-1']);
    d.local.set('members:yakhyo_log_v1', old); d.local.set('members:yakhyo_cloud_enabled_v1', '1');
    d.local.set('members:yakhyo_cloud_upload_v1:uid-OTHER', '{"batches":[]}');
    let p = makePage(d); p = await signInAs(p, d, 'A');
    assert.deepEqual(logs(p), []); assert.equal(json(p, 'AccountScope.legacyState()').status, 'held');
    p.run('AccountScope.adoptLegacy()'); p = reload(p, d); assert.deepEqual(logs(p), ['MIXED-1']);
    assert.equal(d.local.has(K('uid-A', 'yakhyo_cloud_upload_v1:uid-OTHER')), false, '다른 계정 계획은 안 옮김');
    assert.equal(d.local.get('members:yakhyo_log_v1'), old);
    return { afterAdopt: logs(p) };
  });
  await test('손님 기록은 계정 칸이 비어 있을 때만 옮기고, 이미 기록 있는 계정에는 섞지 않음', async () => {
    const d = makeDevice(); let p = makePage(d); p = await signInAs(p, d, 'A'); seed(p, 'A');
    p.run('CloudBridge.signOut({forget:true})'); p = reload(p, d); seed(p, 'GUEST');
    p = await signInAs(p, d, 'A'); assert.deepEqual(logs(p), ['LOCAL-A']);
    p.run('CloudBridge.signOut({forget:true})'); p = reload(p, d); assert.deepEqual(logs(p), ['LOCAL-GUEST']);
    return { A: ['LOCAL-A'], guestKept: logs(p) };
  });
  await test('같은 기기 다른 탭에서 다른 계정으로 로그인하면 이전 탭은 저장 못 하고 다시 열림', async () => {
    const d = makeDevice(); let a = makePage(d); a = await signInAs(a, d, 'A'); seed(a, 'A');
    let b = newTab(d); b = await signInAs(b, d, 'B');
    assert.equal(a.run('AccountScope.valid()'), false); assert.ok(a.reloaded);
    a.run('db.events.push({id:"x",type:"med",ts:1,drug:"STALE"}); save()');
    assert.ok(!d.local.get(K('uid-B')) || !d.local.get(K('uid-B')).includes('STALE'));
    assert.ok(!d.local.get(K('uid-A')).includes('STALE'));
    return { staleBlocked: true };
  });
  await test('원문 백업: 다른 계정 것은 막고, 표시 없는 예전 백업은 허용(화면에서 확인)', async () => {
    const d = makeDevice(); let p = makePage(d); p = await signInAs(p, d, 'A'); seed(p, 'A');
    const bA = await p.run('CloudBridge.makeRawBackup()'); assert.equal(bA.account_scope, 'account:uid-A');
    p = await signInAs(p, d, 'B');
    let v = await p.run('CloudBridge.verifyRawBackup(' + JSON.stringify(JSON.stringify(bA)) + ')'); assert.equal(v.reason, 'OTHER_ACCOUNT_BACKUP');
    const untagged = Object.assign({}, bA); delete untagged.account_scope;
    v = await p.run('CloudBridge.verifyRawBackup(' + JSON.stringify(JSON.stringify(untagged)) + ')'); assert.equal(v.ok, true); assert.equal(v.untagged, true);
    return { crossBlocked: true, untaggedAllowed: true };
  });
  await test('다시 열 때 안내 문구가 다음 화면으로 넘어감', async () => {
    const d = makeDevice(); let p = makePage(d); enable(p); await login(p, 'A');
    assert.equal(JSON.parse(p.tab.session.get('yakhyo_cloud_pending_ui_v1')).msg, '로그인했어요');
    return {};
  });
  await test('외부 주소로는 요청하지 않음(가짜 서버 밖 호출 0건)', async () => {
    const d = makeDevice(); let p = makePage(d); p = await signInAs(p, d, 'A'); await sync(p);
    const calls = json(p, 'Mock.calls'); assert.ok(calls.length > 0);
    return { calls: calls.length };
  });
  const passed = results.filter(r => r.pass).length;
  console.log(`\n${passed}/${results.length} 통과`);
})();
