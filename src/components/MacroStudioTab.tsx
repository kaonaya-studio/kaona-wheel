import React, { useEffect, useRef, useState } from "react";
import type {
  KaonaSpeechMode,
  MacroCoordMode,
  MacroCreationMode,
  MacroDefinition,
  MacroLiveState,
  MacroPlaybackMode,
  MacroStep,
  SnapMode,
  SupportedLocale,
  SystemActionId,
} from "../types/wheel";
import { wheelBridge } from "../bridge/wheelBridge";
import { KaonaIcon } from "../core/icons";
import { t, trText } from "../core/i18n";
import { tp } from "../core/i18nPanels";
import { confirmWork, dissolveThen, offerUndo, playKaonaSound, shakeElement } from "../core/kaonaKit";
import { useKaonaCascade } from "../core/useKaonaKit";
import GlassSelect from "./GlassSelect";

interface MacroStudioTabProps {
  macros: MacroDefinition[];
  macroLive: MacroLiveState;
  locale?: SupportedLocale;
  onSaveMacros: (nextMacros: MacroDefinition[]) => void;
}

const MACRO_CREATION_MODES: Array<{
  id: MacroCreationMode;
  label: string;
  sub: string;
}> = [
  {
    id: "smart_action",
    label: "Smart Action Multi-Étapes",
    sub: "Chaîne App + Fenêtre + Système + Kaona Flow",
  },
  {
    id: "no_delay",
    label: "Sans délai (Turbo 15 ms)",
    sub: "Exécution instantanée, sans attente entre les étapes",
  },
  {
    id: "fixed_delay",
    label: "Délai fixe (21 ms Logi)",
    sub: "Même intervalle entre chaque étape",
  },
  {
    id: "recorded",
    label: "Délais enregistrés",
    sub: "Fidèle au rythme exact de votre saisie",
  },
];

const SMART_ACTION_TEMPLATES: Array<{
  label: string;
  sub: string;
  build: () => Omit<MacroDefinition, "id">;
}> = [
  {
    label: "Focus Dev Split",
    sub: "Ancre à gauche + Terminal IDE",
    build: () => ({
      name: "Smart Action · Focus Dev Split",
      description: "Ancre la fenêtre active à gauche (50 %), attend 250 ms et ouvre le terminal",
      macroType: "smart_action",
      playbackMode: "once",
      repeatCount: 1,
      coordMode: "relative_cursor",
      steps: [
        { id: `t_${Date.now()}_1`, type: "window_snap", snapMode: "left", delayMs: 40 },
        { id: `t_${Date.now()}_2`, type: "delay", ms: 250, delayMs: 0 },
        { id: `t_${Date.now()}_3`, type: "chord", keys: ["Ctrl", "J"], delayMs: 25 },
      ],
    }),
  },
  {
    label: "Fenêtre Privée Centrée",
    sub: "Navigation privée + Centrage 75 %",
    build: () => ({
      name: "Smart Action · Fenêtre Privée Centrée",
      description: "Ouvre une fenêtre de navigation privée puis centre la fenêtre à 75 %",
      macroType: "smart_action",
      playbackMode: "once",
      repeatCount: 1,
      coordMode: "relative_cursor",
      steps: [
        {
          id: `t_${Date.now()}_1`,
          type: "chord",
          keys: ["Ctrl", "Shift", "N"],
          delayMs: 40,
        },
        { id: `t_${Date.now()}_2`, type: "delay", ms: 500, delayMs: 0 },
        { id: `t_${Date.now()}_3`, type: "window_snap", snapMode: "center75", delayMs: 40 },
      ],
    }),
  },
  {
    label: "Vision + Prompt Architect",
    sub: "Capture contexte IA Kaona Flow",
    build: () => ({
      name: "Smart Action · Prompt Architect IA",
      description: "Active directement le Prompt Architect Antigravity de Kaona Flow",
      macroType: "smart_action",
      playbackMode: "once",
      repeatCount: 1,
      coordMode: "relative_cursor",
      steps: [
        {
          id: `t_${Date.now()}_1`,
          type: "kaona_speech",
          speechMode: "prompt_architect",
          delayMs: 30,
        },
      ],
    }),
  },
  {
    label: "Réunion & Mute Micro",
    sub: "Coupe le micro + Centre Win+A",
    build: () => ({
      name: "Smart Action · Coupe-Micro & Contrôle",
      description: "Bascule le mute matériel du micro CoreAudio et affiche le Centre Rapide",
      macroType: "smart_action",
      playbackMode: "once",
      repeatCount: 1,
      coordMode: "relative_cursor",
      steps: [
        { id: `t_${Date.now()}_1`, type: "system_action", actionId: "mic_mute", delayMs: 40 },
        { id: `t_${Date.now()}_2`, type: "delay", ms: 120, delayMs: 0 },
        { id: `t_${Date.now()}_3`, type: "system_action", actionId: "action_center", delayMs: 25 },
      ],
    }),
  },
];

