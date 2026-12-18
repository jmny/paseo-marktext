// Messages between the panel (client/web/frame.ts) and the editor in its sandboxed frame
// (runtime/frame.ts). Types only: the two sides are bundled separately.

export interface FrameTheme {
  dark: boolean;
  background: string;
  surface: string;
  foreground: string;
  muted: string;
  accent: string;
  border: string;
}

export interface FrameInit {
  markdown: string;
  theme: FrameTheme;
}

/** Panel → frame. */
export type ToFrame =
  | { type: "boot"; js: string; css: string; init: FrameInit }
  | { type: "set-markdown"; markdown: string }
  | { type: "theme"; theme: FrameTheme }
  | { type: "focus" }
  | { type: "answer"; id: number; value?: string; error?: string };

/** Frame → panel. */
export type ToPanel =
  | { type: "loader-ready" }
  /** The editor shows a document; `markdown` is it as the editor writes it. */
  | { type: "loaded"; markdown: string }
  | { type: "change"; markdown: string }
  | { type: "image"; id: number; src: string }
  | { type: "save-image"; id: number; mimeType: string; name: string; bytes: Uint8Array }
  | { type: "open-link"; href: string }
  | {
      type: "key";
      key: string;
      code: string;
      metaKey: boolean;
      ctrlKey: boolean;
      altKey: boolean;
      shiftKey: boolean;
    }
  | { type: "error"; message: string };
