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
bx = by = bw = bh = None
for _ in range(60):
    b = read_bounds(log)
    if b:
        bx, by, bw, bh = b
        break
    time.sleep(0.25)

if bx is None:
    print("FAIL: no bounds in log")
    sys.exit(1)

orig = get_pos()
print(f"origin={orig[0]},{orig[1]} window={bx},{by},{bw},{bh}")

set_pos(bx + bw // 2, by + bh // 2)
time.sleep(1.3)
print("step1 inside")

set_pos(40, 40)
time.sleep(1.6)
print("step2 away")

set_pos(bx + 3, by + 3)
time.sleep(1.6)
print("step3 back")

set_pos(40, 40)
time.sleep(1.4)
print("step4 away again")

set_pos(bx + bw // 2, by + bh // 2)
time.sleep(1.2)
print("step5 inside again")

set_pos(orig[0], orig[1])
print("cursor restored")
