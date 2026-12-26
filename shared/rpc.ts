import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

// Calls from the panel to the plugin's server code on the daemon host.
//
// Paseo carries bytes only when a `Uint8Array` is the whole input or output; one inside an object
// is refused. Calls that need other fields beside the bytes send them as base64.

/** One part of the editor runtime, gzipped (see scripts/build-runtime.mjs). */
export const runtimePart = defineRpc({
  name: "marktext.runtime",
  input: z.object({ part: z.enum(["js", "css"]) }),
  output: z.instanceof(Uint8Array),
});

/** Largest image the editor shows or saves. */
export const MAX_IMAGE_BYTES = 16 * 1024 * 1024;

/**
 * A local image the document refers to. `src` is the image's address as written in the Markdown
 * (relative to the document, or absolute); `root` is the folder images may come from.
 */
export const readImage = defineRpc({
  name: "marktext.image.read",
  input: z.object({ document: z.string().min(1), root: z.string().min(1), src: z.string().min(1) }),
  output: z.object({ mimeType: z.string(), base64: z.string() }),
});

/**
 * Saves a pasted, dropped or picked image next to the document, in an `assets` folder, and
 * returns its path relative to the document, ready for `![](…)`.
 */
export const saveImage = defineRpc({
  name: "marktext.image.save",
  input: z.object({
    document: z.string().min(1),
    mimeType: z.string(),
    name: z.string().optional(),
    base64: z.string(),
  }),
  output: z.object({ path: z.string() }),
});
