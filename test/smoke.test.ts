import { test } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";

test("test harness runs a plain test", () => {
  assert.equal(1 + 1, 2);
});

test("test harness runs a fast-check property with 100 cases", () => {
  fc.assert(
    fc.property(fc.integer(), fc.integer(), (a, b) => {
      assert.equal(a + b, b + a);
    }),
    { numRuns: 100 },
  );
});
