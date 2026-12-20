// Kaona Wheel — Native Win32 Low-Level Input, Audio, SMTC Media, Window Snapper & Macro Engine
// Compiled automatically via csc.exe into native/wheel-hook.exe
// Communicates with Electron over UTF-8 JSON Lines (stdin / stdout).

using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Globalization;
using System.IO;
using System.Management;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.Principal;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Web.Script.Serialization;

#if ENABLE_SMTC
using Windows.Media.Control;
#endif
#if ENABLE_BLUETOOTH
using Windows.Devices.Bluetooth;
using Windows.Devices.Bluetooth.Rfcomm;
using Windows.Devices.Enumeration;
#endif

[assembly: AssemblyTitle("Kaona Wheel")]
[assembly: AssemblyDescription("Kaona Wheel")]
[assembly: AssemblyProduct("Kaona Wheel")]
[assembly: AssemblyCompany("Kaonaya")]
[assembly: AssemblyCopyright("Copyright © 2026 Kaonaya")]
[assembly: AssemblyVersion("2.6.1.0")]
[assembly: AssemblyFileVersion("2.6.1.0")]
// P/Invoke DLLs (dwmapi, winsqlite3...) from System32 only, never from the exe's own folder.
[assembly: DefaultDllImportSearchPaths(DllImportSearchPath.System32)]

namespace KaonaWheelNative
{
    internal static class Program
    {
        // Magic dwExtraInfo signature ("KWHL") so our own SendInput never re-triggers our LL hooks,
        // while STILL intercepting Logi Options+ chords AND letting Kaona Speech ("KAON") receive our shortcuts!
        private static readonly UIntPtr MAGIC_EXTRA = new UIntPtr(0x4B57484Cu);
        private static long _suppressTriggerUntilTicks = 0;

        private static readonly BlockingCollection<string> Outbox = new BlockingCollection<string>(4096);
        private static readonly JavaScriptSerializer Json = new JavaScriptSerializer { MaxJsonLength = 16 * 1024 * 1024 };

        private static IntPtr _mouseHook = IntPtr.Zero;
        private static IntPtr _keyboardHook = IntPtr.Zero;
        private static LowLevelProc _mouseProc;
        private static LowLevelProc _keyboardProc;
        private static uint _hookThreadId = 0;

        // Trigger configuration (Slot #1 — accessible Alt+Space default, overridden by Electron config)
        private static volatile bool _paused = false;
        private static volatile string _triggerKind = "key"; // "mouse" | "key"
        private static volatile string _triggerMouseButton = "Mouse5"; // "Mouse5" | "Mouse4" | "MiddleClick"
        private static volatile int _triggerVk = 0x20; // Space
        private static volatile bool _triggerCtrl = false;
        private static volatile bool _triggerAlt = true; // Alt+Space
        private static volatile bool _triggerShift = false;
        private static volatile bool _triggerWin = false;

        // Secondary trigger configuration (Slot #2 — supports either Mouse button OR Keyboard shortcut simultaneously!)
        private static volatile bool _secondaryEnabled = false;
        private static volatile string _secondaryKind = "mouse"; // "mouse" | "key"
        private static volatile string _secondaryMouseButton = "Mouse5";
        private static volatile int _secondaryVk = 0x7D; // F14
        private static volatile bool _secondaryCtrl = false;
        private static volatile bool _secondaryAlt = false;
        private static volatile bool _secondaryShift = false;
        private static volatile bool _secondaryWin = false;

        // Modifier-only hold trigger (for example Alt+Win): the wheel opens once exactly these
        // modifiers have been held together for _chordHoldMs with no other key pressed meanwhile.
        private static volatile bool _chordEnabled = false;
        private static volatile string _chordSource = "primary"; // "primary" | "secondary"
        private static volatile bool _chordCtrl = false;
        private static volatile bool _chordAlt = false;
        private static volatile bool _chordShift = false;
        private static volatile bool _chordWin = false;
        private const int _chordHoldMs = 180;
        private static readonly object _chordLock = new object();
        private static bool _chordPending = false;   // modifiers down, waiting for the hold delay
        private static bool _chordOpened = false;    // the wheel was opened by the chord
        private static bool _chordPoisoned = false;  // another key was pressed during this press
        private static bool _chordNeedMask = false;  // a chord modifier is down: mask its release
        private static long _chordSeq = 0;
        private static Timer _chordTimer = null;

        // Cached Win32 confidential clipboard format IDs (1Password, Bitwarden, KeePassXC, Proton Pass, Windows Cloud Clipboard)
        private static uint _cfExcludeMonitor = 0;
        private static uint _cfViewerIgnore = 0;
        private static uint _cfConcealed = 0;
        private static uint _cfCanIncludeHistory = 0;

        // Live state
        private static volatile bool _isTriggerHeld = false;
        private static volatile string _heldTriggerSource = ""; // "primary" | "secondary"
        private static volatile bool _wheelOpen = false;
        private static volatile bool _wheelLocked = false;
        private static volatile bool _typingInTool = false;
        private static volatile bool _captureTriggerMode = false;
        private static volatile bool _keepAwake = false;
        private static volatile bool _pauseInFullscreen = true;
        private static volatile bool _thumbChordsEnabled = false;
        private sealed class ButtonRemapRule
        {
            public string ProfileId = "";
            public bool IsDefault = false;
            public bool IsManualOverride = false;
            public HashSet<string> MatchExes = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            public HashSet<string> MatchChildExes = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            public List<string> MatchTitles = new List<string>();
            public HashSet<string> RemapButtons = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            public HashSet<string> PassthroughButtons = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        }

        private static volatile uint _parentPid = 0;
        private static volatile HashSet<string> _excludedExes = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        private static volatile List<ButtonRemapRule> _buttonRemapRules = new List<ButtonRemapRule>();
        private static volatile bool _swallowNextLeftUp = false;
        private static volatile bool _swallowNextRightUp = false;
        private static volatile string _swallowRemapButtonUp = "";
        private static volatile bool _isLeftButtonDown = false;
        private static volatile bool _dropDragActive = false;
        private static long _triggerDownTicks = 0;
        private static POINT _triggerDownPt;
        private static POINT _virtualWheelPt;

        // Track modifier key states reliably inside LL hook
        private static volatile bool _modCtrl = false;
        private static volatile bool _modAlt = false;
        private static volatile bool _modShift = false;
        private static volatile bool _modWin = false;

        // Throttling for mouse_move while wheel is open
        private static long _lastMoveEmitTicks = 0;
        private static readonly long MoveMinIntervalTicks = Stopwatch.Frequency / 250; // ~250 Hz (4 ms)

        // Foreground snapshot captured right before wheel opens
        private static IntPtr _lastTargetHwnd = IntPtr.Zero;

        // Live Macro Recording state
        private static volatile bool _recordingMacro = false;
        private static volatile bool _recordMouseMoves = false;
        private static readonly object _recordLock = new object();
        private static Stopwatch _recordSw = new Stopwatch();
        private static long _lastRecordMs = 0;
        private static long _lastRecordedMoveMs = 0;
        private static POINT _recordStartPt;
        private static RECT _recordWinRect;
        private static List<Dictionary<string, object>> _recordedSteps = new List<Dictionary<string, object>>();

        // Macro Playback state
        private static readonly object _macroLock = new object();
        private static volatile bool _macroRunning = false;
        private static volatile string _activeMacroId = "";
        private static volatile string _activeMacroMode = "";
        private static CancellationTokenSource _macroCts = null;

        // ─── Bounded background work and resource guard ─────────────────────────────

        private const int MaxBackgroundWork = 24;
        private static readonly int GuardMaxThreads = GuardLimit("KAONA_WHEEL_GUARD_MAX_THREADS", 150);
        private static readonly int GuardMaxHandles = GuardLimit("KAONA_WHEEL_GUARD_MAX_HANDLES", 6000);
        // Exit codes the parent does not answer with a restart.
        private const int ExitResourceGuard = 70;
        private const int ExitOtherInstance = 71;
        private static readonly uint _selfPid = GetCurrentProcessId();
        private static int _backgroundWork = 0;
        private static long _droppedWork = 0;
        private static int _explorerQueryBusy = 0;
        private static Mutex _instanceMutex = null;
        private static readonly System.Collections.Concurrent.ConcurrentDictionary<string, int> _singleFlight =
            new System.Collections.Concurrent.ConcurrentDictionary<string, int>();

        /// <summary>Limit from the environment (used by the tests), else the default.</summary>
        private static int GuardLimit(string name, int fallback)
        {
            int v;
            return int.TryParse(Environment.GetEnvironmentVariable(name), out v) && v > 0 ? v : fallback;
        }

        /// <summary>Runs work on the thread pool; past MaxBackgroundWork jobs in flight it is dropped.</summary>
        private static bool QueueBounded(WaitCallback work)
        {
            if (Interlocked.Increment(ref _backgroundWork) > MaxBackgroundWork)
            {
                Interlocked.Decrement(ref _backgroundWork);
                Interlocked.Increment(ref _droppedWork);
                return false;
            }
            ThreadPool.QueueUserWorkItem(state =>
            {
                try { work(state); }
                catch { }
                finally { Interlocked.Decrement(ref _backgroundWork); }
            });
            return true;
        }

        /// <summary>Like QueueBounded, and skipped while a job with the same key is still running.</summary>
        private static void QueueSingleFlight(string key, WaitCallback work)
        {
            if (!_singleFlight.TryAdd(key, 1)) return;
            bool queued = false;
            try
            {
                queued = QueueBounded(state =>
                {
                    try { work(state); }
                    finally { int v; _singleFlight.TryRemove(key, out v); }
                });
            }
            finally
            {
                if (!queued) { int v; _singleFlight.TryRemove(key, out v); }
            }
        }

        /// <summary>One hook process per instance key (the app profile). Without a key, no exclusion.</summary>
        private static bool AcquireSingleInstance(string instanceKey)
        {
            if (string.IsNullOrEmpty(instanceKey)) return true;
            try
            {
                _instanceMutex = new Mutex(false, "Local\\KaonaWheelHook-" + instanceKey);
                return _instanceMutex.WaitOne(3000);
            }
            catch (AbandonedMutexException) { return true; }
            catch (UnauthorizedAccessException) { return false; }
        }

        private static void ExitWithCode(int code)
        {
            try { if (_mouseHook != IntPtr.Zero) UnhookWindowsHookEx(_mouseHook); } catch { }
            try { if (_keyboardHook != IntPtr.Zero) UnhookWindowsHookEx(_keyboardHook); } catch { }
            Environment.Exit(code);
        }

        /// <summary>Stops the process, with a log line and an event, when threads or handles grow past any normal use.</summary>
        private static void CheckResourceGuard()
        {
            int threads;
            uint handles = 0;
            try
            {
                using (Process self = Process.GetCurrentProcess()) { threads = self.Threads.Count; }
                GetProcessHandleCount(GetCurrentProcess(), out handles);
            }
            catch { return; }
            if (threads <= GuardMaxThreads && handles <= GuardMaxHandles) return;
            string line = "resource guard: threads=" + threads + " handles=" + handles + " dropped=" + Interlocked.Read(ref _droppedWork);
            try { Console.Error.WriteLine("[wheel-hook] " + line); } catch { }
            Emit(new Dictionary<string, object>
            {
                { "ev", "guard_exit" },
                { "threads", threads },
                { "handles", (int)handles },
                { "message", line }
            });
            Thread.Sleep(300);
            ExitWithCode(ExitResourceGuard);
        }

        private delegate IntPtr LowLevelProc(int nCode, IntPtr wParam, IntPtr lParam);

        [STAThread]
        private static void Main(string[] args)
        {
            TryEnablePerMonitorDpiV2();

            int parentPid = 0;
            string instanceKey = "";
            if (args != null)
            {
                for (int i = 0; i < args.Length; i++)
                {
                    if (args[i] == "--parent-pid" && i + 1 < args.Length)
                    {
                        int.TryParse(args[i + 1], out parentPid);
                    }
                    else if (args[i] == "--instance-key" && i + 1 < args.Length)
                    {
                        instanceKey = args[i + 1];
                    }
                }
            }
            if (parentPid > 0)
            {
                _parentPid = (uint)parentPid;
                Thread parentWatchThread = new Thread(() => WatchParentProcessExit((uint)parentPid))
                {
                    IsBackground = true,
                    Name = "KaonaParentWatchdog"
                };
                parentWatchThread.Start();
            }

            // Background stdout writer thread (guarantees 0 I/O wait inside Win32 hook callbacks)
            Thread writerThread = new Thread(StdoutWriterLoop)
            {
                IsBackground = true,
                Name = "KaonaStdoutWriter",
                Priority = ThreadPriority.AboveNormal
            };
            writerThread.Start();

            // A second hook process for the same profile would fire every trigger twice.
            if (!AcquireSingleInstance(instanceKey))
            {
                Emit(new Dictionary<string, object> { { "ev", "instance_conflict" } });
                Thread.Sleep(300);
                Environment.Exit(ExitOtherInstance);
            }

            // Dedicated High-Priority Win32 Low-Level Hook thread
            ManualResetEventSlim hooksReady = new ManualResetEventSlim(false);
            Thread hookThread = new Thread(() =>
            {
                _hookThreadId = GetCurrentThreadId();
                _mouseProc = MouseHookCallback;
                _keyboardProc = KeyboardHookCallback;
                IntPtr hMod = GetModuleHandle(null);
                _mouseHook = SetWindowsHookEx(WH_MOUSE_LL, _mouseProc, hMod, 0);
                _keyboardHook = SetWindowsHookEx(WH_KEYBOARD_LL, _keyboardProc, hMod, 0);
                hooksReady.Set();

                MSG msg;
                while (GetMessage(out msg, IntPtr.Zero, 0, 0) > 0)
                {
                    if (msg.message == WM_REHOOK)
                    {
                        if (_mouseHook != IntPtr.Zero) { UnhookWindowsHookEx(_mouseHook); _mouseHook = IntPtr.Zero; }
                        if (_keyboardHook != IntPtr.Zero) { UnhookWindowsHookEx(_keyboardHook); _keyboardHook = IntPtr.Zero; }
                        IntPtr mod = GetModuleHandle(null);
                        _mouseHook = SetWindowsHookEx(WH_MOUSE_LL, _mouseProc, mod, 0);
                        _keyboardHook = SetWindowsHookEx(WH_KEYBOARD_LL, _keyboardProc, mod, 0);
                        _isTriggerHeld = false;
                        _heldTriggerSource = "";
                        _modCtrl = false;
                        _modAlt = false;
                        _modShift = false;
                        _modWin = false;
                        continue;
                    }
                    TranslateMessage(ref msg);
                    DispatchMessage(ref msg);
                }

                if (_mouseHook != IntPtr.Zero) UnhookWindowsHookEx(_mouseHook);
                if (_keyboardHook != IntPtr.Zero) UnhookWindowsHookEx(_keyboardHook);
            })
            {
                IsBackground = true,
                Name = "KaonaWin32HookPump",
                Priority = ThreadPriority.Highest
            };
            hookThread.Start();
            hooksReady.Wait(2000);

            // Lightweight safety dead-man's-switch + zero-CPU clipboard sequence watcher (no bitmap polling!)
            Thread safetyThread = new Thread(SafetyAndClipboardLoop)
            {
                IsBackground = true,
                Name = "KaonaSafetyClipboardLoop"
            };
            safetyThread.Start();

            Emit(new Dictionary<string, object>
            {
                { "ev", "ready" },
                { "pid", (int)_selfPid },
                { "mouseHook", _mouseHook != IntPtr.Zero },
                { "keyboardHook", _keyboardHook != IntPtr.Zero },
                { "isAdmin", IsCurrentProcessElevated() },
#if ENABLE_SMTC
                { "smtc", true }
#else
                { "smtc", false }
#endif
            });

            // Main stdin command loop (StreamReader over raw stdin stream — compatible with /target:winexe!)
            using (var stdinReader = new StreamReader(Console.OpenStandardInput(), new UTF8Encoding(false)))
            {
                string line;
                while ((line = stdinReader.ReadLine()) != null)
                {
                    line = line.Trim();
                    if (line.Length == 0) continue;
                    try
                    {
                        var cmdObj = Json.Deserialize<Dictionary<string, object>>(line);
                        if (cmdObj != null)
                        {
                            HandleCommand(cmdObj);
                        }
                    }
                    catch (Exception ex)
                    {
                        Emit(new Dictionary<string, object>
                        {
                            { "ev", "error" },
                            { "message", ex.Message }
                        });
                    }
                }
            }

            if (_hookThreadId != 0)
            {
                PostThreadMessage(_hookThreadId, WM_QUIT, IntPtr.Zero, IntPtr.Zero);
            }
        }

        private static void WatchParentProcessExit(uint parentPid)
        {
            IntPtr hParent = OpenProcess(0x00100000u /* SYNCHRONIZE */, false, parentPid);
            if (hParent == IntPtr.Zero) return;
            try
            {
                WaitForSingleObject(hParent, 0xFFFFFFFFu /* INFINITE */);
            }
            finally
            {
                CloseHandle(hParent);
            }
            if (_mouseHook != IntPtr.Zero) { try { UnhookWindowsHookEx(_mouseHook); } catch { } }
            if (_keyboardHook != IntPtr.Zero) { try { UnhookWindowsHookEx(_keyboardHook); } catch { } }
            Environment.Exit(0);
        }

        private static bool IsInteractiveUserDesktopActive()
        {
            IntPtr hDesk = OpenInputDesktop(0, false, 0x0001u /* DESKTOP_READOBJECTS */);
            if (hDesk == IntPtr.Zero) return false;
            CloseDesktop(hDesk);
            return true;
        }

        private static void SafetyAndClipboardLoop()
        {
            uint lastClipSeq = 0;
            try { lastClipSeq = GetClipboardSequenceNumber(); } catch { }

            int guardTick = 0;
            while (true)
            {
                Thread.Sleep(250);
                if (++guardTick >= 20) { guardTick = 0; CheckResourceGuard(); }
                try
                {
                    uint curSeq = GetClipboardSequenceNumber();
                    if (curSeq != lastClipSeq)
                    {
                        lastClipSeq = curSeq;
                        bool isConf = IsClipboardConfidential();
                        // Process that put the content on the clipboard (owner window), so
                        // per-app exclusions do not depend on the last wheel opening.
                        string ownerExe = "";
                        try
                        {
                            IntPtr owner = GetClipboardOwner();
                            ownerExe = QueryForegroundExeLower(owner != IntPtr.Zero ? owner : GetForegroundWindow());
                        }
                        catch { }
                        Emit(new Dictionary<string, object>
                        {
                            { "ev", "clipboard_changed" },
                            { "seq", curSeq },
                            { "confidential", isConf },
                            { "ownerExe", ownerExe }
                        });
                    }
                }
                catch { }

                try
                {
                    // Never use GetAsyncKeyState on swallowed WH_KEYBOARD_LL / WH_MOUSE_LL triggers:
                    // Windows does not set 0x8000 for swallowed keys, which would prematurely cancel holds!
                    // Instead, only auto-cancel a held trigger if Windows switched to UAC / Lock Screen secure desktop.
                    if (_isTriggerHeld)
                    {
                        if (!IsInteractiveUserDesktopActive())
                        {
                            _isTriggerHeld = false;
                            _heldTriggerSource = "";
                            _dropDragActive = false;
                            if (!_wheelLocked)
                            {
                                _wheelOpen = false;
                                Emit(new Dictionary<string, object> { { "ev", "wheel_cancel" } });
                            }
                        }
                    }
                    else if (_wheelOpen && !_wheelLocked && !_typingInTool)
                    {
                        long sinceDownTicks = Stopwatch.GetTimestamp() - Interlocked.Read(ref _triggerDownTicks);
                        if (sinceDownTicks > Stopwatch.Frequency * 3)
                        {
                            _wheelOpen = false;
                            Emit(new Dictionary<string, object> { { "ev", "wheel_cancel" } });
                        }
                    }
                }
                catch { }
            }
        }

