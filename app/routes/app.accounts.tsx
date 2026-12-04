import type {ActionFunctionArgs, LoaderFunctionArgs} from "react-router";
import {useFetcher, useLoaderData} from "react-router";
import prisma from "../db.server";
import {authenticate} from "../shopify.server";
import {decryptSecret, encryptSecret} from "../lib/secret-crypto.server";
import {discoverInstaWorldAccount, listInstaWorldAccounts, resolveInstaWorldConfig} from "../lib/instaworld-accounts.server";
import {discoverPostExAccount, reconcilePostExBooking} from "../lib/postex.server";
import {INSTAWORLD_API_BASE_URL} from "../lib/instaworld.server";
import styles from "../styles/ui.module.css";

type AccountActionData = {ok?: boolean; error?: string; message?: string; provider?: string};

type PostExPickup = {addressCode?: string; address?: string; cityName?: string};

function postExPickupLabel(json: string, code: string) {
  try {
    const addresses = JSON.parse(json) as PostExPickup[];
    const pickup = Array.isArray(addresses) ? addresses.find((item) => item.addressCode === code) : undefined;
    return [pickup?.address, pickup?.cityName].filter(Boolean).join(", ") || `Pickup ${code}`;
  } catch {
    return `Pickup ${code}`;
  }
}

export async function loader({request}: LoaderFunctionArgs) {
  const {session} = await authenticate.admin(request);
  const [accounts, postexAccounts, pendingPostEx] = await Promise.all([
    listInstaWorldAccounts(session.shop),
    prisma.postExAccount.findMany({where: {shop: session.shop}, select: {id: true, name: true, pickupAddressCode: true, pickupAddressesJson: true, updatedAt: true}, orderBy: {createdAt: "asc"}}),
    prisma.postExBooking.findMany({where: {shop: session.shop, status: "reconciling"}, select: {id: true, reference: true, lastError: true}, orderBy: {createdAt: "desc"}}),
  ]);
  return {accounts, postexAccounts: postexAccounts.map((account) => ({
    id: account.id,
    name: account.name,
    pickupAddressCode: account.pickupAddressCode,
    pickupLabel: postExPickupLabel(account.pickupAddressesJson, account.pickupAddressCode),
    checkedAt: account.updatedAt.toISOString(),
  })), pendingPostEx};
}

