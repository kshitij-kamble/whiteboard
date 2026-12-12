// Entry point: find out who you are before anything of the board exists. Signed
// out, you get the sign-in screen and the board never loads or connects. Signed in,
// `?b=<room>` opens that board; without it you get the start page (create a board,
// My rooms). Nothing makes up a board id any more (ADR 0006).
//
// An invite link (`/#invite=<token>`, slice 2) is taken out of the URL first, and kept
// for this tab until you're signed in; then it's accepted and you land on the room.

import { acceptPendingInvite, pendingInvite, stashInviteFromUrl, watchForInviteLinks } from "./invite.ts";
import { loadMe, showSignIn } from "./signin.ts";
import { BOARD_ID_PATTERN } from "../../shared/protocol.ts";

stashInviteFromUrl();
watchForInviteLinks();

let signedIn = false;
try {
    signedIn = (await loadMe()).user !== null;
} catch {
    // Server unreachable or not JSON: treat as signed out, the screen says what to do.
}

const board = new URL(location.href).searchParams.get("b");
const invite = pendingInvite();

if (!signedIn) showSignIn(invite ? "Sign in to join the board you were invited to." : undefined);
else if (invite) await acceptPendingInvite(invite);
else if (board && BOARD_ID_PATTERN.test(board)) await import("./main.ts");
else await import("./start.ts");
