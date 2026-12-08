// Kaona Wheel v2.5.1 — Native macOS CoreGraphics EventTap + CoreAudio + DisplayServices + Macro Daemon
// Cross-platform counterpart to native/wheel-hook.cs (same JSON-lines stdin/stdout protocol).
// Compile on macOS: swiftc -O native/wheel-hook-macos.swift -o native/wheel-hook-macos

import Cocoa
import ApplicationServices
import CoreAudio
import CoreGraphics
import Foundation
import IOKit
import ScreenCaptureKit

struct ButtonRemapRule {
    let profileId: String
    let isDefault: Bool
    let isManualOverride: Bool
    let matchExes: Set<String>
    let matchChildExes: Set<String>
    let matchTitles: [String]
    let remapButtons: Set<String>
    let passthroughButtons: Set<String>
}

final class DaemonState {
    var parentPid: pid_t = 0
    var paused: Bool = false
    var wheelOpen: Bool = false
    var wheelLocked: Bool = false
    var typingInTool: Bool = false
    var triggerKind: String = "key"
    var triggerMouseButton: String = "Mouse5"
    var triggerKey: String = "Space"
    var triggerCtrl: Bool = false
    var triggerAlt: Bool = true
    var triggerShift: Bool = false
    var triggerWin: Bool = false
    var capturingTrigger: Bool = false
    var secondaryEnabled: Bool = false
    var secondaryKind: String = "mouse"
    var secondaryMouseButton: String = "Mouse5"
    var secondaryKey: String = "F14"
    var secondaryCtrl: Bool = false
    var secondaryAlt: Bool = false
    var secondaryShift: Bool = false
    var secondaryWin: Bool = false
    var pauseInFullscreen: Bool = true
    var thumbChordsEnabled: Bool = false
    var excludedExes: Set<String> = []
    var buttonRemapRules: [ButtonRemapRule] = []

    var isTriggerHeld: Bool = false
    var heldSource: String = ""
    var leftButtonDown: Bool = false
    var dropDragActive: Bool = false
    var swallowNextLeftUp: Bool = false
    var swallowNextRightUp: Bool = false
    var swallowRemapButtonUp: Int64 = -1
    var suppressTriggerUntilTime: CFAbsoluteTime = 0
    var triggerDownPt: CGPoint = .zero
    var virtualWheelPt: CGPoint = .zero
    var lastMoveEmitNs: UInt64 = 0

    var recordingMacro: Bool = false
    var recordMoves: Bool = false
    var recordedSteps: [[String: Any]] = []
    var recordLastTime: CFAbsoluteTime = 0
    var recordLastMoveTime: CFAbsoluteTime = 0
    var recordStartPt: CGPoint = .zero

    var macroRunning: Bool = false
    var macroAbort: Bool = false
    var activeMacroId: String = ""

    var cachedBrightness: Int = 80
    var pinnedMediaApp: String = ""
    var cachedTerminalChildren: [Int32: [String]] = [:]
    var caffeinateProc: Process? = nil
    var lastPasteboardChangeCount: Int = NSPasteboard.general.changeCount
}

let state = DaemonState()
let outLock = NSLock()
let recordLock = NSLock()
let MAGIC_EVENT_USER_DATA: Int64 = 0x4B414F4E // "KAON"

func normalizeExeToken(_ raw: String) -> String {
    var s = raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    if let slashIdx = s.lastIndex(of: "/") {
        s = String(s[s.index(after: slashIdx)...])
    }
    if let bslashIdx = s.lastIndex(of: "\\") {
        s = String(s[s.index(after: bslashIdx)...])
    }
    if s.hasSuffix(".exe") { s = String(s.dropLast(4)) }
    if s.hasSuffix(".app") { s = String(s.dropLast(4)) }
    return s
}

func emit(_ dict: [String: Any]) {
    outLock.lock()
    defer { outLock.unlock() }
    if let data = try? JSONSerialization.data(withJSONObject: dict, options: []),
       let line = String(data: data, encoding: .utf8) {
        print(line)
        fflush(stdout)
    }
}

