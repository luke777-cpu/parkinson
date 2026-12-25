// MCP 도구 정의. 추가 도구는 요청을 만든다: 기본은 승인 대기, 사용자가 이 AI에 "바로 기록"을 켜 두었고
// 한도 검사를 통과하면 서버가 즉시 확정한다(24시간 안 사용자 취소 가능).
// 수정·삭제·임의 SQL 도구는 제공하지 않는다.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import {
  AGENT_STATE_VALUES, BODY_SYMPTOMS, BOWEL_CONSISTENCY, EXERCISE_INTENSITY, EXERCISE_TYPES, LIFE_EXTRAS, LIFE_KINDS,
  LIFE_PHASES, MEAL_AMOUNTS, MEAL_TYPES, PAGE_SIZE_DEFAULT, PAGE_SIZE_MAX, SLEEP_QUALITY, SYMPTOM_VALUES, TREND_VALUES,
  WEEKLY_ROW_LIMIT, TIMEZONE,
} from "./schema.js";
import { DAY_MS, parseRfc3339, seoulDayStart, toSeoulIso } from "./time.js";
import { dataApi, DataApiError, type DataApiEnv } from "./supabase.js";
import { weeklySummary, type AnalysisEvent } from "./analysis.js";
import { MAX_QUESTIONS, MIN_SPACING_MIN, QUESTION_FOLLOW_UP, QUESTION_TEXT, QUIET_END_MIN, QUIET_START_MIN, planQuestions, type PlanMed, type PlanState } from "./checkin.js";

export interface ToolContext { env: DataApiEnv; token: string; ownerId: string; scopes: string[]; fetchImpl?: typeof fetch; now?: () => number }

const requestId = z.string().regex(/^[A-Za-z0-9_.:-]{8,100}$/)
  .describe("재시도 시 같은 값을 다시 보내는 요청 키(8~100자, 영숫자 _ . : -). 같은 키로 다른 내용을 보내면 CONFLICT");
const occurredAt = z.string()
  .refine((s) => parseRfc3339(s) !== null, "오프셋이 포함된 RFC 3339 시각이어야 합니다(예: 2026-11-20T07:00:00+09:00)")
  .refine((s) => { const t = parseRfc3339(s)!; return t <= Date.now() + 10 * 60_000 && t >= Date.UTC(2000, 0, 1); }, "미래이거나 너무 오래된 시각입니다")
  .describe("사용자가 명시한 발생 시각. 오프셋 포함 RFC 3339. 시각을 모르면 사용자에게 묻고 추정하지 마세요");
const sourceTz = z.string().regex(/^[A-Za-z0-9_+/-]{1,64}$/).optional().describe(`기록 시간대(IANA). 기본 ${TIMEZONE}`);
const CHECKIN_ROW_LIMIT = 400;
const WATCH_BUCKET_LIMIT = 1500;
interface WatchBucketRow { bucket_at: string; src: string; minutes: number; act: number | null; trem: number | null; trem_max: number | null; trem_amp: number | null; dysk: number | null; unk: number | null }
const dateStr = z.string().refine((s) => seoulDayStart(s) !== null, "YYYY-MM-DD 형식의 실제 날짜여야 합니다");

const ok = (data: unknown): CallToolResult => ({
  content: [{ type: "text", text: JSON.stringify(data) }],
  structuredContent: data as Record<string, unknown>,
});
const fail = (code: string, message: string): CallToolResult => ({
  isError: true,
  content: [{ type: "text", text: JSON.stringify({ error: { code, message } }) }],
});

async function guard(fn: () => Promise<CallToolResult>): Promise<CallToolResult> {
  try { return await fn(); } catch (e) {
    if (e instanceof DataApiError) return fail(e.code, e.message);
    return fail("INTERNAL", "요청을 처리하지 못했습니다");
  }
}

function needScope(ctx: ToolContext, s: string): CallToolResult | null {
  return ctx.scopes.includes(s) ? null : fail("FORBIDDEN", `이 연결에는 ${s} 권한이 없습니다`);
}

/** undefined는 빼고(값을 채워 넣지 않는다) payload를 만든다. */
function compact(o: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));
}

