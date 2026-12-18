import type { PluginTheme } from "@getpaseo/plugin";
import type { PluginFilePanelProps } from "@getpaseo/plugin/client";
import {
  openExternalUrl,
  PluginFileConflictError,
  PluginFileDeletedError,
  useRpc,
  useWorkspace,
} from "@getpaseo/plugin/client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import type { FrameTheme } from "../shared/protocol";
import { readImage, runtimePart, saveImage } from "../shared/rpc";
import { type FrameView, gunzipText, mountFrame, type RuntimeSource } from "./web/frame";

/** Saved this long after the last edit, as Paseo's own editor does. */
const SAVE_DELAY_MS = 800;
/** A failed save (most often a reconnecting app) is tried again after this long. */
const SAVE_RETRY_MS = 3000;

type FileState = "loading" | "ready" | "conflict" | "deleted";

// The runtime is the same for every tab; fetch and decompress it once per app session.
let runtime: Promise<RuntimeSource> | null = null;

function frameTheme({ colors }: PluginTheme): FrameTheme {
  return {
    dark: luminance(colors.surface0) < 0.5,
    background: colors.surface0,
    surface: colors.surface1,
    foreground: colors.foreground,
    muted: colors.foregroundMuted,
    accent: colors.accent,
    border: colors.border,
  };
}

/** Relative luminance of a #rgb / #rrggbb colour; 1 (light) when it cannot tell. */
function luminance(color: string): number {
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(color.trim())?.[1];
  if (!hex) return 1;
  const full = hex.length === 3 ? [...hex].map((c) => c + c).join("") : hex;
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16) / 255);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** The folder local images may come from: the workspace when it holds the file, else the file's folder. */
function imageRoot(file: string, workspace: string | null): string {
  const separator = file.includes("\\") && !file.includes("/") ? "\\" : "/";
  if (workspace) {
    const prefix = workspace.endsWith(separator) ? workspace : workspace + separator;
    if (file.startsWith(prefix)) return workspace;
  }
  return file.slice(0, Math.max(file.lastIndexOf(separator), 1));
}

