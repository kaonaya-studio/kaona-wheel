#!/usr/bin/env python3
# Kaona Wheel v2.5.0 — Native Linux (Ubuntu X11 & Wayland) Daemon
# Supports:
#   - Global Dual-Trigger (Mouse5 / Mouse4 / MiddleClick / Alt+Space / F14 / Custom Chords) + Wheel V & Horizontal Thumb Wheel via /dev/input/event* (evdev)
#   - Per-Application Mouse Button Remapping (Mouse4 / Mouse5 / MiddleClick) + Live Macro Recording & Playback
#   - Relative virtual wheel coordinates (dx, dy) working natively on both X11 AND Wayland
#   - Logitech MX Master 3 / 3S HID++ 2.0 direct Thumb Gesture Button diversion & DPI Configuration (/dev/hidraw*)
#   - PipeWire / PulseAudio (wpctl / pactl) volume, mute, device switching & per-app audio mixer
#   - MPRIS2 Now Playing (playerctl) with album artwork (thumbnailDataUrl) & pinned player follow-up
#   - Active window detection, fullscreen game detection, open windows, confidential clipboard & Excluded Apps blacklist

import base64
import errno
import glob
import json
import math
import mimetypes
import os
import re
import select
import shutil
import sqlite3
import struct
import subprocess
import sys
import tempfile
import threading
import time
import urllib.parse

LOCK = threading.Lock()
RECORD_LOCK = threading.Lock()

STATE = {
    "parent_pid": 0,
    "paused": False,
    "wheel_open": False,
    "wheel_locked": False,
    "typing_in_tool": False,
    "capturing_trigger": False,
    "trigger_kind": "key",
    "trigger_mouse_button": "Mouse5",
    "trigger_key": "Space",
    "trigger_ctrl": False,
    "trigger_alt": True,
    "trigger_shift": False,
    "trigger_win": False,
    "secondary_enabled": False,
    "secondary_kind": "mouse",
    "secondary_mouse_button": "Mouse5",
    "secondary_key": "F14",
    "secondary_ctrl": False,
    "secondary_alt": False,
    "secondary_shift": False,
    "secondary_win": False,
    "pause_in_fullscreen": True,
    "thumb_chords_enabled": False,
    "excluded_exes": set(),
    "button_remaps": [],
    "is_held": False,
    "held_source": "",
    "left_btn_down": False,
    "drop_drag_active": False,
    "suppress_trigger_until": 0.0,
    "origin_x": 960,
    "origin_y": 540,
    "virtual_dx": 0.0,
    "virtual_dy": 0.0,
    "last_move_emit": 0.0,
    "recording_macro": False,
    "record_moves": False,
    "recorded_steps": [],
    "record_last_ts": 0.0,
    "record_last_move_ts": 0.0,
    "record_start_x": 960,
    "record_start_y": 540,
    "macro_running": False,
    "macro_abort": False,
    "active_macro_id": "",
    "ghost_wids": set(),
    "pinned_player": "",
    "cached_terminal_children": {},
    "inhibit_proc": None,
}

# Linux input-event-codes.h constants
EV_SYN = 0x00
EV_KEY = 0x01
EV_REL = 0x02

REL_X = 0x00
REL_Y = 0x01
REL_HWHEEL = 0x06
REL_WHEEL = 0x08

BTN_LEFT = 0x110     # 272
BTN_RIGHT = 0x111    # 273
BTN_MIDDLE = 0x112   # 274
BTN_SIDE = 0x113     # 275 (Mouse4 / Back)
BTN_EXTRA = 0x114    # 276 (Mouse5 / Forward)

KEY_ESC = 1
KEY_1 = 2
KEY_9 = 10
KEY_BACKSPACE = 14
KEY_TAB = 15
KEY_E = 18
KEY_ENTER = 28
KEY_LEFTCTRL = 29
KEY_LEFTSHIFT = 42
KEY_SLASH = 53
KEY_RIGHTSHIFT = 54
KEY_LEFTALT = 56
KEY_SPACE = 57
KEY_RIGHTCTRL = 97
KEY_RIGHTALT = 100
KEY_UP = 103
KEY_LEFT = 105
KEY_RIGHT = 106
KEY_DOWN = 108
KEY_DELETE = 111
KEY_LEFTMETA = 125
KEY_RIGHTMETA = 126
KEY_F13 = 183
KEY_F14 = 184
KEY_F15 = 185

LINUX_KEY_MAP = {
    "SPACE": KEY_SPACE,
    "TAB": KEY_TAB,
    "BACKSPACE": KEY_BACKSPACE,
    "DELETE": KEY_DELETE,
    "ENTER": KEY_ENTER,
    "RETURN": KEY_ENTER,
    "ESCAPE": KEY_ESC,
    "ESC": KEY_ESC,
    "F13": KEY_F13,
    "F14": KEY_F14,
    "F15": KEY_F15,
    "F1": 59, "F2": 60, "F3": 61, "F4": 62, "F5": 63, "F6": 64,
    "F7": 65, "F8": 66, "F9": 67, "F10": 68, "F11": 87, "F12": 88,
    "1": 2, "2": 3, "3": 4, "4": 5, "5": 6, "6": 7, "7": 8, "8": 9, "9": 10, "0": 11,
    "Q": 16, "W": 17, "E": 18, "R": 19, "T": 20, "Y": 21, "U": 22, "I": 23, "O": 24, "P": 25,
    "A": 30, "S": 31, "D": 32, "F": 33, "G": 34, "H": 35, "J": 36, "K": 37, "L": 38,
    "Z": 44, "X": 45, "C": 46, "V": 47, "B": 48, "N": 49, "M": 50,
    "`": 41,
    "ARROWUP": KEY_UP, "ARROWDOWN": KEY_DOWN, "ARROWLEFT": KEY_LEFT, "ARROWRIGHT": KEY_RIGHT,
}
LINUX_CODE_TO_NAME = {v: k.title() if len(k) > 2 else k for k, v in LINUX_KEY_MAP.items()}

EVENT_FORMAT = "llHHi"
EVENT_SIZE = struct.calcsize(EVENT_FORMAT)


def normalize_exe_token(raw: str) -> str:
    s = str(raw or "").strip().lower()
    if "/" in s:
        s = s.rsplit("/", 1)[-1]
    if "\\" in s:
        s = s.rsplit("\\", 1)[-1]
    if s.endswith(".exe"):
        s = s[:-4]
    if s.endswith(".app"):
        s = s[:-4]
    return s


def emit(payload: dict):
    with LOCK:
        sys.stdout.write(json.dumps(payload, ensure_ascii=False) + "\n")
        sys.stdout.flush()


def run_cmd(args, timeout=1.5) -> str:
    try:
        res = subprocess.run(args, capture_output=True, text=True, timeout=timeout)
        return res.stdout.strip()
    except Exception:
        return ""


def get_cursor_pos():
    if shutil.which("xdotool"):
        out = run_cmd(["xdotool", "getmouselocation", "--shell"], timeout=0.35)
        x, y = 960, 540
        for line in out.splitlines():
            if line.startswith("X="):
                x = int(line[2:])
            elif line.startswith("Y="):
                y = int(line[2:])
        return x, y
    return 960, 540


def list_child_process_names(root_pid: int) -> list:
    if root_pid <= 0:
        return []
    ps_out = run_cmd(["ps", "-eo", "pid=,ppid=,comm="], timeout=0.8)
    by_parent = {}
    for line in ps_out.splitlines():
        parts = line.strip().split(None, 2)
        if len(parts) < 3:
            continue
        try:
            pid = int(parts[0])
            ppid = int(parts[1])
        except ValueError:
            continue
        comm = os.path.basename(parts[2].strip()).lower()
        by_parent.setdefault(ppid, []).append((pid, comm))

    found = []
    queue = [(root_pid, 0)]
    visited = {root_pid}
    while queue:
        cur, depth = queue.pop(0)
        if depth >= 5:
            continue
        for child_pid, comm in by_parent.get(cur, []):
            if child_pid in visited:
                continue
            visited.add(child_pid)
            if comm not in found:
                found.append(comm)
            queue.append((child_pid, depth + 1))
    return found


def is_terminal_exe(exe_name: str) -> bool:
    low = normalize_exe_token(exe_name)
    return low in {
        "gnome-terminal-server",
        "gnome-terminal",
        "kitty",
        "alacritty",
        "wezterm-gui",
        "wezterm",
        "konsole",
        "xfce4-terminal",
        "tilix",
        "ghostty",
        "warp-terminal",
        "foot",
    }


def inspect_active_window(include_children: bool = False) -> dict:
    if shutil.which("xdotool"):
        wid = run_cmd(["xdotool", "getactivewindow"], timeout=0.35)
        if wid:
            title = run_cmd(["xdotool", "getwindowname", wid], timeout=0.35)
            pid_str = run_cmd(["xdotool", "getwindowpid", wid], timeout=0.35)
            pid = int(pid_str) if pid_str.isdigit() else 0
            exe_name = ""
            exe_path = ""
            is_fullscreen = False
            if pid > 0 and os.path.exists(f"/proc/{pid}/exe"):
                try:
                    exe_path = os.readlink(f"/proc/{pid}/exe")
                    exe_name = os.path.basename(exe_path).lower()
                except Exception:
                    pass
            if STATE["pause_in_fullscreen"] and shutil.which("xprop"):
                wm_state = run_cmd(["xprop", "-id", wid, "_NET_WM_STATE"], timeout=0.25)
                if "_NET_WM_STATE_FULLSCREEN" in wm_state:
                    is_fullscreen = True

            children = []
            if pid > 0:
                if include_children:
                    children = list_child_process_names(pid)
                    STATE["cached_terminal_children"][pid] = children
                elif is_terminal_exe(exe_name):
                    children = STATE["cached_terminal_children"].get(pid, [])

                    def _refresh_bg(target_pid: int):
                        STATE["cached_terminal_children"][target_pid] = list_child_process_names(target_pid)

                    threading.Thread(target=_refresh_bg, args=(pid,), daemon=True).start()

            return {
                "hwnd": int(wid) if wid.isdigit() else 0,
                "pid": pid,
                "exeName": exe_name,
                "exePath": exe_path,
                "title": title,
                "childExes": children,
                "isFullscreen": is_fullscreen,
            }
    return {"hwnd": 0, "pid": 0, "exeName": "", "exePath": "", "title": "", "childExes": [], "isFullscreen": False}


def should_skip_trigger(fg: dict) -> bool:
    exe = normalize_exe_token(fg.get("exeName", ""))
    if exe and exe in STATE["excluded_exes"]:
        return True
    if STATE["pause_in_fullscreen"] and fg.get("isFullscreen"):
        non_games = {
            "firefox", "chrome", "google-chrome", "chromium", "brave", "microsoft-edge", "librewolf",
            "code", "cursor", "antigravity", "claude", "nautilus", "dolphin", "thunar",
            "gnome-terminal-server", "kitty", "alacritty", "wezterm-gui", "ghostty", "kaona-wheel"
        }
        if exe and exe not in non_games:
            return True
    return False


def get_audio_state():
    if shutil.which("wpctl"):
        out = run_cmd(["wpctl", "get-volume", "@DEFAULT_AUDIO_SINK@"])
        muted = "MUTED" in out
        try:
            num = float(out.split(":")[1].strip().split()[0])
            return int(round(num * 100)), muted
        except Exception:
            pass
    if shutil.which("pactl"):
        vol_out = run_cmd(["pactl", "get-sink-volume", "@DEFAULT_SINK@"])
        mute_out = run_cmd(["pactl", "get-sink-mute", "@DEFAULT_SINK@"])
        muted = "yes" in mute_out.lower()
        for tok in vol_out.split():
            if tok.endswith("%"):
                try:
                    return max(0, min(100, int(tok[:-1]))), muted
                except Exception:
                    pass
    return 50, False


