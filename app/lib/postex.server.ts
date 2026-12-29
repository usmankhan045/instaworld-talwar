import prisma from "../db.server";
import {reconcileInstaWorldLinksForPostEx} from "./instaworld-postex-availability.server";
import {decryptSecret} from "./secret-crypto.server";
import {combineOrders, formatCombinedItemDetail} from "./order-combination.server";
import {createShopifyFulfillment} from "./shopify-fulfillment.server";
import {COURIER_DELIVERY_REMARKS} from "./courier-remarks.ts";
import {matchesPostExReference, nextPostExReference} from "./postex-booking-state.ts";
import type {ShopifyOrder} from "./shopify-orders.server";

const BASE = "https://api.postex.pk/services/integration/api/order";
const LEASE_MS = 5 * 60 * 1000;
type PostExAddress = {addressCode?: string; address?: string; cityName?: string; contactPersonName?: string};
type PostExOrder = {orderRefNumber?: string; trackingNumber?: string; transactionStatus?: string; trackingResponse?: PostExOrder};

class PostExError extends Error {
  constructor(message: string, readonly definite: boolean) {super(message);}
}

async function postexRequest(token: string, path: string, body?: object) {
  const response = await fetch(`${BASE}/${path}`, {
    method: body ? "POST" : "GET",
    headers: {token, ...(body ? {"Content-Type": "application/json"} : {})},
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(20000),
  });
  const data = await response.json().catch(() => null);
  if (!response.ok || String(data?.statusCode) !== "200") {
    const definite = response.status >= 400 && response.status < 500 || String(data?.statusCode) === "400";
    const reason = typeof data?.statusMessage === "string" && data.statusMessage.trim() && !/^(bad request|error|failed)$/i.test(data.statusMessage.trim())
      ? ` PostEx says: ${data.statusMessage.trim()}.` : "";
    const operation = path.startsWith("v1/get-all-order") ? "order lookup" : path.startsWith("v3/create-order") ? "booking" : "request";
    const guidance = operation === "order lookup"
      ? "No new booking was sent. Check the PostEx connection and try again; if it persists, contact PostEx."
      : operation === "booking" ? "Review the order details and pickup address, then retry after checking PostEx for an existing shipment."
      : "Check the PostEx connection and try again.";
    throw new PostExError(`PostEx rejected the ${operation} (HTTP ${response.status}, code ${data?.statusCode || "unknown"}).${reason} ${guidance}`, definite);
  }
  return data;
}

export async function discoverPostExAccount(token: string): Promise<PostExAddress[]> {
  const data = await postexRequest(token, "v1/get-merchant-address");
  if (!Array.isArray(data.dist)) throw new Error("PostEx did not return pickup addresses for this token.");
  return data.dist.filter((item: PostExAddress) => item.addressCode);
}

/** PostEx has no lookup-by-reference endpoint. Its documented all-orders API is used for reconciliation. */
async function findRemoteOrders(token: string, from: Date, references: string[], baseReferences: string[] = []): Promise<Map<string, PostExOrder>> {
  const date = (value: Date) => value.toISOString().slice(0, 10);
  // PostEx's live endpoint expects these parameter names, despite the older merchant guide.
  const params = new URLSearchParams({orderStatusId: "0", startDate: date(from), endDate: date(new Date())});
  const result = await postexRequest(token, `v1/get-all-order?${params}`);
  if (!Array.isArray(result.dist)) throw new Error("PostEx order lookup returned no usable list; booking was not attempted.");
  const wanted = new Set(references);
  const found = new Map<string, PostExOrder>();
  for (const entry of result.dist as PostExOrder[]) {
    const order = entry.trackingResponse || entry;
    if (order.orderRefNumber && (wanted.has(order.orderRefNumber) ||
      baseReferences.some((baseReference) => matchesPostExReference(order.orderRefNumber!, baseReference)))) {
      found.set(order.orderRefNumber, order);
    }
  }
  return found;
}

function cancelled(status: string | undefined) {
  return /cancel/i.test(status || "");
}

async function releaseFailedReservations(shop: string, bookingId: string) {
  await prisma.orderReservation.updateMany({where: {shop, attemptId: bookingId, state: {in: ["active", "consumed"]}}, data: {state: "released", releasedAt: new Date()}});
}