const STATUS_MESSAGE: Record<string, string> = {
  pending: "승인 대기 중입니다. 사용자가 약효일지 앱에서 확인·승인해야 기록이 확정됩니다.",
  approved: "이미 사용자가 승인해 확정된 요청입니다. 같은 기록이 다시 추가되지 않았습니다.",
  rejected: "사용자가 거절한 요청입니다. 다시 기록하려면 사용자 확인 후 새 request_id로 요청하세요.",
  expired: "승인 기한이 지난 요청입니다. 다시 기록하려면 사용자 확인 후 새 request_id로 요청하세요.",
  undone: "바로 기록됐다가 사용자가 취소한 요청입니다. 다시 기록하려면 사용자 확인 후 새 request_id로 요청하세요.",
};
const AUTO_DONE = "바로 기록했습니다(이 AI에 바로 기록이 켜져 있음). 사용자가 24시간 안에 앱에서 취소할 수 있습니다.";
const AUTO_AGAIN = "이미 바로 기록된 요청입니다. 같은 기록이 다시 추가되지 않았습니다.";
/** 바로 기록이 켜져 있어도 승인 대기로 보낸 이유(사용자에게 그대로 전할 수 있는 말). 꺼져 있으면 이유를 붙이지 않는다. */
const AUTO_REASON: Record<string, string> = {
  TIME_WINDOW: "최근 24시간 안의 시각이 아니어서",
  DOSE_MISSING: "복용 용량(mg)이 없어서",
  DOSE_LIMIT: "용량이 1000mg을 넘어서",
  DUPLICATE: "같은 내용의 확정 기록이 이미 있어서",
  NEAR_DUPLICATE: "가까운 시각에 비슷한 기록이 이미 있어서",
  RATE_LIMIT: "최근 1시간 자동 기록이 너무 많아서",
  NO_READ_SCOPE: "중복 확인 권한이 없어서",
};

interface AgentEventRow { pending_id: string; status: string; expires_at: string; created: boolean; event_id?: string | null; auto?: boolean; auto_reason?: string | null }

async function createPending(ctx: ToolContext, kind: "med" | "state" | "life", a: { request_id: string; occurred_at: string; source_tz?: string }, payload: Record<string, unknown>) {
  const need = needScope(ctx, "request_write"); if (need) return need;
  return guard(async () => {
    const body = {
      p_request_id: a.request_id, p_kind: kind, p_occurred_at: a.occurred_at,
      p_source_tz: a.source_tz ?? TIMEZONE, p_payload: compact(payload),
    };
    let rows: AgentEventRow[];
    try {
      rows = await dataApi(ctx.env, ctx.token, "POST", "/rpc/create_agent_event", body, { fetchImpl: ctx.fetchImpl }) as AgentEventRow[];
    } catch (e) {
      // DB에 아직 새 함수가 없으면(배포 순서) 기존 승인 대기 함수로
      if (e instanceof DataApiError && e.status === 404) {
        rows = await dataApi(ctx.env, ctx.token, "POST", "/rpc/create_pending_event", body, { fetchImpl: ctx.fetchImpl }) as AgentEventRow[];
      } else throw e;
    }
    const r = rows[0];
    const auto = r.auto === true && r.status === "approved";
    const reason = r.auto_reason && AUTO_REASON[r.auto_reason] ? AUTO_REASON[r.auto_reason] : null;
    let message = auto ? (r.created ? AUTO_DONE : AUTO_AGAIN) : (STATUS_MESSAGE[r.status] ?? STATUS_MESSAGE.pending);
    if (!auto && r.status === "pending" && reason) message = `바로 기록이 켜져 있지만 ${reason} 승인 대기로 보냈습니다. ` + message;
    return ok(compact({
      pending_id: r.pending_id, status: auto ? "recorded" : r.status, expires_at: auto ? undefined : r.expires_at,
      created: r.created, event_id: auto ? r.event_id ?? undefined : undefined,
      auto_reason: !auto && reason ? r.auto_reason : undefined, message,
    }));
  });
}

