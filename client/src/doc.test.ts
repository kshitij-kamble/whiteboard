import { describe, expect, test } from "vitest";
import { createDoc, type Outgoing } from "./doc.ts";
import type { Shape } from "../../shared/protocol.ts";

const s = (id: string, x = 0): Shape => ({ id, type: "rect", x, y: 0, w: 10, h: 10, stroke: "#000000", fill: false, strokeWidth: 2, z: 0 });

function setup() {
    const sent: Outgoing[] = [];
    const doc = createDoc((o) => sent.push(o), () => {});
    return { doc, sent };
}

describe("doc", () => {
    test("commit then undo removes a new shape and sends the delete", () => {
        const { doc, sent } = setup();
        doc.commit([s("a")], []);
        expect(doc.get("a")).toBeDefined();
        doc.undo();
        expect(doc.get("a")).toBeUndefined();
        expect(sent.at(-1)).toEqual({ put: [], del: ["a"] });
        doc.redo();
        expect(doc.get("a")?.x).toBe(0);
    });

    test("a drag (previews then commit with before) undoes to the start", () => {
        const { doc } = setup();
        doc.commit([s("a", 0)], []);
        doc.preview([s("a", 5)]);
        doc.preview([s("a", 9)]);
        doc.commit([s("a", 10)], [], new Map([["a", s("a", 0)]]));
        doc.undo();
        expect(doc.get("a")?.x).toBe(0);
    });

    test("a stroke committed with before=null undoes to nothing", () => {
        const { doc } = setup();
        doc.preview([s("p")]);
        doc.commit([s("p")], [], new Map([["p", null]]));
        doc.undo();
        expect(doc.get("p")).toBeUndefined();
    });

    test("remote changes are not undoable", () => {
        const { doc } = setup();
        doc.applyRemote([s("r")], []);
        expect(doc.canUndo()).toBe(false);
    });
});
