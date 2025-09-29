import path from "node:path";
import solid from "vite-plugin-solid";
import { defineConfig } from "vitest/config";

export default defineConfig({
	plugins: [solid()],
	test: {
		environment: "jsdom",
		include: ["webview/tests/**/*.spec.{ts,tsx}"],
		setupFiles: ["webview/vitest.setup.ts"],
		globals: true,
		coverage: {
			enabled: Boolean(process.env.VITEST_COVERAGE),
			provider: "v8",
			all: true,
			include: ["webview/src/**/*.{ts,tsx}"],
			exclude: [
				"webview/tests/solidTestEnv.ts",
				"webview/vitest.setup.ts",
			],
			reporter: ["text", "html"],
			reportOnFailure: true,
		},
	},
	resolve: {
		alias: {
			"@": path.resolve(__dirname, "webview/src"),
			"solid-js/web": "solid-js/web/dist/web.js",
		},
		conditions: ["browser", "development", "module"],
	},
});