        private static void StdoutWriterLoop()
        {
            var stdout = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false))
            {
                AutoFlush = true
            };
            foreach (string payload in Outbox.GetConsumingEnumerable())
            {
                try
                {
                    stdout.WriteLine(payload);
                }
                catch
                {
                    // Ignore broken pipe on shutdown
                }
            }
        }

        private static void Emit(Dictionary<string, object> obj)
        {
            try
            {
                string serialized = Json.Serialize(obj);
                Outbox.TryAdd(serialized);
            }
            catch
            {
            }
        }

        // ─── Win32 Hook Callbacks (Ultra-Fast < 50 µs) ─────────────────────────────

        private static IntPtr MouseHookCallback(int nCode, IntPtr wParam, IntPtr lParam)
        {
            if (nCode >= 0)
            {
                MSLLHOOKSTRUCT info = (MSLLHOOKSTRUCT)Marshal.PtrToStructure(lParam, typeof(MSLLHOOKSTRUCT));
                if (info.dwExtraInfo == MAGIC_EXTRA)
                {
                    return CallNextHookEx(_mouseHook, nCode, wParam, lParam);
                }

                int msg = wParam.ToInt32();
                if (msg == WM_LBUTTONDOWN)
                {
                    _isLeftButtonDown = true;
                }
                else if (msg == WM_LBUTTONUP)
                {
                    _isLeftButtonDown = false;
                    if (_dropDragActive)
                    {
                        _dropDragActive = false;
                        _isTriggerHeld = false;
                        _heldTriggerSource = "";
                        _wheelOpen = false;
                        _wheelLocked = false;
                        int ddx = _virtualWheelPt.X - _triggerDownPt.X;
                        int ddy = _virtualWheelPt.Y - _triggerDownPt.Y;
                        double dropDist = Math.Sqrt((double)ddx * ddx + (double)ddy * ddy);
                        Emit(new Dictionary<string, object>
                        {
                            { "ev", "drag_drop_release" },
                            { "x", _virtualWheelPt.X },
                            { "y", _virtualWheelPt.Y },
                            { "dx", ddx },
                            { "dy", ddy }
                        });
                        if (dropDist >= 54.0 && dropDist <= 310.0)
                        {
                            return (IntPtr)1;
                        }
                    }
                }

                if (msg == WM_LBUTTONUP && _swallowNextLeftUp)
                {
                    _swallowNextLeftUp = false;
                    return (IntPtr)1;
                }
                if (msg == WM_RBUTTONUP && _swallowNextRightUp)
                {
                    _swallowNextRightUp = false;
                    return (IntPtr)1;
                }
                string pendingRemapUp = _swallowRemapButtonUp;
                if (!string.IsNullOrEmpty(pendingRemapUp))
                {
                    bool dummyDown, remapUpMatched;
                    MatchMouseTriggerButton(pendingRemapUp, msg, info, out dummyDown, out remapUpMatched);
                    if (remapUpMatched)
                    {
                        _swallowRemapButtonUp = "";
                        return (IntPtr)1;
                    }
                }

                // 1. Trigger Capture Wizard Mode
                if (_captureTriggerMode)
                {
                    string capturedBtn = null;
                    if (msg == WM_XBUTTONDOWN)
                    {
                        int xbtn = (int)((info.mouseData >> 16) & 0xFFFF);
                        capturedBtn = (xbtn == 2) ? "Mouse5" : "Mouse4";
                    }
                    else if (msg == WM_MBUTTONDOWN)
                    {
                        capturedBtn = "MiddleClick";
                    }

                    if (capturedBtn != null)
                    {
                        _captureTriggerMode = false;
                        Emit(new Dictionary<string, object>
                        {
                            { "ev", "trigger_captured" },
                            { "kind", "mouse" },
                            { "mouseButton", capturedBtn },
                            { "label", capturedBtn == "Mouse5" ? "Bouton Souris 5 (Avancer / Pouce Haut)" :
                                       capturedBtn == "Mouse4" ? "Bouton Souris 4 (Précédent / Pouce Bas)" :
                                       "Clic Molette Central" }
                        });
                        return (IntPtr)1;
                    }
                    if (msg == WM_XBUTTONUP || msg == WM_MBUTTONUP)
                    {
                        return (IntPtr)1;
                    }
                }

                // 2. Macro Recording Mode
                if (_recordingMacro)
                {
                    RecordMouseEvent(msg, info);
                }

                // 3. Check Primary & Secondary Mouse Triggers when not paused and not recording
                if (!_paused && !_recordingMacro)
                {
                    bool primDown = false, primUp = false;
                    bool secDown = false, secUp = false;

                    if (_triggerKind == "mouse")
                    {
                        MatchMouseTriggerButton(_triggerMouseButton, msg, info, out primDown, out primUp);
                    }
                    if (_secondaryEnabled && _secondaryKind == "mouse")
                    {
                        MatchMouseTriggerButton(_secondaryMouseButton, msg, info, out secDown, out secUp);
                    }

                    if (primDown || secDown)
                    {
                        if (ShouldPauseForFullscreenGame())
                        {
                            return CallNextHookEx(_mouseHook, nCode, wParam, lParam);
                        }
                        if (!_isTriggerHeld)
                        {
                            HandleTriggerDownFromHook(info.pt.X, info.pt.Y, primDown ? "primary" : "secondary");
                        }
                        return (IntPtr)1; // Swallow so browser doesn't navigate Back/Forward!
                    }
                    if ((primUp && _heldTriggerSource == "primary") || (secUp && _heldTriggerSource == "secondary"))
                    {
                        if (_isTriggerHeld)
                        {
                            _isTriggerHeld = false;
                            _heldTriggerSource = "";
                            _dropDragActive = false;
                            if (!_wheelLocked) _wheelOpen = false;
                            Emit(new Dictionary<string, object>
                            {
                                { "ev", "trigger_up" },
                                { "x", _virtualWheelPt.X },
                                { "y", _virtualWheelPt.Y },
                                { "dx", _virtualWheelPt.X - _triggerDownPt.X },
                                { "dy", _virtualWheelPt.Y - _triggerDownPt.Y },
                                { "ts", Stopwatch.GetTimestamp() * 1000.0 / Stopwatch.Frequency }
                            });
                        }
                        return (IntPtr)1;
                    }
                    if (primUp || secUp)
                    {
                        return (IntPtr)1;
                    }

                    // 3b. Per-Application Mouse Button Remapping (Mouse4 / Mouse5 / MiddleClick outside wheel)
                    if (!_wheelOpen && _buttonRemapRules.Count > 0 && (msg == WM_XBUTTONDOWN || msg == WM_MBUTTONDOWN))
                    {
                        string candidateBtn = null;
                        if (msg == WM_XBUTTONDOWN)
                        {
                            int xb = (int)((info.mouseData >> 16) & 0xFFFF);
                            candidateBtn = (xb == 2) ? "Mouse5" : "Mouse4";
                        }
                        else if (msg == WM_MBUTTONDOWN)
                        {
                            candidateBtn = "MiddleClick";
                        }

                        if (candidateBtn != null && !ShouldPauseForFullscreenGame())
                        {
                            Dictionary<string, object> fgRemap;
                            if (ShouldRemapMouseButton(candidateBtn, out fgRemap))
                            {
                                _swallowRemapButtonUp = candidateBtn;
                                Emit(new Dictionary<string, object>
                                {
                                    { "ev", "mouse_button_remap" },
                                    { "button", candidateBtn },
                                    { "fg", fgRemap }
                                });
                                return (IntPtr)1;
                            }
                        }
                    }
                }

                // 4. While Wheel is Open: intercept Vertical & Horizontal Scroll Wheels + Thumb Chords + track cursor
                if (_wheelOpen)
                {
                    if (_isTriggerHeld && !_wheelLocked && _thumbChordsEnabled)
                    {
                        if (msg == WM_MBUTTONDOWN)
                        {
                            _isTriggerHeld = false;
                            _heldTriggerSource = "";
                            _wheelOpen = false;
                            Emit(new Dictionary<string, object> { { "ev", "thumb_chord" }, { "chord", "middle_click" } });
                            return (IntPtr)1;
                        }
                        if (msg == WM_MBUTTONUP)
                        {
                            return (IntPtr)1;
                        }
                        if (msg == WM_LBUTTONDOWN)
                        {
                            int cdx = _virtualWheelPt.X - _triggerDownPt.X;
                            int cdy = _virtualWheelPt.Y - _triggerDownPt.Y;
                            if (cdx * cdx + cdy * cdy <= 14 * 14)
                            {
                                _isTriggerHeld = false;
                                _heldTriggerSource = "";
                                _wheelOpen = false;
                                _swallowNextLeftUp = true;
                                Emit(new Dictionary<string, object> { { "ev", "thumb_chord" }, { "chord", "left_click" } });
                                return (IntPtr)1;
                            }
                        }
                    }
                    if (!_wheelLocked && msg == WM_LBUTTONDOWN)
                    {
                        _swallowNextLeftUp = true;
                        Emit(new Dictionary<string, object>
                        {
                            { "ev", "wheel_click" },
                            { "x", _virtualWheelPt.X },
                            { "y", _virtualWheelPt.Y },
                            { "dx", _virtualWheelPt.X - _triggerDownPt.X },
                            { "dy", _virtualWheelPt.Y - _triggerDownPt.Y }
                        });
                        return (IntPtr)1;
                    }
                    if (!_wheelLocked && msg == WM_RBUTTONDOWN)
                    {
                        _swallowNextRightUp = true;
                        if (_isTriggerHeld)
                        {
                            // Right-click while holding trigger cancels & closes the wheel cleanly without firing any action
                            _isTriggerHeld = false;
                            _heldTriggerSource = "";
                            _dropDragActive = false;
                            _wheelOpen = false;
                            Emit(new Dictionary<string, object> { { "ev", "wheel_cancel" } });
                        }
                        else
                        {
                            _wheelLocked = true;
                            Emit(new Dictionary<string, object> { { "ev", "wheel_key" }, { "key", "LockWheel" } });
                        }
                        return (IntPtr)1;
                    }
                    if (!_wheelLocked && msg == WM_RBUTTONUP)
                    {
                        return (IntPtr)1;
                    }
                    if (msg == WM_MOUSEWHEEL)
                    {
                        short delta = (short)((info.mouseData >> 16) & 0xFFFF);
                        Emit(new Dictionary<string, object>
                        {
                            { "ev", "wheel_v" },
                            { "delta", (int)delta },
                            { "x", info.pt.X },
                            { "y", info.pt.Y }
                        });
                        return (IntPtr)1; // Swallow so underlying app doesn't scroll!
                    }
                    if (msg == WM_MOUSEHWHEEL)
                    {
                        // Logitech MX Master 3 Horizontal Thumb Wheel!
                        short delta = (short)((info.mouseData >> 16) & 0xFFFF);
                        Emit(new Dictionary<string, object>
                        {
                            { "ev", "wheel_h" },
                            { "delta", (int)delta },
                            { "x", info.pt.X },
                            { "y", info.pt.Y }
                        });
                        return (IntPtr)1;
                    }
                    if (msg == WM_MOUSEMOVE)
                    {
                        if (_isTriggerHeld && !_wheelLocked)
                        {
                            POINT curOsPt;
                            if (GetCursorPos(out curOsPt))
                            {
                                int stepDx = info.pt.X - curOsPt.X;
                                int stepDy = info.pt.Y - curOsPt.Y;
                                _virtualWheelPt.X += stepDx;
                                _virtualWheelPt.Y += stepDy;

                                double relX = _virtualWheelPt.X - _triggerDownPt.X;
                                double relY = _virtualWheelPt.Y - _triggerDownPt.Y;
                                double dist = Math.Sqrt(relX * relX + relY * relY);
                                const double MaxVirtualRadius = 520.0;
                                if (dist > MaxVirtualRadius)
                                {
                                    double ratio = MaxVirtualRadius / dist;
                                    _virtualWheelPt.X = _triggerDownPt.X + (int)Math.Round(relX * ratio);
                                    _virtualWheelPt.Y = _triggerDownPt.Y + (int)Math.Round(relY * ratio);
                                }
                            }
                            else
                            {
                                _virtualWheelPt = info.pt;
                            }
                        }
                        else
                        {
                            _virtualWheelPt = info.pt;
                        }

                        long now = Stopwatch.GetTimestamp();
                        if (now - _lastMoveEmitTicks >= MoveMinIntervalTicks)
                        {
                            _lastMoveEmitTicks = now;
                            Emit(new Dictionary<string, object>
                            {
                                { "ev", "mouse_move" },
                                { "x", _virtualWheelPt.X },
                                { "y", _virtualWheelPt.Y },
                                { "dx", _virtualWheelPt.X - _triggerDownPt.X },
                                { "dy", _virtualWheelPt.Y - _triggerDownPt.Y }
                            });
                        }
                    }
                }
            }

            return CallNextHookEx(_mouseHook, nCode, wParam, lParam);
        }

        private static IntPtr KeyboardHookCallback(int nCode, IntPtr wParam, IntPtr lParam)
        {
            if (nCode >= 0)
            {
                KBDLLHOOKSTRUCT info = (KBDLLHOOKSTRUCT)Marshal.PtrToStructure(lParam, typeof(KBDLLHOOKSTRUCT));
                if (info.dwExtraInfo == MAGIC_EXTRA)
                {
                    return CallNextHookEx(_keyboardHook, nCode, wParam, lParam);
                }

                int msg = wParam.ToInt32();
                bool isDown = (msg == WM_KEYDOWN || msg == WM_SYSKEYDOWN);
                bool isUp = (msg == WM_KEYUP || msg == WM_SYSKEYUP);
                int vk = (int)info.vkCode;

                UpdateModifierTracking(vk, isDown, isUp);

                // Emergency Macro Kill-Switch (Escape or Pause)
                if (isDown && _macroRunning && (vk == VK_ESCAPE || vk == VK_PAUSE))
                {
                    StopMacroInternal("emergency_escape");
                    return (IntPtr)1;
                }

                // Stop Macro Recording via F12 or Pause
                if (isDown && _recordingMacro && (vk == VK_F12 || vk == VK_PAUSE))
                {
                    StopRecordingAndEmit();
                    return (IntPtr)1;
                }

                // Macro Recording Mode
                if (_recordingMacro)
                {
                    if (!IsPureModifierVk(vk) || true)
                    {
                        RecordKeyEvent(vk, isDown);
                    }
                    return CallNextHookEx(_keyboardHook, nCode, wParam, lParam);
                }

                // Trigger Capture Wizard Mode
                if (_captureTriggerMode)
                {
                    if (isDown && !IsPureModifierVk(vk))
                    {
                        _captureTriggerMode = false;
                        string keyName = VkToName(vk);
                        var parts = new List<string>();
                        if (_modCtrl) parts.Add("Ctrl");
                        if (_modAlt) parts.Add("Alt");
                        if (_modShift) parts.Add("Shift");
                        if (_modWin) parts.Add("Win");
                        parts.Add(keyName);
                        string chordLabel = string.Join("+", parts);

                        Emit(new Dictionary<string, object>
                        {
                            { "ev", "trigger_captured" },
                            { "kind", "key" },
                            { "vk", vk },
                            { "key", keyName },
                            { "ctrl", _modCtrl },
                            { "alt", _modAlt },
                            { "shift", _modShift },
                            { "win", _modWin },
                            { "label", chordLabel }
                        });
                        return (IntPtr)1;
                    }
                    if (isUp) return (IntPtr)1;
                }

                if (_chordEnabled)
                {
                    if (_paused) ChordReset(); else ChordTrack(vk, isDown, isUp);
                }

                if (!_paused && Stopwatch.GetTimestamp() >= Interlocked.Read(ref _suppressTriggerUntilTicks))
                {
                    // Primary Keyboard Trigger (e.g. F14 or Ctrl+Alt+Tab from Logi Options+ Gesture Button!)
                    // Also universally accept unmodified F14 (0x7D / 125) from MX Master 3 Thumb Button even if triggerKind is set to mouse!
                    bool isConfiguredKey = (_triggerKind == "key" && vk == _triggerVk);
                    bool isUniversalThumbF14 = (vk == 0x7D);
                    if (isConfiguredKey || isUniversalThumbF14)
                    {
                        if (isDown && _isTriggerHeld && _heldTriggerSource == "primary")
                        {
                            return (IntPtr)1;
                        }
                        bool modsOk = isConfiguredKey
                            ? ModifiersMatch(_triggerCtrl, _triggerAlt, _triggerShift, _triggerWin)
                            : ModifiersMatch(false, false, false, false);
                        if (isDown && modsOk)
                        {
                            if (ShouldPauseForFullscreenGame())
                            {
                                return CallNextHookEx(_keyboardHook, nCode, wParam, lParam);
                            }
                            if (!_isTriggerHeld)
                            {
                                POINT pt;
                                GetCursorPos(out pt);
                                HandleTriggerDownFromHook(pt.X, pt.Y, "primary");
                            }
                            return (IntPtr)1;
                        }
                        if (isUp && _isTriggerHeld && _heldTriggerSource == "primary")
                        {
                            _isTriggerHeld = false;
                            _heldTriggerSource = "";
                            _dropDragActive = false;
                            if (!_wheelLocked) _wheelOpen = false;
                            Emit(new Dictionary<string, object>
                            {
                                { "ev", "trigger_up" },
                                { "x", _virtualWheelPt.X },
                                { "y", _virtualWheelPt.Y },
                                { "dx", _virtualWheelPt.X - _triggerDownPt.X },
                                { "dy", _virtualWheelPt.Y - _triggerDownPt.Y },
                                { "ts", Stopwatch.GetTimestamp() * 1000.0 / Stopwatch.Frequency }
                            });
                            return (IntPtr)1;
                        }
                    }

                    // Secondary Keyboard Trigger (e.g. Alt+Space alongside Mouse5)
                    if (_secondaryEnabled && _secondaryKind == "key" && vk == _secondaryVk)
                    {
                        // Swallow OS key auto-repeat while held even if user released Alt slightly before Space
                        if (isDown && _isTriggerHeld && _heldTriggerSource == "secondary")
                        {
                            return (IntPtr)1;
                        }
                        if (isDown && ModifiersMatch(_secondaryCtrl, _secondaryAlt, _secondaryShift, _secondaryWin))
                        {
                            if (ShouldPauseForFullscreenGame())
                            {
                                return CallNextHookEx(_keyboardHook, nCode, wParam, lParam);
                            }
                            if (!_isTriggerHeld)
                            {
                                POINT pt;
                                GetCursorPos(out pt);
                                HandleTriggerDownFromHook(pt.X, pt.Y, "secondary");
                            }
                            return (IntPtr)1;
                        }
                        if (isUp && _isTriggerHeld && _heldTriggerSource == "secondary")
                        {
                            _isTriggerHeld = false;
                            _heldTriggerSource = "";
                            _dropDragActive = false;
                            if (!_wheelLocked) _wheelOpen = false;
                            Emit(new Dictionary<string, object>
                            {
                                { "ev", "trigger_up" },
                                { "x", _virtualWheelPt.X },
                                { "y", _virtualWheelPt.Y },
                                { "dx", _virtualWheelPt.X - _triggerDownPt.X },
                                { "dy", _virtualWheelPt.Y - _triggerDownPt.Y },
                                { "ts", Stopwatch.GetTimestamp() * 1000.0 / Stopwatch.Frequency }
                            });
                            return (IntPtr)1;
                        }
                    }
                }

                // While Wheel is Open (and user is not typing inside Scratchpad/Search input):
                // Intercept Escape, 1-9, Arrows, Enter so focus stays in target app!
                if (_wheelOpen && !_typingInTool)
                {
                    if (vk == VK_ESCAPE)
                    {
                        if (isDown)
                        {
                            _isTriggerHeld = false;
                            _wheelOpen = false;
                            _wheelLocked = false;
                            Emit(new Dictionary<string, object> { { "ev", "wheel_key" }, { "key", "Escape" } });
                        }
                        return (IntPtr)1;
                    }
                    // Instant Omni-Wheel Search Bar trigger (Space or '/' while wheel is open!)
                    if (vk == 0x20 /* VK_SPACE */ || vk == 0xBF /* VK_OEM_2 '/' */ || vk == 0x6F /* VK_DIVIDE */)
                    {
                        SyncModifiersFromAsyncState();
                        if (isDown && !_modAlt && !_modCtrl && !_modWin)
                        {
                            _wheelLocked = true;
                            Emit(new Dictionary<string, object> { { "ev", "wheel_key" }, { "key", "OmniSearch" } });
                            return (IntPtr)1;
                        }
                    }
                    if (!_wheelLocked && vk == VK_TAB)
                    {
                        if (isDown)
                        {
                            Emit(new Dictionary<string, object> { { "ev", "wheel_key" }, { "key", "Tab" } });
                        }
                        return (IntPtr)1;
                    }
                    if (vk == 0x08 /* VK_BACK */)
                    {
                        if (isDown)
                        {
                            Emit(new Dictionary<string, object> { { "ev", "wheel_key" }, { "key", "Backspace" } });
                        }
                        return (IntPtr)1;
                    }
                    if (vk == 0x45 /* 'E' */ && !_modAlt && !_modCtrl && !_modWin)
                    {
                        if (isDown)
                        {
                            _wheelLocked = true;
                            Emit(new Dictionary<string, object> { { "ev", "wheel_key" }, { "key", "EditWheel" } });
                        }
                        return (IntPtr)1;
                    }
                    if (_wheelLocked)
                    {
                        string mapped = null;
                        if (vk >= 0x31 && vk <= 0x39) mapped = ((char)vk).ToString();
                        else if (vk >= 0x61 && vk <= 0x69) mapped = (vk - 0x60).ToString(CultureInfo.InvariantCulture);
                        else if (vk == VK_LEFT) mapped = "ArrowLeft";
                        else if (vk == VK_RIGHT) mapped = "ArrowRight";
                        else if (vk == VK_UP) mapped = "ArrowUp";
                        else if (vk == VK_DOWN) mapped = "ArrowDown";
                        else if (vk == VK_RETURN) mapped = "Enter";
                        else if (vk == VK_TAB) mapped = "Tab";

                        if (mapped != null)
                        {
                            if (isDown)
                            {
                                Emit(new Dictionary<string, object> { { "ev", "wheel_key" }, { "key", mapped } });
                            }
                            return (IntPtr)1;
                        }
                    }
                }
            }

            return CallNextHookEx(_keyboardHook, nCode, wParam, lParam);
        }

        private static string NormalizeExeToken(string raw)
        {
            if (string.IsNullOrEmpty(raw)) return "";
            string s = raw.Trim();
            try { s = Path.GetFileName(s); } catch { }
            s = s.ToLowerInvariant();
            if (s.EndsWith(".exe")) s = s.Substring(0, s.Length - 4);
            else if (s.EndsWith(".app")) s = s.Substring(0, s.Length - 4);
            return s;
        }

        private static string QueryForegroundExeLower(IntPtr fg)
        {
            uint pid;
            GetWindowThreadProcessId(fg, out pid);
            if (pid == 0 || pid == _selfPid) return "";
            IntPtr hProc = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid);
            if (hProc == IntPtr.Zero) return "";
            try
            {
                var sb = new StringBuilder(512);
                int cap = sb.Capacity;
                if (QueryFullProcessImageName(hProc, 0, sb, ref cap))
                {
                    return (Path.GetFileName(sb.ToString()) ?? "").ToLowerInvariant();
                }
            }
            finally
            {
                CloseHandle(hProc);
            }
            return "";
        }

        private static bool ShouldPauseForFullscreenGame()
        {
            IntPtr fg = GetForegroundWindow();
            if (fg == IntPtr.Zero) return false;

            var excluded = _excludedExes;
            if (excluded != null && excluded.Count > 0)
            {
                string fgToken = NormalizeExeToken(QueryForegroundExeLower(fg));
                if (!string.IsNullOrEmpty(fgToken) && excluded.Contains(fgToken))
                {
                    return true;
                }
            }

            if (!_pauseInFullscreen) return false;

            // Fast style check first: normal maximized desktop windows keep WS_CAPTION (0x00C00000)
            int style = GetWindowLong(fg, -16 /* GWL_STYLE */);
            if ((style & 0x00C00000 /* WS_CAPTION */) != 0) return false;

            RECT wr;
            if (!GetWindowRect(fg, out wr)) return false;
            IntPtr hMon = MonitorFromWindow(fg, MONITOR_DEFAULTTONEAREST);
            MONITORINFO mi = new MONITORINFO { cbSize = Marshal.SizeOf(typeof(MONITORINFO)) };
            if (!GetMonitorInfo(hMon, ref mi)) return false;

            // Must cover the entire monitor (including taskbar area)
            if (wr.Left > mi.rcMonitor.Left || wr.Top > mi.rcMonitor.Top ||
                wr.Right < mi.rcMonitor.Right || wr.Bottom < mi.rcMonitor.Bottom)
            {
                return false;
            }

            string exeLower = QueryForegroundExeLower(fg);
            if (string.IsNullOrEmpty(exeLower)) return false;
            if (exeLower.StartsWith("kaona")) return false;

            // Whitelist desktop shell, browsers (F11 / fullscreen video), IDEs, terminals & creative apps
            switch (exeLower)
            {
                case "explorer.exe":
                case "searchhost.exe":
                case "shellexperiencehost.exe":
                case "startmenuexperiencehost.exe":
                case "applicationframehost.exe":
                case "brave.exe":
                case "chrome.exe":
                case "msedge.exe":
                case "firefox.exe":
                case "librewolf.exe":
                case "zen.exe":
                case "arc.exe":
                case "vivaldi.exe":
                case "opera.exe":
                case "antigravity.exe":
                case "code.exe":
                case "cursor.exe":
                case "windsurf.exe":
                case "windowsterminal.exe":
                case "wezterm-gui.exe":
                case "resolve.exe":
                case "photoshop.exe":
                case "premiere pro.exe":
                case "afterfx.exe":
                case "illustrator.exe":
                case "lightroom.exe":
                case "figma.exe":
                case "blender.exe":
                case "obs64.exe":
                case "spotify.exe":
                case "discord.exe":
                case "vlc.exe":
                case "mpv.exe":
                    return false;
            }

            return true;
        }

        private static bool ShouldRemapMouseButton(string btnName, out Dictionary<string, object> fgInfo)
        {
            fgInfo = null;
            var rules = _buttonRemapRules;
            if (rules == null || rules.Count == 0) return false;
            if (ShouldPauseForFullscreenGame()) return false;

            IntPtr fg = GetForegroundWindow();
            if (fg != IntPtr.Zero)
            {
                uint fgPid;
                GetWindowThreadProcessId(fg, out fgPid);
                if (fgPid == _selfPid || (_parentPid > 0 && fgPid == _parentPid))
                {
                    return false;
                }
                _lastTargetHwnd = fg;
            }
            IntPtr snap = fg != IntPtr.Zero ? fg : _lastTargetHwnd;
            bool needChildren = false;
            foreach (var r in rules)
            {
                if (r.MatchChildExes.Count > 0)
                {
                    needChildren = true;
                    break;
                }
            }
            var inspected = InspectWindow(snap, needChildren);
            fgInfo = inspected;

            string exeRaw = inspected.ContainsKey("exeName") && inspected["exeName"] != null
                ? inspected["exeName"].ToString()
                : "";
            string exeTok = NormalizeExeToken(exeRaw);
            if (exeTok == "kaona wheel" || exeTok == "kaona-wheel") return false;

            string titleLower = (inspected.ContainsKey("title") && inspected["title"] != null
                ? inspected["title"].ToString()
                : "").ToLowerInvariant();
            var childTokens = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            var childList = inspected.ContainsKey("childExes") ? (inspected["childExes"] as List<string>) : null;
            if (childList != null)
            {
                foreach (string c in childList)
                {
                    string ct = NormalizeExeToken(c);
                    if (!string.IsNullOrEmpty(ct)) childTokens.Add(ct);
                }
            }

            // 1. Manual profile override
            foreach (var r in rules)
            {
                if (!r.IsManualOverride) continue;
                if (r.PassthroughButtons.Contains(btnName)) return false;
                if (r.RemapButtons.Contains(btnName)) return true;
            }

            // 2. App-specific profile match (exe / child CLI exe first, then window title)
            ButtonRemapRule matchedAppRule = null;
            if (!string.IsNullOrEmpty(exeTok) || childTokens.Count > 0)
            {
                foreach (var r in rules)
                {
                    if (r.IsDefault) continue;
                    if ((!string.IsNullOrEmpty(exeTok) && r.MatchExes.Contains(exeTok)) ||
                        (childTokens.Count > 0 && r.MatchChildExes.Overlaps(childTokens)))
                    {
                        matchedAppRule = r;
                        break;
                    }
                }
            }
            if (matchedAppRule == null && !string.IsNullOrEmpty(titleLower))
            {
                foreach (var r in rules)
                {
                    if (r.IsDefault) continue;
                    foreach (string mt in r.MatchTitles)
                    {
                        if (!string.IsNullOrEmpty(mt) && titleLower.IndexOf(mt, StringComparison.Ordinal) >= 0)
                        {
                            matchedAppRule = r;
                            break;
                        }
                    }
                    if (matchedAppRule != null) break;
                }
            }

            if (matchedAppRule != null)
            {
                if (matchedAppRule.PassthroughButtons.Contains(btnName)) return false;
                if (matchedAppRule.RemapButtons.Contains(btnName)) return true;
            }

            // 3. Global fallback rule
            foreach (var r in rules)
            {
                if (!r.IsDefault) continue;
                if (r.PassthroughButtons.Contains(btnName)) return false;
                if (r.RemapButtons.Contains(btnName)) return true;
            }

            return false;
        }

        private static void MatchMouseTriggerButton(string btnName, int msg, MSLLHOOKSTRUCT info, out bool isDown, out bool isUp)
        {
            isDown = false;
            isUp = false;
            if (btnName == "Mouse5" || btnName == "Mouse4")
            {
                int wantedX = (btnName == "Mouse5") ? 2 : 1;
                if (msg == WM_XBUTTONDOWN && ((info.mouseData >> 16) & 0xFFFF) == wantedX) isDown = true;
                else if (msg == WM_XBUTTONUP && ((info.mouseData >> 16) & 0xFFFF) == wantedX) isUp = true;
            }
            else if (btnName == "MiddleClick")
            {
                if (msg == WM_MBUTTONDOWN) isDown = true;
                else if (msg == WM_MBUTTONUP) isUp = true;
            }
        }

        private static bool IsClipboardConfidential()
        {
            try
            {
                if (_cfExcludeMonitor == 0)
                {
                    _cfExcludeMonitor = RegisterClipboardFormat("ExcludeClipboardContentFromMonitorProcessing");
                    _cfViewerIgnore = RegisterClipboardFormat("Clipboard Viewer Ignore");
                    _cfConcealed = RegisterClipboardFormat("org.nspasteboard.ConcealedType");
                    _cfCanIncludeHistory = RegisterClipboardFormat("CanIncludeInClipboardHistory");
                }
                if ((_cfExcludeMonitor != 0 && IsClipboardFormatAvailable(_cfExcludeMonitor)) ||
                    (_cfViewerIgnore != 0 && IsClipboardFormatAvailable(_cfViewerIgnore)) ||
                    (_cfConcealed != 0 && IsClipboardFormatAvailable(_cfConcealed)))
                {
                    return true;
                }
                if (_cfCanIncludeHistory != 0 && IsClipboardFormatAvailable(_cfCanIncludeHistory))
                {
                    if (OpenClipboard(IntPtr.Zero))
                    {
                        try
                        {
                            IntPtr hData = GetClipboardData(_cfCanIncludeHistory);
                            if (hData != IntPtr.Zero)
                            {
                                IntPtr ptr = GlobalLock(hData);
                                if (ptr != IntPtr.Zero)
                                {
                                    try
                                    {
                                        int flag = Marshal.ReadInt32(ptr);
                                        if (flag == 0) return true;
                                    }
                                    finally
                                    {
                                        GlobalUnlock(hData);
                                    }
                                }
                            }
                        }
                        finally
                        {
                            CloseClipboard();
                        }
                    }
                    else
                    {
                        // Clipboard busy: the marker could not be read. Treat as confidential.
                        return true;
                    }
                }
            }
            catch
            {
                // Unknown state: never let the history record it.
                return true;
            }
            return false;
        }

        private static bool IsExplorerOrDesktopWindow(IntPtr hwnd)
        {
            if (hwnd == IntPtr.Zero) return false;
            var sbCls = new StringBuilder(64);
            if (GetClassName(hwnd, sbCls, sbCls.Capacity) <= 0) return false;
            string cls = sbCls.ToString();
            return cls == "CabinetWClass" || cls == "ExploreWClass" || cls == "Progman" || cls == "WorkerW";
        }

        private static void HandleTriggerDownFromHook(int x, int y, string source)
        {
            long nowTicks = Stopwatch.GetTimestamp();
            double ts = nowTicks * 1000.0 / Stopwatch.Frequency;
            _isTriggerHeld = true;
            _heldTriggerSource = source;
            _wheelOpen = true;
            _wheelLocked = false;
            _dropDragActive = false;
            _triggerDownPt = new POINT { X = x, Y = y };
            _virtualWheelPt = _triggerDownPt;
            Interlocked.Exchange(ref _triggerDownTicks, nowTicks);

            IntPtr fgHwnd = GetForegroundWindow();
            if (fgHwnd != IntPtr.Zero)
            {
                uint fgPid;
                GetWindowThreadProcessId(fgHwnd, out fgPid);
                if (fgPid != _selfPid)
                {
                    _lastTargetHwnd = fgHwnd;
                }
            }
            IntPtr snapHwnd = _lastTargetHwnd != IntPtr.Zero ? _lastTargetHwnd : fgHwnd;

            // Fast non-blocking kernel-only window inspection (< 40 µs) + immediate FIFO Emit("trigger_down")
            var fgInfo = InspectWindow(snapHwnd, false);
            Emit(new Dictionary<string, object>
            {
                { "ev", "trigger_down" },
                { "x", x },
                { "y", y },
                { "ts", ts },
                { "isFileDrag", false },
                { "fg", fgInfo }
            });

            // Only check Explorer/Desktop drag off-thread if Left Button is held inside an Explorer/Desktop window
            bool possibleExplorerDrag = _isLeftButtonDown && IsExplorerOrDesktopWindow(snapHwnd);
            // One query at a time: an Explorer that does not answer never stacks up threads.
            if (possibleExplorerDrag && Interlocked.CompareExchange(ref _explorerQueryBusy, 1, 0) == 0)
            {
                Thread sta = new Thread(() =>
                {
                    try
                    {
                        var files = TryGetExplorerSelectedFiles(snapHwnd);
                        if (files != null && files.Count > 0 && _isLeftButtonDown && _wheelOpen)
                        {
                            _dropDragActive = true;
                            Emit(new Dictionary<string, object>
                            {
                                { "ev", "drag_files_detected" },
                                { "files", files }
                            });
                        }
                    }
                    finally
                    {
                        Interlocked.Exchange(ref _explorerQueryBusy, 0);
                    }
                })
                {
                    IsBackground = true,
                    Name = "KaonaExplorerDragQuery"
                };
                sta.SetApartmentState(ApartmentState.STA);
                sta.Start();
            }
        }

        private static bool IsChordModifierVk(int vk)
        {
            if (vk == VK_CONTROL || vk == VK_LCONTROL || vk == VK_RCONTROL) return _chordCtrl;
            if (vk == VK_MENU || vk == VK_LMENU || vk == VK_RMENU) return _chordAlt;
            if (vk == VK_SHIFT || vk == VK_LSHIFT || vk == VK_RSHIFT) return _chordShift;
            if (vk == VK_LWIN || vk == VK_RWIN) return _chordWin;
            return false;
        }

        // Physical modifier state seen by the hook (bit per side): inside a low-level hook the
        // asynchronous key state does not yet include the key being processed.
        private static int _chordHeldMask = 0;

        private static int ChordMaskBit(int vk)
        {
            switch (vk)
            {
                case VK_LCONTROL: case VK_CONTROL: return 1;
                case VK_RCONTROL: return 2;
                case VK_LMENU: case VK_MENU: return 4;
                case VK_RMENU: return 8;
                case VK_LSHIFT: case VK_SHIFT: return 16;
                case VK_RSHIFT: return 32;
                case VK_LWIN: return 64;
                case VK_RWIN: return 128;
            }
            return 0;
        }

        private static int ChordWantedMask()
        {
            int m = 0;
            if (_chordCtrl) m |= 3;
            if (_chordAlt) m |= 12;
            if (_chordShift) m |= 48;
            if (_chordWin) m |= 192;
            return m;
        }

        private static bool AnyChordModifierDown()
        {
            return (_chordHeldMask & ChordWantedMask()) != 0;
        }

        // Exactly the chord's modifiers are held (each of them on at least one side).
        private static bool ChordHeldExactly()
        {
            int held = _chordHeldMask;
            if (_chordCtrl != ((held & 3) != 0)) return false;
            if (_chordAlt != ((held & 12) != 0)) return false;
            if (_chordShift != ((held & 48) != 0)) return false;
            if (_chordWin != ((held & 192) != 0)) return false;
            return true;
        }

        private static void ChordReset()
        {
            lock (_chordLock)
            {
                _chordSeq++;
                _chordPending = false;
                _chordOpened = false;
                _chordPoisoned = false;
                _chordNeedMask = false;
            }
        }

        // Releasing Win (or Alt) alone would open the Start menu (or the window menu bar):
        // a key with no meaning, sent before the release, tells the system the modifier was used.
        private static void ChordMaskRelease()
        {
            SendKeyVk(0xE8, false);
            SendKeyVk(0xE8, true);
        }

        private static void ChordTrack(int vk, bool isDown, bool isUp)
        {
            bool isMod = IsPureModifierVk(vk);
            bool emitUp = false;
            bool arm = false;
            long seq = 0;

            lock (_chordLock)
            {
                if (isMod)
                {
                    int bit = ChordMaskBit(vk);
                    if (isDown) _chordHeldMask |= bit; else if (isUp) _chordHeldMask &= ~bit;
                }
                if (isDown)
                {
                    if (!isMod)
                    {
                        // A third key during the press: the chord is not for the wheel.
                        if (_chordPending)
                        {
                            _chordPending = false;
                            _chordSeq++;
                        }
                        if (!_chordOpened && AnyChordModifierDown()) _chordPoisoned = true;
                    }
                    else if (IsChordModifierVk(vk))
                    {
                        if (ChordHeldExactly())
                        {
                            _chordNeedMask = true;
                            if (!_chordPoisoned && !_chordOpened && !_chordPending && !_isTriggerHeld)
                            {
                                _chordPending = true;
                                arm = true;
                                seq = ++_chordSeq;
                            }
                        }
                    }
                    else if (_chordPending)
                    {
                        // An extra modifier joined the chord.
                        _chordPending = false;
                        _chordSeq++;
                        _chordPoisoned = true;
                    }
                    else if (!_chordOpened && AnyChordModifierDown())
                    {
                        _chordPoisoned = true;
                    }
                }
                else if (isUp && isMod)
                {
                    if (IsChordModifierVk(vk))
                    {
                        if (_chordPending)
                        {
                            _chordPending = false;
                            _chordSeq++;
                        }
                        if (_chordOpened && _isTriggerHeld && _heldTriggerSource == _chordSource)
                        {
                            _chordOpened = false;
                            emitUp = true;
                        }
                        if (_chordNeedMask)
                        {
                            _chordNeedMask = false;
                            ChordMaskRelease();
                        }
                    }
                    // The poison ends once every chord modifier is up.
                    if (!AnyChordModifierDown()) _chordPoisoned = false;
                }
            }

            if (emitUp)
            {
                _isTriggerHeld = false;
                _heldTriggerSource = "";
                _dropDragActive = false;
                if (!_wheelLocked) _wheelOpen = false;
                Emit(new Dictionary<string, object>
                {
                    { "ev", "trigger_up" },
                    { "x", _virtualWheelPt.X },
                    { "y", _virtualWheelPt.Y },
                    { "dx", _virtualWheelPt.X - _triggerDownPt.X },
                    { "dy", _virtualWheelPt.Y - _triggerDownPt.Y },
                    { "ts", Stopwatch.GetTimestamp() * 1000.0 / Stopwatch.Frequency }
                });
            }

            if (arm)
            {
                if (_chordTimer != null) _chordTimer.Dispose();
                long mySeq = seq;
                _chordTimer = new Timer(_ => ChordHoldElapsed(mySeq), null, _chordHoldMs, Timeout.Infinite);
            }
        }

        private static void ChordHoldElapsed(long seq)
        {
            lock (_chordLock)
            {
                if (seq != _chordSeq || !_chordPending || _chordPoisoned || _paused) return;
                // Self-heal if a release was lost (secure desktop, lock screen), then check the chord is still held.
                if ((_chordHeldMask & 3) != 0 && (GetAsyncKeyState(VK_CONTROL) & 0x8000) == 0) _chordHeldMask &= ~3;
                if ((_chordHeldMask & 12) != 0 && (GetAsyncKeyState(VK_MENU) & 0x8000) == 0) _chordHeldMask &= ~12;
                if ((_chordHeldMask & 48) != 0 && (GetAsyncKeyState(VK_SHIFT) & 0x8000) == 0) _chordHeldMask &= ~48;
                if ((_chordHeldMask & 192) != 0 && (GetAsyncKeyState(VK_LWIN) & 0x8000) == 0 && (GetAsyncKeyState(VK_RWIN) & 0x8000) == 0) _chordHeldMask &= ~192;
                if (!ChordHeldExactly())
                {
                    _chordPending = false;
                    return;
                }
                _chordPending = false;
                if (_isTriggerHeld || ShouldPauseForFullscreenGame()) return;
                _chordOpened = true;
                POINT pt;
                GetCursorPos(out pt);
                HandleTriggerDownFromHook(pt.X, pt.Y, _chordSource);
            }
        }

        private static void UpdateModifierTracking(int vk, bool isDown, bool isUp)
        {
            bool state = isDown ? true : (isUp ? false : false);
            if (!isDown && !isUp) return;
            if (vk == VK_CONTROL || vk == VK_LCONTROL || vk == VK_RCONTROL) _modCtrl = state;
            else if (vk == VK_MENU || vk == VK_LMENU || vk == VK_RMENU) _modAlt = state;
            else if (vk == VK_SHIFT || vk == VK_LSHIFT || vk == VK_RSHIFT) _modShift = state;
            else if (vk == VK_LWIN || vk == VK_RWIN) _modWin = state;
        }

        private static bool IsPureModifierVk(int vk)
        {
            return vk == VK_CONTROL || vk == VK_LCONTROL || vk == VK_RCONTROL ||
                   vk == VK_MENU || vk == VK_LMENU || vk == VK_RMENU ||
                   vk == VK_SHIFT || vk == VK_LSHIFT || vk == VK_RSHIFT ||
                   vk == VK_LWIN || vk == VK_RWIN;
        }

        private static void SyncModifiersFromAsyncState()
        {
            // Self-heal if a modifier KEYUP was lost (e.g. elevated UAC window, AltGr, lock screen, sleep/wake)
            if (_modCtrl && (GetAsyncKeyState(VK_CONTROL) & 0x8000) == 0) _modCtrl = false;
            if (_modAlt && (GetAsyncKeyState(VK_MENU) & 0x8000) == 0) _modAlt = false;
            if (_modShift && (GetAsyncKeyState(VK_SHIFT) & 0x8000) == 0) _modShift = false;
            if (_modWin && (GetAsyncKeyState(VK_LWIN) & 0x8000) == 0 && (GetAsyncKeyState(VK_RWIN) & 0x8000) == 0) _modWin = false;
        }

        private static bool ModifiersMatch(bool wantCtrl, bool wantAlt, bool wantShift, bool wantWin)
        {
            bool asyncCtrl = (GetAsyncKeyState(VK_CONTROL) & 0x8000) != 0;
            bool asyncAlt = (GetAsyncKeyState(VK_MENU) & 0x8000) != 0;
            bool asyncShift = (GetAsyncKeyState(VK_SHIFT) & 0x8000) != 0;
            bool asyncWin = ((GetAsyncKeyState(VK_LWIN) & 0x8000) != 0) || ((GetAsyncKeyState(VK_RWIN) & 0x8000) != 0);

            if (_modCtrl && !asyncCtrl) _modCtrl = false;
            if (_modAlt && !asyncAlt) _modAlt = false;
            if (_modShift && !asyncShift) _modShift = false;
            if (_modWin && !asyncWin) _modWin = false;

            bool c = _modCtrl || asyncCtrl;
            bool a = _modAlt || asyncAlt;
            bool s = _modShift || asyncShift;
            bool w = _modWin || asyncWin;
            return c == wantCtrl && a == wantAlt && s == wantShift && w == wantWin;
        }

        // ─── Live Macro Recording ──────────────────────────────────────────────────

        private static void RecordKeyEvent(int vk, bool isDown)
        {
            lock (_recordLock)
            {
                if (!_recordingMacro) return;
                long nowMs = _recordSw.ElapsedMilliseconds;
                long delay = Math.Max(0, nowMs - _lastRecordMs);
                _lastRecordMs = nowMs;

                var step = new Dictionary<string, object>
                {
                    { "type", isDown ? "key_down" : "key_up" },
                    { "key", VkToName(vk) },
                    { "vk", vk },
                    { "delayMs", (int)delay }
                };
                _recordedSteps.Add(step);
                Emit(new Dictionary<string, object> { { "ev", "record_step" }, { "step", step }, { "count", _recordedSteps.Count } });
            }
        }

        private static void RecordMouseEvent(int msg, MSLLHOOKSTRUCT info)
        {
            string kind = null;
            string button = "left";
            int wheelDelta = 0;

            if (msg == WM_LBUTTONDOWN) { kind = "mouse_down"; button = "left"; }
            else if (msg == WM_LBUTTONUP) { kind = "mouse_up"; button = "left"; }
            else if (msg == WM_RBUTTONDOWN) { kind = "mouse_down"; button = "right"; }
            else if (msg == WM_RBUTTONUP) { kind = "mouse_up"; button = "right"; }
            else if (msg == WM_MBUTTONDOWN) { kind = "mouse_down"; button = "middle"; }
            else if (msg == WM_MBUTTONUP) { kind = "mouse_up"; button = "middle"; }
            else if (msg == WM_XBUTTONDOWN)
            {
                kind = "mouse_down";
                button = (((info.mouseData >> 16) & 0xFFFF) == 2) ? "x2" : "x1";
            }
            else if (msg == WM_XBUTTONUP)
            {
                kind = "mouse_up";
                button = (((info.mouseData >> 16) & 0xFFFF) == 2) ? "x2" : "x1";
            }
            else if (msg == WM_MOUSEWHEEL)
            {
                kind = "wheel_v";
                wheelDelta = (short)((info.mouseData >> 16) & 0xFFFF);
            }
            else if (msg == WM_MOUSEHWHEEL)
            {
                kind = "wheel_h";
                wheelDelta = (short)((info.mouseData >> 16) & 0xFFFF);
            }
            else if (msg == WM_MOUSEMOVE && _recordMouseMoves)
            {
                long checkMs = _recordSw.ElapsedMilliseconds;
                if (checkMs - _lastRecordedMoveMs < 35) return;
                _lastRecordedMoveMs = checkMs;
                kind = "mouse_move";
            }

            if (kind == null) return;

            lock (_recordLock)
            {
                if (!_recordingMacro) return;
                long nowMs = _recordSw.ElapsedMilliseconds;
                long delay = Math.Max(0, nowMs - _lastRecordMs);
                _lastRecordMs = nowMs;

                var step = new Dictionary<string, object>
                {
                    { "type", kind },
                    { "button", button },
                    { "x", info.pt.X },
                    { "y", info.pt.Y },
                    { "relCursorX", info.pt.X - _recordStartPt.X },
                    { "relCursorY", info.pt.Y - _recordStartPt.Y },
                    { "relWinX", info.pt.X - _recordWinRect.Left },
                    { "relWinY", info.pt.Y - _recordWinRect.Top },
                    { "delta", wheelDelta },
                    { "delayMs", (int)delay }
                };
                _recordedSteps.Add(step);
                Emit(new Dictionary<string, object> { { "ev", "record_step" }, { "step", step }, { "count", _recordedSteps.Count } });
            }
        }

        private static void StopRecordingAndEmit()
        {
            List<Dictionary<string, object>> copy;
            lock (_recordLock)
            {
                if (!_recordingMacro) return;
                _recordingMacro = false;
                _recordSw.Stop();
                copy = new List<Dictionary<string, object>>(_recordedSteps);
            }
            Emit(new Dictionary<string, object>
            {
                { "ev", "record_stopped" },
                { "steps", copy }
            });
        }

        // ─── Stdin Command Dispatcher ──────────────────────────────────────────────

        private static void HandleCommand(Dictionary<string, object> cmd)
        {
            string name = GetStr(cmd, "cmd");
            switch (name)
            {
                case "ping":
                    Emit(new Dictionary<string, object>
                    {
                        { "ev", "pong" },
                        { "reqId", GetStr(cmd, "reqId") },
                        { "ts", DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() }
                    });
                    break;

                case "rehook":
                    {
                        string reqId = GetStr(cmd, "reqId");
                        _isTriggerHeld = false;
                        _heldTriggerSource = "";
                        if (_hookThreadId != 0)
                        {
                            PostThreadMessage(_hookThreadId, WM_REHOOK, IntPtr.Zero, IntPtr.Zero);
                            Thread.Sleep(25);
                        }
                        Emit(new Dictionary<string, object>
                        {
                            { "ev", "rehooked" },
                            { "reqId", reqId },
                            { "mouseHook", _mouseHook != IntPtr.Zero },
                            { "keyboardHook", _keyboardHook != IntPtr.Zero }
                        });
                    }
                    break;

                case "config":
                    ApplyConfig(cmd);
                    break;

                case "wheel_state":
                    _wheelOpen = GetBool(cmd, "open", _wheelOpen);
                    _wheelLocked = GetBool(cmd, "locked", false);
                    _typingInTool = GetBool(cmd, "typingInTool", false);
                    if (!_wheelOpen)
                    {
                        _wheelLocked = false;
                        _typingInTool = false;
                    }
                    break;

                case "capture_trigger_start":
                    _captureTriggerMode = true;
                    break;

                case "capture_trigger_stop":
                    _captureTriggerMode = false;
                    break;

                case "record_start":
                    lock (_recordLock)
                    {
                        _recordedSteps.Clear();
                        _recordMouseMoves = GetBool(cmd, "recordMoves", false);
                        GetCursorPos(out _recordStartPt);
                        IntPtr fg = GetForegroundWindow();
                        if (fg != IntPtr.Zero) GetWindowRect(fg, out _recordWinRect);
                        _recordSw.Restart();
                        _lastRecordMs = 0;
                        _lastRecordedMoveMs = 0;
                        _recordingMacro = true;
                    }
                    Emit(new Dictionary<string, object> { { "ev", "record_started" } });
                    break;

                case "record_stop":
                    StopRecordingAndEmit();
                    break;

                case "send_chord":
                    {
                        var keys = GetStringList(cmd, "keys");
                        int delayBeforeMs = GetInt(cmd, "delayBeforeMs", 25);
                        QueueBounded(_ =>
                        {
                            if (delayBeforeMs > 0) Thread.Sleep(delayBeforeMs);
                            ReleaseStuckPhysicalModifiersIfNeeded();
                            SendChord(keys);
                        });
                    }
                    break;

                case "type_text":
                    {
                        string text = GetStr(cmd, "text");
                        int delayBeforeMs = GetInt(cmd, "delayBeforeMs", 25);
                        QueueBounded(_ =>
                        {
                            if (delayBeforeMs > 0) Thread.Sleep(delayBeforeMs);
                            SendUnicodeText(text);
                        });
                    }
                    break;

                case "paste_to_target":
                    {
                        long hwndVal = GetLong(cmd, "hwnd", _lastTargetHwnd.ToInt64());
                        IntPtr target = hwndVal != 0 ? new IntPtr(hwndVal) : _lastTargetHwnd;
                        QueueBounded(_ =>
                        {
                            if (target != IntPtr.Zero && GetForegroundWindow() != target)
                            {
                                SetForegroundWindow(target);
                                Thread.Sleep(35);
                            }
                            else
                            {
                                Thread.Sleep(15);
                            }
                            SendChord(new List<string> { "Ctrl", "V" });
                        });
                    }
                    break;

                case "copy_from_target":
                    {
                        string reqId = GetStr(cmd, "reqId");
                        long hwndVal = GetLong(cmd, "hwnd", _lastTargetHwnd.ToInt64());
                        IntPtr target = hwndVal != 0 ? new IntPtr(hwndVal) : _lastTargetHwnd;
                        QueueBounded(_ =>
                        {
                            if (target != IntPtr.Zero && GetForegroundWindow() != target)
                            {
                                SetForegroundWindow(target);
                                Thread.Sleep(30);
                            }
                            else
                            {
                                Thread.Sleep(10);
                            }
                            SendChord(new List<string> { "Ctrl", "C" });
                            Emit(new Dictionary<string, object>
                            {
                                { "ev", "copy_sent" },
                                { "reqId", reqId }
                            });
                        });
                    }
                    break;

                case "run_macro":
                    StartMacroExecution(cmd);
                    break;

                case "stop_macro":
                    StopMacroInternal("manual_stop");
                    break;

                case "snap_window":
                    {
                        long hwndVal = GetLong(cmd, "hwnd", _lastTargetHwnd.ToInt64());
                        IntPtr target = hwndVal != 0 ? new IntPtr(hwndVal) : _lastTargetHwnd;
                        string snapMode = GetStr(cmd, "mode");
                        QueueBounded(_ => SnapWindow(target, snapMode));
                    }
                    break;

                case "get_audio":
                    Emit(new Dictionary<string, object>
                    {
                        { "ev", "audio_state" },
                        { "reqId", GetStr(cmd, "reqId") },
                        { "volume", CoreAudioHelper.GetMasterVolumePercent() },
                        { "muted", CoreAudioHelper.GetMasterMute() },
                        { "micMuted", CoreAudioHelper.GetMicMute() }
                    });
                    break;

                case "set_volume":
                    {
                        int vol = Math.Max(0, Math.Min(100, GetInt(cmd, "volume", 50)));
                        CoreAudioHelper.SetMasterVolumePercent(vol);
                        Emit(new Dictionary<string, object>
                        {
                            { "ev", "audio_state" },
                            { "volume", vol },
                            { "muted", CoreAudioHelper.GetMasterMute() },
                            { "micMuted", CoreAudioHelper.GetMicMute() }
                        });
                    }
                    break;

                case "toggle_mute":
                    {
                        bool nextMute = !CoreAudioHelper.GetMasterMute();
                        CoreAudioHelper.SetMasterMute(nextMute);
                        Emit(new Dictionary<string, object>
                        {
                            { "ev", "audio_state" },
                            { "volume", CoreAudioHelper.GetMasterVolumePercent() },
                            { "muted", nextMute },
                            { "micMuted", CoreAudioHelper.GetMicMute() }
                        });
                    }
                    break;

                case "toggle_mic_mute":
                    {
                        bool nextMicMute = !CoreAudioHelper.GetMicMute();
                        CoreAudioHelper.SetMicMute(nextMicMute);
                        Emit(new Dictionary<string, object>
                        {
                            { "ev", "audio_state" },
                            { "reqId", GetStr(cmd, "reqId") },
                            { "volume", CoreAudioHelper.GetMasterVolumePercent() },
                            { "muted", CoreAudioHelper.GetMasterMute() },
                            { "micMuted", nextMicMute }
                        });
                    }
                    break;

                case "list_audio_devices":
                    {
                        string reqId = GetStr(cmd, "reqId");
                        QueueBounded(_ =>
                        {
                            Emit(new Dictionary<string, object>
                            {
                                { "ev", "audio_devices" },
                                { "reqId", reqId },
                                { "outputs", CoreAudioHelper.ListEndpoints(0) },
                                { "inputs", CoreAudioHelper.ListEndpoints(1) }
                            });
                        });
                    }
                    break;

                case "list_bluetooth_devices":
                    {
                        string reqId = GetStr(cmd, "reqId");
                        QueueBounded(_ =>
                        {
                            var devs = BluetoothHelper.ListPairedDevices();
                            Emit(new Dictionary<string, object>
                            {
                                { "ev", "bluetooth_devices" },
                                { "reqId", reqId },
                                { "devices", devs }
                            });
                        });
                    }
                    break;

                case "describe_bluetooth_outputs":
                    {
                        // Read-only diagnostics: matching outputs, their state, and whether
                        // the reconnect request could reach their driver. Changes nothing.
                        string reqId = GetStr(cmd, "reqId");
                        string key = GetStr(cmd, "deviceName");
                        QueueBounded(_ =>
                        {
                            Emit(new Dictionary<string, object>
                            {
                                { "ev", "bluetooth_outputs" },
                                { "reqId", reqId },
                                { "outputs", CoreAudioHelper.DescribeBluetoothOutputs(key) }
                            });
                        });
                    }
                    break;

                case "connect_bluetooth_device":
                    {
                        string reqId = GetStr(cmd, "reqId");
                        string devId = GetStr(cmd, "deviceId");
                        string devName = GetStr(cmd, "deviceName");
                        bool setAsOutput = GetBool(cmd, "setAsOutput", true);
                        QueueBounded(_ =>
                        {
                            string connectedName;
                            string outputName;
                            string status;
                            bool ok = BluetoothHelper.ConnectDevice(devId, devName, setAsOutput, out connectedName, out outputName, out status);
                            Emit(new Dictionary<string, object>
                            {
                                { "ev", "bluetooth_device_connected" },
                                { "reqId", reqId },
                                { "ok", ok },
                                { "status", status },
                                { "deviceId", devId },
                                { "deviceName", connectedName ?? devName },
                                { "outputName", outputName ?? "" },
                                { "outputSet", ok && setAsOutput }
                            });
                            Emit(new Dictionary<string, object>
                            {
                                { "ev", "audio_devices" },
                                { "outputs", CoreAudioHelper.ListEndpoints(0) },
                                { "inputs", CoreAudioHelper.ListEndpoints(1) }
                            });
                        });
                    }
                    break;

                case "set_audio_device":
                    {
                        string reqId = GetStr(cmd, "reqId");
                        string devId = GetStr(cmd, "deviceId");
                        string flowStr = GetStr(cmd, "flow").ToLowerInvariant();
                        int flow = (flowStr == "capture" || flowStr == "input" || flowStr == "mic") ? 1 : 0;
                        QueueBounded(_ =>
                        {
                            bool ok = CoreAudioHelper.SetDefaultDevice(devId);
                            Emit(new Dictionary<string, object>
                            {
                                { "ev", "audio_devices" },
                                { "reqId", reqId },
                                { "ok", ok },
                                { "flow", flow == 1 ? "capture" : "render" },
                                { "outputs", CoreAudioHelper.ListEndpoints(0) },
                                { "inputs", CoreAudioHelper.ListEndpoints(1) }
                            });
                            Emit(new Dictionary<string, object>
                            {
                                { "ev", "audio_state" },
                                { "volume", CoreAudioHelper.GetMasterVolumePercent() },
                                { "muted", CoreAudioHelper.GetMasterMute() },
                                { "micMuted", CoreAudioHelper.GetMicMute() }
                            });
                        });
                    }
                    break;

                case "cycle_audio_device":
                    {
                        string reqId = GetStr(cmd, "reqId");
                        string flowStr = GetStr(cmd, "flow").ToLowerInvariant();
                        int flow = (flowStr == "capture" || flowStr == "input" || flowStr == "mic") ? 1 : 0;
                        QueueBounded(_ =>
                        {
                            var switched = CoreAudioHelper.CycleDefaultDevice(flow);
                            Emit(new Dictionary<string, object>
                            {
                                { "ev", "audio_devices" },
                                { "reqId", reqId },
                                { "switched", switched },
                                { "outputs", CoreAudioHelper.ListEndpoints(0) },
                                { "inputs", CoreAudioHelper.ListEndpoints(1) }
                            });
                            Emit(new Dictionary<string, object>
                            {
                                { "ev", "audio_state" },
                                { "volume", CoreAudioHelper.GetMasterVolumePercent() },
                                { "muted", CoreAudioHelper.GetMasterMute() },
                                { "micMuted", CoreAudioHelper.GetMicMute() }
                            });
                        });
                    }
                    break;

                case "lock_workstation":
                    LockWorkStation();
                    break;

                case "get_mouse_speed":
                    {
                        string reqId = GetStr(cmd, "reqId");
                        int curSpeed = 10;
                        SystemParametersInfoGet(SPI_GETMOUSESPEED, 0, ref curSpeed, 0);
                        Emit(new Dictionary<string, object>
                        {
                            { "ev", "mouse_speed_state" },
                            { "reqId", reqId },
                            { "ok", true },
                            { "speed", curSpeed }
                        });
                    }
                    break;

                case "set_mouse_speed":
                    {
                        string reqId = GetStr(cmd, "reqId");
                        int dpi = GetInt(cmd, "dpi", 0);
                        int reqSpeed = GetInt(cmd, "speed", 0);
                        if (reqSpeed <= 0 && dpi > 0)
                        {
                            // Map 400..4800+ nominal DPI cleanly onto Win32 1..20 pointer speed (1200 DPI = 10)
                            reqSpeed = (int)Math.Round(10.0 + Math.Log(Math.Max(200, dpi) / 1200.0, 2.0) * 5.0);
                        }
                        int clampedSpeed = Math.Max(1, Math.Min(20, reqSpeed > 0 ? reqSpeed : 10));
                        bool ok = SystemParametersInfoSet(
                            SPI_SETMOUSESPEED,
                            0,
                            new IntPtr(clampedSpeed),
                            SPIF_UPDATEINIFILE | SPIF_SENDCHANGE
                        );
                        Emit(new Dictionary<string, object>
                        {
                            { "ev", "mouse_speed_state" },
                            { "reqId", reqId },
                            { "ok", ok },
                            { "speed", clampedSpeed },
                            { "dpi", dpi }
                        });
                    }
                    break;

                case "list_open_windows":
                    {
                        string reqId = GetStr(cmd, "reqId");
                        int maxCount = Math.Max(4, Math.Min(40, GetInt(cmd, "maxCount", 8)));
                        QueueBounded(_ =>
                        {
                            Emit(new Dictionary<string, object>
                            {
                                { "ev", "open_windows" },
                                { "reqId", reqId },
                                { "windows", ListTopLevelAppWindows(maxCount) }
                            });
                        });
                    }
                    break;

                case "check_permissions":
                    {
                        string reqId = GetStr(cmd, "reqId");
                        bool hooksOk = _mouseHook != IntPtr.Zero && _keyboardHook != IntPtr.Zero;
                        Emit(new Dictionary<string, object>
                        {
                            { "ev", "permissions_state" },
                            { "reqId", reqId },
                            { "mouseHook", _mouseHook != IntPtr.Zero },
                            { "keyboardHook", _keyboardHook != IntPtr.Zero },
                            { "accessibilityGranted", hooksOk },
                            { "screenCaptureGranted", true },
                            { "isAdmin", IsCurrentProcessElevated() }
                        });
                    }
                    break;

                case "focus_window":
                    {
                        long targetVal = GetLong(cmd, "hwnd", 0);
                        if (targetVal != 0)
                        {
                            IntPtr targetHwnd = new IntPtr(targetVal);
                            QueueBounded(_ =>
                            {
                                if (IsWindow(targetHwnd))
                                {
                                    if (IsIconic(targetHwnd)) ShowWindow(targetHwnd, SW_RESTORE);
                                    SwitchToThisWindow(targetHwnd, true);
                                    SetForegroundWindow(targetHwnd);
                                }
                            });
                        }
                    }
                    break;

                case "emit_bind_key":
                    {
                        string keyToBind = GetStr(cmd, "key");
                        if (string.IsNullOrEmpty(keyToBind)) keyToBind = "F14";
                        int delaySeconds = Math.Max(1, Math.Min(10, GetInt(cmd, "seconds", 3)));
                        QueueBounded(_ =>
                        {
                            for (int s = delaySeconds; s >= 1; s--)
                            {
                                Emit(new Dictionary<string, object>
                                {
                                    { "ev", "bind_key_countdown" },
                                    { "key", keyToBind },
                                    { "secondsLeft", s }
                                });
                                Thread.Sleep(1000);
                            }
                            Interlocked.Exchange(
                                ref _suppressTriggerUntilTicks,
                                Stopwatch.GetTimestamp() + (Stopwatch.Frequency * 800 / 1000)
                            );
                            int vk = NameToVk(keyToBind);
                            if (vk != 0)
                            {
                                SendKeyVkRaw((ushort)vk, false);
                                Thread.Sleep(35);
                                SendKeyVkRaw((ushort)vk, true);
                            }
                            Emit(new Dictionary<string, object>
                            {
                                { "ev", "bind_key_countdown" },
                                { "key", keyToBind },
                                { "secondsLeft", 0 }
                            });
                        });
                    }
                    break;

                case "read_sqlite_query":
                    {
                        string reqId = GetStr(cmd, "reqId");
                        string dbPath = GetStr(cmd, "dbPath");
                        string sql = GetStr(cmd, "sql");
                        QueueBounded(_ =>
                        {
                            var rows = WinSqliteHelper.QuerySafeCopy(dbPath, sql);
                            Emit(new Dictionary<string, object>
                            {
                                { "ev", "sqlite_rows" },
                                { "reqId", reqId },
                                { "rows", rows }
                            });
                        });
                    }
                    break;

                case "get_brightness":
                    QueueSingleFlight("get_brightness", _ =>
                    {
                        Emit(new Dictionary<string, object>
                        {
                            { "ev", "brightness_state" },
                            { "brightness", BrightnessHelper.GetBrightnessPercent() },
                            { "sunsetRunning", BrightnessHelper.IsSunsetRunning() }
                        });
                    });
                    break;

                case "set_brightness":
                    {
                        int b = Math.Max(10, Math.Min(100, GetInt(cmd, "brightness", 80)));
                        QueueBounded(_ =>
                        {
                            bool ok = BrightnessHelper.SetBrightnessPercent(b);
                            Emit(new Dictionary<string, object>
                            {
                                { "ev", "brightness_state" },
                                { "brightness", BrightnessHelper.GetBrightnessPercent() },
                                { "sunsetRunning", BrightnessHelper.IsSunsetRunning() },
                                { "supported", ok }
                            });
                        });
                    }
                    break;

                case "sunset_action":
                    {
                        string sub = GetStr(cmd, "action");
                        QueueBounded(_ =>
                        {
                            var res = BrightnessHelper.ExecuteSunsetAction(sub);
                            res["ev"] = "sunset_state";
                            Emit(res);
                            Emit(new Dictionary<string, object>
                            {
                                { "ev", "brightness_state" },
                                { "brightness", BrightnessHelper.GetBrightnessPercent() },
                                { "sunsetRunning", BrightnessHelper.IsSunsetRunning() }
                            });
                        });
                    }
                    break;

                case "get_media":
                    QueueSingleFlight("get_media", _ =>
                    {
                        var media = QueryNowPlaying();
                        media["ev"] = "media_state";
                        media["reqId"] = GetStr(cmd, "reqId");
                        Emit(media);
                    });
                    break;

                case "media_control":
                    {
                        string action = GetStr(cmd, "action"); // "play_pause" | "next" | "prev"
                        QueueBounded(_ =>
                        {
                            TriggerMediaActionAndFollow(action);
                        });
                    }
                    break;

                case "pick_color":
                    {
                        POINT pt;
                        if (cmd.ContainsKey("x") && cmd.ContainsKey("y"))
                        {
                            pt.X = GetInt(cmd, "x", 0);
                            pt.Y = GetInt(cmd, "y", 0);
                        }
                        else
                        {
                            GetCursorPos(out pt);
                        }
                        Color c = ReadScreenPixel(pt.X, pt.Y);
                        Emit(new Dictionary<string, object>
                        {
                            { "ev", "color_picked" },
                            { "reqId", GetStr(cmd, "reqId") },
                            { "x", pt.X },
                            { "y", pt.Y },
                            { "r", (int)c.R },
                            { "g", (int)c.G },
                            { "b", (int)c.B },
                            { "hex", string.Format("#{0:X2}{1:X2}{2:X2}", c.R, c.G, c.B) }
                        });
                    }
                    break;

                case "get_foreground":
                    {
                        IntPtr fg = GetForegroundWindow();
                        var info = InspectWindow(fg);
                        info["ev"] = "foreground_state";
                        info["reqId"] = GetStr(cmd, "reqId");
                        Emit(info);
                    }
                    break;

                case "toggle_topmost":
                    {
                        long rawHwnd = GetLong(cmd, "hwnd", 0);
                        IntPtr hWnd = rawHwnd != 0 ? new IntPtr(rawHwnd) : GetForegroundWindow();
                        if (hWnd != IntPtr.Zero && IsWindow(hWnd))
                        {
                            int exStyle = GetWindowLong(hWnd, -20 /* GWL_EXSTYLE */);
                            bool isTopmost = (exStyle & 0x00000008 /* WS_EX_TOPMOST */) != 0;
                            IntPtr insertAfter = isTopmost ? new IntPtr(-2) /* HWND_NOTOPMOST */ : new IntPtr(-1) /* HWND_TOPMOST */;
                            SetWindowPos(hWnd, insertAfter, 0, 0, 0, 0, 0x0001 | 0x0002 /* SWP_NOSIZE | SWP_NOMOVE */);
                            Emit(new Dictionary<string, object>
                            {
                                { "ev", "window_topmost_toggled" },
                                { "hwnd", hWnd.ToInt64() },
                                { "topmost", !isTopmost }
                            });
                        }
                    }
                    break;

                case "toggle_window_opacity":
                    {
                        long rawHwnd = GetLong(cmd, "hwnd", 0);
                        IntPtr hWnd = rawHwnd != 0 ? new IntPtr(rawHwnd) : GetForegroundWindow();
                        if (hWnd != IntPtr.Zero && IsWindow(hWnd))
                        {
                            int exStyle = GetWindowLong(hWnd, -20 /* GWL_EXSTYLE */);
                            uint crKey;
                            byte curAlpha = 255;
                            uint dwFlags;
                            bool hasLayered = (exStyle & 0x00080000 /* WS_EX_LAYERED */) != 0 &&
                                              GetLayeredWindowAttributes(hWnd, out crKey, out curAlpha, out dwFlags);
                            bool makeGhost = !hasLayered || curAlpha > 235;
                            if (makeGhost)
                            {
                                SetWindowLong(hWnd, -20, exStyle | 0x00080000);
                                SetLayeredWindowAttributes(hWnd, 0, 192 /* 75% */, 0x02 /* LWA_ALPHA */);
                            }
                            else
                            {
                                SetLayeredWindowAttributes(hWnd, 0, 255, 0x02 /* LWA_ALPHA */);
                            }
                            Emit(new Dictionary<string, object>
                            {
                                { "ev", "window_opacity_toggled" },
                                { "hwnd", hWnd.ToInt64() },
                                { "ghost", makeGhost }
                            });
                        }
                    }
                    break;

                case "toggle_keep_awake":
                    {
                        bool nextAwake = cmd.ContainsKey("enabled")
                            ? GetBool(cmd, "enabled", !_keepAwake)
                            : !_keepAwake;
                        _keepAwake = nextAwake;
                        // ES_CONTINUOUS (0x80000000) | ES_SYSTEM_REQUIRED (0x00000001) | ES_DISPLAY_REQUIRED (0x00000002)
                        uint flags = nextAwake
                            ? (0x80000000u | 0x00000001u | 0x00000002u)
                            : 0x80000000u;
                        SetThreadExecutionState(flags);
                        Emit(new Dictionary<string, object>
                        {
                            { "ev", "keep_awake_state" },
                            { "keepAwake", _keepAwake }
                        });
                    }
                    break;

                case "list_audio_sessions":
                    {
                        string reqId = GetStr(cmd, "reqId");
                        QueueBounded(_ =>
                        {
                            Emit(new Dictionary<string, object>
                            {
                                { "ev", "audio_sessions" },
                                { "reqId", reqId },
                                { "sessions", CoreAudioHelper.ListAudioSessions() }
                            });
                        });
                    }
                    break;

                case "set_app_volume":
                    {
                        string reqId = GetStr(cmd, "reqId");
                        int targetPid = GetInt(cmd, "pid", 0);
                        string targetExe = GetStr(cmd, "exeName");
                        bool hasVol = cmd.ContainsKey("volume");
                        int vol = GetInt(cmd, "volume", 50);
                        bool hasDelta = cmd.ContainsKey("delta");
                        int delta = GetInt(cmd, "delta", 0);
                        bool toggleMute = GetBool(cmd, "toggleMute", false);
                        bool hasMute = cmd.ContainsKey("muted");
                        bool muteVal = GetBool(cmd, "muted", false);

                        if (targetPid == 0 && string.IsNullOrEmpty(targetExe))
                        {
                            IntPtr fg = _lastTargetHwnd != IntPtr.Zero ? _lastTargetHwnd : GetForegroundWindow();
                            var fgInfo = InspectWindow(fg);
                            if (fgInfo.ContainsKey("pid")) targetPid = Convert.ToInt32(fgInfo["pid"]);
                            if (fgInfo.ContainsKey("exeName")) targetExe = Convert.ToString(fgInfo["exeName"]);
                        }

                        QueueBounded(_ =>
                        {
                            var res = CoreAudioHelper.SetAppVolume(
                                targetPid,
                                targetExe,
                                hasVol ? (int?)vol : null,
                                hasDelta ? (int?)delta : null,
                                toggleMute,
                                hasMute ? (bool?)muteVal : null
                            );
                            res["ev"] = "app_volume_state";
                            res["reqId"] = reqId;
                            Emit(res);
                        });
                    }
                    break;

                case "quit":
                    Environment.Exit(0);
                    break;
            }
        }

        private static void ApplyConfig(Dictionary<string, object> cmd)
        {
            if (cmd.ContainsKey("paused")) _paused = GetBool(cmd, "paused", false);
            if (cmd.ContainsKey("triggerKind")) _triggerKind = GetStr(cmd, "triggerKind");
            if (cmd.ContainsKey("mouseButton")) _triggerMouseButton = GetStr(cmd, "mouseButton");
            if (cmd.ContainsKey("key"))
            {
                int parsedVk = NameToVk(GetStr(cmd, "key"));
                if (parsedVk != 0) _triggerVk = parsedVk;
            }
            if (cmd.ContainsKey("vk")) _triggerVk = GetInt(cmd, "vk", _triggerVk);
            if (cmd.ContainsKey("ctrl")) _triggerCtrl = GetBool(cmd, "ctrl", false);
            if (cmd.ContainsKey("alt")) _triggerAlt = GetBool(cmd, "alt", false);
            if (cmd.ContainsKey("shift")) _triggerShift = GetBool(cmd, "shift", false);
            if (cmd.ContainsKey("win")) _triggerWin = GetBool(cmd, "win", false);

            if (cmd.ContainsKey("secondaryEnabled")) _secondaryEnabled = GetBool(cmd, "secondaryEnabled", false);
            if (cmd.ContainsKey("secondaryKind")) _secondaryKind = GetStr(cmd, "secondaryKind");
            if (cmd.ContainsKey("secondaryMouseButton")) _secondaryMouseButton = GetStr(cmd, "secondaryMouseButton");
            if (cmd.ContainsKey("secondaryKey"))
            {
                int sVk = NameToVk(GetStr(cmd, "secondaryKey"));
                if (sVk != 0) _secondaryVk = sVk;
            }
            if (cmd.ContainsKey("secondaryVk")) _secondaryVk = GetInt(cmd, "secondaryVk", _secondaryVk);
            if (cmd.ContainsKey("secondaryCtrl")) _secondaryCtrl = GetBool(cmd, "secondaryCtrl", false);
            if (cmd.ContainsKey("secondaryAlt")) _secondaryAlt = GetBool(cmd, "secondaryAlt", false);
            if (cmd.ContainsKey("secondaryShift")) _secondaryShift = GetBool(cmd, "secondaryShift", false);
            if (cmd.ContainsKey("secondaryWin")) _secondaryWin = GetBool(cmd, "secondaryWin", false);
            // The chord comes from the slot whose kind is "mods" (modifiers only, held together).
            if (_triggerKind == "mods" || (_secondaryEnabled && _secondaryKind == "mods"))
            {
                bool fromPrimary = _triggerKind == "mods";
                _chordSource = fromPrimary ? "primary" : "secondary";
                _chordCtrl = fromPrimary ? _triggerCtrl : _secondaryCtrl;
                _chordAlt = fromPrimary ? _triggerAlt : _secondaryAlt;
                _chordShift = fromPrimary ? _triggerShift : _secondaryShift;
                _chordWin = fromPrimary ? _triggerWin : _secondaryWin;
                _chordEnabled = (_chordCtrl ? 1 : 0) + (_chordAlt ? 1 : 0) + (_chordShift ? 1 : 0) + (_chordWin ? 1 : 0) >= 2;
            }
            else
            {
                _chordEnabled = false;
            }
            if (!_chordEnabled) ChordReset();
            if (cmd.ContainsKey("pauseInFullscreen")) _pauseInFullscreen = GetBool(cmd, "pauseInFullscreen", true);
            if (cmd.ContainsKey("thumbChordsEnabled")) _thumbChordsEnabled = GetBool(cmd, "thumbChordsEnabled", false);
            if (cmd.ContainsKey("excludedExes"))
            {
                var nextSet = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
                foreach (string rawEx in GetStringList(cmd, "excludedExes"))
                {
                    string tok = NormalizeExeToken(rawEx);
                    if (!string.IsNullOrEmpty(tok)) nextSet.Add(tok);
                }
                _excludedExes = nextSet;
            }

            if (cmd.ContainsKey("buttonRemaps"))
            {
                var nextRules = new List<ButtonRemapRule>();
                var rawList = cmd["buttonRemaps"] as System.Collections.IEnumerable;
                if (rawList != null)
                {
                    foreach (object item in rawList)
                    {
                        var d = item as Dictionary<string, object>;
                        if (d == null) continue;
                        var rule = new ButtonRemapRule();
                        rule.ProfileId = GetStr(d, "profileId");
                        rule.IsDefault = GetBool(d, "isDefault", false);
                        rule.IsManualOverride = GetBool(d, "isManualOverride", false);
                        foreach (string ex in GetStringList(d, "matchExes"))
                        {
                            string tok = NormalizeExeToken(ex);
                            if (!string.IsNullOrEmpty(tok)) rule.MatchExes.Add(tok);
                        }
                        foreach (string cex in GetStringList(d, "matchChildExes"))
                        {
                            string tok = NormalizeExeToken(cex);
                            if (!string.IsNullOrEmpty(tok)) rule.MatchChildExes.Add(tok);
                        }
                        foreach (string tl in GetStringList(d, "matchTitles"))
                        {
                            if (!string.IsNullOrEmpty(tl)) rule.MatchTitles.Add(tl.ToLowerInvariant());
                        }
                        foreach (string rb in GetStringList(d, "remapButtons"))
                        {
                            if (!string.IsNullOrEmpty(rb)) rule.RemapButtons.Add(rb);
                        }
                        foreach (string pb in GetStringList(d, "passthroughButtons"))
                        {
                            if (!string.IsNullOrEmpty(pb)) rule.PassthroughButtons.Add(pb);
                        }
                        nextRules.Add(rule);
                    }
                }
                _buttonRemapRules = nextRules;
            }

            Emit(new Dictionary<string, object>
            {
                { "ev", "config_applied" },
                { "paused", _paused },
                { "triggerKind", _triggerKind },
                { "mouseButton", _triggerMouseButton },
                { "vk", _triggerVk }
            });
        }

        // ─── Macro Playback Engine ─────────────────────────────────────────────────

        private static void StartMacroExecution(Dictionary<string, object> cmd)
        {
            string macroId = GetStr(cmd, "macroId");
            string mode = GetStr(cmd, "mode"); // "once" | "repeat_n" | "while_held" | "toggle_loop"
            int repeatCount = Math.Max(1, GetInt(cmd, "repeatCount", 1));
            string coordMode = GetStr(cmd, "coordMode"); // "relative_cursor" | "relative_window" | "absolute"

            // Toggle Loop mode: if the same macro is already looping, stop it!
            if (_macroRunning && mode == "toggle_loop" && _activeMacroId == macroId)
            {
                StopMacroInternal("toggled_off");
                return;
            }

            StopMacroInternal("superseded");

            var rawSteps = cmd.ContainsKey("steps") ? cmd["steps"] as System.Collections.IEnumerable : null;
            if (rawSteps == null) return;

            var steps = new List<Dictionary<string, object>>();
            foreach (object item in rawSteps)
            {
                var d = item as Dictionary<string, object>;
                if (d != null) steps.Add(d);
            }
            if (steps.Count == 0) return;

            CancellationTokenSource cts = new CancellationTokenSource();
            lock (_macroLock)
            {
                _macroCts = cts;
                _macroRunning = true;
                _activeMacroId = macroId;
                _activeMacroMode = mode;
            }

            POINT originCursor;
            GetCursorPos(out originCursor);
            RECT targetWinRect = new RECT();
            IntPtr fg = _lastTargetHwnd != IntPtr.Zero ? _lastTargetHwnd : GetForegroundWindow();
            if (fg != IntPtr.Zero) GetWindowRect(fg, out targetWinRect);

            Thread worker = new Thread(() =>
            {
                var heldKeys = new HashSet<int>();
                try
                {
                    Emit(new Dictionary<string, object>
                    {
                        { "ev", "macro_state" },
                        { "running", true },
                        { "macroId", macroId },
                        { "mode", mode },
                        { "iteration", 1 }
                    });

                    int iter = 0;
                    while (!cts.Token.IsCancellationRequested)
                    {
                        iter++;
                        Emit(new Dictionary<string, object>
                        {
                            { "ev", "macro_state" },
                            { "running", true },
                            { "macroId", macroId },
                            { "mode", mode },
                            { "iteration", iter }
                        });

                        foreach (var step in steps)
                        {
                            if (cts.Token.IsCancellationRequested) break;
                            if (mode == "while_held" && !_isTriggerHeld && iter > 1) break;

                            int delayMs = Math.Max(0, GetInt(step, "delayMs", 0));
                            if (delayMs > 0)
                            {
                                if (cts.Token.WaitHandle.WaitOne(delayMs)) break;
                            }

                            string stype = GetStr(step, "type");
                            switch (stype)
                            {
                                case "delay":
                                    {
                                        int waitMs = Math.Max(0, GetInt(step, "ms", GetInt(step, "delayMs", 100)));
                                        if (waitMs > 0) cts.Token.WaitHandle.WaitOne(waitMs);
                                    }
                                    break;
                                case "key_down":
                                    {
                                        int vk = step.ContainsKey("vk") ? GetInt(step, "vk", 0) : NameToVk(GetStr(step, "key"));
                                        if (vk != 0)
                                        {
                                            SendKeyVk((ushort)vk, false);
                                            heldKeys.Add(vk);
                                        }
                                    }
                                    break;
                                case "key_up":
                                    {
                                        int vk = step.ContainsKey("vk") ? GetInt(step, "vk", 0) : NameToVk(GetStr(step, "key"));
                                        if (vk != 0)
                                        {
                                            SendKeyVk((ushort)vk, true);
                                            heldKeys.Remove(vk);
                                        }
                                    }
                                    break;
                                case "key_tap":
                                    {
                                        int vk = step.ContainsKey("vk") ? GetInt(step, "vk", 0) : NameToVk(GetStr(step, "key"));
                                        if (vk != 0)
                                        {
                                            SendKeyVk((ushort)vk, false);
                                            Thread.Sleep(12);
                                            SendKeyVk((ushort)vk, true);
                                        }
                                    }
                                    break;
                                case "chord":
                                    SendChord(GetStringList(step, "keys"));
                                    break;
                                case "text":
                                    SendUnicodeText(ExpandDynamicSnippet(GetStr(step, "text")));
                                    break;
                                case "mouse_move":
                                case "mouse_down":
                                case "mouse_up":
                                case "mouse_click":
                                    {
                                        int tx = ResolveStepX(step, coordMode, originCursor, targetWinRect);
                                        int ty = ResolveStepY(step, coordMode, originCursor, targetWinRect);
                                        if (step.ContainsKey("x") || step.ContainsKey("relCursorX") || step.ContainsKey("relWinX"))
                                        {
                                            SetCursorPos(tx, ty);
                                        }
                                        string btn = GetStr(step, "button");
                                        if (string.IsNullOrEmpty(btn)) btn = "left";
                                        if (stype == "mouse_down") SendMouseBtn(btn, true);
                                        else if (stype == "mouse_up") SendMouseBtn(btn, false);
                                        else if (stype == "mouse_click")
                                        {
                                            SendMouseBtn(btn, true);
                                            Thread.Sleep(14);
                                            SendMouseBtn(btn, false);
                                        }
                                    }
                                    break;
                                case "wheel_v":
                                    SendMouseWheel(GetInt(step, "delta", -120), false);
                                    break;
                                case "wheel_h":
                                    SendMouseWheel(GetInt(step, "delta", 120), true);
                                    break;
                                // No "launch" step here: main.cjs runs those through launchTarget
                                // (approval, Administrator guard), never in the daemon.
                            }
                        }

                        if (mode == "once" || string.IsNullOrEmpty(mode)) break;
                        if (mode == "repeat_n" && iter >= repeatCount) break;
                        if (mode == "while_held" && !_isTriggerHeld) break;

                        if (cts.Token.WaitHandle.WaitOne(15)) break;
                    }
                }
                finally
                {
                    foreach (int vk in heldKeys)
                    {
                        try { SendKeyVk((ushort)vk, true); } catch { }
                    }
                    lock (_macroLock)
                    {
                        if (_macroCts == cts)
                        {
                            _macroRunning = false;
                            _activeMacroId = "";
                            _activeMacroMode = "";
                        }
                    }
                    Emit(new Dictionary<string, object>
                    {
                        { "ev", "macro_state" },
                        { "running", false },
                        { "macroId", macroId }
                    });
                }
            })
            {
                IsBackground = true,
                Name = "KaonaMacroWorker"
            };
            worker.Start();
        }

        private static void StopMacroInternal(string reason)
        {
            CancellationTokenSource cts = null;
            string mid = "";
            lock (_macroLock)
            {
                cts = _macroCts;
                mid = _activeMacroId;
                _macroRunning = false;
                _activeMacroId = "";
                _activeMacroMode = "";
            }
            if (cts != null)
            {
                try { cts.Cancel(); } catch { }
                Emit(new Dictionary<string, object>
                {
                    { "ev", "macro_state" },
                    { "running", false },
                    { "macroId", mid },
                    { "reason", reason }
                });
            }
        }

        private static int ResolveStepX(Dictionary<string, object> step, string coordMode, POINT originCursor, RECT winRect)
        {
            if (coordMode == "relative_cursor" && step.ContainsKey("relCursorX"))
                return originCursor.X + GetInt(step, "relCursorX", 0);
            if (coordMode == "relative_window" && step.ContainsKey("relWinX"))
                return winRect.Left + GetInt(step, "relWinX", 0);
            return GetInt(step, "x", originCursor.X);
        }

        private static int ResolveStepY(Dictionary<string, object> step, string coordMode, POINT originCursor, RECT winRect)
        {
            if (coordMode == "relative_cursor" && step.ContainsKey("relCursorY"))
                return originCursor.Y + GetInt(step, "relCursorY", 0);
            if (coordMode == "relative_window" && step.ContainsKey("relWinY"))
                return winRect.Top + GetInt(step, "relWinY", 0);
            return GetInt(step, "y", originCursor.Y);
        }

        private static string ExpandDynamicSnippet(string raw)
        {
            if (string.IsNullOrEmpty(raw)) return "";
            string res = raw;
            res = res.Replace("{date}", DateTime.Now.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture));
            res = res.Replace("{date_fr}", DateTime.Now.ToString("dd/MM/yyyy", CultureInfo.InvariantCulture));
            res = res.Replace("{time}", DateTime.Now.ToString("HH:mm:ss", CultureInfo.InvariantCulture));
            res = res.Replace("{enter}", "\n");
            res = res.Replace("{tab}", "\t");
            return res;
        }

        // ─── Window Inspection & Window Snapper ────────────────────────────────────

        private static bool IsCurrentProcessElevated()
        {
            try
            {
                using (WindowsIdentity id = WindowsIdentity.GetCurrent())
                {
                    WindowsPrincipal principal = new WindowsPrincipal(id);
                    return principal.IsInRole(WindowsBuiltInRole.Administrator);
                }
            }
            catch
            {
                return false;
            }
        }

        private static bool IsProcessElevated(IntPtr hProc)
        {
            if (hProc == IntPtr.Zero) return false;
            IntPtr hTok = IntPtr.Zero;
            try
            {
                if (!OpenProcessToken(hProc, 0x0008 /* TOKEN_QUERY */, out hTok) || hTok == IntPtr.Zero)
                    return false;
                int elevated = 0;
                int retLen = 0;
                if (GetTokenInformation(hTok, 20 /* TokenElevation */, out elevated, sizeof(int), out retLen))
                    return elevated != 0;
            }
            catch { }
            finally
            {
                if (hTok != IntPtr.Zero) CloseHandle(hTok);
            }
            return false;
        }

        private static Dictionary<string, object> InspectWindow(IntPtr hwnd, bool includeTerminalChildren = true)
        {
            var res = new Dictionary<string, object>
            {
                { "hwnd", hwnd.ToInt64() },
                { "exeName", "" },
                { "exePath", "" },
                { "title", "" },
                { "isElevated", false },
                { "childExes", new List<string>() }
            };
            if (hwnd == IntPtr.Zero) return res;

            var sbTitle = new StringBuilder(512);
            GetWindowText(hwnd, sbTitle, sbTitle.Capacity);
            res["title"] = sbTitle.ToString();

            uint pid;
            GetWindowThreadProcessId(hwnd, out pid);
            res["pid"] = (int)pid;

            string exeLower = "";
            if (pid != 0)
            {
                IntPtr hProc = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid);
                if (hProc != IntPtr.Zero)
                {
                    try
                    {
                        res["isElevated"] = IsProcessElevated(hProc);
                        var sbPath = new StringBuilder(1024);
                        int cap = sbPath.Capacity;
                        if (QueryFullProcessImageName(hProc, 0, sbPath, ref cap))
                        {
                            string fullPath = sbPath.ToString();
                            res["exePath"] = fullPath;
                            string exeName = Path.GetFileName(fullPath);
                            res["exeName"] = exeName;
                            exeLower = (exeName ?? "").ToLowerInvariant();
                        }
                    }
                    finally
                    {
                        CloseHandle(hProc);
                    }
                }
            }

            if (includeTerminalChildren && pid != 0 && IsTerminalOrHostExe(exeLower))
            {
                res["childExes"] = CollectChildProcessNames(pid, exeLower);
            }

            RECT wr;
            if (GetWindowRect(hwnd, out wr))
            {
                res["x"] = wr.Left;
                res["y"] = wr.Top;
                res["w"] = wr.Right - wr.Left;
                res["h"] = wr.Bottom - wr.Top;
            }
            return res;
        }

        private static bool IsTerminalOrHostExe(string exeLower)
        {
            if (string.IsNullOrEmpty(exeLower)) return false;
            return exeLower == "windowsterminal.exe" ||
                   exeLower == "openconsole.exe" ||
                   exeLower == "conhost.exe" ||
                   exeLower == "pwsh.exe" ||
                   exeLower == "powershell.exe" ||
                   exeLower == "cmd.exe" ||
                   exeLower == "wezterm-gui.exe" ||
                   exeLower == "alacritty.exe" ||
                   exeLower == "mintty.exe" ||
                   exeLower == "wt.exe";
        }

        private static List<string> CollectChildProcessNames(uint rootPid, string rootExeLower)
        {
            var found = new List<string>();
            IntPtr snap = CreateToolhelp32Snapshot(0x00000002u /* TH32CS_SNAPPROCESS */, 0);
            if (snap == IntPtr.Zero || snap == new IntPtr(-1)) return found;
            try
            {
                var parentMap = new Dictionary<uint, List<uint>>();
                var nameMap = new Dictionary<uint, string>();
                var terminalPids = new List<uint> { rootPid };

                PROCESSENTRY32 pe = new PROCESSENTRY32();
                pe.dwSize = (uint)Marshal.SizeOf(typeof(PROCESSENTRY32));
                if (Process32First(snap, ref pe))
                {
                    do
                    {
                        string pName = (pe.szExeFile ?? "").Trim();
                        string pLower = pName.ToLowerInvariant();
                        nameMap[pe.th32ProcessID] = pLower;
                        List<uint> kids;
                        if (!parentMap.TryGetValue(pe.th32ParentProcessID, out kids))
                        {
                            kids = new List<uint>();
                            parentMap[pe.th32ParentProcessID] = kids;
                        }
                        kids.Add(pe.th32ProcessID);

                        if (rootExeLower == "windowsterminal.exe" &&
                            (pLower == "windowsterminal.exe" || pLower == "openconsole.exe"))
                        {
                            terminalPids.Add(pe.th32ProcessID);
                        }
                    } while (Process32Next(snap, ref pe));
                }

                var visited = new HashSet<uint>();
                var queue = new Queue<uint>();
                foreach (uint seed in terminalPids)
                {
                    if (visited.Add(seed)) queue.Enqueue(seed);
                }

                while (queue.Count > 0)
                {
                    uint cur = queue.Dequeue();
                    List<uint> children;
                    if (parentMap.TryGetValue(cur, out children))
                    {
                        foreach (uint childPid in children)
                        {
                            if (visited.Add(childPid))
                            {
                                string cName;
                                if (nameMap.TryGetValue(childPid, out cName) && !string.IsNullOrEmpty(cName))
                                {
                                    if (!found.Contains(cName)) found.Add(cName);
                                }
                                queue.Enqueue(childPid);
                            }
                        }
                    }
                }
            }
            catch { }
            finally
            {
                CloseHandle(snap);
            }
            return found;
        }

        private static void SnapWindow(IntPtr hwnd, string mode)
        {
            if (hwnd == IntPtr.Zero || !IsWindow(hwnd)) return;

            if (mode == "maximize")
            {
                ShowWindow(hwnd, SW_MAXIMIZE);
                return;
            }
            if (mode == "minimize")
            {
                ShowWindow(hwnd, SW_MINIMIZE);
                return;
            }

            if (IsZoomed(hwnd) || IsIconic(hwnd))
            {
                ShowWindow(hwnd, SW_RESTORE);
                Thread.Sleep(25);
            }

            if (mode == "next_monitor")
            {
                MoveWindowToNextMonitor(hwnd);
                return;
            }

            IntPtr hMon = MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST);
            MONITORINFO mi = new MONITORINFO { cbSize = Marshal.SizeOf(typeof(MONITORINFO)) };
            if (!GetMonitorInfo(hMon, ref mi)) return;

            RECT work = mi.rcWork;
            int ww = work.Right - work.Left;
            int wh = work.Bottom - work.Top;

            int tx = work.Left, ty = work.Top, tw = ww, th = wh;
            switch (mode)
            {
                case "left":
                    tw = ww / 2;
                    break;
                case "right":
                    tx = work.Left + ww / 2;
                    tw = ww - ww / 2;
                    break;
                case "top":
                    th = wh / 2;
                    break;
                case "bottom":
                    ty = work.Top + wh / 2;
                    th = wh - wh / 2;
                    break;
                case "tl":
                    tw = ww / 2; th = wh / 2;
                    break;
                case "tr":
                    tx = work.Left + ww / 2; tw = ww - ww / 2; th = wh / 2;
                    break;
                case "bl":
                    ty = work.Top + wh / 2; tw = ww / 2; th = wh - wh / 2;
                    break;
                case "br":
                    tx = work.Left + ww / 2; ty = work.Top + wh / 2; tw = ww - ww / 2; th = wh - wh / 2;
                    break;
                case "third_left":
                    tw = ww / 3;
                    break;
                case "third_center":
                    tx = work.Left + ww / 3; tw = ww / 3;
                    break;
                case "third_right":
                    tx = work.Left + (ww * 2) / 3; tw = ww - (ww * 2) / 3;
                    break;
                case "center75":
                    tw = (int)(ww * 0.76);
                    th = (int)(wh * 0.82);
                    tx = work.Left + (ww - tw) / 2;
                    ty = work.Top + (wh - th) / 2;
                    break;
            }

            // Compensate for Windows 10/11 invisible DWM resize shadow border
            RECT winRect, extRect;
            if (GetWindowRect(hwnd, out winRect) &&
                DwmGetWindowAttribute(hwnd, DWMWA_EXTENDED_FRAME_BOUNDS, out extRect, Marshal.SizeOf(typeof(RECT))) == 0)
            {
                int leftPad = extRect.Left - winRect.Left;
                int topPad = extRect.Top - winRect.Top;
                int rightPad = winRect.Right - extRect.Right;
                int bottomPad = winRect.Bottom - extRect.Bottom;

                tx -= leftPad;
                ty -= topPad;
                tw += leftPad + rightPad;
                th += topPad + bottomPad;
            }

            SetWindowPos(hwnd, IntPtr.Zero, tx, ty, tw, th, SWP_NOZORDER | SWP_NOACTIVATE | SWP_SHOWWINDOW);
        }

        private static void MoveWindowToNextMonitor(IntPtr hwnd)
        {
            var monitors = new List<RECT>();
            EnumDisplayMonitors(IntPtr.Zero, IntPtr.Zero, (IntPtr hMonitor, IntPtr hdc, ref RECT lprc, IntPtr dwData) =>
            {
                MONITORINFO mi = new MONITORINFO { cbSize = Marshal.SizeOf(typeof(MONITORINFO)) };
                if (GetMonitorInfo(hMonitor, ref mi))
                {
                    monitors.Add(mi.rcWork);
                }
                return true;
            }, IntPtr.Zero);

            if (monitors.Count < 2) return;

            IntPtr curMon = MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST);
            MONITORINFO curMi = new MONITORINFO { cbSize = Marshal.SizeOf(typeof(MONITORINFO)) };
            GetMonitorInfo(curMon, ref curMi);

            int idx = 0;
            for (int i = 0; i < monitors.Count; i++)
            {
                if (monitors[i].Left == curMi.rcWork.Left && monitors[i].Top == curMi.rcWork.Top)
                {
                    idx = i;
                    break;
                }
            }
            RECT nextWork = monitors[(idx + 1) % monitors.Count];
            RECT curWork = curMi.rcWork;
            RECT wr;
            GetWindowRect(hwnd, out wr);

            double rx = (double)(wr.Left - curWork.Left) / Math.Max(1, curWork.Right - curWork.Left);
            double ry = (double)(wr.Top - curWork.Top) / Math.Max(1, curWork.Bottom - curWork.Top);
            int nw = Math.Min(wr.Right - wr.Left, nextWork.Right - nextWork.Left);
            int nh = Math.Min(wr.Bottom - wr.Top, nextWork.Bottom - nextWork.Top);
            int nx = nextWork.Left + (int)(rx * (nextWork.Right - nextWork.Left));
            int ny = nextWork.Top + (int)(ry * (nextWork.Bottom - nextWork.Top));

            SetWindowPos(hwnd, IntPtr.Zero, nx, ny, nw, nh, SWP_NOZORDER | SWP_SHOWWINDOW);
        }

        // ─── Win32 SendInput Primitives ────────────────────────────────────────────

        private static void ReleaseStuckPhysicalModifiersIfNeeded()
        {
            // If user triggered via Alt+Space and just released Space while Alt is still physically down,
            // temporarily send KeyUp for Alt if the target chord doesn't use Alt!
        }

        private static void SendChord(List<string> keys)
        {
            if (keys == null || keys.Count == 0) return;
            var vks = new List<ushort>();
            foreach (string k in keys)
            {
                int vk = NameToVk(k);
                if (vk != 0) vks.Add((ushort)vk);
            }
            if (vks.Count == 0) return;

            Interlocked.Exchange(ref _suppressTriggerUntilTicks, Stopwatch.GetTimestamp() + Stopwatch.Frequency / 4);

            // Release conflicting physical modifiers if user still holds Alt/Ctrl/Shift/Win from trigger
            bool chordUsesAlt = vks.Contains(VK_MENU) || vks.Contains(VK_LMENU) || vks.Contains(VK_RMENU);
            bool chordUsesCtrl = vks.Contains(VK_CONTROL) || vks.Contains(VK_LCONTROL) || vks.Contains(VK_RCONTROL);
            bool chordUsesShift = vks.Contains(VK_SHIFT) || vks.Contains(VK_LSHIFT) || vks.Contains(VK_RSHIFT);
            bool chordUsesWin = vks.Contains(VK_LWIN) || vks.Contains(VK_RWIN);

            bool releasedAnyMod = false;
            if (!chordUsesAlt && (_modAlt || (GetAsyncKeyState(VK_MENU) & 0x8000) != 0))
            {
                SendKeyVk(VK_LMENU, true);
                SendKeyVk(VK_RMENU, true);
                _modAlt = false;
                releasedAnyMod = true;
            }
            if (!chordUsesCtrl && (_modCtrl || (GetAsyncKeyState(VK_CONTROL) & 0x8000) != 0))
            {
                SendKeyVk(VK_LCONTROL, true);
                SendKeyVk(VK_RCONTROL, true);
                _modCtrl = false;
                releasedAnyMod = true;
            }
            if (!chordUsesShift && (_modShift || (GetAsyncKeyState(VK_SHIFT) & 0x8000) != 0))
            {
                SendKeyVk(VK_LSHIFT, true);
                SendKeyVk(VK_RSHIFT, true);
                _modShift = false;
                releasedAnyMod = true;
            }
            if (!chordUsesWin && (_modWin || ((GetAsyncKeyState(VK_LWIN) & 0x8000) != 0) || ((GetAsyncKeyState(VK_RWIN) & 0x8000) != 0)))
            {
                SendKeyVk(VK_LWIN, true);
                SendKeyVk(VK_RWIN, true);
                _modWin = false;
                releasedAnyMod = true;
            }
            if (releasedAnyMod)
            {
                Thread.Sleep(16);
            }

            if (chordUsesWin)
            {
                // Windows 11 Shell hotkeys (Win+K Bluetooth/Cast, Win+A, Win+N, Win+Tab, etc.)
                // reliably activate when sent with raw dwExtraInfo and clean modifier settle timing.
                foreach (ushort vk in vks)
                {
                    SendKeyVkRaw(vk, false);
                    Thread.Sleep(14);
                }
                Thread.Sleep(22);
                for (int i = vks.Count - 1; i >= 0; i--)
                {
                    SendKeyVkRaw(vks[i], true);
                    Thread.Sleep(8);
                }
            }
            else
            {
                bool allModifiers = vks.TrueForAll(vk => IsPureModifierVk(vk));
                foreach (ushort vk in vks)
                {
                    SendKeyVk(vk, false);
                    Thread.Sleep(allModifiers ? 8 : 6);
                }
                Thread.Sleep(allModifiers ? 22 : 14);
                for (int i = vks.Count - 1; i >= 0; i--)
                {
                    SendKeyVk(vks[i], true);
                    Thread.Sleep(4);
                }
            }
        }

        private static void SendKeyVk(ushort vk, bool keyUp)
        {
            SendKeyVkInternal(vk, keyUp, MAGIC_EXTRA);
        }

        private static void SendKeyVkRaw(ushort vk, bool keyUp)
        {
            SendKeyVkInternal(vk, keyUp, UIntPtr.Zero);
        }

        private static void SendKeyVkInternal(ushort vk, bool keyUp, UIntPtr extraTag)
        {
            uint flags = keyUp ? KEYEVENTF_KEYUP : 0u;
            if (IsExtendedVk(vk)) flags |= KEYEVENTF_EXTENDEDKEY;

            INPUT input = new INPUT
            {
                type = INPUT_KEYBOARD,
                u = new InputUnion
                {
                    ki = new KEYBDINPUT
                    {
                        wVk = vk,
                        wScan = (ushort)MapVirtualKey(vk, 0),
                        dwFlags = flags,
                        time = 0,
                        dwExtraInfo = extraTag
                    }
                }
            };
            INPUT[] arr = new INPUT[] { input };
            SendInput(1, arr, Marshal.SizeOf(typeof(INPUT)));
        }

        private static void SendUnicodeText(string text)
        {
            if (string.IsNullOrEmpty(text)) return;
            foreach (char ch in text)
            {
                if (ch == '\r') continue;
                if (ch == '\n')
                {
                    SendKeyVk(VK_RETURN, false);
                    SendKeyVk(VK_RETURN, true);
                    continue;
                }
                if (ch == '\t')
                {
                    SendKeyVk(VK_TAB, false);
                    SendKeyVk(VK_TAB, true);
                    continue;
                }

                INPUT down = new INPUT
                {
                    type = INPUT_KEYBOARD,
                    u = new InputUnion
                    {
                        ki = new KEYBDINPUT
                        {
                            wVk = 0,
                            wScan = ch,
                            dwFlags = KEYEVENTF_UNICODE,
                            dwExtraInfo = MAGIC_EXTRA
                        }
                    }
                };
                INPUT up = new INPUT
                {
                    type = INPUT_KEYBOARD,
                    u = new InputUnion
                    {
                        ki = new KEYBDINPUT
                        {
                            wVk = 0,
                            wScan = ch,
                            dwFlags = KEYEVENTF_UNICODE | KEYEVENTF_KEYUP,
                            dwExtraInfo = MAGIC_EXTRA
                        }
                    }
                };
                INPUT[] pair = new INPUT[] { down, up };
                SendInput(2, pair, Marshal.SizeOf(typeof(INPUT)));
            }
        }

        private static void SendMouseBtn(string button, bool down)
        {
            uint flag = 0;
            uint mData = 0;
            switch ((button ?? "left").ToLowerInvariant())
            {
                case "right": flag = down ? MOUSEEVENTF_RIGHTDOWN : MOUSEEVENTF_RIGHTUP; break;
                case "middle": flag = down ? MOUSEEVENTF_MIDDLEDOWN : MOUSEEVENTF_MIDDLEUP; break;
                case "x1":
                case "mouse4": flag = down ? MOUSEEVENTF_XDOWN : MOUSEEVENTF_XUP; mData = 1; break;
                case "x2":
                case "mouse5": flag = down ? MOUSEEVENTF_XDOWN : MOUSEEVENTF_XUP; mData = 2; break;
                default: flag = down ? MOUSEEVENTF_LEFTDOWN : MOUSEEVENTF_LEFTUP; break;
            }
            INPUT inp = new INPUT
            {
                type = INPUT_MOUSE,
                u = new InputUnion
                {
                    mi = new MOUSEINPUT
                    {
                        dwFlags = flag,
                        mouseData = mData,
                        dwExtraInfo = MAGIC_EXTRA
                    }
                }
            };
            SendInput(1, new INPUT[] { inp }, Marshal.SizeOf(typeof(INPUT)));
        }

        private static void SendMouseWheel(int delta, bool horizontal)
        {
            INPUT inp = new INPUT
            {
                type = INPUT_MOUSE,
                u = new InputUnion
                {
                    mi = new MOUSEINPUT
                    {
                        dwFlags = horizontal ? MOUSEEVENTF_HWHEEL : MOUSEEVENTF_WHEEL,
                        mouseData = unchecked((uint)delta),
                        dwExtraInfo = MAGIC_EXTRA
                    }
                }
            };
            SendInput(1, new INPUT[] { inp }, Marshal.SizeOf(typeof(INPUT)));
        }

        private static bool IsExtendedVk(ushort vk)
        {
            return vk == VK_LEFT || vk == VK_RIGHT || vk == VK_UP || vk == VK_DOWN ||
                   vk == VK_INSERT || vk == VK_DELETE || vk == VK_HOME || vk == VK_END ||
                   vk == VK_PRIOR || vk == VK_NEXT || vk == VK_LWIN || vk == VK_RWIN ||
                   vk == VK_RMENU || vk == VK_RCONTROL || vk == VK_SNAPSHOT ||
                   vk == VK_MEDIA_NEXT_TRACK || vk == VK_MEDIA_PREV_TRACK ||
                   vk == VK_MEDIA_PLAY_PAUSE || vk == VK_VOLUME_MUTE ||
                   vk == VK_VOLUME_UP || vk == VK_VOLUME_DOWN;
        }

        // ─── Explorer Drag Selection & UIA Text Selection Helpers ──────────────────

        private static void ReleaseCom(object o)
        {
            try { if (o != null && Marshal.IsComObject(o)) Marshal.FinalReleaseComObject(o); } catch { }
        }

        private static List<string> TryGetExplorerSelectedFiles(IntPtr fgHwnd)
        {
            var results = new List<string>();
            object shell = null;
            object windows = null;
            try
            {
                string clsName = "";
                if (fgHwnd != IntPtr.Zero)
                {
                    var sbCls = new StringBuilder(128);
                    if (GetClassName(fgHwnd, sbCls, sbCls.Capacity) > 0)
                    {
                        clsName = sbCls.ToString();
                    }
                }

                Type shellType = Type.GetTypeFromProgID("Shell.Application");
                if (shellType == null) return results;
                shell = Activator.CreateInstance(shellType);
                if (shell == null) return results;

                windows = shellType.InvokeMember("Windows", System.Reflection.BindingFlags.InvokeMethod, null, shell, null);
                if (windows == null) return results;

                // Desktop drag check (Progman / WorkerW)
                if (clsName == "Progman" || clsName == "WorkerW")
                {
                    try
                    {
                        object pvarLoc = 0; // CSIDL_DESKTOP
                        object pvarLocRoot = Type.Missing;
                        int phwnd = 0;
                        object[] findArgs = new object[] { pvarLoc, pvarLocRoot, 1 /* SWC_DESKTOP */, phwnd, 8 /* SWFO_NEEDDISPATCH */ };
                        object desktopWin = windows.GetType().InvokeMember("FindWindowSW", System.Reflection.BindingFlags.InvokeMethod, null, windows, findArgs);
                        try { ExtractSelectedPathsFromExplorerWindow(desktopWin, results); }
                        finally { ReleaseCom(desktopWin); }
                        if (results.Count > 0) return results;
                    }
                    catch { }
                }

                int count = Convert.ToInt32(windows.GetType().InvokeMember("Count", System.Reflection.BindingFlags.GetProperty, null, windows, null));
                long targetHwndVal = fgHwnd.ToInt64();

                // Pass 1: exact foreground Explorer window match with non-empty selection
                for (int i = 0; i < count; i++)
                {
                    object win = null;
                    try
                    {
                        win = windows.GetType().InvokeMember("Item", System.Reflection.BindingFlags.InvokeMethod, null, windows, new object[] { i });
                        if (win == null) continue;
                        long winHwnd = Convert.ToInt64(win.GetType().InvokeMember("HWND", System.Reflection.BindingFlags.GetProperty, null, win, null));
                        if (targetHwndVal != 0 && winHwnd != targetHwndVal) continue;
                        ExtractSelectedPathsFromExplorerWindow(win, results);
                        if (results.Count > 0) return results;
                    }
                    catch { }
                    finally { ReleaseCom(win); }
                }
            }
            catch { }
            finally
            {
                ReleaseCom(windows);
                ReleaseCom(shell);
            }
            return results;
        }

        private static void ExtractSelectedPathsFromExplorerWindow(object win, List<string> results)
        {
            if (win == null) return;
            object doc = null;
            object selItems = null;
            try
            {
                doc = win.GetType().InvokeMember("Document", System.Reflection.BindingFlags.GetProperty, null, win, null);
                if (doc == null) return;
                selItems = doc.GetType().InvokeMember("SelectedItems", System.Reflection.BindingFlags.InvokeMethod, null, doc, null);
                if (selItems == null) return;
                int selCount = Convert.ToInt32(selItems.GetType().InvokeMember("Count", System.Reflection.BindingFlags.GetProperty, null, selItems, null));
                for (int j = 0; j < selCount && results.Count < 24; j++)
                {
                    object item = null;
                    try
                    {
                        item = selItems.GetType().InvokeMember("Item", System.Reflection.BindingFlags.InvokeMethod, null, selItems, new object[] { j });
                        if (item == null) continue;
                        string p = Convert.ToString(item.GetType().InvokeMember("Path", System.Reflection.BindingFlags.GetProperty, null, item, null));
                        if (!string.IsNullOrEmpty(p) && (File.Exists(p) || Directory.Exists(p)) && !results.Contains(p))
                        {
                            results.Add(p);
                        }
                    }
                    finally { ReleaseCom(item); }
                }
            }
            finally
            {
                ReleaseCom(selItems);
                ReleaseCom(doc);
            }
        }

        // ─── SMTC Now Playing & Media Control ──────────────────────────────────────

        private static volatile string _pinnedMediaSourceApp = "";
        private static volatile bool _wasPlayingBeforeSkip = false;
        private static Stopwatch _lastMediaSkipSw = new Stopwatch();
        private static int _mediaFollowSeq = 0;
        private static readonly object _thumbCacheLock = new object();
        private static string _cachedThumbKey = "";
        private static string _cachedThumbDataUrl = "";