export const MacroStudioTab: React.FC<MacroStudioTabProps> = ({
  macros,
  macroLive,
  locale,
  onSaveMacros,
}) => {
  const effLocale: SupportedLocale = locale || "en";
  const [selectedId, setSelectedId] = useState<string>(macros[0]?.id || "");
  const [isRecording, setIsRecording] = useState(false);
  const [recordMoves, setRecordMoves] = useState(false);
  const [liveRecCount, setLiveRecCount] = useState(0);
  const [dragStepIdx, setDragStepIdx] = useState<number | null>(null);
  // Kaona Kit confirm (s2·h3): once a live recording is saved, the Record button confirms
  // (green, drawn check, "Steps added"), then comes back. No sound: Stop already played toggle-off.
  const recordBtnRef = useRef<HTMLButtonElement | null>(null);
  const [recordedSteps, setRecordedSteps] = useState(0);
  useEffect(() => {
    if (!recordedSteps || isRecording) return;
    confirmWork(recordBtnRef.current, () => recordedSteps, { doneLabel: tp(effLocale, "macro.recordAdded") });
    setRecordedSteps(0);
  }, [recordedSteps, isRecording, effLocale]);

  const selectedMacro = macros.find((m) => m.id === selectedId) || macros[0] || null;

  // Kaona Kit 1.2.0: the macro list arrives in cascade (s3·a2; afterwards only new macros),
  // a deleted macro dissolves (s7·f1) and "Undo" puts it back (s6·a8). The latest props
  // are kept in refs so an Undo 5 s later never saves a stale list.
  const macroListRef = useRef<HTMLDivElement | null>(null);
  useKaonaCascade(macroListRef, macros.map((m) => m.id).join("|"));
  const macrosRef = useRef(macros);
  macrosRef.current = macros;
  const onSaveRef = useRef(onSaveMacros);
  onSaveRef.current = onSaveMacros;

  useEffect(() => {
    const unsubs = [
      wheelBridge.onEvent<{ count: number }>("macro:recordStep", (msg) => {
        setLiveRecCount(msg.count || 0);
      }),
      wheelBridge.onEvent<MacroStep[]>("macro:recordStopped", (rawSteps) => {
        setIsRecording(false);
        if (!selectedMacro || !Array.isArray(rawSteps)) return;
        const mType = selectedMacro.macroType || "recorded";
        const normalized: MacroStep[] = rawSteps.map((s, idx) => ({
          ...s,
          id: `rec_${Date.now()}_${idx}`,
          delayMs:
            mType === "no_delay"
              ? 15
              : mType === "fixed_delay"
              ? 21
              : typeof s.delayMs === "number"
              ? s.delayMs
              : 21,
        }));
        const next = macros.map((m) =>
          m.id === selectedMacro.id ? { ...m, steps: [...m.steps, ...normalized] } : m
        );
        onSaveMacros(next);
        if (normalized.length > 0) setRecordedSteps(normalized.length);
      }),
    ];
    return () => unsubs.forEach((u) => u());
  }, [macros, onSaveMacros, selectedMacro]);

  const updateCurrentMacro = (patch: Partial<MacroDefinition>) => {
    if (!selectedMacro) return;
    onSaveMacros(macros.map((m) => (m.id === selectedMacro.id ? { ...m, ...patch } : m)));
  };

  const createNewMacro = (mode: MacroCreationMode = "smart_action") => {
    const id = `macro_${Date.now()}`;
    const fresh: MacroDefinition = {
      id,
      name:
        mode === "smart_action"
          ? `Smart Action ${macros.length + 1}`
          : `Macro ${macros.length + 1}`,
      description:
        mode === "smart_action"
          ? "Workflow multi-étapes (Logiciel + Fenêtre + Système + Clavier)"
          : "Séquence clavier / souris personnalisée",
      macroType: mode,
      playbackMode: "once",
      repeatCount: 1,
      coordMode: "relative_cursor",
      steps:
        mode === "smart_action"
          ? [
              { id: `s_${Date.now()}_1`, type: "window_snap", snapMode: "left", delayMs: 40 },
              { id: `s_${Date.now()}_2`, type: "delay", ms: 200, delayMs: 0 },
              { id: `s_${Date.now()}_3`, type: "kaona_speech", speechMode: "handsfree", delayMs: 25 },
            ]
          : [
              {
                id: `s_${Date.now()}`,
                type: "chord",
                keys: ["Ctrl", "C"],
                delayMs: mode === "fixed_delay" ? 21 : 15,
              },
            ],
    };
    onSaveMacros([fresh, ...macros]);
    setSelectedId(id);
  };

  const addFromTemplate = (tplIndex: number) => {
    const tpl = SMART_ACTION_TEMPLATES[tplIndex];
    if (!tpl) return;
    const id = `smart_${Date.now()}`;
    const created: MacroDefinition = { id, ...tpl.build() };
    onSaveMacros([created, ...macros]);
    setSelectedId(id);
  };

  const deleteCurrentMacro = (btnEl?: HTMLElement | null) => {
    if (!selectedMacro || macros.length <= 1) {
      playKaonaSound("error");
      shakeElement(btnEl);
      return;
    }
    playKaonaSound("click");
    const removed = selectedMacro;
    const removedIndex = macros.findIndex((m) => m.id === removed.id);
    const listItem = macroListRef.current?.querySelector(`[data-macro-id="${CSS.escape(removed.id)}"]`) ?? null;
    dissolveThen(
      listItem,
      () => {
        const next = macrosRef.current.filter((m) => m.id !== removed.id);
        onSaveRef.current(next);
        setSelectedId(next[0]?.id || "");
        offerUndo({
          text: t(effLocale, "kit.macroDeleted").replace("{name}", trText(effLocale, removed.name)),
          actionLabel: t(effLocale, "kit.undo"),
          onUndo: () => {
            const now = macrosRef.current;
            if (now.some((m) => m.id === removed.id)) return;
            const restored = [...now];
            restored.splice(Math.min(Math.max(removedIndex, 0), restored.length), 0, removed);
            onSaveRef.current(restored);
            setSelectedId(removed.id);
          },
        });
      },
      { mode: "pop" }
    );
  };

  const normalizeDelays = (fixedMs: number, nextMode?: MacroCreationMode) => {
    if (!selectedMacro) return;
    updateCurrentMacro({
      ...(nextMode ? { macroType: nextMode } : {}),
      steps: selectedMacro.steps.map((s) =>
        s.type === "delay" ? s : { ...s, delayMs: fixedMs }
      ),
    });
  };

  const appendManualStep = (
    kind:
      | "kaona_speech"
      | "system_action"
      | "window_snap"
      | "launch"
      | "chord"
      | "snippet"
      | "click"
      | "pause"
  ) => {
    if (!selectedMacro) return;
    const id = `st_${Date.now()}`;
    let step: MacroStep;
    switch (kind) {
      case "kaona_speech":
        step = { id, type: "kaona_speech", speechMode: "handsfree", delayMs: 30 };
        break;
      case "system_action":
        step = { id, type: "system_action", actionId: "task_view", delayMs: 30 };
        break;
      case "window_snap":
        step = { id, type: "window_snap", snapMode: "left", delayMs: 40 };
        break;
      case "launch":
        step = { id, type: "launch", target: "https://example.com", delayMs: 60 };
        break;
      case "chord":
        step = { id, type: "chord", keys: ["Ctrl", "Shift", "P"], delayMs: 21 };
        break;
      case "snippet":
        step = { id, type: "text", text: "Texte dynamique ({date_fr}) — {clipboard}", delayMs: 20 };
        break;
      case "click":
        step = {
          id,
          type: "mouse_click",
          button: "left",
          relCursorX: 0,
          relCursorY: 0,
          delayMs: 25,
        };
        break;
      case "pause":
        step = { id, type: "delay", ms: 350, delayMs: 0 };
        break;
    }
    updateCurrentMacro({
      macroType:
        kind === "kaona_speech" ||
        kind === "system_action" ||
        kind === "window_snap" ||
        kind === "launch"
          ? "smart_action"
          : selectedMacro.macroType,
      steps: [...selectedMacro.steps, step],
    });
  };

  const describeStepBadge = (step: MacroStep) => {
    switch (step.type) {
      case "kaona_speech":
        return "Kaona Flow";
      case "system_action":
        return "Action Système";
      case "window_snap":
        return "Ancrer Fenêtre";
      case "launch":
        return "Lancer App / Script";
      case "chord":
        return "Raccourci Clavier";
      case "text":
        return "Texte / Snippet";
      case "delay":
        return `Pause · ${step.ms ?? step.delayMs} ms`;
      case "key_down":
        return `KeyDown · ${step.key || step.vk}`;
      case "key_up":
        return `KeyUp · ${step.key || step.vk}`;
      case "key_tap":
        return `Frappe · ${step.key}`;
      case "mouse_click":
        return `Clic souris (${step.button || "left"})`;
      case "mouse_down":
        return `Bouton appuyé (${step.button || "left"})`;
      case "mouse_up":
        return `Bouton relâché (${step.button || "left"})`;
      case "mouse_move":
        return `Déplacement (${step.relCursorX ?? step.x}, ${step.relCursorY ?? step.y})`;
      case "wheel_v":
        return `Molette V (${step.delta})`;
      case "wheel_h":
        return `Molette Pouce H (${step.delta})`;
    }
  };

  const macroTypeBadge = (m: MacroDefinition) => {
    switch (m.macroType) {
      case "smart_action":
        return tp(effLocale, "macro.modeSmart");
      case "fixed_delay":
        return tp(effLocale, "macro.modeFixed");
      case "no_delay":
        return tp(effLocale, "macro.modeNoDelay");
      default:
        return tp(effLocale, "macro.modeRecorded");
    }
  };

  const getCreationModeLabel = (id: MacroCreationMode) => {
    switch (id) {
      case "smart_action":
        return tp(effLocale, "macro.modeSmart");
      case "no_delay":
        return tp(effLocale, "macro.modeNoDelay");
      case "fixed_delay":
        return tp(effLocale, "macro.modeFixed");
      case "recorded":
        return tp(effLocale, "macro.modeRecorded");
    }
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
      {/* Left Column: Macro & Smart Actions Library + Templates */}
      <div className="lg:col-span-4 space-y-3">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-sm font-semibold text-[var(--k-fg)]">
              {tp(effLocale, "macro.sidebarTitle")} ({macros.length})
            </h2>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => createNewMacro("smart_action")}
              className="k-btn-accent px-2.5 py-1.5 rounded-xl text-xs font-medium flex items-center gap-1 cursor-pointer"
              title={tp(effLocale, "macro.modeSmart")}
            >
              <KaonaIcon name="Sparkles" size={13} />
              <span>Smart Action</span>
            </button>
            <button
              type="button"
              onClick={() => createNewMacro("fixed_delay")}
              className="px-2.5 py-1.5 rounded-xl bg-[var(--k-panel)] hover:bg-[var(--k-panel-2)] border border-[var(--k-line)] text-xs text-[var(--k-fg)] cursor-pointer"
              title={tp(effLocale, "macro.newBtn")}
            >
              + {tp(effLocale, "macro.newBtn")}
            </button>
          </div>
        </div>

        <div ref={macroListRef} className="space-y-2 max-h-[430px] overflow-y-auto pr-1">
          {macros.map((m) => {
            const active = selectedMacro?.id === m.id;
            const isRunningThis = macroLive.running && macroLive.macroId === m.id;
            return (
              <button
                key={m.id}
                data-macro-id={m.id}
                data-kcascade-key={m.id}
                type="button"
                onClick={() => setSelectedId(m.id)}
                className={`w-full p-3 rounded-xl border text-left transition cursor-pointer ${
                  active
                    ? "bg-[var(--k-panel-2)] border-[var(--k-accent)]"
                    : "bg-[var(--k-panel)] hover:bg-[var(--k-panel-2)] border-[var(--k-line)]"
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-[var(--k-fg)] truncate">
                    {trText(effLocale, m.name)}
                  </span>
                  {isRunningThis ? (
                    <span className="px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 text-[10px] font-mono">
                      #{macroLive.iteration}
                    </span>
                  ) : (
                    <span className="px-1.5 py-0.5 rounded bg-[var(--k-bg)] border border-[var(--k-line)] text-[9.5px] font-mono text-[var(--k-accent)] shrink-0">
                      {macroTypeBadge(m)}
                    </span>
                  )}
                </div>
                <div className="text-[11px] text-[var(--k-dim)] mt-1 line-clamp-2">
                  {trText(effLocale, m.description || `${m.steps.length}`)}
                </div>
                <div className="flex items-center gap-2 mt-1.5 text-[10px] font-mono text-[var(--k-muted)]">
                  <span>{m.steps.length}</span>
                  <span>·</span>
                  <span>{m.playbackMode}</span>
                </div>
              </button>
            );
          })}
        </div>

        {/* 1-Click Smart Action Templates (Logi Smart Actions style) */}
        <div className="k-card p-3.5 space-y-2">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--k-fg)]">
            <KaonaIcon name="Wand2" size={13} className="text-[var(--k-accent)]" />
            <span>{tp(effLocale, "macro.templatesTitle")}</span>
          </div>
          <div className="grid grid-cols-1 gap-1.5">
            {SMART_ACTION_TEMPLATES.map((tpl, i) => (
              <button
                key={tpl.label}
                type="button"
                onClick={() => addFromTemplate(i)}
                className="flex items-center justify-between px-2.5 py-2 rounded-lg bg-[var(--k-panel)] hover:bg-[var(--k-panel-2)] border border-[var(--k-line)] text-left cursor-pointer"
              >
                <div className="min-w-0">
                  <div className="text-xs font-medium text-[var(--k-fg)] truncate">{tpl.label}</div>
                  <div className="text-[10px] text-[var(--k-dim)] truncate">{tpl.sub}</div>
                </div>
                <KaonaIcon name="Plus" size={13} className="text-[var(--k-accent)] shrink-0 ml-2" />
              </button>
            ))}
          </div>
        </div>

        {/* Emergency Kill-Switch Info Card */}
        <div className="k-card p-3 space-y-1">
          <div className="flex items-center gap-2 text-xs font-medium text-[var(--k-fg)]">
            <KaonaIcon name="Zap" size={13} className="text-[var(--k-accent)]" />
            <span>Esc / Pause</span>
          </div>
          <p className="text-[11px] text-[var(--k-dim)] leading-relaxed">
            {tp(effLocale, "macro.stopRun")}
          </p>
        </div>
      </div>

      {/* Right Column: Creation Mode + Recorder + Smart Action Builder */}
      {selectedMacro && (
        <div className="lg:col-span-8 space-y-4">
          <div className="k-card p-4 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--k-line)] pb-3">
              <div className="flex-1 min-w-[220px]">
                <input
                  type="text"
                  value={selectedMacro.name}
                  onChange={(e) => updateCurrentMacro({ name: e.target.value })}
                  className="w-full text-sm font-semibold bg-transparent text-[var(--k-fg)] focus:outline-none border-b border-transparent focus:border-[var(--k-accent)] pb-0.5"
                />
                <input
                  type="text"
                  value={selectedMacro.description || ""}
                  onChange={(e) => updateCurrentMacro({ description: e.target.value })}
                  placeholder="..."
                  className="w-full text-xs bg-transparent text-[var(--k-dim)] focus:outline-none mt-1"
                />
              </div>

              <div className="flex items-center gap-2">
                {macroLive.running ? (
                  <button
                    type="button"
                    onClick={() => {
                      playKaonaSound("toggle-off");
                      wheelBridge.stopMacro();
                    }}
                    className="px-3.5 py-2 rounded-xl bg-rose-500/20 border border-rose-400 text-rose-200 text-xs font-medium flex items-center gap-1.5 cursor-pointer"
                  >
                    <KaonaIcon name="X" size={14} />
                    <span>
                      {tp(effLocale, "macro.stopRun")} ({macroLive.iteration})
                    </span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      playKaonaSound("toggle-on");
                      wheelBridge.runMacro(selectedMacro);
                    }}
                    className="k-btn-accent px-3.5 py-2 rounded-xl text-xs font-medium flex items-center gap-1.5 cursor-pointer"
                  >
                    <KaonaIcon name="Play" size={14} />
                    <span>{tp(effLocale, "macro.runTest")}</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={(e) => deleteCurrentMacro(e.currentTarget)}
                  className="p-2 rounded-xl bg-[var(--k-panel)] hover:bg-[var(--k-panel-2)] border border-[var(--k-line)] text-[var(--k-dim)] hover:text-rose-400 cursor-pointer"
                  title={tp(effLocale, "macro.deleteMacro")}
                >
                  <KaonaIcon name="Trash2" size={15} />
                </button>
              </div>
            </div>

            {/* 4 Logi Options+ Macro Creation Modes */}
            <div>
              <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-2">
                {MACRO_CREATION_MODES.map((cm) => {
                  const isSel = (selectedMacro.macroType || "recorded") === cm.id;
                  return (
                    <button
                      key={cm.id}
                      type="button"
                      onClick={() => {
                        if (cm.id === "no_delay") normalizeDelays(15, "no_delay");
                        else if (cm.id === "fixed_delay") normalizeDelays(21, "fixed_delay");
                        else updateCurrentMacro({ macroType: cm.id });
                      }}
                      className={`p-2.5 rounded-xl border text-left cursor-pointer transition ${
                        isSel
                          ? "k-btn-accent"
                          : "bg-[var(--k-panel)] hover:bg-[var(--k-panel-2)] border-[var(--k-line)]"
                      }`}
                    >
                      <div className="text-xs font-semibold text-[var(--k-fg)] truncate">
                        {getCreationModeLabel(cm.id)}
                      </div>
                      <div className="text-[10px] text-[var(--k-dim)] mt-0.5 line-clamp-2">
                        {effLocale === "fr" ? cm.sub : getCreationModeLabel(cm.id)}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Playback & Coordinate Settings */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <GlassSelect
                  value={selectedMacro.playbackMode}
                  onChange={(e) =>
                    updateCurrentMacro({ playbackMode: e.target.value as MacroPlaybackMode })
                  }
                  className="w-full"
                >
                  <option value="once">{tp(effLocale, "macro.playbackOnce")}</option>
                  <option value="repeat_n">{tp(effLocale, "macro.playbackRepeat")}</option>
                  <option value="while_held">{tp(effLocale, "macro.playbackHeld")}</option>
                  <option value="toggle_loop">{tp(effLocale, "macro.playbackToggle")}</option>
                </GlassSelect>
              </div>

              {selectedMacro.playbackMode === "repeat_n" && (
                <div>
                  <input
                    type="number"
                    min={1}
                    max={999}
                    value={selectedMacro.repeatCount}
                    onChange={(e) =>
                      updateCurrentMacro({ repeatCount: Math.max(1, Number(e.target.value) || 1) })
                    }
                    className="w-full h-9 px-3 rounded-lg bg-[var(--k-panel)] border border-[var(--k-line)] text-xs font-mono text-[var(--k-fg)]"
                  />
                </div>
              )}

              <div>
                <GlassSelect
                  value={selectedMacro.coordMode}
                  onChange={(e) =>
                    updateCurrentMacro({ coordMode: e.target.value as MacroCoordMode })
                  }
                  className="w-full"
                >
                  <option value="relative_cursor">{tp(effLocale, "macro.coordCursor")}</option>
                  <option value="relative_window">{tp(effLocale, "macro.coordWindow")}</option>
                  <option value="absolute">{tp(effLocale, "macro.coordAbsolute")}</option>
                </GlassSelect>
              </div>
            </div>

            {/* Live Hardware Recorder Banner */}
            <div className="p-3 rounded-xl bg-[var(--k-panel)] border border-[var(--k-line)] flex flex-wrap items-center justify-between gap-3">
              <div className="space-y-1">
                <div className="text-xs font-medium text-[var(--k-fg)] flex items-center gap-2">
                  <span>{tp(effLocale, "macro.recordLive")}</span>
                  {isRecording && (
                    <span className="px-2 py-0.5 rounded-full bg-rose-500/20 text-rose-300 text-[10px] font-mono">
                      REC · {liveRecCount} (F12)
                    </span>
                  )}
                </div>
                <label className="flex items-center gap-2 text-[11px] text-[var(--k-dim)] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={recordMoves}
                    onChange={(e) => setRecordMoves(e.target.checked)}
                  />
                  <span>{tp(effLocale, "macro.recordMoves")}</span>
                </label>
              </div>

              {!isRecording ? (
                <button
                  ref={recordBtnRef}
                  type="button"
                  data-macro-record="1"
                  onClick={() => {
                    playKaonaSound("toggle-on");
                    setLiveRecCount(0);
                    setIsRecording(true);
                    wheelBridge.startMacroRecording(recordMoves);
                  }}
                  className="k-btn-accent px-3.5 py-2 rounded-xl text-xs font-medium flex items-center gap-2 cursor-pointer"
                >
                  <span className="w-2 h-2 rounded-full bg-current" />
                  <span>{tp(effLocale, "macro.recordLive")}</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    playKaonaSound("toggle-off");
                    wheelBridge.stopMacroRecording();
                  }}
                  className="px-3.5 py-2 rounded-xl bg-rose-500/25 border border-rose-400 text-rose-200 text-xs font-medium cursor-pointer"
                >
                  {tp(effLocale, "macro.stopRecord")} (F12)
                </button>
              )}
            </div>

            {/* Smart Action & Macro Step Insertion Toolbar */}
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[11px] text-[var(--k-dim)]">
                  {tp(effLocale, "macro.stepsTimeline")} :
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => normalizeDelays(21, "fixed_delay")}
                    className="px-2 py-1 rounded-lg bg-[var(--k-panel)] hover:bg-[var(--k-panel-2)] border border-[var(--k-line)] text-[10.5px] text-[var(--k-muted)] font-mono cursor-pointer"
                  >
                    21 ms
                  </button>
                  <button
                    type="button"
                    onClick={() => normalizeDelays(15, "no_delay")}
                    className="px-2 py-1 rounded-lg bg-[var(--k-panel)] hover:bg-[var(--k-panel-2)] border border-[var(--k-line)] text-[10.5px] text-[var(--k-accent)] font-mono cursor-pointer"
                  >
                    15 ms
                  </button>
                  <button
                    type="button"
                    onClick={() => updateCurrentMacro({ steps: [] })}
                    className="px-2 py-1 rounded-lg bg-[var(--k-panel)] hover:bg-[var(--k-panel-2)] border border-[var(--k-line)] text-[10.5px] text-[var(--k-dim)] cursor-pointer"
                  >
                    {tp(effLocale, "macro.clearSteps")}
                  </button>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => appendManualStep("kaona_speech")}
                  className="px-2.5 py-1.5 rounded-lg bg-[var(--k-panel)] hover:bg-[var(--k-panel-2)] border border-[var(--k-line)] text-xs text-[var(--k-accent)] font-medium cursor-pointer"
                >
                  + {tp(effLocale, "macro.addStepSpeech")}
                </button>
                <button
                  type="button"
                  onClick={() => appendManualStep("system_action")}
                  className="px-2.5 py-1.5 rounded-lg bg-[var(--k-panel)] hover:bg-[var(--k-panel-2)] border border-[var(--k-line)] text-xs text-[var(--k-fg)] cursor-pointer"
                >
                  + {tp(effLocale, "macro.addStepSystem")}
                </button>
                <button
                  type="button"
                  onClick={() => appendManualStep("window_snap")}
                  className="px-2.5 py-1.5 rounded-lg bg-[var(--k-panel)] hover:bg-[var(--k-panel-2)] border border-[var(--k-line)] text-xs text-[var(--k-fg)] cursor-pointer"
                >
                  + {tp(effLocale, "macro.addStepSnap")}
                </button>
                <button
                  type="button"
                  onClick={() => appendManualStep("launch")}
                  className="px-2.5 py-1.5 rounded-lg bg-[var(--k-panel)] hover:bg-[var(--k-panel-2)] border border-[var(--k-line)] text-xs text-[var(--k-fg)] cursor-pointer"
                >
                  + {tp(effLocale, "macro.addStepLaunch")}
                </button>
                <button
                  type="button"
                  onClick={() => appendManualStep("chord")}
                  className="px-2.5 py-1.5 rounded-lg bg-[var(--k-panel)] hover:bg-[var(--k-panel-2)] border border-[var(--k-line)] text-xs text-[var(--k-fg)] cursor-pointer"
                >
                  + {tp(effLocale, "macro.addStepChord")}
                </button>
                <button
                  type="button"
                  onClick={() => appendManualStep("snippet")}
                  className="px-2.5 py-1.5 rounded-lg bg-[var(--k-panel)] hover:bg-[var(--k-panel-2)] border border-[var(--k-line)] text-xs text-[var(--k-fg)] cursor-pointer"
                >
                  + {tp(effLocale, "macro.addStepText")}
                </button>
                <button
                  type="button"
                  onClick={() => appendManualStep("click")}
                  className="px-2.5 py-1.5 rounded-lg bg-[var(--k-panel)] hover:bg-[var(--k-panel-2)] border border-[var(--k-line)] text-xs text-[var(--k-fg)] cursor-pointer"
                >
                  + {tp(effLocale, "macro.addStepClick")}
                </button>
                <button
                  type="button"
                  onClick={() => appendManualStep("pause")}
                  className="px-2.5 py-1.5 rounded-lg bg-[var(--k-panel)] hover:bg-[var(--k-panel-2)] border border-[var(--k-line)] text-xs text-[var(--k-fg)] cursor-pointer"
                >
                  + {tp(effLocale, "macro.addStepDelay")}
                </button>
              </div>
            </div>

            {/* Drag & Drop Visual Step Timeline */}
            <div className="space-y-1.5 max-h-[360px] overflow-y-auto pr-1">
              {selectedMacro.steps.length === 0 ? (
                <div className="py-10 text-center text-xs text-[var(--k-dim)]">
                  {tp(effLocale, "macro.emptyStepsHint")}
                </div>
              ) : (
                selectedMacro.steps.map((step, idx) => (
                  <div
                    key={step.id}
                    draggable
                    onDragStart={() => setDragStepIdx(idx)}
                    onDragOver={(e) => e.preventDefault()}
                    onDrop={() => {
                      if (dragStepIdx === null || dragStepIdx === idx) return;
                      const copy = [...selectedMacro.steps];
                      const [moved] = copy.splice(dragStepIdx, 1);
                      copy.splice(idx, 0, moved);
                      setDragStepIdx(null);
                      updateCurrentMacro({ steps: copy });
                    }}
                    className="flex flex-wrap items-center justify-between gap-2 p-2.5 rounded-xl bg-[var(--k-panel)] hover:bg-[var(--k-panel-2)] border border-[var(--k-line)] cursor-grab"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="w-6 text-center font-mono text-[11px] text-[var(--k-dim)]">
                        #{idx + 1}
                      </span>
                      <span className="text-xs font-medium text-[var(--k-fg)]">
                        {describeStepBadge(step)}
                      </span>
                    </div>

                    {/* Inline step value editors */}
                    {step.type === "kaona_speech" && (
                      <GlassSelect
                        value={step.speechMode || "handsfree"}
                        onChange={(e) => {
                          const copy = [...selectedMacro.steps];
                          copy[idx] = { ...step, speechMode: e.target.value as KaonaSpeechMode };
                          updateCurrentMacro({ steps: copy });
                        }}
                        className="w-52"
                      >
                        <option value="handsfree">Dictée Mains Libres</option>
                        <option value="ptt">Dictée PTT (RightCtrl)</option>
                        <option value="vision_aware">Vision-Aware (Alt+!)</option>
                        <option value="prompt_architect">Prompt Architect (Alt+Shift+A)</option>
                        <option value="command_rewrite">Réécriture IA (Alt+:)</option>
                        <option value="quick_rephrase">Reformulation (Alt+;)</option>
                        <option value="paste_last">Coller Dernière Dictée</option>
                      </GlassSelect>
                    )}

                    {step.type === "system_action" && (
                      <GlassSelect
                        value={step.actionId || "task_view"}
                        onChange={(e) => {
                          const copy = [...selectedMacro.steps];
                          copy[idx] = { ...step, actionId: e.target.value as SystemActionId };
                          updateCurrentMacro({ steps: copy });
                        }}
                        className="w-52"
                      >
                        <option value="task_view">Vue des Tâches (Win+Tab)</option>
                        <option value="cast_connect">Cast & Bluetooth (Win+K)</option>
                        <option value="action_center">Centre de Contrôle (Win+A)</option>
                        <option value="mic_mute">Couper / Activer Micro</option>
                        <option value="screen_snip">Capture d’écran (Win+Shift+S)</option>
                        <option value="emoji_panel">Emojis (Win+;)</option>
                        <option value="desktop_left">Bureau Gauche</option>
                        <option value="desktop_right">Bureau Droite</option>
                        <option value="desktop_new">Nouveau Bureau</option>
                        <option value="show_desktop">Afficher Bureau (Win+D)</option>
                        <option value="lock_pc">Verrouiller PC (Win+L)</option>
                      </GlassSelect>
                    )}

                    {step.type === "window_snap" && (
                      <GlassSelect
                        value={step.snapMode || "left"}
                        onChange={(e) => {
                          const copy = [...selectedMacro.steps];
                          copy[idx] = { ...step, snapMode: e.target.value as SnapMode };
                          updateCurrentMacro({ steps: copy });
                        }}
                        className="w-48"
                      >
                        <option value="left">Moitié Gauche (50 %)</option>
                        <option value="right">Moitié Droite (50 %)</option>
                        <option value="center75">Centrer 75 %</option>
                        <option value="maximize">Maximiser</option>
                        <option value="next_monitor">Autre Écran</option>
                        <option value="tl">Quart Haut-Gauche</option>
                        <option value="tr">Quart Haut-Droite</option>
                        <option value="bl">Quart Bas-Gauche</option>
                        <option value="br">Quart Bas-Droite</option>
                      </GlassSelect>
                    )}

                    {step.type === "text" && (
                      <input
                        type="text"
                        value={step.text || ""}
                        onChange={(e) => {
                          const copy = [...selectedMacro.steps];
                          copy[idx] = { ...step, text: e.target.value };
                          updateCurrentMacro({ steps: copy });
                        }}
                        className="w-60 px-2 py-1 rounded bg-[var(--k-bg)] border border-[var(--k-line)] text-xs font-mono text-[var(--k-fg)]"
                        placeholder="{clipboard}, {date}..."
                      />
                    )}

                    {step.type === "chord" && (
                      <input
                        type="text"
                        value={(step.keys || []).join("+")}
                        onChange={(e) => {
                          const copy = [...selectedMacro.steps];
                          copy[idx] = {
                            ...step,
                            keys: e.target.value
                              .split("+")
                              .map((k) => k.trim())
                              .filter(Boolean),
                          };
                          updateCurrentMacro({ steps: copy });
                        }}
                        className="w-40 px-2 py-1 rounded bg-[var(--k-bg)] border border-[var(--k-line)] text-xs font-mono text-[var(--k-accent)]"
                        placeholder="Ctrl+Shift+T"
                      />
                    )}

                    {step.type === "launch" && (
                      <div className="flex items-center gap-1">
                        <input
                          type="text"
                          value={step.target || ""}
                          onChange={(e) => {
                            const copy = [...selectedMacro.steps];
                            copy[idx] = { ...step, target: e.target.value };
                            updateCurrentMacro({ steps: copy });
                          }}
                          className="w-48 px-2 py-1 rounded bg-[var(--k-bg)] border border-[var(--k-line)] text-xs font-mono text-[var(--k-fg)]"
                          placeholder="Chemin .exe / .bat / URL"
                        />
                        <button
                          type="button"
                          onClick={async () => {
                            const picked = await wheelBridge.pickFileOrFolder("exe");
                            if (picked) {
                              const copy = [...selectedMacro.steps];
                              copy[idx] = { ...step, target: picked };
                              updateCurrentMacro({ steps: copy });
                            }
                          }}
                          className="px-2 py-1 rounded bg-[var(--k-bg)] border border-[var(--k-line)] text-[10px] text-[var(--k-muted)] cursor-pointer"
                        >
                          …
                        </button>
                      </div>
                    )}

                    {/* Step Delay ms */}
                    <div className="flex items-center gap-1.5 ml-auto">
                      <span className="text-[10px] text-[var(--k-dim)]">Délai</span>
                      <input
                        type="number"
                        min={0}
                        max={60000}
                        value={step.type === "delay" ? step.ms ?? 100 : step.delayMs}
                        onChange={(e) => {
                          const v = Math.max(0, Number(e.target.value) || 0);
                          const copy = [...selectedMacro.steps];
                          copy[idx] =
                            step.type === "delay" ? { ...step, ms: v } : { ...step, delayMs: v };
                          updateCurrentMacro({ steps: copy });
                        }}
                        className="w-16 px-2 py-1 rounded bg-[var(--k-bg)] border border-[var(--k-line)] text-xs font-mono text-right text-[var(--k-fg)]"
                      />
                      <span className="text-[10px] font-mono text-[var(--k-dim)]">ms</span>
                      <button
                        type="button"
                        onClick={() => {
                          const copy = selectedMacro.steps.filter((_, i) => i !== idx);
                          updateCurrentMacro({ steps: copy });
                        }}
                        className="p-1 text-[var(--k-dim)] hover:text-rose-400 cursor-pointer"
                      >
                        <KaonaIcon name="X" size={13} />
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
