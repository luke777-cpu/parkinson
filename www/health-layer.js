/* 약효일지 곡선 아래 '건강 앱' 층(iOS 전용) — 2026-12-31
   곡선 탭에서 약효 곡선 바로 아래에, 같은 시간축(그날 05시~다음 날 02시)으로
   걸음(15분 칸 막대)·운동 기록(띠)·잠(띠)을 따로 그린다. 일지 기록과 섞지 않는다.

   - 자료: 회원판 서버 get_health_samples(본인 직접 로그인, 읽기만). 로그인은 '회원판 · 시계 자료' 카드와 같이 쓴다.
   - 로그인 안 했거나 안드로이드·웹이면 아무것도 그리지 않는다.
   - 위 줄에 그날 걸음 합, 그날 아침에 깬 밤잠(잠든~깬 시각, 잔 시간), 운동 기록을 한 줄로 쓴다.
   - 빈 칸은 0이 아니라 '자료 없음'(시계를 벗었을 수 있음)이라 막대를 그리지 않는다.
   - 같은 날짜는 5분(지난 날짜는 30분) 동안 다시 묻지 않는다. */
(function(){
  "use strict";
  var C = window.Capacitor;
  var isIOS = false;
  try{ isIOS = !!(C && typeof C.getPlatform === "function" && C.getPlatform() === "ios"); }catch(e){}
  if(!isIOS) return;

  var BUCKET_MIN = 15;
  var NIGHT_GAP_MS = 3 * 3600000;          /* 서버(MCP·수면 → 일지)와 같은 밤 나누기 */
  var W = 760, padL = 30, padR = 10;       /* 곡선 svgCurve와 같은 가로 틀 */
  var cache = {};                          /* dayKey → {at, rows} */
  var drawToken = 0;

  function cloud(){ return window.YK_WATCH_CLOUD || null; }
  function session(){ var c = cloud(); return c && c.getSession ? c.getSession() : null; }
  function tr(ko, en){ try{ return (typeof currentLang === "function" && currentLang() === "en") ? en : ko; }catch(e){ return ko; } }
  function esc(s){ return String(s == null ? "" : s).replace(/[&<>"']/g, function(c){ return {"&":"&amp;","<":"&lt;",">":"&gt;","\"":"&quot;","'":"&#39;"}[c]; }); }
  function p2(n){ return ("0" + n).slice(-2); }
  function hhmm(ms){ var d = new Date(ms); return p2(d.getHours()) + ":" + p2(d.getMinutes()); }
  function dur(min){ min = Math.round(min); var h = Math.floor(min / 60), m = min % 60; return h ? tr(h + "시간" + (m ? " " + m + "분" : ""), h + "h" + (m ? " " + m + "m" : "")) : tr(m + "분", m + "m"); }
  function box(){ return document.getElementById("curveHealth"); }

  function dayWindow(dayKey){
    var a = dayKey.split("-").map(Number);
    return { t0: new Date(a[0], a[1] - 1, a[2], 5, 0, 0).getTime(), t1: new Date(a[0], a[1] - 1, a[2], 26, 0, 0).getTime(),
             midnight: new Date(a[0], a[1] - 1, a[2], 0, 0, 0).getTime(), noon15: new Date(a[0], a[1] - 1, a[2], 15, 0, 0).getTime() };
  }

  function fetchDay(dayKey){
    var c = cache[dayKey], win = dayWindow(dayKey);
    var fresh = (win.t1 < Date.now()) ? 30 * 60000 : 5 * 60000;
    if(c && Date.now() - c.at < fresh) return Promise.resolve(c.rows);
    var from = new Date(win.t0 - 12 * 3600000).toISOString(), to = new Date(win.t1).toISOString();
    return cloud().rpc("get_health_samples", { p_from: from, p_to: to, p_kinds: ["steps", "workout", "sleep"], p_bucket_min: BUCKET_MIN }).then(function(rows){
      rows = Array.isArray(rows) ? rows : [];
      cache[dayKey] = { at: Date.now(), rows: rows };
      return rows;
    });
  }

  /* 그날 아침에 깬 밤잠 하나(3시간 넘게 비면 다른 밤, 시계 단계가 있으면 시계 것만, 15시 전에 깬 가장 긴 것) */
  function nightFor(rows, win){
    var segs = rows.filter(function(r){ return r.kind === "sleep"; }).map(function(r){
      return { s: Date.parse(r.start_at), e: Date.parse(r.end_at), label: r.label, src: r.src };
    }).sort(function(a, b){ return a.s - b.s; });
    var groups = [], lastEnd = -Infinity;
    segs.forEach(function(g){ if(!groups.length || g.s - lastEnd > NIGHT_GAP_MS) groups.push([]); groups[groups.length - 1].push(g); lastEnd = Math.max(lastEnd, g.e); });
    var best = null;
    groups.forEach(function(n){
      var staged = n.some(function(g){ return /^(deep|core|rem)$/.test(g.label); });
      var useWatch = n.some(function(g){ return /^(deep|core|rem)$/.test(g.label) && g.src === "watch"; });
      var cnt = n.filter(function(g){ return g.label !== "in_bed" && g.label !== "awake" && (!useWatch || g.src === "watch"); });
      if(!cnt.length) return;
      var s = Math.min.apply(null, cnt.map(function(g){ return g.s; })), e = Math.max.apply(null, cnt.map(function(g){ return g.e; }));
      var asleep = cnt.filter(function(g){ return staged ? /^(deep|core|rem)$/.test(g.label) : g.label === "asleep"; })
                      .reduce(function(t, g){ return t + (g.e - g.s) / 60000; }, 0);
      if(e < win.midnight || e >= win.noon15 || asleep < 60) return;
      if(!best || asleep > best.asleep) best = { s: s, e: e, asleep: asleep, segs: cnt };
    });
    return best;
  }

  var WORKOUT_KO = { walking: "걷기", dance: "댄스", cardio_dance: "댄스", social_dance: "댄스", cycling: "자전거", strength: "근력",
                     traditional_strength_training: "근력", functional_strength_training: "근력", table_tennis: "탁구", hiking: "등산", yoga: "요가", other: "기타" };
  function workoutName(l){ var k = WORKOUT_KO[l]; return tr(k || l || "운동", (l || "workout").replace(/_/g, " ")); }

  function render(dayKey, rows){
    var h = box(); if(!h) return;
    var win = dayWindow(dayKey), t0 = win.t0, t1 = win.t1;
    var ax = window._curveAxis;
    if(ax && ax.dayKey === dayKey && ax.t1 > ax.t0){ t0 = ax.t0; t1 = ax.t1; }
    var plotW = W - padL - padR;
    var x = function(t){ return padL + (Math.min(Math.max(t, t0), t1) - t0) / (t1 - t0) * plotW; };

    var steps = rows.filter(function(r){ var t = Date.parse(r.start_at); return r.kind === "steps" && t >= t0 && t < t1; });
    var workouts = rows.filter(function(r){ return r.kind === "workout" && Date.parse(r.end_at) > t0 && Date.parse(r.start_at) < t1; });
    var night = nightFor(rows, win);
    var sleepIn = rows.filter(function(r){ return r.kind === "sleep" && r.label !== "in_bed" && r.label !== "awake" && Date.parse(r.end_at) > t0 && Date.parse(r.start_at) < t1; });
    if(!steps.length && !workouts.length && !night && !sleepIn.length){
      h.innerHTML = '<div class="hint" style="margin-top:6px">' + tr("건강 앱 자료가 이 날은 없어요.", "No Health app data for this day.") + '</div>';
      return;
    }

    /* 한 줄 요약 */
    var total = steps.reduce(function(t, r){ return t + (+r.value || 0); }, 0);
    var parts = [];
    if(steps.length) parts.push(tr("걸음 ", "Steps ") + Math.round(total).toLocaleString());
    if(night) parts.push(tr("지난밤 잠 ", "Last night ") + hhmm(night.s) + "~" + hhmm(night.e) + " (" + dur(night.asleep) + ")");
    if(workouts.length) parts.push(tr("운동 ", "Workouts ") + workouts.map(function(w){ return workoutName(w.label) + " " + hhmm(Date.parse(w.start_at)) + " " + dur(+w.value || 0); }).join(", "));

    /* 그림: 위 띠(운동), 가운데 막대(걸음), 아래 띠(잠) */
    var H = 70, bandH = 7, barTop = 12, barBot = 52, sleepY = 56;
    var maxV = Math.max(300, Math.max.apply(null, steps.map(function(r){ return +r.value || 0; }).concat([0])));
    var bw = Math.max(1.5, plotW * (BUCKET_MIN * 60000) / (t1 - t0) - 1);
    var svg = '';
    for(var hh = 0; hh <= (t1 - t0) / 3600000; hh += 2){
      var tt = t0 + hh * 3600000;
      svg += '<line x1="' + x(tt) + '" y1="' + barTop + '" x2="' + x(tt) + '" y2="' + (sleepY + bandH) + '" stroke="var(--ink-2)" stroke-width=".5" opacity=".25"/>';
    }
    steps.forEach(function(r){
      var v = +r.value || 0; if(v <= 0) return;
      var hgt = Math.max(1, (barBot - barTop) * v / maxV);
      svg += '<rect x="' + x(Date.parse(r.start_at)) + '" y="' + (barBot - hgt) + '" width="' + bw + '" height="' + hgt + '" fill="#2A9D8F" opacity=".75"><title>' +
             esc(hhmm(Date.parse(r.start_at)) + " " + Math.round(v) + tr("걸음", " steps")) + '</title></rect>';
    });
    workouts.forEach(function(w){
      var a = x(Date.parse(w.start_at)), b = x(Date.parse(w.end_at));
      svg += '<rect x="' + a + '" y="2" width="' + Math.max(2, b - a) + '" height="' + bandH + '" rx="2" fill="#E07A3C" opacity=".85"><title>' +
             esc(workoutName(w.label) + " " + hhmm(Date.parse(w.start_at)) + "~" + hhmm(Date.parse(w.end_at))) + '</title></rect>';
    });
    var watchStaged = sleepIn.some(function(r){ return r.src === "watch" && /^(deep|core|rem)$/.test(r.label); });
    sleepIn.forEach(function(r){
      if(watchStaged && r.src !== "watch") return;   /* 시계 단계가 있으면 아이폰 추정은 겹쳐 그리지 않음 */
      var a = x(Date.parse(r.start_at)), b = x(Date.parse(r.end_at));
      if(b - a < .5) return;
      svg += '<rect x="' + a + '" y="' + sleepY + '" width="' + (b - a) + '" height="' + bandH + '" fill="#5B6FA8" opacity=".6"/>';
    });
    svg += '<line x1="' + padL + '" y1="' + barBot + '" x2="' + (W - padR) + '" y2="' + barBot + '" stroke="var(--ink-2)" stroke-width=".6" opacity=".5"/>';

    h.innerHTML =
      '<div class="meta" style="margin:8px 0 2px; font-size:12px; color:var(--ink-2)">' + tr("건강 앱", "Health app") + ' · ' + esc(parts.join(" · ")) + '</div>' +
      '<svg viewBox="0 0 ' + W + ' ' + H + '" width="100%" preserveAspectRatio="xMidYMid meet" style="display:block" role="img" aria-label="' + esc(parts.join(", ")) + '">' + svg + '</svg>' +
      '<div class="legend" style="margin-top:2px">' +
        '<span><i style="background:#2A9D8F"></i>' + tr("걸음(15분)", "Steps (15 min)") + '</span>' +
        '<span><i style="background:#E07A3C"></i>' + tr("운동 기록", "Workout") + '</span>' +
        '<span><i style="background:#5B6FA8"></i>' + tr("잠", "Sleep") + '</span>' +
        '<span style="opacity:.75">' + tr("빈 곳은 자료 없음", "Blank = no data") + '</span></div>';
  }

  function draw(dayKey){
    var h = box(); if(!h) return;
    if(!dayKey || !session() || !cloud() || !cloud().rpc){ h.innerHTML = ""; return; }
    var my = ++drawToken;
    if(!cache[dayKey]) h.innerHTML = '<div class="hint" style="margin-top:6px">' + tr("건강 앱 자료 불러오는 중…", "Loading Health app data…") + '</div>';
    else render(dayKey, cache[dayKey].rows);
    fetchDay(dayKey).then(function(rows){ if(my === drawToken) render(dayKey, rows); })
      .catch(function(){ if(my === drawToken){ var b = box(); if(b) b.innerHTML = ""; } });
  }

  window.YK_HEALTH_LAYER = { draw: draw, _nightFor: nightFor, _cache: cache };

  /* ---------- 기록 탭: '건강 앱 자동' 수면 줄(읽기 전용) — 2026-12-31 ----------
     회원판 서버 일지(diary_events, source=health_auto)의 잠든·깬 기록을 기록 탭 날짜 카드에 끼워 보여 준다.
     앱 안 기록(db.events)·백업에는 넣지 않고, 지우기 버튼도 없다(끄기·지우기는 설정의 건강 앱 자료 칸). */
  var sleepRows = null, sleepAt = 0, logToken = 0;
  function fetchSleepRows(){
    if(sleepRows && Date.now() - sleepAt < 5 * 60000) return Promise.resolve(sleepRows);
    var c = cloud();
    if(!c || !c.rest) return Promise.resolve([]);
    var since = new Date(Date.now() - 45 * 86400000).toISOString();
    return c.rest("GET", "/diary_events?select=id,occurred_at,payload&source=eq.health_auto&occurred_at=gte." + encodeURIComponent(since) + "&order=occurred_at.desc&limit=200")
      .then(function(rows){ sleepRows = Array.isArray(rows) ? rows : []; sleepAt = Date.now(); return sleepRows; });
  }
  function dayKeyOf(ms){ var d = new Date(ms); return d.getFullYear() + "-" + p2(d.getMonth() + 1) + "-" + p2(d.getDate()); }
  function fmtDay(k){ try{ if(typeof fmtDateK === "function") return fmtDateK(k); }catch(e){} return k; }
  function sleepRowEl(r){
    var ms = Date.parse(r.occurred_at), p = r.payload || {}, start = p.phase === "start";
    var el = document.createElement("div");
    el.className = "evrow"; el.setAttribute("data-health-auto", "1"); el.setAttribute("data-hm", hhmm(ms));
    el.innerHTML = '<div class="t">' + hhmm(ms) + '</div><div class="b"><div class="s">' +
      (start ? tr("🌙 잠듦", "🌙 Fell asleep") : tr("☀️ 깸", "☀️ Woke up") + (typeof p.duration_min === "number" ? " · " + tr("잔 시간 ", "slept ") + dur(p.duration_min) : "")) +
      '</div><div class="m">' + tr("건강 앱 자동 · 읽기 전용", "Health app auto · read-only") + '</div></div>' +
      '<span class="pill" style="background:#5B6FA8">' + tr("수면", "Sleep") + '</span>';
    return el;
  }
  function decorate(body){
    if(!body || !session()) return Promise.resolve(0);
    var my = ++logToken;
    return fetchSleepRows().then(function(rows){
      if(my !== logToken) return 0;
      Array.prototype.slice.call(body.querySelectorAll('[data-health-auto]')).forEach(function(x){ x.parentNode.removeChild(x); });
      var n = 0;
      rows.forEach(function(r){
        var ms = Date.parse(r.occurred_at); if(!isFinite(ms)) return;
        var k = dayKeyOf(ms), card = body.querySelector('.daycard[data-day="' + k + '"]');
        if(!card){
          card = document.createElement("div"); card.className = "daycard"; card.dataset.day = k; card.setAttribute("data-health-auto", "1");
          card.innerHTML = '<h3>' + esc(fmtDay(k)) + '</h3><div class="sub">' + tr("건강 앱 수면만 있어요", "Health app sleep only") + '</div>';
          var after = Array.prototype.slice.call(body.querySelectorAll(".daycard")).filter(function(c){ return c.dataset.day > k; });
          var ref = after.length ? after[after.length - 1].nextSibling : body.firstChild;
          body.insertBefore(card, ref);
        }
        /* 카드 안 줄은 늦은 시각이 위: 내 시각보다 이르거나 같은 첫 줄 앞에 넣는다 */
        var me = hhmm(ms), rowsIn = Array.prototype.slice.call(card.querySelectorAll(".evrow"));
        var before = rowsIn.find(function(x){ var t = x.getAttribute("data-hm") || ((x.querySelector(".t") || {}).textContent || ""); return t <= me; });
        card.insertBefore(sleepRowEl(r), before || null);
        n++;
      });
      return n;
    }).catch(function(){ return 0; });
  }
  window.YK_HEALTH_SLEEP_LOG = { decorate: decorate, _reset: function(){ sleepRows = null; } };
  /* 곡선 탭이 먼저 그려졌으면 한 번 맞춰 그림 */
  Promise.resolve(window.YK_WATCH && window.YK_WATCH.ready).then(function(){
    var sel = document.getElementById("curveDate"); if(sel && sel.value) draw(sel.value);
    var log = document.getElementById("tab-log");
    if(log && log.classList && log.classList.contains("active") && window.YK_HEALTH_SLEEP_LOG) window.YK_HEALTH_SLEEP_LOG.decorate(document.getElementById("logBody"));
  });
})();
