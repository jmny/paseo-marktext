// The editor's side of the panel frame. The frame is sandboxed (scripts only, no same-origin), so
// everything it needs from Paseo goes through postMessage to the panel (client/web/frame.ts):
// images on the daemon host, saving pasted images, opening links, and shortcuts for Paseo.

import { createEditor, type Editor } from "./entry";
import type { FrameInit, FrameTheme, ToFrame, ToPanel } from "../shared/protocol";

let editor: Editor | null = null;
let nextId = 0;
const waiting = new Map<number, { resolve(value: string): void; reject(error: Error): void }>();

const post = (message: ToPanel, transfer: Transferable[] = []) => parent.postMessage(message, "*", transfer);

/** Sends a request to the panel and waits for its answer. */
function ask(make: (id: number) => ToPanel, transfer: Transferable[] = []): Promise<string> {
  const id = (nextId += 1);
  return new Promise((resolve, reject) => {
    waiting.set(id, { resolve, reject });
    post(make(id), transfer);
  });
}

// ---------------------------------------------------------------------------
// Images

const imageUrls = new Map<string, Promise<string>>();

/** Muya's image address (file://… for local paths) as a URL this frame can load. */
function resolveImage(src: string): Promise<string> {
  if (!/^file:\/\//i.test(src)) return Promise.resolve(src);
  let url = imageUrls.get(src);
  if (!url) {
    url = ask((id) => ({ type: "image", id, src }));
    // A failure is not kept: the file may appear, or the connection come back.
    url.catch(() => imageUrls.delete(src));
    imageUrls.set(src, url);
  }
  return url;
}

const isImageFile = (file: File) => /^image\/(png|jpeg|gif|webp|avif)$/i.test(file.type);

/** Saves image files beside the document and returns their Markdown. */
async function saveImages(files: File[]): Promise<string> {
  const lines: string[] = [];
  for (const file of files) {
    const buffer = await file.arrayBuffer();
    const path = await ask(
      (id) => ({ type: "save-image", id, mimeType: file.type, name: file.name, bytes: new Uint8Array(buffer) }),
      [buffer],
    );
    const alt = file.name ? file.name.replace(/\.[^.]*$/, "").replace(/[[\]]/g, "") : "";
    lines.push(`![${alt}](${path})`);
  }
  return lines.join("\n");
}

/** Inserts Markdown at the caret by handing Muya a paste of plain text. */
function insertMarkdown(markdown: string): void {
  const data = new DataTransfer();
  data.setData("text/plain", markdown);
  const target = document.activeElement ?? document.body;
  target.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
}

function reportError(error: unknown): void {
  post({ type: "error", message: error instanceof Error ? error.message : String(error) });
}

// Pasted and dropped images become files in assets/ rather than data: URLs in the Markdown.
// These listeners run before Muya's, which sees only the synthetic paste of the Markdown.
document.addEventListener(
  "paste",
  (event) => {
    if (!event.isTrusted || !event.clipboardData) return;
    const files = [...event.clipboardData.files].filter(isImageFile);
    if (files.length === 0 || event.clipboardData.getData("text/plain").trim() !== "") return;
    event.preventDefault();
    event.stopImmediatePropagation();
    saveImages(files).then(insertMarkdown, reportError);
  },
  true,
);

document.addEventListener(
  "dragover",
  (event) => {
    if (event.dataTransfer && [...event.dataTransfer.items].some((item) => item.kind === "file")) {
      event.preventDefault();
      event.dataTransfer.dropEffect = "copy";
    }
  },
  true,
);

document.addEventListener(
  "drop",
  (event) => {
    const files = event.dataTransfer ? [...event.dataTransfer.files].filter(isImageFile) : [];
    if (files.length === 0) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    // Put the caret where the files were dropped.
    const range = document.caretRangeFromPoint?.(event.clientX, event.clientY);
    if (range) {
      const selection = getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
    }
    saveImages(files).then(insertMarkdown, reportError);
  },
  true,
);

/** The image tool's "choose" button: a file picker whose choice is saved beside the document. */
function pickImage(): Promise<string> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = "image/png,image/jpeg,image/gif,image/webp,image/avif";
    input.addEventListener("change", () => {
      const file = input.files?.[0];
      if (!file) return resolve("");
      saveImages([file]).then(
        (markdown) => resolve(/\]\((.*)\)$/.exec(markdown)?.[1] ?? ""),
        (error) => {
          reportError(error);
          resolve("");
        },
      );
    });
    input.click();
  });
}

