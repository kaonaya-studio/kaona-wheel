"""Unit tests of the macOS/Linux parity helpers of native/wheel-hook-linux.py.

Run by scripts/check.mts (npm test): python -I scripts/check-linux-parity.py <wheel-hook-linux.py>
The daemon is not imported (it would start reading stdin): only the tested functions and
constants are taken from its syntax tree and run with fake commands. Prints "ok".
"""
import ast
import sys

NAMES = {
    "LINUX_AUDIO_STATE_ACTIVE", "LINUX_AUDIO_STATE_NO_OUTPUT", "LINUX_AUDIO_STATE_UNPLUGGED",
    "BT_ADDRESS_RE", "GNOME_LIKE_DESKTOPS",
    "normalize_audio_name", "bluetooth_output_score", "parse_pactl_sinks_long",
    "parse_bluetoothctl_devices", "parse_bluetoothctl_info", "list_bluetooth_paired",
    "describe_linux_bluetooth_outputs", "list_linux_bluetooth_outputs", "find_linux_sink_id",
    "linux_accel_to_speed", "linux_session_kind", "linux_is_gnome_like", "parse_gsettings_double",
    "parse_xinput_pointer_ids", "parse_xinput_accel_speed", "read_linux_mouse_speed",
}


def load(path):
    tree = ast.parse(open(path, encoding="utf8").read())
    body = []
    for node in tree.body:
        if isinstance(node, ast.FunctionDef) and node.name in NAMES:
            body.append(node)
        elif isinstance(node, ast.Assign) and any(isinstance(t, ast.Name) and t.id in NAMES for t in node.targets):
            body.append(node)
    ns = {}
    exec("import math, os, re, shutil, subprocess", ns)
    exec(compile(ast.Module(body=body, type_ignores=[]), "wheel-hook-linux", "exec"), ns)
    missing = NAMES - set(ns)
    assert not missing, f"missing: {sorted(missing)}"
    return ns


def fake_run(table):
    calls = []

    def run(args, timeout=1.5):
        calls.append(list(args))
        return table.get(tuple(args), "")

    run.calls = calls
    return run


def which_only(*tools):
    return lambda name: f"/usr/bin/{name}" if name in tools else None


PACTL_SINKS = """Sink #53
\tState: SUSPENDED
\tName: alsa_output.pci-0000_00_1f.3.analog-stereo
\tDescription: Built-in Audio Analog Stereo
\tProperties:
\t\tdevice.bus = "pci"
\t\tdevice.description = "Built-in Audio Analog Stereo"
Sink #71
\tState: RUNNING
\tName: bluez_output.AA_BB_CC_DD_EE_01.1
\tDescription: Lucas’s WH-1000XM4
\tProperties:
\t\tapi.bluez5.address = "AA:BB:CC:DD:EE:01"
\t\tdevice.bus = "bluetooth"
\t\tdevice.description = "Lucas’s WH-1000XM4"
Sink #72
\tState: IDLE
\tName: bluez_sink.AA_BB_CC_DD_EE_02.headset_head_unit
\tDescription: Bose QC Headset
"""

PAIRED = """[NEW] Controller 00:11:22:33:44:55 host [default]
Device AA:BB:CC:DD:EE:01 Lucas's WH-1000XM4
Device AA:BB:CC:DD:EE:03 Lucas's WH-1000XM4 Spare
Device AA:BB:CC:DD:EE:04 Lucas's Keyboard
Device -x:file Lucas's injected
"""

INFO_DISCONNECTED_AUDIO = """Device AA:BB:CC:DD:EE:03 (public)
\tName: Lucas's WH-1000XM4 Spare
\tIcon: audio-headset
\tConnected: no
\tUUID: Audio Sink                (0000110b-0000-1000-8000-00805f9b34fb)
"""

INFO_KEYBOARD = """Device AA:BB:CC:DD:EE:04 (public)
\tIcon: input-keyboard
\tConnected: yes
\tUUID: Human Interface Device... (00001124-0000-1000-8000-00805f9b34fb)
"""


