#!/usr/bin/env python3
"""이전 SQL 틀(30·31·32번)의 자리 값을 채워 표준 출력으로 낸다. 파일을 고치지 않는다.
사용: python3 -I tools/prod/fill.py 31-export-staging.sql --owner <uuid> [--after ts] [--until ts]
      python3 -I tools/prod/fill.py 32-import-prod.sql --owner <운영 uuid> --expected N --data-file export.json
"""
import argparse, json, re, sys, uuid
ap = argparse.ArgumentParser()
ap.add_argument("template"); ap.add_argument("--owner", required=True)
ap.add_argument("--after", default="-infinity"); ap.add_argument("--until", default="infinity")
ap.add_argument("--expected", type=int); ap.add_argument("--data-file")
a = ap.parse_args()
uuid.UUID(a.owner)
for t in (a.after, a.until):
    if not re.fullmatch(r"-?infinity|\d{4}-\d\d-\d\d[ T]\d\d:\d\d:\d\d(\.\d+)?(\+00(:00)?|Z)", t):
        sys.exit("시각은 UTC로(예: 2026-12-20 03:00:00+00) 또는 -infinity/infinity")
s = open(a.template, encoding="utf-8").read()
Z = "'00000000-0000-0000-0000-000000000000'"
if "32-import" in a.template:
    data = json.load(open(a.data_file, encoding="utf-8"))
    if not isinstance(data, list): sys.exit("DATA는 JSON 배열이어야 함")
    raw = json.dumps(data, ensure_ascii=False)
    if "$json$" in raw: sys.exit("데이터에 구분자 $json$이 들어 있음")
    s = s.replace(f"new_owner constant uuid := {Z};", f"new_owner constant uuid := '{a.owner}';", 1)
    s = s.replace("expected  constant int  := -1;", f"expected  constant int  := {int(a.expected)};", 1)
    s = s.replace("$json$[]$json$", "$json$" + raw + "$json$", 1)
else:
    s = s.replace(f"select {Z}::uuid as owner", f"select '{a.owner}'::uuid as owner", 1)
    s = s.replace("'-infinity'::timestamptz as after_ts", f"'{a.after}'::timestamptz as after_ts", 1)
    s = s.replace("'infinity'::timestamptz  as until_ts", f"'{a.until}'::timestamptz  as until_ts", 1)
sys.stdout.write(s)
