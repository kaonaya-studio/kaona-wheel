import React, { useEffect, useMemo, useState } from "react";
import type { DropShelfFileEntry, DropShelfState, KaonaWheelConfig, SupportedLocale } from "../types/wheel";
import { wheelBridge } from "../bridge/wheelBridge";
import { haptics } from "../core/haptics";
import { KaonaIcon } from "../core/icons";
import { applyDocumentLocale, resolveLocale, t } from "../core/i18n";
import { tp } from "../core/i18nPanels";

function formatBytes(bytes: number, locale: SupportedLocale): string {
  const isFr = locale === "fr";
  if (!Number.isFinite(bytes) || bytes <= 0) return isFr ? "0 Ko" : "0 KB";
  if (bytes < 1024) return `${bytes} ${isFr ? "o" : "B"}`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} ${isFr ? "Ko" : "KB"}`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} ${isFr ? "Mo" : "MB"}`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} ${isFr ? "Go" : "GB"}`;
}

function resolveFileIconName(entry: DropShelfFileEntry): string {
  if (entry.isDirectory) return "FolderOpen";
  const ext = (entry.ext || "").toLowerCase();
  if ([".png", ".jpg", ".jpeg", ".webp", ".gif", ".svg", ".avif", ".heic", ".bmp"].includes(ext)) {
    return "Image";
  }
  if ([".mp4", ".mov", ".mkv", ".webm", ".avi"].includes(ext)) {
    return "Film";
  }
  if ([".mp3", ".wav", ".flac", ".ogg", ".m4a", ".aac"].includes(ext)) {
    return "FileAudio";
  }
  if ([".zip", ".7z", ".rar", ".tar", ".gz"].includes(ext)) {
    return "Archive";
  }
  if (
    [
      ".ts",
      ".tsx",
      ".js",
      ".jsx",
      ".json",
      ".py",
      ".cs",
      ".swift",
      ".rs",
      ".go",
      ".html",
      ".css",
    ].includes(ext)
  ) {
    return "FileCode";
  }
  return "FileText";
}

export const FloatingDropShelf: React.FC = () => {
  const [state, setState] = useState<DropShelfState>({ files: [], collapsed: false });
  const [dragOver, setDragOver] = useState(false);
  const [locale, setLocale] = useState<SupportedLocale>("en");
  const [feedback, setFeedback] = useState<string | null>(null);

  const flashFeedback = (msg: string) => {
    setFeedback(msg);
    window.setTimeout(() => setFeedback(null), 2000);
  };

  useEffect(() => {
    wheelBridge
      .getBootstrap()
      .then((boot) => {
        const cfg = boot.config;
        document.documentElement.dataset.theme = cfg.settings.theme || "glass";
        const resolved = resolveLocale(cfg.settings.language, boot.systemLocale || "en");
        setLocale(resolved);
        applyDocumentLocale(resolved);
      })
      .catch(() => {});

    wheelBridge
      .getShelfState()
      .then((st) => {
        if (st) setState(st);
      })
      .catch(() => {});

    const unsubs = [
      wheelBridge.onEvent<DropShelfState>("shelf:updated", (next) => {
        if (next) setState(next);
      }),
      wheelBridge.onEvent<KaonaWheelConfig>("config:updated", (cfg) => {
        if (!cfg) return;
        document.documentElement.dataset.theme = cfg.settings.theme || "glass";
        const resolved = resolveLocale(cfg.settings.language, navigator.language || "en");
        setLocale(resolved);
        applyDocumentLocale(resolved);
      }),
    ];

    return () => unsubs.forEach((u) => u());
  }, []);

  const allPaths = useMemo(() => state.files.map((f) => f.path), [state.files]);

  const handleInboundDrop = async (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setDragOver(false);
    const droppedFiles = Array.from(e.dataTransfer.files || []);
    const paths = wheelBridge.getPathsForDroppedFiles(droppedFiles);
    if (paths.length > 0) {
      haptics.confirmFire();
      const updated = await wheelBridge.addFilesToShelf(paths);
      setState(updated);
      flashFeedback(`+${paths.length}`);
    }
  };

  const handleNativeOutboundDrag = (
    e: React.DragEvent<HTMLElement>,
    paths: string[]
  ) => {
    e.preventDefault();
    if (!paths.length) return;
    haptics.confirmFire();
    wheelBridge.startShelfNativeDrag(paths);
  };

  // Collapsed compact badge pill (172x52 window)
  if (state.collapsed) {
    return (
      <div
        className="w-full h-full p-1 flex items-center select-none"
        onDragOver={(e) => {
          e.preventDefault();
          setDragOver(true);
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={handleInboundDrop}
      >
        <div
          className={`w-full h-full rounded-full px-2.5 flex items-center justify-between gap-1.5 border shadow-xl transition ${
            dragOver
              ? "bg-[var(--kg-tint-soft)] border-transparent"
              : "bg-[var(--k-surface)] border-[var(--k-line-strong)]"
          }`}
          style={{ backdropFilter: "blur(18px)" }}
        >
          <div
            className="flex items-center gap-1.5 min-w-0 app-drag-region py-1 pl-0.5"
            title={tp(locale, "shelf.title")}
          >
            <KaonaIcon name="Layers" size={13} className="text-[var(--k-accent)] shrink-0" />
          </div>

          <div
            draggable={allPaths.length > 0}
            onDragStart={(e) => handleNativeOutboundDrag(e, allPaths)}
            onClick={() => wheelBridge.setShelfCollapsed(false)}
            className="flex-1 min-w-0 flex items-center justify-center gap-1 text-[11px] font-semibold text-[var(--k-fg)] cursor-grab active:cursor-grabbing app-no-drag truncate"
            title={tp(locale, "shelf.dragOutHint")}
          >
            <span className="truncate">
              {allPaths.length} · {tp(locale, "shelf.title")}
            </span>
          </div>

          <div className="flex items-center gap-0.5 app-no-drag shrink-0">
            <button
              type="button"
              onClick={() => wheelBridge.setShelfCollapsed(false)}
              className="w-6 h-6 rounded-full flex items-center justify-center text-[var(--k-muted)] hover:text-[var(--k-fg)] hover:bg-[var(--k-panel-2)] cursor-pointer"
              title={tp(locale, "shelf.title")}
            >
              <KaonaIcon name="Maximize2" size={11.5} />
            </button>
            <button
              type="button"
              onClick={() => wheelBridge.closeDropShelf()}
              className="w-6 h-6 rounded-full flex items-center justify-center text-[var(--k-dim)] hover:text-[var(--k-danger)] hover:bg-rose-500/15 cursor-pointer"
              title={t(locale, "topbar.close")}
            >
              <KaonaIcon name="X" size={12} />
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      className="w-full h-full p-1.5 flex flex-col select-none"
      onDragOver={(e) => {
        e.preventDefault();
        if (!dragOver) setDragOver(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setDragOver(false);
      }}
      onDrop={handleInboundDrop}
    >
      <div
        className={`w-full h-full rounded-2xl flex flex-col overflow-hidden border shadow-2xl transition ${
          dragOver
            ? "bg-[var(--k-surface)] border-[var(--k-accent)]"
            : "bg-[var(--k-surface)] border-[var(--k-line-strong)]"
        }`}
        style={{ backdropFilter: "blur(22px)" }}
      >
        {/* Top Draggable Titlebar */}
        <div className="flex items-center justify-between gap-2 px-3 py-2 border-b border-[var(--k-line)] app-drag-region">
          <div className="flex items-center gap-2 min-w-0">
            <div className="w-6 h-6 rounded-lg bg-[var(--k-panel-2)] border border-[var(--k-line)] flex items-center justify-center text-[var(--k-accent)] shrink-0">
              <KaonaIcon name="Layers" size={13} />
            </div>
            <div className="min-w-0">
              <div className="text-xs font-semibold text-[var(--k-fg)] leading-tight truncate">
                {tp(locale, "shelf.title")}
              </div>
              <div className="text-[10px] text-[var(--k-dim)] leading-tight truncate">
                {feedback
                  ? feedback
                  : state.files.length === 0
                  ? tp(locale, "shelf.dropZoneTitle")
                  : `${state.files.length} · ${tp(locale, "shelf.dragAllBtn")}`}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1 app-no-drag shrink-0">
            <button
              type="button"
              onClick={async () => {
                await wheelBridge.shelfAction({ op: "pick_add" });
                const fresh = await wheelBridge.getShelfState();
                setState(fresh);
              }}
              className="w-6 h-6 rounded-lg bg-[var(--k-panel)] hover:bg-[var(--k-panel-2)] border border-[var(--k-line)] flex items-center justify-center text-[var(--k-muted)] hover:text-[var(--k-accent)] cursor-pointer"
              title={tp(locale, "shelf.addFilesBtn")}
            >
              <KaonaIcon name="Plus" size={12.5} />
            </button>
            <button
              type="button"
              onClick={() => wheelBridge.setShelfCollapsed(true)}
              className="w-6 h-6 rounded-lg bg-[var(--k-panel)] hover:bg-[var(--k-panel-2)] border border-[var(--k-line)] flex items-center justify-center text-[var(--k-muted)] hover:text-[var(--k-fg)] cursor-pointer"
              title={tp(locale, "shelf.collapseHint")}
            >
              <KaonaIcon name="Minimize2" size={12} />
            </button>
            {state.files.length > 0 && (
              <button
                type="button"
                onClick={async () => {
                  const cleared = await wheelBridge.clearDropShelf();
                  setState(cleared);
                }}
                className="w-6 h-6 rounded-lg bg-[var(--k-panel)] hover:bg-rose-500/15 border border-[var(--k-line)] flex items-center justify-center text-[var(--k-dim)] hover:text-[var(--k-danger)] cursor-pointer"
                title={tp(locale, "shelf.clearAll")}
              >
                <KaonaIcon name="Trash2" size={12} />
              </button>
            )}
            <button
              type="button"
              onClick={() => wheelBridge.closeDropShelf()}
              className="w-6 h-6 rounded-lg bg-[var(--k-panel)] hover:bg-rose-500/15 border border-[var(--k-line)] flex items-center justify-center text-[var(--k-dim)] hover:text-[var(--k-danger)] cursor-pointer"
              title={t(locale, "topbar.close")}
            >
              <KaonaIcon name="X" size={12.5} />
            </button>
          </div>
        </div>

        {/* File Cards List / Empty Drop Target */}
        <div className="flex-1 overflow-y-auto p-2 space-y-1.5 app-no-drag">
          {state.files.length === 0 ? (
            <div className="h-full min-h-[112px] rounded-xl border border-dashed border-[var(--k-line-strong)] bg-[var(--k-panel)] flex flex-col items-center justify-center text-center px-4 py-3 gap-1.5">
              <KaonaIcon name="FolderOpen" size={20} className="text-[var(--k-accent)] opacity-85" />
              <div className="text-[11.5px] font-medium text-[var(--k-fg)]">
                {tp(locale, "shelf.dropZoneTitle")}
              </div>
              <div className="text-[10px] text-[var(--k-dim)] leading-snug">
                {tp(locale, "shelf.dropZoneSub")}
              </div>
            </div>
          ) : (
            state.files.map((item) => (
              <div
                key={item.path}
                draggable
                onDragStart={(e) => handleNativeOutboundDrag(e, [item.path])}
                className="group flex items-center justify-between gap-2 p-2 rounded-xl bg-[var(--k-panel)] hover:bg-[var(--k-panel-2)] border border-[var(--k-line)] hover:border-[var(--k-accent)]/60 cursor-grab active:cursor-grabbing transition"
                title={`${tp(locale, "shelf.dragOutHint")} (${item.name})`}
              >
                <div className="flex items-center gap-2 min-w-0 flex-1">
                  {item.thumbDataUrl ? (
                    <img
                      src={item.thumbDataUrl}
                      alt={item.name}
                      draggable={false}
                      className="w-8 h-8 rounded-lg object-cover border border-[var(--k-line)] shrink-0 pointer-events-none"
                    />
                  ) : (
                    <div className="w-8 h-8 rounded-lg bg-[var(--k-panel-2)] border border-[var(--k-line)] flex items-center justify-center text-[var(--k-accent)] shrink-0 pointer-events-none">
                      <KaonaIcon name={resolveFileIconName(item)} size={14} />
                    </div>
                  )}

                  <div className="min-w-0 flex-1 pointer-events-none">
                    <div className="text-[11.5px] font-medium text-[var(--k-fg)] truncate">
                      {item.name}
                    </div>
                    <div className="text-[10px] font-mono text-[var(--k-dim)] truncate">
                      {formatBytes(item.size, locale)}
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-0.5 shrink-0 opacity-80 group-hover:opacity-100">
                  <button
                    type="button"
                    onClick={async (e) => {
                      e.stopPropagation();
                      const res = await wheelBridge.sendFileViaLocalSend({
                        filePath: item.path,
                        mode: "localsend",
                      });
                      flashFeedback(res.message || "LocalSend");
                    }}
                    className="w-6 h-6 rounded-md hover:bg-[var(--k-surface)] flex items-center justify-center text-[var(--k-muted)] hover:text-[var(--k-accent)] cursor-pointer"
                    title="LocalSend"
                  >
                    <KaonaIcon name="Send" size={11.5} />
                  </button>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      wheelBridge.shelfAction({ op: "copy_path", filePath: item.path });
                      flashFeedback(item.name);
                    }}
                    className="w-6 h-6 rounded-md hover:bg-[var(--k-surface)] flex items-center justify-center text-[var(--k-muted)] hover:text-[var(--k-fg)] cursor-pointer"
                    title="Copy Path"
                  >
                    <KaonaIcon name="Copy" size={11.5} />
                  </button>
                  <button
                    type="button"
                    onClick={async (e) => {
                      e.stopPropagation();
                      const next = await wheelBridge.removeShelfFile(item.path);
                      setState(next);
                    }}
                    className="w-6 h-6 rounded-md hover:bg-rose-500/15 flex items-center justify-center text-[var(--k-dim)] hover:text-[var(--k-danger)] cursor-pointer"
                    title={t(locale, "profiles.delete")}
                  >
                    <KaonaIcon name="X" size={12} />
                  </button>
                </div>
              </div>
            ))
          )}
        </div>

        {/* Bottom Primary Outbound Drag-All Bar */}
        {state.files.length > 0 && (
          <div className="p-2 pt-1.5 border-t border-[var(--k-line)] app-no-drag">
            <div
              draggable
              onDragStart={(e) => handleNativeOutboundDrag(e, allPaths)}
              className="w-full k-btn-accent py-1.5 px-3 rounded-xl text-[11.5px] font-semibold flex items-center justify-center gap-1.5 cursor-grab active:cursor-grabbing select-none"
              title={tp(locale, "shelf.dragOutHint")}
            >
              <KaonaIcon name="ExternalLink" size={12.5} />
              <span>
                {tp(locale, "shelf.dragAllBtn")} ({state.files.length})
              </span>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

export default FloatingDropShelf;