func runOsascript(_ script: String) -> String {
    let task = Process()
    task.launchPath = "/usr/bin/osascript"
    task.arguments = ["-e", script]
    let pipe = Pipe()
    task.standardOutput = pipe
    task.standardError = Pipe()
    do {
        try task.run()
        task.waitUntilExit()
        let data = pipe.fileHandleForReading.readDataToEndOfFile()
        return String(data: data, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    } catch {
        return ""
    }
}

func runShell(_ launchPath: String, _ args: [String]) -> String {
    let task = Process()
    task.launchPath = launchPath
    task.arguments = args
    let pipe = Pipe()
    task.standardOutput = pipe
    task.standardError = Pipe()
    do {
        try task.run()
        task.waitUntilExit()
        let data = pipe.fileHandleForReading.readDataToEndOfFile()
        return String(data: data, encoding: .utf8) ?? ""
    } catch {
        return ""
    }
}

func getAudioState() -> (Int, Bool) {
    let raw = runOsascript("set s to get volume settings\nreturn (output volume of s as string) & \",\" & (output muted of s as string)")
    let parts = raw.split(separator: ",")
    let vol = parts.count > 0 ? (Int(parts[0]) ?? 50) : 50
    let muted = parts.count > 1 ? (parts[1].lowercased() == "true") : false
    return (max(0, min(100, vol)), muted)
}

func setSystemVolume(_ vol: Int) {
    let clamped = max(0, min(100, vol))
    _ = runOsascript("set volume output volume \(clamped)")
}

func toggleSystemMute() -> (Int, Bool) {
    let (_, muted) = getAudioState()
    _ = runOsascript("set volume output muted \(!muted ? "true" : "false")")
    return getAudioState()
}

func toggleMicMute() -> Bool {
    let cur = Int(runOsascript("input volume of (get volume settings)")) ?? 50
    if cur > 0 {
        _ = runOsascript("set volume input volume 0")
        return true
    } else {
        _ = runOsascript("set volume input volume 80")
        return false
    }
}

// ─── Native macOS CoreAudio Endpoint Enumeration & Default Device Switching ───
func getDefaultAudioDeviceId(isInput: Bool) -> AudioDeviceID {
    var devId = AudioDeviceID(0)
    var propSize = UInt32(MemoryLayout<AudioDeviceID>.size)
    var addr = AudioObjectPropertyAddress(
        mSelector: isInput ? kAudioHardwarePropertyDefaultInputDevice : kAudioHardwarePropertyDefaultOutputDevice,
        mScope: kAudioObjectPropertyScopeGlobal,
        mElement: kAudioObjectPropertyElementMain
    )
    AudioObjectGetPropertyData(AudioObjectID(kAudioObjectSystemObject), &addr, 0, nil, &propSize, &devId)
    return devId
}

func audioDeviceStreamCount(_ devId: AudioDeviceID, scope: AudioObjectPropertyScope) -> Int {
    var propSize: UInt32 = 0
    var addr = AudioObjectPropertyAddress(
        mSelector: kAudioDevicePropertyStreams,
        mScope: scope,
        mElement: kAudioObjectPropertyElementMain
    )
    if AudioObjectGetPropertyDataSize(devId, &addr, 0, nil, &propSize) == noErr {
        return Int(propSize) / MemoryLayout<AudioStreamID>.size
    }
    return 0
}

func audioDeviceName(_ devId: AudioDeviceID) -> String {
    var name: CFString = "" as CFString
    var propSize = UInt32(MemoryLayout<CFString>.size)
    var addr = AudioObjectPropertyAddress(
        mSelector: kAudioObjectPropertyName,
        mScope: kAudioObjectPropertyScopeGlobal,
        mElement: kAudioObjectPropertyElementMain
    )
    if AudioObjectGetPropertyData(devId, &addr, 0, nil, &propSize, &name) == noErr {
        return name as String
    }
    return "Audio \(devId)"
}

func allCoreAudioDeviceIds() -> [AudioDeviceID] {
    var propSize: UInt32 = 0
    var addr = AudioObjectPropertyAddress(
        mSelector: kAudioHardwarePropertyDevices,
        mScope: kAudioObjectPropertyScopeGlobal,
        mElement: kAudioObjectPropertyElementMain
    )
    guard AudioObjectGetPropertyDataSize(AudioObjectID(kAudioObjectSystemObject), &addr, 0, nil, &propSize) == noErr,
          propSize > 0 else {
        return []
    }
    let count = Int(propSize) / MemoryLayout<AudioDeviceID>.size
    var ids = [AudioDeviceID](repeating: 0, count: count)
    guard AudioObjectGetPropertyData(AudioObjectID(kAudioObjectSystemObject), &addr, 0, nil, &propSize, &ids) == noErr else {
        return []
    }
    return ids
}

func listCoreAudioDevices() -> ([[String: Any]], [[String: Any]]) {
    let ids = allCoreAudioDeviceIds()
    guard !ids.isEmpty else { return ([], []) }

    let defOut = getDefaultAudioDeviceId(isInput: false)
    let defIn = getDefaultAudioDeviceId(isInput: true)
    var outputs: [[String: Any]] = []
    var inputs: [[String: Any]] = []

    for devId in ids {
        let label = audioDeviceName(devId)
        if audioDeviceStreamCount(devId, scope: kAudioObjectPropertyScopeOutput) > 0 {
            outputs.append([
                "id": String(devId),
                "name": label,
                "flow": "render",
                "isDefault": devId == defOut,
                "isBluetooth": audioDeviceIsBluetooth(devId)
            ])
        }
        if audioDeviceStreamCount(devId, scope: kAudioObjectPropertyScopeInput) > 0 {
            inputs.append([
                "id": String(devId),
                "name": label,
                "flow": "capture",
                "isDefault": devId == defIn
            ])
        }
    }
    return (outputs, inputs)
}

// ─── Bluetooth audio outputs (parity with describe_bluetooth_outputs on Windows) ───
// CoreAudio only lists a Bluetooth headset while it is connected; its transport type says
// it is Bluetooth. Paired but disconnected headsets come from System Information, which
// needs no Bluetooth permission (IOBluetooth would ask for one). States use the Windows
// values: 1 active, 4 not present, 8 unplugged (paired, not connected).

let kWheelAudioStateActive = 1
let kWheelAudioStateNotPresent = 4
let kWheelAudioStateUnplugged = 8

func audioDeviceUInt32Property(_ devId: AudioDeviceID, _ selector: AudioObjectPropertySelector) -> UInt32? {
    var value: UInt32 = 0
    var size = UInt32(MemoryLayout<UInt32>.size)
    var addr = AudioObjectPropertyAddress(
        mSelector: selector,
        mScope: kAudioObjectPropertyScopeGlobal,
        mElement: kAudioObjectPropertyElementMain
    )
    return AudioObjectGetPropertyData(devId, &addr, 0, nil, &size, &value) == noErr ? value : nil
}

func audioDeviceIsBluetooth(_ devId: AudioDeviceID) -> Bool {
    guard let transport = audioDeviceUInt32Property(devId, kAudioDevicePropertyTransportType) else { return false }
    return transport == UInt32(kAudioDeviceTransportTypeBluetooth) || transport == UInt32(kAudioDeviceTransportTypeBluetoothLE)
}

/// Bluetooth and audio names may use different apostrophes ("Lucas's" / "Lucas’s").
func normalizeAudioName(_ s: String) -> String {
    return s.replacingOccurrences(of: "\u{2019}", with: "'")
        .replacingOccurrences(of: "\u{2018}", with: "'")
        .replacingOccurrences(of: "\u{00A0}", with: " ")
        .trimmingCharacters(in: .whitespacesAndNewlines)
}

/// Prefers the stereo (A2DP) output over the hands-free (HFP) one, as on Windows.
func bluetoothOutputScore(_ name: String) -> Int {
    let n = name.lowercased()
    var score = 0
    if n.contains("stereo") || n.contains("stéréo") { score += 2 }
    for hf in ["hands-free", "hands free", "handsfree", "mains libres", "mains-libres", "ag audio"] where n.contains(hf) {
        score -= 3
        break
    }
    return score
}

/// Paired Bluetooth devices from `system_profiler SPBluetoothDataType -json` (4 s at most).
/// Handles the macOS 12+ layout (device_connected / device_not_connected) and the older one
/// (device_title with device_isconnected). Empty when the tool fails or the format changed.
func pairedBluetoothDevicesFromSystemProfiler() -> [[String: Any]] {
    let proc = Process()
    proc.executableURL = URL(fileURLWithPath: "/usr/sbin/system_profiler")
    proc.arguments = ["SPBluetoothDataType", "-json"]
    let pipe = Pipe()
    proc.standardOutput = pipe
    proc.standardError = FileHandle.nullDevice
    do { try proc.run() } catch { return [] }
    DispatchQueue.global(qos: .utility).asyncAfter(deadline: .now() + 4.0) {
        if proc.isRunning { proc.terminate() }
    }
    let data = pipe.fileHandleForReading.readDataToEndOfFile()
    proc.waitUntilExit()
    guard let root = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
          let sections = root["SPBluetoothDataType"] as? [[String: Any]] else { return [] }
    var out: [[String: Any]] = []
    for section in sections {
        for (sectionKey, value) in section {
            guard sectionKey == "device_connected" || sectionKey == "device_not_connected" || sectionKey == "device_title",
                  let entries = value as? [[String: Any]] else { continue }
            for entry in entries {
                for (name, rawInfo) in entry {
                    let info = (rawInfo as? [String: Any]) ?? [:]
                    var connected = sectionKey == "device_connected"
                    if sectionKey == "device_title" {
                        connected = ((info["device_isconnected"] as? String) ?? "") == "attrib_Yes"
                    }
                    out.append([
                        "name": name,
                        "address": (info["device_address"] as? String) ?? "",
                        "connected": connected,
                        "minorType": ((info["device_minorType"] as? String) ?? "").lowercased()
                    ])
                }
            }
        }
    }
    return out
}

/// Read-only diagnostics, same shape as Windows: outputs whose name contains `nameKey`,
/// their state and score. `ksReachable` is always false here: macOS has no driver
/// reconnect request like KSPROPSETID_BtAudio. Changes nothing.
func describeMacBluetoothOutputs(nameKey: String) -> [[String: Any]] {
    let key = normalizeAudioName(nameKey).lowercased()
    guard !key.isEmpty else { return [] }
    let defOut = getDefaultAudioDeviceId(isInput: false)
    var list: [[String: Any]] = []
    for devId in allCoreAudioDeviceIds() where audioDeviceStreamCount(devId, scope: kAudioObjectPropertyScopeOutput) > 0 {
        let label = audioDeviceName(devId)
        guard normalizeAudioName(label).lowercased().contains(key) else { continue }
        let alive = (audioDeviceUInt32Property(devId, kAudioDevicePropertyDeviceIsAlive) ?? 1) != 0
        list.append([
            "id": String(devId),
            "name": label,
            "state": alive ? kWheelAudioStateActive : kWheelAudioStateNotPresent,
            "score": bluetoothOutputScore(label),
            "ksReachable": false,
            "isBluetooth": audioDeviceIsBluetooth(devId),
            "isDefault": devId == defOut,
            "running": (audioDeviceUInt32Property(devId, kAudioDevicePropertyDeviceIsRunningSomewhere) ?? 0) != 0,
            "source": "coreaudio"
        ])
    }
    // Not in CoreAudio: maybe paired but disconnected (the Windows "unplugged" endpoint).
    if !list.contains(where: { ($0["state"] as? Int) == kWheelAudioStateActive }) {
        for dev in pairedBluetoothDevicesFromSystemProfiler() {
            let name = (dev["name"] as? String) ?? ""
            guard !((dev["connected"] as? Bool) ?? false),
                  normalizeAudioName(name).lowercased().contains(key) else { continue }
            list.append([
                "id": (dev["address"] as? String) ?? "",
                "name": name,
                "state": kWheelAudioStateUnplugged,
                "score": bluetoothOutputScore(name),
                "ksReachable": false,
                "isBluetooth": true,
                "isDefault": false,
                "running": false,
                "source": "system_profiler"
            ])
        }
    }
    return list.enumerated().sorted { a, b in
        let sa = (a.element["score"] as? Int) ?? 0
        let sb = (b.element["score"] as? Int) ?? 0
        return sa != sb ? sa > sb : a.offset < b.offset
    }.map { $0.element }
}

/// list_bluetooth_devices: Bluetooth outputs first and marked connected (CoreAudio only lists
/// them while connected). Other outputs stay listed as before (fallback for Macs where the
/// transport type is not reported), with `connected` = default output as before.
func listMacBluetoothAudioDevices() -> [[String: Any]] {
    let (outs, _) = listCoreAudioDevices()
    let mapped: [[String: Any]] = outs.map { d in
        let isBt = (d["isBluetooth"] as? Bool) ?? false
        let isDefault = (d["isDefault"] as? Bool) ?? false
        return [
            "id": d["id"] ?? "",
            "name": d["name"] ?? "",
            "connected": isBt ? true : isDefault,
            "isDefault": isDefault,
            "isBluetooth": isBt,
            "isAudio": true
        ]
    }
    return mapped.filter { ($0["isBluetooth"] as? Bool) == true } + mapped.filter { ($0["isBluetooth"] as? Bool) != true }
}

// ─── Pointer speed read-back (parity with get_mouse_speed on Windows) ───
// set_mouse_speed writes com.apple.mouse.scaling = speed / 10 * 1.5 (Windows scale 1...20,
// 10 = default). The read goes the other way: the global preference first (what Wheel and
// System Settings write), then the live value of the HID system through IOKit
// (HIDMouseAcceleration, 16.16 fixed point). -1 means acceleration turned off.

func macPointerScalingToSpeed(_ scaling: Double) -> Int {
    guard scaling.isFinite, scaling >= 0 else { return 10 }
    return max(1, min(20, Int((scaling / 1.5 * 10.0).rounded())))
}

func readHidMouseAccelerationIOKit() -> Double? {
    let service = IOServiceGetMatchingService(0, IOServiceMatching("IOHIDSystem"))
    guard service != 0 else { return nil }
    defer { IOObjectRelease(service) }
    if let raw = IORegistryEntryCreateCFProperty(service, "HIDMouseAcceleration" as CFString, kCFAllocatorDefault, 0)?.takeRetainedValue() as? NSNumber {
        return raw.doubleValue / 65536.0
    }
    if let params = IORegistryEntryCreateCFProperty(service, "HIDParameters" as CFString, kCFAllocatorDefault, 0)?.takeRetainedValue() as? NSDictionary,
       let raw = params["HIDMouseAcceleration"] as? NSNumber {
        return raw.doubleValue / 65536.0
    }
    return nil
}

func readMacPointerScaling() -> (scaling: Double, source: String)? {
    _ = CFPreferencesSynchronize(kCFPreferencesAnyApplication, kCFPreferencesCurrentUser, kCFPreferencesAnyHost)
    if let raw = CFPreferencesCopyValue("com.apple.mouse.scaling" as CFString, kCFPreferencesAnyApplication, kCFPreferencesCurrentUser, kCFPreferencesAnyHost) {
        if let n = raw as? NSNumber { return (n.doubleValue, "preferences") }
        if let str = raw as? String, let d = Double(str.trimmingCharacters(in: .whitespaces)) { return (d, "preferences") }
    }
    if let live = readHidMouseAccelerationIOKit() { return (live, "iokit") }
    return nil
}

func setCoreAudioDefaultDevice(deviceIdStr: String, flow: String) -> Bool {
    guard var devId = AudioDeviceID(deviceIdStr) else { return false }
    let isInput = (flow == "capture" || flow == "input" || flow == "mic")
    var addr = AudioObjectPropertyAddress(
        mSelector: isInput ? kAudioHardwarePropertyDefaultInputDevice : kAudioHardwarePropertyDefaultOutputDevice,
        mScope: kAudioObjectPropertyScopeGlobal,
        mElement: kAudioObjectPropertyElementMain
    )
    let propSize = UInt32(MemoryLayout<AudioDeviceID>.size)
    return AudioObjectSetPropertyData(AudioObjectID(kAudioObjectSystemObject), &addr, 0, nil, propSize, &devId) == noErr
}

func cycleCoreAudioDefaultDevice(flow: String) -> [String: Any] {
    let isInput = (flow == "capture" || flow == "input" || flow == "mic")
    let (outs, ins) = listCoreAudioDevices()
    let devs = isInput ? ins : outs
    guard devs.count >= 2 else { return ["ok": false] }
    let curIdx = devs.firstIndex(where: { ($0["isDefault"] as? Bool) == true }) ?? 0
    let nxt = devs[(curIdx + 1) % devs.count]
    let nextId = (nxt["id"] as? String) ?? ""
    let nextName = (nxt["name"] as? String) ?? ""
    let ok = setCoreAudioDefaultDevice(deviceIdStr: nextId, flow: flow)
    return ["ok": ok, "id": nextId, "name": nextName]
}

func listMacAudioSessions() -> [[String: Any]] {
    var sessions: [[String: Any]] = []
    let (sysVol, sysMuted) = getAudioState()
    let mediaBundleCandidates: Set<String> = [
        "com.spotify.client", "com.apple.Music", "fr.lucasmoreau.kaona-music", "com.kaona.music",
        "com.google.Chrome", "company.thebrowser.Browser", "com.apple.Safari", "org.mozilla.firefox",
        "org.videolan.vlc", "com.colliderli.iina", "com.hnc.Discord", "us.zoom.xos"
    ]
    for app in NSWorkspace.shared.runningApplications {
        let bid = app.bundleIdentifier ?? ""
        let name = app.localizedName ?? ""
        let lowName = name.lowercased()
        let isAudioCandidate = mediaBundleCandidates.contains(bid) || lowName.contains("kaona") || lowName.contains("music") || lowName.contains("video")
        if !isAudioCandidate { continue }
        var vol = sysVol
        var muted = sysMuted
        if bid == "com.spotify.client" {
            if let v = Int(runOsascript("tell application \"Spotify\" to sound volume as string")) {
                vol = max(0, min(100, v))
                muted = (vol == 0)
            }
        } else if bid == "com.apple.Music" {
            if let v = Int(runOsascript("tell application \"Music\" to sound volume as string")) {
                vol = max(0, min(100, v))
                muted = (vol == 0)
            }
        }
        let exeBase = app.bundleURL?.deletingPathExtension().lastPathComponent ?? name
        sessions.append([
            "pid": Int(app.processIdentifier),
            "exeName": exeBase,
            "name": name,
            "volume": vol,
            "muted": muted,
            "active": !muted
        ])
    }
    return sessions
}

func setMacAppVolume(_ obj: [String: Any]) -> [String: Any] {
    let targetPid = (obj["pid"] as? Int32) ?? Int32((obj["pid"] as? Int) ?? 0)
    let targetExe = normalizeExeToken((obj["exeName"] as? String) ?? "")
    let app = NSWorkspace.shared.runningApplications.first { a in
        if targetPid > 0 && a.processIdentifier == targetPid { return true }
        let exeBase = normalizeExeToken(a.bundleURL?.deletingPathExtension().lastPathComponent ?? (a.localizedName ?? ""))
        return !targetExe.isEmpty && exeBase == targetExe
    }
    let bid = app?.bundleIdentifier ?? ""
    if bid == "com.spotify.client" || bid == "com.apple.Music" {
        let appScriptName = bid == "com.spotify.client" ? "Spotify" : "Music"
        let curVol = Int(runOsascript("tell application \"\(appScriptName)\" to sound volume as string")) ?? 80
        var nextVol = curVol
        if (obj["toggleMute"] as? Bool) == true {
            nextVol = curVol > 0 ? 0 : 80
        } else if let v = obj["volume"] as? Int {
            nextVol = max(0, min(100, v))
        } else if let delta = obj["delta"] as? Int {
            nextVol = max(0, min(100, curVol + delta))
        }
        _ = runOsascript("tell application \"\(appScriptName)\" to set sound volume to \(nextVol)")
        return ["ok": true, "volume": nextVol, "muted": nextVol == 0]
    }
    // Fallback to master volume if per-app AppleScript isn't available for this process
    let (curSysVol, _) = getAudioState()
    if (obj["toggleMute"] as? Bool) == true {
        let (v, m) = toggleSystemMute()
        return ["ok": true, "volume": v, "muted": m]
    } else if let v = obj["volume"] as? Int {
        setSystemVolume(v)
        return ["ok": true, "volume": max(0, min(100, v)), "muted": v == 0]
    } else if let delta = obj["delta"] as? Int {
        let nv = max(0, min(100, curSysVol + delta))
        setSystemVolume(nv)
        return ["ok": true, "volume": nv, "muted": nv == 0]
    }
    return ["ok": false]
}

// ─── Native macOS DisplayServices Brightness (Apple Silicon & Intel) ──────────
typealias DSGetBrightnessFn = @convention(c) (CGDirectDisplayID, UnsafeMutablePointer<Float>) -> Int32
typealias DSSetBrightnessFn = @convention(c) (CGDirectDisplayID, Float) -> Int32

let displayServicesHandle: UnsafeMutableRawPointer? = dlopen(
    "/System/Library/PrivateFrameworks/DisplayServices.framework/DisplayServices",
    RTLD_LAZY
)

func getMacScreenBrightness() -> Int {
    if let handle = displayServicesHandle,
       let sym = dlsym(handle, "DisplayServicesGetBrightness") {
        let fn = unsafeBitCast(sym, to: DSGetBrightnessFn.self)
        var val: Float = 0.8
        if fn(CGMainDisplayID(), &val) == 0 {
            let pct = max(5, min(100, Int((val * 100.0).rounded())))
            state.cachedBrightness = pct
            return pct
        }
    }
    return state.cachedBrightness
}

func setMacScreenBrightness(_ pct: Int) -> Bool {
    let clamped = max(5, min(100, pct))
    state.cachedBrightness = clamped
    if let handle = displayServicesHandle,
       let sym = dlsym(handle, "DisplayServicesSetBrightness") {
        let fn = unsafeBitCast(sym, to: DSSetBrightnessFn.self)
        return fn(CGMainDisplayID(), Float(clamped) / 100.0) == 0
    }
    return false
}

// ─── Safe SQLite Query (for Logi Options+ settings.db inspection on macOS) ────
func querySqliteSafeCopy(dbPath: String, sql: String) -> [[String: Any]] {
    guard !dbPath.isEmpty, !sql.isEmpty, FileManager.default.fileExists(atPath: dbPath) else {
        return []
    }
    let tmpBase = (NSTemporaryDirectory() as NSString).appendingPathComponent("kw_sql_\(UUID().uuidString).db")
    defer {
        try? FileManager.default.removeItem(atPath: tmpBase)
        try? FileManager.default.removeItem(atPath: tmpBase + "-wal")
        try? FileManager.default.removeItem(atPath: tmpBase + "-shm")
    }
    do {
        try FileManager.default.copyItem(atPath: dbPath, toPath: tmpBase)
        if FileManager.default.fileExists(atPath: dbPath + "-wal") {
            try? FileManager.default.copyItem(atPath: dbPath + "-wal", toPath: tmpBase + "-wal")
        }
        if FileManager.default.fileExists(atPath: dbPath + "-shm") {
            try? FileManager.default.copyItem(atPath: dbPath + "-shm", toPath: tmpBase + "-shm")
        }
        let rawJson = runShell("/usr/bin/sqlite3", ["-json", tmpBase, sql])
        guard let data = rawJson.data(using: .utf8),
              let arr = try? JSONSerialization.jsonObject(with: data) as? [[String: Any]] else {
            return []
        }
        return arr
    } catch {
        return []
    }
}

// Post macOS system media key (NX_KEYTYPE_PLAY = 16, NEXT = 17, PREVIOUS = 18) for browsers / Kaona Music / Electron MediaSession
func postSystemMediaKey(_ keyType: Int32) {
    func postKey(down: Bool) {
        let flags = NSEvent.ModifierFlags(rawValue: down ? 0xA00 : 0xB00)
        let data1 = Int((keyType << 16) | (down ? (0xA << 8) : (0xB << 8)))
        if let ev = NSEvent.otherEvent(
            with: .systemDefined,
            location: .zero,
            modifierFlags: flags,
            timestamp: 0,
            windowNumber: 0,
            context: nil,
            subtype: 8,
            data1: data1,
            data2: -1
        ), let cgEv = ev.cgEvent {
            cgEv.setIntegerValueField(.eventSourceUserData, value: MAGIC_EVENT_USER_DATA)
            cgEv.post(tap: .cghidEventTap)
        }
    }
    postKey(down: true)
    postKey(down: false)
}

func queryMediaState() -> [String: Any] {
    let running = NSWorkspace.shared.runningApplications
    let spotifyRunning = running.contains { ($0.bundleIdentifier ?? "") == "com.spotify.client" }
    let musicRunning = running.contains { ($0.bundleIdentifier ?? "") == "com.apple.Music" }

    func readSpotify() -> [String: Any]? {
        guard spotifyRunning else { return nil }
        let raw = runOsascript("""
            tell application "Spotify"
                if player state is stopped then return ""
                set st to (player state as string)
                set t to (name of current track as string)
                set a to (artist of current track as string)
                set u to ""
                try
                    set u to (artwork url of current track as string)
                end try
                return st & "||" & t & "||" & a & "||" & u
            end tell
        """)
        let parts = raw.components(separatedBy: "||")
        guard parts.count >= 3, !parts[1].isEmpty else { return nil }
        let playing = parts[0].lowercased().contains("playing")
        let artUrl = parts.count >= 4 ? parts[3].trimmingCharacters(in: .whitespacesAndNewlines) : ""
        return [
            "ev": "media_state",
            "hasSession": true,
            "isPlaying": playing,
            "title": parts[1],
            "artist": parts[2],
            "sourceApp": "Spotify",
            "thumbnailDataUrl": artUrl
        ]
    }

    func readAppleMusic() -> [String: Any]? {
        guard musicRunning else { return nil }
        let raw = runOsascript("""
            tell application "Music"
                if player state is stopped then return ""
                set st to (player state as string)
                set t to (name of current track as string)
                set a to (artist of current track as string)
                return st & "||" & t & "||" & a
            end tell
        """)
        let parts = raw.components(separatedBy: "||")
        guard parts.count >= 3, !parts[1].isEmpty else { return nil }
        let playing = parts[0].lowercased().contains("playing")
        return [
            "ev": "media_state",
            "hasSession": true,
            "isPlaying": playing,
            "title": parts[1],
            "artist": parts[2],
            "sourceApp": "Music",
            "thumbnailDataUrl": ""
        ]
    }

    let sp = readSpotify()
    let mu = readAppleMusic()

    if let sp = sp, (sp["isPlaying"] as? Bool) == true {
        state.pinnedMediaApp = "Spotify"
        return sp
    }
    if let mu = mu, (mu["isPlaying"] as? Bool) == true {
        state.pinnedMediaApp = "Music"
        return mu
    }
    if state.pinnedMediaApp == "Spotify", let sp = sp { return sp }
    if state.pinnedMediaApp == "Music", let mu = mu { return mu }
    if let sp = sp { return sp }
    if let mu = mu { return mu }

    return [
        "ev": "media_state",
        "hasSession": false,
        "isPlaying": false,
        "title": "",
        "artist": "",
        "sourceApp": "",
        "thumbnailDataUrl": ""
    ]
}

func handleMediaControl(_ action: String) {
    let cur = queryMediaState()
    let target = (cur["sourceApp"] as? String) ?? state.pinnedMediaApp
    let wasPlaying = (cur["isPlaying"] as? Bool) ?? false

    if target == "Spotify" {
        let cmd = action == "next" ? "next track" : action == "prev" ? "previous track" : "playpause"
        _ = runOsascript("tell application \"Spotify\" to \(cmd)")
        if wasPlaying && (action == "next" || action == "prev") {
            usleep(120_000)
            _ = runOsascript("tell application \"Spotify\" to if player state is not playing then play")
        }
    } else if target == "Music" {
        let cmd = action == "next" ? "next track" : action == "prev" ? "previous track" : "playpause"
        _ = runOsascript("tell application \"Music\" to \(cmd)")
        if wasPlaying && (action == "next" || action == "prev") {
            usleep(120_000)
            _ = runOsascript("tell application \"Music\" to if player state is not playing then play")
        }
    } else {
        // Universal macOS media keys for Kaona Music, Arc, Safari, Chrome, VLC, IINA
        let nxKey: Int32 = action == "next" ? 17 : action == "prev" ? 18 : 16
        postSystemMediaKey(nxKey)
    }

    DispatchQueue.global(qos: .userInitiated).asyncAfter(deadline: .now() + 0.18) {
        emit(queryMediaState())
    }
}

func listChildProcessNames(rootPid: Int32) -> [String] {
    if rootPid <= 0 { return [] }
    let psOut = runShell("/bin/ps", ["-axo", "pid=,ppid=,comm="])
    var byParent: [Int32: [(Int32, String)]] = [:]
    for line in psOut.split(separator: "\n") {
        let trimmed = line.trimmingCharacters(in: .whitespaces)
        let parts = trimmed.split(separator: " ", maxSplits: 2, omittingEmptySubsequences: true)
        if parts.count < 3 { continue }
        guard let pid = Int32(parts[0]), let ppid = Int32(parts[1]) else { continue }
        let comm = URL(fileURLWithPath: String(parts[2])).lastPathComponent.lowercased()
        byParent[ppid, default: []].append((pid, comm))
    }

    var found: [String] = []
    var queue: [(Int32, Int)] = [(rootPid, 0)]
    var visited = Set<Int32>([rootPid])
    while !queue.isEmpty {
        let (cur, depth) = queue.removeFirst()
        if depth >= 5 { continue }
        for (childPid, comm) in byParent[cur] ?? [] {
            if visited.contains(childPid) { continue }
            visited.insert(childPid)
            if !found.contains(comm) { found.append(comm) }
            queue.append((childPid, depth + 1))
        }
    }
    return found
}

func isTerminalProcessName(_ exeName: String) -> Bool {
    let low = normalizeExeToken(exeName)
    let terms: Set<String> = ["terminal", "iterm2", "ghostty", "warp", "wezterm-gui", "wezterm", "alacritty", "kitty", "hyper"]
    return terms.contains(low)
}

func inspectFrontmostWindow(includeChildren: Bool = false) -> [String: Any] {
    guard let app = NSWorkspace.shared.frontmostApplication else {
        return ["hwnd": 0, "pid": 0, "exeName": "", "exePath": "", "title": "", "childExes": []]
    }
    let pid = app.processIdentifier
    let name = (app.localizedName ?? "").lowercased()
    let bundleUrl = app.bundleURL?.path ?? ""
    let exeName = URL(fileURLWithPath: bundleUrl).deletingPathExtension().lastPathComponent.lowercased()
    let resolvedExe = exeName.isEmpty ? name : exeName

    var winTitle = app.localizedName ?? ""
    if let windowList = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] {
        for win in windowList {
            if let ownerPid = win[kCGWindowOwnerPID as String] as? Int32, ownerPid == pid {
                if let t = win[kCGWindowName as String] as? String, !t.isEmpty {
                    winTitle = t
                    break
                }
            }
        }
    }

    var children: [String] = []
    if includeChildren {
        children = listChildProcessNames(rootPid: pid)
        state.cachedTerminalChildren[pid] = children
    } else if isTerminalProcessName(resolvedExe) {
        children = state.cachedTerminalChildren[pid] ?? []
        DispatchQueue.global(qos: .utility).async {
            let refreshed = listChildProcessNames(rootPid: pid)
            state.cachedTerminalChildren[pid] = refreshed
        }
    }

    return [
        "hwnd": Int(pid),
        "pid": Int(pid),
        "exeName": resolvedExe,
        "exePath": bundleUrl,
        "title": winTitle,
        "childExes": children
    ]
}

