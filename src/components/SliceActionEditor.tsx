import React, { useEffect, useMemo, useRef, useState } from "react";
import { safeIconSrc } from "../core/safeImage";
import type {
  ArcSliderKind,
  AudioDevicesState,
  BluetoothDeviceInfo,
  DynamicSubFanKind,
  InstalledAppEntry,
  KaonaEcosystemApp,
  MacroDefinition,
  SubSliceItem,
  SupportedLocale,
  WheelAction,
  WheelSlice,
} from "../types/wheel";
import { wheelBridge } from "../bridge/wheelBridge";
import { ICON_NAMES, KaonaIcon } from "../core/icons";
import { trText } from "../core/i18n";
import { tp } from "../core/i18nPanels";
import { useKaonaCascade } from "../core/useKaonaKit";
import { HighlightText } from "./HighlightText";
import {
  ACTION_CATALOG,
  ACTION_CATEGORIES,
  inferSliceMetadata,
  type ActionCategoryId,
  type CatalogActionItem,
} from "../core/actionCatalog";

interface SliceActionEditorProps {
  slice: WheelSlice;
  macros: MacroDefinition[];
  kaonaApps: KaonaEcosystemApp[];
  locale?: SupportedLocale;
  onOpenSubWheel?: () => void;
  onChange: (updated: WheelSlice) => void;
}

function buildPresetFolderSlices(presetKind: "captures" | "windows" | "audio" | "ai" | "empty"): WheelSlice[] {
  const byCategory = (cat: ActionCategoryId, limit: number) =>
    ACTION_CATALOG.filter((it) => it.category === cat)
      .slice(0, limit)
      .map((it, idx) => ({
        id: `sub_${presetKind}_${Date.now()}_${idx}`,
        label: it.label,
        subtitle: it.subtitle,
        icon: it.icon,
        action: it.action,
      }));

  if (presetKind === "captures") return byCategory("capture", 6);
  if (presetKind === "windows") return byCategory("nav", 6);
  if (presetKind === "audio") return byCategory("audio", 6);
  if (presetKind === "ai") {
    const speech = byCategory("speech", 3);
    const ai = byCategory("ai", 3);
    return [...speech, ...ai];
  }
  return Array.from({ length: 6 }, (_, idx) => ({
    id: `sub_blank_${Date.now()}_${idx}`,
    label: `Action ${idx + 1}`,
    subtitle: "Ctrl + C",
    icon: "Sparkles",
    action: { type: "shortcut", keys: ["Ctrl", "C"] } as WheelAction,
  }));
}

function detectCategoryForAction(action: WheelAction): ActionCategoryId {
  switch (action.type) {
    case "sub_wheel":
      return "sub_wheel";
    case "window_snap":
    case "focus_window":
      return "nav";
    case "system_action":
      if (
        [
          "task_view",
          "switch_apps",
          "app_switcher_menu",
          "show_desktop",
          "minimize_all",
          "restore_minimized",
          "desktop_left",
          "desktop_right",
          "desktop_new",
          "desktop_close",
        ].includes(action.actionId)
      ) {
        return "nav";
      }
      if (action.actionId === "mic_mute") return "audio";
      return "system";
    case "audio_device":
    case "audio_mute_toggle":
    case "media":
    case "app_audio":
      return "audio";
    case "kaona_capture":
    case "color_picker":
    case "file_quick_action":
      return "capture";
    case "scene":
    case "mouse_dpi":
    case "bluetooth_device":
      return "system";
    case "kaona_speech":
      return "speech";
    case "ai_agent":
      return "ai";
    case "creative_action":
      return "creative";
    case "tool_open":
    case "kaona_bridge":
    case "open_target":
      return "apps";
    default:
      return "custom";
  }
}