interface EventRow { id: string; kind: "med" | "state" | "life"; occurred_at: string; payload: Record<string, unknown>; source: string }

const encodeCursor = (t: string, id: string) => btoa(JSON.stringify([t, id])).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
function decodeCursor(c: string): [string, string] | null {
  try {
    const v = JSON.parse(atob(c.replace(/-/g, "+").replace(/_/g, "/")));
    if (Array.isArray(v) && v.length === 2 && typeof v[0] === "string" && typeof v[1] === "string"
      && parseRfc3339(v[0]) !== null && /^[0-9a-f-]{36}$/i.test(v[1])) return [v[0], v[1]];
  } catch { /* fallthrough */ }
  return null;
}

export function buildServer(ctx: ToolContext): McpServer {
  const server = new McpServer({ name: "yakhyo-diary", version: "0.1.0" }, {
    instructions: "약효일지(파킨슨 복약·상태·생활 기록) 브리지입니다. 추가 도구는 기본적으로 승인 대기 요청을 만들며 사용자가 앱에서 승인해야 확정됩니다. 사용자가 이 AI에 바로 기록을 켜 두었으면 한도 안에서 즉시 기록되고(status: recorded), 24시간 안에 사용자가 취소할 수 있습니다. 결과의 message를 사용자에게 그대로 전하세요. 용량·단위·상태·시각을 추정해 채우지 말고 모르면 사용자에게 물으세요. 요약은 관측된 시간 관계일 뿐 약효나 용량 변경을 판단하지 않습니다.",
  });

  server.registerTool("add_medication", {
    title: "복약 기록 추가 요청",
    description: "복약 기록 추가를 요청합니다. 기본은 승인 대기이고, 사용자가 이 AI에 바로 기록을 켜 두었으면 즉시 기록될 수 있습니다. 사용자가 말한 약 이름·용량·시각만 넣으세요.",
    inputSchema: z.strictObject({
      request_id: requestId, occurred_at: occurredAt, source_tz: sourceTz,
      drug: z.string().min(1).max(80).regex(/^[^\x00-\x1F\x7F-\x9F]+$/).refine((s) => s.trim() === s, "앞뒤 공백 없이").describe("사용자가 말한 약 이름 그대로"),
      dose_mg: z.number().gt(0).max(5000).optional().describe("mg 단위 숫자. 단위가 mg가 아니거나 모르면 생략(환산·추정 금지)"),
    }),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, async (a) => createPending(ctx, "med", a, { drug: a.drug, dose_mg: a.dose_mg }));

  server.registerTool("add_state", {
    title: "상태 기록 추가 요청",
    description: "ON/OFF 등 상태 관측 기록 추가를 요청합니다(기본 승인 대기, 바로 기록이 켜져 있으면 즉시 기록될 수 있음).",
    inputSchema: z.strictObject({
      request_id: requestId, occurred_at: occurredAt, source_tz: sourceTz,
      state: z.enum(AGENT_STATE_VALUES).describe("wake=기상, off=OFF, rising=상승 전환기, on=ON, falling=하강 전환기"),
      output: z.number().int().min(0).max(100).optional().describe("사용자가 말한 0~100 자가평가 출력. 모르면 생략"),
      trend: z.enum(TREND_VALUES).optional(),
      gait: z.number().int().min(0).max(10).optional(),
      dysk: z.number().int().min(0).max(10).optional().describe("이상운동 강도 0~10"),
      symptoms: z.array(z.enum(SYMPTOM_VALUES)).max(8).optional(),
    }),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, async (a) => {
    if (a.symptoms && new Set(a.symptoms).size !== a.symptoms.length) return fail("INVALID_INPUT", "증상이 중복되었습니다");
    return createPending(ctx, "state", a, { state: a.state, output: a.output, trend: a.trend, gait: a.gait, dysk: a.dysk, symptoms: a.symptoms });
  });

  server.registerTool("add_life_event", {
    title: "생활 기록 추가 요청",
    description: "수면·식사·운동·배변·몸 상태 기록 추가를 요청합니다(기본 승인 대기, 바로 기록이 켜져 있으면 즉시 기록될 수 있음). 자유 메모는 받지 않습니다.",
    inputSchema: z.strictObject({
      request_id: requestId, occurred_at: occurredAt, source_tz: sourceTz,
      kind: z.enum(LIFE_KINDS),
      phase: z.enum(LIFE_PHASES).optional().describe("수면·운동: start/end, 낮잠: nap"),
      meal_type: z.enum(MEAL_TYPES).optional(),
      amount: z.enum(MEAL_AMOUNTS).optional(),
      extras: z.array(z.enum(LIFE_EXTRAS)).max(4).optional(),
      quality: z.array(z.enum(SLEEP_QUALITY)).max(4).optional(),
      ex_type: z.enum(EXERCISE_TYPES).optional(),
      intensity: z.enum(EXERCISE_INTENSITY).optional(),
      duration_min: z.number().int().min(0).max(1440).optional(),
      consistency: z.enum(BOWEL_CONSISTENCY).optional(),
      body_symptoms: z.array(z.enum(BODY_SYMPTOMS)).max(12).optional(),
    }),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, async (a) => {
    for (const arr of [a.extras, a.quality, a.body_symptoms]) {
      if (arr && new Set(arr).size !== arr.length) return fail("INVALID_INPUT", "목록 값이 중복되었습니다");
    }
    const { request_id: _r, occurred_at: _o, source_tz: _s, ...payload } = a; // eslint-disable-line @typescript-eslint/no-unused-vars
    return createPending(ctx, "life", a, payload);
  });

  server.registerTool("get_daily_log", {
    title: "날짜별 확정 기록 조회",
    description: "서울 기준 하루(자정~다음 자정 전)의 확정 기록을 (시각, id) 순으로 조회합니다. 승인 대기 요청은 포함하지 않습니다.",
    inputSchema: z.strictObject({
      date: dateStr.describe("YYYY-MM-DD (Asia/Seoul)"),
      cursor: z.string().max(200).optional(),
      page_size: z.number().int().min(1).max(PAGE_SIZE_MAX).optional().describe(`기본 ${PAGE_SIZE_DEFAULT}, 최대 ${PAGE_SIZE_MAX}`),
    }),
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, async (a) => {
    const need = needScope(ctx, "read"); if (need) return need;
    const start = seoulDayStart(a.date)!;
    const size = a.page_size ?? PAGE_SIZE_DEFAULT;
    let keyset = "";
    if (a.cursor) {
      const c = decodeCursor(a.cursor);
      if (!c) return fail("INVALID_INPUT", "cursor가 올바르지 않습니다");
      keyset = `&or=(occurred_at.gt.${encodeURIComponent(c[0])},and(occurred_at.eq.${encodeURIComponent(c[0])},id.gt.${c[1]}))`;
    }
    return guard(async () => {
      const rows = await dataApi(ctx.env, ctx.token, "GET",
        `/diary_events?select=id,kind,occurred_at,payload,source&user_id=eq.${ctx.ownerId}` +
        `&occurred_at=gte.${encodeURIComponent(new Date(start).toISOString())}&occurred_at=lt.${encodeURIComponent(new Date(start + DAY_MS).toISOString())}` +
        `${keyset}&order=occurred_at.asc,id.asc&limit=${size + 1}`, undefined, { fetchImpl: ctx.fetchImpl }) as EventRow[];
      const page = rows.slice(0, size);
      const last = page[page.length - 1];
      return ok({
        date: a.date, timezone: TIMEZONE, count: page.length,
        events: page.map((r) => ({ id: r.id, kind: r.kind, occurred_at: toSeoulIso(Date.parse(r.occurred_at)), payload: r.payload, source: r.source })),
        next_cursor: rows.length > size && last ? encodeCursor(new Date(Date.parse(last.occurred_at)).toISOString(), last.id) : null,
      });
    });
  });

  server.registerTool("get_weekly_summary", {
    title: "주간 관찰 요약",
    description: "시작일부터 7개 날짜(서울 기준)의 확정 기록으로 상태별 관찰 시간, 분석 가능한 구간 수, 미관찰 시간, 복약→ON 및 관찰된 ON 지속시간의 표본 수·중앙값을 집계합니다. 관측된 시간 관계일 뿐 약효·용량을 판단하지 않습니다.",
    inputSchema: z.strictObject({ start_date: dateStr.describe("YYYY-MM-DD (Asia/Seoul)") }),
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, async (a) => {
    const need = needScope(ctx, "read"); if (need) return need;
    const start = seoulDayStart(a.start_date)!;
    const end = start + 7 * DAY_MS;
    return guard(async () => {
      // 집계에는 상태값만 필요하다 — 전송·파싱량을 줄여 Workers Free CPU(10 ms) 안에 둔다.
      const rows = await dataApi(ctx.env, ctx.token, "GET",
        `/diary_events?select=id,kind,occurred_at,state:payload->>state&user_id=eq.${ctx.ownerId}&kind=in.(med,state)` +
        `&occurred_at=gte.${encodeURIComponent(new Date(start).toISOString())}&occurred_at=lt.${encodeURIComponent(new Date(end).toISOString())}` +
        `&order=occurred_at.asc,id.asc&limit=${WEEKLY_ROW_LIMIT + 1}`, undefined, { fetchImpl: ctx.fetchImpl }) as { id: string; kind: "med" | "state"; occurred_at: string; state: string | null }[];
      const truncated = rows.length > WEEKLY_ROW_LIMIT;
      if (truncated) rows.length = WEEKLY_ROW_LIMIT;
      const events: AnalysisEvent[] = rows.map((r) => ({ id: r.id, kind: r.kind, t: Date.parse(r.occurred_at), payload: r.kind === "state" ? { state: r.state } : {} }));
      const endDate = new Date(end + 9 * 3600_000).toISOString().slice(0, 10);
      return ok(weeklySummary(events, { windowStart: start, windowEnd: end, startLabel: a.start_date, endLabel: endDate, truncated, rowLimit: WEEKLY_ROW_LIMIT }));
    });
  });

  server.registerTool("get_checkin_schedule", {
    title: "오늘 물어볼 시각과 질문",
    description: "사용자의 하루 복약 기록(아직 기록 전이면 전날 같은 시각 복용을 예정으로 봄)과 약효일지 앱과 같은 약 곡선 계산으로, 그날 상태를 물어볼 시각과 질문을 돌려줍니다. 읽기 전용이며 기록을 만들지 않습니다. " +
      "쓰는 법: 매일 거는 안부 전화나 대화를 시작할 때마다 부르세요(복약 기록이 늘면 시각이 바뀝니다). 통화 시각이 질문 창 안이면 그 질문을 하고, 통화 시각을 정할 수 있으면 next.at 근처에 거세요. status가 upcoming인 항목은 ask_between 안에 question을 그대로 묻고, 대답은 add_state로 대답한 실제 시각에 기록하세요(점수·상태는 사용자가 말한 그대로, 모르면 비움). recorded는 이미 기록이 있어 묻지 않아도 되고, passed는 지나간 시각입니다. " +
      "하루 최대 6번, 22시 이후와 06시 이전은 묻지 않습니다. 왜 이 시각인지(약효 예상)나 예상 점수는 사용자에게 말하지 마세요(대답이 예측 쪽으로 끌려갑니다). 약·용량 변경을 권하지 마세요.",
    inputSchema: z.strictObject({
      date: dateStr.optional().describe("YYYY-MM-DD (Asia/Seoul). 생략하면 오늘"),
    }),
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, async (a) => {
    const need = needScope(ctx, "read"); if (need) return need;
    const nowMs = ctx.now ? ctx.now() : Date.now();
    const date = a.date ?? new Date(nowMs + 9 * 3600_000).toISOString().slice(0, 10);
    const start = seoulDayStart(date)!;
    const todayStart = seoulDayStart(new Date(nowMs + 9 * 3600_000).toISOString().slice(0, 10))!;
    if (start > todayStart + DAY_MS) return fail("INVALID_INPUT", "내일까지만 만들 수 있습니다");
    return guard(async () => {
      const rows = await dataApi(ctx.env, ctx.token, "GET",
        `/diary_events?select=id,kind,occurred_at,payload&user_id=eq.${ctx.ownerId}&kind=in.(med,state)` +
        `&occurred_at=gte.${encodeURIComponent(new Date(start - DAY_MS).toISOString())}&occurred_at=lt.${encodeURIComponent(new Date(start + DAY_MS).toISOString())}` +
        `&order=occurred_at.asc,id.asc&limit=${CHECKIN_ROW_LIMIT + 1}`, undefined, { fetchImpl: ctx.fetchImpl }) as EventRow[];
      const truncated = rows.length > CHECKIN_ROW_LIMIT;
      if (truncated) rows.length = CHECKIN_ROW_LIMIT;
      const meds: PlanMed[] = [];
      const states: PlanState[] = [];
      for (const r of rows) {
        const t = Date.parse(r.occurred_at);
        const dayOffset = t < start ? -1 : 0;
        const min = Math.floor((t - (start + dayOffset * DAY_MS)) / 60_000);
        if (r.kind === "med" && typeof r.payload.drug === "string") {
          meds.push({ drug: r.payload.drug, dose_mg: typeof r.payload.dose_mg === "number" ? r.payload.dose_mg : null, min, dayOffset });
        } else if (r.kind === "state" && dayOffset === 0) states.push({ min, state: String(r.payload.state ?? "") });
      }
      const plan = planQuestions(meds, states, (nowMs - start) / 60_000);
      const iso = (min: number) => toSeoulIso(start + min * 60_000);
      const hm = (min: number) => `${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;
      const checkins = plan.questions.map((q) => ({
        at: iso(q.at_min), ask_between: { from: iso(q.window_start_min), to: iso(q.window_end_min) },
        status: q.status, question: QUESTION_TEXT, follow_up: QUESTION_FOLLOW_UP,
        reason_code: q.purpose,
        about_dose: { taken_at: iso(q.dose.at_min), basis: q.dose.basis, drugs: q.dose.drugs },
      }));
      const notes = [
        "질문 시각은 앱과 같은 약 곡선 계산으로 골랐습니다. 시각을 고르는 데만 쓰고 예상 점수는 내보내지 않습니다.",
        "about_dose.basis가 expected인 항목은 오늘 아직 기록되지 않아 전날 같은 시각 복용을 예정으로 본 것입니다. 실제 복용이 기록되면 다시 부를 때 시각이 바뀝니다.",
      ];
      if (plan.unrecognized.length) notes.push("unrecognized_drugs의 약은 이름을 알아보지 못해 계산에서 뺐습니다.");
      if (!checkins.length) notes.push("레보도파류 복용 기록이나 전날 복용 기록이 없어 질문 시각을 만들지 못했습니다.");
      if (truncated) notes.push(`조회 상한(${CHECKIN_ROW_LIMIT}건)에 도달해 일부 기록이 빠졌을 수 있습니다.`);
      return ok({
        date, timezone: TIMEZONE, generated_at: toSeoulIso(nowMs),
        rules: { max_per_day: MAX_QUESTIONS, no_questions_from: hm(QUIET_START_MIN), no_questions_before: hm(QUIET_END_MIN), min_spacing_min: MIN_SPACING_MIN },
        next: checkins.find((c) => c.status === "upcoming") ?? null,
        checkins,
        unrecognized_drugs: plan.unrecognized,
        skipped: plan.skipped,
        notes,
      });
    });
  });

  server.registerTool("get_watch_summary", {
    title: "애플워치 떨림·움직임 요약 조회",
    description: "사용자가 아이폰 약효일지 앱에서 켜서 올린 애플워치 1분 요약을 서울 기준 날짜 범위로 묶어 돌려줍니다(읽기 전용). " +
      "칸마다 착용 분 수(min), 움직임 양 act(g, 1분 RMS 평균), 떨림 비율 trem(0~100%, 평균)·trem_max(최대), 떨림 세기 trem_amp(g), " +
      "애플 API 자료면 이상운동증 비율 dysk·판단 불가 unk(%)가 있습니다. src=acc는 시계 가속도로 앱이 계산한 추정치(검증 안 됨), " +
      "src=mda는 애플 떨림·이상운동증 알고리즘 결과입니다. 복약·상태 기록(get_daily_log)과 시각을 겹쳐 볼 때 쓰세요. " +
      "관측값일 뿐 약효·용량을 판단하지 않습니다. 약·용량 변경을 권하지 마세요. 자료가 없으면 사용자가 올리기를 켜지 않았거나 앱을 아직 열지 않은 것입니다.",
    inputSchema: z.strictObject({
      date: dateStr.describe("시작 날짜 YYYY-MM-DD (Asia/Seoul)"),
      days: z.number().int().min(1).max(7).optional().describe("며칠치(기본 1, 최대 7)"),
      bucket_min: z.union([z.literal(1), z.literal(5), z.literal(10), z.literal(15), z.literal(30), z.literal(60)]).optional()
        .describe("묶음 칸(분). 기본: 하루면 5, 여러 날이면 30. 1분 칸은 하루만"),
    }),
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, async (a) => {
    const need = needScope(ctx, "read"); if (need) return need;
    const days = a.days ?? 1;
    const bucket = a.bucket_min ?? (days === 1 ? 5 : 30);
    if (bucket === 1 && days > 1) return fail("INVALID_INPUT", "1분 칸은 하루만 볼 수 있습니다");
    if ((days * 1440) / bucket > WATCH_BUCKET_LIMIT) return fail("INVALID_INPUT", `칸이 너무 많습니다(최대 ${WATCH_BUCKET_LIMIT}). bucket_min을 키우거나 days를 줄이세요`);
    const start = seoulDayStart(a.date)!;
    const end = start + days * DAY_MS;
    return guard(async () => {
      const rows = await dataApi(ctx.env, ctx.token, "POST", "/rpc/get_watch_buckets",
        { p_from: new Date(start).toISOString(), p_to: new Date(end).toISOString(), p_bucket_min: bucket },
        { fetchImpl: ctx.fetchImpl }) as WatchBucketRow[];
      const perDay = new Map<string, { worn_min: number; tremSum: number; tremMin: number; srcs: Set<string> }>();
      const buckets = rows.map((r) => {
        const t = Date.parse(r.bucket_at);
        const day = new Date(t + 9 * 3600_000).toISOString().slice(0, 10);
        const d = perDay.get(day) ?? { worn_min: 0, tremSum: 0, tremMin: 0, srcs: new Set<string>() };
        d.worn_min += r.minutes; d.srcs.add(r.src);
        if (r.trem != null) { d.tremSum += r.trem * r.minutes; d.tremMin += r.minutes; }
        perDay.set(day, d);
        return compact({ at: toSeoulIso(t), src: r.src, min: r.minutes, act: r.act ?? undefined, trem: r.trem ?? undefined,
          trem_max: r.trem_max ?? undefined, trem_amp: r.trem_amp ?? undefined, dysk: r.dysk ?? undefined, unk: r.unk ?? undefined });
      });
      const daily = [...perDay.entries()].sort(([x], [y]) => (x < y ? -1 : 1)).map(([date, d]) => ({
        date, worn_min: d.worn_min, sources: [...d.srcs].sort(),
        trem_mean: d.tremMin ? Math.round((d.tremSum / d.tremMin) * 10) / 10 : null,
      }));
      const notes = [
        "src=acc 값은 시계 가속도로 앱이 계산한 추정치이며 검증되지 않았습니다. 같은 칸에 mda가 있으면 mda를 우선하세요.",
        "min은 그 칸에서 시계 자료가 있는 분 수입니다(착용·기록된 시간). 자료가 없는 칸은 빠집니다 — 빈칸을 떨림 없음으로 읽지 마세요.",
      ];
      if (!rows.length) notes.push("이 기간에 올라온 시계 요약이 없습니다. 사용자가 아이폰 앱 설정에서 올리기를 켜지 않았거나 앱을 아직 열지 않았을 수 있습니다.");
      return ok({
        from: toSeoulIso(start), to: toSeoulIso(end), timezone: TIMEZONE, bucket_min: bucket,
        count: buckets.length, daily, buckets, notes,
      });
    });
  });

  return server;
}