def set_system_volume(vol: int):
    v = max(0, min(100, int(vol)))
    if shutil.which("wpctl"):
        subprocess.Popen(["wpctl", "set-volume", "@DEFAULT_AUDIO_SINK@", f"{v}%"])
    elif shutil.which("pactl"):
        subprocess.Popen(["pactl", "set-sink-volume", "@DEFAULT_SINK@", f"{v}%"])


def toggle_system_mute():
    if shutil.which("wpctl"):
        run_cmd(["wpctl", "set-mute", "@DEFAULT_AUDIO_SINK@", "toggle"])
    elif shutil.which("pactl"):
        run_cmd(["pactl", "set-sink-mute", "@DEFAULT_SINK@", "toggle"])
    return get_audio_state()


def toggle_mic_mute() -> bool:
    if shutil.which("wpctl"):
        run_cmd(["wpctl", "set-mute", "@DEFAULT_AUDIO_SOURCE@", "toggle"])
        out = run_cmd(["wpctl", "get-volume", "@DEFAULT_AUDIO_SOURCE@"])
        return "MUTED" in out
    if shutil.which("pactl"):
        run_cmd(["pactl", "set-source-mute", "@DEFAULT_SOURCE@", "toggle"])
        out = run_cmd(["pactl", "get-source-mute", "@DEFAULT_SOURCE@"])
        return "yes" in out.lower()
    return False


def list_pactl_devices():
    outputs, inputs = [], []
    if not shutil.which("pactl"):
        return outputs, inputs

    default_sink = run_cmd(["pactl", "get-default-sink"])
    default_source = run_cmd(["pactl", "get-default-source"])

    for raw_line in run_cmd(["pactl", "list", "short", "sinks"]).splitlines():
        parts = raw_line.split("\t")
        if len(parts) >= 2:
            sink_name = parts[1].strip()
            outputs.append({
                "id": sink_name,
                "name": sink_name,
                "flow": "render",
                "isDefault": sink_name == default_sink,
            })

    for raw_line in run_cmd(["pactl", "list", "short", "sources"]).splitlines():
        parts = raw_line.split("\t")
        if len(parts) >= 2 and ".monitor" not in parts[1]:
            src_name = parts[1].strip()
            inputs.append({
                "id": src_name,
                "name": src_name,
                "flow": "capture",
                "isDefault": src_name == default_source,
            })
    return outputs, inputs


# ─── Bluetooth audio outputs (parity with describe_bluetooth_outputs on Windows) ───
# PulseAudio / PipeWire only show a Bluetooth sink while the headset is connected; the
# sink says it is Bluetooth (device.bus, api.bluez5.address, bluez_* name). Paired but
# disconnected headsets come from bluetoothctl. States use the Windows values:
# 1 active, 2 connected without an audio output (profile off), 8 unplugged (paired,
# not connected). `ksReachable` stays False: no driver reconnect request on Linux.

LINUX_AUDIO_STATE_ACTIVE = 1
LINUX_AUDIO_STATE_NO_OUTPUT = 2
LINUX_AUDIO_STATE_UNPLUGGED = 8
BT_ADDRESS_RE = re.compile(r"^[0-9A-Fa-f]{2}(?::[0-9A-Fa-f]{2}){5}$")


def run_cmd_c(args, timeout=1.5) -> str:
    """run_cmd with English output (pactl and bluetoothctl translate their labels)."""
    try:
        env = dict(os.environ, LC_ALL="C", LANG="C")
        res = subprocess.run(args, capture_output=True, text=True, timeout=timeout, env=env)
        return res.stdout.strip()
    except Exception:
        return ""


def normalize_audio_name(s) -> str:
    """Bluetooth and audio names may use different apostrophes ("Lucas's" / "Lucas’s")."""
    return str(s or "").replace("’", "'").replace("‘", "'").replace(" ", " ").strip()


def bluetooth_output_score(name) -> int:
    """Prefers the stereo (A2DP) output over the hands-free (HFP/HSP) one, as on Windows."""
    n = str(name or "").lower()
    score = 0
    if "stereo" in n or "stéréo" in n or "a2dp" in n:
        score += 2
    if any(h in n for h in ("hands-free", "hands free", "handsfree", "mains libres", "mains-libres", "ag audio", "headset_head_unit", "headset-head-unit", "hsp", "hfp")):
        score -= 3
    return score


def parse_pactl_sinks_long(text) -> list:
    """`LC_ALL=C pactl list sinks` -> [{name, description, state, isBluetooth, address}]."""
    sinks = []
    cur = None
    for line in str(text or "").splitlines():
        if re.match(r"^Sink #\d+\s*$", line):
            cur = {"name": "", "description": "", "state": "", "isBluetooth": False, "address": ""}
            sinks.append(cur)
            continue
        if cur is None:
            continue
        stripped = line.strip()
        m = re.match(r"^(State|Name|Description):\s*(.*)$", stripped)
        if m and not cur[m.group(1).lower()]:
            cur[m.group(1).lower()] = m.group(2).strip()
            continue
        m = re.match(r'^device\.bus\s*=\s*"([^"]*)"$', stripped)
        if m and m.group(1).lower() == "bluetooth":
            cur["isBluetooth"] = True
            continue
        m = re.match(r'^(?:api\.bluez5\.address|device\.string)\s*=\s*"([^"]*)"$', stripped)
        if m and BT_ADDRESS_RE.match(m.group(1)):
            cur["address"] = m.group(1).upper()
            cur["isBluetooth"] = True
    for s in sinks:
        m = re.match(r"^bluez_(?:output|sink)\.([0-9A-Fa-f]{2}(?:_[0-9A-Fa-f]{2}){5})", s["name"])
        if m:
            s["isBluetooth"] = True
            if not s["address"]:
                s["address"] = m.group(1).replace("_", ":").upper()
    return [s for s in sinks if s["name"]]


def parse_bluetoothctl_devices(text) -> list:
    """`bluetoothctl devices Paired` -> [(address, name)]; ignores prompts and [CHG] lines."""
    out = []
    for line in str(text or "").splitlines():
        m = re.match(r"^\s*Device\s+([0-9A-Fa-f:]{17})\s+(.+?)\s*$", line)
        if m and BT_ADDRESS_RE.match(m.group(1)):
            out.append((m.group(1).upper(), m.group(2)))
    return out


def parse_bluetoothctl_info(text) -> dict:
    """`bluetoothctl info <address>` -> {connected, audio}."""
    raw = str(text or "")
    connected = bool(re.search(r"^\s*Connected:\s*yes\s*$", raw, re.M | re.I))
    audio = bool(
        re.search(r"^\s*Icon:\s*audio-", raw, re.M | re.I)
        or re.search(r"UUID:\s*(?:Audio Sink|Headset|Handsfree)\b", raw, re.I)
        or re.search(r"\((?:0000110b|0000111e|00001108)-", raw, re.I)
    )
    return {"connected": connected, "audio": audio}


def list_bluetooth_paired(run=None) -> list:
    run = run or run_cmd_c
    raw = run(["bluetoothctl", "devices", "Paired"])
    devices = parse_bluetoothctl_devices(raw)
    if not devices:
        # BlueZ before 5.65 has no "devices Paired".
        devices = parse_bluetoothctl_devices(run(["bluetoothctl", "paired-devices"]))
    return devices


def describe_linux_bluetooth_outputs(name_key, run=None, which=None) -> list:
    """Read-only diagnostics, same shape as Windows (name, state, score, ksReachable). Changes nothing."""
    run = run or run_cmd_c
    which = which or shutil.which
    key = normalize_audio_name(name_key).lower()
    if not key:
        return []
    found = []
    present = set()
    if which("pactl"):
        default_sink = run(["pactl", "get-default-sink"])
        for s in parse_pactl_sinks_long(run(["pactl", "list", "sinks"])):
            label = s["description"] or s["name"]
            if key not in normalize_audio_name(label).lower() and key not in s["name"].lower():
                continue
            found.append({
                "id": s["name"],
                "name": label,
                "state": LINUX_AUDIO_STATE_ACTIVE,
                "score": bluetooth_output_score(label + " " + s["name"]),
                "ksReachable": False,
                "isBluetooth": s["isBluetooth"],
                "isDefault": s["name"] == default_sink,
                "running": s["state"].upper() == "RUNNING",
                "sinkState": s["state"],
                "source": "pactl",
            })
            if s["address"]:
                present.add(s["address"])
    if which("bluetoothctl"):
        for address, name in list_bluetooth_paired(run):
            if address in present or key not in normalize_audio_name(name).lower():
                continue
            info = parse_bluetoothctl_info(run(["bluetoothctl", "info", address]))
            if not info["audio"]:
                continue
            found.append({
                "id": address,
                "name": name,
                "state": LINUX_AUDIO_STATE_NO_OUTPUT if info["connected"] else LINUX_AUDIO_STATE_UNPLUGGED,
                "score": bluetooth_output_score(name),
                "ksReachable": False,
                "isBluetooth": True,
                "isDefault": False,
                "running": False,
                "sinkState": "",
                "source": "bluetoothctl",
            })
    found.sort(key=lambda d: -d["score"])
    return found


def list_linux_bluetooth_outputs(outs=None, sinks=None) -> list:
    """list_bluetooth_devices: Bluetooth sinks, marked connected (a sink only exists while the
    headset is connected). Without a long sink listing, the former rule is kept unchanged."""
    if outs is None:
        outs, _ = list_pactl_devices()
    if sinks is None:
        sinks = parse_pactl_sinks_long(run_cmd_c(["pactl", "list", "sinks"])) if shutil.which("pactl") else []
    default_ids = {d.get("id") for d in outs if d.get("isDefault")}
    devs = [
        {
            "id": s["name"],
            "name": s["description"] or s["name"],
            "connected": True,
            "isDefault": s["name"] in default_ids,
            "isBluetooth": True,
            "isAudio": True,
        }
        for s in sinks if s["isBluetooth"]
    ]
    if devs:
        return devs
    return [
        {"id": d.get("id", ""), "name": d.get("name", ""), "connected": bool(d.get("isDefault")), "isAudio": True}
        for d in outs if "bluez" in str(d.get("id", "")).lower() or "bose" in str(d.get("name", "")).lower()
    ]


def find_linux_sink_id(dev_id, dev_name, outs, sinks) -> str:
    """Sink for connect_bluetooth_device: the id as given, else a name match on the sink name
    (former rule) or on its description (what list_bluetooth_devices now shows)."""
    if dev_id:
        return dev_id
    key = normalize_audio_name(dev_name).lower()
    if not key:
        return ""
    for d in outs:
        if key in str(d.get("name", "")).lower():
            return d.get("id", "")
    for s in sinks:
        if key in normalize_audio_name(s["description"]).lower():
            return s["name"]
    return ""


# ─── Pointer speed read-back (parity with get_mouse_speed on Windows) ───
# set_mouse_speed writes the GNOME speed (speed - 10) / 10, in -1..1 like libinput's
# "Accel Speed". The read goes the other way, on the Windows 1..20 scale (10 = default):
# GNOME settings on GNOME-like desktops and on Wayland, xinput (libinput) on other X11
# desktops, each falling back to the other where it makes sense. xinput is never used on
# Wayland: it only sees the XWayland virtual pointer there.

GNOME_LIKE_DESKTOPS = ("gnome", "ubuntu", "unity", "budgie", "pantheon", "pop", "cosmic", "zorin")


def linux_accel_to_speed(accel):
    try:
        v = float(accel)
    except (TypeError, ValueError):
        return None
    if v != v or v in (float("inf"), float("-inf")):
        return None
    v = max(-1.0, min(1.0, v))
    return max(1, min(20, int(math.floor(10 + v * 10 + 0.5))))


def linux_session_kind(env) -> str:
    t = str(env.get("XDG_SESSION_TYPE") or "").strip().lower()
    if t in ("wayland", "x11"):
        return t
    if env.get("WAYLAND_DISPLAY"):
        return "wayland"
    if env.get("DISPLAY"):
        return "x11"
    return "unknown"


