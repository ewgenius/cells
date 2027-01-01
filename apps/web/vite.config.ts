import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { cloudflare } from "@cloudflare/vite-plugin";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const rootDir = fileURLToPath(new URL(".", import.meta.url));

export default defineConfig({
	plugins: [cloudflare(), react()],
	environments: {
		client: {
			build: {
				rollupOptions: {
					input: {
						main: resolve(rootDir, "index.html"),
						docs: resolve(rootDir, "docs/index.html"),
						bloodstream: resolve(rootDir, "bloodstream/index.html"),
						flock: resolve(rootDir, "flock/index.html"),
						neoncity: resolve(rootDir, "neoncity/index.html"),
						robot: resolve(rootDir, "robot/index.html"),
						tesseract: resolve(rootDir, "tesseract/index.html"),
						matrix: resolve(rootDir, "matrix/index.html"),
						head: resolve(rootDir, "head/index.html"),
						tornado: resolve(rootDir, "tornado/index.html"),
					},
				},
			},
		},
	},
});
