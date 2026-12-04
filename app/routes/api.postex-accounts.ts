import type {LoaderFunctionArgs} from "react-router";
import prisma from "../db.server";
import {authenticate} from "../shopify.server";

const headers = {"Cache-Control": "no-store", "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET, OPTIONS", "Access-Control-Allow-Headers": "Content-Type, Authorization"};
export async function loader({request}: LoaderFunctionArgs) {
  if (request.method === "OPTIONS") return new Response(null, {status: 204, headers});
  const {session} = await authenticate.admin(request);
  const accounts = await prisma.postExAccount.findMany({where: {shop: session.shop}, select: {id: true, name: true, isDefault: true}, orderBy: {createdAt: "asc"}});
  return Response.json({accounts}, {headers});
}
