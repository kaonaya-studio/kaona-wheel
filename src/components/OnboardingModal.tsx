import React, { useEffect, useRef, useState } from "react";
import type {
  KaonaThemeId,
  KaonaWheelConfig,
  OsPermissionsStatus,
  SupportedLocale,
  TriggerBinding,
  TriggerCaptureFailure,
  WheelRingMode,
  WheelSkinId,
} from "../types/wheel";
import { wheelBridge } from "../bridge/wheelBridge";
import { ts } from "../core/i18nShell";
import { haptics } from "../core/haptics";
import { KaonaIcon } from "../core/icons";
import { t } from "../core/i18n";
import { getRingModeLabel, getSkinLabel, tp } from "../core/i18nPanels";
import { WHEEL_RING_MODES, WHEEL_SKINS } from "../core/wheelSkins";

interface OnboardingModalProps {
  config: KaonaWheelConfig;
  locale: SupportedLocale;
  onSaveConfig: (next: KaonaWheelConfig) => void;
  onClose: () => void;
  /** Kaona ID administrator outside the standard user preview: shows the F14 / MX Master presets. */
  showPersonal?: boolean;
}

const ONBOARDING_THEMES: Array<{
  id: KaonaThemeId;
  nameFr: string;
  nameEn: string;
  swatch: string;
  bg: string;
}> = [
  { id: "glass", nameFr: "Verre Kaona", nameEn: "Kaona Glass", swatch: "#5eead4", bg: "#0d1218" },
  { id: "amber", nameFr: "Or Ambré", nameEn: "Amber Gold", swatch: "#f5b971", bg: "#14100c" },
  { id: "oled", nameFr: "OLED Pur", nameEn: "Pure OLED", swatch: "#5eead4", bg: "#000000" },
  { id: "violet", nameFr: "Améthyste", nameEn: "Amethyst", swatch: "#c4a8ff", bg: "#110d1a" },
  { id: "emerald", nameFr: "Émeraude", nameEn: "Emerald", swatch: "#34d399", bg: "#091410" },
  { id: "rose", nameFr: "Rose Quartz", nameEn: "Rose Quartz", swatch: "#fb7185", bg: "#160c11" },
  { id: "cobalt", nameFr: "Cobalt Nuit", nameEn: "Cobalt", swatch: "#60a5fa", bg: "#0a101d" },
  { id: "frost", nameFr: "Clair Givré", nameEn: "Frosted Light", swatch: "#0f766e", bg: "#edf2f7" },
];

