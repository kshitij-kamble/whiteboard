// Run the sync server as a plain Node process (local dev, or any Node host).
// Vite proxies ws://localhost:5173/api/ws here (vite.config.ts).

import server from "../api/ws.ts";

const port = Number(process.env.PORT ?? 8787);
server.listen(port, () => {
    console.log(`sync server on ws://localhost:${port}/api/ws`);
});