#if ENABLE_SMTC
        private static bool IsPreferredMusicPlayerApp(string appId)
        {
            if (string.IsNullOrEmpty(appId)) return false;
            string low = appId.ToLowerInvariant();
            return low.Contains("msedgewebview2") ||
                   low.Contains("kaona") ||
                   low.Contains("spotify") ||
                   low.Contains("musicbee") ||
                   low.Contains("foobar") ||
                   low.Contains("applemusic") ||
                   low.Contains("itunes") ||
                   low.Contains("vlc") ||
                   low.Contains("tidal") ||
                   low.Contains("deezer") ||
                   low.Contains("qobuz");
        }

        private static GlobalSystemMediaTransportControlsSession SelectBestSmtcSession(
            GlobalSystemMediaTransportControlsSessionManager mgr
        )
        {
            if (mgr == null) return null;
            IReadOnlyList<GlobalSystemMediaTransportControlsSession> sessions = null;
            try { sessions = mgr.GetSessions(); } catch { }

            if (sessions != null && sessions.Count > 0)
            {
                // 1. Any session actively Playing right now wins and updates our pinned source!
                //    If multiple are Playing, prefer the already-pinned one or dedicated music player.
                GlobalSystemMediaTransportControlsSession playingMatch = null;
                foreach (var s in sessions)
                {
                    try
                    {
                        var pb = s.GetPlaybackInfo();
                        if (pb != null && pb.PlaybackStatus == GlobalSystemMediaTransportControlsSessionPlaybackStatus.Playing)
                        {
                            string src = s.SourceAppUserModelId ?? "";
                            if (!string.IsNullOrEmpty(_pinnedMediaSourceApp) &&
                                string.Equals(src, _pinnedMediaSourceApp, StringComparison.OrdinalIgnoreCase))
                            {
                                return s;
                            }
                            if (playingMatch == null || IsPreferredMusicPlayerApp(src))
                            {
                                playingMatch = s;
                            }
                        }
                    }
                    catch { }
                }
                if (playingMatch != null)
                {
                    _pinnedMediaSourceApp = playingMatch.SourceAppUserModelId ?? "";
                    return playingMatch;
                }

                // 2. No session is Playing right now (e.g. async track transition after SkipNext, or user paused).
                //    Stick to _pinnedMediaSourceApp so an idle browser tab never hijacks Kaona Music!
                if (!string.IsNullOrEmpty(_pinnedMediaSourceApp))
                {
                    GlobalSystemMediaTransportControlsSession pinnedFallback = null;
                    foreach (var s in sessions)
                    {
                        try
                        {
                            string src = s.SourceAppUserModelId ?? "";
                            if (string.Equals(src, _pinnedMediaSourceApp, StringComparison.OrdinalIgnoreCase))
                            {
                                var pb = s.GetPlaybackInfo();
                                if (pb != null && pb.Controls != null && pb.Controls.IsNextEnabled)
                                {
                                    return s;
                                }
                                if (pinnedFallback == null) pinnedFallback = s;
                            }
                        }
                        catch { }
                    }
                    if (pinnedFallback != null) return pinnedFallback;
                }

                // 3. Cold start with all sessions paused: prefer dedicated music player / session with Next enabled
                GlobalSystemMediaTransportControlsSession bestPaused = null;
                int bestScore = -1;
                foreach (var s in sessions)
                {
                    try
                    {
                        int score = 0;
                        string src = s.SourceAppUserModelId ?? "";
                        if (IsPreferredMusicPlayerApp(src)) score += 10;
                        var pb = s.GetPlaybackInfo();
                        if (pb != null && pb.Controls != null)
                        {
                            if (pb.Controls.IsNextEnabled) score += 5;
                            if (pb.Controls.IsPlayEnabled || pb.Controls.IsPauseEnabled) score += 2;
                        }
                        if (score > bestScore)
                        {
                            bestScore = score;
                            bestPaused = s;
                        }
                    }
                    catch { }
                }
                if (bestPaused != null)
                {
                    _pinnedMediaSourceApp = bestPaused.SourceAppUserModelId ?? "";
                    return bestPaused;
                }
            }

            try { return mgr.GetCurrentSession(); } catch { return null; }
        }
