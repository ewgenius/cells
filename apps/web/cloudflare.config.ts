import { defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
	worker: {
		name: "cells-web",
		compatibilityDate: "2026-09-25",
		workersDev: true,
		previewUrls: true,
		entrypoint,
		assets: {
			notFoundHandling: "single-page-application",
		},
	},
});
