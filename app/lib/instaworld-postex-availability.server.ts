import prisma from "../db.server.ts";
import {resolveInstaWorldConfig} from "./instaworld-accounts.server.ts";
import {findShipmentByReference, isCancelledShipment} from "./instaworld.server.ts";

/** Refresh linked shipments before switching couriers, including historical combined orders. */
export async function reconcileInstaWorldLinksForPostEx(shop: string, orderIds: string[]) {
  const links = await prisma.shipmentOrder.findMany({
    where: {shop, shopifyOrderId: {in: orderIds}},
    include: {shipment: {include: {attempts: {select: {id: true}}}}},
  });
  const checked = new Set<string>();
  for (const {shipment, shopifyOrderNumber} of links) {
    if (checked.has(shipment.id)) continue;
    checked.add(shipment.id);

    if (["reserved", "submitting", "reconciling", "pending"].includes(shipment.status)) {
      throw new Error(`Order #${shopifyOrderNumber} has an unresolved InstaWorld booking. Check its status before booking with PostEx.`);
    }

    const config = await resolveInstaWorldConfig(shop, shipment.instaworldAccountId ?? undefined);
    const remote = await findShipmentByReference(shipment.refNo, config);
    if (remote && !isCancelledShipment(remote)) {
      throw new Error(`Order #${shopifyOrderNumber} already has an active InstaWorld shipment. Cancel that shipment before booking with PostEx.`);
    }
    // A confirmed cancellation is safe. A missing previously booked shipment
    // is ambiguous, unless cancellation was already recorded locally.
    const locallyCancelled = /cancel/i.test(`${shipment.status} ${shipment.instaworldStatus || ""}`);
    if (!remote && !locallyCancelled && shipment.status !== "failed") {
      throw new Error(`Could not verify cancellation of InstaWorld shipment for order #${shopifyOrderNumber}. Check its status before booking with PostEx.`);
    }

    await prisma.$transaction(async (tx) => {
      const updated = await tx.shipment.updateMany({
        where: {shop, id: shipment.id, updatedAt: shipment.updatedAt},
        data: remote || locallyCancelled
          ? {status: "cancelled", instaworldStatus: "CANCELLED", lastSyncedAt: new Date()}
          : {lastSyncedAt: new Date()},
      });
      if (updated.count !== 1) throw new Error("The InstaWorld booking changed during verification. Try again.");
      await tx.orderReservation.updateMany({
        where: {shop, attemptId: {in: shipment.attempts.map((attempt) => attempt.id)}, state: {in: ["active", "consumed"]}},
        data: {state: "released", releasedAt: new Date()},
      });
    });
  }
}
