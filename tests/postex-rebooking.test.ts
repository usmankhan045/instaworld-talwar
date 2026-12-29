import assert from "node:assert/strict";
import test from "node:test";
import {isPostExBookingActive, nextPostExReference} from "../app/lib/postex-booking-state.ts";

test("a PostEx booking becomes rebookable after remote cancellation is confirmed", () => {
  assert.equal(isPostExBookingActive("booked", true), false);
  assert.equal(isPostExBookingActive("booked"), true);
  assert.equal(isPostExBookingActive("reconciling", true), true);
  assert.equal(isPostExBookingActive("cancelled"), false);
});

test("PostEx rebooking uses a new unique reference for every cancelled booking", () => {
  assert.equal(nextPostExReference("PX-100", []), "PX-100");
  assert.equal(nextPostExReference("PX-100", ["PX-100"]), "PX-100-R2");
  assert.equal(nextPostExReference("PX-100", ["PX-100-R2"]), "PX-100-R3");
  assert.equal(nextPostExReference("PX-100", ["PX-100", "PX-100-R2", "PX-100-R3"]), "PX-100-R4");
});
