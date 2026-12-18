import type { PluginFilePanelProps } from "@getpaseo/plugin/client";

/**
 * The file panel, registered on web only (index.client.tsx). The editor's module touches the DOM,
 * so it is loaded when the panel first renders, never when the plugin starts on iOS or Android.
 */
export function MarkTextPanel(props: PluginFilePanelProps) {
  const { EditorPanel } = require("./editor-panel") as typeof import("./editor-panel");
  return <EditorPanel {...props} />;
}