// ---------------------------------------------------------------------------
// Shortcuts: what the editor leaves alone goes to Paseo (and Cmd/Ctrl+S saves now).

addEventListener("keydown", (event) => {
  if (event.defaultPrevented || !(event.metaKey || event.ctrlKey)) return;
  if (event.key.toLowerCase() === "s") event.preventDefault();
  post({
    type: "key",
    key: event.key,
    code: event.code,
    metaKey: event.metaKey,
    ctrlKey: event.ctrlKey,
    altKey: event.altKey,
    shiftKey: event.shiftKey,
  });
});

// ---------------------------------------------------------------------------
// Theme

function applyTheme(theme: FrameTheme): void {
  const root = document.documentElement.style;
  const mix = (alpha: number) => `color-mix(in srgb, ${theme.foreground} ${alpha}%, transparent)`;
  const values: Record<string, string> = {
    "--theme-color": theme.accent,
    "--highlight-color": `color-mix(in srgb, ${theme.accent} 40%, transparent)`,
    "--selection-color": `color-mix(in srgb, ${theme.accent} 30%, transparent)`,
    "--editor-color": mix(85),
    "--editor-color-80": mix(80),
    "--editor-color-50": mix(50),
    "--editor-color-30": mix(30),
    "--editor-color-10": mix(10),
    "--editor-color-04": mix(4),
    "--editor-bg-color": theme.background,
    "--icon-color": theme.muted,
    "--code-block-bg-color": theme.surface,
    "--table-border-color": theme.border,
    "--input-bg-color": theme.surface,
    "--button-bg-color": theme.surface,
    "--button-border": `1px solid ${theme.border}`,
    "--button-bg-color-hover": theme.surface,
    "--float-bg-color": theme.surface,
    "--float-hover-color": mix(6),
    "--float-border-color": theme.border,
  };
  for (const [name, value] of Object.entries(values)) root.setProperty(name, value);
  document.documentElement.style.colorScheme = theme.dark ? "dark" : "light";
  document.documentElement.classList.toggle("dark", theme.dark);
}

// ---------------------------------------------------------------------------
// Messages from the panel

function onMessage(event: MessageEvent<ToFrame>): void {
  if (event.source !== parent) return;
  const message = event.data;
  switch (message?.type) {
    case "set-markdown": {
      if (!editor) return;
      const scroller = document.scrollingElement;
      const top = scroller?.scrollTop ?? 0;
      editor.setMarkdown(message.markdown);
      if (scroller) scroller.scrollTop = top;
      post({ type: "loaded", markdown: editor.getMarkdown() });
      return;
    }
    case "theme":
      applyTheme(message.theme);
      return;
    case "focus":
      editor?.focus();
      return;
    case "answer": {
      const pending = waiting.get(message.id);
      if (!pending) return;
      waiting.delete(message.id);
      if (message.error !== undefined) pending.reject(new Error(message.error));
      else pending.resolve(message.value ?? "");
      return;
    }
  }
}

export function startFrame(init: FrameInit): void {
  addEventListener("message", onMessage);
  applyTheme(init.theme);
  const element = document.getElementById("editor") as HTMLElement;
  editor = createEditor(element, {
    markdown: init.markdown,
    resolveImage,
    pickImage,
    openLink: (href) => post({ type: "open-link", href }),
    onChange: (markdown) => post({ type: "change", markdown }),
  });
  // Muya writes Markdown its own way; the panel compares edits with this, not with the file.
  post({ type: "loaded", markdown: editor.getMarkdown() });
}
