import solid from "vite-plugin-solid";
import { defineConfig } from "vitest/config";

/**
 * Vitest configuration tailored for testing the dashboard webview layer.
 */
export default defineConfig({
	root: new URL("./", import.meta.url).pathname,
	plugins: [solid()],
	test: {
		environment: "jsdom",
		globals: true,
		include: ["tests/**/*.spec.{ts,tsx}"],
		setupFiles: ["./vitest.setup.ts"],
		coverage: {
			enabled: Boolean(process.env.VITEST_COVERAGE),
			provider: "v8",
			all: true,
			include: ["src/**/*.{ts,tsx}"],
			exclude: [
				"tests/solidTestEnv.ts",
				"vitest.setup.ts",
			],
			reporter: ["text", "html"],
			reportOnFailure: true,
		},
	},
	resolve: {
		alias: {
			"@": new URL("./src", import.meta.url).pathname,
			"solid-js/web": "solid-js/web/dist/web.js",
		},
		conditions: ["browser", "development", "module"],
	},
});