#endif

        private static Dictionary<string, object> QueryNowPlaying()
        {
            var res = new Dictionary<string, object>
            {
                { "hasSession", false },
                { "title", "" },
                { "artist", "" },
                { "isPlaying", false },
                { "sourceApp", "" },
                { "thumbnailDataUrl", "" }
            };
#if ENABLE_SMTC
            try
            {
                var mgrOp = GlobalSystemMediaTransportControlsSessionManager.RequestAsync();
                var mgr = WaitWinRtOperation(mgrOp, 600);
                if (mgr != null)
                {
                    var session = SelectBestSmtcSession(mgr);
                    if (session != null)
                    {
                        string sourceApp = session.SourceAppUserModelId ?? "";
                        res["hasSession"] = true;
                        res["sourceApp"] = sourceApp;
                        var pbInfo = session.GetPlaybackInfo();
                        if (pbInfo != null)
                        {
                            res["isPlaying"] = pbInfo.PlaybackStatus == GlobalSystemMediaTransportControlsSessionPlaybackStatus.Playing;
                        }
                        var propOp = session.TryGetMediaPropertiesAsync();
                        var props = WaitWinRtOperation(propOp, 600);
                        if (props != null)
                        {
                            string title = props.Title ?? "";
                            string artist = props.Artist ?? "";
                            res["title"] = title;
                            res["artist"] = artist;
#if ENABLE_SMTC_THUMB
                            if (props.Thumbnail != null && !string.IsNullOrEmpty(title))
                            {
                                string thumbKey = sourceApp + "|" + title + "|" + artist;
                                string thumbUrl = "";
                                lock (_thumbCacheLock)
                                {
                                    if (thumbKey == _cachedThumbKey && !string.IsNullOrEmpty(_cachedThumbDataUrl))
                                    {
                                        thumbUrl = _cachedThumbDataUrl;
                                    }
                                }
                                if (string.IsNullOrEmpty(thumbUrl))
                                {
                                    try
                                    {
                                        var stream = WaitWinRtOperation(props.Thumbnail.OpenReadAsync(), 500);
                                        if (stream != null)
                                        {
                                            using (stream)
                                            {
                                                if (stream.Size > 0 && stream.Size <= 2 * 1024 * 1024)
                                                {
                                                    uint len = (uint)stream.Size;
                                                    string mime = !string.IsNullOrEmpty(stream.ContentType) ? stream.ContentType : "image/jpeg";
                                                    using (var reader = new Windows.Storage.Streams.DataReader(stream))
                                                    {
                                                        uint loaded = WaitWinRtOperation<uint>(reader.LoadAsync(len), 500);
                                                        if (loaded > 0)
                                                        {
                                                            byte[] bytes = new byte[loaded];
                                                            reader.ReadBytes(bytes);
                                                            thumbUrl = "data:" + mime + ";base64," + Convert.ToBase64String(bytes);
                                                            lock (_thumbCacheLock)
                                                            {
                                                                _cachedThumbKey = thumbKey;
                                                                _cachedThumbDataUrl = thumbUrl;
                                                            }
                                                        }
                                                    }
                                                }
                                            }
                                        }
                                    }
                                    catch { }
                                }
                                res["thumbnailDataUrl"] = thumbUrl;
                            }
#endif
                        }
                        return res;
                    }
                }
            }
            catch
            {
            }
#endif
            return res;
        }

        private static void TriggerMediaActionAndFollow(string action)
        {
            int mySeq = Interlocked.Increment(ref _mediaFollowSeq);
#if ENABLE_SMTC
            try
            {
                var mgr = WaitWinRtOperation(GlobalSystemMediaTransportControlsSessionManager.RequestAsync(), 600);
                var session = SelectBestSmtcSession(mgr);
                if (session != null)
                {
                    var pbBefore = session.GetPlaybackInfo();
                    bool currentlyPlaying = pbBefore != null &&
                        pbBefore.PlaybackStatus == GlobalSystemMediaTransportControlsSessionPlaybackStatus.Playing;
                    bool recentlySkipping = _lastMediaSkipSw != null &&
                        _lastMediaSkipSw.IsRunning &&
                        _lastMediaSkipSw.ElapsedMilliseconds < 6500 &&
                        _wasPlayingBeforeSkip;
                    bool shouldContinuePlaying = currentlyPlaying || recentlySkipping;

                    if (!string.IsNullOrEmpty(session.SourceAppUserModelId))
                    {
                        _pinnedMediaSourceApp = session.SourceAppUserModelId;
                    }

                    string prevTitle = "";
                    try
                    {
                        var pBefore = WaitWinRtOperation(session.TryGetMediaPropertiesAsync(), 350);
                        if (pBefore != null) prevTitle = pBefore.Title ?? "";
                    }
                    catch { }

                    if (action == "play_pause")
                    {
                        _wasPlayingBeforeSkip = false;
                        bool cmdOk = WaitWinRtOperation(session.TryTogglePlayPauseAsync(), 750);
                        if (!cmdOk)
                        {
                            cmdOk = currentlyPlaying
                                ? WaitWinRtOperation(session.TryPauseAsync(), 550)
                                : WaitWinRtOperation(session.TryPlayAsync(), 550);
                        }
                        Thread.Sleep(150);
                        bool stateChanged = false;
                        try
                        {
                            var pbCheck = session.GetPlaybackInfo();
                            bool nowPlaying = pbCheck != null &&
                                pbCheck.PlaybackStatus == GlobalSystemMediaTransportControlsSessionPlaybackStatus.Playing;
                            stateChanged = (nowPlaying != currentlyPlaying);
                        }
                        catch { }
                        if (!stateChanged)
                        {
                            // Dormant tray media players (e.g. minimized Spotify.exe) may ignore SMTC async commands
                            // until woken by a hardware media key event.
                            SendKeyVkRaw(VK_MEDIA_PLAY_PAUSE, false);
                            Thread.Sleep(15);
                            SendKeyVkRaw(VK_MEDIA_PLAY_PAUSE, true);
                        }
                    }
                    else if (action == "next")
                    {
                        _wasPlayingBeforeSkip = shouldContinuePlaying;
                        _lastMediaSkipSw = Stopwatch.StartNew();
                        bool skipOk = WaitWinRtOperation(session.TrySkipNextAsync(), 900);
                        if (!skipOk)
                        {
                            SendKeyVkRaw(VK_MEDIA_NEXT_TRACK, false);
                            Thread.Sleep(15);
                            SendKeyVkRaw(VK_MEDIA_NEXT_TRACK, true);
                        }
                    }
                    else if (action == "prev")
                    {
                        _wasPlayingBeforeSkip = shouldContinuePlaying;
                        _lastMediaSkipSw = Stopwatch.StartNew();
                        bool skipOk = WaitWinRtOperation(session.TrySkipPreviousAsync(), 900);
                        if (!skipOk)
                        {
                            SendKeyVkRaw(VK_MEDIA_PREV_TRACK, false);
                            Thread.Sleep(15);
                            SendKeyVkRaw(VK_MEDIA_PREV_TRACK, true);
                        }
                    }

                    int[] delays = (action == "next" || action == "prev")
                        ? new int[] { 150, 280, 380, 520, 750, 950 }
                        : new int[] { 120, 280, 500 };

                    string lastSig = "";
                    int playNudges = 0;

                    for (int i = 0; i < delays.Length; i++)
                    {
                        Thread.Sleep(delays[i]);
                        if (mySeq != _mediaFollowSeq) return;

                        if ((action == "next" || action == "prev") && shouldContinuePlaying && i >= 1 && playNudges < 2)
                        {
                            try
                            {
                                var curSession = SelectBestSmtcSession(mgr);
                                if (curSession != null)
                                {
                                    var pbCur = curSession.GetPlaybackInfo();
                                    if (pbCur != null &&
                                        pbCur.PlaybackStatus != GlobalSystemMediaTransportControlsSessionPlaybackStatus.Playing)
                                    {
                                        playNudges++;
                                        WaitWinRtOperation(curSession.TryPlayAsync(), 550);
                                        Thread.Sleep(90);
                                    }
                                }
                            }
                            catch { }
                        }

                        var media = QueryNowPlaying();
                        string sig = GetStr(media, "sourceApp") + "|" +
                                     GetStr(media, "title") + "|" +
                                     GetStr(media, "artist") + "|" +
                                     GetBool(media, "isPlaying", false) + "|" +
                                     GetStr(media, "thumbnailDataUrl").Length;

                        if (i == 0 || sig != lastSig)
                        {
                            lastSig = sig;
                            media["ev"] = "media_state";
                            Emit(media);
                        }

                        if (i >= 3 &&
                            GetBool(media, "isPlaying", false) &&
                            (action == "play_pause" || GetStr(media, "title") != prevTitle) &&
                            GetStr(media, "thumbnailDataUrl").Length > 0)
                        {
                            break;
                        }
                    }
                    return;
                }
            }
            catch { }
#endif
            ushort vk = VK_MEDIA_PLAY_PAUSE;
            if (action == "next") vk = VK_MEDIA_NEXT_TRACK;
            else if (action == "prev") vk = VK_MEDIA_PREV_TRACK;
            SendKeyVkRaw(vk, false);
            Thread.Sleep(15);
            SendKeyVkRaw(vk, true);
            Thread.Sleep(150);
            var fallbackMedia = QueryNowPlaying();
            fallbackMedia["ev"] = "media_state";
            Emit(fallbackMedia);
        }

