import assert from "node:assert/strict";
import {readFileSync, readdirSync} from "node:fs";
import test from "node:test";

const APP_CONFIGS = [
  "shopify.app.toml",
  "shopify.app.talwar-merchant.toml",
];

test("only the two production Shopify app configurations exist", () => {
  const configs = readdirSync(".").filter((name) => /^shopify\.app(?:\.[\w-]+)?\.toml$/.test(name));
  assert.deepEqual(configs.sort(), [...APP_CONFIGS].sort());
});

test("all Shopify app configurations request scopes required by fulfillment sync", () => {
  for (const configPath of APP_CONFIGS) {
    const config = readFileSync(configPath, "utf8");
    const scopes = config.match(/^scopes\s*=\s*"([^"]+)"/m)?.[1].split(",") ?? [];

    assert.ok(scopes.includes("write_orders"), `${configPath} must request write_orders for courier tags`);
    assert.ok(scopes.includes("write_fulfillments"), `${configPath} must request write_fulfillments`);
    assert.ok(
      scopes.includes("write_merchant_managed_fulfillment_orders"),
      `${configPath} must request write_merchant_managed_fulfillment_orders`,
    );
  }
});

test("runtime required scopes include fulfillment event access", () => {
  const serverSource = readFileSync("app/shopify.server.ts", "utf8");
  assert.match(serverSource, /requiredScopes\s*=\s*\[[\s\S]*"write_orders"/);
  assert.match(serverSource, /requiredScopes\s*=\s*\[[\s\S]*"write_fulfillments"/);
});

test("runtime uses OAuth app-store distribution", () => {
  const serverSource = readFileSync("app/shopify.server.ts", "utf8");

  assert.match(serverSource, /distribution:\s*AppDistribution\.AppStore/);
  assert.doesNotMatch(serverSource, /AppDistribution\.ShopifyAdmin/);
});
