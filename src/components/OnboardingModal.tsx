import React, { useEffect, useRef, useState } from "react";
import { FloatPortal } from "./StudioShell";
import type {
  KaonaWheelConfig,
  OsPermissionsStatus,
  SupportedLocale,
  TriggerBinding,
  TriggerCaptureFailure,
} from "../types/wheel";
import { wheelBridge } from "../bridge/wheelBridge";
import { ts } from "../core/i18nShell";
import { haptics } from "../core/haptics";
import { KaonaIcon } from "../core/icons";
import { t } from "../core/i18n";
import { tp } from "../core/i18nPanels";

interface OnboardingModalProps {
  config: KaonaWheelConfig;
  locale: SupportedLocale;
  onSaveConfig: (next: KaonaWheelConfig) => void;
  onClose: () => void;
  /** Kept for the caller; the guide no longer shows account-specific presets. */
  showPersonal?: boolean;
}

/** The engine can take a few seconds to come up: re-check quietly before saying anything. */
const ENGINE_RETRIES = 8;
const ENGINE_RETRY_MS = 1500;

type Step = 0 | 1 | 2;

const PRESETS = ["alt_space", "mouse5", "middle"] as const;
type Preset = (typeof PRESETS)[number];

const presetTrigger = (preset: Preset): TriggerBinding => {
  switch (preset) {
    case "alt_space":
      return { kind: "key", mouseButton: "Mouse5", key: "Space", vk: 32, ctrl: false, alt: true, shift: false, win: false, label: "Alt + Space" };
    case "mouse5":
      return { kind: "mouse", mouseButton: "Mouse5", key: "Space", vk: 32, ctrl: false, alt: false, shift: false, win: false, label: "Mouse 5 (Forward Thumb)" };
    default:
      return { kind: "mouse", mouseButton: "MiddleClick", key: "Space", vk: 32, ctrl: false, alt: false, shift: false, win: false, label: "Middle Click (MB3)" };
  }
};

/** A small looping picture of the gesture: hold the shortcut, glide to an item, release. */
const GestureDemo: React.FC<{ label: string }> = ({ label }) => (
  <div className="k-gesture-demo" aria-hidden="true">
    <svg viewBox="0 0 120 120" width="112" height="112">
      <circle cx="60" cy="60" r="44" className="k-gesture-demo__ring" />
      {[0, 1, 2, 3, 4, 5].map((i) => {
        const a = (i / 6) * Math.PI * 2 - Math.PI / 2;
        return (
          <circle
            key={i}
            cx={60 + Math.cos(a) * 44}
            cy={60 + Math.sin(a) * 44}
            r="7"
            className={`k-gesture-demo__dot k-gesture-demo__dot--${i}`}
          />
        );
      })}
      <circle cx="60" cy="60" r="5" className="k-gesture-demo__hub" />
    </svg>
    <span className="k-gesture-demo__key">{label}</span>
  </div>
);

