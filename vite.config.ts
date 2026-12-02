/// <reference types="vitest/config" />
import { defineConfig } from "vite";

export default defineConfig({
    root: "client",
    build: {
        outDir: "../dist",
        emptyOutDir: true,
    },
    server: {
        // The sync server (npm run dev:server) listens on 8787; same path as on Vercel.
        proxy: {
            "/api/ws": { target: "ws://localhost:8787", ws: true },
        },
    },
    test: {
        root: ".",
    },
});
