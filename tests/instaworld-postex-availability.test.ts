import assert from "node:assert/strict";
import test from "node:test";
import prisma from "../app/db.server.ts";
import {encryptSecret} from "../app/lib/secret-crypto.server.ts";
import {reconcileInstaWorldLinksForPostEx} from "../app/lib/instaworld-postex-availability.server.ts";

test("PostEx verifies stale InstaWorld bookings against the original account before releasing them", async (t) => {
  function replaceMethod<T extends (...args: any[]) => any>(target: object, name: string, implementation: T) {
    const original = Object.getOwnPropertyDescriptor(target, name);
    const mock = t.mock.fn(implementation);
    Object.defineProperty(target, name, {configurable: true, value: mock});
    t.after(() => {
      if (original) Object.defineProperty(target, name, original);
      else Reflect.deleteProperty(target, name);
    });
    return mock;
  }
  const oldKey = process.env.INSTAWORLD_CREDENTIALS_ENCRYPTION_KEY;
  process.env.INSTAWORLD_CREDENTIALS_ENCRYPTION_KEY = "ab".repeat(32);
  t.after(() => {
    if (oldKey === undefined) delete process.env.INSTAWORLD_CREDENTIALS_ENCRYPTION_KEY;
    else process.env.INSTAWORLD_CREDENTIALS_ENCRYPTION_KEY = oldKey;
  });
  const shipment = {
    id: "shipment", refNo: "100+101", status: "booked", instaworldStatus: "BOOKED",
    instaworldAccountId: "original-account", updatedAt: new Date(), attempts: [{id: "iw-attempt"}],
  };
  replaceMethod(prisma.shipmentOrder, "findMany", async () => [{shipment, shopifyOrderNumber: "101"}]);
  replaceMethod(prisma.instaWorldAccount, "findFirst", async (query: unknown) => {
    assert.deepEqual(query, {where: {id: "original-account", shop: "shop"}});
    return {id: "original-account", apiKeyEncrypted: encryptSecret("test-key"), locationId: 1, cityCatalogJson: "[]"};
  });
  let remoteStatus = "CANCELLED";
  let unavailable = false;
  t.mock.method(globalThis, "fetch", async (url: string) => {
    assert.match(url, /ref_no=100%2B101/);
    if (unavailable) throw new Error("network unavailable");
    return Response.json({data: [{tracking_number: "IW-1", status: remoteStatus}]});
  });
  const update = replaceMethod(prisma.shipment, "updateMany", async () => ({count: 1}));
  const release = replaceMethod(prisma.orderReservation, "updateMany", async (_query: {where: unknown}) => ({count: 1}));
  replaceMethod(prisma, "$transaction", async (callback: (tx: typeof prisma) => unknown) => callback(prisma));

  await reconcileInstaWorldLinksForPostEx("shop", ["101"]);
  assert.equal(update.mock.callCount(), 1);
  assert.equal(release.mock.callCount(), 1);
  assert.deepEqual(release.mock.calls[0].arguments[0].where, {
    shop: "shop", attemptId: {in: ["iw-attempt"]}, state: {in: ["active", "consumed"]},
  });

  remoteStatus = "DELIVERED";
  await assert.rejects(reconcileInstaWorldLinksForPostEx("shop", ["101"]), /active InstaWorld shipment/);
  unavailable = true;
  await assert.rejects(reconcileInstaWorldLinksForPostEx("shop", ["101"]), /network unavailable/);
  assert.equal(update.mock.callCount(), 1);
  assert.equal(release.mock.callCount(), 1);
});
