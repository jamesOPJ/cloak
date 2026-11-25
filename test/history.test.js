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