export const OnboardingModal: React.FC<OnboardingModalProps> = ({
  config,
  locale,
  onSaveConfig,
  onClose,
  showPersonal = false,
}) => {
  const isFr = locale === "fr";
  const [captureIssue, setCaptureIssue] = useState<TriggerCaptureFailure | null>(null);
  const [step, setStep] = useState<0 | 1 | 2 | 3>(0);
  const [perms, setPerms] = useState<OsPermissionsStatus | null>(null);
  const [checkingPerms, setCheckingPerms] = useState(false);
  const [capturingSlot, setCapturingSlot] = useState<1 | 2 | null>(null);
  const capturingSlotRef = useRef<1 | 2 | null>(null);
  const [f14Countdown, setF14Countdown] = useState<number | null>(null);
  const [copiedCmd, setCopiedCmd] = useState(false);

  const configRef = useRef(config);
  useEffect(() => {
    configRef.current = config;
  }, [config]);

  useEffect(() => {
    capturingSlotRef.current = capturingSlot;
  }, [capturingSlot]);

  const refreshPermissions = async () => {
    setCheckingPerms(true);
    try {
      const st = await wheelBridge.checkOsPermissions();
      setPerms(st);
    } finally {
      setCheckingPerms(false);
    }
  };

  useEffect(() => {
    refreshPermissions();
    const unsubs = [
      wheelBridge.onEvent<{ key: string; secondsLeft: number }>("logi:bindCountdown", (msg) => {
        if (msg.secondsLeft > 0) {
          setF14Countdown(msg.secondsLeft);
        } else {
          setF14Countdown(null);
        }
      }),
      // Nothing pressed before the capture's time limit (electron/trigger-capture.cjs).
      wheelBridge.onEvent<{ reason: string }>("trigger:captureEnded", () => {
        setCapturingSlot(null);
      }),
      wheelBridge.onEvent<Partial<TriggerBinding> & { kind: "mouse" | "key"; label: string }>(
        "trigger:captured",
        (cap) => {
          const slot = capturingSlotRef.current;
          if (!slot) return;
          setCapturingSlot(null);
          const cur = configRef.current;
          if (slot === 1) {
            const nextPrimary: TriggerBinding = {
              ...cur.settings.trigger,
              kind: cap.kind,
              mouseButton:
                (cap.mouseButton as TriggerBinding["mouseButton"]) ||
                cur.settings.trigger.mouseButton ||
                "Mouse5",
              key: cap.key || cur.settings.trigger.key || "Space",
              vk: cap.vk || cur.settings.trigger.vk || 32,
              ctrl: !!cap.ctrl,
              alt: !!cap.alt,
              shift: !!cap.shift,
              win: !!cap.win,
              label: cap.label,
            };
            onSaveConfig({
              ...cur,
              settings: { ...cur.settings, trigger: nextPrimary },
            });
          } else {
            const prevSec = cur.settings.secondaryTrigger || {
              enabled: true,
              kind: "mouse" as const,
              mouseButton: "Mouse5" as const,
              key: "F14",
              vk: 125,
              ctrl: false,
              alt: false,
              shift: false,
              win: false,
              label: "Mouse 5 (Forward Thumb)",
            };
            onSaveConfig({
              ...cur,
              settings: {
                ...cur.settings,
                secondaryTrigger: {
                  ...prevSec,
                  enabled: true,
                  kind: cap.kind,
                  mouseButton:
                    (cap.mouseButton as "Mouse5" | "Mouse4" | "MiddleClick") ||
                    prevSec.mouseButton ||
                    "Mouse5",
                  key: cap.key || prevSec.key || "F14",
                  vk: cap.vk || prevSec.vk || 125,
                  ctrl: !!cap.ctrl,
                  alt: !!cap.alt,
                  shift: !!cap.shift,
                  win: !!cap.win,
                  label: cap.label,
                },
              },
            });
          }
          haptics.confirmFire();
        }
      ),
    ];

    return () => {
      if (capturingSlotRef.current) {
        wheelBridge.stopTriggerCapture().catch(() => {});
      }
      unsubs.forEach((u) => u());
    };
  }, []);

  const toggleCaptureSlot = (slot: 1 | 2) => {
    if (capturingSlot === slot) {
      setCapturingSlot(null);
      wheelBridge.stopTriggerCapture();
    } else {
      setCaptureIssue(null);
      setCapturingSlot(slot);
      wheelBridge
        .startTriggerCapture()
        .then((res) => {
          if (res && res.ok === false) {
            setCapturingSlot((cur) => (cur === slot ? null : cur));
            setCaptureIssue(res.reason || "daemon");
          }
        })
        .catch(() => {
          setCapturingSlot((cur) => (cur === slot ? null : cur));
          setCaptureIssue("daemon");
        });
    }
  };

  const applyPrimaryPreset = (
    preset: "alt_space" | "mouse5" | "middle" | "f14"
  ) => {
    let trigger: TriggerBinding;
    switch (preset) {
      case "alt_space":
        trigger = {
          kind: "key",
          mouseButton: "Mouse5",
          key: "Space",
          vk: 32,
          ctrl: false,
          alt: true,
          shift: false,
          win: false,
          label: "Alt + Space",
        };
        break;
      case "mouse5":
        trigger = {
          kind: "mouse",
          mouseButton: "Mouse5",
          key: "Space",
          vk: 32,
          ctrl: false,
          alt: false,
          shift: false,
          win: false,
          label: "Mouse 5 (Forward Thumb)",
        };
        break;
      case "middle":
        trigger = {
          kind: "mouse",
          mouseButton: "MiddleClick",
          key: "Space",
          vk: 32,
          ctrl: false,
          alt: false,
          shift: false,
          win: false,
          label: "Middle Click (MB3)",
        };
        break;
      case "f14":
        trigger = {
          kind: "key",
          mouseButton: "Mouse5",
          key: "F14",
          vk: 125,
          ctrl: false,
          alt: false,
          shift: false,
          win: false,
          label: "MX Master 3 Thumb Gesture Button (F14)",
        };
        break;
    }
    haptics.confirmFire();
    onSaveConfig({
      ...config,
      settings: { ...config.settings, trigger },
    });
  };

  const applySecondaryPreset = (
    preset: "mouse5" | "mouse4" | "middle" | "alt_space" | "f14"
  ) => {
    const base = {
      enabled: true,
      kind: "mouse" as "mouse" | "key",
      mouseButton: "Mouse5" as "Mouse5" | "Mouse4" | "MiddleClick",
      key: "F14",
      vk: 125,
      ctrl: false,
      alt: false,
      shift: false,
      win: false,
      label: "Mouse 5 (Forward Thumb)",
    };
    if (preset === "mouse4") {
      base.mouseButton = "Mouse4";
      base.label = "Mouse 4 (Back Thumb)";
    } else if (preset === "middle") {
      base.mouseButton = "MiddleClick";
      base.label = "Middle Click (MB3)";
    } else if (preset === "alt_space") {
      base.kind = "key";
      base.key = "Space";
      base.vk = 32;
      base.alt = true;
      base.label = "Alt + Space";
    } else if (preset === "f14") {
      base.kind = "key";
      base.key = "F14";
      base.vk = 125;
      base.label = "F14 (Logi Gesture)";
    }
    haptics.confirmFire();
    onSaveConfig({
      ...config,
      settings: { ...config.settings, secondaryTrigger: base },
    });
  };

  const finishOnboarding = () => {
    if (capturingSlotRef.current) {
      wheelBridge.stopTriggerCapture().catch(() => {});
    }
    onSaveConfig({
      ...config,
      settings: {
        ...config.settings,
        onboardingCompleted: true,
      },
    });
    onClose();
  };

  const platform = perms?.platform || wheelBridge.platform || "win32";
  const trig = config.settings.trigger;
  const sec = config.settings.secondaryTrigger;

  const stepsMeta = [
    {
      title: tp(locale, "onb.step1Title"),
      icon: "Shield",
    },
    {
      title: tp(locale, "onb.step2Title"),
      icon: "Mouse",
    },
    {
      title: tp(locale, "onb.step3Title"),
      icon: "Sparkles",
    },
    {
      title: tp(locale, "onb.step4Title"),
      icon: "Palette",
    },
  ];

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4">
      <div
        className="w-full max-w-2xl k-card-elevated overflow-hidden shadow-2xl animate-wheel-bloom flex flex-col max-h-[90vh]"
        onMouseDown={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-6 py-4 border-b border-[var(--k-line)] flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <img
              src="./orb-soft.png"
              alt="Kaona Wheel"
              className="w-9 h-9 object-contain shrink-0 select-none"
            />
            <div>
              <h2 className="text-sm font-semibold text-[var(--k-fg)]">
                {tp(locale, "onb.welcomeBadge")}
              </h2>
              <p className="text-[11px] text-[var(--k-dim)]">
                {step + 1} / 4 · {stepsMeta[step]?.title}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={finishOnboarding}
            className="px-2.5 py-1.5 rounded-lg text-[11px] text-[var(--k-dim)] hover:text-[var(--k-fg)] hover:bg-[var(--k-panel-2)] flex items-center gap-1 cursor-pointer"
            title={tp(locale, "onb.skipBtn")}
          >
            <span>{tp(locale, "onb.skipBtn")}</span>
            <KaonaIcon name="X" size={13} />
          </button>
        </div>

        {/* Stepper Pills */}
        <div className="px-6 py-2.5 bg-[var(--k-panel)] border-b border-[var(--k-line)] grid grid-cols-4 gap-2">
          {stepsMeta.map((s, idx) => {
            const active = step === idx;
            const done = step > idx;
            return (
              <button
                key={idx}
                type="button"
                onClick={() => setStep(idx as 0 | 1 | 2 | 3)}
                className={`px-2.5 py-1.5 rounded-xl border text-[11px] font-medium flex items-center gap-1.5 cursor-pointer transition ${
                  active
                    ? "bg-[var(--k-panel-2)] border-[var(--k-accent)] text-[var(--k-fg)]"
                    : done
                    ? "bg-[var(--k-surface)] border-emerald-400/35 text-emerald-300"
                    : "bg-[var(--k-surface)] border-[var(--k-line)] text-[var(--k-dim)]"
                }`}
              >
                <KaonaIcon
                  name={done ? "CheckCircle2" : s.icon}
                  size={13}
                  className={
                    done
                      ? "text-emerald-400 shrink-0"
                      : active
                      ? "text-[var(--k-accent)] shrink-0"
                      : "text-[var(--k-dim)] shrink-0"
                  }
                />
                <span className="truncate">{s.title}</span>
              </button>
            );
          })}
        </div>

        {/* Step Body */}
        <div className="p-6 overflow-y-auto space-y-4 flex-1">
          {/* ─── STEP 1: OS PERMISSIONS & NATIVE DAEMON ─── */}
          {step === 0 && (
            <div className="space-y-4">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h3 className="text-sm font-semibold text-[var(--k-fg)]">
                    1. {tp(locale, "onb.step1Title")}
                  </h3>
                  <p className="text-xs text-[var(--k-dim)] mt-0.5">
                    {tp(locale, "onb.step1Sub")}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={refreshPermissions}
                  className="px-2.5 py-1.5 rounded-xl bg-[var(--k-panel)] hover:bg-[var(--k-panel-2)] border border-[var(--k-line)] text-xs text-[var(--k-muted)] flex items-center gap-1.5 cursor-pointer shrink-0"
                >
                  <KaonaIcon name="RefreshCw" size={12} />
                  <span>{checkingPerms ? "..." : tp(locale, "onb.recheckBtn")}</span>
                </button>
              </div>

              {/* Native Daemon Card */}
              <div className="p-3.5 rounded-xl bg-[var(--k-panel)] border border-[var(--k-line)] flex items-center justify-between gap-3">
                <div className="flex items-center gap-3">
                  <div
                    className={`w-8 h-8 rounded-lg flex items-center justify-center border ${
                      perms?.daemonReady !== false
                        ? "bg-emerald-500/15 border-emerald-400/40 text-emerald-300"
                        : "bg-amber-500/15 border-amber-400/40 text-amber-300"
                    }`}
                  >
                    <KaonaIcon
                      name={perms?.daemonReady !== false ? "CheckCircle2" : "AlertTriangle"}
                      size={16}
                    />
                  </div>
                  <div>
                    <div className="text-xs font-semibold text-[var(--k-fg)]">
                      Kaona Hook (
                      {platform === "win32"
                        ? "Windows Win32"
                        : platform === "darwin"
                        ? "macOS Quartz"
                        : "Ubuntu evdev"}
                      )
                    </div>
                    <div className="text-[11px] text-[var(--k-dim)]">
                      {perms?.daemonReady !== false
                        ? tp(locale, "onb.daemonActive")
                        : tp(locale, "onb.daemonStarting")}
                    </div>
                  </div>
                </div>
                <span
                  className={`px-2.5 py-0.5 rounded-full text-[10.5px] font-mono border ${
                    perms?.daemonReady !== false
                      ? "bg-emerald-500/15 border-emerald-400/40 text-emerald-300"
                      : "bg-amber-500/15 border-amber-400/40 text-amber-300"
                  }`}
                >
                  {perms?.daemonReady !== false ? "OK" : "ACTION"}
                </span>
              </div>

              {/* Windows Specific Info */}
              {platform === "win32" && (
                <div className="p-4 rounded-xl bg-[var(--k-panel)] border border-[var(--k-line)] space-y-2">
                  <div className="flex items-center gap-2 text-xs font-semibold text-emerald-300">
                    <KaonaIcon name="CheckCircle2" size={14} />
                    <span>{tp(locale, "onb.daemonActive")}</span>
                  </div>
                  <p className="text-xs text-[var(--k-muted)] leading-relaxed">
                    WH_MOUSE_LL · WH_KEYBOARD_LL · WinRT SMTC · CoreAudio
                  </p>
                </div>
              )}

              {/* macOS Specific Permissions Assistant */}
              {platform === "darwin" && (
                <div className="space-y-2.5">
                  <div className="p-3.5 rounded-xl bg-[var(--k-panel)] border border-[var(--k-line)] flex items-center justify-between gap-3">
                    <div>
                      <div className="text-xs font-semibold text-[var(--k-fg)]">
                        macOS Accessibility
                      </div>
                      <div className="text-[11px] text-[var(--k-dim)]">
                        System Settings → Privacy & Security → Accessibility
                      </div>
                    </div>
                    {perms?.accessibilityGranted ? (
                      <span className="px-2.5 py-1 rounded-lg bg-emerald-500/15 border border-emerald-400/40 text-emerald-300 text-xs font-mono">
                        OK
                      </span>
                    ) : (
                      <button
                        type="button"
                        onClick={async () => {
                          const next = await wheelBridge.requestOsPermission("accessibility");
                          setPerms(next);
                        }}
                        className="k-btn-accent px-3 py-1.5 rounded-xl text-xs font-semibold cursor-pointer shrink-0"
                      >
                        {tp(locale, "onb.grantBtn")}
                      </button>
                    )}
                  </div>

                  <div className="p-3.5 rounded-xl bg-[var(--k-panel)] border border-[var(--k-line)] flex items-center justify-between gap-3">
                    <div>
                      <div className="text-xs font-semibold text-[var(--k-fg)]">
                        macOS Screen Recording (OKLCH Eyedropper)
                      </div>
                      <div className="text-[11px] text-[var(--k-dim)]">
                        System Settings → Privacy & Security → Screen Recording
                      </div>
                    </div>
                    {perms?.screenCaptureGranted ? (
                      <span className="px-2.5 py-1 rounded-lg bg-emerald-500/15 border border-emerald-400/40 text-emerald-300 text-xs font-mono">
                        OK
                      </span>
                    ) : (
                      <button
                        type="button"
                        onClick={async () => {
                          const next = await wheelBridge.requestOsPermission("screen");
                          setPerms(next);
                        }}
                        className="px-3 py-1.5 rounded-xl bg-[var(--k-surface)] hover:bg-[var(--k-panel-2)] border border-[var(--k-line-strong)] text-xs text-[var(--k-fg)] cursor-pointer shrink-0"
                      >
                        {tp(locale, "onb.grantBtn")}
                      </button>
                    )}
                  </div>
                </div>
              )}

              {/* Linux / Ubuntu Specific Permissions Assistant */}
              {platform === "linux" && (
                <div className="p-4 rounded-xl bg-[var(--k-panel)] border border-[var(--k-line)] space-y-3">
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-xs">
                    {[
                      { label: "input (/dev/input)", ok: perms?.inputGroupGranted },
                      { label: "uinput", ok: perms?.uinputWritable },
                      { label: "xdotool", ok: perms?.hasXdotool },
                      { label: "wl-clipboard", ok: perms?.hasWlClipboard },
                      { label: "pactl (PipeWire)", ok: perms?.hasPactl },
                    ].map((it) => (
                      <div
                        key={it.label}
                        className="p-2 rounded-lg bg-[var(--k-surface)] border border-[var(--k-line)] flex items-center gap-1.5"
                      >
                        <KaonaIcon
                          name={it.ok ? "CheckCircle2" : "AlertTriangle"}
                          size={12}
                          className={it.ok ? "text-emerald-400 shrink-0" : "text-amber-400 shrink-0"}
                        />
                        <span className="truncate text-[11px] text-[var(--k-fg)]">{it.label}</span>
                      </div>
                    ))}
                  </div>

                  {(!perms?.inputGroupGranted || !perms?.hasXdotool) && (
                    <div className="p-2.5 rounded-lg bg-[var(--k-surface)] border border-[var(--k-line-strong)] flex items-center justify-between gap-2">
                      <code className="text-[11px] font-mono text-[var(--k-accent)] truncate">
                        sudo usermod -aG input $USER && sudo apt install -y xdotool wl-clipboard
                      </code>
                      <button
                        type="button"
                        onClick={() => {
                          navigator.clipboard?.writeText(
                            "sudo usermod -aG input $USER && sudo apt install -y xdotool wl-clipboard"
                          );
                          setCopiedCmd(true);
                          setTimeout(() => setCopiedCmd(false), 2000);
                        }}
                        className="px-2.5 py-1 rounded-lg bg-[var(--k-panel-2)] text-[11px] text-[var(--k-fg)] flex items-center gap-1 cursor-pointer shrink-0"
                      >
                        <KaonaIcon name={copiedCmd ? "Check" : "Copy"} size={11} />
                        <span>Copy</span>
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* ─── STEP 2: ACCESSIBLE KEYBOARD / MOUSE TRIGGERS + DUAL TRIGGER + F14 HELPER ─── */}
          {step === 1 && (
            <div className="space-y-4">
              <div>
                <h3 className="text-sm font-semibold text-[var(--k-fg)]">
                  2. {tp(locale, "onb.step2Title")}
                </h3>
                <p className="text-xs text-[var(--k-dim)] mt-0.5">
                  {showPersonal ? tp(locale, "onb.step2Sub") : ts(locale, "onb.step2SubStandard")}
                </p>
              </div>

              {/* Primary Trigger Card */}
              <div className="p-4 rounded-xl bg-[var(--k-panel)] border border-[var(--k-line)] space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <KaonaIcon name="Keyboard" size={14} className="text-[var(--k-accent)]" />
                    <span className="text-xs font-semibold text-[var(--k-fg)]">
                      {tp(locale, "onb.primarySlot")} :
                    </span>
                    <code className="px-2 py-0.5 rounded-md bg-[var(--k-surface)] border border-[var(--k-accent)]/50 text-xs font-mono text-[var(--k-accent)]">
                      {trig.label}
                    </code>
                  </div>

                  <button
                    type="button"
                    onClick={() => toggleCaptureSlot(1)}
                    className={`px-3 py-1.5 rounded-xl text-xs font-semibold flex items-center gap-1.5 cursor-pointer ${
                      capturingSlot === 1
                        ? "bg-amber-500/20 border border-amber-400 text-amber-200 animate-pulse"
                        : "k-btn-accent"
                    }`}
                  >
                    <KaonaIcon name="Mouse" size={12.5} />
                    <span>
                      {capturingSlot === 1
                        ? tp(locale, "onb.listeningInput")
                        : tp(locale, "onb.captureFreeBtn")}
                    </span>
                  </button>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => applyPrimaryPreset("alt_space")}
                    className={`p-3 rounded-xl border text-left cursor-pointer transition ${
                      trig.kind === "key" && trig.key === "Space" && trig.alt && !trig.ctrl
                        ? "bg-[var(--k-panel-2)] border-[var(--k-accent)]"
                        : "bg-[var(--k-surface)] hover:bg-[var(--k-panel-2)] border-[var(--k-line)]"
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold text-[var(--k-fg)]">
                        Alt + Space
                      </span>
                      <span className="text-[10px] font-mono text-[var(--k-accent)]">
                        {tp(locale, "onb.RecommendedDemo")}
                      </span>
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => applyPrimaryPreset("mouse5")}
                    className={`p-3 rounded-xl border text-left cursor-pointer transition ${
                      trig.kind === "mouse" && trig.mouseButton === "Mouse5"
                        ? "bg-[var(--k-panel-2)] border-[var(--k-accent)]"
                        : "bg-[var(--k-surface)] hover:bg-[var(--k-panel-2)] border-[var(--k-line)]"
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold text-[var(--k-fg)]">
                        {tp(locale, "mouseRemap.btnForward")}
                      </span>
                      <span className="text-[10px] font-mono text-[var(--k-muted)]">Mouse</span>
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => applyPrimaryPreset("middle")}
                    className={`p-3 rounded-xl border text-left cursor-pointer transition ${
                      trig.kind === "mouse" && trig.mouseButton === "MiddleClick"
                        ? "bg-[var(--k-panel-2)] border-[var(--k-accent)]"
                        : "bg-[var(--k-surface)] hover:bg-[var(--k-panel-2)] border-[var(--k-line)]"
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold text-[var(--k-fg)]">
                        {tp(locale, "mouseRemap.btnMiddle")}
                      </span>
                      <span className="text-[10px] font-mono text-[var(--k-muted)]">Mouse</span>
                    </div>
                  </button>

                  {showPersonal && (
                  <div
                    className={`p-3 rounded-xl border text-left transition ${
                      trig.kind === "key" && trig.key === "F14"
                        ? "bg-[var(--k-panel-2)] border-[var(--k-accent)]"
                        : "bg-[var(--k-surface)] border-[var(--k-line)]"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => applyPrimaryPreset("f14")}
                        className="text-left flex-1 cursor-pointer"
                      >
                        <div className="text-xs font-semibold text-[var(--k-fg)]">
                          Logitech MX Master → F14
                        </div>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          applyPrimaryPreset("f14");
                          setF14Countdown(3);
                          wheelBridge.emitLogiBindKey("F14", 3);
                        }}
                        className="px-2 py-1 rounded-lg bg-[var(--k-panel)] hover:bg-[var(--k-panel-2)] border border-[var(--k-line-strong)] text-[10.5px] font-mono text-[var(--k-accent)] cursor-pointer shrink-0"
                      >
                        {f14Countdown !== null ? `F14 (${f14Countdown}s)` : "F14 (3s)"}
                      </button>
                    </div>
                  </div>
                  )}
                </div>
              </div>

              {captureIssue && (
                <div
                  role="alert"
                  className="p-3 rounded-xl bg-amber-500/10 border border-amber-400/40 text-[11.5px] text-[var(--k-fg)] flex flex-wrap items-center justify-between gap-2"
                >
                  <span className="flex-1 min-w-0">
                    {captureIssue === "permission"
                      ? ts(locale, "capture.permission")
                      : captureIssue === "input_group"
                        ? ts(locale, "capture.inputGroup")
                        : captureIssue === "hook"
                          ? ts(locale, "capture.hook")
                          : ts(locale, "capture.daemon")}
                  </span>
                  {captureIssue === "permission" && wheelBridge.platform === "darwin" && (
                    <button
                      type="button"
                      onClick={() => wheelBridge.requestOsPermission("accessibility").catch(() => {})}
                      className="px-2.5 py-1.5 rounded-lg k-btn-accent text-[11px] font-medium cursor-pointer shrink-0"
                    >
                      {ts(locale, "capture.openSettings")}
                    </button>
                  )}
                </div>
              )}

              {/* Secondary Dual Trigger Card */}
              <div className="p-4 rounded-xl bg-[var(--k-panel)] border border-[var(--k-line)] space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="flex items-center gap-2.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={!!sec?.enabled}
                      onChange={(e) => {
                        const baseSec = sec || {
                          enabled: true,
                          kind: "mouse" as const,
                          mouseButton: "Mouse5" as const,
                          key: "F14",
                          vk: 125,
                          ctrl: false,
                          alt: false,
                          shift: false,
                          win: false,
                          label: "Mouse 5 (Forward Thumb)",
                        };
                        onSaveConfig({
                          ...config,
                          settings: {
                            ...config.settings,
                            secondaryTrigger: { ...baseSec, enabled: e.target.checked },
                          },
                        });
                      }}
                    />
                    <div>
                      <div className="text-xs font-semibold text-[var(--k-fg)]">
                        {tp(locale, "onb.secondarySlot")}
                      </div>
                      {sec?.enabled && (
                        <div className="text-[11px] text-[var(--k-accent)] font-mono">
                          {sec.label}
                        </div>
                      )}
                    </div>
                  </label>

                  {sec?.enabled && (
                    <button
                      type="button"
                      onClick={() => toggleCaptureSlot(2)}
                      className={`px-2.5 py-1.5 rounded-xl text-xs font-medium cursor-pointer ${
                        capturingSlot === 2
                          ? "bg-amber-500/20 border border-amber-400 text-amber-200 animate-pulse"
                          : "bg-[var(--k-surface)] hover:bg-[var(--k-panel-2)] border border-[var(--k-line-strong)] text-[var(--k-fg)]"
                      }`}
                    >
                      {capturingSlot === 2
                        ? tp(locale, "onb.listeningInput")
                        : tp(locale, "onb.captureFreeBtn")}
                    </button>
                  )}
                </div>

                {sec?.enabled && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    {(
                      [
                        { id: "mouse5", label: "Mouse 5" },
                        { id: "mouse4", label: "Mouse 4" },
                        { id: "middle", label: "Middle Click" },
                        { id: "alt_space", label: "Alt + Space" },
                        { id: "f14", label: "F14" },
                      ] as const
                    )
                      .filter((p) => showPersonal || p.id !== "f14")
                      .map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => applySecondaryPreset(p.id)}
                        className="px-2.5 py-1 rounded-lg bg-[var(--k-surface)] hover:bg-[var(--k-panel-2)] border border-[var(--k-line)] text-[11px] font-mono text-[var(--k-muted)] hover:text-[var(--k-accent)] cursor-pointer"
                      >
                        {p.label}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* ─── STEP 3: LIVE GESTURE TEST + CLIPBOARD PRIVACY SHIELD ─── */}
          {step === 2 && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h3 className="text-sm font-semibold text-[var(--k-fg)]">
                    3. {tp(locale, "onb.step3Title")}
                  </h3>
                  <p className="text-xs text-[var(--k-dim)] mt-0.5">
                    {tp(locale, "onb.step3Sub")} ({trig.label})
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => wheelBridge.triggerTestOverlay()}
                  className="k-btn-accent px-3.5 py-2 rounded-xl text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
                >
                  <KaonaIcon name="Sparkles" size={13.5} />
                  <span>{t(locale, "topbar.testWheel")}</span>
                </button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                <div className="p-3.5 rounded-xl bg-[var(--k-panel)] border border-[var(--k-line)] space-y-1.5">
                  <div className="w-7 h-7 rounded-lg bg-[var(--k-panel-2)] flex items-center justify-center text-[var(--k-accent)]">
                    <KaonaIcon name="Compass" size={14} />
                  </div>
                  <div className="text-xs font-semibold text-[var(--k-fg)]">
                    Hold & Glide
                  </div>
                  <p className="text-[11px] text-[var(--k-dim)] leading-snug">
                    {tp(locale, "wheel.rightClickCancelHint")}
                  </p>
                </div>

                <div className="p-3.5 rounded-xl bg-[var(--k-panel)] border border-[var(--k-line)] space-y-1.5">
                  <div className="w-7 h-7 rounded-lg bg-[var(--k-panel-2)] flex items-center justify-center text-[var(--k-accent)]">
                    <KaonaIcon name="FolderOpen" size={14} />
                  </div>
                  <div className="text-xs font-semibold text-[var(--k-fg)]">
                    {tp(locale, "folder.categoryLabel")}
                  </div>
                  <p className="text-[11px] text-[var(--k-dim)] leading-snug">
                    {tp(locale, "folder.subtitle")}
                  </p>
                </div>

                <div className="p-3.5 rounded-xl bg-[var(--k-panel)] border border-[var(--k-line)] space-y-1.5">
                  <div className="w-7 h-7 rounded-lg bg-[var(--k-panel-2)] flex items-center justify-center text-[var(--k-accent)]">
                    <KaonaIcon name="Layers" size={14} />
                  </div>
                  <div className="text-xs font-semibold text-[var(--k-fg)]">
                    Drop2Wheel & {tp(locale, "shelf.title")}
                  </div>
                  <p className="text-[11px] text-[var(--k-dim)] leading-snug">
                    {tp(locale, "shelf.dropZoneSub")}
                  </p>
                </div>
              </div>

              {/* Clipboard Privacy Guard Toggle */}
              <label className="p-4 rounded-xl bg-[var(--k-panel)] border border-[var(--k-line)] flex items-center justify-between gap-3 cursor-pointer">
                <div className="flex items-start gap-3">
                  <div className="w-8 h-8 rounded-lg bg-emerald-500/15 border border-emerald-400/35 flex items-center justify-center text-emerald-300 shrink-0 mt-0.5">
                    <KaonaIcon name="Lock" size={14} />
                  </div>
                  <div>
                    <div className="text-xs font-semibold text-[var(--k-fg)]">
                      {tp(locale, "onb.privacyTitle")}
                    </div>
                    <div className="text-[11px] text-[var(--k-dim)] mt-0.5 leading-snug">
                      1Password · Bitwarden · KeePassXC · {tp(locale, "tools.losslessPng")}
                    </div>
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={config.settings.clipboardPrivacyGuard !== false}
                  onChange={(e) =>
                    onSaveConfig({
                      ...config,
                      settings: {
                        ...config.settings,
                        clipboardPrivacyGuard: e.target.checked,
                      },
                    })
                  }
                />
              </label>
            </div>
          )}

          {/* ─── STEP 4: THEME, WHEEL SKIN & RING ARCHITECTURE ─── */}
          {step === 3 && (
            <div className="space-y-4">
              <div>
                <h3 className="text-sm font-semibold text-[var(--k-fg)]">
                  4. {tp(locale, "onb.step4Title")}
                </h3>
                <p className="text-xs text-[var(--k-dim)] mt-0.5">
                  {tp(locale, "onb.step4Sub")}
                </p>
              </div>

              <div className="space-y-2">
                <div className="text-xs font-medium text-[var(--k-muted)]">
                  {t(locale, "settings.themeTitle")}
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  {ONBOARDING_THEMES.map((th) => {
                    const active = (config.settings.theme || "glass") === th.id;
                    return (
                      <button
                        key={th.id}
                        type="button"
                        onClick={() =>
                          onSaveConfig({
                            ...config,
                            settings: { ...config.settings, theme: th.id },
                          })
                        }
                        className={`p-2.5 rounded-xl border flex items-center gap-2 text-left cursor-pointer transition ${
                          active
                            ? "bg-[var(--k-panel-2)] border-[var(--k-accent)]"
                            : "bg-[var(--k-panel)] hover:bg-[var(--k-panel-2)] border-[var(--k-line)]"
                        }`}
                      >
                        <span
                          className="w-4 h-4 rounded-full border border-white/25 shrink-0"
                          style={{ background: `linear-gradient(135deg, ${th.bg}, ${th.swatch})` }}
                        />
                        <span className="text-xs font-medium text-[var(--k-fg)] truncate">
                          {isFr ? th.nameFr : th.nameEn}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="space-y-2">
                <div className="text-xs font-medium text-[var(--k-muted)]">
                  {tp(locale, "studio.wheelSkinLabel")}
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                  {WHEEL_SKINS.map((sk) => {
                    const active = (config.settings.wheelSkin || "kaona_glass") === sk.id;
                    return (
                      <button
                        key={sk.id}
                        type="button"
                        onClick={() =>
                          onSaveConfig({
                            ...config,
                            settings: { ...config.settings, wheelSkin: sk.id as WheelSkinId },
                          })
                        }
                        className={`p-2.5 rounded-xl border text-left cursor-pointer transition ${
                          active
                            ? "bg-[var(--k-panel-2)] border-[var(--k-accent)]"
                            : "bg-[var(--k-panel)] hover:bg-[var(--k-panel-2)] border-[var(--k-line)]"
                        }`}
                      >
                        <div className="text-xs font-semibold text-[var(--k-fg)] truncate">
                          {getSkinLabel(locale, sk.id)}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="space-y-2">
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  {WHEEL_RING_MODES.map((rm) => {
                    const active = (config.settings.wheelRingMode || "paged_single") === rm.id;
                    return (
                      <button
                        key={rm.id}
                        type="button"
                        onClick={() =>
                          onSaveConfig({
                            ...config,
                            settings: { ...config.settings, wheelRingMode: rm.id as WheelRingMode },
                          })
                        }
                        className={`p-2.5 rounded-xl border text-left cursor-pointer transition ${
                          active
                            ? "bg-[var(--k-panel-2)] border-[var(--k-accent)]"
                            : "bg-[var(--k-panel)] hover:bg-[var(--k-panel-2)] border-[var(--k-line)]"
                        }`}
                      >
                        <div className="text-xs font-semibold text-[var(--k-fg)] truncate">
                          {getRingModeLabel(locale, rm.id)}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Footer Navigation */}
        <div className="px-6 py-3.5 border-t border-[var(--k-line)] bg-[var(--k-panel)] flex items-center justify-between gap-3">
          <button
            type="button"
            disabled={step === 0}
            onClick={() => setStep((s) => Math.max(0, s - 1) as 0 | 1 | 2 | 3)}
            className="px-3.5 py-2 rounded-xl bg-[var(--k-surface)] hover:bg-[var(--k-panel-2)] border border-[var(--k-line)] text-xs text-[var(--k-muted)] disabled:opacity-40 flex items-center gap-1.5 cursor-pointer"
          >
            <KaonaIcon name="ChevronLeft" size={14} />
            <span>{tp(locale, "onb.prevBtn")}</span>
          </button>

          {step < 3 ? (
            <button
              type="button"
              onClick={() => setStep((s) => Math.min(3, s + 1) as 0 | 1 | 2 | 3)}
              className="k-btn-accent px-4 py-2 rounded-xl text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
            >
              <span>{tp(locale, "onb.nextBtn")}</span>
              <KaonaIcon name="ChevronRight" size={14} />
            </button>
          ) : (
            <button
              type="button"
              onClick={finishOnboarding}
              className="k-btn-accent px-5 py-2 rounded-xl text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
            >
              <KaonaIcon name="Check" size={14} />
              <span>{tp(locale, "onb.finishBtn")}</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
};

export default OnboardingModal;
