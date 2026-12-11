#!/usr/bin/env node
// 운영 Worker 배포 전 점검: wrangler.toml [env.production]이 운영 값인지(시험 값·빈 값·비밀 키가 아닌지).
// 사용: node tools/prod/check-worker-config.mjs [wrangler.toml 경로]
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { checkProdValues } from "./prod-guard.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const path = process.argv[2] || resolve(ROOT, "workers/mcp/wrangler.toml");
const toml = readFileSync(path, "utf8");

function section(name) {
  const lines = toml.split("\n"); const out = {}; let on = false;
  for (const raw of lines) {
    const l = raw.trim();
    if (l.startsWith("[")) { on = l === `[${name}]`; continue; }
    if (!on || !l || l.startsWith("#")) continue;
    const m = /^([A-Za-z_]+)\s*=\s*(.+)$/.exec(l); if (!m) continue;
    let v = m[2].trim(); if (v.startsWith('"')) v = JSON.parse(v); else if (v === "true" || v === "false") v = v === "true";
    out[m[1]] = v;
  }
  return out;
}
const env = section("env.production"), vars = section("env.production.vars"), obs = section("env.production.observability");
const p = checkProdValues({ supabaseUrl: String(vars.SUPABASE_URL || ""), publishableKey: String(vars.SUPABASE_PUBLISHABLE_KEY || "") });
if (env.name !== "yakhyo-mcp") p.push(`Worker 이름이 yakhyo-mcp가 아닙니다: ${env.name}`);
if (obs.enabled !== false) p.push("관측 로그(observability)는 꺼져 있어야 합니다(기록 내용이 로그에 남지 않게).");
if (/시험|staging/i.test(String(vars.RESOURCE_NAME || ""))) p.push("RESOURCE_NAME에 '시험'이 들어 있습니다.");
const origins = String(vars.ALLOWED_ORIGINS || "").split(",").map((s) => s.trim());
for (const o of ["https://luke777-cpu.github.io", "https://claude.ai", "https://chatgpt.com"]) if (!origins.includes(o)) p.push("허용 Origin 빠짐: " + o);
for (const o of origins) if (!/^https:\/\/[a-z0-9.-]+$/.test(o)) p.push("허용 Origin 형식 오류: " + o);
const SECRET = /(sb_secret_|service_role|eyJhbGciOi)/;
if (toml.split("\n").some((l) => !l.trim().startsWith("#") && SECRET.test(l))) p.push("wrangler.toml에 비밀 키로 보이는 값이 있습니다. 공개 값만 둘 수 있습니다.");
if (p.length) { console.error("운영 Worker 설정 점검 실패:\n - " + p.join("\n - ")); process.exit(1); }
console.log(`운영 Worker 설정 점검 통과: ${env.name} → ${vars.SUPABASE_URL}`);
