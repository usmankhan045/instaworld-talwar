import assert from "node:assert/strict";
import test from "node:test";
import {isPostExBookingActive} from "../app/lib/postex-booking-state.ts";

test("a PostEx booking becomes rebookable after remote cancellation is confirmed", () => {
  assert.equal(isPostExBookingActive("booked", true), false);
  assert.equal(isPostExBookingActive("booked"), true);
  assert.equal(isPostExBookingActive("reconciling", true), true);
  assert.equal(isPostExBookingActive("cancelled"), false);
});
