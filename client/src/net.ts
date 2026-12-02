// Connection to the sync server, with reconnect.
//
// On Vercel a WebSocket is closed when the function hits its max duration
// (300 s on Hobby), so reconnecting is normal, not an error path. Every (re)connect
// sends `join` again and gets a fresh snapshot.

import type { ClientMessage, ServerMessage, User } from "../../shared/protocol.ts";

export type Status = "connecting" | "online" | "offline";

export type Connection = {
    send(msg: ClientMessage): void;
    status(): Status;
};

const PING_MS = 20_000;

export function connect(
    board: string,
    user: User,
    onMessage: (msg: ServerMessage) => void,
    onStatus: (status: Status) => void,
): Connection {
    const url = `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/api/ws`;
    let socket: WebSocket | null = null;
    let status: Status = "connecting";
    let delay = 500;
    let ping: ReturnType<typeof setInterval> | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;
    /** Edits made while disconnected; the server gets them after the next snapshot. */
    let pending: ClientMessage[] = [];

    const setStatus = (s: Status) => {
        status = s;
        onStatus(s);
    };

    const open = () => {
        setStatus("connecting");
        const ws = new WebSocket(url);
        socket = ws;

        ws.addEventListener("open", () => {
            delay = 500;
            ws.send(JSON.stringify({ t: "join", board, user } satisfies ClientMessage));
            ping = setInterval(() => ws.readyState === WebSocket.OPEN && ws.send('{"t":"ping"}'), PING_MS);
        });

        ws.addEventListener("message", (event) => {
            let msg: ServerMessage;
            try {
                msg = JSON.parse(String(event.data)) as ServerMessage;
            } catch {
                return;
            }
            if (msg.t === "snapshot") {
                setStatus("online");
                onMessage(msg);
                // Replay offline edits on top of the snapshot, in order.
                const queued = pending;
                pending = [];
                for (const m of queued) {
                    ws.send(JSON.stringify(m));
                    if (m.t === "put") onMessage({ t: "put", shapes: m.shapes, from: user.id });
                    if (m.t === "del") onMessage({ t: "del", ids: m.ids, from: user.id });
                }
                return;
            }
            onMessage(msg);
        });

        ws.addEventListener("close", () => {
            clearInterval(ping);
            if (socket !== ws) return;
            socket = null;
            setStatus("offline");
            retry = setTimeout(open, delay);
            delay = Math.min(delay * 2, 10_000);
        });
    };

    open();

    // Reconnect at once when the tab comes back or the network returns.
    const kick = () => {
        if (!socket && document.visibilityState === "visible") {
            clearTimeout(retry);
            delay = 500;
            open();
        }
    };
    window.addEventListener("online", kick);
    document.addEventListener("visibilitychange", kick);

    return {
        send(msg) {
            if (socket?.readyState === WebSocket.OPEN && status === "online") {
                socket.send(JSON.stringify(msg));
            } else if (msg.t === "put" || msg.t === "del") {
                pending.push(msg);
            }
        },
        status: () => status,
    };
}
