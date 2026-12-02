/** Placeholder for a function the user hasn't written yet. Fails loudly so a missing piece is obvious. */
export function todo(what: string): never {
    throw new Error(`TODO(you): ${what}`);
}
