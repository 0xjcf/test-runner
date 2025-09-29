import { defineConfig } from "vitest/config";

export default defineConfig({
	test: {
		include: ["tests/**/*.test.js"],
		environment: "node",
		globals: true,
		sequence: {
			concurrent: false,
		},
		pool: "forks",
		poolOptions: {
			forks: {
				singleFork: true,
			},
		},
		coverage: {
			enabled: Boolean(process.env.VITEST_COVERAGE),
			provider: "v8",
			all: true,
			include: ["dist/src/**/*.js"],
			exclude: [
				"dist/src/webview/**",
			],
			reporter: ["text", "html"],
			reportOnFailure: true,
		},
	},
});