export async function verifyPostExOrdersNotActive(shop: string, orders: ShopifyOrder[], baseReference: string) {
  const orderIds = orders.map((order) => order.id);
  const links = await prisma.postExBookingOrder.findMany({
    where: {shop, shopifyOrderId: {in: orderIds}},
    select: {bookingId: true, booking: {select: {accountId: true, reference: true}}},
  });
  const accounts = await prisma.postExAccount.findMany({where: {shop}});
  const accountsById = new Map(accounts.map((account) => [account.id, account]));
  for (const link of links) {
    if (!accountsById.has(link.booking.accountId)) {
      throw new Error("A previous PostEx shipment cannot be checked because its PostEx account is disconnected.");
    }
  }

  const earliest = new Date(Math.min(...orders.map((order) => new Date(order.createdAt).getTime())));
  if (Number.isNaN(earliest.getTime())) throw new Error("Shopify order date is invalid.");
  const references = [...new Set([
    ...orders.map((order) => order.orderNumber),
    baseReference,
    ...links.map((link) => link.booking.reference),
  ])];
  const remoteReferences = new Set<string>();
  const uniqueLinks = [...new Map(links.map((link) => [link.bookingId, link])).values()];

  for (const account of accounts) {
    const remote = await findRemoteOrders(
      decryptSecret(account.tokenEncrypted),
      earliest,
      references,
      [baseReference],
    );
    for (const [reference, order] of remote) {
      if (!cancelled(order.transactionStatus)) {
        throw new Error(`PostEx already has an active shipment for reference ${reference}. Check or cancel that PostEx shipment before booking again.`);
      }
      remoteReferences.add(reference);
      const link = uniqueLinks.find((candidate) =>
        candidate.booking.accountId === account.id && candidate.booking.reference === reference);
      if (link) {
        await prisma.postExBooking.update({
          where: {id: link.bookingId},
          data: {status: "cancelled", courierStatus: order.transactionStatus, lastSyncedAt: new Date()},
        });
        await releaseFailedReservations(shop, link.bookingId);
      }
    }
  }
  return [...new Set([...links.map((link) => link.booking.reference), ...remoteReferences])];
}

