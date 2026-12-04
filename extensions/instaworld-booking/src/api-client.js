const APP_URL_BY_CLIENT_ID = {
  "e2179673daf5a9508b3726c825f01519": "https://app.talwarstore.com",
  "6626e22ffb37c9261fdfcbb6677c6b63": "https://booking.barriovibe.com",
};

function tokenAudience(token) {
  const payloadSegment = token.split(".")[1];
  if (!payloadSegment) return [];

  try {
    const normalized = payloadSegment.replace(/-/g, "+").replace(/_/g, "/");
    const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, "=");
    const payload = JSON.parse(atob(padded));
    return Array.isArray(payload.aud) ? payload.aud : [payload.aud].filter(Boolean);
  } catch {
    return [];
  }
}

/**
 * Routes each installed Shopify app to its own Vercel backend. The server still
 * validates the signed ID token; decoding the audience here is only for routing.
 */
export async function getApiClient() {
  const token = await shopify.auth.idToken();
  if (!token) {
    throw new Error("Unable to obtain an authentication token. Please reload the page.");
  }

  const clientId = tokenAudience(token).find((audience) => APP_URL_BY_CLIENT_ID[audience]);
  const appUrl = clientId ? APP_URL_BY_CLIENT_ID[clientId] : null;
  if (!appUrl) {
    throw new Error("This Shopify app is not one of the configured production installations.");
  }

  return {appUrl, authHeaders: {Authorization: `Bearer ${token}`}};
}