export const OnboardingModal: React.FC<OnboardingModalProps> = ({
  config,
  locale,
  onSaveConfig,
  onClose,
}) => {
  const [captureIssue, setCaptureIssue] = useState<TriggerCaptureFailure | "reserved" | null>(null);
  const [step, setStep] = useState<Step>(0);
  const [perms, setPerms] = useState<OsPermissionsStatus | null>(null);
  const [checkingPerms, setCheckingPerms] = useState(false);
  const [engineGaveUp, setEngineGaveUp] = useState(false);
  const [capturing, setCapturing] = useState(false);
  const capturingRef = useRef(false);
  const [copiedCmd, setCopiedCmd] = useState(false);
  const retriesRef = useRef(0);

  const configRef = useRef(config);
  useEffect(() => {
    configRef.current = config;
  }, [config]);

  useEffect(() => {
    capturingRef.current = capturing;
  }, [capturing]);

  const refreshPermissions = async () => {
    setCheckingPerms(true);
    try {
      const st = await wheelBridge.checkOsPermissions();
      setPerms(st);
      return st;
    } catch {
      return null;
    } finally {
      setCheckingPerms(false);
    }
  };

  // Engine check: retried quietly; a message only appears once every attempt has failed.
  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const attempt = async () => {
      const st = await refreshPermissions();
      if (cancelled) return;
      if (st && st.daemonReady !== false) {
        setEngineGaveUp(false);
        return;
      }
      retriesRef.current += 1;
      if (retriesRef.current >= ENGINE_RETRIES) {
        setEngineGaveUp(true);
        return;
      }
      timer = setTimeout(attempt, ENGINE_RETRY_MS);
    };
    attempt();
    const unsubs = [
      // Nothing pressed before the capture's time limit (electron/trigger-capture.cjs).
      wheelBridge.onEvent<{ reason: string }>("trigger:captureEnded", () => {
        setCapturing(false);
      }),
      wheelBridge.onEvent<Partial<TriggerBinding> & { kind: "mouse" | "key"; label: string }>(
        "trigger:captured",
        (cap) => {
          if (!capturingRef.current) return;
          setCapturing(false);
          // Combinations with the Windows key are reserved by the system: they would never fire.
          if (cap.win) {
            setCaptureIssue("reserved");
            return;
          }
          const cur = configRef.current;
          const next: TriggerBinding = {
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
            win: false,
            label: cap.label,
          };
          onSaveConfig({ ...cur, settings: { ...cur.settings, trigger: next } });
          haptics.confirmFire();
        }
      ),
    ];

    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
      if (capturingRef.current) {
        wheelBridge.stopTriggerCapture().catch(() => {});
      }
      unsubs.forEach((u) => u());
    };
  }, []);

  const recheckEngine = () => {
    retriesRef.current = 0;
    setEngineGaveUp(false);
    refreshPermissions().then((st) => {
      if (!st || st.daemonReady === false) setEngineGaveUp(true);
    });
  };

  const toggleCapture = () => {
    if (capturing) {
      setCapturing(false);
      wheelBridge.stopTriggerCapture();
      return;
    }
    setCaptureIssue(null);
    setCapturing(true);
    wheelBridge
      .startTriggerCapture()
      .then((res) => {
        if (res && res.ok === false) {
          setCapturing(false);
          setCaptureIssue(res.reason || "daemon");
        }
      })
      .catch(() => {
        setCapturing(false);
        setCaptureIssue("daemon");
      });
  };

  const applyPreset = (preset: Preset) => {
    haptics.confirmFire();
    onSaveConfig({
      ...config,
      settings: { ...config.settings, trigger: presetTrigger(preset) },
    });
  };

  const finishOnboarding = () => {
    if (capturingRef.current) {
      wheelBridge.stopTriggerCapture().catch(() => {});
    }
    onSaveConfig({
      ...config,
      settings: { ...config.settings, onboardingCompleted: true },
    });
    onClose();
  };

  const platform = perms?.platform || wheelBridge.platform || "win32";
  const trig = config.settings.trigger;
  const engineReady = perms?.daemonReady !== false && perms !== null;

  const stepsMeta: Array<{ title: string; icon: string }> = [
    { title: tp(locale, "onb.step1Title"), icon: "Shield" },
    { title: tp(locale, "onb.step2Title"), icon: "Mouse" },
    { title: tp(locale, "onb.step3Title"), icon: "Sparkles" },
  ];

  const presetLabels: Record<Preset, string> = {
    alt_space: platform === "darwin" ? "Option + Space" : "Alt + Space",
    mouse5: tp(locale, "mouseRemap.btnForward"),
    middle: tp(locale, "mouseRemap.btnMiddle"),
  };
  const presetActive = (p: Preset) => {
    if (p === "alt_space") return trig.kind === "key" && trig.key === "Space" && trig.alt && !trig.ctrl;
    if (p === "mouse5") return trig.kind === "mouse" && trig.mouseButton === "Mouse5";
    return trig.kind === "mouse" && trig.mouseButton === "MiddleClick";
  };

  return (
    <FloatPortal>
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4">
      <div
        className="w-full max-w-xl k-card-elevated kg-float overflow-hidden shadow-2xl animate-wheel-bloom flex flex-col max-h-[90vh]"
        onMouseDown={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-6 py-4 border-b border-[var(--k-line)] flex items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-[var(--k-fg)]">
              {tp(locale, "onb.welcomeBadge")}
            </h2>
            <p className="text-[11px] text-[var(--k-dim)]">
              {step + 1} / 3 · {stepsMeta[step]?.title}
            </p>
          </div>

          <button
            type="button"
            onClick={finishOnboarding}
            className="k-aura k-aura--ghost k-aura--sm"
            title={tp(locale, "onb.skipBtn")}
          >
            <span>{tp(locale, "onb.skipBtn")}</span>
            <KaonaIcon name="X" size={13} />
          </button>
        </div>

        {/* Stepper Pills */}
        <div className="px-6 py-2.5 bg-[var(--k-panel)] border-b border-[var(--k-line)] grid grid-cols-3 gap-2">
          {stepsMeta.map((s, idx) => {
            const active = step === idx;
            const done = step > idx;
            return (
              <button
                key={idx}
                type="button"
                onClick={() => setStep(idx as Step)}
                className={`px-2.5 py-1.5 rounded-xl border text-[11px] font-medium flex items-center gap-1.5 cursor-pointer transition ${
                  active
                    ? "bg-[var(--kg-tint-soft)] border-transparent text-[var(--k-fg)]"
                    : done
                    ? "bg-[var(--k-surface)] border-emerald-400/35 text-[var(--k-ok)]"
                    : "bg-[var(--k-surface)] border-[var(--k-line)] text-[var(--k-dim)]"
                }`}
              >
                <KaonaIcon
                  name={done ? "CheckCircle2" : s.icon}
                  size={13}
                  className={
                    done
                      ? "text-[var(--k-ok)] shrink-0"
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
          {/* ─── STEP 1: READINESS ─── */}
          {step === 0 && (
            <div className="space-y-4">
              <div>
                <h3 className="text-sm font-semibold text-[var(--k-fg)]">
                  1. {tp(locale, "onb.step1Title")}
                </h3>
                <p className="text-xs text-[var(--k-dim)] mt-0.5">
                  {tp(locale, "onb.step1Sub")}
                </p>
              </div>

              {platform !== "darwin" && platform !== "linux" && (
                <div className="p-3.5 rounded-xl bg-[var(--k-panel)] border border-[var(--k-line)] flex items-center justify-between gap-3">
                  <div className="flex items-center gap-3 min-w-0">
                    <KaonaIcon
                      name={engineReady ? "CheckCircle2" : "Timer"}
                      size={16}
                      className={engineReady ? "text-[var(--k-ok)] shrink-0" : "text-[var(--k-dim)] shrink-0"}
                    />
                    <div className="text-xs text-[var(--k-fg)]">
                      {engineReady
                        ? tp(locale, "onb.daemonActive")
                        : engineGaveUp
                        ? tp(locale, "onb.daemonStarting")
                        : tp(locale, "onb.preparing")}
                    </div>
                  </div>
                  {engineGaveUp && !engineReady && (
                    <button
                      type="button"
                      onClick={recheckEngine}
                      className="k-liquid k-liquid--sm shrink-0"
                    >
                      <KaonaIcon name="RefreshCw" size={12} />
                      <span>{checkingPerms ? "..." : tp(locale, "onb.recheckBtn")}</span>
                    </button>
                  )}
                </div>
              )}

              {/* macOS permissions */}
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
                      <KaonaIcon name="CheckCircle2" size={16} className="text-[var(--k-ok)]" />
                    ) : (
                      <button
                        type="button"
                        onClick={async () => {
                          const next = await wheelBridge.requestOsPermission("accessibility");
                          setPerms(next);
                        }}
                        className="k-liquid k-liquid--accent k-liquid--sm shrink-0"
                      >
                        <span className="k-lab">{tp(locale, "onb.grantBtn")}</span>
                      </button>
                    )}
                  </div>

                  <div className="p-3.5 rounded-xl bg-[var(--k-panel)] border border-[var(--k-line)] flex items-center justify-between gap-3">
                    <div>
                      <div className="text-xs font-semibold text-[var(--k-fg)]">
                        macOS Screen Recording
                      </div>
                      <div className="text-[11px] text-[var(--k-dim)]">
                        System Settings → Privacy & Security → Screen Recording
                      </div>
                    </div>
                    {perms?.screenCaptureGranted ? (
                      <KaonaIcon name="CheckCircle2" size={16} className="text-[var(--k-ok)]" />
                    ) : (
                      <button
                        type="button"
                        onClick={async () => {
                          const next = await wheelBridge.requestOsPermission("screen");
                          setPerms(next);
                        }}
                        className="k-liquid k-liquid--sm shrink-0"
                      >
                        <span className="k-lab">{tp(locale, "onb.grantBtn")}</span>
                      </button>
                    )}
                  </div>
                </div>
              )}

              {/* Linux requirements */}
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
                          className={it.ok ? "text-[var(--k-ok)] shrink-0" : "text-[var(--k-warn)] shrink-0"}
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

          {/* ─── STEP 2: THE SHORTCUT ─── */}
          {step === 1 && (
            <div className="space-y-4">
              <div>
                <h3 className="text-sm font-semibold text-[var(--k-fg)]">
                  2. {tp(locale, "onb.step2Title")}
                </h3>
                <p className="text-xs text-[var(--k-dim)] mt-0.5">
                  {tp(locale, "onb.step2Sub")}
                </p>
              </div>

              <div className="p-4 rounded-xl bg-[var(--k-panel)] border border-[var(--k-line)] flex items-center gap-4">
                <GestureDemo label={trig.label} />
                <div className="flex-1 min-w-0 space-y-2">
                  <div className="text-[11px] text-[var(--k-dim)]">{tp(locale, "onb.primarySlot")}</div>
                  <div className="flex flex-wrap gap-1.5">
                    {PRESETS.map((p) => (
                      <button
                        key={p}
                        type="button"
                        onClick={() => applyPreset(p)}
                        className={`px-3 py-1.5 rounded-xl border text-xs font-semibold cursor-pointer transition ${
                          presetActive(p)
                            ? "bg-[var(--kg-tint-soft)] border-transparent text-[var(--k-fg)]"
                            : "bg-[var(--k-surface)] hover:bg-[var(--k-panel-2)] border-[var(--k-line)] text-[var(--k-fg)]"
                        }`}
                      >
                        {presetLabels[p]}
                        {p === "alt_space" && (
                          <span className="ms-1.5 text-[10px] font-normal text-[var(--k-accent)]">
                            {tp(locale, "onb.RecommendedDemo")}
                          </span>
                        )}
                      </button>
                    ))}
                  </div>
                  <button
                    type="button"
                    onClick={toggleCapture}
                    className={`px-3 py-1.5 rounded-xl text-xs font-medium flex items-center gap-1.5 cursor-pointer ${
                      capturing
                        ? "bg-amber-500/20 border border-amber-400 text-[var(--k-warn)] animate-pulse"
                        : "bg-[var(--k-surface)] hover:bg-[var(--k-panel-2)] border border-[var(--k-line-strong)] text-[var(--k-fg)]"
                    }`}
                  >
                    <KaonaIcon name="Keyboard" size={12.5} />
                    <span>{capturing ? tp(locale, "onb.listeningInput") : tp(locale, "onb.captureFreeBtn")}</span>
                  </button>
                </div>
              </div>

              {captureIssue && (
                <div
                  role="alert"
                  className="p-3 rounded-xl bg-amber-500/10 border border-amber-400/40 text-[11.5px] text-[var(--k-fg)] flex flex-wrap items-center justify-between gap-2"
                >
                  <span className="flex-1 min-w-0">
                    {captureIssue === "reserved"
                      ? tp(locale, "onb.reservedKey")
                      : captureIssue === "permission"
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
                      className="k-liquid k-liquid--accent k-liquid--sm shrink-0"
                    >
                      <span className="k-lab">{ts(locale, "capture.openSettings")}</span>
                    </button>
                  )}
                </div>
              )}
            </div>
          )}

          {/* ─── STEP 3: TRY IT ─── */}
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
                  className="k-liquid k-liquid--accent k-liquid--sm"
                >
                  <KaonaIcon name="Sparkles" size={13.5} />
                  <span>{t(locale, "topbar.testWheel")}</span>
                </button>
              </div>

              <label className="p-4 rounded-xl bg-[var(--k-panel)] border border-[var(--k-line)] flex items-center justify-between gap-3 cursor-pointer">
                <div className="flex items-start gap-3">
                  <KaonaIcon name="Lock" size={14} className="text-[var(--k-ok)] shrink-0 mt-0.5" />
                  <div>
                    <div className="text-xs font-semibold text-[var(--k-fg)]">
                      {tp(locale, "onb.privacyTitle")}
                    </div>
                    <div className="text-[11px] text-[var(--k-dim)] mt-0.5 leading-snug">
                      {tp(locale, "onb.privacySub")}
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
        </div>

        {/* Footer Navigation */}
        <div className="px-6 py-3.5 border-t border-[var(--k-line)] bg-[var(--k-panel)] flex items-center justify-between gap-3">
          <button
            type="button"
            disabled={step === 0}
            onClick={() => setStep((s) => Math.max(0, s - 1) as Step)}
            className="k-liquid k-liquid--sm"
          >
            <KaonaIcon name="ChevronLeft" size={14} />
            <span>{tp(locale, "onb.prevBtn")}</span>
          </button>

          {step < 2 ? (
            <button
              type="button"
              onClick={() => setStep((s) => Math.min(2, s + 1) as Step)}
              className="k-liquid k-liquid--accent k-liquid--sm"
            >
              <span>{tp(locale, "onb.nextBtn")}</span>
              <KaonaIcon name="ChevronRight" size={14} />
            </button>
          ) : (
            <button
              type="button"
              onClick={finishOnboarding}
              className="k-liquid k-liquid--accent k-liquid--sm"
            >
              <KaonaIcon name="Check" size={14} />
              <span>{tp(locale, "onb.finishBtn")}</span>
            </button>
          )}
        </div>
      </div>
    </div>
    </FloatPortal>
  );
};

export default OnboardingModal;
