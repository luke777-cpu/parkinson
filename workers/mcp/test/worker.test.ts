// Worker 계약 시험: 실제 Supabase 대신 가짜 Data API(fetch 대체)와 로컬 JWKS를 쓴다.
import { beforeAll, describe, expect, it } from "vitest";
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair, type JWTVerifyGetKey } from "jose";
import { handle, type Env } from "../src/index.js";

const env: Env = { SUPABASE_URL: "https://staging.example.test", SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test", ALLOWED_ORIGINS: "https://luke777-cpu.github.io" };
const AGENT = "11111111-1111-4111-8111-111111111111";
const OWNER = "22222222-2222-4222-8222-222222222222";
let jwks: JWTVerifyGetKey;
let priv: CryptoKey;
let otherPriv: CryptoKey;

beforeAll(async () => {
  const kp = await generateKeyPair("ES256", { extractable: true });
  priv = kp.privateKey;
  const pub = { ...(await exportJWK(kp.publicKey)), kid: "k1", alg: "ES256" };
  jwks = createLocalJWKSet({ keys: [pub] });
  otherPriv = (await generateKeyPair("ES256")).privateKey;
});

async function token(o: { sub?: string; iss?: string; aud?: string; role?: string; exp?: number; key?: CryptoKey } = {}) {
  return new SignJWT({ role: o.role ?? "authenticated" })
    .setProtectedHeader({ alg: "ES256", kid: "k1" })
    .setSubject(o.sub ?? AGENT).setIssuer(o.iss ?? `${env.SUPABASE_URL}/auth/v1`).setAudience(o.aud ?? "authenticated")
    .setIssuedAt().setExpirationTime(o.exp ?? Math.floor(Date.now() / 1000) + 600)
    .sign(o.key ?? priv);
}

interface Call { path: string; body: unknown }
function fakeSupabase(opts: { scopes?: string[]; link?: boolean; pendingConflict?: boolean; events?: unknown[]; status429?: number; auto?: boolean | string; noAgentFn?: boolean; noPrincipal?: boolean; watch?: unknown[] } = {}) {
  const calls: Call[] = [];
  let left429 = opts.status429 ?? 0;
  const pending = new Map<string, { id: string; hash: string }>();
  const f = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const u = new URL(String(input));
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ path: u.pathname + u.search, body });
    expect(new Headers(init?.headers).get("authorization")).toMatch(/^Bearer /);
    expect(new Headers(init?.headers).get("apikey")).toBe(env.SUPABASE_PUBLISHABLE_KEY);
    if (left429-- > 0) return new Response("{}", { status: 429, headers: { "retry-after": "0" } });
    if (u.pathname.endsWith("/rpc/my_principal")) {
      if (opts.noPrincipal) return Response.json({ code: "PGRST202", message: "Could not find the function" }, { status: 404 });
      return Response.json(opts.link === false ? [] : [{ kind: "client", owner_id: OWNER, scopes: opts.scopes ?? ["read", "request_write"], expires_at: "2099-01-01T00:00:00Z", label: "Claude", auto_write: false }]);
    }
    if (u.pathname.endsWith("/rpc/my_agent_link")) {
      return Response.json(opts.link === false ? [] : [{ owner_id: OWNER, scopes: ["read", "request_write"], expires_at: "2099-01-01T00:00:00Z" }]);
    }
    const isAgentFn = u.pathname.endsWith("/rpc/create_agent_event");
    if (isAgentFn && opts.noAgentFn) return Response.json({ code: "PGRST202", message: "Could not find the function" }, { status: 404 });
    if (u.pathname.endsWith("/rpc/create_pending_event") || isAgentFn) {
      const key = body.p_request_id; const hash = JSON.stringify([body.p_kind, body.p_occurred_at, body.p_payload]);
      const prev = pending.get(key);
      if (prev && prev.hash !== hash) return Response.json({ code: "PT409", message: "CONFLICT: request_id already used with different content" }, { status: 409 });
      if (!prev) pending.set(key, { id: crypto.randomUUID(), hash });
      const auto = isAgentFn && opts.auto === true;
      return Response.json([{ pending_id: pending.get(key)!.id, status: auto ? "approved" : "pending", expires_at: "2026-11-25T00:00:00Z", created: !prev,
        ...(isAgentFn ? { event_id: auto ? "11111111-1111-4111-8111-111111111111" : null, auto, auto_reason: auto ? null : (typeof opts.auto === "string" ? opts.auto : "AUTO_OFF") } : {}) }]);
    }
    if (u.pathname.endsWith("/rpc/get_watch_buckets")) return Response.json(opts.watch ?? []);
    if (u.pathname.endsWith("/diary_events")) return Response.json((opts.events ?? []).map((e) => ({ ...(e as object), state: (e as { payload?: { state?: string } }).payload?.state ?? null })));
    return new Response("{}", { status: 404 });
  }) as typeof fetch;
  return { f, calls };
}