func shouldSkipTriggerForForeground(_ fg: [String: Any]) -> Bool {
    let exe = normalizeExeToken((fg["exeName"] as? String) ?? "")
    if !exe.isEmpty && state.excludedExes.contains(exe) {
        return true
    }

    if state.pauseInFullscreen {
        let nonGameExes: Set<String> = [
            "finder", "dock", "safari", "google chrome", "firefox", "arc", "brave browser",
            "microsoft edge", "librewolf", "code", "cursor", "antigravity", "claude",
            "terminal", "iterm2", "ghostty", "warp", "wezterm", "kaona wheel"
        ]
        if !exe.isEmpty && !nonGameExes.contains(exe),
           let pid = fg["pid"] as? Int, pid > 0,
           let mainScreen = NSScreen.main {
            let screenFrame = mainScreen.frame
            if let windowList = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] {
                for win in windowList {
                    if let ownerPid = win[kCGWindowOwnerPID as String] as? Int, ownerPid == pid,
                       let boundsDict = win[kCGWindowBounds as String] as? [String: CGFloat] {
                        let w = boundsDict["Width"] ?? 0
                        let h = boundsDict["Height"] ?? 0
                        if w >= screenFrame.width && h >= screenFrame.height {
                            return true
                        }
                    }
                }
            }
        }
    }

    return false
}

func appIconPngDataUrl(_ app: NSRunningApplication?) -> String {
    guard let icon = app?.icon else { return "" }
    let targetSize = NSSize(width: 32, height: 32)
    let img = NSImage(size: targetSize)
    img.lockFocus()
    icon.draw(in: NSRect(origin: .zero, size: targetSize), from: .zero, operation: .copy, fraction: 1.0)
    img.unlockFocus()
    guard let tiff = img.tiffRepresentation,
          let rep = NSBitmapImageRep(data: tiff),
          let png = rep.representation(using: .png, properties: [:]) else {
        return ""
    }
    return "data:image/png;base64," + png.base64EncodedString()
}

func listOpenWindows(maxCount: Int = 8) -> [[String: Any]] {
    var out: [[String: Any]] = []
    var seenPids = Set<Int32>()
    let runningByPid = Dictionary(
        NSWorkspace.shared.runningApplications.map { ($0.processIdentifier, $0) },
        uniquingKeysWith: { first, _ in first }
    )
    guard let windowList = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] else {
        return out
    }
    for win in windowList {
        let layer = (win[kCGWindowLayer as String] as? Int) ?? 0
        if layer != 0 { continue }
        guard let ownerPid = win[kCGWindowOwnerPID as String] as? Int32 else { continue }
        let ownerName = (win[kCGWindowOwnerName as String] as? String) ?? ""
        if ownerName.isEmpty || ownerName == "Window Server" || ownerName == "Dock" || ownerName == "Kaona Wheel" {
            continue
        }
        if seenPids.contains(ownerPid) { continue }
        seenPids.insert(ownerPid)
        let rawTitle = (win[kCGWindowName as String] as? String) ?? ""
        let app = runningByPid[ownerPid]
        let bundlePath = app?.bundleURL?.path ?? ""
        let bundleBase = bundlePath.isEmpty ? ownerName : URL(fileURLWithPath: bundlePath).lastPathComponent
        let label = rawTitle.isEmpty ? ownerName : rawTitle
        out.append([
            "hwnd": Int(ownerPid),
            "pid": Int(ownerPid),
            "appLabel": ownerName,
            "title": label,
            "exeName": bundleBase,
            "exePath": bundlePath,
            "iconDataUrl": appIconPngDataUrl(app)
        ])
        if out.count >= maxCount { break }
    }
    return out
}

