# Shopify app development

This app is scaffolded from a Shopify app template. See the README for framework-specific details.

Use the [Shopify AI Toolkit](https://shopify.dev/docs/apps/build/ai-toolkit) for all Shopify API and platform work. If missing, install it in the agent host per that page (or `npx skills add Shopify/shopify-ai-toolkit --list` for skill-compatible hosts) — do not add tooling to this repo.

## Production architecture: two apps from one repository

Only these two Shopify apps are production release targets. They share source code and extension code, but have separate Shopify configurations, client IDs, Vercel projects, and domains. Keep credentials and session data scoped to the authenticated app and shop.

| App | Shopify configuration | Shopify client ID | Vercel project | Production backend |
| --- | --- | --- | --- | --- |
| Talwar Store | `shopify.app.toml` | `e2179673daf5a9508b3726c825f01519` | `instaworld-talwar` | `https://app.talwarstore.com` |
| Talwar InstaWorld Booking | `shopify.app.talwar-merchant.toml` (`--config talwar-merchant`) | `6626e22ffb37c9261fdfcbb6677c6b63` | `instaworld-booking` | `https://booking.barriovibe.com` |

The user explicitly confirmed this production pair. These are the only Shopify app configuration files kept in this repository. Do not recreate or deploy another app configuration unless the user explicitly changes this mapping. Historical Git records may mention removed apps; they do not change the current release targets.

The shared Admin UI extension routes API requests by the authenticated Shopify client ID (`aud` in the ID token): `e2179673daf5a9508b3726c825f01519` to `app.talwarstore.com`, and `6626e22ffb37c9261fdfcbb6677c6b63` to `booking.barriovibe.com`. Do not hardcode one backend for both.

## Release rules

A Git/Vercel deployment and a Shopify extension deployment are separate operations:

- A push to `main` updates the two production backends only if their hosting projects are connected to this repository and branch. Verify both hosting deployments separately.
- A hosting deployment marked Ready does **not** mean the Shopify Admin UI extension was uploaded.
- Shopify extensions and app versions must be released separately to the two production Shopify apps above, and to no other app.
- `npm run deploy` is the canonical local command. It deploys `shopify.app.toml` and then `shopify.app.talwar-merchant.toml`, passing both config names explicitly. Shopify CLI persists the last active config per directory, so never use a bare `shopify app deploy` for a production release.
- `.github/workflows/deploy-shopify-apps.yml` is the canonical automatic release workflow. It deploys both configurations on pushes to `main` using `SHOPIFY_SERVICE_ACCOUNT_TOKEN_TALWAR` and `SHOPIFY_SERVICE_ACCOUNT_TOKEN_BARRIOVIBE` (the name used by the prior release workflow).
- The `BARRIOVIBE` suffix is a legacy GitHub secret name, not a third deployment target. The workflow's second Shopify CLI command explicitly targets `shopify.app.talwar-merchant.toml`. Do not claim that this credential's access has been verified until that deployment succeeds.
- Never report an extension as live across both apps until both Shopify CLI deployments have succeeded and released app versions. Report partial deployment explicitly if only one succeeds.

Never print or expose Shopify API secrets, service-account tokens, session access tokens, or hosting environment values.
