import type {ActionFunctionArgs, LoaderFunctionArgs} from "react-router";
import prisma from "../db.server";
import {authenticate} from "../shopify.server";
import {getShopifyOrders} from "../lib/shopify-orders.server";
import {selectDeliveryAddress} from "../lib/delivery-selection.server";

const headers = {"Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "POST, OPTIONS", "Access-Control-Allow-Headers": "Content-Type, Authorization"};
export async function loader({request}: LoaderFunctionArgs) {
  if (request.method === "OPTIONS") return new Response(null, {status: 204, headers});
  return Response.json({message: "Only POST requests are supported."}, {status: 405, headers});
}
export async function action({request}: ActionFunctionArgs) {
  const {admin, session} = await authenticate.admin(request);
  const body = await request.json().catch(() => null);
  const orderIds = body?.orderIds;
  if (!Array.isArray(orderIds) || !orderIds.length || orderIds.some((id: unknown) => typeof id !== "string") || new Set(orderIds).size !== orderIds.length) return Response.json({message: "Select distinct orders."}, {status: 400, headers});
  const account = await prisma.postExAccount.findFirst({where: {shop: session.shop}, select: {id: true}});
  if (!account) return Response.json({message: "Connect a PostEx account first."}, {status: 409, headers});
  try {
    const orders = await getShopifyOrders(admin, orderIds);
    const {combined, verification} = await selectDeliveryAddress(orders, 0.8, typeof body.addressOrderId === "string" ? body.addressOrderId : undefined);
    return Response.json({combined, verifiedAddress: verification.verifiedAddress, addressError: null}, {headers});
  } catch (error) {
    return Response.json({message: error instanceof Error ? error.message : "Could not review PostEx shipment."}, {status: 409, headers});
  }
}
