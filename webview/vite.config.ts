import { resolve } from "node:path";
import { defineConfig } from "vite";
import solidPlugin from "vite-plugin-solid";

const rootDir = __dirname;

/**
 * Vite configuration used to bundle the dashboard webview assets for the extension.
 */
export default defineConfig({
	root: rootDir,
	plugins: [solidPlugin()],
	build: {
		outDir: resolve(rootDir, "../media/dashboard"),
		emptyOutDir: true,
		sourcemap: true,
		manifest: true,
		rollupOptions: {
			input: resolve(rootDir, "index.html"),
			output: {
				manualChunks(id) {
					if (!id.includes("node_modules")) {
						return undefined;
					}

					if (id.includes("solid-js")) {
						return "vendor-solid";
					}

					if (id.includes("@vscode/codicons")) {
						return "vendor-codicons";
					}

					if (id.includes("mermaid")) {
						return "vendor-mermaid";
					}

					if (id.includes("cytoscape")) {
						return "vendor-cytoscape";
					}

					if (id.includes("cose-bilkent")) {
						return "vendor-cytoscape";
					}

					if (id.includes("elkjs")) {
						return "vendor-elk";
					}

					if (
						id.includes("@dagrejs") ||
						id.includes("dagre") ||
						id.includes("graphlib")
					) {
						return "vendor-dagre";
					}

					if (id.includes("khroma")) {
						return "vendor-khroma";
					}

					if (id.includes("dayjs")) {
						return "vendor-dayjs";
					}

					return "vendor";
				},
			},
		},
		chunkSizeWarningLimit: 700,
	},
});
