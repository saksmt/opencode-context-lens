import { Plugin } from "@opencode/plugin/tui";

import { setup } from "@/tui/setup";

// biome-ignore lint/style/noDefaultExport: opencode plugin API
export default Plugin.define({
  id: "opencode-context-lens.tui",
  setup,
});