export function EditorPanel({ file, tab, theme, workspaceId }: PluginFilePanelProps) {
  const { setModified } = tab;
  const fetchRuntime = useRpc(runtimePart);
  const fetchImage = useRpc(readImage);
  const storeImage = useRpc(saveImage);
  const workspaceDir = useWorkspace(workspaceId, (workspace) => workspace.directory);

  const host = useRef<View>(null);
  const view = useRef<FrameView | null>(null);
  /** The document as the editor wrote it when it last loaded or saved it. */
  const baseline = useRef<string | null>(null);
  /** Edits not yet written, as Markdown. */
  const unsaved = useRef<string | null>(null);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [state, setState] = useState<FileState>("loading");
  const [error, setError] = useState<string | null>(null);

  // Handlers read the latest props through refs: the frame keeps the functions it was given.
  const latest = useRef({ file, fetchRuntime, fetchImage, storeImage, workspaceDir, theme });
  latest.current = { file, fetchRuntime, fetchImage, storeImage, workspaceDir, theme };

  const save = useCallback(
    async (force: boolean) => {
      if (saveTimer.current !== undefined) clearTimeout(saveTimer.current);
      saveTimer.current = undefined;
      const next = unsaved.current;
      if (next === null) return;
      try {
        await latest.current.file.writeText(next, { force });
      } catch (cause) {
        if (cause instanceof PluginFileConflictError) setState("conflict");
        else if (cause instanceof PluginFileDeletedError) setState("deleted");
        else {
          setError(`Not saved: ${messageOf(cause)}`);
          saveTimer.current = setTimeout(() => void saveRef.current(false), SAVE_RETRY_MS);
        }
        return;
      }
      baseline.current = next;
      if (unsaved.current === next) {
        unsaved.current = null;
        setModified(false);
      }
      setError(null);
      setState("ready");
    },
    [setModified],
  );
  const saveRef = useRef(save);
  saveRef.current = save;

  const scheduleSave = useCallback(() => {
    if (saveTimer.current !== undefined) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => void saveRef.current(false), SAVE_DELAY_MS);
  }, []);

  /** Shows the file as it is on disk, dropping unsaved edits. */
  const reload = useCallback(async () => {
    try {
      const text = await latest.current.file.readText();
      unsaved.current = null;
      setModified(false);
      setError(null);
      setState("ready");
      view.current?.setMarkdown(text);
    } catch (cause) {
      if (cause instanceof PluginFileDeletedError) setState("deleted");
      else setError(messageOf(cause));
    }
  }, [setModified]);
  const reloadRef = useRef(reload);
  reloadRef.current = reload;

  // Once per file: the host re-renders the panel often, and mounting again would drop edits.
  useEffect(() => {
    let disposed = false;
    let unwatch: () => void = () => {};
    void (async () => {
      let text: string;
      try {
        text = await file.readText();
      } catch (cause) {
        if (!disposed) setError(messageOf(cause));
        return;
      }
      if (disposed || !host.current) return;
      view.current = mountFrame(host.current, {
        init: { markdown: text, theme: frameTheme(latest.current.theme) },
        loadRuntime() {
          runtime ??= Promise.all([
            latest.current.fetchRuntime({ part: "js" }),
            latest.current.fetchRuntime({ part: "css" }),
          ])
            .then(async ([js, css]) => ({ js: await gunzipText(js.gzip), css: await gunzipText(css.gzip) }))
            .catch((cause: unknown) => {
              runtime = null;
              throw cause;
            });
          return runtime;
        },
        readImage: (src) =>
          latest.current.fetchImage({
            document: latest.current.file.path,
            root: imageRoot(latest.current.file.path, latest.current.workspaceDir),
            src,
          }),
        saveImage: async (image) =>
          (
            await latest.current.storeImage({
              document: latest.current.file.path,
              mimeType: image.mimeType,
              name: image.name,
              bytes: image.bytes as Uint8Array<ArrayBuffer>,
            })
          ).path,
        openLink: (href) => {
          if (/^(https?|mailto):/i.test(href)) void openExternalUrl(href);
        },
        onLoaded(markdown) {
          baseline.current = markdown;
          if (unsaved.current === null) setState("ready");
        },
        onChange(markdown) {
          // Muya reformats Markdown as it loads it; only a real edit counts, so an untouched file
          // is never rewritten.
          if (markdown === (unsaved.current ?? baseline.current)) return;
          if (markdown === baseline.current) {
            unsaved.current = null;
            setModified(false);
            if (saveTimer.current !== undefined) clearTimeout(saveTimer.current);
            saveTimer.current = undefined;
            return;
          }
          unsaved.current = markdown;
          setModified(true);
          scheduleSave();
        },
        onSave: () => void saveRef.current(false),
        onError: (message) => setError(message),
      });
      unwatch = file.watch((event) => {
        if (event.type === "deleted") setState("deleted");
        else if (unsaved.current === null) void reloadRef.current();
        else setState("conflict");
      });
    })();
    return () => {
      disposed = true;
      unwatch();
      if (saveTimer.current !== undefined) clearTimeout(saveTimer.current);
      // Auto-save: what was typed just before closing is written too.
      if (unsaved.current !== null) {
        void file.writeText(unsaved.current).catch((cause) => {
          console.warn(`[marktext] unsaved edits to ${file.name} were not written: ${messageOf(cause)}`);
        });
      }
      view.current?.destroy();
      view.current = null;
    };
  }, [file, scheduleSave, setModified]);

  useEffect(() => {
    view.current?.setTheme(frameTheme(theme));
  }, [theme]);

  const styles = useMemo(() => buildStyles(theme), [theme]);

  return (
    <View style={styles.panel}>
      {state === "conflict" ? (
        <Banner
          styles={styles}
          text="This file changed on disk while you were editing it."
          actions={[
            { label: "Reload", onPress: () => void reload() },
            { label: "Keep mine", onPress: () => void save(true) },
          ]}
        />
      ) : null}
      {state === "deleted" ? (
        <Banner
          styles={styles}
          text="This file was deleted on disk."
          actions={unsaved.current !== null ? [{ label: "Save it again", onPress: () => void save(true) }] : []}
        />
      ) : null}
      {error ? <Banner styles={styles} text={error} actions={[{ label: "Dismiss", onPress: () => setError(null) }]} /> : null}
      <View ref={host} style={styles.editor} testID="marktext-editor" />
      {state === "loading" && !error ? (
        <View style={styles.loading} pointerEvents="none">
          <Text style={styles.muted}>Loading…</Text>
        </View>
      ) : null}
    </View>
  );
}

type Styles = ReturnType<typeof buildStyles>;

function Banner({
  styles,
  text,
  actions,
}: {
  styles: Styles;
  text: string;
  actions: { label: string; onPress: () => void }[];
}) {
  return (
    <View style={styles.banner}>
      <Text style={styles.bannerText}>{text}</Text>
      {actions.map((action) => (
        <Pressable key={action.label} accessibilityRole="button" onPress={action.onPress} style={styles.button}>
          <Text style={styles.buttonText}>{action.label}</Text>
        </Pressable>
      ))}
    </View>
  );
}

function buildStyles({ colors }: PluginTheme) {
  return {
    panel: { flex: 1, backgroundColor: colors.surface0 },
    editor: { flex: 1 },
    loading: {
      position: "absolute" as const,
      top: 0,
      left: 0,
      right: 0,
      bottom: 0,
      alignItems: "center" as const,
      justifyContent: "center" as const,
    },
    muted: { color: colors.foregroundMuted, fontSize: 13 },
    banner: {
      flexDirection: "row" as const,
      alignItems: "center" as const,
      gap: 10,
      paddingHorizontal: 12,
      paddingVertical: 8,
      borderBottomWidth: 1,
      borderBottomColor: colors.border,
      backgroundColor: colors.surface1,
    },
    bannerText: { flex: 1, color: colors.foreground, fontSize: 13 },
    button: {
      paddingVertical: 4,
      paddingHorizontal: 10,
      borderRadius: 6,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.surface2,
    },
    buttonText: { color: colors.foreground, fontSize: 12 },
  };
}
