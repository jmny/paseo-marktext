import type { PluginClientContext } from "@getpaseo/plugin/client";
import { Platform } from "react-native";
import { MarkTextPanel } from "./client/panel";

export default function contribute(client: PluginClientContext) {
  // The editor needs the DOM: the desktop and web apps. On iOS and Android, Paseo's own Markdown
  // panel opens these files without asking.
  if (Platform.OS !== "web") return () => {};
  const remove = client.addFilePanel({
    id: "marktext",
    title: "MarkText",
    icon: "SquarePen",
    files: { extensions: ["md", "markdown"] },
    Component: MarkTextPanel,
  });
  return () => remove();
}
