import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    testTimeout: 15_000,
    // The tests must not pick up the developer's own Impeccable or OpenCode setup.
    env: {
      IMPECCABLE_BIN: process.env.IMPECCABLE_TEST_ENGINE_BIN ?? "",
      IMPECCABLE_HOOK_DISABLED: "",
      IMPECCABLE_HOOK_SESSION_DIR: "",
      IMPECCABLE_NO_TELEMETRY: "1",
      IMPECCABLE_NO_UPDATE_CHECK: "1",
      OPENCODE_CONFIG_DIR: "",
      XDG_CONFIG_HOME: "",
    },
  },
});