const rpc = (method: string, params: unknown = {}, id = 1) => ({ jsonrpc: "2.0", id, method, params });
async function post(body: unknown, o: { tok?: string | null; headers?: Record<string, string>; fake?: ReturnType<typeof fakeSupabase>; now?: number } = {}) {
  const fake = o.fake ?? fakeSupabase();
  const tok = o.tok === undefined ? await token() : o.tok;
  const headers: Record<string, string> = { "content-type": "application/json", accept: "application/json, text/event-stream", ...o.headers };
  if (tok) headers.authorization = `Bearer ${tok}`;
  const res = await handle(new Request("https://w.example.test/mcp", { method: "POST", headers, body: typeof body === "string" ? body : JSON.stringify(body) }), env, { fetchImpl: fake.f, jwks, now: o.now === undefined ? undefined : () => o.now! });
  const text = await res.text();
  return { res, json: text ? JSON.parse(text) : null, fake };
}
const toolCall = (name: string, args: unknown) => rpc("tools/call", { name, arguments: args });
const parseResult = (j: { result: { content: { text: string }[]; isError?: boolean } }) => ({ isError: !!j.result.isError, data: JSON.parse(j.result.content[0].text) });

describe("HTTP 계층", () => {
  it("/healthz는 설정·계정을 노출하지 않는다", async () => {
    const r = await handle(new Request("https://w/healthz"), env);
    expect(await r.text()).toBe('{"ok":true}');
  });
  it("GET/DELETE /mcp는 405 (무상태)", async () => {
    for (const method of ["GET", "DELETE"]) {
      const r = await handle(new Request("https://w/mcp", { method }), env, { jwks });
      expect(r.status).toBe(405);
      expect(r.headers.get("allow")).toBe("POST");
    }
  });
  it("허용되지 않은 Origin은 403, 허용 Origin은 통과", async () => {
    expect((await post(rpc("tools/list"), { headers: { origin: "https://evil.example" } })).res.status).toBe(403);
    expect((await post(rpc("tools/list"), { headers: { origin: "https://luke777-cpu.github.io" } })).res.status).toBe(200);
  });
  it("미지원 MCP-Protocol-Version은 400", async () => {
    expect((await post(rpc("tools/list"), { headers: { "mcp-protocol-version": "1999-01-01" } })).res.status).toBe(400);
  });
  it("본문 16 KiB 초과는 413", async () => {
    const big = JSON.stringify(rpc("tools/list", { pad: "x".repeat(17 * 1024) }));
    expect((await post(big)).res.status).toBe(413);
  });
});

