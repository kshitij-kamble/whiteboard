/// <reference types="vitest/config" />
import { defineConfig } from "vite";

export default defineConfig({
    root: "client",
    build: {
        outDir: "../dist",
        emptyOutDir: true,
    },
    server: {
        // The sync server (npm run dev:server) listens on 8787 and also answers the
        // sign-in routes; same paths as on Vercel. The Host header is passed through
        // unchanged (no changeOrigin), so the server's same-origin check sees
        // localhost:5173 on both sides.
        proxy: {
            "/api/ws": { target: "ws://localhost:8787", ws: true },
            "/api": { target: "http://localhost:8787" },
        },
    },
    test: {
        root: ".",
    },
});