def linux_is_gnome_like(env) -> bool:
    raw = str(env.get("XDG_CURRENT_DESKTOP") or env.get("DESKTOP_SESSION") or "").lower()
    parts = [x.strip() for x in re.split(r"[:;]", raw) if x.strip()]
    return any(any(g in part for g in GNOME_LIKE_DESKTOPS) for part in parts)


def parse_gsettings_double(text):
    m = re.match(r"^\s*(?:double\s+)?(-?\d+(?:\.\d+)?(?:[eE]-?\d+)?)\s*$", str(text or ""))
    return float(m.group(1)) if m else None


def parse_xinput_pointer_ids(text) -> list:
    """`xinput list --short` -> ids of real pointers (slave pointer, not XTEST)."""
    ids = []
    for line in str(text or "").splitlines():
        if "slave" not in line or "pointer" not in line or "XTEST" in line:
            continue
        m = re.search(r"\bid=(\d+)\b", line)
        if m:
            ids.append(m.group(1))
    return ids


def parse_xinput_accel_speed(text):
    m = re.search(r"^\s*libinput Accel Speed \(\d+\):\s*(-?\d+(?:\.\d+)?)\s*$", str(text or ""), re.M)
    return float(m.group(1)) if m else None


def read_linux_mouse_speed(run=None, which=None, env=None):
    """{"speed", "accel", "source"} or None."""
    run = run or run_cmd
    which = which or shutil.which
    env = os.environ if env is None else env
    session = linux_session_kind(env)

    def from_gsettings():
        if not which("gsettings"):
            return None
        return parse_gsettings_double(run(["gsettings", "get", "org.gnome.desktop.peripherals.mouse", "speed"]))

    def from_xinput():
        if session != "x11" or not which("xinput"):
            return None
        for dev_id in parse_xinput_pointer_ids(run(["xinput", "list", "--short"]))[:8]:
            v = parse_xinput_accel_speed(run(["xinput", "list-props", dev_id]))
            if v is not None:
                return v
        return None

    order = [("gsettings", from_gsettings), ("xinput", from_xinput)]
    if session == "x11" and not linux_is_gnome_like(env):
        order.reverse()
    for source, reader in order:
        accel = reader()
        speed = linux_accel_to_speed(accel)
        if speed is not None:
            return {"speed": speed, "accel": accel, "source": source}
    return None


def list_pactl_sessions() -> list:
    if not shutil.which("pactl"):
        return []
    raw = run_cmd(["pactl", "list", "sink-inputs"], timeout=1.2)
    if not raw:
        return []
    sessions = []
    blocks = re.split(r"(?=Sink Input #\d+)", raw)
    for blk in blocks:
        m_id = re.search(r"Sink Input #(\d+)", blk)
        if not m_id:
            continue
        sink_input_id = int(m_id.group(1))
        m_mute = re.search(r"Mute:\s*(yes|no)", blk, re.I)
        muted = bool(m_mute and m_mute.group(1).lower() == "yes")
        m_vol = re.search(r"Volume:.*?(\d+)%", blk)
        vol = int(m_vol.group(1)) if m_vol else 100
        m_pid = re.search(r'application\.process\.id\s*=\s*"(\d+)"', blk)
        pid = int(m_pid.group(1)) if m_pid else sink_input_id
        m_bin = re.search(r'application\.process\.binary\s*=\s*"([^"]+)"', blk)
        exe_name = m_bin.group(1) if m_bin else ""
        m_name = re.search(r'application\.name\s*=\s*"([^"]+)"', blk)
        app_name = m_name.group(1) if m_name else (exe_name or f"Stream {sink_input_id}")
        sessions.append({
            "pid": pid,
            "sinkInputId": sink_input_id,
            "exeName": exe_name,
            "name": app_name,
            "volume": max(0, min(100, vol)),
            "muted": muted,
            "active": not muted,
        })
    return sessions


def set_pactl_app_volume(obj: dict) -> dict:
    sessions = list_pactl_sessions()
    target_pid = int(obj.get("pid") or 0)
    target_exe = normalize_exe_token(obj.get("exeName", ""))
    matched = None
    for s in sessions:
        if target_pid and s["pid"] == target_pid:
            matched = s
            break
        if target_exe and normalize_exe_token(s["exeName"]) == target_exe:
            matched = s
            break
    if not matched and sessions:
        matched = sessions[0]
    if not matched:
        return {"ok": False}

    sid = str(matched["sinkInputId"])
    if obj.get("toggleMute"):
        run_cmd(["pactl", "set-sink-input-mute", sid, "toggle"])
        matched["muted"] = not matched["muted"]
    if "volume" in obj and obj["volume"] is not None:
        v = max(0, min(100, int(obj["volume"])))
        run_cmd(["pactl", "set-sink-input-volume", sid, f"{v}%"])
        matched["volume"] = v
    elif "delta" in obj and obj["delta"]:
        v = max(0, min(100, matched["volume"] + int(obj["delta"])))
        run_cmd(["pactl", "set-sink-input-volume", sid, f"{v}%"])
        matched["volume"] = v
    return {"ok": True, "volume": matched["volume"], "muted": matched["muted"]}


def resolve_art_url(raw_url: str) -> str:
    u = str(raw_url or "").strip()
    if not u:
        return ""
    if u.startswith("http://") or u.startswith("https://") or u.startswith("data:image/"):
        return u
    if u.startswith("file://"):
        local_path = urllib.parse.unquote(u[7:])
        if os.path.isfile(local_path):
            try:
                size = os.path.getsize(local_path)
                if 0 < size <= 1_500_000:
                    mime, _ = mimetypes.guess_type(local_path)
                    mime = mime or "image/jpeg"
                    with open(local_path, "rb") as fp:
                        b64 = base64.b64encode(fp.read()).decode("ascii")
                    return f"data:{mime};base64,{b64}"
            except Exception:
                pass
    return ""


def get_mpris_media() -> dict:
    if not shutil.which("playerctl"):
        return {"hasSession": False, "isPlaying": False, "title": "", "artist": "", "sourceApp": "", "thumbnailDataUrl": ""}

    players_raw = run_cmd(["playerctl", "-l"], timeout=0.6)
    players = [p.strip() for p in players_raw.splitlines() if p.strip()]
    if not players:
        return {"hasSession": False, "isPlaying": False, "title": "", "artist": "", "sourceApp": "", "thumbnailDataUrl": ""}

    chosen = None
    chosen_status = ""
    # Prefer currently Playing player (prioritizing Kaona Music / Spotify)
    sorted_players = sorted(
        players,
        key=lambda p: (0 if ("kaona" in p.lower() or "spotify" in p.lower()) else 1),
    )
    for p in sorted_players:
        st = run_cmd(["playerctl", "-p", p, "status"], timeout=0.4)
        if st == "Playing":
            chosen = p
            chosen_status = st
            STATE["pinned_player"] = p
            break

    if not chosen and STATE["pinned_player"] in players:
        chosen = STATE["pinned_player"]
        chosen_status = run_cmd(["playerctl", "-p", chosen, "status"], timeout=0.4)

    if not chosen:
        chosen = sorted_players[0]
        chosen_status = run_cmd(["playerctl", "-p", chosen, "status"], timeout=0.4)

    if not chosen_status or chosen_status == "Stopped":
        return {"hasSession": False, "isPlaying": False, "title": "", "artist": "", "sourceApp": "", "thumbnailDataUrl": ""}

    meta = run_cmd(
        ["playerctl", "-p", chosen, "metadata", "--format", "{{title}}||{{artist}}||{{mpris:artUrl}}"],
        timeout=0.5,
    )
    parts = meta.split("||")
    title = parts[0] if len(parts) > 0 else ""
    artist = parts[1] if len(parts) > 1 else ""
    art_raw = parts[2] if len(parts) > 2 else ""
    return {
        "hasSession": bool(title),
        "isPlaying": chosen_status == "Playing",
        "title": title,
        "artist": artist,
        "sourceApp": chosen,
        "thumbnailDataUrl": resolve_art_url(art_raw),
    }


def control_mpris_media(action: str):
    if not shutil.which("playerctl"):
        return
    cur = get_mpris_media()
    player = cur.get("sourceApp") or STATE["pinned_player"]
    was_playing = bool(cur.get("isPlaying"))
    m = {"play_pause": "play-pause", "next": "next", "prev": "previous"}.get(action, "play-pause")
    cmd = ["playerctl"] + (["-p", player] if player else []) + [m]
    run_cmd(cmd, timeout=0.8)
    if was_playing and action in ("next", "prev") and player:
        time.sleep(0.12)
        st = run_cmd(["playerctl", "-p", player, "status"], timeout=0.4)
        if st == "Paused":
            run_cmd(["playerctl", "-p", player, "play"], timeout=0.5)
    m_after = get_mpris_media()
    m_after["ev"] = "media_state"
    emit(m_after)


def get_screen_brightness() -> int:
    if shutil.which("brightnessctl"):
        cur = run_cmd(["brightnessctl", "g"], timeout=0.4)
        mx = run_cmd(["brightnessctl", "m"], timeout=0.4)
        if cur.isdigit() and mx.isdigit() and int(mx) > 0:
            return max(5, min(100, int(round(int(cur) * 100 / int(mx)))))
    for bl_dir in glob.glob("/sys/class/backlight/*"):
        try:
            with open(os.path.join(bl_dir, "brightness"), "r") as f1, open(os.path.join(bl_dir, "max_brightness"), "r") as f2:
                cur_v = int(f1.read().strip())
                max_v = int(f2.read().strip())
                if max_v > 0:
                    return max(5, min(100, int(round(cur_v * 100 / max_v))))
        except Exception:
            pass
    return 80