describe("인증·연결", () => {
  it("토큰 없음/형식 오류/다른 키 서명/발급자 불일치/대상 불일치/만료/anon 역할은 401", async () => {
    const now = Math.floor(Date.now() / 1000);
    const bad = [null, "garbage", await token({ key: otherPriv }), await token({ iss: "https://other.supabase.co/auth/v1" }),
      await token({ aud: "other" }), await token({ exp: now - 60 }), await token({ role: "anon" }), await token({ sub: "not-a-uuid" })];
    for (const tok of bad) {
      const { res, fake } = await post(rpc("tools/list"), { tok });
      expect(res.status).toBe(401);
      expect(res.headers.get("www-authenticate")).toMatch(/Bearer/);
      expect(fake.calls).toHaveLength(0); // Data API 호출 전 차단
    }
  });
  it("연결 없는(폐기·만료) 계정은 403", async () => {
    const { res } = await post(rpc("tools/list"), { fake: fakeSupabase({ link: false }) });
    expect(res.status).toBe(403);
  });
});

describe("MCP 프로토콜", () => {
  it("initialize → 서버 정보와 도구 기능", async () => {
    const { res, json } = await post(rpc("initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "t", version: "0" } }));
    expect(res.status).toBe(200);
    expect(json.result.serverInfo.name).toBe("yakhyo-diary");
    expect(json.result.capabilities.tools).toBeDefined();
    expect(res.headers.get("mcp-session-id")).toBeNull();
  });
  it("tools/list → 7개 도구, 수정·삭제 도구 없음", async () => {
    const { json } = await post(rpc("tools/list"));
    const names = json.result.tools.map((t: { name: string }) => t.name).sort();
    expect(names).toEqual(["add_life_event", "add_medication", "add_state", "get_checkin_schedule", "get_daily_log", "get_watch_summary", "get_weekly_summary"]);
    const plan = json.result.tools.find((t: { name: string }) => t.name === "get_checkin_schedule");
    expect(plan.annotations.readOnlyHint).toBe(true);
    const med = json.result.tools.find((t: { name: string }) => t.name === "add_medication");
    expect(med.inputSchema.additionalProperties).toBe(false);
  });
});

describe("추가 요청 도구", () => {
  const base = { request_id: "req-test-0001", occurred_at: "2026-11-20T07:00:00+09:00" };
  it("add_medication → pending, user_id/owner는 보내지 않음", async () => {
    const { json, fake } = await post(toolCall("add_medication", { ...base, drug: "가상약", dose_mg: 100 }));
    const r = parseResult(json);
    expect(r.isError).toBe(false);
    expect(r.data.status).toBe("pending");
    const call = fake.calls.find((c) => c.path.includes("create_agent_event"))!;
    expect(call.body).toEqual({ p_request_id: "req-test-0001", p_kind: "med", p_occurred_at: base.occurred_at, p_source_tz: "Asia/Seoul", p_payload: { drug: "가상약", dose_mg: 100 } });
  });
  it("용량을 모르면 비워 둔다(추정해 채우지 않음)", async () => {
    const { fake } = await post(toolCall("add_medication", { ...base, drug: "가상약" }));
    expect((fake.calls.find((c) => c.path.includes("create_agent_event"))!.body as { p_payload: unknown }).p_payload).toEqual({ drug: "가상약" });
  });
  it("자유 메모·user_id 같은 허용 외 필드는 거부", async () => {
    for (const extra of [{ memo: "자유 텍스트" }, { user_id: "x" }, { owner_id: "x" }]) {
      const { json, fake } = await post(toolCall("add_state", { ...base, state: "on", ...extra }));
      expect(json.result?.isError ?? !!json.error).toBe(true);
      expect(fake.calls.some((c) => /create_(pending|agent)_event/.test(c.path))).toBe(false);
    }
  });
  it("오프셋 없는 시각·잘못된 상태·범위 밖 출력은 거부", async () => {
    for (const args of [{ ...base, occurred_at: "2026-11-20T07:00:00", state: "on" }, { ...base, state: "maybe" }, { ...base, state: "on", output: 150 }]) {
      const { json } = await post(toolCall("add_state", args));
      expect(json.result?.isError ?? !!json.error).toBe(true);
    }
  });
  it("같은 키·같은 내용 재전송은 같은 pending_id, 다른 내용은 CONFLICT", async () => {
    const fake = fakeSupabase();
    const a = parseResult((await post(toolCall("add_life_event", { ...base, kind: "meal", meal_type: "점심" }), { fake })).json);
    const b = parseResult((await post(toolCall("add_life_event", { ...base, kind: "meal", meal_type: "점심" }), { fake })).json);
    const c = parseResult((await post(toolCall("add_life_event", { ...base, kind: "meal", meal_type: "저녁" }), { fake })).json);
    expect(b.data.pending_id).toBe(a.data.pending_id);
    expect(a.data.message).toMatch(/승인 대기/);
    expect(b.data.created).toBe(false);
    expect(c.isError).toBe(true);
    expect(c.data.error.code).toBe("CONFLICT");
  });
  it("이미 승인된 요청 재전송은 상태에 맞는 안내", async () => {
    const fake = fakeSupabase();
    const orig = fake.f;
    const f = (async (u: RequestInfo | URL, init?: RequestInit) => /create_(pending|agent)_event/.test(String(u))
      ? Response.json([{ pending_id: "p1", status: "approved", expires_at: "x", created: false, auto: false }]) : orig(u, init)) as typeof fetch;
    const r = parseResult((await post(toolCall("add_medication", { ...base, drug: "가상약" }), { fake: { f, calls: [] } })).json);
    expect(r.data.status).toBe("approved");
    expect(r.data.message).toMatch(/이미 사용자가 승인/);
    expect(r.data.message).not.toMatch(/승인 대기/);
  });
  it("바로 기록 켜짐: recorded + 취소 안내, 재시도는 '이미 바로 기록'", async () => {
    const fake = fakeSupabase({ auto: true });
    const a = parseResult((await post(toolCall("add_medication", { ...base, drug: "가상약" }), { fake })).json);
    expect(a.data.status).toBe("recorded");
    expect(a.data.event_id).toBeTruthy();
    expect(a.data.message).toMatch(/바로 기록했습니다/);
    expect(a.data.message).toMatch(/24시간/);
    expect(a.data.expires_at).toBeUndefined();
    const b = parseResult((await post(toolCall("add_medication", { ...base, drug: "가상약" }), { fake })).json);
    expect(b.data.message).toMatch(/이미 바로 기록된/);
    expect(fake.calls.some((c) => c.path.endsWith("/rpc/create_agent_event"))).toBe(true);
  });
  it("바로 기록 켜졌지만 한도 걸림: 이유를 붙여 승인 대기", async () => {
    const r = parseResult((await post(toolCall("add_medication", { ...base, drug: "가상약" }), { fake: fakeSupabase({ auto: "NEAR_DUPLICATE" }) })).json);
    expect(r.data.status).toBe("pending");
    expect(r.data.auto_reason).toBe("NEAR_DUPLICATE");
    expect(r.data.message).toMatch(/가까운 시각에 비슷한 기록/);
  });
  it("바로 기록 꺼짐: 이유 없이 일반 승인 대기 문구", async () => {
    const r = parseResult((await post(toolCall("add_medication", { ...base, drug: "가상약" }), { fake: fakeSupabase() })).json);
    expect(r.data.auto_reason).toBeUndefined();
    expect(r.data.message).toMatch(/^승인 대기 중/);
  });
  it("DB에 my_principal이 없으면 my_agent_link로 연결 확인", async () => {
    const fake = fakeSupabase({ noPrincipal: true });
    const r = await post(toolCall("get_daily_log", { date: "2026-11-21" }), { fake });
    expect(r.res.status).toBe(200);
    expect(fake.calls.map((c) => c.path.split("/").pop())).toEqual(expect.arrayContaining(["my_principal", "my_agent_link"]));
  });
  it("DB에 새 함수가 없으면 기존 승인 대기 함수로", async () => {
    const fake = fakeSupabase({ noAgentFn: true });
    const r = parseResult((await post(toolCall("add_medication", { ...base, drug: "가상약" }), { fake })).json);
    expect(r.data.status).toBe("pending");
    expect(fake.calls.map((c) => c.path.split("/").pop())).toEqual(expect.arrayContaining(["create_agent_event", "create_pending_event"]));
  });
  it("429는 Retry-After를 따라 제한적으로 재시도", async () => {
    const fake = fakeSupabase({ status429: 1 });
    const r = await post(toolCall("add_medication", { ...base, drug: "가상약" }), { fake });
    expect(r.res.status).toBe(200);
  });
});

describe("조회 도구", () => {
  it("get_daily_log: 서울 자정 범위·순서·커서", async () => {
    const events = Array.from({ length: 3 }, (_, i) => ({ id: `00000000-0000-4000-8000-00000000000${i}`, kind: "state", occurred_at: `2026-11-19T2${i}:00:00+00:00`, payload: { state: "on" }, source: "browser_upload" }));
    const { json, fake } = await post(toolCall("get_daily_log", { date: "2026-11-20", page_size: 2 }), { fake: fakeSupabase({ events }) });
    const r = parseResult(json);
    const q = decodeURIComponent(fake.calls.find((c) => c.path.includes("diary_events"))!.path);
    expect(q).toContain("occurred_at=gte.2026-11-19T15:00:00.000Z");
    expect(q).toContain("occurred_at=lt.2026-11-20T15:00:00.000Z");
    expect(q).toContain("order=occurred_at.asc,id.asc");
    expect(q).toContain("limit=3");
    expect(q).toContain(`user_id=eq.${OWNER}`);
    expect(r.data.count).toBe(2);
    expect(r.data.events[0].occurred_at).toBe("2026-11-20T05:00:00+09:00");
    expect(r.data.next_cursor).toBeTruthy();
    const next = await post(toolCall("get_daily_log", { date: "2026-11-20", cursor: r.data.next_cursor }), { fake: fakeSupabase({ events: [] }) });
    const q2 = decodeURIComponent(next.fake.calls.find((c) => c.path.includes("diary_events"))!.path);
    expect(q2).toContain("or=(occurred_at.gt.2026-11-19T21:00:00.000Z,and(occurred_at.eq.2026-11-19T21:00:00.000Z,id.gt.00000000-0000-4000-8000-000000000001))");
  });
  it("get_daily_log: page_size 상한 100, 잘못된 커서 거부", async () => {
    expect((await post(toolCall("get_daily_log", { date: "2026-11-20", page_size: 101 }))).json.result.isError).toBe(true);
    expect(parseResult((await post(toolCall("get_daily_log", { date: "2026-11-20", cursor: "abc" }))).json).data.error.code).toBe("INVALID_INPUT");
  });
  it("get_weekly_summary: 7일 창으로 집계", async () => {
    const events = [
      { id: "00000000-0000-4000-8000-000000000001", kind: "med", occurred_at: "2026-11-15T22:00:00Z", payload: { drug: "가상약" }, source: "x" },
      { id: "00000000-0000-4000-8000-000000000002", kind: "state", occurred_at: "2026-11-15T22:30:00Z", payload: { state: "off" }, source: "x" },
      { id: "00000000-0000-4000-8000-000000000003", kind: "state", occurred_at: "2026-11-15T23:00:00Z", payload: { state: "on" }, source: "x" },
      { id: "00000000-0000-4000-8000-000000000004", kind: "state", occurred_at: "2026-11-16T00:00:00Z", payload: { state: "off" }, source: "x" },
    ];
    const { json, fake } = await post(toolCall("get_weekly_summary", { start_date: "2026-11-16" }), { fake: fakeSupabase({ events }) });
    const r = parseResult(json);
    expect(r.data.dose_to_on.values_min).toEqual([60]);
    expect(r.data.on_duration.values_min).toEqual([60]);
    expect(r.data.window).toEqual({ start: "2026-11-16", end_exclusive: "2026-11-23", timezone: "Asia/Seoul" });
    const q = decodeURIComponent(fake.calls.find((c) => c.path.includes("diary_events"))!.path);
    expect(q).toContain("occurred_at=lt.2026-11-22T15:00:00.000Z");
    expect(q).toContain("limit=1001");
    expect(r.data.data.truncated).toBe(false);
  });
  it("get_weekly_summary: 조회 상한 초과는 truncated로 명시", async () => {
    const events = Array.from({ length: 1001 }, (_, i) => ({ id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`, kind: "state", occurred_at: new Date(Date.parse("2026-11-16T00:00:00Z") + i * 60000).toISOString(), payload: { state: "on" }, source: "x" }));
    const r = parseResult((await post(toolCall("get_weekly_summary", { start_date: "2026-11-16" }), { fake: fakeSupabase({ events }) })).json);
    expect(r.data.data.truncated).toBe(true);
    expect(r.data.data.state_observations).toBe(1000);
    expect(r.data.notes.join(" ")).toMatch(/조회 상한/);
  });
});

describe("질문 일정 도구", () => {
  // 가상 기록: 전날(11/19) 서방 레보도파 세 번, 오늘(11/20) 아침 한 번 기록
  const ev = (i: number, iso: string, kind: string, payload: unknown) => ({ id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`, kind, occurred_at: iso, payload, source: "x" });
  const events = [
    ev(1, "2026-11-18T22:30:00Z", "med", { drug: "퍼킨 CR", dose_mg: 100 }), // 11/19 07:30 KST
    ev(2, "2026-11-19T03:15:00Z", "med", { drug: "퍼킨 CR", dose_mg: 100 }), // 11/19 12:15
    ev(3, "2026-11-19T08:00:00Z", "med", { drug: "퍼킨 CR", dose_mg: 100 }), // 11/19 17:00
    ev(4, "2026-11-19T22:40:00Z", "med", { drug: "퍼킨 CR", dose_mg: 100 }), // 11/20 07:40
    ev(5, "2026-11-19T22:41:00Z", "state", { state: "off", output: 20 }),
  ];
  const now = Date.parse("2026-11-20T08:00:00+09:00");

  it("본인 기록만, 전날~오늘 범위로 읽고 쓰기 호출은 없다", async () => {
    const { json, fake } = await post(toolCall("get_checkin_schedule", {}), { fake: fakeSupabase({ events }), now });
    const r = parseResult(json);
    expect(r.isError).toBe(false);
    const q = decodeURIComponent(fake.calls.find((c) => c.path.includes("diary_events"))!.path);
    expect(q).toContain(`user_id=eq.${OWNER}`);
    expect(q).toContain("occurred_at=gte.2026-11-18T15:00:00.000Z");
    expect(q).toContain("occurred_at=lt.2026-11-20T15:00:00.000Z");
    expect(fake.calls.some((c) => /create_|rpc\/(?!my_principal|my_agent_link)/.test(c.path))).toBe(false);
    expect(r.data.date).toBe("2026-11-20");
    expect(r.data.checkins.length).toBeGreaterThan(0);
    expect(r.data.checkins.length).toBeLessThanOrEqual(6);
    for (const c of r.data.checkins) {
      expect(c.at).toMatch(/^2026-11-20T(0[6-9]|1\d|2[01]):\d{2}:00\+09:00$/);
      expect(c.question).toMatch(/0점부터 100점/);
    }
    expect(r.data.checkins[0].about_dose.taken_at).toBe("2026-11-20T07:40:00+09:00");
    expect(r.data.checkins[0].about_dose.basis).toBe("recorded");
    expect(r.data.checkins.some((c: { about_dose: { basis: string } }) => c.about_dose.basis === "expected")).toBe(true);
    expect(r.data.next.status).toBe("upcoming");
    // 예상 점수(곡선 값)는 내보내지 않는다
    expect(JSON.stringify(r.data)).not.toMatch(/"(val|value|score|predicted|curve|led)"/);
  });
  it("read 권한이 없는 연결은 거부", async () => {
    const r = parseResult((await post(toolCall("get_checkin_schedule", {}), { fake: fakeSupabase({ events, scopes: ["request_write"] }), now })).json);
    expect(r.isError).toBe(true);
    expect(r.data.error.code).toBe("FORBIDDEN");
  });
  it("모레 이후 날짜는 거부, 기록이 없으면 빈 일정과 안내", async () => {
    expect(parseResult((await post(toolCall("get_checkin_schedule", { date: "2026-11-22" }), { now })).json).data.error.code).toBe("INVALID_INPUT");
    const r = parseResult((await post(toolCall("get_checkin_schedule", { date: "2026-11-21" }), { fake: fakeSupabase({ events: [] }), now })).json);
    expect(r.data.checkins).toEqual([]);
    expect(r.data.next).toBeNull();
    expect(r.data.notes.join(" ")).toMatch(/만들지 못했습니다/);
  });
});

describe("시계 요약 도구", () => {
  it("get_watch_summary: 서울 하루 범위로 RPC 호출, 칸·날짜별 요약", async () => {
    const watch = [
      { bucket_at: "2026-12-24T22:00:00+00:00", src: "acc", minutes: 5, act: 0.05, trem: 10, trem_max: 20, trem_amp: 0.01, dysk: null, unk: null },
      { bucket_at: "2026-12-24T22:05:00+00:00", src: "acc", minutes: 3, act: 0.02, trem: 50, trem_max: 80, trem_amp: 0.03, dysk: null, unk: null },
    ];
    const { json, fake } = await post(toolCall("get_watch_summary", { date: "2026-12-25" }), { fake: fakeSupabase({ watch }) });
    const r = parseResult(json);
    const call = fake.calls.find((c) => c.path.includes("get_watch_buckets"))!;
    expect(call.body).toEqual({ p_from: "2026-12-24T15:00:00.000Z", p_to: "2026-12-25T15:00:00.000Z", p_bucket_min: 5 });
    expect(r.isError).toBe(false);
    expect(r.data.bucket_min).toBe(5);
    expect(r.data.buckets[0]).toEqual({ at: "2026-12-25T07:00:00+09:00", src: "acc", min: 5, act: 0.05, trem: 10, trem_max: 20, trem_amp: 0.01 });
    expect(r.data.daily).toEqual([{ date: "2026-12-25", worn_min: 8, sources: ["acc"], trem_mean: 25 }]);
  });
  it("get_watch_summary: 여러 날 기본 30분 칸, 1분 칸은 하루만, read 권한 필요", async () => {
    const { fake } = await post(toolCall("get_watch_summary", { date: "2026-12-20", days: 7 }), { fake: fakeSupabase({ watch: [] }) });
    expect((fake.calls.find((c) => c.path.includes("get_watch_buckets"))!.body as { p_bucket_min: number }).p_bucket_min).toBe(30);
    expect(parseResult((await post(toolCall("get_watch_summary", { date: "2026-12-20", days: 2, bucket_min: 1 }))).json).data.error.code).toBe("INVALID_INPUT");
    expect(parseResult((await post(toolCall("get_watch_summary", { date: "2026-12-20", days: 7, bucket_min: 5 }))).json).data.error.code).toBe("INVALID_INPUT");
    expect((await post(toolCall("get_watch_summary", { date: "2026-12-20", bucket_min: 7 }))).json.result.isError).toBe(true);
    const r = parseResult((await post(toolCall("get_watch_summary", { date: "2026-12-20" }), { fake: fakeSupabase({ scopes: ["request_write"] }) })).json);
    expect(r.data.error.code).toBe("FORBIDDEN");
  });
  it("get_watch_summary: 자료 없으면 안내 메모", async () => {
    const r = parseResult((await post(toolCall("get_watch_summary", { date: "2026-12-20" }), { fake: fakeSupabase({ watch: [] }) })).json);
    expect(r.data.count).toBe(0);
    expect(r.data.notes.join(" ")).toContain("올리기를 켜지 않았거나");
  });
});
