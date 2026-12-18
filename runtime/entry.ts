// MarkText's Muya with its UI plugins, as the panel's frame uses it (runtime/frame.ts).

import {
  CodeBlockLanguageSelector,
  EmojiSelector,
  FootnoteTool,
  ImageEditTool,
  ImageResizeBar,
  ImageToolBar,
  InlineFormatToolbar,
  LinkTools,
  Muya,
  ParagraphFrontButton,
  ParagraphFrontMenu,
  ParagraphQuickInsertMenu,
  PreviewToolBar,
  TableColumnToolbar,
  TableDragBar,
  TableRowColumMenu,
} from "@muyajs/core";

export interface EditorOptions {
  markdown: string;
  /** Turns an image's `src` as Muya reads it into a URL the frame can load. */
  resolveImage(src: string): Promise<string>;
  /** Called after each edit, with the document as Markdown. */
  onChange(markdown: string): void;
  openLink(href: string): void;
  /** Asks for a local image path or URL for the image tool's "select" button. */
  pickImage(): Promise<string>;
}

export interface Editor {
  getMarkdown(): string;
  setMarkdown(markdown: string): void;
  focus(): void;
  destroy(): void;
}

// Muya.use registers on the class, and the link tool's handler is fixed there: it calls the
// handler of whichever editor is current. There is one editor per frame.
let current: EditorOptions | null = null;

let registered = false;
function registerPlugins(): void {
  if (registered) return;
  registered = true;
  Muya.use(EmojiSelector);
  Muya.use(FootnoteTool);
  Muya.use(InlineFormatToolbar);
  Muya.use(ImageToolBar);
  Muya.use(ImageResizeBar);
  Muya.use(ImageEditTool, {
    imagePathPicker: () => current?.pickImage() ?? Promise.resolve(""),
  });
  Muya.use(CodeBlockLanguageSelector);
  Muya.use(LinkTools, {
    jumpClick: (link: { href?: string } | null | undefined) => {
      const href = link?.href;
      if (href) current?.openLink(href);
    },
  });
  Muya.use(ParagraphFrontButton);
  Muya.use(ParagraphFrontMenu);
  Muya.use(ParagraphQuickInsertMenu);
  Muya.use(TableColumnToolbar);
  Muya.use(TableDragBar);
  Muya.use(TableRowColumMenu);
  Muya.use(PreviewToolBar);
}

export function createEditor(element: HTMLElement, options: EditorOptions): Editor {
  registerPlugins();
  current = options;
  const muya = new Muya(element, {
    markdown: options.markdown,
    frontMatter: true,
    footnote: true,
    // Read by the image loader that scripts/build-runtime.mjs patches into Muya.
    resolveImage: options.resolveImage,
  } as ConstructorParameters<typeof Muya>[1]);
  muya.init();

  // Muya reports each committed change; one Markdown serialisation per animation frame is plenty.
  let pending = 0;
  const changed = () => {
    if (pending) return;
    pending = requestAnimationFrame(() => {
      pending = 0;
      options.onChange(muya.getMarkdown());
    });
  };
  muya.on("json-change", changed);

  return {
    getMarkdown: () => muya.getMarkdown(),
    setMarkdown: (markdown) => muya.setContent(markdown),
    focus: () => muya.focus(),
    destroy() {
      if (pending) cancelAnimationFrame(pending);
      muya.off("json-change", changed);
      muya.destroy();
      if (current === options) current = null;
    },
  };
}
