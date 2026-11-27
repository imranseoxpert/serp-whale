from compare import call, norm, diff, A, B
from jobs import strip
import json
def same(label, ra, rb, ignore=()):
    d = [x for x in diff(norm(strip(ra)), norm(strip(rb))) if not any(x.startswith(i) for i in ignore)]
    print(("OK  " if not d else "DIFF") + " " + label); [print("     ", x) for x in d[:10]]
def rep(base, rid, kinds="kw,serp,cluster,unclustered,metrics,url,row"):
    j = call(base, "GET", f"/api/reports/{rid}?kinds={kinds}")[1]
    for k, v in j["byKind"].items(): j["byKind"][k] = sorted(v, key=lambda x: json.dumps(strip(x), sort_keys=True))
    return j
pairs = {"cluster": (35, 36), "extract": (31, 32), "auto": (27, 28)}
a, b = pairs["cluster"]
same("recluster response", call(A, "POST", f"/api/serp-clustering/{a}", {"action": "recluster", "threshold": 2})[1], call(B, "POST", f"/api/serp-clustering/{b}", {"action": "recluster", "threshold": 2})[1])
same("recluster report", rep(A, a), rep(B, b))
same("distribute response", call(A, "POST", f"/api/serp-clustering/{a}", {"action": "distribute", "keywords": [{"keyword": "Running Shoes For Men"}, {"keyword": "best running shoes"}]})[1], call(B, "POST", f"/api/serp-clustering/{b}", {"action": "distribute", "keywords": [{"keyword": "Running Shoes For Men"}, {"keyword": "best running shoes"}]})[1])
same("distribute report", rep(A, a), rep(B, b))
a, b = pairs["extract"]
same("extractor metrics", call(A, "POST", f"/api/serp-extractor/{a}", {"action": "metrics"})[1], call(B, "POST", f"/api/serp-extractor/{b}", {"action": "metrics"})[1])
same("extractor report", rep(A, a), rep(B, b))
a, b = pairs["auto"]
same("autocomplete metrics", call(A, "POST", f"/api/autocomplete/{a}", {"action": "metrics", "source": "labs"})[1], call(B, "POST", f"/api/autocomplete/{b}", {"action": "metrics", "source": "labs"})[1])
same("autocomplete report", rep(A, a), rep(B, b))
# keyword lists: same steps on each server, compare final list
def flow(base):
    lid = call(base, "POST", "/api/keyword-lists", {"name": f"Parity {base[-4:]}"})[1]["id"]
    out = [call(base, "POST", f"/api/keyword-lists/{lid}", {"action": "add", "keywords": [{"keyword": " Running Shoes ", "volume": 10, "tags": ["x"]}, {"keyword": "running shoes"}, {"keyword": ""}, {"keyword": "trail shoes", "trend": [1, 2]}]})[1]]
    ids = [k["id"] for k in call(base, "GET", f"/api/keyword-lists/{lid}")[1]["keywords"]]
    out.append(call(base, "POST", f"/api/keyword-lists/{lid}", {"action": "tags", "ids": ids, "add": ["y", "z"], "remove": ["x"]})[1])
    out.append(call(base, "POST", f"/api/keyword-lists/{lid}", {"action": "map", "rows": [{"keyword": "TRAIL SHOES", "volume": 99, "tags": ["m"]}, {"keyword": "new kw", "cpc": 1.5}]})[1])
    out.append(call(base, "POST", f"/api/keyword-lists/{lid}", {"action": "metrics", "source": "labs"})[1])
    out.append(call(base, "POST", f"/api/keyword-lists/{lid}", {"action": "bogus"}))
    kws = call(base, "GET", f"/api/keyword-lists/{lid}")[1]
    for k in kws["keywords"]: k.pop("id", None); k.pop("list_id", None)
    kws["list"].pop("name"); kws["list"].pop("id")
    out.append(kws)
    out.append(call(base, "DELETE", f"/api/keyword-lists?id={lid}")[1])
    return out
same("keyword list flow", flow(A), flow(B))