export async function action({request}: ActionFunctionArgs) {
  const {session, admin} = await authenticate.admin(request);
  const form = await request.formData();
  const intent = String(form.get("intent") || "create");
  let message = "Account updated.";
  try {
    if (intent === "postex-reconcile") {
      await reconcilePostExBooking(session.shop, String(form.get("id") || ""), admin);
      message = "PostEx booking status checked.";
    } else if (intent === "postex-create") {
      const token = String(form.get("token") || "").trim();
      const name = String(form.get("name") || "").trim();
      const pickupAddressCode = String(form.get("pickupAddressCode") || "").trim();
      if (!token || !name) throw new Error("PostEx account name and token are required.");
      const addresses = await discoverPostExAccount(token);
      if (!addresses.length) throw new Error("PostEx returned no pickup addresses. Add one in PostEx first.");
      const selected = addresses.find((address) => address.addressCode === pickupAddressCode) || addresses[0];
      const count = await prisma.postExAccount.count({where: {shop: session.shop}});
      await prisma.postExAccount.upsert({where: {shop_name: {shop: session.shop, name}}, create: {shop: session.shop, name, tokenEncrypted: encryptSecret(token), pickupAddressCode: selected.addressCode!, pickupAddressesJson: JSON.stringify(addresses), isDefault: count === 0}, update: {tokenEncrypted: encryptSecret(token), pickupAddressCode: selected.addressCode!, pickupAddressesJson: JSON.stringify(addresses)}});
      message = `PostEx account “${name}” connected. The token was verified and its pickup address is ready for booking.`;
    } else if (intent === "postex-refresh") {
      const id = String(form.get("id") || "");
      const account = await prisma.postExAccount.findFirst({where: {shop: session.shop, id}});
      if (!account) throw new Error("PostEx account not found for this store.");
      const addresses = await discoverPostExAccount(decryptSecret(account.tokenEncrypted));
      if (!addresses.length) throw new Error("PostEx returned no pickup addresses. Add one in PostEx first.");
      const selected = addresses.find((address) => address.addressCode === account.pickupAddressCode) || addresses[0];
      await prisma.postExAccount.update({where: {id: account.id}, data: {pickupAddressCode: selected.addressCode!, pickupAddressesJson: JSON.stringify(addresses)}});
      message = `PostEx account “${account.name}” verified. Its pickup address is ready for booking.`;
    } else if (intent === "postex-delete") {
      const id = String(form.get("id") || "");
      const active = await prisma.postExBooking.count({where: {shop: session.shop, accountId: id, status: {in: ["reserved", "submitting", "reconciling"]}}});
      if (active) throw new Error("Resolve pending PostEx bookings before removing this account.");
      await prisma.postExAccount.deleteMany({where: {shop: session.shop, id}});
      message = "PostEx account removed.";
    } else if (intent === "delete") {
      const id = String(form.get("id") || "");
      await prisma.$transaction(async (tx) => {
        const account = await tx.instaWorldAccount.findFirst({where: {id, shop: session.shop}});
        if (!account) return;
        await tx.instaWorldAccount.delete({where: {id: account.id}});
        if (account.isDefault) {
          const replacement = await tx.instaWorldAccount.findFirst({
            where: {shop: session.shop},
            orderBy: {createdAt: "asc"},
            select: {id: true},
          });
          if (replacement) await tx.instaWorldAccount.update({where: {id: replacement.id}, data: {isDefault: true}});
        }
      });
      message = "InstaWorld account removed.";
    } else if (intent === "set-default") {
      const id = String(form.get("id") || "");
      const selected = await prisma.instaWorldAccount.findFirst({where: {id, shop: session.shop}, select: {id: true}});
      if (!selected) return Response.json({error: "That InstaWorld account was not found for this store."}, {status: 404});
      await prisma.$transaction([
        prisma.instaWorldAccount.updateMany({where: {shop: session.shop}, data: {isDefault: false}}),
        prisma.instaWorldAccount.update({where: {id: selected.id}, data: {isDefault: true}}),
      ]);
      message = "Default InstaWorld account updated.";
    } else if (intent === "refresh") {
      const id = String(form.get("id") || "");
      const config = await resolveInstaWorldConfig(session.shop, id);
      const snapshot = await discoverInstaWorldAccount(config.apiKey);
      await prisma.instaWorldAccount.update({
        where: {id: config.id},
        data: {
          name: snapshot.name,
          externalAccountId: snapshot.externalAccountId,
          locationId: snapshot.locationId,
          accountDetailsJson: JSON.stringify(snapshot.details),
          locationsJson: JSON.stringify(snapshot.locations),
          couriersJson: JSON.stringify(snapshot.couriers),
          lastSyncedAt: new Date(),
        },
      });
      message = "InstaWorld account verified and refreshed.";
    } else {
      const apiKey = String(form.get("apiKey") || "").trim();
      if (!apiKey) return Response.json({error: "InstaWorld API key is required."}, {status: 400});
      const snapshot = await discoverInstaWorldAccount(apiKey);
      const count = await prisma.instaWorldAccount.count({where: {shop: session.shop}});
      const existing = await prisma.instaWorldAccount.findFirst({
        where: {
          shop: session.shop,
          OR: [
            ...(snapshot.externalAccountId ? [{externalAccountId: snapshot.externalAccountId}] : []),
            {name: snapshot.name},
          ],
        },
        select: {id: true},
      });
      const data = {
        name: snapshot.name,
        apiKeyEncrypted: encryptSecret(apiKey),
        locationId: snapshot.locationId,
        externalAccountId: snapshot.externalAccountId,
        accountDetailsJson: JSON.stringify(snapshot.details),
        locationsJson: JSON.stringify(snapshot.locations),
        couriersJson: JSON.stringify(snapshot.couriers),
        lastSyncedAt: new Date(),
        baseUrl: INSTAWORLD_API_BASE_URL,
        mode: "live",
      };
      if (existing) {
        await prisma.instaWorldAccount.update({where: {id: existing.id}, data});
      } else {
        await prisma.instaWorldAccount.create({data: {...data, shop: session.shop, isDefault: count === 0}});
      }
      message = `InstaWorld account “${snapshot.name}” connected and ready to use.`;
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not update the courier account.";
    if (/unique constraint/i.test(message)) {
      return Response.json({error: "An account with this name already exists for this store.", provider: intent.startsWith("postex-") ? "postex" : "instaworld"}, {status: 409});
    }
    return Response.json({error: message, provider: intent.startsWith("postex-") ? "postex" : "instaworld"}, {status: 400});
  }
  return Response.json({ok: true, message, provider: intent.startsWith("postex-") ? "postex" : "instaworld"});
}

export default function Accounts() {
  const {accounts, postexAccounts, pendingPostEx} = useLoaderData<typeof loader>();
  const fetcher = useFetcher<AccountActionData>();
  return <s-page heading="Courier accounts" inlineSize="base">
    <div className={styles.pageContent}>
    {fetcher.data?.ok && fetcher.data.message && fetcher.data.provider !== "postex" && <div className={styles.statusMessage}><s-banner heading="Account updated" tone="success">{fetcher.data.message}</s-banner></div>}
    {fetcher.data?.error && fetcher.data.provider !== "postex" && <div className={styles.statusMessage}><s-banner heading="Could not update account" tone="critical">{fetcher.data.error}</s-banner></div>}
    <s-section heading="Connect InstaWorld account">
      <s-paragraph>Paste this store’s InstaWorld API key. The account name, pickup locations, and available couriers are read directly from InstaWorld.</s-paragraph>
      <fetcher.Form method="post" className={styles.accountForm}>
        <s-grid gridTemplateColumns="1fr" gap="base">
          <s-text-field label="InstaWorld API key" name="apiKey" required />
        </s-grid>
        <div className={styles.helperCard}><s-box padding="base" background="subdued" borderRadius="base"><s-stack direction="inline" gap="base" alignItems="center"><s-badge tone="success">LIVE</s-badge><s-stack direction="block" gap="base"><s-text type="strong">Location detected automatically</s-text><s-text tone="neutral">We verify the API key and read the account’s pickup location from InstaWorld.</s-text></s-stack></s-stack></s-box></div>
        <s-paragraph tone="neutral">We’ll verify the API key and automatically read the account’s pickup location.</s-paragraph>
        <s-button type="submit" variant="primary" loading={fetcher.state !== "idle"}>Connect live account</s-button>
      </fetcher.Form>
    </s-section>
    <s-section heading="Connect PostEx account">
      {fetcher.data?.provider === "postex" && fetcher.data.ok && <div className={styles.statusMessage}><s-banner heading="PostEx account connected" tone="success">{fetcher.data.message}</s-banner></div>}
      {fetcher.data?.provider === "postex" && fetcher.data.error && <div className={styles.statusMessage}><s-banner heading="Could not update PostEx account" tone="critical">{fetcher.data.error}</s-banner></div>}
      <s-paragraph>Enter your PostEx merchant token and an account name. We verify the token and use its first pickup address.</s-paragraph>
      <fetcher.Form method="post" className={styles.accountForm}>
        <input type="hidden" name="intent" value="postex-create" />
        <s-text-field label="Account name" name="name" required />
        <s-password-field label="PostEx merchant token" name="token" autocomplete="off" required />
        <s-button type="submit" variant="primary" loading={fetcher.state !== "idle"}>Connect PostEx</s-button>
      </fetcher.Form>
      {pendingPostEx.map((booking) => <s-banner key={booking.id} heading={`PostEx ${booking.reference} needs reconciliation`} tone="warning"><s-paragraph>{booking.lastError || "The booking result is uncertain."}</s-paragraph><fetcher.Form method="post"><input type="hidden" name="intent" value="postex-reconcile" /><input type="hidden" name="id" value={booking.id} /><s-button type="submit">Check PostEx status</s-button></fetcher.Form></s-banner>)}
    </s-section>
    <s-section heading="Connected accounts">
      <s-paragraph>Accounts listed here have a saved credential and were verified with their courier when last checked. Use “Check connection” to verify again.</s-paragraph>
      {accounts.length === 0 && postexAccounts.length === 0 ? <s-banner heading="No courier accounts connected" tone="warning">Connect an InstaWorld or PostEx account above to start booking.</s-banner> : <s-table>
        <s-table-header-row><s-table-header>Courier</s-table-header><s-table-header>Account</s-table-header><s-table-header>Pickup location</s-table-header><s-table-header>Status</s-table-header><s-table-header>Actions</s-table-header></s-table-header-row>
        <s-table-body>
          {accounts.map((account) => <s-table-row key={`instaworld-${account.id}`}>
            <s-table-cell>InstaWorld</s-table-cell>
            <s-table-cell>{account.name}</s-table-cell>
            <s-table-cell>{account.locations.map((location) => location.name || location.city || `Location ${location.id}`).join(", ")}</s-table-cell>
            <s-table-cell><s-badge tone="success">API verified</s-badge>{account.isDefault ? " Default" : ""}</s-table-cell>
            <s-table-cell><s-stack direction="inline" gap="base"><fetcher.Form method="post"><input type="hidden" name="intent" value="refresh" /><input type="hidden" name="id" value={account.id} /><s-button type="submit" variant="tertiary">Check connection</s-button></fetcher.Form>{!account.isDefault && <fetcher.Form method="post"><input type="hidden" name="intent" value="set-default" /><input type="hidden" name="id" value={account.id} /><s-button type="submit" variant="tertiary">Make default</s-button></fetcher.Form>}<fetcher.Form method="post"><input type="hidden" name="intent" value="delete" /><input type="hidden" name="id" value={account.id} /><s-button type="submit" tone="critical" variant="tertiary">Remove</s-button></fetcher.Form></s-stack></s-table-cell>
          </s-table-row>)}
          {postexAccounts.map((account) => <s-table-row key={`postex-${account.id}`}>
            <s-table-cell>PostEx</s-table-cell>
            <s-table-cell>{account.name}</s-table-cell>
            <s-table-cell>{account.pickupLabel}</s-table-cell>
            <s-table-cell><s-badge tone="success">API verified</s-badge><s-text tone="neutral">Checked {new Date(account.checkedAt).toLocaleString()}</s-text></s-table-cell>
            <s-table-cell><s-stack direction="inline" gap="base"><fetcher.Form method="post"><input type="hidden" name="intent" value="postex-refresh" /><input type="hidden" name="id" value={account.id} /><s-button type="submit" variant="tertiary">Check connection</s-button></fetcher.Form><fetcher.Form method="post"><input type="hidden" name="intent" value="postex-delete" /><input type="hidden" name="id" value={account.id} /><s-button type="submit" tone="critical" variant="tertiary">Remove</s-button></fetcher.Form></s-stack></s-table-cell>
          </s-table-row>)}
        </s-table-body>
      </s-table>}
    </s-section>
    </div>
  </s-page>;
}
