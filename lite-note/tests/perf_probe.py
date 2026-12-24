"""Lite Note 性能基线/复测探针（同口径，纯标准库）。

用法：python tests/perf_probe.py --exe <lite-note.exe 绝对路径> [--runs 6]
测量：
  1. 冷启动到全局快捷键首次能唤起搜索窗的耗时（用户感知的启动就绪时间）
  2. 连续多次按全局快捷键唤起搜索窗的平均耗时
  3. 后台空闲时的进程工作集内存与 CPU 增量
  4. 可执行文件字节数
"""
import argparse
import ctypes
import json
import os
import subprocess
import time
from ctypes import wintypes

u = ctypes.windll.user32
k = ctypes.windll.kernel32
ps = ctypes.windll.psapi

u.IsWindowVisible.argtypes = [wintypes.HWND]
u.GetWindowTextW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
u.GetWindowTextW.restype = ctypes.c_int
u.GetWindowThreadProcessId.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.DWORD)]
u.PostMessageW.argtypes = [wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM]
u.keybd_event.argtypes = [ctypes.c_ubyte, ctypes.c_ubyte, wintypes.DWORD, ctypes.c_size_t]

k.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
k.OpenProcess.restype = wintypes.HANDLE
k.CloseHandle.argtypes = [wintypes.HANDLE]
k.TerminateProcess.argtypes = [wintypes.HANDLE, wintypes.UINT]
k.GetProcessTimes.argtypes = [wintypes.HANDLE, ctypes.POINTER(wintypes.FILETIME),
                               ctypes.POINTER(wintypes.FILETIME), ctypes.POINTER(wintypes.FILETIME),
                               ctypes.POINTER(wintypes.FILETIME)]
ps.GetProcessMemoryInfo.argtypes = [wintypes.HANDLE, ctypes.c_void_p, wintypes.DWORD]

WM_CLOSE = 0x0010
VK_CONTROL, VK_MENU, VK_K = 0x11, 0x12, 0x4B
KEYEVENTF_KEYUP = 0x0002


class PROCESS_MEMORY_COUNTERS(ctypes.Structure):
    _fields_ = [("cb", wintypes.DWORD), ("PageFaultCount", wintypes.DWORD),
                ("PeakWorkingSetSize", ctypes.c_size_t), ("WorkingSetSize", ctypes.c_size_t),
                ("QuotaPagedPoolUsage", ctypes.c_size_t), ("QuotaNonPagedPoolUsage", ctypes.c_size_t),
                ("PagefileUsage", ctypes.c_size_t), ("PeakPagefileUsage", ctypes.c_size_t)]


def pids_of_image(image="lite-note.exe"):
    out = subprocess.run(["tasklist", "/FI", f"IMAGENAME eq {image}", "/FO", "CSV", "/NH"],
                         capture_output=True).stdout.decode("gbk", "ignore")
    found = []
    for line in out.splitlines():
        parts = [p.strip().strip('"') for p in line.split('","')]
        if len(parts) >= 2 and parts[1].isdigit():
            found.append(int(parts[1]))
    return set(found)


def windows_of(pid, title_substr=None):
    res = []
    buf = ctypes.create_unicode_buffer(512)

    @ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
    def cb(hwnd, _):
        wpid = wintypes.DWORD()
        u.GetWindowThreadProcessId(hwnd, ctypes.byref(wpid))
        if wpid.value == pid and u.IsWindowVisible(hwnd):
            u.GetWindowTextW(hwnd, buf, 512)
            title = buf.value
            if title_substr is None or title_substr.lower() in title.lower():
                res.append((hwnd, title))
        return True

    u.EnumWindows(cb, 0)
    return res


def press_hotkey():
    u.keybd_event(VK_CONTROL, 0, 0, 0)
    u.keybd_event(VK_MENU, 0, 0, 0)
    u.keybd_event(VK_K, 0, 0, 0)
    time.sleep(0.04)
    u.keybd_event(VK_K, 0, KEYEVENTF_KEYUP, 0)
    u.keybd_event(VK_MENU, 0, KEYEVENTF_KEYUP, 0)
    u.keybd_event(VK_CONTROL, 0, KEYEVENTF_KEYUP, 0)


