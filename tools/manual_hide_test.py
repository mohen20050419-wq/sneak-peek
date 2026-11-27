"""回归测试：手动隐藏后，鼠标划回原位置不应唤出；自动隐藏仍应能被鼠标唤回。"""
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


def read_bounds(log_path):
    pat = re.compile(r"bounds=(-?\d+),(-?\d+),(\d+),(\d+)")
    last = None
    with open(log_path, "r", encoding="utf-8", errors="ignore") as f:
        for line in f:
            m = pat.search(line)
            if m:
                last = tuple(int(m.group(i)) for i in range(1, 5))
    return last


log = sys.argv[1]
b = None
for _ in range(60):
    b = read_bounds(log)
    if b:
        break
    time.sleep(0.25)
if not b:
    print("FAIL: no bounds")
    sys.exit(1)

bx, by, bw, bh = b
cx, cy = bx + bw // 2, by + bh // 2
orig = get_pos()
print(f"window={b} center={cx},{cy}")

steps = [
    (0.3, (cx, cy), "进入窗口"),
    (1.6, (cx, cy), "等待手动隐藏(JS)"),
    (3.0, (40, 40), "移开"),
    (4.5, (cx, cy), "★手动隐藏后回原位"),
    (6.0, (40, 40), "再移开"),
    (7.0, (cx, cy), "★再次回原位"),
    (8.5, (40, 40), "移开等待JS显示"),
    (12.6, (cx, cy), "显示后进入窗口"),
    (13.6, (40, 40), "移出触发自动隐藏"),
    (15.2, (cx, cy), "★自动隐藏后回原位"),
    (16.6, (40, 40), "收尾"),
]
t0 = time.time()
for at, pos, label in steps:
    wait = at - (time.time() - t0)
    if wait > 0:
        time.sleep(wait)
    set_pos(*pos)
    print(f"t={time.time()-t0:5.1f}s {label}")

set_pos(*orig)
print("cursor restored")
