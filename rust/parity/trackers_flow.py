import time, json
from compare import call, norm, diff, A, B
SKIP = {"id", "created_at", "last_run_at", "tracker_id", "snapshot_id", "keyword_id", "date", "logs", "workspace_id", "name", "owner_id", "cost", "url", "top_results"}
def strip(v):
    if isinstance(v, dict): return {k: strip(x) for k, x in v.items() if k not in SKIP}
    if isinstance(v, list): return [strip(x) for x in v]
    return v
def same(label, a, b):
    d = diff(norm(strip(a)), norm(strip(b)))
    print(("OK  " if not d else "DIFF") + " " + label); [print("     ", x) for x in d[:10]]
def flow(base):
    out = []
    tid = call(base, "POST", "/api/rank-tracker", {"name": f"Flow {base[-4:]}", "domain": "https://www.runnersworld.com/", "depth": 10, "competitors": ["rtings.com|RTINGS", "nike.com"], "keywords": ["best running shoes", " Trail Running Shoes ", "best running shoes"], "tags": ["t1"]})[1]["id"]
    out.append(call(base, "POST", f"/api/rank-tracker/{tid}/keywords", {"action": "add", "keywords": ["running shoes for flat feet", "BEST RUNNING SHOES"], "add": ["new"]})[1])
    out.append(call(base, "PATCH", f"/api/rank-tracker/{tid}", {"business_name": None, "schedule_weekdays": [1, 3], "bogus": 1})[1])
    out.append(call(base, "POST", f"/api/rank-tracker/{tid}/run", {}))
    out.append(call(base, "POST", f"/api/rank-tracker/{tid}/run", {}))  # already running
    for _ in range(60):
        o = call(base, "GET", f"/api/rank-tracker/{tid}")[1]
        if not o["running"]: break
        time.sleep(2)
    kws = o["rows"]
    out.append(call(base, "POST", f"/api/rank-tracker/{tid}/keywords", {"action": "weight", "ids": [kws[0]["id"]], "weight": 5000})[1])
    out.append(call(base, "POST", f"/api/rank-tracker/{tid}/keywords", {"action": "tags", "ids": [k["id"] for k in kws], "add": ["x"], "remove": ["new"]})[1])
    out.append(call(base, "POST", f"/api/rank-tracker/{tid}/keywords", {"action": "map", "rows": [{"keyword": "Trail running shoes", "volume": 123, "tags": ["m"]}]})[1])
    out.append(call(base, "GET", f"/api/rank-tracker/{tid}")[1])
    out.append(call(base, "GET", f"/api/rank-tracker/{tid}/analysis?view=competitors")[1])
    out.append(call(base, "GET", f"/api/rank-tracker/{tid}/analysis?view=pages")[1])
    cid = call(base, "PATCH", f"/api/rank-tracker/{tid}", {"clone": True})[1]["id"]
    out.append(call(base, "GET", f"/api/rank-tracker/{cid}")[1]["rows"])
    for x in (cid, tid): call(base, "DELETE", f"/api/rank-tracker/{x}")
    g = call(base, "POST", "/api/gmb-groups", {"name": "G", "tracker_ids": [1]})[1]["id"]
    out.append(call(base, "GET", f"/api/gmb-groups?id={g}")[1])
    call(base, "PATCH", "/api/gmb-groups", {"id": g, "remove": [1]}); call(base, "DELETE", f"/api/gmb-groups?id={g}")
    rid = call(base, "POST", "/api/reviews", {"name": "R", "cid": "123", "run": False})[1]["id"]
    out.append(call(base, "PATCH", f"/api/reviews/{rid}", {"schedule_days": 3, "x": 1})[1]); out.append(call(base, "GET", f"/api/reviews/{rid}")[1]); call(base, "DELETE", f"/api/reviews/{rid}")
    aid = call(base, "POST", "/api/automations", {"name": "A", "trigger": "report_done", "target_id": None, "actions": [{"type": "pdf"}]})[1]["id"]
    out.append([a for a in call(base, "GET", "/api/automations")[1]["automations"] if a["id"] == aid]); call(base, "DELETE", f"/api/automations?id={aid}")
    return out
a, b = flow(A), flow(B)
labels = ["add kws", "patch", "run", "run again", "weight", "tags", "map", "overview", "competitors", "pages", "clone rows", "group", "review patch", "review detail", "automation"]
for l, x, y in zip(labels, a, b): same(l, x, y)
