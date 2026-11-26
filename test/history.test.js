// Chats are saved only on this computer. A conversation holds Maps (placeholder -> real value) and Sets; they must
// come back exactly, or an opened chat would restore the wrong values.
import { test } from "node:test";
import assert from "node:assert/strict";
import { pack, unpack } from "../src/history.js";

test("a saved conversation comes back with its Maps and Sets", () => {
  const conv = { id: "x", key: "t⁂", assign: new Map([["T:PERSON\u0000Sarah Lin", "[PERSON_1]"]]),
    allMap: new Map([["[PERSON_1]", "Sarah Lin"], ["[MONEY_1]", "$48,500"]]), asIs: new Set(["Mark"]),
    turns: [{ role: "model", raw: "Hi [PERSON_1]", map: new Map([["[PERSON_1]", "Sarah Lin"]]), noRestore: new Set() }] };
  const back = unpack(pack({ conv, revealed: new Set(["Mark"]), checked: new Map([["cancer", { decision: "kept" }]]) }));
  assert.ok(back.conv.allMap instanceof Map && back.conv.allMap.get("[MONEY_1]") === "$48,500");
  assert.ok(back.conv.assign.get("T:PERSON\u0000Sarah Lin") === "[PERSON_1]");
  assert.ok(back.conv.turns[0].map instanceof Map && back.conv.turns[0].noRestore instanceof Set);
  assert.ok(back.revealed instanceof Set && back.revealed.has("Mark"));
  assert.equal(back.checked.get("cancer").decision, "kept");
});

test("ordinary objects that happen to have a __map field stay objects", () => {
  const back = unpack(pack({ a: { __map: [1], other: 2 } }));
  assert.deepEqual(back.a, { __map: [1], other: 2 });
});

// Mac recording 11-25: a cloud request now and then hung for the SDK's full 180 s, and the same text sent again
// answered in 2 s. A request that times out is sent again, like a busy one.
import { withRetry } from "../src/ai.js";
test("a cloud request that timed out is sent again; other errors are not", async () => {
  let n = 0, tries = [];
  const r = await withRetry(async () => { if (++n < 3) throw new Error("Timeout has expired."); return "ok"; }, (i, of) => tries.push(`${i}/${of}`), [1, 1]);
  assert.equal(r, "ok"); assert.deepEqual(tries, ["2/3", "3/3"]);
  let m = 0;
  await assert.rejects(withRetry(async () => { m++; throw new Error("[400] bad request"); }, null, [1, 1]));
  assert.equal(m, 1);
});

// Mac test 11-26: chats can be renamed and pinned; saving the next answer must keep both.
import { merged, renamed, sortChats } from "../src/history.js";
test("a chat's own name and pin survive the next save; an empty name goes back to the first line", () => {
  const first = merged(undefined, { id: "a", title: "Rewrite: [PERSON_1] needs", updated: 1 }, "d1");
  assert.equal(first.title, "Rewrite: [PERSON_1] needs"); assert.equal(first.named, false); assert.equal(first.pinned, false);
  const named = { ...renamed(first, "  Board   update  "), pinned: true };
  assert.equal(named.title, "Board update"); assert.equal(named.named, true);
  const next = merged(named, { id: "a", title: "Rewrite: [PERSON_1] needs", updated: 2 }, "d2");
  assert.equal(next.title, "Board update"); assert.equal(next.pinned, true); assert.equal(next.data, "d2"); assert.equal(next.updated, 2);
  const cleared = renamed(next, "   ");
  assert.equal(cleared.title, "Rewrite: [PERSON_1] needs"); assert.equal(cleared.named, false);
  assert.equal(renamed(first, "x".repeat(200)).title.length, 90);
});
test("pinned chats come first, then the newest", () => {
  const order = sortChats([{ id: "old", updated: 1 }, { id: "new", updated: 5 }, { id: "pin-old", updated: 0, pinned: true }, { id: "pin-new", updated: 3, pinned: true }]);
  assert.deepEqual(order.map((c) => c.id), ["pin-new", "pin-old", "new", "old"]);
});