#if ENABLE_SMTC || ENABLE_BLUETOOTH
        internal static T WaitWinRtOperation<T>(Windows.Foundation.IAsyncOperation<T> op, int timeoutMs)
        {
            if (op == null) return default(T);
            Stopwatch sw = Stopwatch.StartNew();
            while (op.Status == Windows.Foundation.AsyncStatus.Started && sw.ElapsedMilliseconds < timeoutMs)
            {
                Thread.Sleep(8);
            }
            try
            {
                if (op.Status == Windows.Foundation.AsyncStatus.Completed)
                {
                    return op.GetResults();
                }
                // Not done in time: ask it to stop, so abandoned operations do not pile up.
                if (op.Status == Windows.Foundation.AsyncStatus.Started) op.Cancel();
                return default(T);
            }
            finally
            {
                try { op.Close(); } catch { }
            }
        }
#endif

    internal static class BluetoothHelper
    {
        public static List<Dictionary<string, object>> ListPairedDevices()
        {
            var list = new List<Dictionary<string, object>>();
#if ENABLE_BLUETOOTH
            try
            {
                string selector = BluetoothDevice.GetDeviceSelectorFromPairingState(true);
                var devices = Program.WaitWinRtOperation(DeviceInformation.FindAllAsync(selector), 2500);
                if (devices != null)
                {
                    foreach (var dev in devices)
                    {
                        if (dev == null || string.IsNullOrEmpty(dev.Name)) continue;
                        bool isConnected = false;
                        string addrHex = "";
                        try
                        {
                            var bt = Program.WaitWinRtOperation(BluetoothDevice.FromIdAsync(dev.Id), 1200);
                            if (bt != null)
                            {
                                isConnected = bt.ConnectionStatus == BluetoothConnectionStatus.Connected;
                                addrHex = bt.BluetoothAddress.ToString("X12");
                            }
                        }
                        catch { }
                        bool isAudio = dev.Name.IndexOf("Bose", StringComparison.OrdinalIgnoreCase) >= 0 ||
                                       dev.Name.IndexOf("AirPods", StringComparison.OrdinalIgnoreCase) >= 0 ||
                                       dev.Name.IndexOf("Headphone", StringComparison.OrdinalIgnoreCase) >= 0 ||
                                       dev.Name.IndexOf("Casque", StringComparison.OrdinalIgnoreCase) >= 0 ||
                                       dev.Name.IndexOf("Speaker", StringComparison.OrdinalIgnoreCase) >= 0 ||
                                       dev.Name.IndexOf("Enceinte", StringComparison.OrdinalIgnoreCase) >= 0 ||
                                       dev.Name.IndexOf("Audio", StringComparison.OrdinalIgnoreCase) >= 0 ||
                                       dev.Name.IndexOf("Shokz", StringComparison.OrdinalIgnoreCase) >= 0;
                        list.Add(new Dictionary<string, object>
                        {
                            { "id", dev.Id },
                            { "name", dev.Name },
                            { "address", addrHex },
                            { "connected", isConnected },
                            { "isAudio", isAudio }
                        });
                    }
                }
            }
            catch { }
#endif
            return list;
        }

        /// <summary>
        /// Connects a paired Bluetooth audio device and, when asked, makes its
        /// stereo output the default one, in a single gesture:
        ///  1. find the paired device (by id, else by name) to learn its exact name;
        ///  2. if no matching audio output is active yet, ask the Bluetooth audio
        ///     driver to reconnect it (KSPROPERTY_ONESHOT_RECONNECT);
        ///  3. wait up to 12 s for the output to become active;
        ///  4. set it as default output (console, multimedia, communications).
        /// status: "connected", "already_connected", "not_found", "no_audio_output", "timeout".
        /// </summary>
        public static bool ConnectDevice(string targetId, string targetName, bool setAsOutput,
            out string connectedName, out string outputName, out string status)
        {
            connectedName = targetName;
            outputName = null;
            status = "not_found";
            try
            {
                string pairedName = null;
#if ENABLE_BLUETOOTH
                try
                {
                    string selector = BluetoothDevice.GetDeviceSelectorFromPairingState(true);
                    var devices = Program.WaitWinRtOperation(DeviceInformation.FindAllAsync(selector), 2500);
                    if (devices != null)
                    {
                        foreach (var dev in devices)
                        {
                            if (dev == null || string.IsNullOrEmpty(dev.Name)) continue;
                            if (!string.IsNullOrEmpty(targetId) && dev.Id == targetId) { pairedName = dev.Name; break; }
                            if (pairedName == null && !string.IsNullOrEmpty(targetName) &&
                                dev.Name.IndexOf(targetName, StringComparison.OrdinalIgnoreCase) >= 0)
                                pairedName = dev.Name;
                        }
                    }
                }
                catch { }
#endif
                if (!string.IsNullOrEmpty(pairedName)) connectedName = pairedName;

                // Audio endpoint names embed the device name, e.g. "Headphones (Bose QC35 II Stereo)".
                var keys = new List<string>();
                if (!string.IsNullOrEmpty(pairedName)) keys.Add(pairedName);
                if (!string.IsNullOrEmpty(targetName) && !keys.Contains(targetName)) keys.Add(targetName);
                if (keys.Count == 0) return false;

                Dictionary<string, object> output = null;
                foreach (var k in keys) { output = CoreAudioHelper.FindActiveOutput(k); if (output != null) break; }

                if (output != null)
                {
                    status = "already_connected";
                }
                else
                {
                    string usedKey = null;
                    foreach (var k in keys)
                    {
                        if (CoreAudioHelper.RequestBluetoothReconnect(k) > 0) { usedKey = k; break; }
                    }
                    if (usedKey == null)
                    {
                        // Device unknown to the audio stack (never connected as audio, or name mismatch).
                        status = string.IsNullOrEmpty(pairedName) ? "not_found" : "no_audio_output";
                        return false;
                    }
                    var deadline = DateTime.UtcNow.AddSeconds(12);
                    while (DateTime.UtcNow < deadline)
                    {
                        Thread.Sleep(400);
                        output = CoreAudioHelper.FindActiveOutput(usedKey);
                        if (output != null) break;
                    }
                    if (output == null) { status = "timeout"; return false; }
                    status = "connected";
                    // The stereo endpoint can appear a moment after the hands-free one.
                    Thread.Sleep(600);
                    output = CoreAudioHelper.FindActiveOutput(usedKey) ?? output;
                }

                outputName = output["name"] as string;
                if (setAsOutput) CoreAudioHelper.SetDefaultDevice(output["id"] as string);
                return true;
            }
            catch
            {
                status = "error";
                return false;
            }
        }
    }

        // ─── Screen Pixel Eyedropper ───────────────────────────────────────────────

        private static Color ReadScreenPixel(int x, int y)
        {
            IntPtr hdc = GetDC(IntPtr.Zero);
            if (hdc == IntPtr.Zero) return Color.Black;
            try
            {
                uint pixel = GetPixel(hdc, x, y);
                if (pixel == 0xFFFFFFFFu) return Color.Black;
                int r = (int)(pixel & 0x000000FFu);
                int g = (int)((pixel & 0x0000FF00u) >> 8);
                int b = (int)((pixel & 0x00FF0000u) >> 16);
                return Color.FromArgb(r, g, b);
            }
            finally
            {
                ReleaseDC(IntPtr.Zero, hdc);
            }
        }

        // ─── Key Name Mapping ──────────────────────────────────────────────────────

        private static int NameToVk(string raw)
        {
            if (string.IsNullOrEmpty(raw)) return 0;
            string k = raw.Trim().ToUpperInvariant();
            switch (k)
            {
                case "CTRL": case "CONTROL": case "LCTRL": case "LEFTCTRL": case "PRIMARY": return VK_LCONTROL;
                case "RCTRL": case "RIGHTCTRL": return VK_RCONTROL;
                case "ALT": case "OPTION": case "LALT": case "LEFTALT": return VK_LMENU;
                case "RALT": case "RIGHTALT": case "ALTGR": return VK_RMENU;
                case "SHIFT": case "MAJ": case "LSHIFT": case "LEFTSHIFT": return VK_LSHIFT;
                case "RSHIFT": case "RIGHTSHIFT": return VK_RSHIFT;
                case "WIN": case "META": case "CMD": case "SUPER": case "LWIN": case "WINDOWS": return VK_LWIN;
                case "RWIN": case "RIGHTWIN": return VK_RWIN;
                case "SPACE": case "ESPACE": return 0x20;
                case "TAB": return VK_TAB;
                case "ENTER": case "RETURN": case "ENTREE": case "ENTRÉE": return VK_RETURN;
                case "ESC": case "ESCAPE": case "ECHAP": case "ÉCHAP": return VK_ESCAPE;
                case "BACKSPACE": case "BACK": return 0x08;
                case "DELETE": case "DEL": case "SUPPR": return VK_DELETE;
                case "INSERT": case "INS": return VK_INSERT;
                case "HOME": case "DEBUT": return VK_HOME;
                case "END": case "FIN": return VK_END;
                case "PAGEUP": case "PGUP": return VK_PRIOR;
                case "PAGEDOWN": case "PGDN": return VK_NEXT;
                case "LEFT": case "ARROWLEFT": case "GAUCHE": return VK_LEFT;
                case "RIGHT": case "ARROWRIGHT": case "DROITE": return VK_RIGHT;
                case "UP": case "ARROWUP": case "HAUT": return VK_UP;
                case "DOWN": case "ARROWDOWN": case "BAS": return VK_DOWN;
                case "PRINTSCREEN": case "PRTSC": return VK_SNAPSHOT;
                case "PAUSE": return VK_PAUSE;
                case "MEDIAPLAYPAUSE": case "PLAYPAUSE": return VK_MEDIA_PLAY_PAUSE;
                case "MEDIANEXT": case "NEXTTRACK": return VK_MEDIA_NEXT_TRACK;
                case "MEDIAPREV": case "PREVTRACK": return VK_MEDIA_PREV_TRACK;
                case "VOLUMEMUTE": case "MUTE": return VK_VOLUME_MUTE;
                case "VOLUMEUP": return VK_VOLUME_UP;
                case "VOLUMEDOWN": return VK_VOLUME_DOWN;
                case "PLUS": case "=": return 0xBB;
                case "MINUS": case "-": return 0xBD;
                case "!": case "§": case "EXCLAMATION": return 0xDF;
                case ":": case "/": case "COLON": return 0xBF;
                case ";": case ".": case "SEMICOLON": return 0xBE;
                case ",": case "?": return 0xBC;
                case "*": case "\\": case "BACKSLASH": return 0xDC;
                case "$": case "]": case "BRACKETRIGHT": return 0xDD;
                case ")": case "[": case "BRACKETLEFT": return 0xDB;
                case "²": case "`": case "BACKQUOTE": case "BACKTICK": return 0xDE;
            }
            if (k.StartsWith("F") && k.Length <= 3)
            {
                int fn;
                if (int.TryParse(k.Substring(1), out fn) && fn >= 1 && fn <= 24)
                {
                    return 0x70 + (fn - 1);
                }
            }
            if (k.Length == 1)
            {
                char ch = k[0];
                if ((ch >= 'A' && ch <= 'Z') || (ch >= '0' && ch <= '9'))
                {
                    return (int)ch;
                }
            }
            return 0;
        }

        private static string VkToName(int vk)
        {
            if (vk >= 0x41 && vk <= 0x5A) return ((char)vk).ToString();
            if (vk >= 0x30 && vk <= 0x39) return ((char)vk).ToString();
            if (vk >= 0x70 && vk <= 0x87) return "F" + (vk - 0x70 + 1).ToString(CultureInfo.InvariantCulture);
            switch (vk)
            {
                case VK_CONTROL: case VK_LCONTROL: case VK_RCONTROL: return "Ctrl";
                case VK_MENU: case VK_LMENU: case VK_RMENU: return "Alt";
                case VK_SHIFT: case VK_LSHIFT: case VK_RSHIFT: return "Shift";
                case VK_LWIN: case VK_RWIN: return "Win";
                case 0x20: return "Space";
                case VK_TAB: return "Tab";
                case VK_RETURN: return "Enter";
                case VK_ESCAPE: return "Escape";
                case 0x08: return "Backspace";
                case VK_DELETE: return "Delete";
                case VK_INSERT: return "Insert";
                case VK_HOME: return "Home";
                case VK_END: return "End";
                case VK_PRIOR: return "PageUp";
                case VK_NEXT: return "PageDown";
                case VK_LEFT: return "Left";
                case VK_RIGHT: return "Right";
                case VK_UP: return "Up";
                case VK_DOWN: return "Down";
                case VK_SNAPSHOT: return "PrintScreen";
                case VK_PAUSE: return "Pause";
                case VK_MEDIA_PLAY_PAUSE: return "MediaPlayPause";
                case VK_MEDIA_NEXT_TRACK: return "MediaNext";
                case VK_MEDIA_PREV_TRACK: return "MediaPrev";
                case VK_VOLUME_MUTE: return "VolumeMute";
                case VK_VOLUME_UP: return "VolumeUp";
                case VK_VOLUME_DOWN: return "VolumeDown";
            }
            return "VK_" + vk.ToString(CultureInfo.InvariantCulture);
        }

        // ─── JSON Helpers ──────────────────────────────────────────────────────────

        private static string GetStr(Dictionary<string, object> d, string key)
        {
            object v;
            return (d != null && d.TryGetValue(key, out v) && v != null) ? Convert.ToString(v, CultureInfo.InvariantCulture) : "";
        }

        private static int GetInt(Dictionary<string, object> d, string key, int defVal)
        {
            object v;
            if (d != null && d.TryGetValue(key, out v) && v != null)
            {
                try { return Convert.ToInt32(v, CultureInfo.InvariantCulture); } catch { }
            }
            return defVal;
        }

        private static long GetLong(Dictionary<string, object> d, string key, long defVal)
        {
            object v;
            if (d != null && d.TryGetValue(key, out v) && v != null)
            {
                try { return Convert.ToInt64(v, CultureInfo.InvariantCulture); } catch { }
            }
            return defVal;
        }

        private static bool GetBool(Dictionary<string, object> d, string key, bool defVal)
        {
            object v;
            if (d != null && d.TryGetValue(key, out v) && v != null)
            {
                try { return Convert.ToBoolean(v, CultureInfo.InvariantCulture); } catch { }
            }
            return defVal;
        }

        private static List<string> GetStringList(Dictionary<string, object> d, string key)
        {
            var list = new List<string>();
            object v;
            if (d != null && d.TryGetValue(key, out v) && v is System.Collections.IEnumerable)
            {
                foreach (object item in (System.Collections.IEnumerable)v)
                {
                    if (item != null) list.Add(item.ToString());
                }
            }
            return list;
        }

        private static void TryEnablePerMonitorDpiV2()
        {
            try
            {
                SetProcessDpiAwarenessContext(new IntPtr(-4)); // DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2
            }
            catch
            {
                try { SetProcessDPIAware(); } catch { }
            }
        }

        // ─── Win32 Constants & P/Invoke ────────────────────────────────────────────

        private const int WH_KEYBOARD_LL = 13;
        private const int WH_MOUSE_LL = 14;

        private const int WM_QUIT = 0x0012;
        private const int WM_KEYDOWN = 0x0100;
        private const int WM_KEYUP = 0x0101;
        private const int WM_SYSKEYDOWN = 0x0104;
        private const int WM_SYSKEYUP = 0x0105;

        private const int WM_MOUSEMOVE = 0x0200;
        private const int WM_LBUTTONDOWN = 0x0201;
        private const int WM_LBUTTONUP = 0x0202;
        private const int WM_RBUTTONDOWN = 0x0204;
        private const int WM_RBUTTONUP = 0x0205;
        private const int WM_MBUTTONDOWN = 0x0207;
        private const int WM_MBUTTONUP = 0x0208;
        private const int WM_MOUSEWHEEL = 0x020A;
        private const int WM_XBUTTONDOWN = 0x020B;
        private const int WM_XBUTTONUP = 0x020C;
        private const int WM_MOUSEHWHEEL = 0x020E;

        private const ushort VK_TAB = 0x09;
        private const ushort VK_RETURN = 0x0D;
        private const ushort VK_SHIFT = 0x10;
        private const ushort VK_CONTROL = 0x11;
        private const ushort VK_MENU = 0x12;
        private const ushort VK_PAUSE = 0x13;
        private const ushort VK_ESCAPE = 0x1B;
        private const ushort VK_PRIOR = 0x21;
        private const ushort VK_NEXT = 0x22;
        private const ushort VK_END = 0x23;
        private const ushort VK_HOME = 0x24;
        private const ushort VK_LEFT = 0x25;
        private const ushort VK_UP = 0x26;
        private const ushort VK_RIGHT = 0x27;
        private const ushort VK_DOWN = 0x28;
        private const ushort VK_SNAPSHOT = 0x2C;
        private const ushort VK_INSERT = 0x2D;
        private const ushort VK_DELETE = 0x2E;
        private const ushort VK_LWIN = 0x5B;
        private const ushort VK_RWIN = 0x5C;
        private const ushort VK_F12 = 0x7B;
        private const ushort VK_LSHIFT = 0xA0;
        private const ushort VK_RSHIFT = 0xA1;
        private const ushort VK_LCONTROL = 0xA2;
        private const ushort VK_RCONTROL = 0xA3;
        private const ushort VK_LMENU = 0xA4;
        private const ushort VK_RMENU = 0xA5;
        private const ushort VK_VOLUME_MUTE = 0xAD;
        private const ushort VK_VOLUME_DOWN = 0xAE;
        private const ushort VK_VOLUME_UP = 0xAF;
        private const ushort VK_MEDIA_NEXT_TRACK = 0xB0;
        private const ushort VK_MEDIA_PREV_TRACK = 0xB1;
        private const ushort VK_MEDIA_PLAY_PAUSE = 0xB3;

        private const uint INPUT_MOUSE = 0;
        private const uint INPUT_KEYBOARD = 1;
        private const uint KEYEVENTF_EXTENDEDKEY = 0x0001;
        private const uint KEYEVENTF_KEYUP = 0x0002;
        private const uint KEYEVENTF_UNICODE = 0x0004;

        private const uint MOUSEEVENTF_LEFTDOWN = 0x0002;
        private const uint MOUSEEVENTF_LEFTUP = 0x0004;
        private const uint MOUSEEVENTF_RIGHTDOWN = 0x0008;
        private const uint MOUSEEVENTF_RIGHTUP = 0x0010;
        private const uint MOUSEEVENTF_MIDDLEDOWN = 0x0020;
        private const uint MOUSEEVENTF_MIDDLEUP = 0x0040;
        private const uint MOUSEEVENTF_XDOWN = 0x0080;
        private const uint MOUSEEVENTF_XUP = 0x0100;
        private const uint MOUSEEVENTF_WHEEL = 0x0800;
        private const uint MOUSEEVENTF_HWHEEL = 0x1000;
        private const uint SPI_GETMOUSESPEED = 0x0070;
        private const uint SPI_SETMOUSESPEED = 0x0071;
        private const uint SPIF_UPDATEINIFILE = 0x01;
        private const uint SPIF_SENDCHANGE = 0x02;

        private const uint PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
        private const uint WM_REHOOK = 0x802A;
        private const int SW_MAXIMIZE = 3;
        private const int SW_MINIMIZE = 6;
        private const int SW_RESTORE = 9;
        private const uint SWP_NOZORDER = 0x0004;
        private const uint SWP_NOACTIVATE = 0x0010;
        private const uint SWP_SHOWWINDOW = 0x0040;
        private const uint MONITOR_DEFAULTTONEAREST = 2;
        private const int DWMWA_EXTENDED_FRAME_BOUNDS = 9;

        [StructLayout(LayoutKind.Sequential)]
        private struct POINT { public int X; public int Y; }

        [StructLayout(LayoutKind.Sequential)]
        private struct RECT { public int Left, Top, Right, Bottom; }

        [StructLayout(LayoutKind.Sequential)]
        private struct MONITORINFO
        {
            public int cbSize;
            public RECT rcMonitor;
            public RECT rcWork;
            public uint dwFlags;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct MSG
        {
            public IntPtr hwnd;
            public uint message;
            public IntPtr wParam;
            public IntPtr lParam;
            public uint time;
            public POINT pt;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct MSLLHOOKSTRUCT
        {
            public POINT pt;
            public uint mouseData;
            public uint flags;
            public uint time;
            public UIntPtr dwExtraInfo;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct KBDLLHOOKSTRUCT
        {
            public uint vkCode;
            public uint scanCode;
            public uint flags;
            public uint time;
            public UIntPtr dwExtraInfo;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct INPUT
        {
            public uint type;
            public InputUnion u;
        }

        [StructLayout(LayoutKind.Explicit)]
        private struct InputUnion
        {
            [FieldOffset(0)] public MOUSEINPUT mi;
            [FieldOffset(0)] public KEYBDINPUT ki;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct MOUSEINPUT
        {
            public int dx;
            public int dy;
            public uint mouseData;
            public uint dwFlags;
            public uint time;
            public UIntPtr dwExtraInfo;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct KEYBDINPUT
        {
            public ushort wVk;
            public ushort wScan;
            public uint dwFlags;
            public uint time;
            public UIntPtr dwExtraInfo;
        }

        private delegate bool MonitorEnumProc(IntPtr hMonitor, IntPtr hdcMonitor, ref RECT lprcMonitor, IntPtr dwData);

        [DllImport("user32.dll")] private static extern bool SetProcessDpiAwarenessContext(IntPtr dpiFlag);
        [DllImport("user32.dll")] private static extern bool SetProcessDPIAware();
        [DllImport("user32.dll", SetLastError = true)] private static extern IntPtr SetWindowsHookEx(int idHook, LowLevelProc lpfn, IntPtr hMod, uint dwThreadId);
        [DllImport("user32.dll", SetLastError = true)] private static extern bool UnhookWindowsHookEx(IntPtr hhk);
        [DllImport("user32.dll")] private static extern IntPtr CallNextHookEx(IntPtr hhk, int nCode, IntPtr wParam, IntPtr lParam);
        [DllImport("user32.dll")] private static extern int GetMessage(out MSG lpMsg, IntPtr hWnd, uint wMsgFilterMin, uint wMsgFilterMax);
        [DllImport("user32.dll")] private static extern bool TranslateMessage(ref MSG lpMsg);
        [DllImport("user32.dll")] private static extern IntPtr DispatchMessage(ref MSG lpMsg);
        [DllImport("user32.dll")] private static extern bool PostThreadMessage(uint idThread, uint Msg, IntPtr wParam, IntPtr lParam);
        [DllImport("kernel32.dll")] private static extern uint GetCurrentThreadId();
        [DllImport("kernel32.dll")] private static extern uint GetCurrentProcessId();
        [DllImport("kernel32.dll")] private static extern IntPtr GetCurrentProcess();
        [DllImport("kernel32.dll")] private static extern bool GetProcessHandleCount(IntPtr hProcess, out uint pdwHandleCount);
        [DllImport("kernel32.dll", CharSet = CharSet.Auto)] private static extern IntPtr GetModuleHandle(string lpModuleName);
        [DllImport("user32.dll")] private static extern bool GetCursorPos(out POINT lpPoint);
        [DllImport("user32.dll")] private static extern bool SetCursorPos(int X, int Y);
        [DllImport("user32.dll")] private static extern short GetAsyncKeyState(int vKey);
        [DllImport("user32.dll", EntryPoint = "SystemParametersInfoW", SetLastError = true)]
        private static extern bool SystemParametersInfoGet(uint uiAction, uint uiParam, ref int pvParam, uint fWinIni);
        [DllImport("user32.dll", EntryPoint = "SystemParametersInfoW", SetLastError = true)]
        private static extern bool SystemParametersInfoSet(uint uiAction, uint uiParam, IntPtr pvParam, uint fWinIni);
        [DllImport("user32.dll")] private static extern uint MapVirtualKey(uint uCode, uint uMapType);
        [DllImport("user32.dll", SetLastError = true)] private static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);
        [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();
        [DllImport("user32.dll")] private static extern bool SetForegroundWindow(IntPtr hWnd);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetClassName(IntPtr hWnd, StringBuilder lpClassName, int nMaxCount);
        [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
        [DllImport("user32.dll")] private static extern IntPtr GetClipboardOwner();
        [DllImport("kernel32.dll", SetLastError = true)] private static extern IntPtr OpenProcess(uint dwDesiredAccess, bool bInheritHandle, uint dwProcessId);
        [DllImport("advapi32.dll", SetLastError = true)] private static extern bool OpenProcessToken(IntPtr ProcessHandle, uint DesiredAccess, out IntPtr TokenHandle);
        [DllImport("advapi32.dll", SetLastError = true)] private static extern bool GetTokenInformation(IntPtr TokenHandle, int TokenInformationClass, out int TokenInformation, int TokenInformationLength, out int ReturnLength);
        [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)] private static extern bool QueryFullProcessImageName(IntPtr hProcess, uint dwFlags, StringBuilder lpExeName, ref int lpdwSize);
        [DllImport("kernel32.dll")] private static extern bool CloseHandle(IntPtr hObject);
        [DllImport("user32.dll")] private static extern bool IsWindow(IntPtr hWnd);
        [DllImport("user32.dll")] private static extern bool IsZoomed(IntPtr hWnd);
        [DllImport("user32.dll")] private static extern bool IsIconic(IntPtr hWnd);
        [DllImport("user32.dll")] private static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
        [DllImport("user32.dll")] private static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);
        [DllImport("user32.dll")] private static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags);
        [DllImport("user32.dll")] private static extern IntPtr MonitorFromWindow(IntPtr hwnd, uint dwFlags);
        [DllImport("user32.dll")] private static extern bool GetMonitorInfo(IntPtr hMonitor, ref MONITORINFO lpmi);
        [DllImport("user32.dll")] private static extern bool EnumDisplayMonitors(IntPtr hdc, IntPtr lprcClip, MonitorEnumProc lpfnEnum, IntPtr dwData);
        [DllImport("dwmapi.dll")] private static extern int DwmGetWindowAttribute(IntPtr hwnd, int dwAttribute, out RECT pvAttribute, int cbAttribute);
        [DllImport("user32.dll")] private static extern IntPtr GetDC(IntPtr hWnd);
        [DllImport("user32.dll")] private static extern int ReleaseDC(IntPtr hWnd, IntPtr hDC);
        [DllImport("gdi32.dll")] private static extern uint GetPixel(IntPtr hdc, int nXPos, int nYPos);
        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Auto)]
        private struct PROCESSENTRY32
        {
            public uint dwSize;
            public uint cntUsage;
            public uint th32ProcessID;
            public IntPtr th32DefaultHeapID;
            public uint th32ModuleID;
            public uint cntThreads;
            public uint th32ParentProcessID;
            public int pcPriClassBase;
            public uint dwFlags;
            [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)]
            public string szExeFile;
        }

        [DllImport("kernel32.dll", SetLastError = true)] private static extern IntPtr CreateToolhelp32Snapshot(uint dwFlags, uint th32ProcessID);
        [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Auto)] private static extern bool Process32First(IntPtr hSnapshot, ref PROCESSENTRY32 lppe);
        [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Auto)] private static extern bool Process32Next(IntPtr hSnapshot, ref PROCESSENTRY32 lppe);
        private delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
        [DllImport("user32.dll")] private static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);
        [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr hWnd);
        [DllImport("user32.dll")] private static extern int GetWindowLong(IntPtr hWnd, int nIndex);
        [DllImport("user32.dll")] private static extern int SetWindowLong(IntPtr hWnd, int nIndex, int dwNewLong);
        [DllImport("user32.dll")] private static extern bool SetLayeredWindowAttributes(IntPtr hwnd, uint crKey, byte bAlpha, uint dwFlags);
        [DllImport("user32.dll")] private static extern bool GetLayeredWindowAttributes(IntPtr hwnd, out uint pcrKey, out byte pbAlpha, out uint pdwFlags);
        [DllImport("user32.dll")] private static extern IntPtr GetWindow(IntPtr hWnd, uint uCmd);
        [DllImport("user32.dll")] private static extern void SwitchToThisWindow(IntPtr hWnd, bool fAltTab);
        [DllImport("dwmapi.dll")] private static extern int DwmGetWindowAttribute(IntPtr hwnd, int dwAttribute, out int pvAttribute, int cbAttribute);
        [DllImport("user32.dll")] private static extern bool LockWorkStation();
        [DllImport("user32.dll")] private static extern uint GetClipboardSequenceNumber();
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern uint RegisterClipboardFormat(string lpszFormat);
        [DllImport("user32.dll")] private static extern bool IsClipboardFormatAvailable(uint format);
        [DllImport("user32.dll", SetLastError = true)] private static extern bool OpenClipboard(IntPtr hWndNewOwner);
        [DllImport("user32.dll", SetLastError = true)] private static extern bool CloseClipboard();
        [DllImport("user32.dll", SetLastError = true)] private static extern IntPtr GetClipboardData(uint uFormat);
        [DllImport("kernel32.dll", SetLastError = true)] private static extern IntPtr GlobalLock(IntPtr hMem);
        [DllImport("kernel32.dll", SetLastError = true)] private static extern bool GlobalUnlock(IntPtr hMem);
        [DllImport("user32.dll", SetLastError = true)] private static extern IntPtr OpenInputDesktop(uint dwFlags, bool fInherit, uint dwDesiredAccess);
        [DllImport("user32.dll", SetLastError = true)] private static extern bool CloseDesktop(IntPtr hDesktop);
        [DllImport("kernel32.dll")] private static extern uint SetThreadExecutionState(uint esFlags);
        [DllImport("kernel32.dll", SetLastError = true)] private static extern uint WaitForSingleObject(IntPtr hHandle, uint dwMilliseconds);

        private static List<Dictionary<string, object>> ListTopLevelAppWindows(int maxCount = 8)
        {
            var result = new List<Dictionary<string, object>>();
            var seenExes = new HashSet<string>();
            uint selfPid = _selfPid;

            EnumWindows((hWnd, lParam) =>
            {
                if (result.Count >= maxCount) return false;
                if (!IsWindowVisible(hWnd)) return true;

                // Skip owned windows & tool windows (WS_EX_TOOLWINDOW = 0x00000080)
                if (GetWindow(hWnd, 4 /* GW_OWNER */) != IntPtr.Zero) return true;
                int exStyle = GetWindowLong(hWnd, -20 /* GWL_EXSTYLE */);
                if ((exStyle & 0x00000080) != 0) return true;

                // Skip UWP / virtual desktop cloaked windows (DWMWA_CLOAKED = 14)
                int cloaked = 0;
                if (DwmGetWindowAttribute(hWnd, 14, out cloaked, sizeof(int)) == 0 && cloaked != 0)
                    return true;

                var sbTitle = new StringBuilder(256);
                if (GetWindowText(hWnd, sbTitle, sbTitle.Capacity) <= 0) return true;
                string title = sbTitle.ToString().Trim();
                if (string.IsNullOrEmpty(title) || title == "Program Manager" || title.StartsWith("Kaona Wheel"))
                    return true;

                uint pid;
                GetWindowThreadProcessId(hWnd, out pid);
                if (pid == 0 || pid == selfPid) return true;

                string exePath = "";
                string exeName = "";
                IntPtr hProc = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid);
                if (hProc != IntPtr.Zero)
                {
                    try
                    {
                        var sbPath = new StringBuilder(1024);
                        int cap = sbPath.Capacity;
                        if (QueryFullProcessImageName(hProc, 0, sbPath, ref cap))
                        {
                            exePath = sbPath.ToString();
                            exeName = Path.GetFileName(exePath);
                        }
                    }
                    finally
                    {
                        CloseHandle(hProc);
                    }
                }

                string exeLow = (exeName ?? "").ToLowerInvariant();
                if (exeLow == "kaona wheel.exe" || exeLow == "textinputhost.exe" || exeLow == "applicationframehost.exe" && title == "Settings")
                {
                    // Allow Settings, skip Kaona Wheel / TextInputHost
                    if (exeLow != "applicationframehost.exe") return true;
                }

                string appLabel = Path.GetFileNameWithoutExtension(exeName ?? "");
                if (string.IsNullOrEmpty(appLabel) || exeLow == "applicationframehost.exe")
                {
                    appLabel = title;
                }
                string dedupKey = exeLow + "|" + title;
                if (seenExes.Contains(dedupKey)) return true;
                seenExes.Add(dedupKey);

                result.Add(new Dictionary<string, object>
                {
                    { "hwnd", hWnd.ToInt64() },
                    { "pid", (int)pid },
                    { "title", title },
                    { "appLabel", appLabel },
                    { "exeName", exeName },
                    { "exePath", exePath }
                });
                return true;
            }, IntPtr.Zero);

            return result;
        }
    }

    // ─── CoreAudio Master Volume & Endpoint Switching COM Interop ──────────────

    internal static class CoreAudioHelper
    {
        [ComImport]
        [Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]
        private class MMDeviceEnumeratorComObject { }

        [ComImport]
        [Guid("870AF99C-171D-4F9E-AF0D-E63DF40C2BC9")]
        private class PolicyConfigClientComObject { }

        [StructLayout(LayoutKind.Sequential)]
        private struct PROPERTYKEY
        {
            public Guid fmtid;
            public uint pid;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct PROPVARIANT
        {
            public ushort vt;
            public ushort wReserved1;
            public ushort wReserved2;
            public ushort wReserved3;
            public IntPtr pwszVal;
            public IntPtr padding;
        }

        [DllImport("ole32.dll")]
        private static extern int PropVariantClear(ref PROPVARIANT pvar);

        [Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface IPropertyStore
        {
            [PreserveSig] int GetCount(out uint cProps);
            [PreserveSig] int GetAt(uint iProp, out PROPERTYKEY pkey);
            [PreserveSig] int GetValue(ref PROPERTYKEY key, out PROPVARIANT pv);
        }

        [Guid("0BD7A1BE-7A1A-44DB-8397-CC5392387B5E"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface IMMDeviceCollection
        {
            [PreserveSig] int GetCount(out uint pcDevices);
            [PreserveSig] int Item(uint nDevice, out IMMDevice ppDevice);
        }

        [Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface IMMDeviceEnumerator
        {
            [PreserveSig]
            int EnumAudioEndpoints(int dataFlow, int dwStateMask, out IMMDeviceCollection ppDevices);
            [PreserveSig]
            int GetDefaultAudioEndpoint(int dataFlow, int role, out IMMDevice ppDevice);
            [PreserveSig]
            int GetDevice([MarshalAs(UnmanagedType.LPWStr)] string pwstrId, out IMMDevice ppDevice);
        }

        [Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface IMMDevice
        {
            [PreserveSig]
            int Activate(ref Guid iid, int dwClsCtx, IntPtr pActivationParams, [MarshalAs(UnmanagedType.IUnknown)] out object ppInterface);
            [PreserveSig]
            int OpenPropertyStore(int stgmAccess, out IPropertyStore ppProperties);
            [PreserveSig]
            int GetId([MarshalAs(UnmanagedType.LPWStr)] out string ppstrId);
            [PreserveSig]
            int GetState(out int pdwState);
        }

        [Guid("F8679F50-850A-41CF-9C72-430F290290C8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface IPolicyConfig
        {
            [PreserveSig] int GetMixFormat([MarshalAs(UnmanagedType.LPWStr)] string pszDeviceName, IntPtr ppFormat);
            [PreserveSig] int GetDeviceFormat([MarshalAs(UnmanagedType.LPWStr)] string pszDeviceName, bool bDefault, IntPtr ppFormat);
            [PreserveSig] int ResetDeviceFormat([MarshalAs(UnmanagedType.LPWStr)] string pszDeviceName);
            [PreserveSig] int SetDeviceFormat([MarshalAs(UnmanagedType.LPWStr)] string pszDeviceName, IntPtr pEndpointFormat, IntPtr MixFormat);
            [PreserveSig] int GetProcessingPeriod([MarshalAs(UnmanagedType.LPWStr)] string pszDeviceName, bool bDefault, IntPtr pmftDefaultPeriod, IntPtr pmftMinimumPeriod);
            [PreserveSig] int SetProcessingPeriod([MarshalAs(UnmanagedType.LPWStr)] string pszDeviceName, IntPtr pmftPeriod);
            [PreserveSig] int GetShareMode([MarshalAs(UnmanagedType.LPWStr)] string pszDeviceName, IntPtr pMode);
            [PreserveSig] int SetShareMode([MarshalAs(UnmanagedType.LPWStr)] string pszDeviceName, IntPtr mode);
            [PreserveSig] int GetPropertyValue([MarshalAs(UnmanagedType.LPWStr)] string pszDeviceName, bool bFxStore, IntPtr key, IntPtr pv);
            [PreserveSig] int SetPropertyValue([MarshalAs(UnmanagedType.LPWStr)] string pszDeviceName, bool bFxStore, IntPtr key, IntPtr pv);
            [PreserveSig] int SetDefaultEndpoint([MarshalAs(UnmanagedType.LPWStr)] string pszDeviceName, int role);
            [PreserveSig] int SetEndpointVisibility([MarshalAs(UnmanagedType.LPWStr)] string pszDeviceName, bool bVisible);
        }

        [Guid("568B9108-44BF-40B4-9006-86AFE5B5A620"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface IPolicyConfigVista
        {
            [PreserveSig] int GetMixFormat([MarshalAs(UnmanagedType.LPWStr)] string pszDeviceName, IntPtr ppFormat);
            [PreserveSig] int GetDeviceFormat([MarshalAs(UnmanagedType.LPWStr)] string pszDeviceName, int bDefault, IntPtr ppFormat);
            [PreserveSig] int SetDeviceFormat([MarshalAs(UnmanagedType.LPWStr)] string pszDeviceName, IntPtr pEndpointFormat, IntPtr MixFormat);
            [PreserveSig] int GetProcessingPeriod([MarshalAs(UnmanagedType.LPWStr)] string pszDeviceName, int bDefault, IntPtr pmftDefaultPeriod, IntPtr pmftMinimumPeriod);
            [PreserveSig] int SetProcessingPeriod([MarshalAs(UnmanagedType.LPWStr)] string pszDeviceName, IntPtr pmftPeriod);
            [PreserveSig] int GetShareMode([MarshalAs(UnmanagedType.LPWStr)] string pszDeviceName, IntPtr pMode);
            [PreserveSig] int SetShareMode([MarshalAs(UnmanagedType.LPWStr)] string pszDeviceName, IntPtr mode);
            [PreserveSig] int GetPropertyValue([MarshalAs(UnmanagedType.LPWStr)] string pszDeviceName, IntPtr key, IntPtr pv);
            [PreserveSig] int SetPropertyValue([MarshalAs(UnmanagedType.LPWStr)] string pszDeviceName, IntPtr key, IntPtr pv);
            [PreserveSig] int SetDefaultEndpoint([MarshalAs(UnmanagedType.LPWStr)] string pszDeviceName, int role);
            [PreserveSig] int SetEndpointVisibility([MarshalAs(UnmanagedType.LPWStr)] string pszDeviceName, int bVisible);
        }

        private static string GetFriendlyName(IMMDevice dev)
        {
            if (dev == null) return "Audio Device";
            try
            {
                IPropertyStore store;
                if (dev.OpenPropertyStore(0 /* STGM_READ */, out store) == 0 && store != null)
                {
                    PROPERTYKEY pk = new PROPERTYKEY
                    {
                        fmtid = new Guid("A45C254E-DF1C-4EFD-8020-67D146A850E0"),
                        pid = 14
                    };
                    PROPVARIANT pv;
                    if (store.GetValue(ref pk, out pv) == 0)
                    {
                        try
                        {
                            if (pv.vt == 31 && pv.pwszVal != IntPtr.Zero)
                            {
                                string s = Marshal.PtrToStringUni(pv.pwszVal);
                                if (!string.IsNullOrEmpty(s)) return s;
                            }
                        }
                        finally
                        {
                            PropVariantClear(ref pv);
                        }
                    }
                }
            }
            catch { }
            return "Périphérique Audio";
        }

        public static List<Dictionary<string, object>> ListEndpoints(int dataFlow, int dwStateMask = 1)
        {
            var list = new List<Dictionary<string, object>>();
            try
            {
                var enumerator = (IMMDeviceEnumerator)(new MMDeviceEnumeratorComObject());
                string defaultId = "";
                IMMDevice defDev;
                if (enumerator.GetDefaultAudioEndpoint(dataFlow, 1 /* eMultimedia */, out defDev) == 0 && defDev != null)
                {
                    defDev.GetId(out defaultId);
                }
                else if (enumerator.GetDefaultAudioEndpoint(dataFlow, 0 /* eConsole */, out defDev) == 0 && defDev != null)
                {
                    defDev.GetId(out defaultId);
                }

                IMMDeviceCollection coll;
                if (enumerator.EnumAudioEndpoints(dataFlow, dwStateMask, out coll) == 0 && coll != null)
                {
                    uint count;
                    if (coll.GetCount(out count) == 0)
                    {
                        for (uint i = 0; i < count; i++)
                        {
                            IMMDevice item;
                            if (coll.Item(i, out item) == 0 && item != null)
                            {
                                string id;
                                item.GetId(out id);
                                string name = GetFriendlyName(item);
                                list.Add(new Dictionary<string, object>
                                {
                                    { "id", id ?? "" },
                                    { "name", name },
                                    { "flow", dataFlow == 1 ? "capture" : "render" },
                                    { "isDefault", !string.IsNullOrEmpty(id) && string.Equals(id, defaultId, StringComparison.OrdinalIgnoreCase) }
                                });
                            }
                        }
                    }
                }
            }
            catch { }
            return list;
        }

        public static bool SetDefaultDevice(string deviceId)
        {
            if (string.IsNullOrEmpty(deviceId)) return false;
            try
            {
                var client = new PolicyConfigClientComObject();
                var pc = client as IPolicyConfig;
                if (pc != null)
                {
                    pc.SetDefaultEndpoint(deviceId, 0); // eConsole
                    pc.SetDefaultEndpoint(deviceId, 1); // eMultimedia
                    pc.SetDefaultEndpoint(deviceId, 2); // eCommunications
                    return true;
                }
                var pcv = client as IPolicyConfigVista;
                if (pcv != null)
                {
                    pcv.SetDefaultEndpoint(deviceId, 0);
                    pcv.SetDefaultEndpoint(deviceId, 1);
                    pcv.SetDefaultEndpoint(deviceId, 2);
                    return true;
                }
            }
            catch { }
            return false;
        }

        // ─── Bluetooth audio reconnect (KSPROPSETID_BtAudio one-shot) ─────────
        // A paired but disconnected Bluetooth headset keeps its audio endpoints
        // (state "unplugged"). Asking the Bluetooth audio driver behind such an
        // endpoint for KSPROPERTY_ONESHOT_RECONNECT makes Windows connect the
        // headset, exactly like clicking "Connect" in the Bluetooth panel.

        [Guid("2A07407E-6497-4A18-9787-32F79BD0D98F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface IDeviceTopology
        {
            [PreserveSig] int GetConnectorCount(out uint pCount);
            [PreserveSig] int GetConnector(uint nIndex, out IConnector ppConnector);
        }

        [Guid("9C2C4058-23F5-41DE-877A-DF3AF236A09E"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface IConnector
        {
            [PreserveSig] int GetConnectorType(out int pType);
            [PreserveSig] int GetDataFlow(out int pFlow);
            [PreserveSig] int ConnectTo(IntPtr pConnectTo);
            [PreserveSig] int Disconnect();
            [PreserveSig] int IsConnected(out int pbConnected);
            [PreserveSig] int GetConnectedTo(out IntPtr ppConTo);
            [PreserveSig] int GetConnectorIdConnectedTo([MarshalAs(UnmanagedType.LPWStr)] out string ppwstrConnectorId);
            [PreserveSig] int GetDeviceIdConnectedTo([MarshalAs(UnmanagedType.LPWStr)] out string ppwstrDeviceId);
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct KSPROPERTY
        {
            public Guid Set;
            public uint Id;
            public uint Flags;
        }

        [Guid("28F54685-06FD-11D2-B27A-00A0C9223196"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface IKsControl
        {
            [PreserveSig] int KsProperty(ref KSPROPERTY Property, uint PropertyLength, IntPtr PropertyData, uint DataLength, out uint BytesReturned);
        }

        private static readonly Guid KSPROPSETID_BtAudio = new Guid("7FA06C40-B8F6-4C7E-8556-E8C33A12E54D");
        private const uint KSPROPERTY_ONESHOT_RECONNECT = 0;
        private const uint KSPROPERTY_TYPE_GET = 1;
        private const int DEVICE_STATE_ACTIVE = 1;
        private const int DEVICE_STATEMASK_ALL = 0xF;

        /// <summary>Render endpoints (any state) whose name contains nameKey, best stereo match first.</summary>
        private static List<KeyValuePair<IMMDevice, string>> FindRenderEndpoints(IMMDeviceEnumerator enumerator, string nameKey, int stateMask)
        {
            var found = new List<KeyValuePair<IMMDevice, string>>();
            if (string.IsNullOrEmpty(nameKey)) return found;
            IMMDeviceCollection coll;
            if (enumerator.EnumAudioEndpoints(0 /* eRender */, stateMask, out coll) != 0 || coll == null) return found;
            uint count;
            if (coll.GetCount(out count) != 0) return found;
            for (uint i = 0; i < count; i++)
            {
                IMMDevice item;
                if (coll.Item(i, out item) != 0 || item == null) continue;
                string name = GetFriendlyName(item);
                if (NormalizeName(name).IndexOf(NormalizeName(nameKey), StringComparison.OrdinalIgnoreCase) >= 0)
                    found.Add(new KeyValuePair<IMMDevice, string>(item, name));
            }
            found.Sort((a, b) => OutputScore(b.Value).CompareTo(OutputScore(a.Value)));
            return found;
        }

        /// <summary>Bluetooth and audio names may use different apostrophes ("Lucas's" / "Lucas’s").</summary>
        private static string NormalizeName(string s)
        {
            return (s ?? "").Replace('’', '\'').Replace('‘', '\'').Replace(' ', ' ').Trim();
        }

        /// <summary>Prefers the stereo (A2DP) endpoint over the hands-free (HFP) one.</summary>
        private static int OutputScore(string name)
        {
            string n = (name ?? "").ToLowerInvariant();
            int score = 0;
            if (n.Contains("stereo") || n.Contains("stéréo")) score += 2;
            if (n.Contains("hands-free") || n.Contains("hands free") || n.Contains("handsfree") ||
                n.Contains("mains libres") || n.Contains("mains-libres") || n.Contains("ag audio")) score -= 3;
            return score;
        }

        /// <summary>Asks the Bluetooth audio driver of every matching endpoint to reconnect. Returns how many accepted.</summary>
        public static int RequestBluetoothReconnect(string nameKey)
        {
            int accepted = 0;
            try
            {
                var enumerator = (IMMDeviceEnumerator)(new MMDeviceEnumeratorComObject());
                Guid iidTopology = typeof(IDeviceTopology).GUID;
                Guid iidKs = typeof(IKsControl).GUID;
                var seenFilters = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
                foreach (var ep in FindRenderEndpoints(enumerator, nameKey, DEVICE_STATEMASK_ALL))
                {
                    try
                    {
                        object topoObj;
                        if (ep.Key.Activate(ref iidTopology, 0x17 /* CLSCTX_ALL */, IntPtr.Zero, out topoObj) != 0 || topoObj == null) continue;
                        var topology = (IDeviceTopology)topoObj;
                        IConnector connector;
                        if (topology.GetConnector(0, out connector) != 0 || connector == null) continue;
                        string filterId;
                        if (connector.GetDeviceIdConnectedTo(out filterId) != 0 || string.IsNullOrEmpty(filterId)) continue;
                        if (!seenFilters.Add(filterId)) continue;
                        IMMDevice filterDev;
                        if (enumerator.GetDevice(filterId, out filterDev) != 0 || filterDev == null) continue;
                        object ksObj;
                        if (filterDev.Activate(ref iidKs, 0x17, IntPtr.Zero, out ksObj) != 0 || ksObj == null) continue;
                        var ks = (IKsControl)ksObj;
                        var prop = new KSPROPERTY { Set = KSPROPSETID_BtAudio, Id = KSPROPERTY_ONESHOT_RECONNECT, Flags = KSPROPERTY_TYPE_GET };
                        uint returned;
                        int hr = ks.KsProperty(ref prop, (uint)Marshal.SizeOf(typeof(KSPROPERTY)), IntPtr.Zero, 0, out returned);
                        if (hr >= 0) accepted++;
                    }
                    catch { }
                }
            }
            catch { }
            return accepted;
        }

        /// <summary>Active render endpoint matching nameKey (stereo first), or null.</summary>
        public static Dictionary<string, object> FindActiveOutput(string nameKey)
        {
            try
            {
                var enumerator = (IMMDeviceEnumerator)(new MMDeviceEnumeratorComObject());
                foreach (var ep in FindRenderEndpoints(enumerator, nameKey, DEVICE_STATE_ACTIVE))
                {
                    string id;
                    if (ep.Key.GetId(out id) == 0 && !string.IsNullOrEmpty(id))
                        return new Dictionary<string, object> { { "id", id }, { "name", ep.Value } };
                }
            }
            catch { }
            return null;
        }

        /// <summary>Lists matching render endpoints in every state, without changing anything (diagnostics).</summary>
        public static List<Dictionary<string, object>> DescribeBluetoothOutputs(string nameKey)
        {
            var list = new List<Dictionary<string, object>>();
            try
            {
                var enumerator = (IMMDeviceEnumerator)(new MMDeviceEnumeratorComObject());
                Guid iidTopology = typeof(IDeviceTopology).GUID;
                Guid iidKs = typeof(IKsControl).GUID;
                foreach (var ep in FindRenderEndpoints(enumerator, nameKey, DEVICE_STATEMASK_ALL))
                {
                    int state;
                    ep.Key.GetState(out state);
                    bool ksReachable = false;
                    try
                    {
                        object topoObj;
                        IConnector connector;
                        string filterId;
                        IMMDevice filterDev;
                        object ksObj;
                        ksReachable =
                            ep.Key.Activate(ref iidTopology, 0x17, IntPtr.Zero, out topoObj) == 0 && topoObj != null &&
                            ((IDeviceTopology)topoObj).GetConnector(0, out connector) == 0 && connector != null &&
                            connector.GetDeviceIdConnectedTo(out filterId) == 0 && !string.IsNullOrEmpty(filterId) &&
                            enumerator.GetDevice(filterId, out filterDev) == 0 && filterDev != null &&
                            filterDev.Activate(ref iidKs, 0x17, IntPtr.Zero, out ksObj) == 0 && ksObj is IKsControl;
                    }
                    catch { }
                    list.Add(new Dictionary<string, object>
                    {
                        { "name", ep.Value },
                        { "state", state },
                        { "score", OutputScore(ep.Value) },
                        { "ksReachable", ksReachable }
                    });
                }
            }
            catch { }
            return list;
        }

        public static Dictionary<string, object> CycleDefaultDevice(int dataFlow)
        {
            var items = ListEndpoints(dataFlow);
            if (items.Count == 0) return new Dictionary<string, object> { { "ok", false } };
            int curIdx = 0;
            for (int i = 0; i < items.Count; i++)
            {
                object isDef;
                if (items[i].TryGetValue("isDefault", out isDef) && isDef is bool && (bool)isDef)
                {
                    curIdx = i;
                    break;
                }
            }
            int nextIdx = (curIdx + 1) % items.Count;
            string nextId = Convert.ToString(items[nextIdx]["id"]);
            string nextName = Convert.ToString(items[nextIdx]["name"]);
            bool ok = SetDefaultDevice(nextId);
            return new Dictionary<string, object>
            {
                { "ok", ok },
                { "id", nextId },
                { "name", nextName },
                { "flow", dataFlow == 1 ? "capture" : "render" }
            };
        }

        [Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface IAudioEndpointVolume
        {
            int RegisterControlChangeNotify(IntPtr pNotify);
            int UnregisterControlChangeNotify(IntPtr pNotify);
            int GetChannelCount(out int pnChannelCount);
            int SetMasterVolumeLevel(float fLevelDB, ref Guid pguidEventContext);
            [PreserveSig] int SetMasterVolumeLevelScalar(float fLevel, ref Guid pguidEventContext);
            int GetMasterVolumeLevel(out float pfLevelDB);
            [PreserveSig] int GetMasterVolumeLevelScalar(out float pfLevel);
            int SetChannelVolumeLevel(uint nChannel, float fLevelDB, ref Guid pguidEventContext);
            int SetChannelVolumeLevelScalar(uint nChannel, float fLevel, ref Guid pguidEventContext);
            int GetChannelVolumeLevel(uint nChannel, out float pfLevelDB);
            int GetChannelVolumeLevelScalar(uint nChannel, out float pfLevel);
            [PreserveSig] int SetMute([MarshalAs(UnmanagedType.Bool)] bool bMute, ref Guid pguidEventContext);
            [PreserveSig] int GetMute(out bool pbMute);
        }

        private static IAudioEndpointVolume GetEndpointVolume()
        {
            try
            {
                var enumerator = (IMMDeviceEnumerator)(new MMDeviceEnumeratorComObject());
                IMMDevice speakers;
                if (enumerator.GetDefaultAudioEndpoint(0 /* eRender */, 1 /* eMultimedia */, out speakers) != 0 || speakers == null)
                    return null;
                Guid iid = typeof(IAudioEndpointVolume).GUID;
                object o;
                if (speakers.Activate(ref iid, 23 /* CLSCTX_ALL */, IntPtr.Zero, out o) != 0)
                    return null;
                return o as IAudioEndpointVolume;
            }
            catch
            {
                return null;
            }
        }

        public static int GetMasterVolumePercent()
        {
            var ep = GetEndpointVolume();
            if (ep == null) return 50;
            float v;
            if (ep.GetMasterVolumeLevelScalar(out v) == 0)
                return (int)Math.Round(v * 100.0f);
            return 50;
        }

        public static void SetMasterVolumePercent(int pct)
        {
            var ep = GetEndpointVolume();
            if (ep == null) return;
            float scalar = Math.Max(0.0f, Math.Min(1.0f, pct / 100.0f));
            Guid ctx = Guid.Empty;
            ep.SetMasterVolumeLevelScalar(scalar, ref ctx);
        }

        public static bool GetMasterMute()
        {
            var ep = GetEndpointVolume();
            if (ep == null) return false;
            bool m;
            if (ep.GetMute(out m) == 0) return m;
            return false;
        }

        public static void SetMasterMute(bool mute)
        {
            var ep = GetEndpointVolume();
            if (ep == null) return;
            Guid ctx = Guid.Empty;
            ep.SetMute(mute, ref ctx);
        }

        private static IAudioEndpointVolume GetMicEndpointVolume()
        {
            try
            {
                var enumerator = (IMMDeviceEnumerator)(new MMDeviceEnumeratorComObject());
                IMMDevice mic;
                if (enumerator.GetDefaultAudioEndpoint(1 /* eCapture */, 2 /* eCommunications */, out mic) != 0 || mic == null)
                {
                    if (enumerator.GetDefaultAudioEndpoint(1 /* eCapture */, 0 /* eConsole */, out mic) != 0 || mic == null)
                        return null;
                }
                Guid iid = typeof(IAudioEndpointVolume).GUID;
                object o;
                if (mic.Activate(ref iid, 23 /* CLSCTX_ALL */, IntPtr.Zero, out o) != 0)
                    return null;
                return o as IAudioEndpointVolume;
            }
            catch
            {
                return null;
            }
        }

        public static bool GetMicMute()
        {
            var ep = GetMicEndpointVolume();
            if (ep == null) return false;
            bool m;
            if (ep.GetMute(out m) == 0) return m;
            return false;
        }

        public static void SetMicMute(bool mute)
        {
            Guid ctx = Guid.Empty;
            try
            {
                var enumerator = (IMMDeviceEnumerator)(new MMDeviceEnumeratorComObject());
                for (int role = 0; role <= 2; role++)
                {
                    IMMDevice mic;
                    if (enumerator.GetDefaultAudioEndpoint(1, role, out mic) == 0 && mic != null)
                    {
                        Guid iid = typeof(IAudioEndpointVolume).GUID;
                        object o;
                        if (mic.Activate(ref iid, 23, IntPtr.Zero, out o) == 0 && o is IAudioEndpointVolume)
                        {
                            ((IAudioEndpointVolume)o).SetMute(mute, ref ctx);
                        }
                    }
                }
            }
            catch { }
        }

        // ─── Per-Application Audio Sessions (Radial EarTrumpet via WASAPI) ─────────

        [Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface IAudioSessionManager2
        {
            [PreserveSig] int GetAudioSessionControl(IntPtr AudioSessionGuid, uint StreamFlags, out IntPtr SessionControl);
            [PreserveSig] int GetSimpleAudioVolume(IntPtr AudioSessionGuid, uint StreamFlags, out ISimpleAudioVolume AudioVolume);
            [PreserveSig] int GetSessionEnumerator(out IAudioSessionEnumerator SessionEnum);
        }

        [Guid("E2F5BB11-0570-40CA-ACDD-3AA01277DEE8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface IAudioSessionEnumerator
        {
            [PreserveSig] int GetCount(out int SessionCount);
            [PreserveSig] int GetSession(int SessionCount, out IAudioSessionControl2 Session);
        }

        [Guid("bfb7ff88-7239-4fc9-8fa2-07c950be9c6d"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface IAudioSessionControl2
        {
            // IAudioSessionControl base methods (exact vtable order!)
            [PreserveSig] int GetState(out int pRetVal);
            [PreserveSig] int GetDisplayName([MarshalAs(UnmanagedType.LPWStr)] out string pRetVal);
            [PreserveSig] int SetDisplayName([MarshalAs(UnmanagedType.LPWStr)] string Value, ref Guid EventContext);
            [PreserveSig] int GetIconPath([MarshalAs(UnmanagedType.LPWStr)] out string pRetVal);
            [PreserveSig] int SetIconPath([MarshalAs(UnmanagedType.LPWStr)] string Value, ref Guid EventContext);
            [PreserveSig] int GetGroupingParam(out Guid pRetVal);
            [PreserveSig] int SetGroupingParam(ref Guid Override, ref Guid EventContext);
            [PreserveSig] int RegisterAudioSessionNotification(IntPtr NewNotifications);
            [PreserveSig] int UnregisterAudioSessionNotification(IntPtr NewNotifications);
            // IAudioSessionControl2 methods
            [PreserveSig] int GetSessionIdentifier([MarshalAs(UnmanagedType.LPWStr)] out string pRetVal);
            [PreserveSig] int GetSessionInstanceIdentifier([MarshalAs(UnmanagedType.LPWStr)] out string pRetVal);
            [PreserveSig] int GetProcessId(out uint pRetVal);
            [PreserveSig] int IsSystemSoundsSession();
            [PreserveSig] int SetDuckingPreference([MarshalAs(UnmanagedType.Bool)] bool optOut);
        }

        [Guid("87CE5498-68D6-44E5-9215-6DA47EF883D8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface ISimpleAudioVolume
        {
            [PreserveSig] int SetMasterVolume(float fLevel, ref Guid EventContext);
            [PreserveSig] int GetMasterVolume(out float pfLevel);
            [PreserveSig] int SetMute([MarshalAs(UnmanagedType.Bool)] bool bMute, ref Guid EventContext);
            [PreserveSig] int GetMute(out bool pbMute);
        }

        public static List<Dictionary<string, object>> ListAudioSessions()
        {
            var results = new List<Dictionary<string, object>>();
            var byExe = new Dictionary<string, Dictionary<string, object>>(StringComparer.OrdinalIgnoreCase);
            try
            {
                var enumerator = (IMMDeviceEnumerator)(new MMDeviceEnumeratorComObject());
                IMMDevice speakers;
                if (enumerator.GetDefaultAudioEndpoint(0 /* eRender */, 1 /* eMultimedia */, out speakers) != 0 || speakers == null)
                    return results;

                Guid iidMgr = typeof(IAudioSessionManager2).GUID;
                object oMgr;
                if (speakers.Activate(ref iidMgr, 23 /* CLSCTX_ALL */, IntPtr.Zero, out oMgr) != 0 || oMgr == null)
                    return results;

                var mgr = (IAudioSessionManager2)oMgr;
                IAudioSessionEnumerator sessEnum;
                if (mgr.GetSessionEnumerator(out sessEnum) != 0 || sessEnum == null)
                    return results;

                int count;
                if (sessEnum.GetCount(out count) != 0) return results;

                for (int i = 0; i < count; i++)
                {
                    IAudioSessionControl2 ctl;
                    if (sessEnum.GetSession(i, out ctl) != 0 || ctl == null) continue;

                    int state;
                    ctl.GetState(out state); // 0=Inactive, 1=Active, 2=Expired
                    if (state == 2) continue;
                    if (ctl.IsSystemSoundsSession() == 0) continue;

                    uint pid;
                    if (ctl.GetProcessId(out pid) != 0 || pid == 0) continue;

                    var volCtl = ctl as ISimpleAudioVolume;
                    if (volCtl == null) continue;

                    float level = 1.0f;
                    bool muted = false;
                    volCtl.GetMasterVolume(out level);
                    volCtl.GetMute(out muted);

                    string exeName = "";
                    string friendly = "";
                    try
                    {
                        using (Process proc = Process.GetProcessById((int)pid))
                        {
                            friendly = proc.ProcessName;
                            exeName = proc.ProcessName + ".exe";
                        }
                    }
                    catch { continue; }

                    string disp;
                    if (ctl.GetDisplayName(out disp) == 0 && !string.IsNullOrEmpty(disp) && !disp.StartsWith("@"))
                    {
                        friendly = disp;
                    }

                    int pct = (int)Math.Round(Math.Max(0f, Math.Min(1f, level)) * 100f);
                    bool isActive = (state == 1);

                    Dictionary<string, object> existing;
                    if (byExe.TryGetValue(exeName, out existing))
                    {
                        // Prefer active audio session metrics when an app (like Brave/Chrome) has multiple sessions
                        bool prevActive = existing.ContainsKey("active") && (bool)existing["active"];
                        if (isActive && !prevActive)
                        {
                            existing["pid"] = (int)pid;
                            existing["volume"] = pct;
                            existing["muted"] = muted;
                            existing["active"] = true;
                        }
                    }
                    else
                    {
                        var entry = new Dictionary<string, object>
                        {
                            { "pid", (int)pid },
                            { "exeName", exeName },
                            { "name", friendly },
                            { "volume", pct },
                            { "muted", muted },
                            { "active", isActive }
                        };
                        byExe[exeName] = entry;
                        results.Add(entry);
                    }
                }

                results.Sort((a, b) =>
                {
                    bool aa = (bool)a["active"];
                    bool ba = (bool)b["active"];
                    if (aa != ba) return aa ? -1 : 1;
                    return string.Compare(Convert.ToString(a["name"]), Convert.ToString(b["name"]), StringComparison.OrdinalIgnoreCase);
                });
            }
            catch { }
            return results;
        }

        public static Dictionary<string, object> SetAppVolume(
            int targetPid,
            string targetExeName,
            int? absVolumePct,
            int? deltaPct,
            bool toggleMute,
            bool? explicitMute
        )
        {
            var res = new Dictionary<string, object>
            {
                { "ok", false },
                { "pid", targetPid },
                { "exeName", targetExeName ?? "" },
                { "name", Path.GetFileNameWithoutExtension(targetExeName ?? "") },
                { "volume", 100 },
                { "muted", false }
            };

            if (targetPid <= 0 && string.IsNullOrEmpty(targetExeName)) return res;

            if (string.IsNullOrEmpty(targetExeName) && targetPid > 0)
            {
                try
                {
                    using (Process p = Process.GetProcessById(targetPid))
                    {
                        targetExeName = p.ProcessName + ".exe";
                        res["exeName"] = targetExeName;
                        res["name"] = p.ProcessName;
                    }
                }
                catch { }
            }

            try
            {
                var enumerator = (IMMDeviceEnumerator)(new MMDeviceEnumeratorComObject());
                IMMDevice speakers;
                if (enumerator.GetDefaultAudioEndpoint(0, 1, out speakers) != 0 || speakers == null)
                    return res;

                Guid iidMgr = typeof(IAudioSessionManager2).GUID;
                object oMgr;
                if (speakers.Activate(ref iidMgr, 23, IntPtr.Zero, out oMgr) != 0 || oMgr == null)
                    return res;

                var mgr = (IAudioSessionManager2)oMgr;
                IAudioSessionEnumerator sessEnum;
                if (mgr.GetSessionEnumerator(out sessEnum) != 0 || sessEnum == null)
                    return res;

                int count;
                if (sessEnum.GetCount(out count) != 0) return res;

                Guid ctx = Guid.Empty;
                bool matchedAny = false;
                int finalPct = 100;
                bool finalMute = false;

                for (int i = 0; i < count; i++)
                {
                    IAudioSessionControl2 ctl;
                    if (sessEnum.GetSession(i, out ctl) != 0 || ctl == null) continue;

                    int state;
                    ctl.GetState(out state);
                    if (state == 2) continue;

                    uint sPid;
                    if (ctl.GetProcessId(out sPid) != 0 || sPid == 0) continue;

                    bool isMatch = (targetPid > 0 && (int)sPid == targetPid);
                    if (!isMatch && !string.IsNullOrEmpty(targetExeName))
                    {
                        try
                        {
                            using (Process sp = Process.GetProcessById((int)sPid))
                            {
                                string sExe = sp.ProcessName + ".exe";
                                if (string.Equals(sExe, targetExeName, StringComparison.OrdinalIgnoreCase))
                                    isMatch = true;
                            }
                        }
                        catch { }
                    }

                    if (!isMatch) continue;

                    var volCtl = ctl as ISimpleAudioVolume;
                    if (volCtl == null) continue;

                    float curLevel = 1.0f;
                    bool curMute = false;
                    volCtl.GetMasterVolume(out curLevel);
                    volCtl.GetMute(out curMute);

                    int nextPct = (int)Math.Round(curLevel * 100f);
                    if (absVolumePct.HasValue)
                    {
                        nextPct = Math.Max(0, Math.Min(100, absVolumePct.Value));
                        volCtl.SetMasterVolume(nextPct / 100.0f, ref ctx);
                    }
                    else if (deltaPct.HasValue)
                    {
                        nextPct = Math.Max(0, Math.Min(100, nextPct + deltaPct.Value));
                        volCtl.SetMasterVolume(nextPct / 100.0f, ref ctx);
                    }

                    bool nextMute = curMute;
                    if (toggleMute)
                    {
                        nextMute = !curMute;
                        volCtl.SetMute(nextMute, ref ctx);
                    }
                    else if (explicitMute.HasValue)
                    {
                        nextMute = explicitMute.Value;
                        volCtl.SetMute(nextMute, ref ctx);
                    }
                    else if ((absVolumePct.HasValue || deltaPct.HasValue) && nextPct > 0 && curMute)
                    {
                        nextMute = false;
                        volCtl.SetMute(false, ref ctx);
                    }

                    matchedAny = true;
                    finalPct = nextPct;
                    finalMute = nextMute;
                }

                res["ok"] = matchedAny;
                res["volume"] = finalPct;
                res["muted"] = finalMute;
            }
            catch { }

            return res;
        }
    }

    // ─── Built-in Windows 10/11 winsqlite3.dll Reader (Zero External Deps) ─────

    internal static class WinSqliteHelper
    {
        private const int SQLITE_OK = 0;
        private const int SQLITE_ROW = 100;
        private const int SQLITE_OPEN_READONLY = 0x00000001;

        [DllImport("winsqlite3.dll", EntryPoint = "sqlite3_open_v2", CallingConvention = CallingConvention.Cdecl)]
        private static extern int sqlite3_open_v2(byte[] filenameUtf8, out IntPtr db, int flags, IntPtr zVfs);

        [DllImport("winsqlite3.dll", EntryPoint = "sqlite3_close", CallingConvention = CallingConvention.Cdecl)]
        private static extern int sqlite3_close(IntPtr db);

        [DllImport("winsqlite3.dll", EntryPoint = "sqlite3_prepare_v2", CallingConvention = CallingConvention.Cdecl)]
        private static extern int sqlite3_prepare_v2(IntPtr db, byte[] sqlUtf8, int nByte, out IntPtr stmt, IntPtr pzTail);

        [DllImport("winsqlite3.dll", EntryPoint = "sqlite3_step", CallingConvention = CallingConvention.Cdecl)]
        private static extern int sqlite3_step(IntPtr stmt);

        [DllImport("winsqlite3.dll", EntryPoint = "sqlite3_finalize", CallingConvention = CallingConvention.Cdecl)]
        private static extern int sqlite3_finalize(IntPtr stmt);

        [DllImport("winsqlite3.dll", EntryPoint = "sqlite3_column_count", CallingConvention = CallingConvention.Cdecl)]
        private static extern int sqlite3_column_count(IntPtr stmt);

        [DllImport("winsqlite3.dll", EntryPoint = "sqlite3_column_name", CallingConvention = CallingConvention.Cdecl)]
        private static extern IntPtr sqlite3_column_name(IntPtr stmt, int iCol);

        [DllImport("winsqlite3.dll", EntryPoint = "sqlite3_column_blob", CallingConvention = CallingConvention.Cdecl)]
        private static extern IntPtr sqlite3_column_blob(IntPtr stmt, int iCol);

        [DllImport("winsqlite3.dll", EntryPoint = "sqlite3_column_bytes", CallingConvention = CallingConvention.Cdecl)]
        private static extern int sqlite3_column_bytes(IntPtr stmt, int iCol);

        private static byte[] ToUtf8Z(string s)
        {
            byte[] utf8 = Encoding.UTF8.GetBytes(s ?? "");
            byte[] buf = new byte[utf8.Length + 1];
            Buffer.BlockCopy(utf8, 0, buf, 0, utf8.Length);
            return buf;
        }

        private static string PtrToUtf8(IntPtr ptr)
        {
            if (ptr == IntPtr.Zero) return "";
            int len = 0;
            while (Marshal.ReadByte(ptr, len) != 0) len++;
            if (len == 0) return "";
            byte[] buf = new byte[len];
            Marshal.Copy(ptr, buf, 0, len);
            return Encoding.UTF8.GetString(buf);
        }

        private static readonly object _sqliteCopyLock = new object();

        private static void CopySharedReadOnly(string src, string dst)
        {
            if (!File.Exists(src)) return;
            using (var inStream = new FileStream(
                src,
                FileMode.Open,
                FileAccess.Read,
                FileShare.ReadWrite | FileShare.Delete,
                65536,
                FileOptions.SequentialScan))
            using (var outStream = new FileStream(
                dst,
                FileMode.Create,
                FileAccess.Write,
                FileShare.None,
                65536))
            {
                inStream.CopyTo(outStream);
            }
        }

        public static List<Dictionary<string, object>> QuerySafeCopy(string dbPath, string sql)
        {
            var results = new List<Dictionary<string, object>>();
            if (string.IsNullOrEmpty(dbPath) || !File.Exists(dbPath) || string.IsNullOrEmpty(sql))
                return results;
            // Read-only queries only: a single SELECT statement, nothing else.
            string trimmedSql = sql.Trim();
            if (!trimmedSql.StartsWith("SELECT ", StringComparison.OrdinalIgnoreCase) || trimmedSql.IndexOf(';') >= 0)
                return results;

            lock (_sqliteCopyLock)
            {
                string tempDir = Path.Combine(Path.GetTempPath(), "kw_sql_" + Guid.NewGuid().ToString("N"));
                Directory.CreateDirectory(tempDir);
                string baseName = Path.GetFileName(dbPath);
                string tempDb = Path.Combine(tempDir, baseName);

                try
                {
                    // Strictly open source DB & WAL with FileShare.ReadWrite | FileShare.Delete
                    // and NEVER copy or touch -shm (owned by LogiOptionsPlus / KaonaSpeech)
                    // so we NEVER trigger SQLITE_IOERR / sharing violations in the host process!
                    CopySharedReadOnly(dbPath, tempDb);
                    if (File.Exists(dbPath + "-wal"))
                    {
                        CopySharedReadOnly(dbPath + "-wal", tempDb + "-wal");
                    }

                    IntPtr db = IntPtr.Zero;
                    // Open read-write on our private temp copy so SQLite replays -wal cleanly!
                    if (sqlite3_open_v2(ToUtf8Z(tempDb), out db, 0x00000002 /* READWRITE */, IntPtr.Zero) == SQLITE_OK && db != IntPtr.Zero)
                    {
                        try
                        {
                            IntPtr stmt = IntPtr.Zero;
                            if (sqlite3_prepare_v2(db, ToUtf8Z(sql), -1, out stmt, IntPtr.Zero) == SQLITE_OK && stmt != IntPtr.Zero)
                            {
                                try
                                {
                                    int colCount = sqlite3_column_count(stmt);
                                    while (sqlite3_step(stmt) == SQLITE_ROW)
                                    {
                                        var row = new Dictionary<string, object>();
                                        for (int c = 0; c < colCount; c++)
                                        {
                                            string colName = PtrToUtf8(sqlite3_column_name(stmt, c));
                                            int byteLen = sqlite3_column_bytes(stmt, c);
                                            IntPtr blobPtr = sqlite3_column_blob(stmt, c);
                                            if (blobPtr == IntPtr.Zero || byteLen <= 0)
                                            {
                                                row[colName] = "";
                                            }
                                            else
                                            {
                                                byte[] raw = new byte[byteLen];
                                                Marshal.Copy(blobPtr, raw, 0, byteLen);
                                                row[colName] = Encoding.UTF8.GetString(raw);
                                            }
                                        }
                                        results.Add(row);
                                    }
                                }
                                finally
                                {
                                    sqlite3_finalize(stmt);
                                }
                            }
                        }
                        finally
                        {
                            sqlite3_close(db);
                        }
                    }
                }
                catch
                {
                }
                finally
                {
                    try { Directory.Delete(tempDir, true); } catch { }
                }
                return results;
            }
        }
    }

    // ─── Screen Brightness & SunsetScreen Native Bridge ────────────────────────

    internal static class BrightnessHelper
    {
        private static int _cachedBrightness = 100;
        private static int _preCinemaBrightness = 100;
        private static bool _inCinemaMode = false;
        private static bool _calibrated = false;
        private static readonly object _sync = new object();

        private delegate bool EnumWndProc(IntPtr hWnd, IntPtr lParam);
        [DllImport("user32.dll")] private static extern bool EnumThreadWindows(int dwThreadId, EnumWndProc lpfn, IntPtr lParam);
        [DllImport("user32.dll")] private static extern bool EnumChildWindows(IntPtr hWndParent, EnumWndProc lpfn, IntPtr lParam);
        [DllImport("user32.dll", CharSet = CharSet.Auto)] private static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);
        [DllImport("user32.dll")] private static extern int GetWindowLong(IntPtr hWnd, int nIndex);
        [DllImport("user32.dll")] private static extern IntPtr SendMessage(IntPtr hWnd, int Msg, IntPtr wParam, IntPtr lParam);

        private const int WM_HOTKEY = 0x0312;
        private const int GWL_STYLE = -16;
        private const int WS_VISIBLE = 0x10000000;

        // Default SunsetScreen hotkeys (also synced from %APPDATA%\SunsetScreen_prefs\SunsetScreenPrefs.txt)
        // SunsetScreen.Modifier: None=0, Alt=1, Ctrl=2, Shift=4, Windows=8
        private static int _onOffMod = 1;       // Alt
        private static int _onOffVk = 0xDE;     // Keys.Oem7 ('²')
        private static int _incBrMod = 0;       // None
        private static int _incBrVk = 0x21;     // Keys.PageUp
        private static int _decBrMod = 0;       // None
        private static int _decBrVk = 0x22;     // Keys.PageDown
        private static int _incTempMod = 0;     // None
        private static int _incTempVk = 0x24;   // Keys.Home
        private static int _decTempMod = 0;     // None
        private static int _decTempVk = 0x23;   // Keys.End
        private static int _showHideMod = 2;    // Ctrl
        private static int _showHideVk = 0xBE;  // Keys.OemPeriod
        private static bool _prefsLoaded = false;

        private static void EnsurePrefsLoaded()
        {
            if (_prefsLoaded) return;
            _prefsLoaded = true;
            try
            {
                string prefsPath = Path.Combine(
                    Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData),
                    "SunsetScreen_prefs",
                    "SunsetScreenPrefs.txt"
                );
                if (!File.Exists(prefsPath)) return;
                foreach (string rawLine in File.ReadAllLines(prefsPath))
                {
                    int eq = rawLine.IndexOf('=');
                    if (eq <= 0) continue;
                    string k = rawLine.Substring(0, eq).Trim();
                    string v = rawLine.Substring(eq + 1).Trim();
                    if (k == "hkOnOff") ParseSunsetCombo(v, ref _onOffMod, ref _onOffVk);
                    else if (k == "hkIncreaseBrightness") ParseSunsetCombo(v, ref _incBrMod, ref _incBrVk);
                    else if (k == "hkDecreaseBrightness") ParseSunsetCombo(v, ref _decBrMod, ref _decBrVk);
                    else if (k == "hkIncreaseTemp") ParseSunsetCombo(v, ref _incTempMod, ref _incTempVk);
                    else if (k == "hkDecreaseTemp") ParseSunsetCombo(v, ref _decTempMod, ref _decTempVk);
                    else if (k == "hkShowHide") ParseSunsetCombo(v, ref _showHideMod, ref _showHideVk);
                }
            }
            catch { }
        }

        private static void ParseSunsetCombo(string combo, ref int modOut, ref int vkOut)
        {
            if (string.IsNullOrEmpty(combo)) return;
            int mod = 0;
            int vk = 0;
            foreach (string part in combo.Split('+'))
            {
                string p = part.Trim();
                if (string.Equals(p, "Alt", StringComparison.OrdinalIgnoreCase)) mod |= 1;
                else if (string.Equals(p, "Ctrl", StringComparison.OrdinalIgnoreCase) || string.Equals(p, "Control", StringComparison.OrdinalIgnoreCase)) mod |= 2;
                else if (string.Equals(p, "Shift", StringComparison.OrdinalIgnoreCase)) mod |= 4;
                else if (string.Equals(p, "Win", StringComparison.OrdinalIgnoreCase) || string.Equals(p, "Windows", StringComparison.OrdinalIgnoreCase)) mod |= 8;
                else
                {
                    switch (p.ToLowerInvariant())
                    {
                        case "pageup": case "prior": vk = 0x21; break;
                        case "pagedown": case "next": vk = 0x22; break;
                        case "end": vk = 0x23; break;
                        case "home": vk = 0x24; break;
                        case "oem7": vk = 0xDE; break;
                        case "period": case "oemperiod": vk = 0xBE; break;
                        case "comma": case "oemcomma": vk = 0xBC; break;
                        default:
                            if (p.Length == 1 && char.IsLetterOrDigit(p[0]))
                                vk = (int)char.ToUpperInvariant(p[0]);
                            break;
                    }
                }
            }
            if (vk != 0)
            {
                modOut = mod;
                vkOut = vk;
            }
        }

        private static bool InspectSunsetScreen(
            bool autoLaunchIfMissing,
            out List<IntPtr> topHwnds,
            out IntPtr runningCheckHwnd,
            out bool isRunningChecked,
            out int parsedBrightness
        )
        {
            EnsurePrefsLoaded();
            topHwnds = new List<IntPtr>();
            runningCheckHwnd = IntPtr.Zero;
            isRunningChecked = false;
            parsedBrightness = -1;

            Process[] procs = Process.GetProcessesByName("SunsetScreen");
            if ((procs == null || procs.Length == 0) && autoLaunchIfMissing)
            {
                string[] exePaths = new string[]
                {
                    @"C:\Program Files (x86)\SunsetScreen\SunsetScreen.exe",
                    @"C:\Program Files\SunsetScreen\SunsetScreen.exe"
                };
                foreach (string ep in exePaths)
                {
                    if (File.Exists(ep))
                    {
                        try
                        {
                            Process.Start(new ProcessStartInfo(ep) { UseShellExecute = true });
                            Thread.Sleep(450);
                            procs = Process.GetProcessesByName("SunsetScreen");
                        }
                        catch { }
                        break;
                    }
                }
            }

            if (procs == null || procs.Length == 0) return false;

            var topList = new List<IntPtr>();
            IntPtr foundRunningHwnd = IntPtr.Zero;
            IntPtr foundStatusHwnd = IntPtr.Zero;
            int foundBrightness = -1;

            foreach (Process p in procs)
            {
                try
                {
                    foreach (ProcessThread th in p.Threads)
                    {
                        EnumThreadWindows(th.Id, (hWnd, lParam) =>
                        {
                            if (!topList.Contains(hWnd)) topList.Add(hWnd);
                            EnumChildWindows(hWnd, (ch, lp) =>
                            {
                                var sb = new StringBuilder(128);
                                if (GetWindowText(ch, sb, sb.Capacity) > 0)
                                {
                                    string txt = sb.ToString().Trim();
                                    if (txt == "Running")
                                    {
                                        foundRunningHwnd = ch;
                                    }
                                    else if (txt.StartsWith("Status:", StringComparison.OrdinalIgnoreCase))
                                    {
                                        foundStatusHwnd = ch;
                                    }
                                    else if (txt.StartsWith("Master brightness", StringComparison.OrdinalIgnoreCase))
                                    {
                                        Match m = Regex.Match(txt, @"(\d+)\s*%");
                                        if (m.Success)
                                        {
                                            int val;
                                            if (int.TryParse(m.Groups[1].Value, out val))
                                                foundBrightness = val;
                                        }
                                        else if (foundBrightness < 0)
                                        {
                                            foundBrightness = _cachedBrightness;
                                        }
                                    }
                                }
                                return true;
                            }, IntPtr.Zero);
                            return true;
                        }, IntPtr.Zero);
                    }
                }
                catch { }
            }

            topHwnds = topList;
            runningCheckHwnd = foundStatusHwnd != IntPtr.Zero ? foundStatusHwnd : foundRunningHwnd;
            if (foundStatusHwnd != IntPtr.Zero)
            {
                // In SunsetScreen.Form1.changeRunning(), labelStatus.Visible is set to true iff running.Checked is true!
                isRunningChecked = (GetWindowLong(foundStatusHwnd, GWL_STYLE) & WS_VISIBLE) != 0;
            }
            if (foundBrightness >= 10 && foundBrightness <= 100)
            {
                parsedBrightness = foundBrightness;
                _cachedBrightness = foundBrightness;
            }
            return topList.Count > 0;
        }

        private static void PostSunsetHotkey(List<IntPtr> topHwnds, int mod, int vk)
        {
            IntPtr lParam = new IntPtr(((vk & 0xFFFF) << 16) | (mod & 0xFFFF));
            foreach (IntPtr hWnd in topHwnds)
            {
                SendMessage(hWnd, WM_HOTKEY, IntPtr.Zero, lParam);
            }
        }

        public static bool IsSunsetRunning()
        {
            List<IntPtr> topHwnds;
            IntPtr runningHwnd;
            bool isChecked;
            int br;
            if (InspectSunsetScreen(false, out topHwnds, out runningHwnd, out isChecked, out br))
            {
                return isChecked;
            }
            return false;
        }

        public static int GetBrightnessPercent()
        {
            List<IntPtr> topHwnds;
            IntPtr runningHwnd;
            bool isChecked;
            int br;
            if (InspectSunsetScreen(false, out topHwnds, out runningHwnd, out isChecked, out br))
            {
                if (br >= 10 && br <= 100) return br;
                return _cachedBrightness;
            }
            try
            {
                using (var searcher = new ManagementObjectSearcher("root\\WMI", "SELECT CurrentBrightness FROM WmiMonitorBrightness"))
                using (var results = searcher.Get())
                {
                    foreach (ManagementObject obj in results)
                    {
                        _cachedBrightness = Convert.ToInt32(obj["CurrentBrightness"]);
                        return _cachedBrightness;
                    }
                }
            }
            catch { }
            return _cachedBrightness;
        }

        public static bool SetBrightnessPercent(int pct)
        {
            lock (_sync)
            {
                int target = Math.Max(10, Math.Min(100, (int)Math.Round(pct / 5.0) * 5));
                List<IntPtr> topHwnds;
                IntPtr runningHwnd;
                bool isChecked;
                int curBr;
                if (InspectSunsetScreen(true, out topHwnds, out runningHwnd, out isChecked, out curBr))
                {
                    // Auto-activate SunsetScreen if currently disabled!
                    if (!isChecked)
                    {
                        PostSunsetHotkey(topHwnds, _onOffMod, _onOffVk);
                        Thread.Sleep(20);
                    }
                    if (!_calibrated && curBr < 0)
                    {
                        for (int i = 0; i < 18; i++)
                        {
                            PostSunsetHotkey(topHwnds, _incBrMod, _incBrVk);
                        }
                        _cachedBrightness = 100;
                        _calibrated = true;
                    }
                    int current = curBr >= 10 ? curBr : _cachedBrightness;
                    int diffSteps = (target - current) / 5;
                    int maxSteps = Math.Min(20, Math.Abs(diffSteps));
                    for (int i = 0; i < maxSteps; i++)
                    {
                        if (diffSteps > 0)
                            PostSunsetHotkey(topHwnds, _incBrMod, _incBrVk);
                        else
                            PostSunsetHotkey(topHwnds, _decBrMod, _decBrVk);
                    }
                    _cachedBrightness = target;
                    return true;
                }

                _cachedBrightness = target;
                try
                {
                    using (var searcher = new ManagementObjectSearcher("root\\WMI", "SELECT * FROM WmiMonitorBrightnessMethods"))
                    using (var results = searcher.Get())
                    {
                        foreach (ManagementObject obj in results)
                        {
                            obj.InvokeMethod("WmiSetBrightness", new object[] { (uint)1, (byte)target });
                            return true;
                        }
                    }
                }
                catch { }
                return false;
            }
        }

        public static Dictionary<string, object> ExecuteSunsetAction(string action)
        {
            lock (_sync)
            {
                List<IntPtr> topHwnds;
                IntPtr runningHwnd;
                bool isChecked;
                int curBr;
                bool found = InspectSunsetScreen(true, out topHwnds, out runningHwnd, out isChecked, out curBr);
                if (!found)
                {
                    return new Dictionary<string, object>
                    {
                        { "ok", false },
                        { "action", action },
                        { "label", "SunsetScreen non détecté" }
                    };
                }

                string summary = "SunsetScreen";
                switch (action)
                {
                    case "toggle":
                        PostSunsetHotkey(topHwnds, _onOffMod, _onOffVk);
                        isChecked = !isChecked;
                        summary = isChecked
                            ? "SunsetScreen ACTIVÉ"
                            : "SunsetScreen DÉSACTIVÉ";
                        break;

                    case "brightness_up":
                        if (!isChecked)
                        {
                            PostSunsetHotkey(topHwnds, _onOffMod, _onOffVk);
                            isChecked = true;
                            Thread.Sleep(20);
                        }
                        PostSunsetHotkey(topHwnds, _incBrMod, _incBrVk);
                        _cachedBrightness = Math.Min(100, (curBr >= 10 ? curBr : _cachedBrightness) + 5);
                        summary = "Luminosité SunsetScreen : " + _cachedBrightness + " %";
                        break;

                    case "brightness_down":
                        if (!isChecked)
                        {
                            PostSunsetHotkey(topHwnds, _onOffMod, _onOffVk);
                            isChecked = true;
                            Thread.Sleep(20);
                        }
                        PostSunsetHotkey(topHwnds, _decBrMod, _decBrVk);
                        _cachedBrightness = Math.Max(10, (curBr >= 10 ? curBr : _cachedBrightness) - 5);
                        summary = "Luminosité SunsetScreen : " + _cachedBrightness + " %";
                        break;

                    case "temp_warmer":
                        if (!isChecked)
                        {
                            PostSunsetHotkey(topHwnds, _onOffMod, _onOffVk);
                            isChecked = true;
                            Thread.Sleep(20);
                        }
                        PostSunsetHotkey(topHwnds, _incTempMod, _incTempVk);
                        summary = "SunsetScreen : Couleur plus chaude (Home)";
                        break;

                    case "temp_cooler":
                        if (!isChecked)
                        {
                            PostSunsetHotkey(topHwnds, _onOffMod, _onOffVk);
                            isChecked = true;
                            Thread.Sleep(20);
                        }
                        PostSunsetHotkey(topHwnds, _decTempMod, _decTempVk);
                        summary = "SunsetScreen : Couleur plus froide (End)";
                        break;

                    case "show_hide":
                        PostSunsetHotkey(topHwnds, _showHideMod, _showHideVk);
                        summary = "Fenêtre SunsetScreen affichée / masquée";
                        break;

                    case "cinema_dimmer":
                        if (!_inCinemaMode)
                        {
                            _preCinemaBrightness = curBr >= 45 ? curBr : 100;
                            _inCinemaMode = true;
                            SetBrightnessPercent(35);
                            summary = "Mode Focus Cinéma ACTIVÉ (35 %)";
                        }
                        else
                        {
                            _inCinemaMode = false;
                            SetBrightnessPercent(_preCinemaBrightness);
                            summary = "Mode Focus Cinéma désactivé (" + _preCinemaBrightness + " %)";
                        }
                        break;
                }

                return new Dictionary<string, object>
                {
                    { "ok", true },
                    { "action", action },
                    { "running", isChecked },
                    { "brightness", _cachedBrightness },
                    { "label", summary }
                };
            }
        }
    }
}
