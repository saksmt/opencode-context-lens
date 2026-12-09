import type { Plugin } from "@opencode/plugin";

export function setup(_context: Plugin.Context): Plugin.Cleanup {
  return () => {
    // No resources to release yet.
  };
}
