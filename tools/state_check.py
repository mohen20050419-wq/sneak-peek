"""根据探针日志判定每个测试阶段的结果"""
import re
import sys

log = sys.argv[1]
OFFSET = float(sys.argv[2]) if len(sys.argv) > 2 else 2.1  # 脚本 t + OFFSET = 探针 t

pat = re.compile(
    r"t=(\d+) cur=(-?\d+),(-?\d+) bounds=(-?\d+),(-?\d+),(\d+),(\d+) "
    r"state=(\w+) visible=(\w+) armed=(\w+) wake=(\w+) mRestore=(\w+)"
)

rows = []
for line in open(log, encoding="utf-8", errors="ignore"):
    m = pat.search(line)
    if m:
        t = int(m.group(1))
        rows.append({
            "t": t,
            "x": int(m.group(2)), "y": int(m.group(3)),
            "bx": int(m.group(4)), "by": int(m.group(5)),
            "bw": int(m.group(6)), "bh": int(m.group(7)),
            "state": m.group(8), "visible": m.group(9) == "true",
        })

if not rows:
    print("日志为空")
    sys.exit(1)


def at(script_t):
    """取脚本时刻 script_t 对应时刻之后最近的采样"""
    target = (script_t + OFFSET) * 1000
    cand = [r for r in rows if r["t"] >= target]
    return cand[0] if cand else rows[-1]


def inside_of(r):
    return r["bx"] <= r["x"] <= r["bx"] + r["bw"] and r["by"] <= r["y"] <= r["by"] + r["bh"]


checks = [
    ("① 进入窗口", 1.2, "visible", True, "应可见"),
    ("② 贴边抖动 1.5s", 3.0, "visible", True, "不该隐藏"),
    ("③④ 移到窗外", 4.8, "visible", False, "应隐藏"),
    ("⑤ 快速划过 70ms", 5.8, "visible", False, "不该弹出"),
    ("⑥ 慢速进入停留", 7.2, "visible", True, "应出现"),
    ("⑦ 又移到窗外", 8.2, "visible", False, "应隐藏"),
    ("⑧ 边界外抖动 1s", 10.0, "visible", False, "不该弹出"),
    ("⑨ 移进窗口抖动", 12.0, "visible", True, "应被唤回"),
]

print(f"共 {len(rows)} 条采样，覆盖 t={rows[0]['t']}~{rows[-1]['t']}ms\n")
ok = 0
for label, st, _field, expect, note in checks:
    r = at(st)
    got = r["visible"]
    good = got == expect
    ok += 1 if good else 0
    print(f"{label:16s} 实际 t={r['t']:>6} cur=({r['x']},{r['y']}) 在窗内={str(inside_of(r)):5s} "
          f"visible={str(got):5s} 期望={str(expect):5s} {'PASS' if good else 'FAIL'}  ({note})")

print(f"\n{ok}/{len(checks)} 通过")
