import { defineConfig } from "vitest/config";
import { cloudflareTest } from "@cloudflare/vitest-plugin";

export default defineConfig({
  plugins: [
    cloudflareTest({
      remoteBindings: false,
      // Alarms can run after a test restores its fetch mock.
      miniflare: {
        outboundService() {
          return new Response("Test network disabled", { status: 503 });
        },
      },
      wrangler: { configPath: "./wrangler.jsonc" },
    }),
  ],
});
