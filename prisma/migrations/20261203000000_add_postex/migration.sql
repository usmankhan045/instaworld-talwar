CREATE TABLE "PostExAccount" (
    "id" TEXT NOT NULL, "shop" TEXT NOT NULL, "name" TEXT NOT NULL,
    "tokenEncrypted" TEXT NOT NULL, "pickupAddressCode" TEXT NOT NULL,
    "pickupAddressesJson" TEXT NOT NULL DEFAULT '[]', "isDefault" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "PostExAccount_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "PostExAccount_shop_name_key" ON "PostExAccount"("shop", "name");
CREATE INDEX "PostExAccount_shop_isDefault_idx" ON "PostExAccount"("shop", "isDefault");
CREATE TABLE "PostExBooking" (
    "id" TEXT NOT NULL, "shop" TEXT NOT NULL, "accountId" TEXT NOT NULL,
    "shopifyOrderId" TEXT NOT NULL, "shopifyOrderNumber" TEXT NOT NULL,
    "orderIdsJson" TEXT NOT NULL, "reference" TEXT NOT NULL, "requestPayload" TEXT NOT NULL,
    "trackingNumber" TEXT, "courierStatus" TEXT, "lastSyncedAt" TIMESTAMP(3), "status" TEXT NOT NULL DEFAULT 'reserved', "lastError" TEXT,
    "leaseExpiresAt" TIMESTAMP(3), "startedAt" TIMESTAMP(3), "bookedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "PostExBooking_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "PostExBooking_shop_status_idx" ON "PostExBooking"("shop", "status");
CREATE UNIQUE INDEX "PostExBooking_shop_reference_key" ON "PostExBooking"("shop", "reference");

CREATE TABLE "PostExBookingOrder" (
    "id" TEXT NOT NULL, "shop" TEXT NOT NULL, "bookingId" TEXT NOT NULL,
    "shopifyOrderId" TEXT NOT NULL, "shopifyOrderNumber" TEXT NOT NULL,
    CONSTRAINT "PostExBookingOrder_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "PostExBookingOrder_shop_shopifyOrderId_key" ON "PostExBookingOrder"("shop", "shopifyOrderId");
CREATE INDEX "PostExBookingOrder_bookingId_idx" ON "PostExBookingOrder"("bookingId");
ALTER TABLE "PostExBookingOrder" ADD CONSTRAINT "PostExBookingOrder_bookingId_fkey" FOREIGN KEY ("bookingId") REFERENCES "PostExBooking"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
