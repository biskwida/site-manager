# Shopify (Claudia)

Plan and reasoning: "Claudia for Shopify" plan v2 (approved 2026-12-22). This file describes what the code does today.

## Status

A venue's Shopify store is a destination of kind `shopify`. The owner connects it from the dashboard, then works in the chat: products from a photo, prices and texts, orders, stock, promotions with a banner. Claudia also writes first: a new order, the morning brief, a season's package. Every change to the store waits for ✅.

**None of this has run against a real Shopify store yet.** It is tested against `test/fake-shopify.ts`, and every query is checked against Shopify's published schema (below).

Not built: the screen inside the Shopify admin and the App Store install that starts there, Shopify billing, legal texts for the listing, bulk edits by collection/vendor/tag, a second confirmation above 20 products, product options (sizes, colours), a "store" mode for businesses without a menu.

## What the agent can do

| Tool | What |
|---|---|
| `shopify_list_store`, `shopify_read_product`, `shopify_read_page`, `shopify_list_collections` | read the store |
| `shopify_edit_products`, `shopify_edit_page` | names, descriptions, status, variant prices; page title and text |
| `shopify_clean_photo` | the product cut out on white; sends the original and the cleaned photo to choose from (needs the picture service) |
| `shopify_add_product` | a new product with price, photos, category and tags; live after ✅ when it has a photo, else a hidden draft |
| `shopify_list_orders`, `shopify_ship_order` | open or recent orders; mark one as shipped with tracking (Shopify emails the customer, **no undo**) |
| `shopify_low_stock`, `shopify_set_stock` | what runs out; sold out, or a number (one location only) |
| `shopify_promo` | an automatic percentage discount and a banner with the same start and end |
| `shopify_season_ideas` | next seasons for the store's country and its best sellers |
| `shopify_settings` | Claudia's own messages: brief on/off and hour, order messages, low-stock limit, season packages (saved at once, no ✅) |

The tools exist only when a store is connected. Only the owner can change the store or see its orders.

## What Claudia sends by herself

- **New order** (`src/shopify/webhooks.ts`): number, items, total, link. At most 10 an hour, then one "it is busy" line. The same order is never announced twice.
- **Morning brief** (`src/shopify/daily.ts`, global tick): once a day from `brief_hour` (store's time zone, default 8) for four hours: yesterday's orders and revenue without cancelled and test orders, what is to ship, what runs low (not what is already at zero). "Sold out" is done by writing back; the brief has no buttons.
- **Season package** (`src/shopify/seasons.ts`): 21 to 14 days before a season, once per season, a promotion on the four best sellers of the last 60 days. It waits three days for ✅ and blocks no other change.

Telegram owners get these any time. Owners on Meta channels only within 23 hours of their last message.

## Connecting a store

Dashboard → Shopify card → store address → Shopify's permission screen → `/api/social/shopify/callback` (`src/server/shopify-connect.ts`). The callback checks Shopify's signature, our signed state, the nonce cookie, the store's address and the granted permissions. One store belongs to one business. The card is shown only when the Shopify keys are set.

From the chat (Messenger, Telegram, Instagram, any channel): the owner asks, gives the store's `.myshopify.com` address, and `connect_shopify` (`src/agent/connect-tools.ts`) sends a connect link (`src/connect-link.ts`, the same for Instagram and Facebook): signed, good for one hour and for that one store, spent once the store is connected, and without the dashboard key, so forwarding it does not give the dashboard away. It ends on a plain page that sends the owner back to the chat. A venue with an owner account gets the dashboard link instead, as with Instagram. The whole sign-in must happen in one browser (the nonce cookie), so a link opened in the chat app and approved in another browser is refused and must be opened again.

`app/uninstalled` wipes the tokens; `shop/redact` deletes the connection 48 hours later. Claudia asks Shopify for no customer data and stores none, so the two customer privacy requests are only acknowledged.

## Safety rules in the code

- **Approval first.** Tools only create a change set. The push runs after ✅, through the same store hook and retry queue as WordPress.
- **Conflict check.** Before the first write every change of a set is compared with the store's current values; a value someone changed meanwhile stops the push (`sm_shopify_conflict`). HTML is compared by what a visitor sees. "Sold out" is the exception: it is written whatever the stock is by then.
- **No duplicates.** The Shopify id of a new product or discount is saved right after the create, so a retry continues with it. An order's retry ships only what is left. A promotion whose name the store already used gets its start date added.
- **Undo.** A live product goes back to a hidden draft, a draft is deleted, a promotion ends (or is deleted before its start), stock gets its old numbers. A shipped order cannot be undone.
- **Failures are told.** ✅ in the chat or the dashboard shows the store's answer; a push that fails for good on a later retry sends a message with the reason (`src/shopify/notices.ts`). A store disconnected meanwhile gets nothing.
- **Tokens** live about an hour and are refreshed (the daily run does it for quiet stores, whose refresh token would end after 90 days). Both are encrypted with `DESTINATION_SECRET_KEY`.
- **GraphQL only**, pinned to `SHOPIFY_API_VERSION`.

## The banner

A theme app extension (`shopify/extensions/claudia-banner`). Shopify lets only the owner switch it on: Claudia sends a link that opens the theme editor with the block on, and they press Save, once. The block reads `app.metafields.claudia.banners`, written by `shopify_promo`, and shows a banner only between its start and end. The discount works without it.

## Going live, in order

1. The app exists in the Partner account (created 2026-12-22). `cd shopify && shopify app deploy` sends the permissions, notices and the banner block. `use_legacy_install_flow` must stay false: Shopify refuses the notices with it on, and takes the permissions from the file. `shopify/shopify.app.toml` holds the addresses; change them if the app's address changes.
2. Protected customer data, level 1 (orders): the form with the reasons must be saved before `shopify app deploy` accepts the order notices (done 2026-12-22). The nine data protection questions are still to be answered before the App Store review.
3. `npm run db:apply -- supabase/migrations/2026-12-22-shopify-features.sql` (includes 2026-11-20-shopify.sql).
4. `SHOPIFY_CLIENT_ID` and `SHOPIFY_CLIENT_SECRET` in Vercel (`DESTINATION_SECRET_KEY` is there already), then deploy.

## To see on a development store

- connect, reconnect and the token refresh after an hour;
- a product from a photo: the picture arrives, the category fits, it shows on the Online Store;
- two automatic discounts with the same name (Claudia avoids it; whether Shopify refuses it is undocumented);
- the cost of each query (one may not exceed 1,000 points; the page sizes in the client are chosen well below);
- a discount in the cart and the banner on and off at its times, on a phone and with a cached page;
- an order: the message arrives, shipping it sends the customer's email. Pay with a manual method (cash on delivery): orders through Shopify's test gateway count as test orders and are left out of the brief;
- stock with one and with two locations; the search words for orders and low stock;
- how Shopify rewrites the HTML it stores.

## Tests

`npx vitest run test/agent-shopify-tools.test.ts test/shopify-*.test.ts`

To check the queries against Shopify's schema after changing one or the version, run them with `SHOPIFY_QUERY_LOG=<file>`: the fake store writes each query and its variables there, one JSON per line, ready for `graphql`'s `validate`. The schema ships in the npm package `@shopify/dev-mcp`, `dist/data/admin_<version>.json.gz`. Last done 2026-12-22 for 2026-10: 78 distinct calls, none invalid.