export async function bookPostExOrders(shop: string, orders: ShopifyOrder[], admin?: unknown, accountId?: string, addressOrderId?: string) {
  const account = await prisma.postExAccount.findFirst({where: {shop, ...(accountId ? {id: accountId} : {isDefault: true})}})
    || (!accountId ? await prisma.postExAccount.findFirst({where: {shop}, orderBy: {createdAt: "asc"}}) : null);
  if (!account) throw new Error("Connect a PostEx account before booking.");
  const combined = combineOrders(orders, 0.8, addressOrderId);
  if (combined.payment.currencyCode !== "PKR") throw new Error("PostEx bookings require PKR orders.");
  const phoneDigits = String(combined.consignee.phone || orders[0]?.shippingAddress?.phone || "").replace(/\D/g, "");
  const phone = phoneDigits.startsWith("92") ? `0${phoneDigits.slice(2)}` : phoneDigits.startsWith("3") ? `0${phoneDigits}` : phoneDigits;
  if (!/^03\d{9}$/.test(phone)) throw new Error("PostEx requires a Pakistani customer phone number in 03xxxxxxxxx format.");
  if (!combined.consignee.name || !combined.consignee.city || !combined.consignee.address1) throw new Error("Customer name, city and street address are required.");
  const address = [combined.consignee.address1, combined.consignee.address2, combined.consignee.city,
    combined.consignee.province, combined.consignee.zip].filter(Boolean).join(", ");
  const token = decryptSecret(account.tokenEncrypted);
  const baseReference = `PX-${orders.map((order) => order.orderNumber).join("+")}`.slice(0, 200);
  await reconcileInstaWorldLinksForPostEx(shop, combined.orderIds);
  const remoteReferences = await verifyPostExOrdersNotActive(shop, orders, baseReference);
  const existingPostEx = await prisma.postExBookingOrder.findMany({where: {shop, shopifyOrderId: {in: combined.orderIds}}, include: {booking: true}});
  const unresolvedPostEx = existingPostEx.find((link) => ["reserved", "submitting", "reconciling"].includes(link.booking.status));
  if (unresolvedPostEx) {
    throw new Error(`Order #${unresolvedPostEx.shopifyOrderNumber} already has a PostEx booking or an attempt whose result needs checking. Check its status before booking again.`);
  }
  const reference = nextPostExReference(baseReference, remoteReferences);
  const requestPayload = {
    orderRefNumber: reference,
    invoicePayment: String(combined.payment.amountDue),
    orderDetail: combined.items.map(formatCombinedItemDetail).join("; ").slice(0, 500),
    transactionNotes: COURIER_DELIVERY_REMARKS,
    customerName: combined.consignee.name,
    customerPhone: phone,
    deliveryAddress: address,
    cityName: combined.consignee.city,
    invoiceDivision: 1,
    items: combined.totalQuantity,
    pickupAddressCode: account.pickupAddressCode,
    orderType: "Normal",
    bookingWeight: 0.8,
  };
  const leaseExpiresAt = new Date(Date.now() + LEASE_MS);
  const booking = await prisma.$transaction(async (tx) => {
    const now = new Date();
    const activeInstaWorld = await tx.shipmentOrder.findFirst({
      where: {shop, shopifyOrderId: {in: combined.orderIds}, shipment: {status: {notIn: ["cancelled", "failed"]}}},
    });
    if (activeInstaWorld) throw new Error("An InstaWorld shipment is active or being booked. Check its status before retrying PostEx.");
    await tx.orderReservation.updateMany({where: {shop, shopifyOrderId: {in: combined.orderIds}, state: "active", leaseExpiresAt: {lte: now}}, data: {state: "released", releasedAt: now}});
    const active = await tx.orderReservation.findFirst({where: {shop, shopifyOrderId: {in: combined.orderIds}, state: "active", leaseExpiresAt: {gt: now}}});
    if (active) throw new Error("A selected order is already being booked. Wait for the current attempt to finish.");
    const previous = await tx.postExBooking.findUnique({where: {shop_reference: {shop, reference}}});
    if (previous && !["cancelled", "definite_failure"].includes(previous.status)) throw new Error("This PostEx booking already exists or needs reconciliation.");
    if (previous && JSON.stringify([...JSON.parse(previous.orderIdsJson)].sort()) !== JSON.stringify([...combined.orderIds].sort())) throw new Error("A canceled PostEx booking can only be rebooked with the same source orders.");
    const record = previous
      ? await tx.postExBooking.update({where: {id: previous.id}, data: {accountId: account.id, requestPayload: JSON.stringify(requestPayload), status: "reserved", trackingNumber: null, lastError: null, leaseExpiresAt, startedAt: null, bookedAt: null}})
      : await tx.postExBooking.create({data: {shop, accountId: account.id, shopifyOrderId: orders[0].id, shopifyOrderNumber: orders[0].orderNumber, orderIdsJson: JSON.stringify(combined.orderIds), reference, requestPayload: JSON.stringify(requestPayload), leaseExpiresAt}});
    for (const order of orders) {
      await tx.postExBookingOrder.upsert({where: {shop_shopifyOrderId: {shop, shopifyOrderId: order.id}}, update: {bookingId: record.id, shopifyOrderNumber: order.orderNumber}, create: {shop, bookingId: record.id, shopifyOrderId: order.id, shopifyOrderNumber: order.orderNumber}});
      await tx.orderReservation.upsert({where: {orderReservation_shop_shopifyOrderId_key: {shop, shopifyOrderId: order.id}}, update: {attemptId: record.id, state: "active", leaseExpiresAt, releasedAt: null}, create: {shop, shopifyOrderId: order.id, attemptId: record.id, leaseExpiresAt}});
    }
    return record;
  }, {isolationLevel: "Serializable"});
  try {
    await prisma.postExBooking.update({where: {id: booking.id}, data: {status: "submitting", startedAt: new Date()}});
    const result = await postexRequest(token, "v3/create-order", requestPayload);
    const trackingNumber = result.dist?.trackingNumber;
    if (!trackingNumber) throw new Error("PostEx accepted the request without a tracking number.");
    await prisma.$transaction([
      prisma.postExBooking.update({where: {id: booking.id}, data: {status: "booked", trackingNumber, bookedAt: new Date()}}),
      prisma.orderReservation.updateMany({where: {shop, attemptId: booking.id, state: "active"}, data: {state: "consumed"}}),
    ]);
    if (admin) {
      try {await createShopifyFulfillment(admin, combined.orderIds, trackingNumber, "PostEx");}
      catch (error) {console.error("[postex] Shopify fulfillment failed:", error);}
    }
    return {trackingNumber, reference};
  } catch (error) {
    const definite = error instanceof PostExError && error.definite;
    await prisma.postExBooking.update({where: {id: booking.id}, data: {status: definite ? "definite_failure" : "reconciling", lastError: error instanceof Error ? error.message : "PostEx booking failed.", leaseExpiresAt: definite ? new Date() : new Date("9999-12-31")}});
    if (!definite) await prisma.orderReservation.updateMany({where: {shop, attemptId: booking.id, state: "active"}, data: {leaseExpiresAt: new Date("9999-12-31")}});
    if (definite) await releaseFailedReservations(shop, booking.id);
    if (!definite) throw new Error("PostEx result is uncertain. The order remains reserved until its status is reconciled.");
    throw error;
  }
}

