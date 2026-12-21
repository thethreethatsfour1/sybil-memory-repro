"""Census of tool calls, tool errors and retry-after-error patterns in STATE-Bench train trajectories.
Usage: python3 -I train_tool_error_census.py <datasets/train_task_trajectories dir>
"""
import json, os, sys, collections

root = sys.argv[1]
tot = collections.Counter()
per_dom = {}
err_tools = collections.Counter()
sample_errs = []
for dom in sorted(os.listdir(root)):
    c = collections.Counter()
    for fn in sorted(os.listdir(os.path.join(root, dom))):
        if not fn.endswith('.json'):
            continue
        d = json.load(open(os.path.join(root, dom, fn)))
        conv = d.get('conversation', [])
        calls = []
        for m in conv:
            if m.get('role') == 'assistant' and m.get('tool_calls'):
                calls.extend(m['tool_calls'])
        c['trajectories'] += 1
        c['tool_calls'] += len(calls)
        errs = [tc for tc in calls if isinstance(tc.get('result'), dict) and 'error' in tc['result']]
        c['tool_errors'] += len(errs)
        if errs:
            c['traj_with_error'] += 1
        sigs = [(tc.get('name'), json.dumps(tc.get('arguments', {}), sort_keys=True)) for tc in calls]
        sc = collections.Counter(sigs)
        c['repeated_identical'] += sum(v - 1 for v in sc.values() if v > 1)
        # identical call repeated AFTER it errored
        seen_err = set()
        for tc, sig in zip(calls, sigs):
            is_err = isinstance(tc.get('result'), dict) and 'error' in tc['result']
            if sig in seen_err:
                c['identical_retry_after_error'] += 1
                if is_err:
                    c['identical_retry_after_error_that_failed_again'] += 1
            if is_err:
                seen_err.add(sig)
        # same tool NAME re-called after an error (any args)
        seen_err_name = set()
        for tc in calls:
            is_err = isinstance(tc.get('result'), dict) and 'error' in tc['result']
            if tc.get('name') in seen_err_name:
                c['same_tool_after_error'] += 1
                if is_err:
                    c['same_tool_after_error_failed_again'] += 1
                else:
                    c['same_tool_after_error_succeeded'] += 1
            if is_err:
                seen_err_name.add(tc.get('name'))
                err_tools[(dom, tc.get('name'))] += 1
                if len(sample_errs) < 6:
                    sample_errs.append((dom, fn, tc.get('name'), json.dumps(tc['result'])[:160]))
        # conversation chars as a rough size proxy
        c['conv_chars'] += len(json.dumps(conv))
    per_dom[dom] = c
    tot.update(c)

for dom, c in per_dom.items():
    print(dom, dict(c))
print('TOTAL', dict(tot))
print('top erroring tools:', err_tools.most_common(12))
for s in sample_errs:
    print('sample error:', s)