def set_screen_brightness(pct: int):
    v = max(5, min(100, int(pct)))
    if shutil.which("brightnessctl"):
        subprocess.Popen(["brightnessctl", "s", f"{v}%"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        return
    if shutil.which("gdbus"):
        subprocess.Popen([
            "gdbus", "call", "--session",
            "--dest", "org.gnome.SettingsDaemon.Power",
            "--object-path", "/org/gnome/SettingsDaemon/Power",
            "--method", "org.freedesktop.DBus.Properties.Set",
            "org.gnome.SettingsDaemon.Power.Screen", "Brightness", f"<int32 {v}>"
        ], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def list_open_windows(max_count: int = 8) -> list:
    if not shutil.which("wmctrl"):
        return []
    out = []
    seen = set()
    for line in run_cmd(["wmctrl", "-lp"], timeout=0.8).splitlines():
        parts = line.split(None, 4)
        if len(parts) < 5:
            continue
        wid_hex, desk, pid_str, _host, title = parts
        if desk == "-1" or not title or "Kaona Wheel" in title:
            continue
        try:
            wid = int(wid_hex, 16)
            pid = int(pid_str)
        except ValueError:
            continue
        exe_path = ""
        exe_name = ""
        if pid > 0 and os.path.exists(f"/proc/{pid}/exe"):
            try:
                exe_path = os.readlink(f"/proc/{pid}/exe")
                exe_name = os.path.basename(exe_path)
            except Exception:
                pass
        dedup = f"{exe_name.lower()}|{title}"
        if dedup in seen:
            continue
        seen.add(dedup)
        out.append({
            "hwnd": wid,
            "pid": pid,
            "appLabel": exe_name or title[:28],
            "title": title,
            "exeName": exe_name,
            "exePath": exe_path,
        })
        if len(out) >= max_count:
            break
    return out


def pick_screen_color(x: int, y: int):
    if os.environ.get("WAYLAND_DISPLAY") and shutil.which("grim"):
        try:
            proc = subprocess.run(
                ["grim", "-g", f"{x},{y} 1x1", "-t", "ppm", "-"],
                stdout=subprocess.PIPE,
                stderr=subprocess.DEVNULL,
                timeout=0.9,
            )
            data = proc.stdout or b""
            if len(data) >= 12 and data.startswith(b"P6"):
                r, g, b = data[-3], data[-2], data[-1]
                hx = f"#{r:02X}{g:02X}{b:02X}"
                return hx, r, g, b
        except Exception:
            pass
    if shutil.which("import"):
        # ImageMagick 1x1 pixel read on X11
        txt = run_cmd(["import", "-silent", "-window", "root", "-crop", f"1x1+{x}+{y}", "txt:-"], timeout=0.8)
        m = re.search(r"#([0-9A-Fa-f]{6})", txt)
        if m:
            hx = "#" + m.group(1).upper()
            r = int(hx[1:3], 16)
            g = int(hx[3:5], 16)
            b = int(hx[5:7], 16)
            return hx, r, g, b
    return "#2AA6A0", 42, 166, 160


def safe_xdo_key(k):
    """Key name for xdotool, or None. A lone "-" is the minus key; any other
    name that starts with "-" (xdotool would read it as an option) or holds
    whitespace is refused."""
    k = str(k)
    if k == "-":
        return "minus"
    if k == " ":
        return "space"
    if not k or k.startswith("-") or any(c.isspace() for c in k):
        return None
    return k


def send_linux_chord(keys):
    mapped = []
    for k in keys:
        ku = k.upper()
        if ku in ("CTRL", "CONTROL", "PRIMARY"):
            mapped.append("ctrl")
        elif ku in ("ALT", "OPTION"):
            mapped.append("alt")
        elif ku == "SHIFT":
            mapped.append("shift")
        elif ku in ("WIN", "META", "SUPER", "CMD"):
            mapped.append("super")
        elif ku in ("ARROWLEFT", "LEFT"):
            mapped.append("Left")
        elif ku in ("ARROWRIGHT", "RIGHT"):
            mapped.append("Right")
        elif ku in ("ARROWUP", "UP"):
            mapped.append("Up")
        elif ku in ("ARROWDOWN", "DOWN"):
            mapped.append("Down")
        elif ku in ("ENTER", "RETURN"):
            mapped.append("Return")
        elif ku in ("ESCAPE", "ESC"):
            mapped.append("Escape")
        else:
            sk = safe_xdo_key(k)
            if sk is None:
                return
            mapped.append(sk.lower() if len(sk) == 1 else sk)
    if not mapped:
        return
    chord_str = "+".join(mapped)
    if shutil.which("xdotool"):
        subprocess.Popen(["xdotool", "key", "--clearmodifiers", "--", chord_str])
    elif shutil.which("ydotool"):
        subprocess.Popen(["ydotool", "key", chord_str])


def list_xrandr_monitors():
    monitors = []
    if shutil.which("xrandr"):
        out = run_cmd(["xrandr", "--listmonitors"], timeout=0.6)
        for line in out.splitlines():
            # e.g. " 0: +*DP-1 2560/597x1440/336+0+0  DP-1"
            m = re.search(r"(\d+)(?:/\d+)?x(\d+)(?:/\d+)?\+(\d+)\+(\d+)", line)
            if m:
                monitors.append((int(m.group(3)), int(m.group(4)), int(m.group(1)), int(m.group(2))))
    if not monitors and shutil.which("xdpyinfo"):
        dims = run_cmd(["xdpyinfo"], timeout=0.5)
        for line in dims.splitlines():
            if "dimensions:" in line:
                tok = line.split()[1].split("x")
                monitors.append((0, 0, int(tok[0]), int(tok[1])))
                break
    return monitors or [(0, 0, 1920, 1080)]


def get_active_window_geometry():
    if shutil.which("xdotool"):
        wid = run_cmd(["xdotool", "getactivewindow"], timeout=0.35)
        if wid:
            geo = run_cmd(["xdotool", "getwindowgeometry", "--shell", wid], timeout=0.35)
            vals = {}
            for line in geo.splitlines():
                if "=" in line:
                    k, v = line.split("=", 1)
                    if v.lstrip("-").isdigit():
                        vals[k.strip()] = int(v.strip())
            if "X" in vals and "Y" in vals:
                return wid, vals.get("X", 0), vals.get("Y", 0), vals.get("WIDTH", 900), vals.get("HEIGHT", 640)
    return "", 0, 0, 900, 640


def snap_active_window(mode: str):
    if mode == "minimize":
        if shutil.which("xdotool"):
            wid = run_cmd(["xdotool", "getactivewindow"], timeout=0.35)
            if wid:
                subprocess.Popen(["xdotool", "windowminimize", wid])
                return
        if shutil.which("wmctrl"):
            subprocess.Popen(["wmctrl", "-r", ":ACTIVE:", "-b", "add,hidden"])
        return

    if not shutil.which("wmctrl"):
        return

    if mode == "maximize":
        subprocess.Popen(["wmctrl", "-r", ":ACTIVE:", "-b", "remove,hidden"])
        subprocess.Popen(["wmctrl", "-r", ":ACTIVE:", "-b", "add,maximized_vert,maximized_horz"])
        return

    monitors = list_xrandr_monitors()
    _wid, wx, wy, ww, wh = get_active_window_geometry()
    cx, cy = wx + ww // 2, wy + wh // 2

    mon_idx = 0
    for idx, (mx, my, mw, mh) in enumerate(monitors):
        if mx <= cx < mx + mw and my <= cy < my + mh:
            mon_idx = idx
            break

    if mode == "next_monitor":
        if len(monitors) < 2:
            return
        cur_mx, cur_my, cur_mw, cur_mh = monitors[mon_idx]
        nxt_mx, nxt_my, nxt_mw, nxt_mh = monitors[(mon_idx + 1) % len(monitors)]
        rx = max(0.0, min(0.9, (wx - cur_mx) / max(1, cur_mw)))
        ry = max(0.0, min(0.9, (wy - cur_my) / max(1, cur_mh)))
        nw = min(ww, nxt_mw)
        nh = min(wh, nxt_mh)
        nx = min(nxt_mx + nxt_mw - nw, nxt_mx + int(rx * nxt_mw))
        ny = min(nxt_my + nxt_mh - nh, nxt_my + int(ry * nxt_mh))
        subprocess.Popen(["wmctrl", "-r", ":ACTIVE:", "-b", "remove,maximized_vert,maximized_horz"])
        time.sleep(0.03)
        subprocess.Popen(["wmctrl", "-r", ":ACTIVE:", "-e", f"0,{nx},{ny},{nw},{nh}"])
        return

    mx, my, sw, sh = monitors[mon_idx]
    x, y, w, h = mx, my, sw, sh
    if mode == "left":
        w = sw // 2
    elif mode == "right":
        x, w = mx + sw // 2, sw - sw // 2
    elif mode == "top":
        h = sh // 2
    elif mode == "bottom":
        y, h = my + sh // 2, sh - sh // 2
    elif mode == "tl":
        w, h = sw // 2, sh // 2
    elif mode == "tr":
        x, w, h = mx + sw // 2, sw - sw // 2, sh // 2
    elif mode == "bl":
        y, w, h = my + sh // 2, sw // 2, sh - sh // 2
    elif mode == "br":
        x, y, w, h = mx + sw // 2, my + sh // 2, sw - sw // 2, sh - sh // 2
    elif mode == "third_left":
        w = sw // 3
    elif mode == "third_center":
        x, w = mx + sw // 3, sw // 3
    elif mode == "third_right":
        x, w = mx + (sw * 2) // 3, sw - (sw * 2) // 3
    elif mode == "center75":
        w, h = int(sw * 0.75), int(sh * 0.78)
        x, y = mx + (sw - w) // 2, my + (sh - h) // 2

    subprocess.Popen(["wmctrl", "-r", ":ACTIVE:", "-b", "remove,maximized_vert,maximized_horz"])
    time.sleep(0.03)
    subprocess.Popen(["wmctrl", "-r", ":ACTIVE:", "-e", f"0,{x},{y},{w},{h}"])


# ─── LOGITECH MX MASTER 3 / 3S DIRECT HID++ 2.0 ENGINE (UBUNTU) ───
LOGI_VID = 0x046D


def find_logitech_hidraw_devices():
    found = []
    for sys_path in glob.glob("/sys/class/hidraw/hidraw*"):
        uevent_file = os.path.join(sys_path, "device", "uevent")
        if not os.path.exists(uevent_file):
            continue
        try:
            with open(uevent_file, "r", encoding="utf-8", errors="ignore") as fp:
                txt = fp.read()
            if "0000046D:" in txt.upper():
                dev_node = "/dev/" + os.path.basename(sys_path)
                if os.access(dev_node, os.R_OK | os.W_OK):
                    found.append(dev_node)
        except Exception:
            pass
    return found


def hidpp_request(fd, dev_idx, feat_idx, func_id, params=b""):
    payload = bytearray(20)
    payload[0] = 0x11
    payload[1] = dev_idx
    payload[2] = feat_idx
    payload[3] = ((func_id & 0x0F) << 4) | 0x0A
    for i, b in enumerate(params[:16]):
        payload[4 + i] = b
    try:
        os.write(fd, bytes(payload))
        r, _, _ = select.select([fd], [], [], 0.18)
        if r:
            resp = os.read(fd, 64)
            if len(resp) >= 7 and resp[2] == feat_idx:
                return resp
    except Exception:
        pass
    return None


def hidpp_find_feature_index(fd, dev_idx, feature_id):
    hi = (feature_id >> 8) & 0xFF
    lo = feature_id & 0xFF
    resp = hidpp_request(fd, dev_idx, 0x00, 0x00, bytes([hi, lo, 0x00]))
    if resp and resp[4] != 0:
        return resp[4]
    return None


def set_mx_master_linux_dpi(dpi_value: int) -> bool:
    dpi = max(200, min(8000, int(dpi_value)))
    for dev_node in find_logitech_hidraw_devices():
        try:
            fd = os.open(dev_node, os.O_RDWR | os.O_NONBLOCK)
            for dev_idx in (0xFF, 0x01, 0x02):
                feat = hidpp_find_feature_index(fd, dev_idx, 0x2201)
                if feat:
                    hi = (dpi >> 8) & 0xFF
                    lo = dpi & 0xFF
                    hidpp_request(fd, dev_idx, feat, 0x03, bytes([0x00, hi, lo]))
                    os.close(fd)
                    return True
            os.close(fd)
        except Exception:
            pass
    return False


def read_linux_drag_files() -> list:
    raw = ""
    if shutil.which("xclip") and os.environ.get("DISPLAY"):
        raw = run_cmd(["xclip", "-o", "-selection", "XdndSelection", "-t", "text/uri-list"], timeout=0.25)
    if not raw and shutil.which("wl-paste") and os.environ.get("WAYLAND_DISPLAY"):
        raw = run_cmd(["wl-paste", "--no-newline", "--type", "text/uri-list"], timeout=0.25)
    if not raw:
        return []
    files = []
    for line in raw.splitlines():
        s = line.strip()
        if not s or s.startswith("#"):
            continue
        if s.startswith("file://"):
            parsed = urllib.parse.urlparse(s)
            p = urllib.parse.unquote(parsed.path or "")
            if p and os.path.exists(p) and p not in files:
                files.append(p)
    return files


def fire_trigger_down(source: str) -> bool:
    fg = inspect_active_window(include_children=False)
    if should_skip_trigger(fg):
        return False
    x, y = get_cursor_pos()
    vol, muted = get_audio_state()
    STATE["is_held"] = True
    STATE["held_source"] = source
    STATE["wheel_open"] = True
    STATE["origin_x"] = x
    STATE["origin_y"] = y
    STATE["virtual_dx"] = 0.0
    STATE["virtual_dy"] = 0.0
    is_dragging = bool(STATE["left_btn_down"])
    drag_files = read_linux_drag_files() if is_dragging else []
    STATE["drop_drag_active"] = is_dragging
    emit({
        "ev": "trigger_down",
        "source": source,
        "x": x,
        "y": y,
        "ts": time.perf_counter() * 1000.0,
        "volume": vol,
        "muted": muted,
        "fg": fg,
        "foreground": fg,
        "isFileDrag": bool(is_dragging and drag_files),
        "draggedFiles": drag_files,
    })
    if is_dragging and not drag_files:
        def _delayed_drag_probe():
            time.sleep(0.045)
            if not STATE["wheel_open"] or not STATE["left_btn_down"]:
                return
            delayed = read_linux_drag_files()
            if delayed:
                STATE["drop_drag_active"] = True
                emit({"ev": "drag_files_detected", "files": delayed})

        threading.Thread(target=_delayed_drag_probe, daemon=True).start()
    return True


def fire_trigger_up():
    STATE["is_held"] = False
    STATE["held_source"] = ""
    STATE["drop_drag_active"] = False
    if not STATE["wheel_locked"]:
        STATE["wheel_open"] = False
    dx = int(round(STATE["virtual_dx"]))
    dy = int(round(STATE["virtual_dy"]))
    emit({
        "ev": "trigger_up",
        "x": STATE["origin_x"] + dx,
        "y": STATE["origin_y"] + dy,
        "dx": dx,
        "dy": dy,
        "ts": time.perf_counter() * 1000.0,
    })


def start_hidpp_thumb_listener():
    nodes = find_logitech_hidraw_devices()
    if not nodes:
        return False

    fds = []
    thumb_feat_by_fd = {}
    for dev_node in nodes:
        try:
            fd = os.open(dev_node, os.O_RDWR | os.O_NONBLOCK)
            for dev_idx in (0xFF, 0x01, 0x02):
                feat = hidpp_find_feature_index(fd, dev_idx, 0x1B04)
                if feat:
                    count_resp = hidpp_request(fd, dev_idx, feat, 0x00)
                    count = count_resp[4] if count_resp else 0
                    for idx in range(count):
                        info = hidpp_request(fd, dev_idx, feat, 0x01, bytes([idx]))
                        if info:
                            cid = (info[4] << 8) | info[5]
                            if cid == 0x00C3:
                                hidpp_request(fd, dev_idx, feat, 0x03, bytes([0x00, 0xC3, 0x03]))
                                fds.append(fd)
                                thumb_feat_by_fd[fd] = feat
                                break
                if fd in thumb_feat_by_fd:
                    break
            if fd not in thumb_feat_by_fd:
                os.close(fd)
        except Exception:
            pass

    if not fds:
        return False

    def _hid_loop():
        thumb_down = False
        while True:
            try:
                readable, _, _ = select.select(fds, [], [], 0.5)
                for fd in readable:
                    pkt = os.read(fd, 64)
                    if len(pkt) < 6:
                        continue
                    feat = thumb_feat_by_fd.get(fd)
                    if pkt[2] == feat and ((pkt[3] >> 4) & 0x0F) == 0x00:
                        cids = [(pkt[4] << 8) | pkt[5], (pkt[6] << 8) | pkt[7] if len(pkt) >= 8 else 0]
                        now_down = 0x00C3 in cids
                        if now_down and not thumb_down and not STATE["paused"]:
                            if fire_trigger_down("hidpp_mx_thumb"):
                                thumb_down = True
                        elif not now_down and thumb_down:
                            thumb_down = False
                            fire_trigger_up()
            except Exception:
                time.sleep(0.2)

    threading.Thread(target=_hid_loop, daemon=True).start()
    return True


def should_remap_mouse_button(button_name: str):
    rules = STATE["button_remaps"]
    if not rules:
        return False, {}
    fg = inspect_active_window(include_children=False)
    fg_pid = int(fg.get("pid") or 0)
    parent_pid = int(STATE.get("parent_pid") or 0)
    if fg_pid == os.getpid() or (parent_pid > 0 and fg_pid == parent_pid):
        return False, fg
    exe = normalize_exe_token(fg.get("exeName", ""))
    if exe in ("kaona wheel", "kaona-wheel"):
        return False, fg
    if should_skip_trigger(fg):
        return False, fg

    title = str(fg.get("title") or "").lower()
    child_set = {normalize_exe_token(c) for c in (fg.get("childExes") or []) if normalize_exe_token(c)}

    # 1. Manual profile override
    for r in rules:
        if not r.get("isManualOverride"):
            continue
        if button_name in r["passthroughButtons"]:
            return False, fg
        if button_name in r["remapButtons"]:
            return True, fg

    # 2. App-specific profile match (exe / child CLI exe first, then window title)
    matched_app_rule = None
    if exe or child_set:
        for r in rules:
            if r.get("isDefault"):
                continue
            exe_match = bool(exe and exe in r["matchExes"])
            child_match = bool(child_set and (r["matchChildExes"] & child_set))
            if exe_match or child_match:
                matched_app_rule = r
                break
    if matched_app_rule is None and title:
        for r in rules:
            if r.get("isDefault"):
                continue
            if any(t and t in title for t in r["matchTitles"]):
                matched_app_rule = r
                break
    if matched_app_rule is not None:
        if button_name in matched_app_rule["passthroughButtons"]:
            return False, fg
        if button_name in matched_app_rule["remapButtons"]:
            return True, fg

    # 3. Global fallback rule
    for r in rules:
        if not r.get("isDefault"):
            continue
        if button_name in r["passthroughButtons"]:
            return False, fg
        if button_name in r["remapButtons"]:
            return True, fg
    return False, fg


def query_sqlite_safe_copy(db_path: str, sql: str) -> list:
    if not db_path or not sql or not os.path.isfile(db_path):
        return []
    fd, tmp_base = tempfile.mkstemp(prefix="kw_sql_", suffix=".db")
    os.close(fd)
    try:
        shutil.copy2(db_path, tmp_base)
        for suf in ("-wal", "-shm"):
            if os.path.isfile(db_path + suf):
                try:
                    shutil.copy2(db_path + suf, tmp_base + suf)
                except Exception:
                    pass
        conn = sqlite3.connect(tmp_base)
        conn.row_factory = sqlite3.Row
        cur = conn.cursor()
        cur.execute(sql)
        rows = [dict(row) for row in cur.fetchall()]
        conn.close()
        return rows
    except Exception:
        return []
    finally:
        for suf in ("", "-wal", "-shm"):
            try:
                if os.path.exists(tmp_base + suf):
                    os.remove(tmp_base + suf)
            except Exception:
                pass


def append_recorded_step(step: dict):
    with RECORD_LOCK:
        now = time.perf_counter()
        delta_ms = max(0, min(15000, int(round((now - STATE["record_last_ts"]) * 1000.0))))
        STATE["record_last_ts"] = now
        enriched = dict(step)
        enriched["id"] = f"step_{len(STATE['recorded_steps']) + 1}"
        enriched["delayMs"] = delta_ms
        STATE["recorded_steps"].append(enriched)
        total_count = len(STATE["recorded_steps"])
    ev_payload = dict(enriched)
    ev_payload["ev"] = "record_step"
    ev_payload["step"] = enriched
    ev_payload["count"] = total_count
    emit(ev_payload)


def stop_recording_and_emit():
    with RECORD_LOCK:
        was_rec = STATE["recording_macro"]
        STATE["recording_macro"] = False
        steps = list(STATE["recorded_steps"])
    if was_rec:
        emit({"ev": "record_stopped", "steps": steps})


def stop_linux_macro():
    STATE["macro_abort"] = True
    if STATE["macro_running"]:
        STATE["macro_running"] = False
        emit({"ev": "macro_state", "running": False, "macroId": STATE["active_macro_id"], "mode": "idle", "iteration": 0})


def start_linux_macro_execution(obj: dict):
    macro_id = str(obj.get("macroId") or "macro")
    mode = str(obj.get("mode") or "once")
    if mode == "toggle_loop" and STATE["macro_running"] and STATE["active_macro_id"] == macro_id:
        stop_linux_macro()
        return
    stop_linux_macro()
    steps = obj.get("steps")
    if not isinstance(steps, list) or not steps:
        return
    repeat_count = max(1, int(obj.get("repeatCount") or 1))
    coord_mode = str(obj.get("coordMode") or "relative_cursor")

    STATE["macro_abort"] = False
    STATE["macro_running"] = True
    STATE["active_macro_id"] = macro_id

    def _runner():
        sx, sy = get_cursor_pos()
        has_xdo = bool(shutil.which("xdotool"))
        iteration = 0
        btn_num_map = {"left": "1", "middle": "2", "right": "3"}
        while not STATE["macro_abort"]:
            iteration += 1
            emit({"ev": "macro_state", "running": True, "macroId": macro_id, "mode": mode, "iteration": iteration})
            for step in steps:
                if STATE["macro_abort"] or not isinstance(step, dict):
                    break
                stype = str(step.get("type") or "")
                if stype == "delay":
                    ms = max(0, int(step.get("ms") if step.get("ms") is not None else (step.get("delayMs") or 100)))
                    if ms > 0:
                        time.sleep(ms / 1000.0)
                    continue

                if coord_mode == "absolute" and isinstance(step.get("x"), (int, float)) and isinstance(step.get("y"), (int, float)):
                    tx, ty = int(step["x"]), int(step["y"])
                else:
                    tx = sx + int(step.get("relCursorX") or 0)
                    ty = sy + int(step.get("relCursorY") or 0)

                if stype == "chord" and isinstance(step.get("keys"), list):
                    send_linux_chord(step["keys"])
                elif stype == "key_tap" and step.get("key"):
                    send_linux_chord([str(step["key"])])
                elif stype in ("key_down", "key_up") and step.get("key") and has_xdo:
                    k = safe_xdo_key(step["key"])
                    sub = "keydown" if stype == "key_down" else "keyup"
                    if k is not None:
                        subprocess.Popen(["xdotool", sub, "--", k.lower() if len(k) == 1 else k])
                elif stype == "text" and step.get("text") and has_xdo:
                    subprocess.Popen(["xdotool", "type", "--clearmodifiers", "--", str(step["text"])])
                elif stype in ("mouse_click", "mouse_down", "mouse_up") and has_xdo:
                    bnum = btn_num_map.get(str(step.get("button") or "left").lower(), "1")
                    sub = "click" if stype == "mouse_click" else ("mousedown" if stype == "mouse_down" else "mouseup")
                    subprocess.Popen(["xdotool", "mousemove", str(tx), str(ty), sub, bnum])
                elif stype == "mouse_move" and has_xdo:
                    subprocess.Popen(["xdotool", "mousemove", str(tx), str(ty)])
                elif stype in ("wheel_v", "wheel_h") and has_xdo:
                    delta = int(step.get("delta") or 120)
                    if stype == "wheel_v":
                        bnum = "4" if delta > 0 else "5"
                    else:
                        bnum = "7" if delta > 0 else "6"
                    subprocess.Popen(["xdotool", "click", bnum])

                wait_ms = max(0, int(step.get("delayMs") if isinstance(step.get("delayMs"), (int, float)) else 20))
                if wait_ms > 0 and not STATE["macro_abort"]:
                    time.sleep(wait_ms / 1000.0)

            if mode == "once":
                break
            if mode == "repeat_n" and iteration >= repeat_count:
                break
            if mode == "while_held" and not STATE["is_held"]:
                break
            time.sleep(0.015)

        STATE["macro_running"] = False
        emit({"ev": "macro_state", "running": False, "macroId": macro_id, "mode": "idle", "iteration": iteration})

    threading.Thread(target=_runner, daemon=True).start()


def start_evdev_listener():
    devices = []
    for path in glob.glob("/dev/input/event*"):
        if os.access(path, os.R_OK):
            try:
                fd = os.open(path, os.O_RDONLY | os.O_NONBLOCK)
                devices.append(fd)
            except Exception:
                pass

    if not devices:
        return False

    num_key_map = {
        KEY_1 + i: str(i + 1) for i in range(9)
    }
    arrow_key_map = {
        KEY_LEFT: "ArrowLeft",
        KEY_RIGHT: "ArrowRight",
        KEY_UP: "ArrowUp",
        KEY_DOWN: "ArrowDown",
    }

    def _loop():
        ctrl_held = False
        alt_held = False
        shift_held = False
        win_held = False
        mod_codes = {KEY_LEFTCTRL, KEY_RIGHTCTRL, KEY_LEFTALT, KEY_RIGHTALT, KEY_LEFTSHIFT, KEY_RIGHTSHIFT, KEY_LEFTMETA, KEY_RIGHTMETA}
        while True:
            r, _, _ = select.select(devices, [], [], 0.25)
            for fd in r:
                try:
                    data = os.read(fd, EVENT_SIZE * 16)
                except OSError:
                    continue
                for offset in range(0, len(data) - EVENT_SIZE + 1, EVENT_SIZE):
                    _sec, _usec, ev_type, code, value = struct.unpack_from(EVENT_FORMAT, data, offset)

                    if ev_type == EV_KEY:
                        if code in (KEY_LEFTCTRL, KEY_RIGHTCTRL):
                            ctrl_held = value > 0
                        elif code in (KEY_LEFTALT, KEY_RIGHTALT):
                            alt_held = value > 0
                        elif code in (KEY_LEFTSHIFT, KEY_RIGHTSHIFT):
                            shift_held = value > 0
                        elif code in (KEY_LEFTMETA, KEY_RIGHTMETA):
                            win_held = value > 0

                        if code == BTN_LEFT:
                            STATE["left_btn_down"] = value > 0
                            if value == 0 and STATE["drop_drag_active"] and STATE["wheel_open"]:
                                STATE["drop_drag_active"] = False
                                dx = int(round(STATE["virtual_dx"]))
                                dy = int(round(STATE["virtual_dy"]))
                                emit({
                                    "ev": "drag_drop_release",
                                    "x": STATE["origin_x"] + dx,
                                    "y": STATE["origin_y"] + dy,
                                    "dx": dx,
                                    "dy": dy,
                                })

                        # 0. Live Macro Recording Mode (Escape stops recording)
                        if STATE["recording_macro"]:
                            if code == KEY_ESC and value == 1:
                                stop_recording_and_emit()
                                continue
                            if value in (0, 1):
                                if code in (BTN_LEFT, BTN_RIGHT, BTN_MIDDLE):
                                    cx, cy = get_cursor_pos()
                                    bname = "left" if code == BTN_LEFT else ("right" if code == BTN_RIGHT else "middle")
                                    append_recorded_step({
                                        "type": "mouse_down" if value == 1 else "mouse_up",
                                        "button": bname,
                                        "x": cx,
                                        "y": cy,
                                        "relCursorX": cx - STATE["record_start_x"],
                                        "relCursorY": cy - STATE["record_start_y"],
                                    })
                                elif code < 256:
                                    kname = LINUX_CODE_TO_NAME.get(code, f"Key{code}")
                                    append_recorded_step({
                                        "type": "key_down" if value == 1 else "key_up",
                                        "key": kname,
                                        "vk": code,
                                    })
                            continue

                        if STATE["macro_running"] and code == KEY_ESC and value == 1:
                            stop_linux_macro()
                            continue

                        if STATE["capturing_trigger"] and value == 1:
                            if code in (BTN_EXTRA, BTN_SIDE, BTN_MIDDLE):
                                name = "Mouse5" if code == BTN_EXTRA else "Mouse4" if code == BTN_SIDE else "MiddleClick"
                                STATE["capturing_trigger"] = False
                                emit({"ev": "trigger_captured", "kind": "mouse", "mouseButton": name, "label": name})
                                continue
                            if code not in mod_codes and code < 256:
                                kname = LINUX_CODE_TO_NAME.get(code, f"Key{code}")
                                parts = []
                                if ctrl_held:
                                    parts.append("Ctrl")
                                if alt_held:
                                    parts.append("Alt")
                                if shift_held:
                                    parts.append("Shift")
                                if win_held:
                                    parts.append("Super")
                                parts.append(kname)
                                STATE["capturing_trigger"] = False
                                emit({
                                    "ev": "trigger_captured",
                                    "kind": "key",
                                    "key": kname,
                                    "vk": code,
                                    "ctrl": ctrl_held,
                                    "alt": alt_held,
                                    "shift": shift_held,
                                    "win": win_held,
                                    "label": " + ".join(parts),
                                })
                                continue

                        if STATE["paused"] or time.perf_counter() < STATE["suppress_trigger_until"]:
                            continue

                        prim_btn = (
                            BTN_EXTRA
                            if STATE["trigger_mouse_button"] == "Mouse5"
                            else BTN_SIDE
                            if STATE["trigger_mouse_button"] == "Mouse4"
                            else BTN_MIDDLE
                        )
                        sec_btn = (
                            BTN_EXTRA
                            if STATE["secondary_mouse_button"] == "Mouse5"
                            else BTN_SIDE
                            if STATE["secondary_mouse_button"] == "Mouse4"
                            else BTN_MIDDLE
                        )

                        prim_key_code = LINUX_KEY_MAP.get(str(STATE["trigger_key"] or "").upper(), -1)
                        sec_key_code = LINUX_KEY_MAP.get(str(STATE["secondary_key"] or "").upper(), -1)

                        is_prim_mouse = STATE["trigger_kind"] == "mouse" and code == prim_btn
                        is_sec_mouse = STATE["secondary_enabled"] and STATE["secondary_kind"] == "mouse" and code == sec_btn
                        is_universal_f14 = code == KEY_F14 and not (ctrl_held or alt_held or shift_held or win_held)
                        is_prim_key = STATE["trigger_kind"] == "key" and code == prim_key_code and (
                            (value == 0 and STATE["is_held"] and STATE["held_source"] == "primary")
                            or (
                                ctrl_held == STATE["trigger_ctrl"]
                                and alt_held == STATE["trigger_alt"]
                                and shift_held == STATE["trigger_shift"]
                                and win_held == STATE["trigger_win"]
                            )
                        )
                        is_sec_key = STATE["secondary_enabled"] and STATE["secondary_kind"] == "key" and code == sec_key_code and (
                            (value == 0 and STATE["is_held"] and STATE["held_source"] == "secondary")
                            or (
                                ctrl_held == STATE["secondary_ctrl"]
                                and alt_held == STATE["secondary_alt"]
                                and shift_held == STATE["secondary_shift"]
                                and win_held == STATE["secondary_win"]
                            )
                        )

                        if is_prim_mouse or is_universal_f14 or is_prim_key or is_sec_mouse or is_sec_key:
                            src = "primary" if (is_prim_mouse or is_universal_f14 or is_prim_key) else "secondary"
                            if value == 1 and not STATE["is_held"]:
                                fire_trigger_down(src)
                            elif value == 0 and STATE["is_held"] and STATE["held_source"] == src:
                                fire_trigger_up()
                            continue

                        # Per-application Mouse4 / Mouse5 / MiddleClick remapping when wheel is closed
                        if not STATE["wheel_open"] and not STATE["is_held"] and value == 1 and code in (BTN_EXTRA, BTN_SIDE, BTN_MIDDLE):
                            bname = "Mouse5" if code == BTN_EXTRA else ("Mouse4" if code == BTN_SIDE else "MiddleClick")
                            matched, fg = should_remap_mouse_button(bname)
                            if matched:
                                cx, cy = get_cursor_pos()
                                emit({"ev": "mouse_button_remap", "button": bname, "x": cx, "y": cy, "fg": fg})
                                continue

                        if STATE["wheel_open"] and not STATE["typing_in_tool"] and value == 1:
                            if code == BTN_LEFT and not STATE["wheel_locked"]:
                                dx = int(round(STATE["virtual_dx"]))
                                dy = int(round(STATE["virtual_dy"]))
                                if STATE["is_held"] and STATE["thumb_chords_enabled"] and (dx * dx + dy * dy <= 14 * 14):
                                    STATE["is_held"] = False
                                    STATE["wheel_open"] = False
                                    emit({"ev": "thumb_chord", "chord": "left_click"})
                                else:
                                    emit({
                                        "ev": "wheel_click",
                                        "x": STATE["origin_x"] + dx,
                                        "y": STATE["origin_y"] + dy,
                                        "dx": dx,
                                        "dy": dy,
                                    })
                            elif code == BTN_RIGHT and not STATE["wheel_locked"]:
                                if STATE["is_held"]:
                                    # Right-click while holding trigger cancels Hold & Glide cleanly
                                    STATE["is_held"] = False
                                    STATE["held_source"] = ""
                                    STATE["drop_drag_active"] = False
                                    STATE["wheel_open"] = False
                                    STATE["wheel_locked"] = False
                                    emit({"ev": "wheel_cancel"})
                                else:
                                    STATE["wheel_locked"] = True
                                    emit({"ev": "wheel_key", "key": "LockWheel"})
                            elif code == KEY_ESC:
                                STATE["wheel_open"] = False
                                STATE["wheel_locked"] = False
                                STATE["is_held"] = False
                                emit({"ev": "wheel_key", "key": "Escape"})
                            elif code == KEY_BACKSPACE:
                                emit({"ev": "wheel_key", "key": "Backspace"})
                            elif code == KEY_E and not (ctrl_held or alt_held or win_held):
                                STATE["wheel_locked"] = True
                                emit({"ev": "wheel_key", "key": "EditWheel"})
                            elif code in (KEY_SPACE, KEY_SLASH):
                                STATE["wheel_locked"] = True
                                emit({"ev": "wheel_key", "key": "OmniSearch"})
                            elif code == KEY_TAB:
                                emit({"ev": "wheel_key", "key": "Tab"})
                            elif code == KEY_ENTER:
                                emit({"ev": "wheel_key", "key": "Enter"})
                            elif code in arrow_key_map:
                                emit({"ev": "wheel_key", "key": arrow_key_map[code]})
                            elif code in num_key_map:
                                emit({"ev": "wheel_key", "key": num_key_map[code]})

                    elif ev_type == EV_REL:
                        if STATE["recording_macro"] and STATE["record_moves"] and code in (REL_X, REL_Y):
                            now = time.perf_counter()
                            if now - STATE["record_last_move_ts"] >= 0.04:
                                STATE["record_last_move_ts"] = now
                                cx, cy = get_cursor_pos()
                                append_recorded_step({
                                    "type": "mouse_move",
                                    "x": cx,
                                    "y": cy,
                                    "relCursorX": cx - STATE["record_start_x"],
                                    "relCursorY": cy - STATE["record_start_y"],
                                })
                        elif STATE["wheel_open"]:
                            if code == REL_WHEEL and value != 0:
                                emit({"ev": "wheel_v", "delta": int(value * 120), "x": STATE["origin_x"], "y": STATE["origin_y"]})
                            elif code == REL_HWHEEL and value != 0:
                                emit({"ev": "wheel_h", "delta": int(value * 120), "x": STATE["origin_x"], "y": STATE["origin_y"]})
                            elif code in (REL_X, REL_Y):
                                if code == REL_X:
                                    STATE["virtual_dx"] += float(value)
                                else:
                                    STATE["virtual_dy"] += float(value)
                                dist = math.hypot(STATE["virtual_dx"], STATE["virtual_dy"])
                                if dist > 520.0:
                                    scale = 520.0 / dist
                                    STATE["virtual_dx"] *= scale
                                    STATE["virtual_dy"] *= scale
                                now = time.perf_counter()
                                if now - STATE["last_move_emit"] >= 0.008:
                                    STATE["last_move_emit"] = now
                                    dx = int(round(STATE["virtual_dx"]))
                                    dy = int(round(STATE["virtual_dy"]))
                                    emit({
                                        "ev": "mouse_move",
                                        "x": STATE["origin_x"] + dx,
                                        "y": STATE["origin_y"] + dy,
                                        "dx": dx,
                                        "dy": dy,
                                    })

    threading.Thread(target=_loop, daemon=True).start()
    return True


def start_clipboard_watcher():
    has_xclip = bool(shutil.which("xclip"))
    has_wl = bool(shutil.which("wl-paste"))
    if not has_xclip and not has_wl:
        return

    def _clip_loop():
        last_stamp = ""
        while True:
            time.sleep(0.45)
            try:
                types_list = ""
                if has_xclip and os.environ.get("DISPLAY"):
                    stamp = run_cmd(["xclip", "-o", "-selection", "clipboard", "-t", "TIMESTAMP"], timeout=0.25)
                    if stamp and stamp != last_stamp:
                        types_list = run_cmd(["xclip", "-o", "-selection", "clipboard", "-t", "TARGETS"], timeout=0.25)
                elif has_wl and os.environ.get("WAYLAND_DISPLAY"):
                    stamp = run_cmd(["wl-paste", "--list-types"], timeout=0.25)
                    types_list = stamp
                else:
                    continue
                if stamp and stamp != last_stamp:
                    last_stamp = stamp
                    low_t = (types_list or "").lower()
                    is_conf = ("x-kde-passwordmanagerhint" in low_t) or ("org.nspasteboard.concealedtype" in low_t)
                    emit({"ev": "clipboard_changed", "confidential": is_conf})
            except Exception:
                pass

    threading.Thread(target=_clip_loop, daemon=True).start()


def start_parent_watchdog(parent_pid: int):
    if parent_pid <= 0:
        return

    def _watch():
        while True:
            time.sleep(1.5)
            try:
                os.kill(parent_pid, 0)
            except OSError as exc:
                if exc.errno == errno.ESRCH:
                    if STATE["inhibit_proc"]:
                        try:
                            STATE["inhibit_proc"].terminate()
                        except Exception:
                            pass
                    os._exit(0)

    threading.Thread(target=_watch, daemon=True).start()


def handle_command(obj: dict):
    cmd = obj.get("cmd", "")
    req_id = obj.get("reqId", "")

    if cmd == "ping":
        emit({"ev": "pong", "reqId": req_id, "ts": int(time.time() * 1000)})
    elif cmd == "rehook":
        STATE["is_held"] = False
        STATE["held_source"] = ""
        emit({"ev": "rehooked", "reqId": req_id, "mouseHook": True, "keyboardHook": True})
    elif cmd in ("config", "set_config"):
        STATE["paused"] = bool(obj.get("paused", False))
        STATE["pause_in_fullscreen"] = bool(obj.get("pauseInFullscreen", True))
        STATE["thumb_chords_enabled"] = bool(obj.get("thumbChordsEnabled", False))
        raw_ex = obj.get("excludedExes", [])
        if isinstance(raw_ex, list):
            STATE["excluded_exes"] = {normalize_exe_token(x) for x in raw_ex if normalize_exe_token(x)}
        raw_remaps = obj.get("buttonRemaps", [])
        parsed_remaps = []
        allowed_buttons = {"Mouse4", "Mouse5", "MiddleClick"}
        if isinstance(raw_remaps, list):
            for item in raw_remaps:
                if not isinstance(item, dict):
                    continue
                single_btn = str(item.get("button") or "")
                if single_btn in allowed_buttons:
                    pass_through = bool(item.get("passThrough", False))
                    parsed_remaps.append({
                        "profileId": str(item.get("profileId") or ""),
                        "isDefault": bool(item.get("isGlobal", False)),
                        "isManualOverride": False,
                        "matchExes": {normalize_exe_token(x) for x in (item.get("exes") or []) if normalize_exe_token(x)},
                        "matchChildExes": {normalize_exe_token(x) for x in (item.get("childExes") or []) if normalize_exe_token(x)},
                        "matchTitles": [str(t).strip().lower() for t in (item.get("titles") or []) if str(t).strip()],
                        "remapButtons": set() if pass_through else {single_btn},
                        "passthroughButtons": {single_btn} if pass_through else set(),
                    })
                    continue
                remap_btns = {str(b) for b in (item.get("remapButtons") or []) if str(b) in allowed_buttons}
                pass_btns = {str(b) for b in (item.get("passthroughButtons") or []) if str(b) in allowed_buttons}
                if not remap_btns and not pass_btns:
                    continue
                parsed_remaps.append({
                    "profileId": str(item.get("profileId") or ""),
                    "isDefault": bool(item.get("isDefault", False)),
                    "isManualOverride": bool(item.get("isManualOverride", False)),
                    "matchExes": {normalize_exe_token(x) for x in (item.get("matchExes") or []) if normalize_exe_token(x)},
                    "matchChildExes": {normalize_exe_token(x) for x in (item.get("matchChildExes") or []) if normalize_exe_token(x)},
                    "matchTitles": [str(t).strip().lower() for t in (item.get("matchTitles") or []) if str(t).strip()],
                    "remapButtons": remap_btns,
                    "passthroughButtons": pass_btns,
                })
        STATE["button_remaps"] = parsed_remaps
        trig = obj.get("trigger")
        if isinstance(trig, dict):
            STATE["trigger_kind"] = trig.get("kind", "key")
            STATE["trigger_mouse_button"] = trig.get("mouseButton", "Mouse5")
            STATE["trigger_key"] = trig.get("key", "Space")
            STATE["trigger_ctrl"] = bool(trig.get("ctrl", False))
            STATE["trigger_alt"] = bool(trig.get("alt", False))
            STATE["trigger_shift"] = bool(trig.get("shift", False))
            STATE["trigger_win"] = bool(trig.get("win", False))
        else:
            if "triggerKind" in obj:
                STATE["trigger_kind"] = obj.get("triggerKind", "key")
            if "mouseButton" in obj:
                STATE["trigger_mouse_button"] = obj.get("mouseButton", "Mouse5")
            if "key" in obj:
                STATE["trigger_key"] = obj.get("key", "Space")
            if "ctrl" in obj:
                STATE["trigger_ctrl"] = bool(obj.get("ctrl", False))
            if "alt" in obj:
                STATE["trigger_alt"] = bool(obj.get("alt", False))
            if "shift" in obj:
                STATE["trigger_shift"] = bool(obj.get("shift", False))
            if "win" in obj:
                STATE["trigger_win"] = bool(obj.get("win", False))
        sec = obj.get("secondaryTrigger")
        if isinstance(sec, dict):
            STATE["secondary_enabled"] = bool(sec.get("enabled", False))
            STATE["secondary_kind"] = sec.get("kind", "key")
            STATE["secondary_mouse_button"] = sec.get("mouseButton", "Mouse5")
            STATE["secondary_key"] = sec.get("key", "F14")
            STATE["secondary_ctrl"] = bool(sec.get("ctrl", False))
            STATE["secondary_alt"] = bool(sec.get("alt", False))
            STATE["secondary_shift"] = bool(sec.get("shift", False))
            STATE["secondary_win"] = bool(sec.get("win", False))
        else:
            if "secondaryEnabled" in obj:
                STATE["secondary_enabled"] = bool(obj.get("secondaryEnabled", False))
            if "secondaryKind" in obj:
                STATE["secondary_kind"] = obj.get("secondaryKind", "key")
            if "secondaryMouseButton" in obj:
                STATE["secondary_mouse_button"] = obj.get("secondaryMouseButton", "Mouse5")
            if "secondaryKey" in obj:
                STATE["secondary_key"] = obj.get("secondaryKey", "F14")
            if "secondaryCtrl" in obj:
                STATE["secondary_ctrl"] = bool(obj.get("secondaryCtrl", False))
            if "secondaryAlt" in obj:
                STATE["secondary_alt"] = bool(obj.get("secondaryAlt", False))
            if "secondaryShift" in obj:
                STATE["secondary_shift"] = bool(obj.get("secondaryShift", False))
            if "secondaryWin" in obj:
                STATE["secondary_win"] = bool(obj.get("secondaryWin", False))
        emit({"ev": "config_applied", "reqId": req_id})
    elif cmd == "check_permissions":
        input_ok = any(os.access(p, os.R_OK) for p in glob.glob("/dev/input/event*"))
        uinput_ok = os.access("/dev/uinput", os.W_OK)
        emit({
            "ev": "permissions_state",
            "reqId": req_id,
            "accessibilityGranted": input_ok,
            "screenCaptureGranted": True,
            "inputGroupGranted": input_ok,
            "uinputWritable": uinput_ok,
            "hasXdotool": bool(shutil.which("xdotool")),
            "hasWlClipboard": bool(shutil.which("wl-paste") or shutil.which("xclip")),
            "hasPactl": bool(shutil.which("wpctl") or shutil.which("pactl")),
        })
    elif cmd in ("wheel_state", "set_wheel_state"):
        if "open" in obj:
            STATE["wheel_open"] = bool(obj["open"])
        if "locked" in obj:
            STATE["wheel_locked"] = bool(obj["locked"])
        if "typingInTool" in obj:
            STATE["typing_in_tool"] = bool(obj["typingInTool"])
        if not STATE["wheel_open"]:
            STATE["wheel_locked"] = False
            STATE["typing_in_tool"] = False
            STATE["drop_drag_active"] = False
    elif cmd in ("capture_trigger_start", "start_trigger_capture"):
        STATE["capturing_trigger"] = True
    elif cmd in ("capture_trigger_stop", "stop_trigger_capture"):
        STATE["capturing_trigger"] = False
    elif cmd == "record_start":
        cx, cy = get_cursor_pos()
        with RECORD_LOCK:
            STATE["recorded_steps"] = []
            STATE["record_moves"] = bool(obj.get("recordMoves", False))
            STATE["record_start_x"] = cx
            STATE["record_start_y"] = cy
            STATE["record_last_ts"] = time.perf_counter()
            STATE["record_last_move_ts"] = 0.0
            STATE["recording_macro"] = True
        emit({"ev": "record_started"})
    elif cmd == "record_stop":
        stop_recording_and_emit()
    elif cmd == "run_macro":
        start_linux_macro_execution(obj)
    elif cmd == "stop_macro":
        stop_linux_macro()
    elif cmd == "emit_bind_key":
        key_to_bind = str(obj.get("key") or "F14")
        delay_sec = max(1, min(10, int(obj.get("seconds") or 3)))

        def _bind_worker():
            for s in range(delay_sec, 0, -1):
                emit({"ev": "bind_key_countdown", "key": key_to_bind, "secondsLeft": s})
                time.sleep(1.0)
            STATE["suppress_trigger_until"] = time.perf_counter() + 0.85
            send_linux_chord([key_to_bind])
            emit({"ev": "bind_key_countdown", "key": key_to_bind, "secondsLeft": 0})

        threading.Thread(target=_bind_worker, daemon=True).start()
    elif cmd == "read_sqlite_query":
        db_path = str(obj.get("dbPath") or "")
        sql = str(obj.get("sql") or "")
        rows = query_sqlite_safe_copy(db_path, sql)
        emit({"ev": "sqlite_rows", "reqId": req_id, "rows": rows})
    elif cmd == "get_audio":
        v, m = get_audio_state()
        emit({"ev": "audio_state", "volume": v, "muted": m, "micMuted": False, "reqId": req_id})
    elif cmd == "set_volume":
        set_system_volume(int(obj.get("volume", 50)))
    elif cmd == "toggle_mute":
        v, m = toggle_system_mute()
        emit({"ev": "audio_state", "volume": v, "muted": m, "reqId": req_id})
    elif cmd == "toggle_mic_mute":
        mic_muted = toggle_mic_mute()
        v, m = get_audio_state()
        emit({"ev": "audio_state", "volume": v, "muted": m, "micMuted": mic_muted, "reqId": req_id})
    elif cmd == "list_audio_devices":
        outs, ins = list_pactl_devices()
        emit({"ev": "audio_devices", "outputs": outs, "inputs": ins, "reqId": req_id})
    elif cmd == "list_bluetooth_devices":
        emit({"ev": "bluetooth_devices", "devices": list_linux_bluetooth_outputs(), "reqId": req_id})
    elif cmd == "describe_bluetooth_outputs":
        name_key = str(obj.get("deviceName") or "")

        def _describe_worker():
            emit({"ev": "bluetooth_outputs", "reqId": req_id, "outputs": describe_linux_bluetooth_outputs(name_key)})

        threading.Thread(target=_describe_worker, daemon=True).start()
    elif cmd == "connect_bluetooth_device":
        dev_id = str(obj.get("deviceId") or "")
        dev_name = str(obj.get("deviceName") or "")
        outs, ins = list_pactl_devices()
        sinks = parse_pactl_sinks_long(run_cmd_c(["pactl", "list", "sinks"])) if (not dev_id and dev_name and shutil.which("pactl")) else []
        target_id = find_linux_sink_id(dev_id, dev_name, outs, sinks)
        ok = False
        if target_id and shutil.which("pactl"):
            run_cmd(["pactl", "set-default-sink", target_id])
            ok = True
        outs, ins = list_pactl_devices()
        emit({"ev": "bluetooth_device_connected", "ok": ok, "deviceId": target_id, "deviceName": dev_name, "reqId": req_id})
        emit({"ev": "audio_devices", "outputs": outs, "inputs": ins})
    elif cmd in ("set_audio_device", "set_default_audio_device"):
        dev_id = obj.get("deviceId", "")
        flow = obj.get("flow", "render")
        if dev_id and shutil.which("pactl"):
            run_cmd(["pactl", "set-default-sink" if flow == "render" else "set-default-source", dev_id])
        outs, ins = list_pactl_devices()
        emit({"ev": "audio_devices", "ok": True, "outputs": outs, "inputs": ins, "reqId": req_id})
    elif cmd == "cycle_audio_device":
        flow = obj.get("flow", "render")
        outs, ins = list_pactl_devices()
        devs = ins if flow == "capture" else outs
        switched = {"ok": False}
        if len(devs) >= 2 and shutil.which("pactl"):
            cur_idx = next((i for i, d in enumerate(devs) if d.get("isDefault")), 0)
            nxt = devs[(cur_idx + 1) % len(devs)]
            run_cmd(["pactl", "set-default-sink" if flow == "render" else "set-default-source", nxt["id"]])
            switched = {"ok": True, "id": nxt["id"], "name": nxt["name"]}
            outs, ins = list_pactl_devices()
        emit({"ev": "audio_devices", "switched": switched, "outputs": outs, "inputs": ins, "reqId": req_id})
    elif cmd == "list_audio_sessions":
        emit({"ev": "audio_sessions", "sessions": list_pactl_sessions(), "reqId": req_id})
    elif cmd == "set_app_volume":
        res = set_pactl_app_volume(obj)
        res["ev"] = "app_volume_ack"
        res["reqId"] = req_id
        emit(res)
    elif cmd == "get_brightness":
        emit({"ev": "brightness_state", "brightness": get_screen_brightness(), "reqId": req_id})
    elif cmd == "set_brightness":
        set_screen_brightness(int(obj.get("brightness", 80)))
        emit({"ev": "brightness_state", "brightness": int(obj.get("brightness", 80)), "reqId": req_id})
    elif cmd == "sunset_action":
        act = str(obj.get("action") or "toggle")
        cur_b = get_screen_brightness()
        next_b = cur_b
        night_on = False
        if act == "toggle" and shutil.which("gsettings"):
            cur_nl = run_cmd(["gsettings", "get", "org.gnome.settings-daemon.plugins.color", "night-light-enabled"])
            night_on = "true" not in cur_nl.lower()
            run_cmd(["gsettings", "set", "org.gnome.settings-daemon.plugins.color", "night-light-enabled", "true" if night_on else "false"])
        elif act == "brightness_up":
            next_b = min(100, cur_b + 10)
            set_screen_brightness(next_b)
        elif act == "brightness_down":
            next_b = max(10, cur_b - 10)
            set_screen_brightness(next_b)
        elif act == "cinema_dimmer":
            next_b = 25 if cur_b > 35 else 85
            set_screen_brightness(next_b)
            night_on = next_b <= 35
        emit({"ev": "sunset_state", "action": act, "running": night_on, "brightness": next_b})
        emit({"ev": "brightness_state", "brightness": next_b})
    elif cmd == "send_chord":
        delay_ms = int(obj.get("delayBeforeMs", 0) or 0)
        if delay_ms > 0:
            time.sleep(delay_ms / 1000.0)
        send_linux_chord(obj.get("keys", []))
    elif cmd == "type_text":
        txt = obj.get("text", "")
        if txt:
            if os.environ.get("WAYLAND_DISPLAY") and shutil.which("wtype"):
                subprocess.Popen(["wtype", "--", txt])
            elif shutil.which("xdotool"):
                subprocess.Popen(["xdotool", "type", "--clearmodifiers", "--", txt])
            elif shutil.which("ydotool"):
                subprocess.Popen(["ydotool", "type", "--", txt])
    elif cmd == "paste_to_target":
        wid = int(obj.get("hwnd") or 0)
        if wid > 0 and shutil.which("xdotool"):
            run_cmd(["xdotool", "windowactivate", "--sync", str(wid)], timeout=0.4)
        send_linux_chord(["Ctrl", "v"])
    elif cmd == "copy_from_target":
        wid = int(obj.get("hwnd") or 0)
        if wid > 0 and shutil.which("xdotool"):
            run_cmd(["xdotool", "windowactivate", "--sync", str(wid)], timeout=0.35)
        send_linux_chord(["Ctrl", "c"])
        emit({"ev": "copy_sent", "reqId": req_id})
    elif cmd == "snap_window":
        snap_active_window(obj.get("mode", "left"))
    elif cmd == "toggle_topmost":
        wid = int(obj.get("hwnd") or 0)
        if shutil.which("wmctrl"):
            if wid > 0:
                subprocess.Popen(["wmctrl", "-i", "-r", hex(wid), "-b", "toggle,above"])
            else:
                subprocess.Popen(["wmctrl", "-r", ":ACTIVE:", "-b", "toggle,above"])
            emit({"ev": "window_topmost_toggled", "hwnd": wid})
    elif cmd == "toggle_window_opacity":
        wid = int(obj.get("hwnd") or 0)
        if wid <= 0 and shutil.which("xdotool"):
            wid_s = run_cmd(["xdotool", "getactivewindow"], timeout=0.25)
            wid = int(wid_s) if wid_s.isdigit() else 0
        if wid > 0 and shutil.which("xprop"):
            make_ghost = wid not in STATE["ghost_wids"]
            if make_ghost:
                STATE["ghost_wids"].add(wid)
                subprocess.Popen(["xprop", "-id", str(wid), "-f", "_NET_WM_WINDOW_OPACITY", "32c", "-set", "_NET_WM_WINDOW_OPACITY", "0xbf000000"])
            else:
                STATE["ghost_wids"].discard(wid)
                subprocess.Popen(["xprop", "-id", str(wid), "-remove", "_NET_WM_WINDOW_OPACITY"])
            emit({"ev": "window_opacity_toggled", "hwnd": wid, "ghost": make_ghost})
    elif cmd == "focus_window":
        wid = int(obj.get("hwnd") or 0)
        if wid > 0:
            if shutil.which("wmctrl"):
                subprocess.Popen(["wmctrl", "-ia", hex(wid)])
            elif shutil.which("xdotool"):
                subprocess.Popen(["xdotool", "windowactivate", str(wid)])
    elif cmd == "list_open_windows":
        max_c = max(4, min(40, int(obj.get("maxCount", 8) or 8)))
        emit({"ev": "open_windows", "windows": list_open_windows(max_c), "reqId": req_id})
    elif cmd == "pick_color":
        cx, cy = get_cursor_pos()
        x = int(obj.get("x", cx))
        y = int(obj.get("y", cy))
        hx, r, g, b = pick_screen_color(x, y)
        emit({"ev": "color_picked", "hex": hx, "r": r, "g": g, "b": b, "x": x, "y": y, "reqId": req_id})
    elif cmd == "get_media":
        m = get_mpris_media()
        m["ev"] = "media_state"
        m["reqId"] = req_id
        emit(m)
    elif cmd == "media_control":
        control_mpris_media(obj.get("action", "play_pause"))
    elif cmd in ("set_keep_awake", "toggle_keep_awake"):
        enabled = bool(obj.get("enabled", STATE["inhibit_proc"] is None))
        if enabled:
            if not STATE["inhibit_proc"] and shutil.which("systemd-inhibit"):
                STATE["inhibit_proc"] = subprocess.Popen(
                    ["systemd-inhibit", "--what=idle:sleep", "--who=Kaona Wheel", "--why=Keep-Awake", "sleep", "infinity"],
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                )
        else:
            if STATE["inhibit_proc"]:
                try:
                    STATE["inhibit_proc"].terminate()
                except Exception:
                    pass
                STATE["inhibit_proc"] = None
        emit({"ev": "keep_awake_state", "keepAwake": enabled, "enabled": enabled, "reqId": req_id})
    elif cmd == "lock_workstation":
        if shutil.which("loginctl"):
            subprocess.Popen(["loginctl", "lock-session"])
        elif shutil.which("xdg-screensaver"):
            subprocess.Popen(["xdg-screensaver", "lock"])
    elif cmd == "set_logi_dpi" or cmd == "set_mouse_speed":
        dpi = int(obj.get("dpi", 1600) or 1600)
        ok = set_mx_master_linux_dpi(dpi)
        if not ok and shutil.which("gsettings"):
            speed = int(obj.get("speed", 10) or 10)
            gnome_speed = max(-1.0, min(1.0, (speed - 10) / 10.0))
            try:
                subprocess.run(
                    ["gsettings", "set", "org.gnome.desktop.peripherals.mouse", "speed", f"{gnome_speed:.2f}"],
                    check=False,
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                )
                ok = True
            except Exception:
                pass
        emit({"ev": "mouse_speed_state", "ok": ok, "dpi": dpi, "reqId": req_id})
    elif cmd == "get_mouse_speed":
        # Same answer as Windows: {ev, reqId, ok, speed (1..20)}, plus where it was read.
        def _mouse_speed_worker():
            reading = read_linux_mouse_speed()
            if reading:
                emit({"ev": "mouse_speed_state", "reqId": req_id, "ok": True, "speed": reading["speed"], "accel": reading["accel"], "source": reading["source"]})
            else:
                emit({"ev": "mouse_speed_state", "reqId": req_id, "ok": False, "speed": 10, "source": "none"})

        threading.Thread(target=_mouse_speed_worker, daemon=True).start()
    elif cmd == "get_foreground":
        fg = inspect_active_window(include_children=True)
        fg["ev"] = "foreground_state"
        fg["reqId"] = req_id
        emit(fg)
    elif cmd == "quit":
        stop_linux_macro()
        if STATE["inhibit_proc"]:
            try:
                STATE["inhibit_proc"].terminate()
            except Exception:
                pass
        sys.exit(0)


def main():
    parent_pid = 0
    if "--parent-pid" in sys.argv:
        idx = sys.argv.index("--parent-pid")
        if idx + 1 < len(sys.argv) and sys.argv[idx + 1].isdigit():
            parent_pid = int(sys.argv[idx + 1])
            STATE["parent_pid"] = parent_pid

    start_parent_watchdog(parent_pid)
    start_clipboard_watcher()

    hook_ok = start_evdev_listener()
    hidpp_ok = start_hidpp_thumb_listener()
    emit({
        "ev": "ready",
        "platform": "linux",
        "mouseHook": hook_ok,
        "keyboardHook": hook_ok,
        "hidppThumbDiverted": hidpp_ok,
        "hint": "" if (hook_ok or hidpp_ok) else "sudo usermod -aG input $USER (puis reconnexion) pour activer /dev/input/event*",
    })
    for raw in sys.stdin:
        line = raw.strip()
        if not line:
            continue
        try:
            handle_command(json.loads(line))
        except Exception:
            pass


if __name__ == "__main__":
    main()