func isPasteboardConfidential() -> Bool {
    guard let types = NSPasteboard.general.types else { return false }
    let confidentialRaw: Set<String> = [
        "org.nspasteboard.ConcealedType",
        "org.nspasteboard.TransientType",
        "org.nspasteboard.AutoGeneratedType",
        "de.petermaurer.TransientPasteboardType",
        "com.agilebits.onepassword",
        "net.antelle.keeweb"
    ]
    for t in types {
        if confidentialRaw.contains(t.rawValue) {
            return true
        }
    }
    return false
}

/// Result holder for the async ScreenCaptureKit call awaited synchronously below.
final class CapturedImageBox: @unchecked Sendable {
    var image: CGImage?
}

/// Image of a screen rectangle (global coordinates, top-left origin).
///  - macOS 15.2+: ScreenCaptureKit (SCScreenshotManager.captureImage(in:)).
///  - older systems: CGWindowListCreateImage, looked up at run time because the
///    macOS 15+ SDK no longer lets code call it directly.
/// Both need the Screen Recording permission; nil when refused or unavailable.
func captureScreenRect(_ rect: CGRect) -> CGImage? {
    if #available(macOS 15.2, *) {
        let box = CapturedImageBox()
        let done = DispatchSemaphore(value: 0)
        Task.detached {
            box.image = try? await SCScreenshotManager.captureImage(in: rect)
            done.signal()
        }
        _ = done.wait(timeout: .now() + 1.5)
        return box.image
    }
    typealias CreateImageFn = @convention(c) (CGRect, UInt32, UInt32, UInt32) -> Unmanaged<CGImage>?
    guard let sym = dlsym(UnsafeMutableRawPointer(bitPattern: -2) /* RTLD_DEFAULT */, "CGWindowListCreateImage") else {
        return nil
    }
    let createImage = unsafeBitCast(sym, to: CreateImageFn.self)
    return createImage(
        rect,
        CGWindowListOption.optionOnScreenOnly.rawValue,
        kCGNullWindowID,
        CGWindowImageOption.nominalResolution.rawValue
    )?.takeRetainedValue()
}

func pickScreenColorAt(x: Int, y: Int) -> (String, Int, Int, Int) {
    let rect = CGRect(x: CGFloat(x), y: CGFloat(y), width: 1, height: 1)
    if let cgImg = captureScreenRect(rect),
       let dataProvider = cgImg.dataProvider,
       let data = dataProvider.data,
       let ptr = CFDataGetBytePtr(data),
       CFDataGetLength(data) >= 3 {
        let bpp = cgImg.bitsPerPixel / 8
        if bpp >= 3 {
            // CGBitmapInfo on macOS screen capture is typically BGRA (premultipliedFirst / byteOrder32Little)
            let byteOrder = cgImg.bitmapInfo.intersection(.byteOrderMask)
            let r: Int
            let g: Int
            let b: Int
            if byteOrder == .byteOrder32Little {
                b = Int(ptr[0])
                g = Int(ptr[1])
                r = Int(ptr[2])
            } else {
                r = Int(ptr[0])
                g = Int(ptr[1])
                b = Int(ptr[2])
            }
            let hex = String(format: "#%02X%02X%02X", r, g, b)
            return (hex, r, g, b)
        }
    }
    return ("#2AA6A0", 42, 166, 160)
}

func macKeyCode(for name: String) -> CGKeyCode? {
    let map: [String: CGKeyCode] = [
        "A": 0, "S": 1, "D": 2, "F": 3, "H": 4, "G": 5, "Z": 6, "X": 7, "C": 8, "V": 9,
        "B": 11, "Q": 12, "W": 13, "E": 14, "R": 15, "Y": 16, "T": 17, "1": 18, "2": 19,
        "3": 20, "4": 21, "6": 22, "5": 23, "=": 24, "9": 25, "7": 26, "-": 27, "8": 28,
        "0": 29, "]": 30, "O": 31, "U": 32, "[": 33, "I": 34, "P": 35, "RETURN": 36, "ENTER": 36,
        "L": 37, "J": 38, "K": 40, ";": 41, "\\": 42, ",": 43, "/": 44, "N": 45, "M": 46,
        ".": 47, "TAB": 48, "SPACE": 49, "`": 50, "BACKSPACE": 51, "DELETE": 117, "ESCAPE": 53, "ESC": 53,
        "F1": 122, "F2": 120, "F3": 99, "F4": 118, "F5": 96, "F6": 97, "F7": 98, "F8": 100,
        "F9": 101, "F10": 109, "F11": 103, "F12": 111, "F13": 105, "F14": 107, "F15": 113,
        "F16": 106, "F17": 64, "F18": 79, "F19": 80, "F20": 90,
        "LEFT": 123, "ARROWLEFT": 123, "RIGHT": 124, "ARROWRIGHT": 124,
        "DOWN": 125, "ARROWDOWN": 125, "UP": 126, "ARROWUP": 126,
        "PLUS": 24, "MINUS": 27, "'": 39
    ]
    let upper = name.uppercased()
    if let code = map[upper] { return code }
    // A captured key without a name is saved as "Key<code>" (see macKeyName).
    if upper.hasPrefix("KEY"), let code = UInt16(upper.dropFirst(3)) { return CGKeyCode(code) }
    return nil
}

func sendMacChord(_ keys: [String]) {
    var flags = CGEventFlags()
    var mainKey: CGKeyCode? = nil
    let upper = keys.map { $0.uppercased() }

    // Keep physical Control on macOS for browser tab switching (Ctrl+Tab) and integrated terminal (Ctrl+`)
    let keepPhysicalCtrl = upper.contains("TAB") || upper.contains("`") || upper.contains("ALT")

    for k in upper {
        switch k {
        case "WIN", "META", "CMD", "COMMAND", "SUPER", "PRIMARY":
            flags.insert(.maskCommand)
        case "CTRL", "CONTROL":
            if !keepPhysicalCtrl {
                // Map standard shortcuts (Ctrl+C/V/X/Z/Y/A/S/F/P/T/N/W/L/R/K/I/\, Ctrl+Shift+T/N/Z) to Command on macOS
                flags.insert(.maskCommand)
            } else {
                flags.insert(.maskControl)
            }
        case "ALT", "OPTION":
            flags.insert(.maskAlternate)
        case "SHIFT":
            flags.insert(.maskShift)
        default:
            if let code = macKeyCode(for: k) {
                mainKey = code
            }
        }
    }

    // Special translation: Ctrl+Y (Redo on Windows) -> Cmd+Shift+Z on macOS
    if upper == ["CTRL", "Y"] {
        flags = [.maskCommand, .maskShift]
        mainKey = macKeyCode(for: "Z")
    }

    guard let keyCode = mainKey,
          let src = CGEventSource(stateID: .hidSystemState),
          let down = CGEvent(keyboardEventSource: src, virtualKey: keyCode, keyDown: true),
          let up = CGEvent(keyboardEventSource: src, virtualKey: keyCode, keyDown: false) else {
        return
    }
    down.flags = flags
    up.flags = flags
    down.setIntegerValueField(.eventSourceUserData, value: MAGIC_EVENT_USER_DATA)
    up.setIntegerValueField(.eventSourceUserData, value: MAGIC_EVENT_USER_DATA)
    down.post(tap: .cghidEventTap)
    usleep(12_000)
    up.post(tap: .cghidEventTap)
}

func typeUnicodeText(_ text: String) {
    guard let src = CGEventSource(stateID: .hidSystemState) else { return }
    let utf16 = Array(text.utf16)
    guard let down = CGEvent(keyboardEventSource: src, virtualKey: 0, keyDown: true),
          let up = CGEvent(keyboardEventSource: src, virtualKey: 0, keyDown: false) else { return }
    down.keyboardSetUnicodeString(stringLength: utf16.count, unicodeString: utf16)
    up.keyboardSetUnicodeString(stringLength: utf16.count, unicodeString: utf16)
    down.setIntegerValueField(.eventSourceUserData, value: MAGIC_EVENT_USER_DATA)
    up.setIntegerValueField(.eventSourceUserData, value: MAGIC_EVENT_USER_DATA)
    down.post(tap: .cghidEventTap)
    up.post(tap: .cghidEventTap)
}

func snapFrontmostWindow(_ mode: String) {
    guard let app = NSWorkspace.shared.frontmostApplication else { return }
    let axApp = AXUIElementCreateApplication(app.processIdentifier)
    var focusedWin: AnyObject?
    guard AXUIElementCopyAttributeValue(axApp, kAXFocusedWindowAttribute as CFString, &focusedWin) == .success,
          let winObj = focusedWin else { return }
    let axWin = winObj as! AXUIElement

    if mode == "minimize" {
        AXUIElementSetAttributeValue(axWin, kAXMinimizedAttribute as CFString, kCFBooleanTrue)
        return
    }
    AXUIElementSetAttributeValue(axWin, kAXMinimizedAttribute as CFString, kCFBooleanFalse)

    let screens = NSScreen.screens
    guard !screens.isEmpty else { return }
    let primaryFullH = screens[0].frame.height

    // Read current Quartz (top-left origin) window position & size
    var curPos = CGPoint.zero
    var curSize = CGSize(width: 900, height: 640)
    var posRef: AnyObject?
    if AXUIElementCopyAttributeValue(axWin, kAXPositionAttribute as CFString, &posRef) == .success,
       let pv = posRef {
        AXValueGetValue(pv as! AXValue, .cgPoint, &curPos)
    }
    var sizeRef: AnyObject?
    if AXUIElementCopyAttributeValue(axWin, kAXSizeAttribute as CFString, &sizeRef) == .success,
       let sv = sizeRef {
        AXValueGetValue(sv as! AXValue, .cgSize, &curSize)
    }

    // Determine which NSScreen contains the window's center
    let winCenterQuartzX = curPos.x + curSize.width / 2.0
    let winCenterQuartzY = curPos.y + curSize.height / 2.0
    let winCenterCocoa = CGPoint(x: winCenterQuartzX, y: primaryFullH - winCenterQuartzY)

    var screenIdx = screens.firstIndex(where: { $0.frame.contains(winCenterCocoa) })
        ?? screens.firstIndex(where: { $0 == NSScreen.main })
        ?? 0

    if mode == "next_monitor" {
        guard screens.count >= 2 else { return }
        let curVf = screens[screenIdx].visibleFrame
        let curTopY = primaryFullH - (curVf.origin.y + curVf.height)
        let nextIdx = (screenIdx + 1) % screens.count
        let nextVf = screens[nextIdx].visibleFrame
        let nextTopY = primaryFullH - (nextVf.origin.y + nextVf.height)

        let rx = max(0.0, min(0.9, (curPos.x - curVf.origin.x) / max(1.0, curVf.width)))
        let ry = max(0.0, min(0.9, (curPos.y - curTopY) / max(1.0, curVf.height)))
        var nw = min(curSize.width, nextVf.width)
        var nh = min(curSize.height, nextVf.height)
        var nx = nextVf.origin.x + rx * nextVf.width
        var ny = nextTopY + ry * nextVf.height
        if nx + nw > nextVf.origin.x + nextVf.width { nx = nextVf.origin.x + nextVf.width - nw }
        if ny + nh > nextTopY + nextVf.height { ny = nextTopY + nextVf.height - nh }

        var newPos = CGPoint(x: nx, y: ny)
        var newSize = CGSize(width: nw, height: nh)
        if let posVal = AXValueCreate(.cgPoint, &newPos) {
            AXUIElementSetAttributeValue(axWin, kAXPositionAttribute as CFString, posVal)
        }
        if let sizeVal = AXValueCreate(.cgSize, &newSize) {
            AXUIElementSetAttributeValue(axWin, kAXSizeAttribute as CFString, sizeVal)
        }
        return
    }

    let screen = screens[screenIdx]
    let vf = screen.visibleFrame
    let topY = primaryFullH - (vf.origin.y + vf.height)

    var x = vf.origin.x
    var y = topY
    var w = vf.width
    var h = vf.height

    switch mode {
    case "maximize": break
    case "left": w = vf.width / 2
    case "right": x = vf.origin.x + vf.width / 2; w = vf.width / 2
    case "top": h = vf.height / 2
    case "bottom": y = topY + vf.height / 2; h = vf.height / 2
    case "tl": w = vf.width / 2; h = vf.height / 2
    case "tr": x = vf.origin.x + vf.width / 2; w = vf.width / 2; h = vf.height / 2
    case "bl": y = topY + vf.height / 2; w = vf.width / 2; h = vf.height / 2
    case "br": x = vf.origin.x + vf.width / 2; y = topY + vf.height / 2; w = vf.width / 2; h = vf.height / 2
    case "third_left": w = vf.width / 3
    case "third_center": x = vf.origin.x + vf.width / 3; w = vf.width / 3
    case "third_right": x = vf.origin.x + (vf.width * 2 / 3); w = vf.width / 3
    case "center75":
        w = vf.width * 0.75; h = vf.height * 0.78
        x = vf.origin.x + (vf.width - w) / 2; y = topY + (vf.height - h) / 2
    default: break
    }

    var pos = CGPoint(x: x, y: y)
    var size = CGSize(width: w, height: h)
    if let posVal = AXValueCreate(.cgPoint, &pos) {
        AXUIElementSetAttributeValue(axWin, kAXPositionAttribute as CFString, posVal)
    }
    if let sizeVal = AXValueCreate(.cgSize, &size) {
        AXUIElementSetAttributeValue(axWin, kAXSizeAttribute as CFString, sizeVal)
    }
}

