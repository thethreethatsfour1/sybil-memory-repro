"""Would a Laplace (s+1)/(n+2) <= 0.15 gate ever fire on STATE-Bench train trajectories?
Checks (a) within a trajectory, per exact call signature and per tool name;
(b) pooled across all 300 trajectories per (domain, tool name) -- i.e. if belief were allowed to persist.
Usage: python3 -I gate_would_fire_census.py <datasets/train_task_trajectories>"""
import json, os, sys, collections
root = sys.argv[1]
TH = 0.15
def lap(s, n): return (s + 1) / (n + 2)
pooled = collections.defaultdict(lambda: [0, 0])  # (dom,tool) -> [succ, n]
fires_sig = fires_name = 0
max_fail_sig = max_fail_name = 0
for dom in sorted(os.listdir(root)):
    for fn in sorted(os.listdir(os.path.join(root, dom))):
        conv = json.load(open(os.path.join(root, dom, fn)))["conversation"]
        calls = [tc for m in conv if m.get("role") == "assistant" for tc in (m.get("tool_calls") or [])]
        st_sig = collections.defaultdict(lambda: [0, 0]); st_name = collections.defaultdict(lambda: [0, 0])
        for tc in calls:
            ok = not (isinstance(tc.get("result"), dict) and "error" in tc["result"])
            sig = (tc.get("name"), json.dumps(tc.get("arguments", {}), sort_keys=True))
            for table, key in ((st_sig, sig), (st_name, tc.get("name"))):
                s, n = table[key]
                if n and lap(s, n) <= TH:
                    if table is st_sig: fires_sig += 1
                    else: fires_name += 1
                table[key] = [s + ok, n + 1]
            p = pooled[(dom, tc.get("name"))]; p[0] += ok; p[1] += 1
        for table, which in ((st_sig, "sig"), (st_name, "name")):
            for s, n in table.values():
                f = n - s
                if which == "sig": max_fail_sig = max(max_fail_sig, f)
                else: max_fail_name = max(max_fail_name, f)
print("within-trajectory gate fires: by exact signature =", fires_sig, "; by tool name =", fires_name)
print("max failures of one exact signature in one trajectory =", max_fail_sig, "; of one tool name =", max_fail_name)
low = sorted(((lap(s, n), d, t, s, n) for (d, t), (s, n) in pooled.items()))[:6]
print("lowest pooled per-tool Laplace beliefs (belief, domain, tool, successes, attempts):")
for row in low: print("  %.3f %s %s %d/%d" % row)
