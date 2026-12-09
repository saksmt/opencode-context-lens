import { Plugin } from "@opencode/plugin";

import { setup } from "@/server/setup";

// biome-ignore lint/style/noDefaultExport: opencode plugin API
export default Plugin.define({
  id: "opencode-context-lens",
  setup,
});