func readDragPasteboardFiles() -> [String] {
    let pb = NSPasteboard(name: .drag)
    var out: [String] = []
    if let urls = pb.readObjects(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true]) as? [URL] {
        for u in urls {
            let p = u.path
            if !p.isEmpty && !out.contains(p) { out.append(p) }
        }
    }
    return out
}

func handleTriggerDown(at loc: CGPoint, source: String) -> Bool {
    let fg = inspectFrontmostWindow(includeChildren: false)
    if shouldSkipTriggerForForeground(fg) {
        return false
    }

    state.isTriggerHeld = true
    state.heldSource = source
    state.wheelOpen = true
    state.triggerDownPt = loc
    state.virtualWheelPt = loc

    let isDragging = state.leftButtonDown
    var dragFiles: [String] = []
    if isDragging {
        dragFiles = readDragPasteboardFiles()
        state.dropDragActive = true
    } else {
        state.dropDragActive = false
    }

    let (vol, muted) = getAudioState()
    emit([
        "ev": "trigger_down",
        "source": source,
        "x": Int(loc.x),
        "y": Int(loc.y),
        "ts": CFAbsoluteTimeGetCurrent() * 1000.0,
        "volume": vol,
        "muted": muted,
        "fg": fg,
        "foreground": fg,
        "isFileDrag": isDragging && !dragFiles.isEmpty,
        "draggedFiles": dragFiles
    ])

    if isDragging && dragFiles.isEmpty {
        // Retry reading drag pasteboard 40ms later on main queue in case Finder populated it asynchronously
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.04) {
            guard state.wheelOpen && state.leftButtonDown else { return }
            let delayedFiles = readDragPasteboardFiles()
            if !delayedFiles.isEmpty {
                state.dropDragActive = true
                emit(["ev": "drag_files_detected", "files": delayedFiles])
            }
        }
    }
    return true
}

func macKeyName(for kc: Int64) -> String {
    let reverseKeyMap: [Int64: String] = [
        49: "Space", 48: "Tab", 36: "Enter", 51: "Backspace", 117: "Delete", 53: "Escape", 50: "`",
        105: "F13", 107: "F14", 113: "F15", 106: "F16", 64: "F17", 79: "F18", 80: "F19", 90: "F20",
        122: "F1", 120: "F2", 99: "F3", 118: "F4", 96: "F5", 97: "F6", 98: "F7", 100: "F8",
        101: "F9", 109: "F10", 103: "F11", 111: "F12",
        123: "ArrowLeft", 124: "ArrowRight", 125: "ArrowDown", 126: "ArrowUp",
        0: "A", 1: "S", 2: "D", 3: "F", 4: "H", 5: "G", 6: "Z", 7: "X", 8: "C", 9: "V",
        11: "B", 12: "Q", 13: "W", 14: "E", 15: "R", 16: "Y", 17: "T", 31: "O", 32: "U",
        34: "I", 35: "P", 37: "L", 38: "J", 40: "K", 45: "N", 46: "M",
        18: "1", 19: "2", 20: "3", 21: "4", 23: "5", 22: "6", 26: "7", 28: "8", 25: "9", 29: "0",
        24: "=", 27: "-", 30: "]", 33: "[", 39: "'", 41: ";", 42: "\\", 43: ",", 44: "/", 47: "."
    ]
    return reverseKeyMap[kc] ?? "Key\(kc)"
}

func shouldRemapMouseButton(_ buttonName: String) -> (Bool, [String: Any]) {
    let rules = state.buttonRemapRules
    if rules.isEmpty { return (false, [:]) }
    let fg = inspectFrontmostWindow(includeChildren: false)
    let fgPid = (fg["pid"] as? Int) ?? 0
    if fgPid == Int(getpid()) || (state.parentPid > 0 && fgPid == Int(state.parentPid)) {
        return (false, fg)
    }
    let exe = normalizeExeToken((fg["exeName"] as? String) ?? "")
    if exe == "kaona wheel" || exe == "kaona-wheel" {
        return (false, fg)
    }
    if shouldSkipTriggerForForeground(fg) { return (false, fg) }

    let title = ((fg["title"] as? String) ?? "").lowercased()
    let childList = (fg["childExes"] as? [String]) ?? []
    let childSet = Set(childList.map { normalizeExeToken($0) }.filter { !$0.isEmpty })

    // 1. Manual profile override
    for r in rules where r.isManualOverride {
        if r.passthroughButtons.contains(buttonName) { return (false, fg) }
        if r.remapButtons.contains(buttonName) { return (true, fg) }
    }

    // 2. App-specific profile match (exe / child CLI exe first, then window title)
    var matchedAppRule: ButtonRemapRule? = nil
    if !exe.isEmpty || !childSet.isEmpty {
        for r in rules where !r.isDefault {
            let exeMatch = !exe.isEmpty && r.matchExes.contains(exe)
            let childMatch = !childSet.isEmpty && !r.matchChildExes.isDisjoint(with: childSet)
            if exeMatch || childMatch {
                matchedAppRule = r
                break
            }
        }
    }
    if matchedAppRule == nil && !title.isEmpty {
        for r in rules where !r.isDefault {
            if r.matchTitles.contains(where: { !$0.isEmpty && title.contains($0) }) {
                matchedAppRule = r
                break
            }
        }
    }
    if let appRule = matchedAppRule {
        if appRule.passthroughButtons.contains(buttonName) { return (false, fg) }
        if appRule.remapButtons.contains(buttonName) { return (true, fg) }
    }

    // 3. Global fallback rule
    for r in rules where r.isDefault {
        if r.passthroughButtons.contains(buttonName) { return (false, fg) }
        if r.remapButtons.contains(buttonName) { return (true, fg) }
    }
    return (false, fg)
}

func appendRecordedStep(_ step: [String: Any]) {
    recordLock.lock()
    var enriched = step
    let now = CFAbsoluteTimeGetCurrent()
    let deltaMs = max(0, min(15_000, Int(((now - state.recordLastTime) * 1000.0).rounded())))
    state.recordLastTime = now
    enriched["id"] = "step_\(state.recordedSteps.count + 1)"
    enriched["delayMs"] = deltaMs
    state.recordedSteps.append(enriched)
    let totalCount = state.recordedSteps.count
    recordLock.unlock()

    var evPayload = enriched
    evPayload["ev"] = "record_step"
    evPayload["step"] = enriched
    evPayload["count"] = totalCount
    emit(evPayload)
}

func stopMacroRecordingAndEmit() {
    recordLock.lock()
    let wasRecording = state.recordingMacro
    state.recordingMacro = false
    let steps = state.recordedSteps
    recordLock.unlock()
    if wasRecording {
        emit(["ev": "record_stopped", "steps": steps])
    }
}

func postMacMouseButton(_ buttonName: String, down: Bool, at pt: CGPoint) {
    guard let src = CGEventSource(stateID: .hidSystemState) else { return }
    let evType: CGEventType
    let cgBtn: CGMouseButton
    switch buttonName.lowercased() {
    case "right":
        evType = down ? .rightMouseDown : .rightMouseUp
        cgBtn = .right
    case "middle":
        evType = down ? .otherMouseDown : .otherMouseUp
        cgBtn = .center
    default:
        evType = down ? .leftMouseDown : .leftMouseUp
        cgBtn = .left
    }
    if let ev = CGEvent(mouseEventSource: src, mouseType: evType, mouseCursorPosition: pt, mouseButton: cgBtn) {
        ev.setIntegerValueField(.eventSourceUserData, value: MAGIC_EVENT_USER_DATA)
        ev.post(tap: .cghidEventTap)
    }
}

func stopMacMacro() {
    state.macroAbort = true
    if state.macroRunning {
        state.macroRunning = false
        emit(["ev": "macro_state", "running": false, "macroId": state.activeMacroId, "mode": "idle", "iteration": 0])
    }
}

func startMacMacroExecution(_ obj: [String: Any]) {
    let macroId = (obj["macroId"] as? String) ?? "macro"
    let mode = (obj["mode"] as? String) ?? "once"
    if mode == "toggle_loop" && state.macroRunning && state.activeMacroId == macroId {
        stopMacMacro()
        return
    }
    stopMacMacro()
    guard let steps = obj["steps"] as? [[String: Any]], !steps.isEmpty else { return }
    let repeatCount = max(1, (obj["repeatCount"] as? Int) ?? 1)
    let coordMode = (obj["coordMode"] as? String) ?? "relative_cursor"

    state.macroAbort = false
    state.macroRunning = true
    state.activeMacroId = macroId

    DispatchQueue.global(qos: .userInteractive).async {
        let startCursor = CGEvent(source: nil)?.location ?? .zero
        var iter = 0
        while !state.macroAbort {
            iter += 1
            emit(["ev": "macro_state", "running": true, "macroId": macroId, "mode": mode, "iteration": iter])

            for step in steps {
                if state.macroAbort { break }
                let stype = (step["type"] as? String) ?? ""
                if stype == "delay" {
                    let ms = max(0, (step["ms"] as? Int) ?? (step["delayMs"] as? Int) ?? 100)
                    if ms > 0 { usleep(useconds_t(ms * 1000)) }
                    continue
                }

                let targetPt: CGPoint = {
                    if coordMode == "absolute", let x = step["x"] as? Int, let y = step["y"] as? Int {
                        return CGPoint(x: x, y: y)
                    }
                    let rx = (step["relCursorX"] as? Int) ?? 0
                    let ry = (step["relCursorY"] as? Int) ?? 0
                    return CGPoint(x: startCursor.x + CGFloat(rx), y: startCursor.y + CGFloat(ry))
                }()

                switch stype {
                case "chord":
                    if let keys = step["keys"] as? [String] { sendMacChord(keys) }
                case "key_tap":
                    if let k = step["key"] as? String { sendMacChord([k]) }
                case "key_down", "key_up":
                    if let k = step["key"] as? String,
                       let kc = macKeyCode(for: k),
                       let src = CGEventSource(stateID: .hidSystemState),
                       let ev = CGEvent(keyboardEventSource: src, virtualKey: kc, keyDown: stype == "key_down") {
                        ev.setIntegerValueField(.eventSourceUserData, value: MAGIC_EVENT_USER_DATA)
                        ev.post(tap: .cghidEventTap)
                    }
                case "text":
                    if let txt = step["text"] as? String { typeUnicodeText(txt) }
                case "mouse_click":
                    let btn = (step["button"] as? String) ?? "left"
                    postMacMouseButton(btn, down: true, at: targetPt)
                    usleep(14_000)
                    postMacMouseButton(btn, down: false, at: targetPt)
                case "mouse_down":
                    postMacMouseButton((step["button"] as? String) ?? "left", down: true, at: targetPt)
                case "mouse_up":
                    postMacMouseButton((step["button"] as? String) ?? "left", down: false, at: targetPt)
                case "mouse_move":
                    if let src = CGEventSource(stateID: .hidSystemState),
                       let mv = CGEvent(mouseEventSource: src, mouseType: .mouseMoved, mouseCursorPosition: targetPt, mouseButton: .left) {
                        mv.setIntegerValueField(.eventSourceUserData, value: MAGIC_EVENT_USER_DATA)
                        mv.post(tap: .cghidEventTap)
                    }
                case "wheel_v", "wheel_h":
                    let delta = Int32(((step["delta"] as? Int) ?? 120) / 30)
                    if let src = CGEventSource(stateID: .hidSystemState),
                       let sc = CGEvent(
                           scrollWheelEvent2Source: src,
                           units: .line,
                           wheelCount: 2,
                           wheel1: stype == "wheel_v" ? delta : 0,
                           wheel2: stype == "wheel_h" ? delta : 0,
                           wheel3: 0
                       ) {
                        sc.setIntegerValueField(.eventSourceUserData, value: MAGIC_EVENT_USER_DATA)
                        sc.post(tap: .cghidEventTap)
                    }
                default:
                    break
                }

                let waitMs = max(0, (step["delayMs"] as? Int) ?? 20)
                if waitMs > 0 && !state.macroAbort {
                    usleep(useconds_t(waitMs * 1000))
                }
            }

            if mode == "once" { break }
            if mode == "repeat_n" && iter >= repeatCount { break }
            if mode == "while_held" && !state.isTriggerHeld { break }
            usleep(15_000)
        }
        state.macroRunning = false
        emit(["ev": "macro_state", "running": false, "macroId": macroId, "mode": "idle", "iteration": iter])
    }
}

var globalEventTap: CFMachPort? = nil

