import type { PluginServerContext } from "@getpaseo/plugin/server";
import { readImage, saveImage } from "./server/images";
import { RUNTIME_CSS, RUNTIME_JS, RUNTIME_VERSION } from "./server/runtime-assets";
import { readImage as readImageRpc, runtimePart, saveImage as saveImageRpc } from "./shared/rpc";

const RUNTIME = {
  js: Buffer.from(RUNTIME_JS, "base64"),
  css: Buffer.from(RUNTIME_CSS, "base64"),
};

export default function contribute(server: PluginServerContext) {
  server.handle(runtimePart, ({ part }) => ({ version: RUNTIME_VERSION, gzip: RUNTIME[part] }));
  server.handle(readImageRpc, (input) => readImage(input));
  server.handle(saveImageRpc, (input) => saveImage(input));
  return () => {};
}
