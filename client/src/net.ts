// Connection to the sync server, with reconnect.
//
// On Vercel a WebSocket is closed when the function hits its max duration
// (300 s on Hobby), so reconnecting is normal, not an error path. Every (re)connect
// sends `join` again and gets a fresh snapshot. Resending unacknowledged edits is the
// doc's job (doc.ts), so this layer never queues: while not online, sends are dropped.
//
// The one close that is not reconnected: the server turning us away (4401 signed
// out, 4403 no access). Retrying would only be turned away again.

import { CLOSE_NO_ACCESS, CLOSE_SIGNED_OUT, type ClientMessage, type ServerMessage } from "../../shared/protocol.ts";

export type Status = "connecting" | "online" | "offline" | "turned-away";

export type Connection = {
    send(msg: ClientMessage): void;
    status(): Status;
};

const PING_MS = 20_000;

export function connect(
    board: string,
    session: string,
    onMessage: (msg: ServerMessage) => void,
    onStatus: (status: Status) => void,
    onTurnedAway: (code: number) => void,
): Connection {
    const url = `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/api/ws`;
    let socket: WebSocket | null = null;
    let status: Status = "connecting";
    let delay = 500;
    let ping: ReturnType<typeof setInterval> | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;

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
            ws.send(JSON.stringify({ t: "join", board, session } satisfies ClientMessage));
            ping = setInterval(() => ws.readyState === WebSocket.OPEN && ws.send('{"t":"ping"}'), PING_MS);
        });

        ws.addEventListener("message", (event) => {
            let msg: ServerMessage;
            try {
                msg = JSON.parse(String(event.data)) as ServerMessage;
            } catch {
                return;
            }
            // Online before the snapshot is handled, so the doc's resends go out.
            if (msg.t === "snapshot") setStatus("online");
            onMessage(msg);
        });

        ws.addEventListener("close", (event) => {
            clearInterval(ping);
            if (socket !== ws) return;
            socket = null;
            if (event.code === CLOSE_SIGNED_OUT || event.code === CLOSE_NO_ACCESS) {
                setStatus("turned-away");
                onTurnedAway(event.code);
                return;
            }
            setStatus("offline");
            retry = setTimeout(open, delay);
            delay = Math.min(delay * 2, 10_000);
        });
    };

    open();

    // Reconnect at once when the tab comes back or the network returns.
    const kick = () => {
        if (!socket && status !== "turned-away" && document.visibilityState === "visible") {
            clearTimeout(retry);
            delay = 500;
            open();
        }
    };
    window.addEventListener("online", kick);
    document.addEventListener("visibilitychange", kick);

    return {
        send(msg) {
            if (socket?.readyState === WebSocket.OPEN && status === "online") socket.send(JSON.stringify(msg));
        },
        status: () => status,
    };
}