func eventTapCallback(proxy: CGEventTapProxy, type: CGEventType, event: CGEvent, refcon: UnsafeMutableRawPointer?) -> Unmanaged<CGEvent>? {
    if type == .tapDisabledByTimeout || type == .tapDisabledByUserInput {
        state.isTriggerHeld = false
        state.heldSource = ""
        if let tap = globalEventTap {
            CGEvent.tapEnable(tap: tap, enable: true)
        }
        return Unmanaged.passUnretained(event)
    }

    if event.getIntegerValueField(.eventSourceUserData) == MAGIC_EVENT_USER_DATA {
        return Unmanaged.passUnretained(event)
    }

    let loc = event.location

    if type == .rightMouseUp && state.swallowNextRightUp {
        state.swallowNextRightUp = false
        return nil
    }
    if type == .otherMouseUp && state.swallowRemapButtonUp >= 0 {
        let btn = event.getIntegerValueField(.mouseEventButtonNumber)
        if btn == state.swallowRemapButtonUp {
            state.swallowRemapButtonUp = -1
            return nil
        }
    }

    if type == .leftMouseDown {
        state.leftButtonDown = true
    } else if type == .leftMouseUp {
        state.leftButtonDown = false
        if state.dropDragActive && state.wheelOpen {
            state.dropDragActive = false
            emit([
                "ev": "drag_drop_release",
                "x": Int(state.virtualWheelPt.x),
                "y": Int(state.virtualWheelPt.y),
                "dx": Int(state.virtualWheelPt.x - state.triggerDownPt.x),
                "dy": Int(state.virtualWheelPt.y - state.triggerDownPt.y)
            ])
        }
        if state.swallowNextLeftUp {
            state.swallowNextLeftUp = false
            return nil
        }
    }

    // 0. Live Macro Recording Mode (Escape stops recording)
    if state.recordingMacro {
        if type == .keyDown {
            let kc = event.getIntegerValueField(.keyboardEventKeycode)
            if kc == 53 {
                stopMacroRecordingAndEmit()
                return nil
            }
            appendRecordedStep(["type": "key_down", "key": macKeyName(for: kc), "vk": Int(kc)])
        } else if type == .keyUp {
            let kc = event.getIntegerValueField(.keyboardEventKeycode)
            appendRecordedStep(["type": "key_up", "key": macKeyName(for: kc), "vk": Int(kc)])
        } else if type == .leftMouseDown || type == .leftMouseUp {
            appendRecordedStep([
                "type": type == .leftMouseDown ? "mouse_down" : "mouse_up",
                "button": "left",
                "x": Int(loc.x),
                "y": Int(loc.y),
                "relCursorX": Int(loc.x - state.recordStartPt.x),
                "relCursorY": Int(loc.y - state.recordStartPt.y)
            ])
        } else if type == .rightMouseDown || type == .rightMouseUp {
            appendRecordedStep([
                "type": type == .rightMouseDown ? "mouse_down" : "mouse_up",
                "button": "right",
                "x": Int(loc.x),
                "y": Int(loc.y),
                "relCursorX": Int(loc.x - state.recordStartPt.x),
                "relCursorY": Int(loc.y - state.recordStartPt.y)
            ])
        } else if state.recordMoves && type == .mouseMoved {
            let now = CFAbsoluteTimeGetCurrent()
            if now - state.recordLastMoveTime >= 0.04 {
                state.recordLastMoveTime = now
                appendRecordedStep([
                    "type": "mouse_move",
                    "x": Int(loc.x),
                    "y": Int(loc.y),
                    "relCursorX": Int(loc.x - state.recordStartPt.x),
                    "relCursorY": Int(loc.y - state.recordStartPt.y)
                ])
            }
        }
        return Unmanaged.passUnretained(event)
    }

    // 1. Trigger capture mode
    if state.capturingTrigger {
        if type == .otherMouseDown {
            let btn = event.getIntegerValueField(.mouseEventButtonNumber)
            // Only the buttons a trigger can use (2 middle, 3 back, 4 forward). Any
            // other one (6th, 7th button...) used to be saved as "MiddleClick" by
            // mistake: it now passes through and the capture keeps listening.
            if btn != 2 && btn != 3 && btn != 4 {
                return Unmanaged.passUnretained(event)
            }
            let name = btn == 4 ? "Mouse5" : btn == 3 ? "Mouse4" : "MiddleClick"
            state.capturingTrigger = false
            state.swallowRemapButtonUp = btn
            emit([
                "ev": "trigger_captured",
                "kind": "mouse",
                "mouseButton": name,
                "label": name == "Mouse5" ? "Bouton Souris 5 (Pouce Avant)" : name == "Mouse4" ? "Bouton Souris 4 (Pouce Arrière)" : "Clic Molette Central"
            ])
            return nil
        }
        if type == .keyDown {
            let kc = event.getIntegerValueField(.keyboardEventKeycode)
            // Ignore pure modifier presses while capturing
            if [54, 55, 56, 57, 58, 59, 60, 61, 62].contains(kc) {
                return nil
            }
            state.capturingTrigger = false
            let keyName = macKeyName(for: kc)
            let c = event.flags.contains(.maskControl)
            let a = event.flags.contains(.maskAlternate)
            let s = event.flags.contains(.maskShift)
            let w = event.flags.contains(.maskCommand)
            var parts: [String] = []
            if c { parts.append("Ctrl") }
            if a { parts.append("Alt") }
            if s { parts.append("Shift") }
            if w { parts.append("Cmd") }
            parts.append(keyName)
            let chordLabel = parts.joined(separator: " + ")
            emit([
                "ev": "trigger_captured",
                "kind": "key",
                "key": keyName,
                "vk": Int(kc),
                "ctrl": c,
                "alt": a,
                "shift": s,
                "win": w,
                "label": chordLabel
            ])
            return nil
        }
    }

    if state.paused || CFAbsoluteTimeGetCurrent() < state.suppressTriggerUntilTime {
        return Unmanaged.passUnretained(event)
    }

    // 2. Primary & Secondary Mouse Triggers + Per-App Mouse Button Remapping (Mouse5 = 4, Mouse4 = 3, MiddleClick = 2)
    if type == .otherMouseDown || type == .otherMouseUp {
        let btn = event.getIntegerValueField(.mouseEventButtonNumber)
        let primWanted: Int64 = state.triggerMouseButton == "Mouse5" ? 4 : state.triggerMouseButton == "Mouse4" ? 3 : 2
        let secWanted: Int64 = state.secondaryMouseButton == "Mouse5" ? 4 : state.secondaryMouseButton == "Mouse4" ? 3 : 2
        let isPrimMouse = state.triggerKind == "mouse" && btn == primWanted
        let isSecMouse = state.secondaryEnabled && state.secondaryKind == "mouse" && btn == secWanted

        if isPrimMouse || isSecMouse {
            let src = isPrimMouse ? "primary" : "secondary"
            if type == .otherMouseDown && !state.isTriggerHeld {
                if !handleTriggerDown(at: loc, source: src) {
                    return Unmanaged.passUnretained(event)
                }
                return nil
            } else if type == .otherMouseUp && state.isTriggerHeld && state.heldSource == src {
                state.isTriggerHeld = false
                state.heldSource = ""
                state.dropDragActive = false
                if !state.wheelLocked { state.wheelOpen = false }
                emit([
                    "ev": "trigger_up",
                    "x": Int(state.virtualWheelPt.x),
                    "y": Int(state.virtualWheelPt.y),
                    "dx": Int(state.virtualWheelPt.x - state.triggerDownPt.x),
                    "dy": Int(state.virtualWheelPt.y - state.triggerDownPt.y),
                    "ts": CFAbsoluteTimeGetCurrent() * 1000.0
                ])
                return nil
            }
            if type == .otherMouseUp { return nil }
        }

        // Per-application Mouse4 / Mouse5 / MiddleClick remapping when wheel is closed
        if type == .otherMouseDown && !state.wheelOpen && !state.isTriggerHeld {
            let btnName: String? = btn == 4 ? "Mouse5" : btn == 3 ? "Mouse4" : btn == 2 ? "MiddleClick" : nil
            if let bName = btnName {
                let (matched, fg) = shouldRemapMouseButton(bName)
                if matched {
                    state.swallowRemapButtonUp = btn
                    emit([
                        "ev": "mouse_button_remap",
                        "button": bName,
                        "x": Int(loc.x),
                        "y": Int(loc.y),
                        "fg": fg
                    ])
                    return nil
                }
            }
        }
    }

    // 3. Key Triggers (Universal F14 = keycode 107 + Primary Key Trigger + Secondary Key Trigger)
    if type == .keyDown || type == .keyUp {
        let kc = event.getIntegerValueField(.keyboardEventKeycode)
        let cFlag = event.flags.contains(.maskControl)
        let aFlag = event.flags.contains(.maskAlternate)
        let sFlag = event.flags.contains(.maskShift)
        let wFlag = event.flags.contains(.maskCommand)

        if type == .keyDown && kc == 53 && state.macroRunning {
            stopMacMacro()
            return nil
        }

        let isUniversalF14 = (kc == 107) && !cFlag && !aFlag && !sFlag && !wFlag
        let isPrimKey: Bool = {
            guard state.triggerKind == "key", let wantedKc = macKeyCode(for: state.triggerKey) else { return false }
            if kc != Int64(wantedKc) { return false }
            if type == .keyUp && state.isTriggerHeld && state.heldSource == "primary" { return true }
            return cFlag == state.triggerCtrl && aFlag == state.triggerAlt && sFlag == state.triggerShift && wFlag == state.triggerWin
        }()
        let isSecKey: Bool = {
            guard state.secondaryEnabled && state.secondaryKind == "key", let wantedKc = macKeyCode(for: state.secondaryKey) else { return false }
            if kc != Int64(wantedKc) { return false }
            if type == .keyUp && state.isTriggerHeld && state.heldSource == "secondary" { return true }
            return cFlag == state.secondaryCtrl && aFlag == state.secondaryAlt && sFlag == state.secondaryShift && wFlag == state.secondaryWin
        }()

        if isUniversalF14 || isPrimKey || isSecKey {
            let src = (isUniversalF14 || isPrimKey) ? "primary" : "secondary"
            if type == .keyDown && !state.isTriggerHeld {
                if !handleTriggerDown(at: loc, source: src) {
                    return Unmanaged.passUnretained(event)
                }
                return nil
            } else if type == .keyUp && state.isTriggerHeld && state.heldSource == src {
                state.isTriggerHeld = false
                state.heldSource = ""
                state.dropDragActive = false
                if !state.wheelLocked { state.wheelOpen = false }
                emit([
                    "ev": "trigger_up",
                    "x": Int(state.virtualWheelPt.x),
                    "y": Int(state.virtualWheelPt.y),
                    "dx": Int(state.virtualWheelPt.x - state.triggerDownPt.x),
                    "dy": Int(state.virtualWheelPt.y - state.triggerDownPt.y),
                    "ts": CFAbsoluteTimeGetCurrent() * 1000.0
                ])
                return nil
            }
            return nil
        }

        if state.wheelOpen && !state.typingInTool && type == .keyDown {
            if kc == 53 {
                state.wheelOpen = false
                state.wheelLocked = false
                state.isTriggerHeld = false
                emit(["ev": "wheel_key", "key": "Escape"])
                return nil
            }
            if kc == 51 {
                emit(["ev": "wheel_key", "key": "Backspace"])
                return nil
            }
            if kc == 14 && !cFlag && !aFlag && !wFlag {
                state.wheelLocked = true
                emit(["ev": "wheel_key", "key": "EditWheel"])
                return nil
            }
            if kc == 49 || kc == 44 {
                state.wheelLocked = true
                emit(["ev": "wheel_key", "key": "OmniSearch"])
                return nil
            }
            if kc == 48 {
                emit(["ev": "wheel_key", "key": "Tab"])
                return nil
            }
            if kc == 36 {
                emit(["ev": "wheel_key", "key": "Enter"])
                return nil
            }
            let arrowMap: [Int64: String] = [123: "ArrowLeft", 124: "ArrowRight", 125: "ArrowDown", 126: "ArrowUp"]
            if let arrowKey = arrowMap[kc] {
                emit(["ev": "wheel_key", "key": arrowKey])
                return nil
            }
            let numMap: [Int64: String] = [18: "1", 19: "2", 20: "3", 21: "4", 23: "5", 22: "6", 26: "7", 28: "8", 25: "9"]
            if let numKey = numMap[kc] {
                emit(["ev": "wheel_key", "key": numKey])
                return nil
            }
        }
    }

    // 4. While Wheel is Open: clicks, right-click cancel (when held) / lock, scroll wheels & relative virtual cursor tracking
    if state.wheelOpen {
        if !state.wheelLocked && type == .leftMouseDown {
            if state.isTriggerHeld && state.thumbChordsEnabled {
                let cdx = state.virtualWheelPt.x - state.triggerDownPt.x
                let cdy = state.virtualWheelPt.y - state.triggerDownPt.y
                if cdx * cdx + cdy * cdy <= 14 * 14 {
                    state.isTriggerHeld = false
                    state.wheelOpen = false
                    state.swallowNextLeftUp = true
                    emit(["ev": "thumb_chord", "chord": "left_click"])
                    return nil
                }
            }
            state.swallowNextLeftUp = true
            emit([
                "ev": "wheel_click",
                "x": Int(state.virtualWheelPt.x),
                "y": Int(state.virtualWheelPt.y),
                "dx": Int(state.virtualWheelPt.x - state.triggerDownPt.x),
                "dy": Int(state.virtualWheelPt.y - state.triggerDownPt.y)
            ])
            return nil
        }

        if !state.wheelLocked && type == .rightMouseDown {
            if state.isTriggerHeld {
                // Right-click while holding trigger cancels Hold & Glide cleanly without firing any action
                state.isTriggerHeld = false
                state.heldSource = ""
                state.dropDragActive = false
                state.wheelOpen = false
                state.wheelLocked = false
                state.swallowNextRightUp = true
                emit(["ev": "wheel_cancel"])
                return nil
            }
            state.wheelLocked = true
            state.swallowNextRightUp = true
            emit(["ev": "wheel_key", "key": "LockWheel"])
            return nil
        }
        if !state.wheelLocked && type == .rightMouseUp {
            return nil
        }

        if type == .mouseMoved || type == .leftMouseDragged || type == .otherMouseDragged {
            if state.isTriggerHeld && !state.wheelLocked {
                let stepDx = CGFloat(event.getIntegerValueField(.mouseEventDeltaX))
                let stepDy = CGFloat(event.getIntegerValueField(.mouseEventDeltaY))
                state.virtualWheelPt.x += stepDx
                state.virtualWheelPt.y += stepDy

                let relX = state.virtualWheelPt.x - state.triggerDownPt.x
                let relY = state.virtualWheelPt.y - state.triggerDownPt.y
                let dist = hypot(relX, relY)
                let maxRadius: CGFloat = 520.0
                if dist > maxRadius {
                    let ratio = maxRadius / dist
                    state.virtualWheelPt.x = state.triggerDownPt.x + relX * ratio
                    state.virtualWheelPt.y = state.triggerDownPt.y + relY * ratio
                }
            } else {
                state.virtualWheelPt = loc
            }

            let nowNs = DispatchTime.now().uptimeNanoseconds
            if nowNs - state.lastMoveEmitNs >= 8_000_000 { // ~125 Hz cap
                state.lastMoveEmitNs = nowNs
                emit([
                    "ev": "mouse_move",
                    "x": Int(state.virtualWheelPt.x),
                    "y": Int(state.virtualWheelPt.y),
                    "dx": Int(state.virtualWheelPt.x - state.triggerDownPt.x),
                    "dy": Int(state.virtualWheelPt.y - state.triggerDownPt.y)
                ])
            }
        } else if type == .scrollWheel {
            let dy = event.getIntegerValueField(.scrollWheelEventDeltaAxis1)
            let dx = event.getIntegerValueField(.scrollWheelEventDeltaAxis2)
            if dx != 0 {
                emit(["ev": "wheel_h", "delta": Int(dx * 120), "x": Int(loc.x), "y": Int(loc.y)])
            } else if dy != 0 {
                emit(["ev": "wheel_v", "delta": Int(dy * 120), "x": Int(loc.x), "y": Int(loc.y)])
            }
            return nil
        }
    }

    return Unmanaged.passUnretained(event)
}

