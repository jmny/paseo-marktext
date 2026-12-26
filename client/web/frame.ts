import type { FrameInit, FrameTheme, ToFrame, ToPanel } from "../../shared/protocol";

// The panel's side of the editor frame. The editor (MarkText's Muya) runs in an iframe sandboxed
// to scripts only: its stylesheet styles `body` and other global selectors, and the document it
// renders comes from the file, so neither may reach Paseo's own page. Everything the editor needs
// from Paseo arrives through postMessage, answered here.
//
// Only web reaches this module (see client/panel.tsx); the native apps never evaluate it.

export interface RuntimeSource {
  js: string;
  css: string;
}

export interface FrameOptions {
  init: FrameInit;
  loadRuntime(): Promise<RuntimeSource>;
  readImage(src: string): Promise<{ mimeType: string; base64: string }>;
  saveImage(image: { mimeType: string; name: string; base64: string }): Promise<string>;
  openLink(href: string): void;
  onLoaded(markdown: string): void;
  onChange(markdown: string): void;
  onSave(): void;
  onError(message: string): void;
}

export interface FrameView {
  setMarkdown(markdown: string): void;
  setTheme(theme: FrameTheme): void;
  focus(): void;
  destroy(): void;
}

// The loader runs the editor script and stylesheet the panel sends; the frame has no URL to load
// them from. Inline scripts run because the frame's document is written, not fetched.
const LOADER = `<!doctype html>
<html><head><meta charset="utf-8">
<style>
html, body { margin: 0; min-height: 100%; background: var(--editor-bg-color, #fff); }
#editor { box-sizing: border-box; max-width: 860px; margin: 0 auto; padding: 24px 40px 40vh; min-height: 100vh; }
</style></head>
<body><div id="editor"></div>
<script>
addEventListener("message", function boot(event) {
  if (event.source !== parent || !event.data || event.data.type !== "boot") return;
  removeEventListener("message", boot);
  try {
    var style = document.createElement("style");
    style.textContent = event.data.css;
    document.head.appendChild(style);
    var script = document.createElement("script");
    script.textContent = event.data.js;
    document.head.appendChild(script);
    MarkTextRuntime.startFrame(event.data.init);
  } catch (error) {
    parent.postMessage({ type: "error", message: "The editor did not start: " + (error && error.message || error) }, "*");
  }
});
parent.postMessage({ type: "loader-ready" }, "*");
</script></body></html>`;

/** Bytes as base64, encoded by the browser (a data: URL without its header). */
function toBase64(bytes: Uint8Array): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const url = String(reader.result);
      resolve(url.slice(url.indexOf(",") + 1));
    };
    reader.onerror = () => reject(reader.error ?? new Error("Could not read the image."));
    reader.readAsDataURL(new Blob([bytes as Uint8Array<ArrayBuffer>]));
  });
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function mountFrame(hostElement: unknown, options: FrameOptions): FrameView {
  const host = hostElement as HTMLElement;
  const frame = document.createElement("iframe");
  frame.title = "MarkText editor";
  frame.setAttribute("sandbox", "allow-scripts");
  frame.setAttribute("allow", "clipboard-read; clipboard-write");
  Object.assign(frame.style, { border: "0", width: "100%", height: "100%", display: "block" });
  frame.srcdoc = LOADER;

  let destroyed = false;
  const send = (message: ToFrame) => {
    if (!destroyed) frame.contentWindow?.postMessage(message, "*");
  };
  const answer = (id: number, work: Promise<string>) =>
    work.then(
      (value) => send({ type: "answer", id, value }),
      (error) => send({ type: "answer", id, error: messageOf(error) }),
    );

  const onMessage = (event: MessageEvent<ToPanel>) => {
    if (event.source !== frame.contentWindow || destroyed) return;
    const message = event.data;
    switch (message?.type) {
      case "loader-ready":
        options.loadRuntime().then(
          ({ js, css }) => send({ type: "boot", js, css, init: options.init }),
          (error) => options.onError(`Could not load the editor: ${messageOf(error)}`),
        );
        return;
      case "loaded":
        options.onLoaded(message.markdown);
        return;
      case "change":
        options.onChange(message.markdown);
        return;
      case "image":
        void answer(
          message.id,
          options.readImage(message.src).then(({ mimeType, base64 }) => `data:${mimeType};base64,${base64}`),
        );
        return;
      case "save-image":
        void answer(
          message.id,
          toBase64(message.bytes).then((base64) =>
            options.saveImage({ mimeType: message.mimeType, name: message.name, base64 }),
          ),
        );
        return;
      case "open-link":
        options.openLink(message.href);
        return;
      case "key": {
        const { type: _type, ...init } = message;
        if (init.key.toLowerCase() === "s" && (init.metaKey || init.ctrlKey)) {
          options.onSave();
          return;
        }
        // Paseo's shortcuts listen on its page; replay the keystroke there.
        frame.dispatchEvent(new KeyboardEvent("keydown", { ...init, bubbles: true, cancelable: true }));
        return;
      }
      case "error":
        options.onError(message.message);
        return;
    }
  };
  window.addEventListener("message", onMessage);
  host.appendChild(frame);

  return {
    setMarkdown: (markdown) => send({ type: "set-markdown", markdown }),
    setTheme: (theme) => send({ type: "theme", theme }),
    focus: () => {
      frame.focus();
      send({ type: "focus" });
    },
    destroy() {
      destroyed = true;
      window.removeEventListener("message", onMessage);
      frame.remove();
    },
  };
}

/** Text from gzipped bytes, with the browser's own decompressor. */
export async function gunzipText(bytes: Uint8Array): Promise<string> {
  const stream = new Blob([bytes as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Response(stream).text();
}
