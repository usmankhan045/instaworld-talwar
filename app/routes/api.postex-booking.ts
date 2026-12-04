import type {ActionFunctionArgs, LoaderFunctionArgs} from "react-router";
import {authenticate} from "../shopify.server";
import {getShopifyOrders} from "../lib/shopify-orders.server";
import {bookPostExOrders, reconcilePostExBooking} from "../lib/postex.server";

const headers = {"Content-Type": "application/json", "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "POST, OPTIONS", "Access-Control-Allow-Headers": "Content-Type, Authorization"};
export async function loader({request}: LoaderFunctionArgs) {
  if (request.method === "OPTIONS") return new Response(null, {status: 204, headers});
  return Response.json({message: "Only POST requests are supported."}, {status: 405, headers});
}
export async function action({request}: ActionFunctionArgs) {
  const {admin, session} = await authenticate.admin(request);
  const body = await request.json().catch(() => null);
  if (typeof body?.recoverAttemptId === "string") {
    try {return Response.json({success: true, ...await reconcilePostExBooking(session.shop, body.recoverAttemptId, admin)}, {headers});}
    catch (error) {return Response.json({success: false, message: error instanceof Error ? error.message : "Recovery failed."}, {status: 409, headers});}
  }
  const orderIds = body?.orderIds;
  if (!Array.isArray(orderIds) || orderIds.length < 1 || new Set(orderIds).size !== orderIds.length || typeof orderIds[0] !== "string") return Response.json({success: false, message: "Select one or more distinct orders for PostEx booking."}, {status: 400, headers});
  try {
    const orders = await getShopifyOrders(admin, orderIds);
    const result = await bookPostExOrders(session.shop, orders, admin, typeof body.accountId === "string" ? body.accountId : undefined, typeof body.addressOrderId === "string" ? body.addressOrderId : undefined);
    return Response.json({success: true, ...result}, {headers});
  } catch (error) {
    return Response.json({success: false, message: error instanceof Error ? error.message : "PostEx booking failed."}, {status: 409, headers});
  }
}