func handleCommand(_ obj: [String: Any]) {
    guard let cmd = obj["cmd"] as? String else { return }
    let reqId = (obj["reqId"] as? String) ?? ""

    switch cmd {
    case "ping":
        emit(["ev": "pong", "reqId": reqId, "ts": Int64(Date().timeIntervalSince1970 * 1000)])

    case "set_mouse_speed", "set_logi_dpi":
        let dpi = (obj["dpi"] as? Int) ?? 1200
        let speed = (obj["speed"] as? Int) ?? max(1, min(20, Int(round(10.0 + log2(Double(max(200, dpi)) / 1200.0) * 5.0))))
        let macScaling = max(0.25, min(5.0, Double(speed) / 10.0 * 1.5))
        let proc = Process()
        proc.executableURL = URL(fileURLWithPath: "/usr/bin/defaults")
        proc.arguments = ["write", "-g", "com.apple.mouse.scaling", "-float", String(format: "%.2f", macScaling)]
        try? proc.run()
        proc.waitUntilExit()
        emit(["ev": "mouse_speed_state", "reqId": reqId, "ok": proc.terminationStatus == 0, "speed": speed, "dpi": dpi])

    case "get_mouse_speed":
        // Same answer as Windows: { ev, reqId, ok, speed (1...20) }, plus where it was read.
        DispatchQueue.global(qos: .utility).async {
            if let reading = readMacPointerScaling() {
                emit([
                    "ev": "mouse_speed_state",
                    "reqId": reqId,
                    "ok": true,
                    "speed": macPointerScalingToSpeed(reading.scaling),
                    "scaling": reading.scaling,
                    "accelerationOff": reading.scaling < 0,
                    "source": reading.source
                ])
            } else {
                emit(["ev": "mouse_speed_state", "reqId": reqId, "ok": false, "speed": 10, "source": "none"])
            }
        }

    case "rehook":
        state.isTriggerHeld = false
        state.heldSource = ""
        if let tap = globalEventTap {
            CGEvent.tapEnable(tap: tap, enable: true)
        }
        emit([
            "ev": "rehooked",
            "reqId": reqId,
            "mouseHook": globalEventTap != nil,
            "keyboardHook": globalEventTap != nil
        ])

    case "config", "set_config":
        state.paused = (obj["paused"] as? Bool) ?? false
        state.pauseInFullscreen = (obj["pauseInFullscreen"] as? Bool) ?? true
        state.thumbChordsEnabled = (obj["thumbChordsEnabled"] as? Bool) ?? false
        if let exList = obj["excludedExes"] as? [String] {
            state.excludedExes = Set(exList.map { normalizeExeToken($0) }.filter { !$0.isEmpty })
        }
        if let rawRemaps = obj["buttonRemaps"] as? [[String: Any]] {
            var parsed: [ButtonRemapRule] = []
            let allowedButtons: Set<String> = ["Mouse4", "Mouse5", "MiddleClick"]
            for item in rawRemaps {
                if let singleBtn = item["button"] as? String, allowedButtons.contains(singleBtn) {
                    let isGlobal = (item["isGlobal"] as? Bool) ?? false
                    let passThrough = (item["passThrough"] as? Bool) ?? false
                    let exes = Set(((item["exes"] as? [String]) ?? []).map { normalizeExeToken($0) }.filter { !$0.isEmpty })
                    let childExes = Set(((item["childExes"] as? [String]) ?? []).map { normalizeExeToken($0) }.filter { !$0.isEmpty })
                    let titles = ((item["titles"] as? [String]) ?? []).map { $0.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() }.filter { !$0.isEmpty }
                    parsed.append(ButtonRemapRule(
                        profileId: (item["profileId"] as? String) ?? "",
                        isDefault: isGlobal,
                        isManualOverride: false,
                        matchExes: exes,
                        matchChildExes: childExes,
                        matchTitles: titles,
                        remapButtons: passThrough ? [] : [singleBtn],
                        passthroughButtons: passThrough ? [singleBtn] : []
                    ))
                    continue
                }
                let profileId = (item["profileId"] as? String) ?? ""
                let isDefault = (item["isDefault"] as? Bool) ?? false
                let isManualOverride = (item["isManualOverride"] as? Bool) ?? false
                let matchExes = Set(((item["matchExes"] as? [String]) ?? []).map { normalizeExeToken($0) }.filter { !$0.isEmpty })
                let matchChildExes = Set(((item["matchChildExes"] as? [String]) ?? []).map { normalizeExeToken($0) }.filter { !$0.isEmpty })
                let matchTitles = ((item["matchTitles"] as? [String]) ?? []).map { $0.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() }.filter { !$0.isEmpty }
                let remapButtons = Set(((item["remapButtons"] as? [String]) ?? []).filter { allowedButtons.contains($0) })
                let passthroughButtons = Set(((item["passthroughButtons"] as? [String]) ?? []).filter { allowedButtons.contains($0) })
                if remapButtons.isEmpty && passthroughButtons.isEmpty { continue }
                parsed.append(ButtonRemapRule(
                    profileId: profileId,
                    isDefault: isDefault,
                    isManualOverride: isManualOverride,
                    matchExes: matchExes,
                    matchChildExes: matchChildExes,
                    matchTitles: matchTitles,
                    remapButtons: remapButtons,
                    passthroughButtons: passthroughButtons
                ))
            }
            state.buttonRemapRules = parsed
        } else {
            state.buttonRemapRules = []
        }
        if let trig = obj["trigger"] as? [String: Any] {
            state.triggerKind = (trig["kind"] as? String) ?? "key"
            state.triggerMouseButton = (trig["mouseButton"] as? String) ?? "Mouse5"
            state.triggerKey = (trig["key"] as? String) ?? "Space"
            state.triggerCtrl = (trig["ctrl"] as? Bool) ?? false
            state.triggerAlt = (trig["alt"] as? Bool) ?? false
            state.triggerShift = (trig["shift"] as? Bool) ?? false
            state.triggerWin = (trig["win"] as? Bool) ?? false
        } else {
            if let tk = obj["triggerKind"] as? String { state.triggerKind = tk }
            if let mb = obj["mouseButton"] as? String { state.triggerMouseButton = mb }
            if let ky = obj["key"] as? String { state.triggerKey = ky }
            if let c = obj["ctrl"] as? Bool { state.triggerCtrl = c }
            if let a = obj["alt"] as? Bool { state.triggerAlt = a }
            if let s = obj["shift"] as? Bool { state.triggerShift = s }
            if let w = obj["win"] as? Bool { state.triggerWin = w }
        }
        if let sec = obj["secondaryTrigger"] as? [String: Any] {
            state.secondaryEnabled = (sec["enabled"] as? Bool) ?? false
            state.secondaryKind = (sec["kind"] as? String) ?? "key"
            state.secondaryMouseButton = (sec["mouseButton"] as? String) ?? "Mouse5"
            state.secondaryKey = (sec["key"] as? String) ?? "F14"
            state.secondaryCtrl = (sec["ctrl"] as? Bool) ?? false
            state.secondaryAlt = (sec["alt"] as? Bool) ?? false
            state.secondaryShift = (sec["shift"] as? Bool) ?? false
            state.secondaryWin = (sec["win"] as? Bool) ?? false
        } else {
            if let se = obj["secondaryEnabled"] as? Bool { state.secondaryEnabled = se }
            if let sk = obj["secondaryKind"] as? String { state.secondaryKind = sk }
            if let smb = obj["secondaryMouseButton"] as? String { state.secondaryMouseButton = smb }
            if let sky = obj["secondaryKey"] as? String { state.secondaryKey = sky }
            if let sc = obj["secondaryCtrl"] as? Bool { state.secondaryCtrl = sc }
            if let sa = obj["secondaryAlt"] as? Bool { state.secondaryAlt = sa }
            if let ss = obj["secondaryShift"] as? Bool { state.secondaryShift = ss }
            if let sw = obj["secondaryWin"] as? Bool { state.secondaryWin = sw }
        }
        emit(["ev": "config_applied", "reqId": reqId])

    case "check_permissions":
        let axOk = AXIsProcessTrusted()
        var screenOk = true
        if #available(macOS 10.15, *) {
            screenOk = CGPreflightScreenCaptureAccess()
        }
        emit([
            "ev": "permissions_state",
            "reqId": reqId,
            "accessibilityGranted": axOk,
            "screenCaptureGranted": screenOk
        ])

    case "request_permission":
        let kind = (obj["kind"] as? String) ?? "accessibility"
        if kind == "screen" {
            if #available(macOS 10.15, *) {
                _ = CGRequestScreenCaptureAccess()
            }
        } else {
            let opts = [kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary
            _ = AXIsProcessTrustedWithOptions(opts)
        }
        let axOk = AXIsProcessTrusted()
        var screenOk = true
        if #available(macOS 10.15, *) {
            screenOk = CGPreflightScreenCaptureAccess()
        }
        emit([
            "ev": "permissions_state",
            "reqId": reqId,
            "accessibilityGranted": axOk,
            "screenCaptureGranted": screenOk
        ])

    case "wheel_state", "set_wheel_state":
        if let open = obj["open"] as? Bool { state.wheelOpen = open }
        if let locked = obj["locked"] as? Bool { state.wheelLocked = locked }
        if let typing = obj["typingInTool"] as? Bool { state.typingInTool = typing }
        if !state.wheelOpen {
            state.wheelLocked = false
            state.typingInTool = false
            state.dropDragActive = false
        }

    case "capture_trigger_start", "start_trigger_capture":
        state.capturingTrigger = true
    case "capture_trigger_stop", "stop_trigger_capture":
        state.capturingTrigger = false

    case "record_start":
        recordLock.lock()
        state.recordedSteps.removeAll()
        state.recordMoves = (obj["recordMoves"] as? Bool) ?? false
        state.recordStartPt = CGEvent(source: nil)?.location ?? .zero
        state.recordLastTime = CFAbsoluteTimeGetCurrent()
        state.recordLastMoveTime = 0
        state.recordingMacro = true
        recordLock.unlock()
        emit(["ev": "record_started"])

    case "record_stop":
        stopMacroRecordingAndEmit()

    case "run_macro":
        startMacMacroExecution(obj)

    case "stop_macro":
        stopMacMacro()

    case "emit_bind_key":
        let keyToBind = ((obj["key"] as? String) ?? "F14").isEmpty ? "F14" : ((obj["key"] as? String) ?? "F14")
        let delaySeconds = max(1, min(10, (obj["seconds"] as? Int) ?? 3))
        DispatchQueue.global(qos: .userInitiated).async {
            for s in stride(from: delaySeconds, through: 1, by: -1) {
                emit(["ev": "bind_key_countdown", "key": keyToBind, "secondsLeft": s])
                usleep(1_000_000)
            }
            state.suppressTriggerUntilTime = CFAbsoluteTimeGetCurrent() + 0.85
            sendMacChord([keyToBind])
            emit(["ev": "bind_key_countdown", "key": keyToBind, "secondsLeft": 0])
        }

    case "read_sqlite_query":
        let dbPath = (obj["dbPath"] as? String) ?? ""
        let sql = (obj["sql"] as? String) ?? ""
        DispatchQueue.global(qos: .utility).async {
            let rows = querySqliteSafeCopy(dbPath: dbPath, sql: sql)
            emit(["ev": "sqlite_rows", "reqId": reqId, "rows": rows])
        }

    case "get_audio":
        let (v, m) = getAudioState()
        emit(["ev": "audio_state", "volume": v, "muted": m, "micMuted": false, "reqId": reqId])

    case "set_volume":
        if let v = obj["volume"] as? Int {
            setSystemVolume(v)
            let (nv, nm) = getAudioState()
            emit(["ev": "audio_state", "volume": nv, "muted": nm, "micMuted": false, "reqId": reqId])
        }

    case "toggle_mute":
        let (v, m) = toggleSystemMute()
        emit(["ev": "audio_state", "volume": v, "muted": m, "reqId": reqId])

    case "toggle_mic_mute":
        let micMuted = toggleMicMute()
        let (v, m) = getAudioState()
        emit(["ev": "audio_state", "volume": v, "muted": m, "micMuted": micMuted, "reqId": reqId])

    case "list_audio_devices":
        let (outs, ins) = listCoreAudioDevices()
        emit(["ev": "audio_devices", "outputs": outs, "inputs": ins, "reqId": reqId])

    case "list_bluetooth_devices":
        emit(["ev": "bluetooth_devices", "devices": listMacBluetoothAudioDevices(), "reqId": reqId])

    case "describe_bluetooth_outputs":
        // Read-only diagnostics, same event as Windows. System Information can take a second.
        let nameKey = (obj["deviceName"] as? String) ?? ""
        DispatchQueue.global(qos: .utility).async {
            emit(["ev": "bluetooth_outputs", "reqId": reqId, "outputs": describeMacBluetoothOutputs(nameKey: nameKey)])
        }

    case "connect_bluetooth_device":
        let devId = (obj["deviceId"] as? String) ?? ""
        let devName = (obj["deviceName"] as? String) ?? ""
        let (outs, _) = listCoreAudioDevices()
        var targetId = devId
        if targetId.isEmpty && !devName.isEmpty {
            for d in outs {
                if let name = d["name"] as? String, name.localizedCaseInsensitiveContains(devName) {
                    targetId = (d["id"] as? String) ?? ""
                    break
                }
            }
        }
        let ok = !targetId.isEmpty ? setCoreAudioDefaultDevice(deviceIdStr: targetId, flow: "render") : false
        let (refreshedOuts, refreshedIns) = listCoreAudioDevices()
        emit(["ev": "bluetooth_device_connected", "ok": ok, "deviceId": targetId, "deviceName": devName, "reqId": reqId])
        emit(["ev": "audio_devices", "outputs": refreshedOuts, "inputs": refreshedIns])

    case "set_audio_device", "set_default_audio_device":
        let devId = (obj["deviceId"] as? String) ?? ""
        let flow = (obj["flow"] as? String) ?? "render"
        let ok = setCoreAudioDefaultDevice(deviceIdStr: devId, flow: flow)
        let (outs, ins) = listCoreAudioDevices()
        emit(["ev": "audio_devices", "ok": ok, "flow": flow, "outputs": outs, "inputs": ins, "reqId": reqId])

    case "cycle_audio_device":
        let flow = (obj["flow"] as? String) ?? "render"
        let switched = cycleCoreAudioDefaultDevice(flow: flow)
        let (outs, ins) = listCoreAudioDevices()
        emit(["ev": "audio_devices", "switched": switched, "outputs": outs, "inputs": ins, "reqId": reqId])

    case "list_audio_sessions":
        emit(["ev": "audio_sessions", "sessions": listMacAudioSessions(), "reqId": reqId])

    case "set_app_volume":
        var res = setMacAppVolume(obj)
        res["ev"] = "app_volume_ack"
        res["reqId"] = reqId
        emit(res)
        emit(["ev": "audio_sessions", "sessions": listMacAudioSessions()])

    case "get_brightness":
        emit(["ev": "brightness_state", "brightness": getMacScreenBrightness(), "reqId": reqId])

    case "set_brightness":
        let pct = (obj["brightness"] as? Int) ?? 80
        let ok = setMacScreenBrightness(pct)
        emit(["ev": "brightness_state", "brightness": getMacScreenBrightness(), "supported": ok, "reqId": reqId])

    case "sunset_action":
        let act = (obj["action"] as? String) ?? "toggle"
        let cur = getMacScreenBrightness()
        var nextB = cur
        if act == "brightness_up" { nextB = min(100, cur + 10) }
        else if act == "brightness_down" { nextB = max(10, cur - 10) }
        else if act == "cinema_dimmer" { nextB = cur > 35 ? 25 : 85 }
        else if act == "toggle" { nextB = cur > 55 ? 45 : 85 }
        _ = setMacScreenBrightness(nextB)
        emit(["ev": "sunset_state", "action": act, "running": nextB <= 50, "brightness": nextB])
        emit(["ev": "brightness_state", "brightness": nextB])

    case "send_chord":
        if let keys = obj["keys"] as? [String] {
            let delayMs = (obj["delayBeforeMs"] as? Int) ?? 0
            if delayMs > 0 { usleep(useconds_t(delayMs * 1000)) }
            sendMacChord(keys)
        }

    case "type_text":
        if let txt = obj["text"] as? String {
            let delayMs = (obj["delayBeforeMs"] as? Int) ?? 0
            if delayMs > 0 { usleep(useconds_t(delayMs * 1000)) }
            typeUnicodeText(txt)
        }

    case "paste_to_target":
        if let targetPid = obj["hwnd"] as? Int32, targetPid > 0 {
            NSRunningApplication(processIdentifier: targetPid)?.activate(options: [.activateIgnoringOtherApps])
            usleep(45_000)
        }
        sendMacChord(["Primary", "V"])

    case "copy_from_target":
        if let targetPid = obj["hwnd"] as? Int32, targetPid > 0 {
            NSRunningApplication(processIdentifier: targetPid)?.activate(options: [.activateIgnoringOtherApps])
            usleep(35_000)
        }
        sendMacChord(["Primary", "C"])
        emit(["ev": "copy_sent", "reqId": reqId])

    case "snap_window":
        if let mode = obj["mode"] as? String { snapFrontmostWindow(mode) }

    case "toggle_topmost":
        if let pid = obj["hwnd"] as? Int32, pid > 0 {
            NSRunningApplication(processIdentifier: pid)?.activate(options: [.activateIgnoringOtherApps])
        }
        emit(["ev": "window_topmost_toggled", "topmost": false, "supported": false, "reqId": reqId])

    case "toggle_window_opacity":
        emit(["ev": "window_opacity_toggled", "alpha": 255, "supported": false, "reqId": reqId])

    case "focus_window":
        if let pid = obj["hwnd"] as? Int32, pid > 0 {
            NSRunningApplication(processIdentifier: pid)?.activate(options: [.activateIgnoringOtherApps])
        }

    case "list_open_windows":
        let maxCount = max(4, min(40, (obj["maxCount"] as? Int) ?? 8))
        emit(["ev": "open_windows", "windows": listOpenWindows(maxCount: maxCount), "reqId": reqId])

    case "pick_color":
        let fallbackLoc = CGEvent(source: nil)?.location ?? .zero
        let x = (obj["x"] as? Int) ?? Int(fallbackLoc.x)
        let y = (obj["y"] as? Int) ?? Int(fallbackLoc.y)
        let (hex, r, g, b) = pickScreenColorAt(x: x, y: y)
        emit(["ev": "color_picked", "hex": hex, "r": r, "g": g, "b": b, "x": x, "y": y, "reqId": reqId])

    case "media_control":
        if let act = obj["action"] as? String {
            handleMediaControl(act)
        }

    case "get_media":
        var mediaPayload = queryMediaState()
        mediaPayload["reqId"] = reqId
        emit(mediaPayload)

    case "set_keep_awake", "toggle_keep_awake":
        let enabled = (obj["enabled"] as? Bool) ?? (state.caffeinateProc == nil)
        if enabled {
            if state.caffeinateProc == nil {
                let p = Process()
                p.launchPath = "/usr/bin/caffeinate"
                p.arguments = ["-di"]
                try? p.run()
                state.caffeinateProc = p
            }
        } else {
            state.caffeinateProc?.terminate()
            state.caffeinateProc = nil
        }
        emit(["ev": "keep_awake_state", "keepAwake": enabled, "enabled": enabled, "reqId": reqId])

    case "lock_workstation":
        // Native macOS Lock Screen chord: Ctrl + Cmd + Q
        if let src = CGEventSource(stateID: .hidSystemState),
           let down = CGEvent(keyboardEventSource: src, virtualKey: 12, keyDown: true),
           let up = CGEvent(keyboardEventSource: src, virtualKey: 12, keyDown: false) {
            down.flags = [.maskCommand, .maskControl]
            up.flags = [.maskCommand, .maskControl]
            down.setIntegerValueField(.eventSourceUserData, value: MAGIC_EVENT_USER_DATA)
            up.setIntegerValueField(.eventSourceUserData, value: MAGIC_EVENT_USER_DATA)
            down.post(tap: .cghidEventTap)
            usleep(15_000)
            up.post(tap: .cghidEventTap)
        }

    case "get_foreground":
        var fg = inspectFrontmostWindow(includeChildren: true)
        fg["ev"] = "foreground_state"
        fg["reqId"] = reqId
        emit(fg)

    case "quit":
        stopMacMacro()
        state.caffeinateProc?.terminate()
        exit(0)

    default:
        break
    }
}

