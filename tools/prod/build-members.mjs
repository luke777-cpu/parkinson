#!/usr/bin/env node
// 클라우드 회원판(운영) 묶음 만들기 — 게시하지 않고 지정한 폴더에 파일만 만든다.
// 사용: node tools/prod/build-members.mjs --out /tmp/members --supabase-url https://<운영ref>.supabase.co --publishable-key sb_publishable_...
// 게시(main의 members/ 폴더로 복사·push)는 형 승인 후 별도로 한다. 시험 서버 값이 들어오면 멈춘다.
// 시험판(easteregg/cloud-test/)과 같은 방식: localStorage 접두사로 라이브 앱 기록과 분리, 서비스워커 미사용.
import { readFileSync, writeFileSync, mkdirSync, copyFileSync, existsSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { checkProdValues } from "./prod-guard.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const args = Object.fromEntries(process.argv.slice(2).reduce((a, v, i, arr) => (v.startsWith("--") ? a.concat([[v.slice(2), arr[i + 1]]]) : a), []));
const out = resolve(args.out || "/tmp/yakhyo-members");
const url = String(args["supabase-url"] || "").replace(/\/+$/, "");
const key = String(args["publishable-key"] || "");
const problems = checkProdValues({ supabaseUrl: url, publishableKey: key });
if (problems.length) { console.error("멈춤:\n - " + problems.join("\n - ")); process.exit(1); }
if (out === ROOT || out.startsWith(ROOT + "/")) { console.error("멈춤: 출력 폴더는 저장소 밖이어야 합니다(실수 게시 방지)."); process.exit(1); }

const FILES = ["index.html", "cloud-bridge.js", "manifest.json", "drug-dictionary.json",
  "analysis-candidates.js", "analysis-clinical.js", "analysis-coverage.js", "analysis-threshold.js", "analysis-validation.js",
  "phs-engine.js", "phs-report.js", "shared-profile.js", "simulation-drugmodel.js",
  "icon-192.png", "icon-192-maskable.png", "icon-512.png", "icon-512-maskable.png",
  "vendor/html2canvas.min.js", "vendor/jspdf.umd.min.js"];
mkdirSync(join(out, "vendor"), { recursive: true });
for (const f of FILES) {
  if (!existsSync(join(ROOT, f))) { console.error("멈춤: 원본 파일 없음 " + f); process.exit(1); }
  copyFileSync(join(ROOT, f), join(out, f));
}

// 처리방침: 회원판 전용(동의서 문서에서 옮긴 것) → privacy.html
copyFileSync(join(ROOT, "tools/prod/members-privacy.html"), join(out, "privacy.html"));

// index.html: 저장 공간 분리(접두사), 제목·띠, 서비스워커 끄기
let html = readFileSync(join(ROOT, "index.html"), "utf8");
const PREFIX_SCRIPT = `<meta name="robots" content="noindex,nofollow">
<script>
/* 클라우드 회원판: 같은 주소(luke777-cpu.github.io)의 라이브 약효일지·시험판과 저장 공간을 나누도록
   이 페이지의 localStorage 키에 접두사를 붙인다. 라이브 기록은 읽지도 쓰지도 않는다. */
(function(){
  var P="members:"; var ls; try{ ls=window.localStorage; }catch(e){ return; }
  var S=Storage.prototype, g=S.getItem, st=S.setItem, r=S.removeItem, k=S.key;
  S.getItem=function(x){ return this===ls ? g.call(this,P+x) : g.call(this,x); };
  S.setItem=function(x,v){ return this===ls ? st.call(this,P+x,v) : st.call(this,x,v); };
  S.removeItem=function(x){ return this===ls ? r.call(this,P+x) : r.call(this,x); };
  S.clear=(function(c){ return function(){ if(this!==ls) return c.call(this); var a=[]; for(var i=0;i<this.length;i++){ var n=k.call(this,i); if(n&&n.indexOf(P)===0) a.push(n); } a.forEach(function(n){ r.call(ls,n); }); }; })(S.clear);
})();
</script>`;
const must = (cond, what) => { if (!cond) { console.error("멈춤: index.html에서 " + what + "을(를) 찾지 못함 — 원본 구조가 바뀜"); process.exit(1); } };
const lines = html.split("\n");
must(lines.length > 3, "머리말");
lines.splice(3, 0, PREFIX_SCRIPT);
html = lines.join("\n");
must(html.includes("<title>약효일지 · 출력기록</title>"), "제목");
html = html.replace("<title>약효일지 · 출력기록</title>", "<title>약효일지 회원판</title>");
const SW = `if("serviceWorker" in navigator){ window.addEventListener("load",()=>navigator.serviceWorker.register("sw.js").catch(()=>{})); }`;
must(html.includes(SW), "서비스워커 등록");
html = html.replace(SW, "/* 클라우드 회원판: 서비스워커(오프라인 캐시) 미사용 — 라이브 앱 캐시와 섞이지 않게 */");
must(/<body[^>]*>/.test(html), "body");
html = html.replace(/<body[^>]*>/, (m) => m + `\n<div style="position:sticky;top:0;z-index:9999;background:#0f766e;color:#fff;text-align:center;font:600 13px system-ui;padding:6px 8px">약효일지 회원판 · 초대받은 분 전용 · 라이브 약효일지와 기록이 분리돼 있어요</div>`);
// 회원판에는 '시험' 문구를 남기지 않는다(운영 서버에 실제 기록이 있음)
const WORDING = [
  ["<div class=\"section-label\">클라우드 연동 (시험) · Cloud (beta)</div>", "<div class=\"section-label\">클라우드 연동 · Cloud</div>"],
  ["MCP 브리지 B단계: 클라우드 연동(시험)", "MCP 브리지: 클라우드 연동(회원판)"],
  ["'클라우드 연동(시험)'", "'클라우드 연동'"],
  ["시험 서버(Supabase)", "약효일지 서버(Supabase, 서울)"],
  ["'Cloud sync (beta)'", "'Cloud sync'"],
  ["a test server (Supabase)", "the Yakhyo server (Supabase, Seoul)"],
];
for (const [a, b] of WORDING) { must(html.includes(a), "문구 \"" + a + "\""); html = html.split(a).join(b); }
const left = html.match(/[^\n]{0,40}(시험 서버|클라우드 연동 ?\(시험\)|Cloud sync \(beta\))[^\n]{0,40}/);
if (left) { console.error("멈춤: 회원판 index.html에 시험 문구가 남음: " + left[0]); process.exit(1); }
writeFileSync(join(out, "index.html"), html);

// manifest: 다른 앱으로 설치되게
const man = JSON.parse(readFileSync(join(ROOT, "manifest.json"), "utf8"));
Object.assign(man, { id: "./members", name: "약효일지 회원판", short_name: "약효 회원판", theme_color: "#0f766e" });
writeFileSync(join(out, "manifest.json"), JSON.stringify(man, null, 2) + "\n");

// 공개 설정: 운영 URL·publishable key만, stage=prod(회원판 문구)
writeFileSync(join(out, "cloud-config.js"),
  `// 클라우드 회원판(운영) 전용: 운영 Supabase(서울). 공개 값만(publishable key).\nwindow.YAKHYO_CLOUD_CONFIG = {\n  supabaseUrl: ${JSON.stringify(url)},\n  publishableKey: ${JSON.stringify(key)},\n  stage: "prod"\n};\n`);
console.log("완료: " + out + " (" + (FILES.length + 1) + "개 파일). 게시는 하지 않았습니다.");