/** Resolve an uncertain PostEx result by checking the courier's order list. Never resubmit blindly. */
export async function reconcilePostExBooking(shop: string, bookingId: string, admin?: unknown) {
  const booking = await prisma.postExBooking.findFirst({where: {id: bookingId, shop}, include: {orders: true}});
  if (!booking || booking.status !== "reconciling") throw new Error("This PostEx attempt does not need reconciliation.");
  const account = await prisma.postExAccount.findFirst({where: {id: booking.accountId, shop}});
  if (!account) throw new Error("The PostEx account for this booking is no longer connected.");
  const remote = await findRemoteOrders(decryptSecret(account.tokenEncrypted), booking.createdAt, [booking.reference]);
  const found = remote.get(booking.reference);
  if (!found?.trackingNumber) throw new Error("PostEx has not returned this reference. The order remains reserved; check again later or contact PostEx.");
  await prisma.$transaction([
    prisma.postExBooking.update({where: {id: booking.id}, data: {status: "booked", trackingNumber: found.trackingNumber, bookedAt: new Date(), lastError: null}}),
    prisma.orderReservation.updateMany({where: {shop, attemptId: booking.id, state: "active"}, data: {state: "consumed"}}),
  ]);
  if (admin) {
    try {await createShopifyFulfillment(admin, booking.orders.map((order) => order.shopifyOrderId), found.trackingNumber, "PostEx");}
    catch (error) {console.error("[postex] Shopify fulfillment failed during reconciliation:", error);}
  }
  return {trackingNumber: found.trackingNumber, reference: booking.reference};
}

export async function syncPostExBookings(shop: string) {
  const bookings = await prisma.postExBooking.findMany({where: {shop, trackingNumber: {not: null}, status: "booked"}, select: {id: true, accountId: true, trackingNumber: true, courierStatus: true}});
  const accounts = new Map((await prisma.postExAccount.findMany({where: {shop}, select: {id: true, tokenEncrypted: true}})).map((account) => [account.id, account]));
  let updated = 0;
  const warnings: string[] = [];
  for (const booking of bookings) {
    const account = accounts.get(booking.accountId);
    if (!account || !booking.trackingNumber) continue;
    try {
      const result = await postexRequest(decryptSecret(account.tokenEncrypted), `v1/track-order/${encodeURIComponent(booking.trackingNumber)}`);
      const status = String(result.dist?.transactionStatus || "").trim();
      if (!status) continue;
      await prisma.postExBooking.update({where: {id: booking.id}, data: {courierStatus: status, lastSyncedAt: new Date(), ...(cancelled(status) ? {status: "cancelled"} : {})}});
      if (cancelled(status)) await releaseFailedReservations(shop, booking.id);
      if (booking.courierStatus !== status) updated += 1;
    } catch (error) {
      warnings.push(`PostEx booking ${booking.id}: ${error instanceof Error ? error.message : "status unavailable"}`);
    }
  }
  return {updated, warnings};
}
