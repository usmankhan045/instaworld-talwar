import assert from "node:assert/strict";
import test from "node:test";
import {matchesPostExReference, nextPostExReference} from "../app/lib/postex-booking-state.ts";

test("PostEx rebooking uses a new unique reference for every cancelled booking", () => {
  assert.equal(nextPostExReference("PX-100", []), "PX-100");
  assert.equal(nextPostExReference("PX-100", ["PX-100"]), "PX-100-R2");
  assert.equal(nextPostExReference("PX-100", ["PX-100-R2"]), "PX-100-R3");
  assert.equal(nextPostExReference("PX-100", ["PX-100", "PX-100-R2", "PX-100-R3"]), "PX-100-R4");
});

test("PostEx API references include retries but not similarly prefixed orders", () => {
  assert.equal(matchesPostExReference("PX-100", "PX-100"), true);
  assert.equal(matchesPostExReference("PX-100-R2", "PX-100"), true);
  assert.equal(matchesPostExReference("PX-1000-R2", "PX-100"), false);
});
