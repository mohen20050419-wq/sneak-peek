"""状态机回归：贴边抖动 / 快速划过 / 边界停驻 / Alt-Tab 后唤回"""
import ctypes
import re
import sys
import time

u = ctypes.windll.user32


class POINT(ctypes.Structure):
    _fields_ = [("x", ctypes.c_int), ("y", ctypes.c_int)]


def get_pos():
    p = POINT()
    u.GetCursorPos(ctypes.byref(p))
    return p.x, p.y


def set_pos(x, y):
    u.SetCursorPos(int(x), int(y))


def read_bounds(path):
    pat = re.compile(r"bounds=(-?\d+),(-?\d+),(\d+),(\d+)")
    last = None
    with open(path, "r", encoding="utf-8", errors="ignore") as f:
        for line in f:
            m = pat.search(line)
            if m:
                last = tuple(int(m.group(i)) for i in range(1, 5))
    return last


def jitter(x, y, ms, step=4):
    """在两个点之间来回晃动，模拟"手在鼠标上没动但有微小移动" """
    t0 = time.time()
    flag = False
    while (time.time() - t0) * 1000 < ms:
        set_pos(x + (step if flag else 0), y)
        flag = not flag
        time.sleep(0.05)


log = sys.argv[1]
b = None
for _ in range(80):
    b = read_bounds(log)
    if b:
        break
    time.sleep(0.2)
if not b:
    print("FAIL: 读不到窗口位置")
    sys.exit(1)

bx, by, bw, bh = b
cx, cy = bx + bw // 2, by + bh // 2
edge_x = bx + bw - 2          # 右边缘（勉强还在窗内）
out_x = bx + bw + 4           # 右边缘外 4px（在热区内，但在窗外）
far = (60, 60)
orig = get_pos()
print(f"窗口={b} 中心={cx},{cy} 边缘={edge_x} 外侧={out_x}")

steps = []


def at(t, fn, label):
    steps.append((t, fn, label))


at(0.0, lambda: set_pos(cx, cy), "① 进入窗口（armed）")
at(1.4, lambda: jitter(edge_x, cy, 1500), "② 贴着右边缘抖动 1.5s —— 不应隐藏")
at(3.2, lambda: set_pos(out_x, cy), "③ 移到边缘外 4px —— 应立即隐藏")
at(4.6, lambda: set_pos(*far), "④ 移远（离开热区）")
at(5.4, lambda: (set_pos(cx, cy), time.sleep(0.07), set_pos(*far)), "⑤ 快速划过 70ms —— 不应出现")
at(6.6, lambda: set_pos(cx, cy), "⑥ 慢速进入并停留 —— 应出现")
at(7.6, lambda: set_pos(out_x, cy), "⑦ 再移到边缘外 —— 应隐藏")
at(8.8, lambda: jitter(out_x, cy, 1000), "⑧ 停在边界外抖动 1s —— 不应弹出")
at(10.2, lambda: jitter(cx, cy, 1200), "⑨ 直接移进窗口内抖动 —— 应被唤回（原逻辑此处卡死）")

t0 = time.time()
for t, fn, label in steps:
    wait = t - (time.time() - t0)
    if wait > 0:
        time.sleep(wait)
    fn()
    print(f"{time.time()-t0:5.1f}s {label}")

set_pos(*orig)
print("光标已还原")
