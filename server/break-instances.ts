// Break-it session, part 2: two server instances sharing Redis, like Vercel.
// Needs Redis on localhost:6379 (docker run -d -p 6379:6379 redis:8-alpine).
// Run: node server/break-instances.ts

import { spawn } from "node:child_process";
import type { ServerMessage, Shape } from "../shared/protocol.ts";

const env = { ...process.env, REDIS_URL: "redis://localhost:6379" };
const procs = [8801, 8802].map((port) =>
    spawn(process.execPath, ["server/dev.ts"], { env: { ...env, PORT: String(port) }, stdio: "ignore" }),
);
const tick = (ms = 100) => new Promise((r) => setTimeout(r, ms));
await tick(1500);

const board = `inst-${Date.now()}`;
async function client(port: number, name: string) {
    const ws = new WebSocket(`ws://localhost:${port}/api/ws`);
    const shapes = new Map<string, Shape>();
    let ready!: () => void;
    const joined = new Promise<void>((r) => (ready = r));
    ws.onmessage = (e) => {
        const m = JSON.parse(String(e.data)) as ServerMessage;
        if (m.t === "snapshot") {
            for (const s of m.shapes) shapes.set(s.id, s);
            ready();
        }
        if (m.t === "put") for (const s of m.shapes) shapes.set(s.id, s);
    };
    await new Promise((r) => (ws.onopen = r));
    ws.send(JSON.stringify({ t: "join", board, user: { id: name, name, color: "#000000" } }));
    await joined;
    return {
        shapes,
        put(s: Shape) {
            shapes.set(s.id, s);
            ws.send(JSON.stringify({ t: "put", shapes: [s] }));
        },
        close: () => ws.close(),
    };
}

const rect = (x: number): Shape => ({ id: "r", type: "rect", x, y: 0, w: 100, h: 50, stroke: "#1e1e1e", fill: false, strokeWidth: 2, z: 0 });

let diverged = 0;
const RUNS = 20;
for (let i = 0; i < RUNS; i++) {
    const a = await client(8801, "A"), c = await client(8801, "C");
    const b = await client(8802, "B"), d = await client(8802, "D");
    a.put(rect(i * 10 + 1));
    b.put(rect(i * 10 + 2));
    await tick(300);
    const reload = await client(8801, "reload");
    const xs = [a, b, c, d, reload].map((cl) => cl.shapes.get("r")?.x);
    if (new Set(xs).size > 1) diverged++;
    if (i < 3) console.log(`run ${i + 1}: A=${xs[0]} B=${xs[1]} C=${xs[2]} D=${xs[3]} reload=${xs[4]}`);
    for (const cl of [a, b, c, d, reload]) cl.close();
}
console.log(`\n${diverged}/${RUNS} runs ended with clients disagreeing`);
for (const p of procs) p.kill();
process.exit(0);