def test_bluetooth(ns):
    sinks = ns["parse_pactl_sinks_long"](PACTL_SINKS)
    assert [s["name"] for s in sinks] == [
        "alsa_output.pci-0000_00_1f.3.analog-stereo",
        "bluez_output.AA_BB_CC_DD_EE_01.1",
        "bluez_sink.AA_BB_CC_DD_EE_02.headset_head_unit",
    ], sinks
    assert [s["isBluetooth"] for s in sinks] == [False, True, True]
    assert sinks[1]["address"] == "AA:BB:CC:DD:EE:01" and sinks[1]["state"] == "RUNNING"
    assert sinks[2]["address"] == "AA:BB:CC:DD:EE:02", "address from the bluez_sink name"
    assert ns["parse_pactl_sinks_long"]("") == []

    devs = ns["parse_bluetoothctl_devices"](PAIRED)
    assert [d[0] for d in devs] == ["AA:BB:CC:DD:EE:01", "AA:BB:CC:DD:EE:03", "AA:BB:CC:DD:EE:04"], "controller line and malformed address ignored"
    assert ns["parse_bluetoothctl_info"](INFO_DISCONNECTED_AUDIO) == {"connected": False, "audio": True}
    assert ns["parse_bluetoothctl_info"](INFO_KEYBOARD) == {"connected": True, "audio": False}

    score = ns["bluetooth_output_score"]
    assert score("Casque (Stereo)") > score("Casque") > score("Casque Hands-Free AG Audio")
    assert score("bluez_output.x.a2dp-sink") > score("bluez_sink.x.headset_head_unit")

    run = fake_run({
        ("pactl", "get-default-sink"): "bluez_output.AA_BB_CC_DD_EE_01.1",
        ("pactl", "list", "sinks"): PACTL_SINKS,
        ("bluetoothctl", "devices", "Paired"): PAIRED,
        ("bluetoothctl", "info", "AA:BB:CC:DD:EE:03"): INFO_DISCONNECTED_AUDIO,
        ("bluetoothctl", "info", "AA:BB:CC:DD:EE:04"): INFO_KEYBOARD,
    })
    out = ns["describe_linux_bluetooth_outputs"]("Lucas's WH-1000XM4", run=run, which=which_only("pactl", "bluetoothctl"))
    assert [(o["id"], o["state"], o["source"]) for o in out] == [
        ("bluez_output.AA_BB_CC_DD_EE_01.1", 1, "pactl"),
        ("AA:BB:CC:DD:EE:03", 8, "bluetoothctl"),
    ], out
    assert out[0]["isDefault"] is True and out[0]["running"] is True and out[0]["name"] == "Lucas’s WH-1000XM4", "curly apostrophe matched"
    for o in out:
        assert set(("name", "state", "score", "ksReachable")) <= set(o), "same keys as Windows"
        assert o["ksReachable"] is False
    assert ["bluetoothctl", "info", "AA:BB:CC:DD:EE:01"] not in run.calls, "a device already shown as a sink is not asked again"
    assert ns["describe_linux_bluetooth_outputs"]("", run=run, which=which_only("pactl")) == [], "empty name: nothing, as on Windows"
    assert ns["describe_linux_bluetooth_outputs"]("WH-1000XM4", run=fake_run({}), which=which_only()) == [], "no tool: empty, no error"

    # BlueZ < 5.65: falls back to paired-devices.
    old = fake_run({("bluetoothctl", "paired-devices"): "Device AA:BB:CC:DD:EE:09 Old Buds\n",
                    ("bluetoothctl", "info", "AA:BB:CC:DD:EE:09"): "\tIcon: audio-headphones\n\tConnected: yes\n"})
    out = ns["describe_linux_bluetooth_outputs"]("old buds", run=old, which=which_only("bluetoothctl"))
    assert [(o["id"], o["state"]) for o in out] == [("AA:BB:CC:DD:EE:09", 2)], "connected without a sink: state 2"

    # list_bluetooth_devices: Bluetooth sinks connected, description shown; former rule kept as a fallback.
    outs = [
        {"id": "alsa_output.pci-0000_00_1f.3.analog-stereo", "name": "alsa_output.pci-0000_00_1f.3.analog-stereo", "isDefault": False},
        {"id": "bluez_output.AA_BB_CC_DD_EE_01.1", "name": "bluez_output.AA_BB_CC_DD_EE_01.1", "isDefault": True},
        {"id": "bluez_sink.AA_BB_CC_DD_EE_02.headset_head_unit", "name": "bluez_sink.AA_BB_CC_DD_EE_02.headset_head_unit", "isDefault": False},
    ]
    listed = ns["list_linux_bluetooth_outputs"](outs, sinks)
    assert [(d["id"], d["name"], d["connected"], d["isDefault"]) for d in listed] == [
        ("bluez_output.AA_BB_CC_DD_EE_01.1", "Lucas’s WH-1000XM4", True, True),
        ("bluez_sink.AA_BB_CC_DD_EE_02.headset_head_unit", "Bose QC Headset", True, False),
    ], listed
    fallback = ns["list_linux_bluetooth_outputs"](outs, [])
    assert [(d["id"], d["connected"]) for d in fallback] == [
        ("bluez_output.AA_BB_CC_DD_EE_01.1", True),
        ("bluez_sink.AA_BB_CC_DD_EE_02.headset_head_unit", False),
    ], "without the long listing: former rule (bluez id, connected = default)"

    find = ns["find_linux_sink_id"]
    assert find("given", "x", outs, sinks) == "given"
    assert find("", "bluez_output.AA_BB", outs, sinks) == "bluez_output.AA_BB_CC_DD_EE_01.1", "former match on the sink name"
    assert find("", "Lucas's WH-1000XM4", outs, sinks) == "bluez_output.AA_BB_CC_DD_EE_01.1", "new match on the description"
    assert find("", "", outs, sinks) == "" and find("", "absent", outs, sinks) == ""


