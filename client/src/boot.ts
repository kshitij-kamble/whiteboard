// Entry point: find out who you are before anything of the board exists. Signed
// out, you get the sign-in screen and the board never loads or connects.

import { loadMe, showSignIn } from "./signin.ts";

let signedIn = false;
try {
    signedIn = (await loadMe()).user !== null;
} catch {
    // Server unreachable or not JSON: treat as signed out, the screen says what to do.
}

if (signedIn) await import("./main.ts");
else showSignIn();