def working_set_mb(pid):
    out = subprocess.run(["tasklist", "/FI", f"PID eq {pid}", "/FO", "CSV", "/NH"],
                         capture_output=True).stdout.decode("gbk", "ignore")
    for line in out.splitlines():
        parts = [p.strip().strip('"') for p in line.split('","')]
        if len(parts) >= 5 and parts[1] == str(pid):
            mem = parts[4].replace(",", "").replace(" K", "").strip()
            if mem.isdigit():
                return round(int(mem) / 1024, 2)
    return 0.0


def proc_stats(pid):
    h = k.OpenProcess(0x0400, False, pid)  # PROCESS_QUERY_INFORMATION
    if not h:
        return None
    try:
        ft = [wintypes.FILETIME() for _ in range(4)]
        k.GetProcessTimes(h, ctypes.byref(ft[0]), ctypes.byref(ft[1]),
                          ctypes.byref(ft[2]), ctypes.byref(ft[3]))
        cpu = (ft[2].dwHighDateTime << 32 | ft[2].dwLowDateTime) + \
              (ft[3].dwHighDateTime << 32 | ft[3].dwLowDateTime)
        return {"working_set_mb": working_set_mb(pid), "cpu_100ns": cpu}
    finally:
        k.CloseHandle(h)


def wait_spotlight(pid, timeout_s=1.5):
    t0 = time.perf_counter()
    while time.perf_counter() - t0 < timeout_s:
        if windows_of(pid, "Lite Note Search"):
            return (time.perf_counter() - t0) * 1000
        time.sleep(0.01)
    return None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--exe", required=True)
    ap.add_argument("--runs", type=int, default=6)
    args = ap.parse_args()
    exe = os.path.abspath(args.exe)
    assert os.path.isfile(exe), exe

    # 单实例约束：先结束可能残留的测试实例
    for old in pids_of_image():
        ho = k.OpenProcess(0x0001, False, old)
        if ho:
            k.TerminateProcess(ho, 0)
            k.CloseHandle(ho)
    time.sleep(0.4)
    before = pids_of_image()
    # 经资源管理器启动，确保目标进程脱离当前代理作业对象（否则 WebView2 初始化会卡住）
    pid = None
    t_launch = time.perf_counter()
    for attempt in range(3):
        ctypes.windll.shell32.ShellExecuteW(None, "open", "explorer.exe", f'"{exe}"', None, 1)
        for _ in range(60):
            time.sleep(0.05)
            new = pids_of_image() - before
            if new:
                pid = max(new)
                break
        if pid is not None:
            break
    if pid is None:
        raise RuntimeError("未能启动进程")

    ready_ms = None
    for attempt in range(120):
        press_hotkey()
        ms = wait_spotlight(pid, 0.35)
        if ms is not None:
            ready_ms = (time.perf_counter() - t_launch) * 1000
            break
        time.sleep(0.05)
    if ready_ms is None:
        raise RuntimeError("全局快捷键未能唤起搜索窗")

    # 先收起搜索窗，再测连续唤起
    press_hotkey()
    time.sleep(0.25)
    pops = []
    for _ in range(args.runs):
        press_hotkey()
        ms = wait_spotlight(pid, 1.5)
        if ms is None:
            raise RuntimeError("连续唤起失败")
        pops.append(round(ms, 1))
        press_hotkey()
        time.sleep(0.25)

    s0 = proc_stats(pid)
    time.sleep(5)
    s1 = proc_stats(pid)
    idle_cpu_pct = round((s1["cpu_100ns"] - s0["cpu_100ns"]) / 1e7 / 5 * 100, 3)

    # 正常退出：向可见窗口发 WM_CLOSE（主窗口有 CloseRequested 拦截，会收进托盘，故走托盘菜单退出）
    # 这里直接结束进程以不影响用户数据文件；性能探针只作测量，不修改数据
    hp = k.OpenProcess(0x0001, False, pid)
    if hp:
        k.TerminateProcess(hp, 0)
        k.CloseHandle(hp)
    time.sleep(0.3)
    # 鼠标划过通知区，触发系统清理已结束进程的托盘图标
    u.SetCursorPos(1260, 1050)
    time.sleep(0.05)
    u.SetCursorPos(700, 500)

    result = {
        "exe_bytes": os.path.getsize(exe),
        "cold_ready_ms": round(ready_ms, 1),
        "spotlight_pop_ms": pops,
        "spotlight_pop_avg_ms": round(sum(pops) / len(pops), 1),
        "idle_working_set_mb": s1["working_set_mb"],
        "idle_cpu_pct_5s": idle_cpu_pct,
    }
    print(json.dumps(result, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
