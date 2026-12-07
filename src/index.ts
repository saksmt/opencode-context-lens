import { Plugin } from "@opencode/plugin/promise/index";

import { setup } from "@/plugin.ts";

// biome-ignore lint/style/noDefaultExport: opencode plugin API
export default Plugin.define({
  id: "opencode-context-lens",
  setup,
});