// Parse optional --parent-pid watchdog so force-quitting Kaona Wheel.app terminates wheel-hook-macos cleanly
var parentPidToWatch: pid_t = 0
let cliArgs = CommandLine.arguments
if let idx = cliArgs.firstIndex(of: "--parent-pid"), idx + 1 < cliArgs.count, let parsed = Int32(cliArgs[idx + 1]) {
    parentPidToWatch = parsed
    state.parentPid = parsed
}

if parentPidToWatch > 0 {
    let watchdog = DispatchSource.makeTimerSource(queue: DispatchQueue.global(qos: .utility))
    watchdog.schedule(deadline: .now() + 1.5, repeating: 1.5)
    watchdog.setEventHandler {
        if kill(parentPidToWatch, 0) != 0 && errno == ESRCH {
            state.caffeinateProc?.terminate()
            exit(0)
        }
    }
    watchdog.resume()
}

// Event-driven NSPasteboard.general.changeCount watcher (< 1 µs integer check, 0% CPU)
let pasteboardTimer = DispatchSource.makeTimerSource(queue: DispatchQueue.main)
pasteboardTimer.schedule(deadline: .now() + 0.35, repeating: 0.35)
pasteboardTimer.setEventHandler {
    let curCount = NSPasteboard.general.changeCount
    if curCount != state.lastPasteboardChangeCount {
        state.lastPasteboardChangeCount = curCount
        emit(["ev": "clipboard_changed", "seq": curCount, "confidential": isPasteboardConfidential()])
    }
}
pasteboardTimer.resume()

// Read JSON-lines commands from Electron on background thread
DispatchQueue.global(qos: .userInteractive).async {
    while let line = readLine() {
        let trimmed = line.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty { continue }
        if let data = trimmed.data(using: .utf8),
           let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
            handleCommand(obj)
        }
    }
    state.caffeinateProc?.terminate()
    exit(0)
}

let mask: CGEventMask =
    (1 << CGEventType.leftMouseDown.rawValue) |
    (1 << CGEventType.leftMouseUp.rawValue) |
    (1 << CGEventType.rightMouseDown.rawValue) |
    (1 << CGEventType.rightMouseUp.rawValue) |
    (1 << CGEventType.otherMouseDown.rawValue) |
    (1 << CGEventType.otherMouseUp.rawValue) |
    (1 << CGEventType.mouseMoved.rawValue) |
    (1 << CGEventType.leftMouseDragged.rawValue) |
    (1 << CGEventType.otherMouseDragged.rawValue) |
    (1 << CGEventType.scrollWheel.rawValue) |
    (1 << CGEventType.keyDown.rawValue) |
    (1 << CGEventType.keyUp.rawValue)

let trusted = AXIsProcessTrusted()
if let tap = CGEvent.tapCreate(
    tap: .cgSessionEventTap,
    place: .headInsertEventTap,
    options: .defaultTap,
    eventsOfInterest: mask,
    callback: eventTapCallback,
    userInfo: nil
) {
    globalEventTap = tap
    let runLoopSource = CFMachPortCreateRunLoopSource(kCFAllocatorDefault, tap, 0)
    CFRunLoopAddSource(CFRunLoopGetCurrent(), runLoopSource, .commonModes)
    CGEvent.tapEnable(tap: tap, enable: true)
    emit(["ev": "ready", "platform": "darwin", "mouseHook": true, "keyboardHook": true, "axTrusted": trusted])
    CFRunLoopRun()
} else {
    emit(["ev": "ready", "platform": "darwin", "mouseHook": false, "keyboardHook": false, "axTrusted": trusted, "error": "Accessibility permission required"])
    RunLoop.main.run()
}