XINPUT_LIST = """⎡ Virtual core pointer                    \tid=2\t[master pointer  (3)]
⎜   ↳ Virtual core XTEST pointer              \tid=4\t[slave  pointer  (2)]
⎜   ↳ Logitech MX Master 3                    \tid=10\t[slave  pointer  (2)]
⎜   ↳ SynPS/2 Synaptics TouchPad              \tid=12\t[slave  pointer  (2)]
⎣ Virtual core keyboard                   \tid=3\t[master keyboard (2)]
    ↳ AT Translated Set 2 keyboard            \tid=11\t[slave  keyboard (3)]
"""

XINPUT_PROPS_MX = """Device 'Logitech MX Master 3':
\tDevice Enabled (176):\t1
\tlibinput Accel Speed (312):\t0.500000
\tlibinput Accel Speed Default (313):\t0.000000
"""


def test_mouse_speed(ns):
    to_speed = ns["linux_accel_to_speed"]
    # Inverse of set_mouse_speed (gnome = (speed - 10) / 10) over the whole Windows scale.
    for speed in range(1, 21):
        assert to_speed((speed - 10) / 10.0) == speed, speed
    assert to_speed(-1) == 1 and to_speed(5) == 20 and to_speed(-5) == 1
    assert to_speed(None) is None and to_speed("x") is None and to_speed(float("nan")) is None

    assert ns["parse_gsettings_double"]("0.25") == 0.25
    assert ns["parse_gsettings_double"]("-0.5\n") == -0.5
    assert ns["parse_gsettings_double"]("double 0.0") == 0.0
    assert ns["parse_gsettings_double"]("") is None
    assert ns["parse_gsettings_double"]("No such schema") is None
    assert ns["parse_xinput_pointer_ids"](XINPUT_LIST) == ["10", "12"], "XTEST, master and keyboards ignored"
    assert ns["parse_xinput_accel_speed"](XINPUT_PROPS_MX) == 0.5, "not the Default line"
    assert ns["parse_xinput_accel_speed"]("Device Enabled (1):\t1") is None

    kind = ns["linux_session_kind"]
    assert kind({"XDG_SESSION_TYPE": "wayland"}) == "wayland"
    assert kind({"XDG_SESSION_TYPE": "tty", "DISPLAY": ":0"}) == "x11"
    assert kind({"WAYLAND_DISPLAY": "wayland-0", "DISPLAY": ":0"}) == "wayland"
    assert kind({}) == "unknown"
    assert ns["linux_is_gnome_like"]({"XDG_CURRENT_DESKTOP": "ubuntu:GNOME"}) is True
    assert ns["linux_is_gnome_like"]({"XDG_CURRENT_DESKTOP": "XFCE"}) is False

    table = {
        ("gsettings", "get", "org.gnome.desktop.peripherals.mouse", "speed"): "-0.3",
        ("xinput", "list", "--short"): XINPUT_LIST,
        ("xinput", "list-props", "10"): XINPUT_PROPS_MX,
    }
    read = ns["read_linux_mouse_speed"]
    both = which_only("gsettings", "xinput")
    # GNOME on Wayland: GNOME settings, xinput never asked.
    run = fake_run(table)
    assert read(run=run, which=both, env={"XDG_SESSION_TYPE": "wayland", "XDG_CURRENT_DESKTOP": "GNOME"}) == {"speed": 7, "accel": -0.3, "source": "gsettings"}
    assert not any(c[0] == "xinput" for c in run.calls), "no xinput on Wayland"
    # Xfce on X11: libinput through xinput first.
    assert read(run=fake_run(table), which=both, env={"XDG_SESSION_TYPE": "x11", "XDG_CURRENT_DESKTOP": "XFCE"}) == {"speed": 15, "accel": 0.5, "source": "xinput"}
    # GNOME on X11 without a readable setting: falls back to xinput.
    no_gs = dict(table)
    no_gs[("gsettings", "get", "org.gnome.desktop.peripherals.mouse", "speed")] = ""
    assert read(run=fake_run(no_gs), which=both, env={"XDG_SESSION_TYPE": "x11", "XDG_CURRENT_DESKTOP": "GNOME"})["source"] == "xinput"
    # KDE on Wayland without gsettings: nothing to read, no error.
    assert read(run=fake_run(table), which=which_only("xinput"), env={"XDG_SESSION_TYPE": "wayland", "XDG_CURRENT_DESKTOP": "KDE"}) is None


def main():
    ns = load(sys.argv[1])
    test_bluetooth(ns)
    test_mouse_speed(ns)
    print("ok")


if __name__ == "__main__":
    main()