export const SliceActionEditor: React.FC<SliceActionEditorProps> = ({
  slice,
  macros,
  kaonaApps,
  locale = "en",
  onOpenSubWheel,
  onChange,
}) => {
  const effLocale: SupportedLocale = locale || "en";
  const [searchQuery, setSearchQuery] = useState("");
  const [activeCategory, setActiveCategory] = useState<ActionCategoryId>(() =>
    detectCategoryForAction(slice.action)
  );
  const [customizeOpen, setCustomizeOpen] = useState(false);
  const [showIconPicker, setShowIconPicker] = useState(false);
  const [iconFilter, setIconFilter] = useState("");

  // Custom shortcut / app / sub-fan state
  const [recordingChord, setRecordingChord] = useState(false);
  const [installedApps, setInstalledApps] = useState<InstalledAppEntry[]>([]);
  const [loadingApps, setLoadingApps] = useState(false);
  const [appFilter, setAppFilter] = useState("");
  const [customTargetKind, setCustomTargetKind] = useState<"app" | "folder" | "file" | "url" | "cli">(
    slice.action.type === "open_target" && slice.action.targetKind !== "special_folder"
      ? slice.action.targetKind
      : "app"
  );
  const [audioDevices, setAudioDevices] = useState<AudioDevicesState>({ outputs: [], inputs: [] });
  const [bluetoothDevices, setBluetoothDevices] = useState<BluetoothDeviceInfo[]>([]);
  const [refreshingBluetooth, setRefreshingBluetooth] = useState(false);
  const [fanSearch, setFanSearch] = useState("");

  const loadBluetooth = () => {
    setRefreshingBluetooth(true);
    wheelBridge
      .listBluetoothDevices()
      .then((d) => {
        if (Array.isArray(d)) setBluetoothDevices(d);
      })
      .catch(() => {})
      .finally(() => setRefreshingBluetooth(false));
  };

  // Sync category tab when user selects a different slice on the wheel
  useEffect(() => {
    setActiveCategory(detectCategoryForAction(slice.action));
  }, [slice.id, slice.action.type]);

  // Preload audio & bluetooth endpoints & installed apps when needed
  useEffect(() => {
    wheelBridge
      .listAudioDevices()
      .then((d) => setAudioDevices(d || { outputs: [], inputs: [] }))
      .catch(() => {});
    loadBluetooth();
  }, []);

  // Asked once per editor: an empty answer (no app found, the web demo, an error)
  // used to re-run this effect and ask again in a loop, which froze the window
  // as soon as the search had two characters.
  const appsRequestedRef = useRef(false);
  useEffect(() => {
    const needsApps =
      activeCategory === "apps" ||
      searchQuery.trim().length >= 2 ||
      slice.pushPast?.mode === "sub_fan";
    if (needsApps && installedApps.length === 0 && !loadingApps && !appsRequestedRef.current) {
      appsRequestedRef.current = true;
      setLoadingApps(true);
      wheelBridge
        .listInstalledApps(false)
        .then((list) => setInstalledApps(list || []))
        .finally(() => setLoadingApps(false));
    }
  }, [activeCategory, searchQuery, slice.pushPast?.mode, installedApps.length, loadingApps]);

  // Apply an action with automatic icon, title & subtitle assignment!
  const applyCatalogItem = (item: CatalogActionItem) => {
    onChange({
      ...slice,
      label: item.label,
      subtitle: item.subtitle,
      icon: item.icon,
      customIconUrl: undefined,
      action: item.action,
      pushPast: item.presetPushPast !== undefined ? item.presetPushPast : slice.pushPast,
    });
    if (searchQuery) setSearchQuery("");
  };

  const applyDirectAction = (
    nextAction: WheelAction,
    override?: { label?: string; subtitle?: string; icon?: string; customIconUrl?: string }
  ) => {
    const auto = inferSliceMetadata(nextAction);
    onChange({
      ...slice,
      label: (override?.label || auto.label).slice(0, 20),
      subtitle: (override?.subtitle || auto.subtitle).slice(0, 28),
      icon: override?.icon || auto.icon,
      customIconUrl: override?.customIconUrl,
      action: nextAction,
    });
  };

  // Global search across Catalog + Macros + Audio Devices + Installed Apps
  const globalSearchResults = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return null;
    const tokens = q.split(/\s+/).filter(Boolean);

    const matchesTokens = (haystack: string) => {
      const low = haystack.toLowerCase();
      return tokens.every((t) => low.includes(t));
    };

    const catalogHits = ACTION_CATALOG.filter((item) =>
      matchesTokens(`${item.label} ${item.subtitle} ${item.description} ${item.keywords.join(" ")}`)
    );

    const macroHits = macros.filter((m) =>
      matchesTokens(`${m.name} ${m.description || ""} macro smart action`)
    );

    const audioHits = [...audioDevices.outputs, ...audioDevices.inputs].filter((d) =>
      matchesTokens(`${d.name} audio sortie micro casque enceinte`)
    );

    const bluetoothHits = bluetoothDevices.filter((d) =>
      matchesTokens(`${d.name} bluetooth sans fil casque ecouteurs`)
    );

    const appHits = installedApps
      .filter((a) => matchesTokens(`${a.name} ${a.exeName} application lancer ouvrir`))
      .slice(0, 8);

    return {
      catalogHits,
      macroHits,
      audioHits,
      bluetoothHits,
      appHits,
      total:
        catalogHits.length +
        macroHits.length +
        audioHits.length +
        bluetoothHits.length +
        appHits.length,
    };
  }, [searchQuery, macros, audioDevices, bluetoothDevices, installedApps]);

  const categoryItems = useMemo(
    () => ACTION_CATALOG.filter((it) => it.category === activeCategory),
    [activeCategory]
  );

  const handleKeyRecordDown = (e: React.KeyboardEvent) => {
    if (!recordingChord) return;
    e.preventDefault();
    e.stopPropagation();

    const ignore = new Set(["Control", "Shift", "Alt", "Meta"]);
    if (ignore.has(e.key)) return;

    const keys: string[] = [];
    if (e.ctrlKey) keys.push("Ctrl");
    if (e.altKey) keys.push("Alt");
    if (e.shiftKey) keys.push("Shift");
    if (e.metaKey) keys.push("Win");

    let mainKey = e.key;
    if (mainKey === " ") mainKey = "Space";
    else if (mainKey.startsWith("Arrow")) mainKey = mainKey.replace("Arrow", "");
    else if (mainKey.length === 1) mainKey = mainKey.toUpperCase();

    keys.push(mainKey);
    setRecordingChord(false);
    const chord = keys.join("+");
    applyDirectAction(
      { type: "shortcut", keys },
      { label: chord, subtitle: "Raccourci clavier", icon: "Keyboard" }
    );
  };

  const isActionSelected = (candidate: WheelAction) => {
    if (slice.action.type !== candidate.type) return false;
    if (slice.action.type === "mouse_dpi" && candidate.type === "mouse_dpi") {
      if (slice.action.operation !== candidate.operation) return false;
      if (slice.action.operation === "set_preset") return slice.action.presetId === candidate.presetId;
      if (slice.action.operation === "set_custom") return slice.action.customDpi === candidate.customDpi;
      return true;
    }
    if (slice.action.type === "bluetooth_device" && candidate.type === "bluetooth_device") {
      return (slice.action.deviceName || "") === (candidate.deviceName || "");
    }
    return JSON.stringify(slice.action) === JSON.stringify(candidate);
  };

  const filteredIcons = ICON_NAMES.filter((n) =>
    n.toLowerCase().includes(iconFilter.trim().toLowerCase())
  );

  const filteredInstalledApps = installedApps
    .filter(
      (a) =>
        !appFilter.trim() ||
        a.name.toLowerCase().includes(appFilter.trim().toLowerCase()) ||
        a.exeName.toLowerCase().includes(appFilter.trim().toLowerCase())
    )
    .slice(0, 24);

  // Kaona Kit 1.2.0 search (s3·a2, s15·s1): results arrive one after the other
  // (only the new ones while typing), and the marker passes over the words found.
  const catalogHitsRef = useRef<HTMLDivElement | null>(null);
  const appsListRef = useRef<HTMLDivElement | null>(null);
  useKaonaCascade(catalogHitsRef, globalSearchResults ? globalSearchResults.catalogHits.map((i) => i.id).join("|") : "");
  useKaonaCascade(appsListRef, appFilter.trim() ? filteredInstalledApps.map((a) => a.targetPath).join("|") : "");

  const fanCandidateItems = useMemo(() => {
    const q = fanSearch.trim().toLowerCase();
    if (!q) return ACTION_CATALOG.slice(0, 12);
    return ACTION_CATALOG.filter((it) =>
      `${it.label} ${it.subtitle} ${it.keywords.join(" ")}`.toLowerCase().includes(q)
    ).slice(0, 14);
  }, [fanSearch]);

  return (
    <div className="k-card p-4 space-y-4">
      {/* ─── 1. COMPACT AUTO-ASSIGNED SLICE HEADER + OPTIONAL CUSTOMIZE TOGGLE ─── */}
      <div className="flex flex-wrap items-center justify-between gap-3 p-3 rounded-xl bg-[var(--k-panel)] border border-[var(--k-line-strong)]">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-10 h-10 rounded-xl bg-[var(--k-panel-2)] border border-[var(--k-line)] flex items-center justify-center shrink-0">
            {slice.customIconUrl ? (
              <img src={safeIconSrc(slice.customIconUrl)} alt="" className="w-5 h-5 object-contain" />
            ) : (
              <KaonaIcon name={slice.icon} size={19} className="text-[var(--k-accent)]" />
            )}
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="text-sm font-semibold text-[var(--k-fg)] truncate">
                {trText(effLocale, slice.label)}
              </span>
              <span className="px-1.5 py-0.5 rounded bg-[var(--k-bg)] border border-[var(--k-line)] text-[9.5px] font-mono text-[var(--k-dim)]">
                Auto
              </span>
            </div>
            <div className="text-xs text-[var(--k-dim)] truncate">
              {trText(effLocale, slice.subtitle) || tp(effLocale, "editor.sliceHeader")}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {slice.action.type === "sub_wheel" && onOpenSubWheel && (
            <button
              type="button"
              onClick={onOpenSubWheel}
              className="px-2.5 py-1.5 rounded-lg bg-[var(--k-accent)]/15 border border-[var(--k-accent)] text-xs font-medium text-[var(--k-accent)] flex items-center gap-1.5 cursor-pointer transition"
            >
              <KaonaIcon name="FolderOpen" size={12} />
              <span>{tp(effLocale, "wheel.openSubWheel")}</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => setCustomizeOpen((v) => !v)}
            className={`px-2.5 py-1.5 rounded-lg border text-xs flex items-center gap-1.5 cursor-pointer transition ${
              customizeOpen
                ? "bg-[var(--k-panel-2)] border-[var(--k-accent)] text-[var(--k-fg)]"
                : "bg-[var(--k-bg)] hover:bg-[var(--k-panel-2)] border-[var(--k-line)] text-[var(--k-muted)]"
            }`}
          >
            <KaonaIcon name="Pencil" size={12} />
            <span>{tp(effLocale, "wheel.editModeBtn")}</span>
          </button>

          {slice.action.type !== "sub_wheel" && (
            <button
              type="button"
              onClick={() => wheelBridge.executeAction(slice.action)}
              className="k-btn-accent px-3 py-1.5 rounded-lg text-xs font-medium flex items-center gap-1.5 cursor-pointer"
            >
              <KaonaIcon name="Play" size={12} />
              <span>{tp(effLocale, "macro.runTest")}</span>
            </button>
          )}
        </div>
      </div>

      {/* Optional Manual Override Drawer (Hidden by default so UI stays super clean!) */}
      {customizeOpen && (
        <div className="p-3 rounded-xl bg-[var(--k-panel)] border border-[var(--k-line)] space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5">
            <div className="sm:col-span-4">
              <label className="block text-[10.5px] text-[var(--k-dim)] mb-1">
                {tp(effLocale, "editor.chooseIcon")}
              </label>
              <button
                type="button"
                onClick={() => setShowIconPicker((v) => !v)}
                className="w-full h-9 px-3 rounded-lg bg-[var(--k-bg)] hover:bg-[var(--k-panel-2)] border border-[var(--k-line)] flex items-center justify-between text-xs cursor-pointer"
              >
                <div className="flex items-center gap-2 truncate">
                  <KaonaIcon name={slice.icon} size={15} className="text-[var(--k-accent)]" />
                  <span className="truncate text-[var(--k-muted)]">{slice.icon}</span>
                </div>
                <KaonaIcon name="Sliders" size={12} className="text-[var(--k-dim)]" />
              </button>
            </div>
            <div className="sm:col-span-4">
              <label className="block text-[10.5px] text-[var(--k-dim)] mb-1">
                {tp(effLocale, "editor.tileLabel")}
              </label>
              <input
                type="text"
                value={slice.label}
                onChange={(e) => onChange({ ...slice, label: e.target.value })}
                className="w-full h-9 px-3 rounded-lg bg-[var(--k-bg)] border border-[var(--k-line)] text-xs text-[var(--k-fg)] focus:outline-none focus:border-[var(--k-accent)]"
              />
            </div>
            <div className="sm:col-span-4">
              <label className="block text-[10.5px] text-[var(--k-dim)] mb-1">
                {tp(effLocale, "editor.tileSubtitle")}
              </label>
              <input
                type="text"
                value={slice.subtitle || ""}
                onChange={(e) => onChange({ ...slice, subtitle: e.target.value })}
                className="w-full h-9 px-3 rounded-lg bg-[var(--k-bg)] border border-[var(--k-line)] text-xs text-[var(--k-fg)] focus:outline-none focus:border-[var(--k-accent)]"
              />
            </div>
          </div>

          {showIconPicker && (
            <div className="p-2.5 rounded-lg bg-[var(--k-bg)] border border-[var(--k-line)] space-y-2">
              <input
                type="text"
                value={iconFilter}
                onChange={(e) => setIconFilter(e.target.value)}
                placeholder="Bluetooth, Layers, Mic, Camera, FolderOpen..."
                className="w-full px-2.5 py-1.5 rounded bg-[var(--k-panel)] border border-[var(--k-line)] text-xs text-[var(--k-fg)] focus:outline-none"
              />
              <div className="grid grid-cols-10 gap-1 max-h-36 overflow-y-auto">
                {filteredIcons.map((ic) => (
                  <button
                    key={ic}
                    type="button"
                    onClick={() => {
                      onChange({ ...slice, icon: ic, customIconUrl: undefined });
                      setShowIconPicker(false);
                    }}
                    className={`p-2 rounded-lg flex items-center justify-center cursor-pointer transition ${
                      slice.icon === ic && !slice.customIconUrl
                        ? "k-btn-accent"
                        : "hover:bg-[var(--k-panel-2)] text-[var(--k-muted)]"
                    }`}
                    title={ic}
                  >
                    <KaonaIcon name={ic} size={15} />
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* ─── 2. GLOBAL INSTANT ACTION SEARCH BAR ─── */}
      <div className="relative">
        <div className="absolute inset-y-0 left-3 flex items-center pointer-events-none text-[var(--k-accent)]">
          <KaonaIcon name="Search" size={15} />
        </div>
        <input
          type="text"
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          placeholder={tp(effLocale, "editor.searchCatalog")}
          className="w-full h-10 pl-9 pr-9 rounded-xl bg-[var(--k-panel)] border border-[var(--k-line-strong)] text-xs text-[var(--k-fg)] placeholder:text-[var(--k-dim)] focus:outline-none focus:border-[var(--k-accent)]"
        />
        {searchQuery && (
          <button
            type="button"
            onClick={() => setSearchQuery("")}
            className="absolute inset-y-0 right-2.5 flex items-center text-[var(--k-dim)] hover:text-[var(--k-fg)] cursor-pointer"
          >
            <KaonaIcon name="X" size={14} />
          </button>
        )}
      </div>

      {/* ─── 3A. SEARCH RESULTS VIEW (WHEN TYPING IN SEARCH BAR) ─── */}
      {globalSearchResults ? (
        <div className="p-3 rounded-xl bg-[var(--k-panel)] border border-[var(--k-line)] space-y-3 max-h-80 overflow-y-auto">
          <div className="flex items-center justify-between text-[11px] text-[var(--k-dim)]">
            <span>
              {globalSearchResults.total} résultat(s) pour «{" "}
              <strong className="text-[var(--k-fg)]">{searchQuery}</strong> »
            </span>
            <span>Clic = assignation auto icône + titre</span>
          </div>

          {globalSearchResults.total === 0 && (
            <div className="py-6 text-center text-xs text-[var(--k-dim)]">
              Aucune action trouvée. Essayez un autre mot-clé (ex. « bluetooth », « bureau », « micro », « split ») ou créez un raccourci dans « Clavier & Macros ».
            </div>
          )}

          {globalSearchResults.catalogHits.length > 0 && (
            <div ref={catalogHitsRef} className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
              {globalSearchResults.catalogHits.map((item) => {
                const selected = isActionSelected(item.action);
                return (
                  <button
                    key={item.id}
                    data-kcascade-key={item.id}
                    type="button"
                    onClick={() => applyCatalogItem(item)}
                    className={`flex items-start gap-2.5 p-2.5 rounded-xl border text-left cursor-pointer transition ${
                      selected
                        ? "bg-[var(--k-panel-2)] border-[var(--k-accent)] text-[var(--k-fg)]"
                        : "bg-[var(--k-bg)] hover:bg-[var(--k-panel-2)] border-[var(--k-line)] text-[var(--k-muted)]"
                    }`}
                  >
                    <div className="w-8 h-8 rounded-lg bg-[var(--k-panel)] border border-[var(--k-line)] flex items-center justify-center shrink-0 mt-0.5">
                      <KaonaIcon name={item.icon} size={15} className="text-[var(--k-accent)]" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-1">
                        <HighlightText
                          className="text-xs font-semibold text-[var(--k-fg)] truncate"
                          text={item.label}
                          query={searchQuery}
                        />
                        <span className="text-[9.5px] font-mono text-[var(--k-dim)] shrink-0">
                          {item.subtitle}
                        </span>
                      </div>
                      <p className="text-[10.5px] text-[var(--k-dim)] line-clamp-1 mt-0.5">
                        {item.description}
                      </p>
                    </div>
                  </button>
                );
              })}
            </div>
          )}

          {globalSearchResults.audioHits.length > 0 && (
            <div className="space-y-1.5 pt-1 border-t border-[var(--k-line)]">
              <div className="text-[10.5px] font-medium text-[var(--k-dim)]">
                Périphériques Audio & Microphones détectés
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                {globalSearchResults.audioHits.map((dev) => (
                  <button
                    key={dev.id}
                    type="button"
                    onClick={() => {
                      applyDirectAction(
                        {
                          type: "audio_device",
                          operation: "set_device",
                          flow: dev.flow,
                          deviceId: dev.id,
                          deviceName: dev.name,
                        },
                        {
                          label: dev.name.slice(0, 18),
                          subtitle: dev.flow === "capture" ? "Activer ce Micro" : "Activer cette Sortie",
                          icon: dev.flow === "capture" ? "Mic" : "Headphones",
                        }
                      );
                      setSearchQuery("");
                    }}
                    className="flex items-center gap-2.5 p-2 rounded-xl bg-[var(--k-bg)] hover:bg-[var(--k-panel-2)] border border-[var(--k-line)] text-left cursor-pointer"
                  >
                    <KaonaIcon
                      name={dev.flow === "capture" ? "Mic" : "Headphones"}
                      size={14}
                      className="text-[var(--k-accent)] shrink-0"
                    />
                    <span className="text-xs text-[var(--k-fg)] truncate">{dev.name}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {globalSearchResults.bluetoothHits.length > 0 && (
            <div className="space-y-1.5 pt-1 border-t border-[var(--k-line)]">
              <div className="text-[10.5px] font-medium text-[var(--k-dim)]">
                Appareils Bluetooth détectés (connexion directe sans passer par Windows)
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                {globalSearchResults.bluetoothHits.map((dev) => (
                  <button
                    key={dev.id}
                    type="button"
                    onClick={() => {
                      applyDirectAction(
                        {
                          type: "bluetooth_device",
                          operation: "connect",
                          deviceId: dev.id,
                          deviceName: dev.name,
                        },
                        {
                          label: dev.name.slice(0, 18),
                          subtitle: "Connexion + sortie audio",
                          icon: /headphone|casque|headset|airpod|buds/i.test(dev.name)
                            ? "Headphones"
                            : "Bluetooth",
                        }
                      );
                      setSearchQuery("");
                    }}
                    className="flex items-center gap-2.5 p-2 rounded-xl bg-[var(--k-bg)] hover:bg-[var(--k-panel-2)] border border-[var(--k-line)] text-left cursor-pointer"
                  >
                    <KaonaIcon
                      name={/headphone|casque|headset|airpod|buds/i.test(dev.name) ? "Headphones" : "Bluetooth"}
                      size={14}
                      className="text-sky-400 shrink-0"
                    />
                    <span className="text-xs text-[var(--k-fg)] truncate">{dev.name}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {globalSearchResults.appHits.length > 0 && (
            <div className="space-y-1.5 pt-1 border-t border-[var(--k-line)]">
              <div className="text-[10.5px] font-medium text-[var(--k-dim)]">
                Applications installées sur votre système
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                {globalSearchResults.appHits.map((app) => (
                  <button
                    key={app.targetPath}
                    type="button"
                    onClick={() => {
                      applyDirectAction(
                        {
                          type: "open_target",
                          targetKind: "app",
                          target: app.targetPath,
                          args: app.args,
                          appIconDataUrl: app.iconDataUrl,
                        },
                        {
                          label: app.name.slice(0, 18),
                          subtitle: app.exeName,
                          icon: "AppWindow",
                          customIconUrl: app.iconDataUrl || undefined,
                        }
                      );
                      setSearchQuery("");
                    }}
                    className="flex items-center gap-2.5 p-2 rounded-xl bg-[var(--k-bg)] hover:bg-[var(--k-panel-2)] border border-[var(--k-line)] text-left cursor-pointer"
                  >
                    {app.iconDataUrl ? (
                      <img src={app.iconDataUrl} alt="" className="w-4 h-4 object-contain shrink-0" />
                    ) : (
                      <KaonaIcon name="AppWindow" size={14} className="text-[var(--k-accent)] shrink-0" />
                    )}
                    <span className="text-xs text-[var(--k-fg)] truncate">{app.name}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {globalSearchResults.macroHits.length > 0 && (
            <div className="space-y-1.5 pt-1 border-t border-[var(--k-line)]">
              <div className="text-[10.5px] font-medium text-[var(--k-dim)]">Macros & Smart Actions</div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                {globalSearchResults.macroHits.map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => {
                      applyDirectAction(
                        { type: "macro", macroId: m.id },
                        { label: m.name.slice(0, 18), subtitle: "Macro Studio", icon: "Zap" }
                      );
                      setSearchQuery("");
                    }}
                    className="flex items-center gap-2.5 p-2 rounded-xl bg-[var(--k-bg)] hover:bg-[var(--k-panel-2)] border border-[var(--k-line)] text-left cursor-pointer"
                  >
                    <KaonaIcon name="Zap" size={14} className="text-[var(--k-accent)] shrink-0" />
                    <span className="text-xs text-[var(--k-fg)] truncate">{m.name}</span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      ) : (
        /* ─── 3B. VISUAL ICON CATEGORY GRID + ACTION CARDS ─── */
        <div className="space-y-3">
          {/* Visual Category Pills (Monochrome Vector Icons, Zero Emoji, Full Labels) */}
          <div className="flex flex-wrap gap-1.5">
            {ACTION_CATEGORIES.map((cat) => {
              const active = activeCategory === cat.id;
              const catLabel =
                cat.id === "sub_wheel"
                  ? tp(effLocale, "editor.catSubWheel")
                  : trText(effLocale, cat.shortLabel);
              return (
                <button
                  key={cat.id}
                  type="button"
                  onClick={() => setActiveCategory(cat.id)}
                  title={cat.id === "sub_wheel" ? tp(effLocale, "folder.subtitle") : trText(effLocale, cat.description)}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl border shrink-0 whitespace-nowrap cursor-pointer transition ${
                    active
                      ? "bg-[var(--k-panel-2)] border-[var(--k-accent)] text-[var(--k-fg)]"
                      : "bg-[var(--k-panel)] hover:bg-[var(--k-panel-2)] border-[var(--k-line)] text-[var(--k-muted)]"
                  }`}
                >
                  <KaonaIcon
                    name={cat.icon}
                    size={13.5}
                    className={active ? "text-[var(--k-accent)] shrink-0" : "text-[var(--k-muted)] shrink-0"}
                  />
                  <span className="text-[11px] font-medium leading-tight">
                    {catLabel}
                  </span>
                </button>
              );
            })}
          </div>

          {/* Selected Category Description & Visual Action Cards */}
          <div className="p-3 rounded-xl bg-[var(--k-panel)] border border-[var(--k-line)] space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 shrink-0">
                <KaonaIcon
                  name={ACTION_CATEGORIES.find((c) => c.id === activeCategory)?.icon || "Sparkles"}
                  size={14}
                  className="text-[var(--k-accent)] shrink-0"
                />
                <span className="text-xs font-semibold text-[var(--k-fg)]">
                  {activeCategory === "sub_wheel"
                    ? tp(effLocale, "folder.title")
                    : trText(
                        effLocale,
                        ACTION_CATEGORIES.find((c) => c.id === activeCategory)?.label || ""
                      )}
                </span>
              </div>
              <span className="text-[10.5px] text-[var(--k-dim)] leading-snug">
                {activeCategory === "sub_wheel"
                  ? tp(effLocale, "folder.subtitle")
                  : trText(
                      effLocale,
                      ACTION_CATEGORIES.find((c) => c.id === activeCategory)?.description || ""
                    )}
              </span>
            </div>

            {/* ─── TRUE RADIAL SUB-WHEEL FOLDER BUILDER ─── */}
            {activeCategory === "sub_wheel" && (
              <div className="space-y-3">
                <div className="grid grid-cols-2 sm:grid-cols-5 gap-1.5">
                  {(
                    [
                      {
                        kind: "captures",
                        labelKey: "folder.presetCaptures" as const,
                        icon: "Camera",
                      },
                      {
                        kind: "windows",
                        labelKey: "folder.presetWindows" as const,
                        icon: "Columns2",
                      },
                      {
                        kind: "audio",
                        labelKey: "folder.presetAudio" as const,
                        icon: "Headphones",
                      },
                      {
                        kind: "ai",
                        labelKey: "folder.presetAi" as const,
                        icon: "Sparkles",
                      },
                      {
                        kind: "empty",
                        labelKey: "folder.presetEmpty" as const,
                        icon: "FolderOpen",
                      },
                    ] as const
                  ).map((preset) => (
                    <button
                      key={preset.kind}
                      type="button"
                      onClick={() => {
                        const childSlices = buildPresetFolderSlices(preset.kind);
                        const presetTitle = tp(effLocale, preset.labelKey);
                        onChange({
                          ...slice,
                          label: preset.kind === "empty" ? tp(effLocale, "wheel.subWheelBadge") : presetTitle.slice(0, 18),
                          subtitle: `${childSlices.length} ${tp(effLocale, "folder.tilesCount")}`,
                          icon: preset.icon,
                          customIconUrl: undefined,
                          action: {
                            type: "sub_wheel",
                            slices: childSlices,
                          },
                        });
                      }}
                      className="flex flex-col items-start gap-1 p-2.5 rounded-xl bg-[var(--k-bg)] hover:bg-[var(--k-panel-2)] border border-[var(--k-line)] hover:border-[var(--k-accent)] text-left cursor-pointer transition"
                    >
                      <KaonaIcon name={preset.icon} size={14} className="text-[var(--k-accent)]" />
                      <span className="text-[11px] font-medium text-[var(--k-fg)] leading-tight">
                        {tp(effLocale, preset.labelKey)}
                      </span>
                    </button>
                  ))}
                </div>

                {slice.action.type === "sub_wheel" && (
                  <div className="p-3 rounded-xl bg-[var(--k-bg)] border border-[var(--k-accent)]/40 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2 text-xs text-[var(--k-fg)] font-medium">
                        <KaonaIcon name="FolderOpen" size={14} className="text-[var(--k-accent)]" />
                        <span>
                          {slice.action.slices.length} {tp(effLocale, "folder.tilesCount")}
                        </span>
                      </div>
                      <div className="flex items-center gap-1.5">
                        {slice.action.slices.length < 12 && (
                          <button
                            type="button"
                            onClick={() => {
                              if (slice.action.type !== "sub_wheel") return;
                              const nextChild: WheelSlice = {
                                id: `sub_${Date.now()}`,
                                label: `Action ${slice.action.slices.length + 1}`,
                                subtitle: "Ctrl + C",
                                icon: "Sparkles",
                                action: { type: "shortcut", keys: ["Ctrl", "C"] },
                              };
                              const nextSlices = [...slice.action.slices, nextChild];
                              onChange({
                                ...slice,
                                subtitle: `${nextSlices.length} ${tp(effLocale, "folder.tilesCount")}`,
                                action: { type: "sub_wheel", slices: nextSlices },
                              });
                            }}
                            className="px-2.5 py-1.5 rounded-lg bg-[var(--k-panel)] hover:bg-[var(--k-panel-2)] border border-[var(--k-line)] text-xs text-[var(--k-fg)] flex items-center gap-1 cursor-pointer"
                          >
                            <KaonaIcon name="Plus" size={12} className="text-[var(--k-accent)]" />
                            <span>{tp(effLocale, "folder.addChildTile")}</span>
                          </button>
                        )}
                        {onOpenSubWheel && (
                          <button
                            type="button"
                            onClick={onOpenSubWheel}
                            className="k-btn-accent px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
                          >
                            <KaonaIcon name="FolderOpen" size={13} />
                            <span>{tp(effLocale, "folder.editInsideStudio")}</span>
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5">
                      {slice.action.slices.map((child, cIdx) => (
                        <div
                          key={child.id}
                          className="flex items-center justify-between gap-1.5 px-2.5 py-1.5 rounded-lg bg-[var(--k-panel)] border border-[var(--k-line)] text-xs"
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <KaonaIcon
                              name={child.icon}
                              size={13}
                              className="text-[var(--k-accent)] shrink-0"
                            />
                            <span className="truncate text-[var(--k-fg)]">
                              {trText(effLocale, child.label)}
                            </span>
                          </div>
                          {slice.action.type === "sub_wheel" && slice.action.slices.length > 4 && (
                            <button
                              type="button"
                              onClick={() => {
                                if (slice.action.type !== "sub_wheel") return;
                                const nextSlices = slice.action.slices.filter((_, i) => i !== cIdx);
                                onChange({
                                  ...slice,
                                  subtitle: `${nextSlices.length} ${tp(effLocale, "folder.tilesCount")}`,
                                  action: { type: "sub_wheel", slices: nextSlices },
                                });
                              }}
                              className="text-[var(--k-dim)] hover:text-rose-400 cursor-pointer shrink-0"
                            >
                              <KaonaIcon name="X" size={11} />
                            </button>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}

            {categoryItems.length > 0 && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 max-h-64 overflow-y-auto pr-1">
                {categoryItems.map((item) => {
                  const selected = isActionSelected(item.action);
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => applyCatalogItem(item)}
                      className={`flex items-start gap-2.5 p-2.5 rounded-xl border text-left cursor-pointer transition ${
                        selected
                          ? "bg-[var(--k-panel-2)] border-[var(--k-accent)] text-[var(--k-fg)]"
                          : "bg-[var(--k-bg)] hover:bg-[var(--k-panel-2)] border-[var(--k-line)] text-[var(--k-muted)]"
                      }`}
                    >
                      <div className="w-8 h-8 rounded-lg bg-[var(--k-panel)] border border-[var(--k-line)] flex items-center justify-center shrink-0 mt-0.5">
                        <KaonaIcon name={item.icon} size={15} className="text-[var(--k-accent)]" />
                      </div>
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5">
                          <span className="text-xs font-semibold text-[var(--k-fg)] leading-snug">
                            {trText(effLocale, item.label)}
                          </span>
                          <span className="text-[9.5px] font-mono text-[var(--k-dim)] leading-snug">
                            {item.subtitle}
                          </span>
                        </div>
                        <p className="text-[10.5px] text-[var(--k-dim)] leading-snug line-clamp-2">
                          {trText(effLocale, item.description)}
                        </p>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}

            {/* Extra Direct Hardware Audio Endpoints inside "audio" category */}
            {activeCategory === "audio" &&
              (audioDevices.outputs.length > 0 || audioDevices.inputs.length > 0) && (
                <div className="pt-2 border-t border-[var(--k-line)] space-y-1.5">
                  <div className="text-[11px] font-medium text-[var(--k-muted)]">
                    Ou assigner un périphérique audio / micro précis de votre PC :
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 max-h-36 overflow-y-auto pr-1">
                    {[...audioDevices.outputs, ...audioDevices.inputs].map((dev) => (
                      <button
                        key={dev.id}
                        type="button"
                        onClick={() =>
                          applyDirectAction(
                            {
                              type: "audio_device",
                              operation: "set_device",
                              flow: dev.flow,
                              deviceId: dev.id,
                              deviceName: dev.name,
                            },
                            {
                              label: dev.name.slice(0, 18),
                              subtitle: dev.flow === "capture" ? "Micro d’entrée" : "Sortie audio",
                              icon: dev.flow === "capture" ? "Mic" : "Headphones",
                            }
                          )
                        }
                        className={`flex items-center justify-between px-2.5 py-2 rounded-lg border text-xs cursor-pointer ${
                          slice.action.type === "audio_device" &&
                          slice.action.operation === "set_device" &&
                          slice.action.deviceId === dev.id
                            ? "k-btn-accent"
                            : "bg-[var(--k-bg)] border-[var(--k-line)] text-[var(--k-muted)] hover:bg-[var(--k-panel-2)]"
                        }`}
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <KaonaIcon
                            name={dev.flow === "capture" ? "Mic" : "Headphones"}
                            size={13}
                            className="shrink-0"
                          />
                          <span className="truncate flex items-center gap-1">
                            {dev.isDefault && <KaonaIcon name="Check" size={11} className="shrink-0 text-[var(--k-accent)]" />}
                            <span className="truncate">{dev.name}</span>
                          </span>
                        </div>
                        <span className="text-[9.5px] font-mono opacity-70 ml-2 shrink-0">
                          {dev.flow === "capture" ? "MICRO" : "SORTIE"}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              )}

            {/* Extra Direct Bluetooth Endpoints & DPI Controls inside "system" category */}
            {activeCategory === "system" && (
              <div className="pt-2.5 border-t border-[var(--k-line)] space-y-3">
                {/* Bluetooth direct section */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-medium text-[var(--k-muted)] flex items-center gap-1.5">
                      <KaonaIcon name="Bluetooth" size={12} className="text-sky-400" />
                      Appareils Bluetooth appairés (connexion directe 1 geste) :
                    </span>
                    <button
                      type="button"
                      onClick={loadBluetooth}
                      disabled={refreshingBluetooth}
                      className="text-[10.5px] text-[var(--k-dim)] hover:text-[var(--k-fg)] flex items-center gap-1 cursor-pointer"
                    >
                      <KaonaIcon
                        name="RefreshCw"
                        size={10}
                        className={refreshingBluetooth ? "animate-spin" : ""}
                      />
                      <span>Actualiser</span>
                    </button>
                  </div>

                  <div className="flex flex-wrap gap-1.5">
                    {bluetoothDevices.length === 0 && (
                      <span className="text-[11px] text-[var(--k-dim)] italic">
                        Aucun appareil Bluetooth appairé détecté.
                      </span>
                    )}

                    {bluetoothDevices.map((dev) => (
                      <button
                        key={dev.id}
                        type="button"
                        onClick={() =>
                          applyDirectAction(
                            {
                              type: "bluetooth_device",
                              operation: "connect",
                              deviceId: dev.id,
                              deviceName: dev.name,
                            },
                            {
                              label: dev.name.slice(0, 18),
                              subtitle: "Connexion + sortie audio",
                              icon: /headphone|casque|headset|airpods|buds|wh-|qc/i.test(dev.name)
                                ? "Headphones"
                                : "Bluetooth",
                            }
                          )
                        }
                        className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs cursor-pointer ${
                          slice.action.type === "bluetooth_device" &&
                          (slice.action.deviceId === dev.id || slice.action.deviceName === dev.name)
                            ? "k-btn-accent"
                            : "bg-[var(--k-bg)] border-[var(--k-line)] text-[var(--k-muted)] hover:bg-[var(--k-panel-2)]"
                        }`}
                      >
                        <KaonaIcon
                          name={
                            /headphone|casque|headset|airpods|buds|wh-|qc/i.test(dev.name)
                              ? "Headphones"
                              : "Bluetooth"
                          }
                          size={12}
                        />
                        <span className="truncate max-w-[160px]">{dev.name}</span>
                        {dev.connected && (
                          <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 shrink-0" />
                        )}
                      </button>
                    ))}
                  </div>
                </div>

                {/* If slice.action is bluetooth_device, show targeted device name & test connection */}
                {slice.action.type === "bluetooth_device" && (
                  <div className="p-2.5 rounded-lg bg-[var(--k-panel)] border border-[var(--k-line)] space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-medium text-[var(--k-fg)]">
                        Nom ou identifiant de l'appareil Bluetooth ciblé :
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          wheelBridge.connectBluetoothDevice({
                            deviceName: slice.action.type === "bluetooth_device" ? slice.action.deviceName : "",
                            deviceId: slice.action.type === "bluetooth_device" ? slice.action.deviceId : undefined,
                            setAsOutput:
                              slice.action.type === "bluetooth_device" ? slice.action.setAsOutput !== false : true,
                          })
                        }
                        className="px-2 py-0.5 rounded text-[10.5px] bg-[var(--k-panel-2)] hover:bg-[var(--k-accent)] hover:text-black text-[var(--k-fg)] transition cursor-pointer"
                      >
                        Tester la connexion
                      </button>
                    </div>
                    <input
                      type="text"
                      value={slice.action.deviceName || ""}
                      onChange={(e) => {
                        const val = e.target.value;
                        onChange({
                          ...slice,
                          action: {
                            type: "bluetooth_device",
                            operation: "connect",
                            deviceName: val,
                            deviceId: slice.action.type === "bluetooth_device" ? slice.action.deviceId : undefined,
                            setAsOutput:
                              slice.action.type === "bluetooth_device" ? slice.action.setAsOutput : undefined,
                          },
                        });
                      }}
                      placeholder="Ex: Casque Bluetooth, Enceinte..."
                      className="w-full h-8 px-3 rounded-lg bg-[var(--k-bg)] border border-[var(--k-line)] text-xs text-[var(--k-fg)] focus:outline-none"
                    />
                    <label className="flex items-start gap-2 text-[11px] text-[var(--k-fg)] cursor-pointer select-none">
                      <input
                        type="checkbox"
                        className="mt-0.5 cursor-pointer"
                        checked={slice.action.setAsOutput !== false}
                        onChange={(e) => {
                          if (slice.action.type !== "bluetooth_device") return;
                          onChange({
                            ...slice,
                            action: { ...slice.action, setAsOutput: e.target.checked },
                          });
                        }}
                      />
                      <span>
                        Utiliser comme sortie audio une fois connecté
                        <span className="block text-[10.5px] text-[var(--k-dim)]">
                          Un seul geste : connexion du casque, puis bascule du son dessus (sortie stéréo, pas
                          « mains libres »).
                        </span>
                      </span>
                    </label>
                  </div>
                )}

                {/* Mouse DPI custom action config */}
                {slice.action.type === "mouse_dpi" && (
                  <div className="p-3 rounded-xl bg-[var(--k-panel)] border border-[var(--k-line)] space-y-2.5">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold text-[var(--k-fg)] flex items-center gap-1.5">
                        <KaonaIcon name="Gauge" size={13} className="text-[var(--k-accent)]" />
                        Configuration Action Sensibilité Souris (DPI)
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          const action = slice.action;
                          if (action.type !== "mouse_dpi") return;
                          if (action.operation === "set_custom" && action.customDpi) {
                            wheelBridge.setCustomMouseDpi({
                              dpi: action.customDpi,
                              label: action.customLabel,
                              winSpeed: action.customWinSpeed,
                            });
                          } else if (action.operation === "set_preset" && action.presetId) {
                            wheelBridge.setMouseDpiPreset(action.presetId);
                          } else {
                            wheelBridge.cycleMouseDpiPreset();
                          }
                        }}
                        className="px-2.5 py-1 rounded text-[11px] bg-[var(--k-panel-2)] hover:bg-[var(--k-accent)] hover:text-black text-[var(--k-fg)] transition cursor-pointer"
                      >
                        Tester ce DPI maintenant
                      </button>
                    </div>

                    <div className="grid grid-cols-3 gap-1.5">
                      {[
                        { op: "set_custom" as const, label: "DPI Précis", desc: "Valeur directe" },
                        { op: "set_preset" as const, label: "Profil prédéfini", desc: "Mon DPI / Invité" },
                        { op: "cycle" as const, label: "Cycler les profils", desc: "Rotation N modes" },
                      ].map((m) => (
                        <button
                          key={m.op}
                          type="button"
                          onClick={() => {
                            const curDpi = slice.action.type === "mouse_dpi" ? slice.action.customDpi || 1500 : 1500;
                            onChange({
                              ...slice,
                              label:
                                m.op === "set_custom"
                                  ? `${curDpi} DPI`
                                  : m.op === "set_preset"
                                  ? "Mon DPI"
                                  : "Mode DPI",
                              subtitle:
                                m.op === "set_custom"
                                  ? "Sensibilité sur mesure"
                                  : m.op === "set_preset"
                                  ? "Profil souris"
                                  : "Cycler sensibilité",
                              action: {
                                type: "mouse_dpi",
                                operation: m.op,
                                customDpi: m.op === "set_custom" ? curDpi : undefined,
                                customLabel: m.op === "set_custom" ? `${curDpi} DPI` : undefined,
                                presetId: m.op === "set_preset" ? "dpi_personal" : undefined,
                              },
                            });
                          }}
                          className={`p-2 rounded-lg border text-left cursor-pointer transition ${
                            slice.action.type === "mouse_dpi" && slice.action.operation === m.op
                              ? "bg-[var(--k-panel-2)] border-[var(--k-accent)] text-[var(--k-fg)]"
                              : "bg-[var(--k-bg)] border-[var(--k-line)] text-[var(--k-muted)] hover:bg-[var(--k-panel-2)]"
                          }`}
                        >
                          <div className="text-[11.5px] font-semibold">{m.label}</div>
                          <div className="text-[10px] text-[var(--k-dim)]">{m.desc}</div>
                        </button>
                      ))}
                    </div>

                    {slice.action.type === "mouse_dpi" && slice.action.operation === "set_custom" && (
                      <div className="space-y-2 pt-1">
                        <div className="flex items-center gap-2">
                          <span className="text-[11px] text-[var(--k-dim)] shrink-0">Valeur DPI :</span>
                          <input
                            type="range"
                            min={400}
                            max={6400}
                            step={100}
                            value={slice.action.customDpi || 1500}
                            onChange={(e) => {
                              const nextDpi = Number(e.target.value);
                              onChange({
                                ...slice,
                                label: `${nextDpi} DPI`,
                                action: {
                                  ...slice.action,
                                  type: "mouse_dpi",
                                  operation: "set_custom",
                                  customDpi: nextDpi,
                                  customLabel: `${nextDpi} DPI`,
                                },
                              });
                            }}
                            className="flex-1"
                          />
                          <input
                            type="number"
                            min={200}
                            max={16000}
                            step={50}
                            value={slice.action.customDpi || 1500}
                            onChange={(e) => {
                              const nextDpi = Math.max(200, Math.min(16000, Number(e.target.value) || 1200));
                              onChange({
                                ...slice,
                                label: `${nextDpi} DPI`,
                                action: {
                                  ...slice.action,
                                  type: "mouse_dpi",
                                  operation: "set_custom",
                                  customDpi: nextDpi,
                                  customLabel: `${nextDpi} DPI`,
                                },
                              });
                            }}
                            className="w-20 px-2 py-1 rounded bg-[var(--k-bg)] border border-[var(--k-line)] text-xs font-mono text-[var(--k-fg)] text-right"
                          />
                          <span className="text-xs font-mono text-[var(--k-fg)]">DPI</span>
                        </div>

                        {/* Quick DPI values presets pills */}
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-[10px] text-[var(--k-dim)]">Préréglages :</span>
                          {[800, 1200, 1500, 2000, 2400, 3000, 4000].map((val) => (
                            <button
                              key={val}
                              type="button"
                              onClick={() => {
                                onChange({
                                  ...slice,
                                  label: `${val} DPI`,
                                  action: {
                                    ...slice.action,
                                    type: "mouse_dpi",
                                    operation: "set_custom",
                                    customDpi: val,
                                    customLabel: `${val} DPI`,
                                  },
                                });
                              }}
                              className={`px-2 py-0.5 rounded text-[10.5px] font-mono cursor-pointer ${
                                (slice.action as any).customDpi === val
                                  ? "bg-[var(--k-accent)] text-black font-semibold"
                                  : "bg-[var(--k-bg)] hover:bg-[var(--k-panel-2)] border border-[var(--k-line)] text-[var(--k-dim)]"
                              }`}
                            >
                              {val}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}

                    {slice.action.type === "mouse_dpi" && slice.action.operation === "set_preset" && (
                      <div className="space-y-1.5 pt-1">
                        <span className="text-[11px] text-[var(--k-dim)]">Profil cible :</span>
                        <div className="flex flex-wrap gap-1.5">
                          {[
                            { id: "dpi_personal", label: "Mon DPI Personnel", val: "1200 DPI" },
                            { id: "dpi_guest_fast", label: "DPI Invité Rapide", val: "2800 DPI" },
                            { id: "dpi_precision", label: "DPI Précision Retouche", val: "800 DPI" },
                            { id: "dpi_turbo", label: "DPI Ultra Fast", val: "4800 DPI" },
                          ].map((p) => (
                            <button
                              key={p.id}
                              type="button"
                              onClick={() => {
                                onChange({
                                  ...slice,
                                  label: p.label,
                                  subtitle: p.val,
                                  action: {
                                    type: "mouse_dpi",
                                    operation: "set_preset",
                                    presetId: p.id,
                                  },
                                });
                              }}
                              className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs cursor-pointer ${
                                slice.action.type === "mouse_dpi" && slice.action.presetId === p.id
                                  ? "k-btn-accent"
                                  : "bg-[var(--k-bg)] border-[var(--k-line)] text-[var(--k-muted)] hover:bg-[var(--k-panel-2)]"
                              }`}
                            >
                              <span className="font-medium">{p.label}</span>
                              <span className="text-[10px] font-mono opacity-70">{p.val}</span>
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* Extra Installed Apps / Folder / URL Launcher inside "apps" category */}
            {activeCategory === "apps" && (
              <div className="pt-2.5 border-t border-[var(--k-line)] space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[11px] font-medium text-[var(--k-muted)]">
                    Lancer un logiciel installé, dossier, fichier, URL ou commande :
                  </span>
                  <div className="flex items-center gap-1">
                    {(
                      [
                        { id: "app", label: "Logiciel", icon: "AppWindow" },
                        { id: "folder", label: "Dossier", icon: "FolderOpen" },
                        { id: "file", label: "Fichier", icon: "FileText" },
                        { id: "url", label: "URL Web", icon: "Globe" },
                        { id: "cli", label: "Script CLI", icon: "TerminalSquare" },
                      ] as const
                    ).map((tk) => (
                      <button
                        key={tk.id}
                        type="button"
                        onClick={() => setCustomTargetKind(tk.id)}
                        className={`px-2 py-1 rounded-lg text-[11px] flex items-center gap-1 cursor-pointer ${
                          customTargetKind === tk.id
                            ? "k-btn-accent"
                            : "bg-[var(--k-bg)] border border-[var(--k-line)] text-[var(--k-muted)]"
                        }`}
                      >
                        <KaonaIcon name={tk.icon} size={11} />
                        <span>{tk.label}</span>
                      </button>
                    ))}
                  </div>
                </div>

                {customTargetKind === "app" ? (
                  <div className="space-y-2">
                    <input
                      type="text"
                      value={appFilter}
                      onChange={(e) => setAppFilter(e.target.value)}
                      placeholder={tp(effLocale, "editor.searchInstalledApps")}
                      className="w-full h-8 px-3 rounded-lg bg-[var(--k-bg)] border border-[var(--k-line)] text-xs text-[var(--k-fg)] focus:outline-none"
                    />
                    <div ref={appsListRef} className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 max-h-40 overflow-y-auto pr-1">
                      {loadingApps && (
                        <div className="text-xs text-[var(--k-dim)] py-2">
                          {tp(effLocale, "editor.refreshApps")}…
                        </div>
                      )}
                      {filteredInstalledApps.map((a) => (
                        <button
                          key={a.targetPath}
                          data-kcascade-key={a.targetPath}
                          type="button"
                          onClick={() =>
                            applyDirectAction(
                              {
                                type: "open_target",
                                targetKind: "app",
                                target: a.targetPath,
                                args: a.args,
                                appIconDataUrl: a.iconDataUrl,
                              },
                              {
                                label: a.name.slice(0, 18),
                                subtitle: a.exeName,
                                icon: "AppWindow",
                                customIconUrl: a.iconDataUrl || undefined,
                              }
                            )
                          }
                          className={`flex items-center gap-2 px-2.5 py-1.5 rounded-lg border text-left text-xs cursor-pointer ${
                            slice.action.type === "open_target" && slice.action.target === a.targetPath
                              ? "bg-[var(--k-panel-2)] border-[var(--k-accent)] text-[var(--k-fg)]"
                              : "bg-[var(--k-bg)] hover:bg-[var(--k-panel-2)] border-[var(--k-line)] text-[var(--k-muted)]"
                          }`}
                        >
                          {a.iconDataUrl ? (
                            <img src={a.iconDataUrl} alt="" className="w-4 h-4 object-contain shrink-0" />
                          ) : (
                            <KaonaIcon name="AppWindow" size={14} className="text-[var(--k-accent)] shrink-0" />
                          )}
                          <HighlightText className="truncate" text={a.name} query={appFilter} />
                        </button>
                      ))}
                    </div>
                  </div>
                ) : (
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={slice.action.type === "open_target" ? slice.action.target : ""}
                      onChange={(e) =>
                        applyDirectAction({
                          type: "open_target",
                          targetKind: customTargetKind,
                          target: e.target.value,
                        })
                      }
                      placeholder={
                        customTargetKind === "url"
                          ? "https://example.com"
                          : customTargetKind === "cli"
                          ? "npm run dev"
                          : "/path/to/target"
                      }
                      className="flex-1 h-9 px-3 rounded-lg bg-[var(--k-bg)] border border-[var(--k-line)] text-xs font-mono text-[var(--k-fg)] focus:outline-none"
                    />
                    {(customTargetKind === "folder" || customTargetKind === "file") && (
                      <button
                        type="button"
                        onClick={async () => {
                          const picked = await wheelBridge.pickFileOrFolder(customTargetKind);
                          if (picked) {
                            applyDirectAction({
                              type: "open_target",
                              targetKind: customTargetKind,
                              target: picked,
                            });
                          }
                        }}
                        className="px-3 h-9 rounded-lg bg-[var(--k-bg)] hover:bg-[var(--k-panel-2)] border border-[var(--k-line)] text-xs text-[var(--k-fg)] cursor-pointer"
                      >
                        {customTargetKind === "folder"
                          ? tp(effLocale, "editor.browseFolder")
                          : tp(effLocale, "editor.browseFile")}
                      </button>
                    )}
                  </div>
                )}

                {kaonaApps.length > 0 && (
                  <div className="pt-2 border-t border-[var(--k-line)]">
                    <div className="text-[10.5px] text-[var(--k-dim)] mb-1.5">
                      {tp(effLocale, "editor.catKaona")} :
                    </div>
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
                      {kaonaApps.map((ka) => (
                        <button
                          key={ka.id}
                          type="button"
                          onClick={() =>
                            applyDirectAction(
                              { type: "kaona_bridge", appId: ka.id },
                              {
                                label: ka.name,
                                subtitle: ka.installed ? tp(effLocale, "editor.catApps") : "Kaona Web OS",
                                icon: "Sparkles",
                              }
                            )
                          }
                          className={`flex items-center gap-2 px-2.5 py-1.5 rounded-lg border text-xs cursor-pointer ${
                            slice.action.type === "kaona_bridge" && slice.action.appId === ka.id
                              ? "bg-[var(--k-panel-2)] border-[var(--k-accent)] text-[var(--k-fg)]"
                              : "bg-[var(--k-bg)] hover:bg-[var(--k-panel-2)] border-[var(--k-line)] text-[var(--k-muted)]"
                          }`}
                        >
                          <span
                            className="w-2 h-2 rounded-full shrink-0"
                            style={{ backgroundColor: ka.color }}
                          />
                          <span className="truncate">{ka.name}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Extra Custom Shortcut Recorder, Text Snippet & Studio Macros inside "custom" category */}
            {activeCategory === "custom" && (
              <div className="pt-2.5 border-t border-[var(--k-line)] space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-xs text-[var(--k-muted)]">
                    {tp(effLocale, "editor.catShortcut")} :
                  </div>
                  <button
                    type="button"
                    onKeyDown={handleKeyRecordDown}
                    onClick={() => setRecordingChord((v) => !v)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-medium flex items-center gap-1.5 cursor-pointer ${
                      recordingChord
                        ? "bg-amber-500/20 border border-amber-400 text-amber-200"
                        : "k-btn-accent"
                    }`}
                  >
                    <KaonaIcon name="Keyboard" size={13} />
                    <span>
                      {recordingChord
                        ? tp(effLocale, "editor.recordingKeys")
                        : slice.action.type === "shortcut"
                        ? `${slice.action.keys.join("+")} (${tp(effLocale, "editor.recordKeys")})`
                        : tp(effLocale, "editor.recordKeys")}
                    </span>
                  </button>
                </div>

                {macros.length > 0 && (
                  <div className="space-y-1.5">
                    <div className="text-[11px] text-[var(--k-dim)]">
                      {tp(effLocale, "editor.catMacro")} :
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 max-h-36 overflow-y-auto pr-1">
                      {macros.map((m) => (
                        <button
                          key={m.id}
                          type="button"
                          onClick={() =>
                            applyDirectAction(
                              { type: "macro", macroId: m.id },
                              {
                                label: m.name.replace(/^(Smart Action|Logi)\s*·\s*/i, "").slice(0, 18),
                                subtitle: `${m.steps.length} steps`,
                                icon: "Zap",
                              }
                            )
                          }
                          className={`flex items-center justify-between px-2.5 py-2 rounded-lg border text-xs cursor-pointer ${
                            slice.action.type === "macro" && slice.action.macroId === m.id
                              ? "k-btn-accent"
                              : "bg-[var(--k-bg)] hover:bg-[var(--k-panel-2)] border-[var(--k-line)] text-[var(--k-muted)]"
                          }`}
                        >
                          <span className="truncate font-medium">{m.name}</span>
                          <span className="text-[10px] font-mono opacity-75 ml-2 shrink-0">
                            {m.steps.length}
                          </span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                <div className="space-y-1">
                  <label className="block text-[11px] text-[var(--k-dim)]">
                    {tp(effLocale, "editor.catText")} (`&#123;clipboard&#125;`, `&#123;date&#125;`, `&#123;enter&#125;`) :
                  </label>
                  <textarea
                    rows={2}
                    value={slice.action.type === "text_snippet" ? slice.action.text : ""}
                    onChange={(e) =>
                      applyDirectAction(
                        { type: "text_snippet", text: e.target.value },
                        { label: tp(effLocale, "editor.catText"), subtitle: e.target.value.slice(0, 22), icon: "FileText" }
                      )
                    }
                    placeholder="{clipboard}"
                    className="w-full p-2.5 rounded-lg bg-[var(--k-bg)] border border-[var(--k-line)] text-xs font-mono text-[var(--k-fg)] focus:outline-none"
                  />
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ─── 4. VISUAL PUSH-PAST / ÉVENTAIL D’ICÔNES BUILDER ─── */}
      <div className="pt-3 border-t border-[var(--k-line)] space-y-3">
        <div>
          <div className="text-xs font-semibold text-[var(--k-fg)] flex items-center gap-1.5">
            <KaonaIcon name="LayoutGrid" size={13} className="text-[var(--k-accent)]" />
            <span>{tp(effLocale, "editor.pushPastTitle")}</span>
          </div>
        </div>

        {/* 4 Visual Mode Tiles */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
          {(
            [
              { id: "none", label: tp(effLocale, "editor.pushNone"), sub: "—", icon: "X" },
              {
                id: "dynamic_sub_fan",
                label: tp(effLocale, "editor.pushDynamic"),
                sub: "Apps / Audio / BT",
                icon: "Layers",
              },
              {
                id: "sub_fan",
                label: tp(effLocale, "editor.pushSubFan"),
                sub: "Custom (max 8)",
                icon: "LayoutGrid",
              },
              {
                id: "arc_slider",
                label: tp(effLocale, "editor.pushArcSlider"),
                sub: "Vol / Lum / Jog",
                icon: "Sliders",
              },
            ] as const
          ).map((pm) => {
            const active = (slice.pushPast?.mode || "none") === pm.id;
            return (
              <button
                key={pm.id}
                type="button"
                onClick={() => {
                  if (pm.id === "none") {
                    onChange({ ...slice, pushPast: null });
                  } else if (pm.id === "dynamic_sub_fan") {
                    onChange({
                      ...slice,
                      pushPast: {
                        mode: "dynamic_sub_fan",
                        dynamicKind: "open_windows",
                        label: "Applications Ouvertes en Éventail",
                      },
                    });
                  } else if (pm.id === "arc_slider") {
                    onChange({
                      ...slice,
                      pushPast: { mode: "arc_slider", sliderKind: "volume", label: "Volume Système" },
                    });
                  } else {
                    onChange({
                      ...slice,
                      pushPast: {
                        mode: "sub_fan",
                        items: [
                          {
                            id: `sub_${Date.now()}_1`,
                            label: "Appareils Bluetooth",
                            icon: "Bluetooth",
                            action: { type: "system_action", actionId: "cast_connect" },
                          },
                          {
                            id: `sub_${Date.now()}_2`,
                            label: "Afficher Bureau",
                            icon: "Monitor",
                            action: { type: "system_action", actionId: "show_desktop" },
                          },
                          {
                            id: `sub_${Date.now()}_3`,
                            label: "Paramètres Windows",
                            icon: "Settings",
                            action: { type: "system_action", actionId: "windows_settings" },
                          },
                        ],
                      },
                    });
                  }
                }}
                className={`p-2.5 rounded-xl border text-left cursor-pointer transition ${
                  active
                    ? "bg-[var(--k-panel-2)] border-[var(--k-accent)] text-[var(--k-fg)]"
                    : "bg-[var(--k-panel)] hover:bg-[var(--k-panel-2)] border-[var(--k-line)] text-[var(--k-muted)]"
                }`}
              >
                <div className="flex items-center gap-2">
                  <KaonaIcon
                    name={pm.icon}
                    size={14}
                    className={active ? "text-[var(--k-accent)]" : "text-[var(--k-muted)]"}
                  />
                  <span className="text-xs font-semibold truncate">{pm.label}</span>
                </div>
                <div className="text-[10px] text-[var(--k-dim)] mt-0.5 truncate">{pm.sub}</div>
              </button>
            );
          })}
        </div>

        {/* Dynamic Sub-Fan Options */}
        {slice.pushPast?.mode === "dynamic_sub_fan" && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 p-3 rounded-xl bg-[var(--k-panel)] border border-[var(--k-line)]">
            {(
              [
                {
                  id: "open_windows",
                  label: "Applications Ouvertes en Éventail",
                  sub: "Icônes réelles de vos fenêtres Windows actives",
                  icon: "AppWindow",
                },
                {
                  id: "audio_outputs",
                  label: "Bluetooth & Sorties Audio",
                  sub: "Win+K Bluetooth + Casque / Enceintes / TV",
                  icon: "Bluetooth",
                },
                {
                  id: "audio_inputs",
                  label: "Microphones d’Entrée + Mute",
                  sub: "Bascule instantanée entre vos micros actifs",
                  icon: "Mic",
                },
                {
                  id: "recent_captures",
                  label: "Dernières Captures & Fichiers",
                  sub: "Les 6 dernières captures Kaona / Bureau",
                  icon: "Camera",
                },
                {
                  id: "recent_downloads",
                  label: "Derniers Téléchargements",
                  sub: "Pile temps réel des 6 derniers fichiers téléchargés",
                  icon: "Download",
                },
                {
                  id: "audio_sessions",
                  label: "Mixeur Audio par Application",
                  sub: "Contrôle direct des applications qui émettent du son",
                  icon: "Volume1",
                },
              ] as Array<{ id: DynamicSubFanKind; label: string; sub: string; icon: string }>
            ).map((dk) => (
              <button
                key={dk.id}
                type="button"
                onClick={() =>
                  onChange({
                    ...slice,
                    pushPast: { mode: "dynamic_sub_fan", dynamicKind: dk.id, label: dk.label },
                  })
                }
                className={`flex items-start gap-2.5 p-2.5 rounded-xl border text-left cursor-pointer ${
                  slice.pushPast?.mode === "dynamic_sub_fan" && slice.pushPast.dynamicKind === dk.id
                    ? "bg-[var(--k-panel-2)] border-[var(--k-accent)] text-[var(--k-fg)]"
                    : "bg-[var(--k-bg)] hover:bg-[var(--k-panel-2)] border-[var(--k-line)] text-[var(--k-muted)]"
                }`}
              >
                <KaonaIcon name={dk.icon} size={15} className="text-[var(--k-accent)] shrink-0 mt-0.5" />
                <div className="min-w-0">
                  <div className="text-xs font-medium truncate">{dk.label}</div>
                  <div className="text-[10px] text-[var(--k-dim)] truncate">{dk.sub}</div>
                </div>
              </button>
            ))}
          </div>
        )}

        {/* Arc Slider Options */}
        {slice.pushPast?.mode === "arc_slider" && (
          <div className="flex flex-wrap items-center gap-2 p-3 rounded-xl bg-[var(--k-panel)] border border-[var(--k-line)]">
            {(
              [
                { id: "volume", label: "Volume Système", icon: "Volume2" },
                { id: "app_volume", label: "Volume App Active", icon: "Volume1" },
                { id: "brightness", label: "Luminosité Écran", icon: "Sun" },
                { id: "media_scrub", label: "Pistes Média", icon: "SkipForward" },
                { id: "jog_timeline", label: "Jog Timeline (Resolve/PR)", icon: "Film" },
                { id: "jog_brush", label: "Taille Pinceau (Adobe)", icon: "Wand2" },
                { id: "jog_zoom", label: "Zoom (+ / −)", icon: "ZoomIn" },
              ] as Array<{ id: ArcSliderKind; label: string; icon: string }>
            ).map((sk) => (
              <button
                key={sk.id}
                type="button"
                onClick={() =>
                  onChange({
                    ...slice,
                    pushPast: { mode: "arc_slider", sliderKind: sk.id, label: sk.label },
                  })
                }
                className={`px-3 py-1.5 rounded-lg text-xs flex items-center gap-1.5 cursor-pointer ${
                  slice.pushPast?.mode === "arc_slider" && slice.pushPast.sliderKind === sk.id
                    ? "k-btn-accent"
                    : "bg-[var(--k-bg)] border border-[var(--k-line)] text-[var(--k-muted)]"
                }`}
              >
                <KaonaIcon name={sk.icon} size={13} />
                <span>{sk.label}</span>
              </button>
            ))}
          </div>
        )}

        {/* Custom Sub-Fan ("Éventail d'Icônes") Visual Picker */}
        {slice.pushPast?.mode === "sub_fan" && (
          <div className="p-3 rounded-xl bg-[var(--k-panel)] border border-[var(--k-line)] space-y-3">
            <div className="flex flex-wrap gap-1.5">
              {slice.pushPast.items.map((sub, idx) => (
                <div
                  key={sub.id}
                  className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[var(--k-bg)] border border-[var(--k-line)] text-xs text-[var(--k-fg)]"
                >
                  {sub.customIconUrl ? (
                    <img src={safeIconSrc(sub.customIconUrl)} alt="" className="w-3.5 h-3.5 object-contain" />
                  ) : (
                    <KaonaIcon name={sub.icon} size={13} className="text-[var(--k-accent)]" />
                  )}
                  <span className="max-w-[120px] truncate">{sub.label}</span>
                  <button
                    type="button"
                    onClick={() => {
                      const items = (slice.pushPast as { mode: "sub_fan"; items: SubSliceItem[] }).items.filter(
                        (_, i) => i !== idx
                      );
                      onChange({ ...slice, pushPast: items.length ? { mode: "sub_fan", items } : null });
                    }}
                    className="text-[var(--k-dim)] hover:text-rose-400 cursor-pointer ml-1"
                    title="Retirer de l’éventail"
                  >
                    <KaonaIcon name="X" size={12} />
                  </button>
                </div>
              ))}
            </div>

            {slice.pushPast.items.length < 8 && (
              <div className="space-y-2 pt-2 border-t border-[var(--k-line)]">
                <input
                  type="text"
                  value={fanSearch}
                  onChange={(e) => setFanSearch(e.target.value)}
                  placeholder="Ajouter une icône / action ou application dans l’éventail (max 8)..."
                  className="w-full h-8 px-3 rounded-lg bg-[var(--k-bg)] border border-[var(--k-line)] text-xs text-[var(--k-fg)] focus:outline-none"
                />
                <div className="flex flex-wrap gap-1.5 max-h-28 overflow-y-auto">
                  {fanCandidateItems.map((cand) => (
                    <button
                      key={cand.id}
                      type="button"
                      onClick={() => {
                        const cur = (slice.pushPast as { mode: "sub_fan"; items: SubSliceItem[] }).items;
                        if (cur.length >= 8) return;
                        onChange({
                          ...slice,
                          pushPast: {
                            mode: "sub_fan",
                            items: [
                              ...cur,
                              {
                                id: `sub_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
                                label: cand.label,
                                icon: cand.icon,
                                action: cand.action,
                              },
                            ],
                          },
                        });
                      }}
                      className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[var(--k-bg)] hover:bg-[var(--k-panel-2)] border border-[var(--k-line)] text-[11px] text-[var(--k-muted)] hover:text-[var(--k-fg)] cursor-pointer"
                    >
                      <KaonaIcon name={cand.icon} size={12} className="text-[var(--k-accent)]" />
                      <span>+ {cand.label}</span>
                    </button>
                  ))}
                  {installedApps
                    .filter(
                      (a) =>
                        fanSearch.trim().length >= 2 &&
                        a.name.toLowerCase().includes(fanSearch.trim().toLowerCase())
                    )
                    .slice(0, 6)
                    .map((app) => (
                      <button
                        key={app.targetPath}
                        type="button"
                        onClick={() => {
                          const cur = (slice.pushPast as { mode: "sub_fan"; items: SubSliceItem[] }).items;
                          if (cur.length >= 8) return;
                          onChange({
                            ...slice,
                            pushPast: {
                              mode: "sub_fan",
                              items: [
                                ...cur,
                                {
                                  id: `sub_app_${Date.now()}`,
                                  label: app.name.slice(0, 16),
                                  icon: "AppWindow",
                                  customIconUrl: app.iconDataUrl || undefined,
                                  action: {
                                    type: "open_target",
                                    targetKind: "app",
                                    target: app.targetPath,
                                    args: app.args,
                                    appIconDataUrl: app.iconDataUrl,
                                  },
                                },
                              ],
                            },
                          });
                        }}
                        className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[var(--k-bg)] hover:bg-[var(--k-panel-2)] border border-[var(--k-line)] text-[11px] text-[var(--k-muted)] hover:text-[var(--k-fg)] cursor-pointer"
                      >
                        {app.iconDataUrl ? (
                          <img src={app.iconDataUrl} alt="" className="w-3.5 h-3.5 object-contain" />
                        ) : (
                          <KaonaIcon name="AppWindow" size={12} className="text-[var(--k-accent)]" />
                        )}
                        <span>+ {app.name}</span>
                      </button>
                    ))}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
