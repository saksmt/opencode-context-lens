import type { Context } from "@opencode/plugin/promise";

export function setup(_context: Context): Promise<void> {
  return Promise.resolved();
}
