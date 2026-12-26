import { promises as fs } from "node:fs";
import path from "node:path";
import { MAX_IMAGE_BYTES } from "../shared/rpc";

// Local images on the daemon host: read for display, and written when one is pasted, dropped or
// picked in the editor.

const READ_TYPES: Readonly<Record<string, string>> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".svg": "image/svg+xml",
  ".bmp": "image/bmp",
  ".ico": "image/x-icon",
};

const SAVE_EXTENSIONS: Readonly<Record<string, string>> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/avif": "avif",
};

const isInside = (root: string, candidate: string) =>
  candidate === root || candidate.startsWith(root.endsWith(path.sep) ? root : root + path.sep);

/** The paths an image address may mean: as written, and percent-decoded, without ?query or #hash. */
function candidates(src: string): string[] {
  const raw = src.replace(/^file:\/\//i, "");
  const out = new Set<string>([raw]);
  const bare = raw.split(/[?#]/)[0];
  out.add(bare);
  for (const value of [raw, bare]) {
    try {
      out.add(decodeURIComponent(value));
    } catch {
      // Not percent-encoded.
    }
  }
  return [...out].filter(Boolean);
}

/**
 * The bytes of an image the document shows. Relative addresses resolve against the document's
 * folder; the file must be an image, at most MAX_IMAGE_BYTES, and inside `root` once symlinks
 * are followed, so a document cannot pull in images from elsewhere on the host.
 */
export async function readImage({ document, root, src }: { document: string; root: string; src: string }) {
  const realRoot = await fs.realpath(root);
  for (const candidate of candidates(src)) {
    const absolute = path.isAbsolute(candidate) ? candidate : path.resolve(path.dirname(document), candidate);
    const mimeType = READ_TYPES[path.extname(absolute).toLowerCase()];
    if (!mimeType) continue;
    let real: string;
    try {
      real = await fs.realpath(absolute);
    } catch {
      continue;
    }
    if (!isInside(realRoot, real)) throw new Error(`Image outside the workspace: ${src}`);
    const stats = await fs.stat(real);
    if (!stats.isFile()) continue;
    if (stats.size > MAX_IMAGE_BYTES) throw new Error(`Image too large to show: ${src}`);
    return { mimeType, base64: await fs.readFile(real, "base64") };
  }
  throw new Error(`Image not found: ${src}`);
}

const pad = (value: number) => String(value).padStart(2, "0");
const stamp = (date: Date) =>
  `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;

/** A file name made of letters, digits, `-`, `_` and `.`, without its extension. */
function baseName(name: string | undefined): string {
  const stem = path.basename(name ?? "").replace(/\.[^.]*$/, "");
  const clean = stem.normalize("NFKD").replace(/[^\w.-]+/g, "-").replace(/^[-.]+|[-.]+$/g, "");
  return clean.slice(0, 80);
}

/**
 * Writes an image into `assets/` beside the document, never over an existing file, and returns
 * its path relative to the document.
 */
export async function saveImage({
  document,
  mimeType,
  name,
  base64,
}: {
  document: string;
  mimeType: string;
  name?: string;
  base64: string;
}) {
  const extension = SAVE_EXTENSIONS[mimeType.toLowerCase()];
  if (!extension) throw new Error(`Unsupported image type: ${mimeType || "unknown"}`);
  const bytes = Buffer.from(base64, "base64");
  if (bytes.byteLength > MAX_IMAGE_BYTES) throw new Error("Image too large to save (over 16 MB).");
  const folder = path.join(path.dirname(document), "assets");
  await fs.mkdir(folder, { recursive: true });
  const stem = baseName(name) || `${baseName(path.basename(document)) || "image"}-${stamp(new Date())}`;
  for (let attempt = 0; attempt < 1000; attempt += 1) {
    const file = `${stem}${attempt === 0 ? "" : `-${attempt}`}.${extension}`;
    try {
      await fs.writeFile(path.join(folder, file), bytes, { flag: "wx" });
      return { path: `assets/${file}` };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  }
  throw new Error("Could not find a free file name in assets/.");
}
