import { Rpc } from "@opencode/plugin";

const warningSchema = {
  type: "object",
  properties: {
    id: { type: "string" },
    message: { type: "string" },
    variant: { type: "string", enum: ["warning", "error"] },
    sessionID: { type: "string" },
  },
  required: ["id", "message", "variant"],
  additionalProperties: false,
} as const;

export interface WarningPayload {
  id: string;
  message: string;
  variant: "warning" | "error";
  sessionID?: string;
}

export const ContextLensRpc = Rpc.define({
  id: "opencode-context-lens",
  methods: {
    getStartupWarnings: {
      input: {
        type: "object",
        properties: {},
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          warnings: { type: "array", items: warningSchema },
        },
        required: ["warnings"],
        additionalProperties: false,
      },
    },
  },
  events: {
    warning: { schema: warningSchema },
  },
});
