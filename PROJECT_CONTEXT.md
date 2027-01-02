# Knite project context

Last updated: 28 December 2026 (India time).

This is the shared handoff document for contributors. Read it before planning or changing the platform. Keep current facts here and append completed work to the activity log below. The older README describes the initial MVP and is not a complete description of production.

## Maintaining this document

- Fetch the latest branch and read this file before starting work; reconcile concurrent changes before pushing.
- Update this file in the same commit or pull request as relevant code, configuration, deployment, or operational changes.
- Record what changed, why, validation performed, deployment status, and remaining work. Record investigations even if no code changes result.
- Distinguish observed production behavior, repository implementation, assumptions, and proposed work. Date production observations because they can become stale.
- Keep the current-state sections accurate; use the activity log for history. Never mark a proposed change as deployed without verification.
- Do not commit credentials, access tokens, customer details, order IDs, evidence images, or personal account information. This repository is public.
- This document is the canonical team context; personal chat histories and machine-local notes are not the shared source of truth.

## Product and priorities

Knite is an Indian RO water purifier brand operated by Axios Enterprise LLP. The public site at https://knite.in provides product information, marketplace purchase links, direct shopping, and installation/support intake. Operations are managed at https://knite.in/admin.

The team's frequently used workflows are installation service, technician assignment, customer review requests, locating customers who did not supply a map pin, and Amazon SAFE-T claim evidence tracking. The immediate objective is to understand and improve these workflows; no new feature roadmap has been agreed yet.

## Current operational workflows

### Installation requests

- Customers register at https://knite.in/support. Support tickets are a separate intake option.
- Requests capture customer contact, product, purchase channel, address, city/state/pincode, coordinates, and status.
- Statuses: `new`, `contacted`, `scheduled`, `installed`, `cancelled`. The active view groups the first three.
- Admin can find service providers, search nearest technicians, or enter a custom technician. Custom technicians are retained for reuse.
- Assignments record technician details, source, assigning admin, and time. Assigning a new/contacted request moves it to scheduled.
- Installation charges and separate customer/technician message languages can be saved per installation.
- Assignment produces a prefilled WhatsApp link with job and customer details; the operator sends the message.

### Customer location

- A customer-dropped map pin is distinguished from address geocoding and a pincode-area centre.
- Admin can use Locate to derive coordinates when missing.
- Labels: `Pin` (customer-provided), `Approx~` (address-derived), `Area~` (pincode centre).
- Approximate coordinates support technician discovery but do not establish a precise doorstep location.

### Communications and reviews

- Communications provides Notify Customer, Ask Status, and Review actions per installation, with pending/sent markers.
- Saved language preferences are reused.
- Review requests confirm the product and generate an Amazon review URL from its ASIN mapping.
- The frontend records communication timestamps when opening the WhatsApp flow. These markers do not verify delivery, reading, or actual review submission.

### Amazon SAFE-T claims

- The admin UI calls this Safety Claims. It concerns marketplace returns, separate from customer warranty/support claims.
- An operator saves Amazon order ID, return photos, and optional notes while waiting until filing is possible after refund initiation.
- The operator downloads an evidence ZIP, files externally on Amazon, and marks the local record Filed. Pending/filed filters support follow-up.
- The inspected workflow does not automatically file claims or track Amazon adjudication.
- Metadata is stored in PostgreSQL; images are stored on the VM filesystem and served through authenticated endpoints. Configured image retention is 60 days as of the deployment inspection below.

## Other platform areas

Units, Jobs, Technicians, Customers, Maintenance, Ledger, Zones, Website Leads, Support Tickets, Coverage Map, Shop Products, Shop Orders, and Admin Users are also available.

Older automated WhatsApp unit/job flows include technician broadcasting, OTP verification, photo proof, customer confirmation, maintenance reminders, and payouts. These jobs are distinct from the newer admin installation-request records. Historical/demo dashboard records have not been validated as business KPIs.

## Repository and implementation

- Repository: https://github.com/sanchitknp/knite-platform.
- At inspection, GitHub default `main` contains the April MVP. `master` contains the newer implementation; use it as the baseline for current work unless the team changes branch policy.
- Implementation baseline inspected: `master` at `c533e8d` (23 October 2026).
- Backend: Node.js/Express. Database: PostgreSQL. Frontend: vanilla HTML/JavaScript. Scheduled jobs: node-cron. Compose includes Redis.
- Integration areas include Meta WhatsApp APIs, operator-sent WhatsApp links, geocoding/service-provider discovery, translation, Amazon review links, and direct shopping.
- Main files: `frontend/admin.html`, `backend/server.js`, `backend/src/controllers/supportController.js`, `backend/src/controllers/safetyClaimsController.js`, `backend/src/services/geocoder.js`, `backend/src/db/support_schema.sql`.
- The repository contains both a GCP Compose overlay and older AWS EC2/RDS Terraform/deployment scripts. Do not run an old deployment script assuming it represents current production.

## Deployment context

The project includes a GCP Compose overlay and an older AWS deployment path. Confirm the intended environment and approved deployment process with the team before executing either. Environment identifiers, access details, operational measurements, and security configuration belong in an access-controlled operations record, not this public document.

An authorized deployment inspection was completed on 25 October 2026. This public document records its scope without publishing infrastructure details. Deployment verification does not establish parity for files that were not compared.

### Direct shop checkout

- Checkout works with or without signing in, in two steps on `/checkout.html`: mobile number and name first, then the address. Email, a second number and a note are optional. Payment is online (Cashfree) or cash on delivery.
- Tapping Continue saves the name, number and cart in `checkout_leads` (Admin > Unfinished Checkouts). Nothing typed is sent before that tap. The row leaves the list when the order is paid, and is deleted after 180 days. Only message people on WhatsApp who ticked the box.
- No script, font or style from another website may hold the checkout page back. Cashfree's script loads in the background.
- Customers sign in with Google. Do not turn a typed phone number into a signed-in session: order history, saved addresses and profile expose personal data.
- Full order details, payment and invoice need the signed-in owner or the order's private key (`?key=`). A phone number alone shows only status and items. Unpaid orders are capped at 5 per phone per hour.

### Cash on delivery

- Offered for orders up to ₹25,000 (`COD_MAX` in `shopController.js`). In the server's `.env`, `SHOP_COD_MAX` changes the limit and `SHOP_COD=off` switches it off everywhere except the FAQ text. The checks run on the server; the page only hides the option.
- A mobile number can have 2 cash on delivery orders on the way at one time. Numbers are not verified, so call the customer before shipping.
- Stock: a cash order takes it when placed, an online order when paid. `shop_orders.stock_taken` makes sure it happens once, and cancelling gives it back. Always use `takeStock` / `returnStock`.
- Delivered marks the cash as received (`payment_status = 'paid'`), which also allows the invoice. Moving it back from Delivered undoes that.
- An unpaid online order can be changed to cash for 24 hours (`POST /api/shop/orders/:id/cod`). If the customer then still pays on the open Cashfree page, the order becomes a paid online order.

### "Sold to N+ homes" badge

- The number is `products.homes_installed`, and it means total units sold in all places. 0 means no badge, and every product starts at 0. A change shows within a minute.
- Enter real counts only: customers read it as a fact. The colours of one model share the highest number.
- Cards show the total as a "400+ bought" line under the rating, not on the photo. When there is a fresh monthly number, that line says "50+ bought in past month" instead. Enter the exact units sold in 30 days in `products.sold_month` and the last day counted in `products.sold_month_at`. The site rounds down (50+, 100+, 200+), shows nothing under 20, and hides the line 35 days after that day. Take the count from real sales reports.
- The rating and (reviews) line on a card comes from published reviews on knite.in and links to them. It is hidden until a model has one. Amazon's rating never goes into it.
- `?test=1` on a product, shop or home link shows sample numbers with a SAMPLE tag, for checking the layout. They are never shown to customers.

### Shadowfax bookings

- Admin > Shop Orders > View > Courier: book, open the label, refresh, cancel. Code: `courierController.js`, `shadowfaxService.js`. Tables: `courier_bookings`, `courier_pickup` (the pickup address, entered in the admin panel).
- Server `.env`: `SHADOWFAX_TOKEN` (production token from Shadowfax 360 > Integrations) and `SHADOWFAX_MODE=production`. Without both the live site shows "not connected". The testing system is only used with `NODE_ENV=development`, so real customers' details never go there. On a Mac, `run-local.js` reads the testing token from `~/.knite-local/shadowfax-testing-token.txt`.
- The admin types the weight of the packed parcel for every booking (0.1 to 50 kg). There is no default: without a weight the booking is refused. It is kept in `courier_bookings.weight_kg` and shown in the order window. Shadowfax's booking takes grams (`actual_weight`), its price check takes kg (`weight`). The full address with the pincode goes in the address line, because Shadowfax has changed a pincode by itself before; the panel warns when its pincode differs.
- Double bookings: a unique index allows one open booking per order. Shadowfax only recognises a repeated reference for 5 minutes, so a booking without a clear answer stays "unsure" until an admin has looked on their website.
- A parcel booked by hand on the Shadowfax website is linked with its tracking number ("Already booked" or "Get parcel details from Shadowfax"). If its order ID there doesn't start with our order number, the admin has to confirm it; another order's number is refused.
- Shadowfax also sends statuses that its documentation leaves out, such as `cancelled_by_seller`. Any status starting with `cancel` ends the booking and frees the order.
- The pincode warning compares what the API returns. For Agra 283102 the API said 283102 while the Shadowfax 360 website showed 282009, so the warning does not catch that case.
- Webhook: Shadowfax 360 > Integrations > Webhooks sends parcel news to `POST /api/webhooks/shadowfax`. Only the tracking number is used from the message; the status is then asked from Shadowfax with our token, so a forged message can't change an order and no password is needed on the webhook. One question per parcel every 10 seconds at most.
- Every 20 minutes the parcels are checked as well, in case a message was missed: picked up makes the order Shipped, delivered makes it Delivered (which marks cash on delivery as received). Returned parcels only show in the window; the order status is left alone.
- Not bookable: unpaid online orders, orders with a tracking number, and orders of ₹50,000 or more (e-way bill).

### Reviews and ratings

- Every product page has "Write a review". It opens `/review?p=aqua-flux` (the `key` in `FAMILIES`) or, for a spare part, `/review?p=<slug>`. `/review` alone lets the customer pick the purifier. We can also send a private link from Admin > Installations > Messages (`/review?k=...`, signed, one customer, no phone number needed).
- A review is published by itself only when it matches an installed customer or a delivered website order for that model. All others wait in Admin > Reviews, and publishing asks how the purchase was checked (Amazon order, Flipkart order, bill, serial number).
- Low ratings are published like any other. A review can be hidden only for: no purchase found, abuse, personal details, wrong product. We can reply under any review.
- Averages and counts come only from published reviews in `shop_reviews`. Never type a rating in, and never add sample reviews to the live database. Names starting with TEST never count.
- All colours of a model share their reviews. The phone number is removed once the purchase is checked.
- Amazon's ratings and reviews are not shown on knite.in at all (Sanchit, 28 Dec 2026).
- Deployment of that: live since 28 December 2026, late evening (3 files, `amazonReviews.js` removed). Undo on the server, before any older undo: `sudo bash /home/sanchit.agrawal/knite-backups/noamzreviews-20261228/rollback.sh`.
- Deployment: live on knite.in since 28 December 2026, night. Undo on the server: `sudo bash /home/anmolkumar33/kn/backup-reviews-20261228/rollback.sh`. Undo scripts put back whole files, so run only the newest one: the Amazon block's undo above would now also break this.

### Website tracking

- `frontend/insights.js` sends visits, clicks, reading time, page speed, errors and checkout steps to `site_events`. What each event may carry is listed in `TYPES` in `insightsController.js`; anything else is dropped. Never add typed values, names, numbers or full links.
- Pages mark their parts with `data-section="..."`. Names shown in the admin are in `WHY_PART` in `admin.html`.
- One page view sends `page_leave` several times, because the Facebook and Instagram browsers often close without warning. Use only the largest row of each `pv`, as `insightsReports.js` does.
- After 40 seconds of reading a product page, a visitor is asked once what is stopping them. Any answer opens "Want a call back?". The "request a call back" link on every product page opens the same box; without `insights.js` (privacy signal on) it goes to the Contact page. The number is saved in `website_leads` with source `callback` (Admin > Website Leads), never in `site_events`, and is deleted after 180 days. The page promises a call between 9 am and 7 pm, so check the list every day: WhatsApp alerts to the team do not arrive yet.
- `order_created` and `payment_result` come from the server. Orders keep the `visit` they came from, so a sale can be traced to its ad.
- Reports: Admin > Website Clicks > Why visitors leave.
- Testing: open any page once with `?test=1` (a red TEST MODE label shows) and `?test=0` to stop, or start the customer name with TEST. Tests stay out of every report and list. Never ship a TEST order; cancel and refund it the same day.
- `frontend/tags.js` loads Meta Pixel and Microsoft Clarity, only once their ids are set, and never on login, account, order or admin pages. Purchases are sent to Meta by the server (`metaConversions.js`) with the phone and email hashed. Keep "automatic advanced matching" off in Meta Events Manager, or the Pixel may read form boxes. Keep "automatic events" and "automatically include more detailed page and product info" off too: the site already sends the right events, and `/privacy` lists only those.
- Meta's terms ask for a visible notice with a link on every page that has the Pixel. `tags.js` adds it to the footer by itself while the Pixel or Clarity is on.
- Settings in the server's `.env` (never in this repository): `META_PIXEL_ID`, `META_CAPI_TOKEN`, `META_TEST_EVENT_CODE` (optional), `CLARITY_ID`, `GEOIP_DB` (optional: another location file; the default is `backend/data/geo/dbip-city-ipv4.mmdb`, see `geoip.js`). Without them that part stays off and nothing else changes.
- IP addresses are cleared after 30 days and events deleted after 400. `/privacy` must always match what the site does.

## Open items before deployment changes

- Confirm recovery procedures for both database records and filesystem evidence before deployment changes.
- Reconcile all relevant deployed files before relying on the repository as a complete production copy.
- Check dependencies and co-hosted workloads before planning host restarts or resource changes.
- Agree the next feature/change priorities with the team.

## Activity log

### 25 October 2026 — Initial context and deployment inspection

- Reviewed the live public site, authenticated admin portal, and repository to map the team's primary workflows.
- Identified the `main`/`master` divergence and checked out the current `master` implementation.
- Installed Google Cloud CLI locally and completed an authorized deployment inspection.
- Inspected deployment configuration and compared selected source files; detailed operational findings remain in the local inspection note for transfer to an access-controlled team record.
- No application update, service restart, customer message, business-record mutation, or cloud API enablement was performed.
- Outcome: workflow context established; deployment and recovery checks remain prerequisites for subsequent changes.

### 25 October 2026 — Shared context documentation

- Added this document as the canonical team handoff and linked it from the README.
- Defined the ongoing update convention above so investigations and changes travel with the repository.
- Validation: documentation diff and whitespace checks; no runtime changes or deployment required.

### 24 December 2026 — Production sync and security hardening

- `master` now matches production. Added the code that existed only on the server: partner onboarding, team board, installation payments, private invoice storage, five blog posts, `partner.html`, `pay.html`, `warranty.html` and the 22 December Amazon product sync. Compared by file hash after deployment: identical.
- Internal message, simulator and uploaded-file addresses now require an admin login. A logged-in shop customer can open only their own invoice.
- `admin.html` escapes all customer, technician and listing text (`_esc`, `_js` for onclick arguments, `_url` for links). Use these helpers for any new field.
- Added `backend/src/middleware/security.js`: response headers, rate limits and WhatsApp webhook checks. Set `WHATSAPP_APP_SECRET` in the server environment to enforce Meta's signature.
- Admin sessions stop working as soon as an account is deactivated. Unsigned payment webhooks are rejected in production.
- `.gitignore` now covers server secrets, uploads and product backups. This repository is public.
- Validation: the real server was run against a temporary database with forged tokens, injected scripts and repeated requests; all checks passed. Deployed with a backup.

## Public pages and SEO (24 Dec 2026)
- `backend/src/controllers/seoPages.js` renders `/`, `/product.html?slug=…`, `/blog/<name>.html` and `/sitemap.xml` on the server: title, description, canonical, product cards, prices and structured data come from the `products` table (60-second cache; falls back to `backend/scripts/amazon-sync-products.json`).
- In `index.html` and `blog/*.html`, write prices as tokens: `{{price:knite-core}}`, `{{min_price}}`, `{{model_count}}`, `{{max_coverage}}`. Never type a price into these files.
- FAQ structured data is built from the FAQ visible on the page. Edit the visible text only.
- `www.knite.in`, `/blog`, `/product` and old model addresses redirect (301) to the current page. Add renamed models to `OLD_SLUGS`.
- `sitemap.xml` in `frontend/` is only a static fallback; the live one is generated.
- Do not publish ratings, household counts, city counts or health claims without proof. Say "coverage", not "warranty".
- `blog/ro-for-borewell-water.html` contains a paid sponsored paragraph (12 months). Do not edit or remove it.

### 28 December 2026 — Guest checkout (OTP removed from checkout)

- Why: WhatsApp OTP was reported as not arriving, and checkout required an OTP login, so customers could not buy.
- Cart and checkout no longer redirect to login. Order, payment-create and payment-verify endpoints accept guests (order id + matching phone).
- Payment verification now looks orders up in Cashfree by our order number, not Cashfree's internal id. A failed payment start can be retried without creating a second order.
- Guest name/email are validated; customer text is escaped in the order page and admin orders table.
- Validation: end-to-end browser run on a local PostgreSQL database with a simulated Cashfree API (guest, signed-in, retry, wrong phone, order cap, invoice).
- Finding: Meta accepts the `knite_login_otp` template but codes were not being used by customers, and SMS OTP is not configured. Order confirmations use the `service` WhatsApp line, which is a Meta test number and rejects customer numbers.
- Finding: the deployed site is newer than both `master` and `feat/seller-service-portal`. Never deploy a branch over it; apply changes to the deployed files, and bring the deployed code back into the repository.
- Deployment: applied to the deployed site on 28 December 2026 by patching the deployed files (previous versions backed up on the server). Verified cart to checkout form without login, and that order history and addresses still return 401. A live payment by a guest has not been tested yet.
- Remaining: restore OTP delivery for account sign-in; move order confirmations to a real WhatsApp number.

### 28 December 2026 — Google sign-in, merged with guest checkout

- Google sign-in replaces the OTP login (`/login.html`, `POST /api/shop/auth/google`). Only a public client ID is used; there is no secret. A number typed by a Google customer goes in `contact_phone` and never decides whose order something is.
- Guest checkout is kept, with the 5 unpaid orders per phone per hour cap and the cleaned-up name. Each new order also gets a private `access_key`; full details, payment and invoice need that key or the signed-in owner. Order id + phone shows the status only, because that link otherwise exposed the address.
- `/order.html` tracks by mobile number (status and items only). New `/privacy` page. Stock goes down when the payment arrives, not when the order is placed.
- Website Clicks leaves out devices that have signed in to the admin panel.
- `master` also holds the Nearest Technicians panel and the Smart TDS system, which are not released on knite.in. Do not deploy `master` as a whole.
- Validation: API and browser tests on a local PostgreSQL database with stand-ins for Google and Cashfree.
- Deployment: live on knite.in since 28 December 2026, about 2:31 pm, on top of the guest checkout release (17 files). Undo on the server: `sudo bash /home/sanchit.agrawal/knite-backups/google-20261228/rollback.sh`. The Google sign-in is published for all users.
- Not tested yet on the live site: a real Google sign-in and a real payment.
- Before changing files on the server, pull `master` first and tell the other person, so releases do not overwrite each other.

### 28 December 2026 — Alternate mobile number at checkout

- Optional second number (`shop_orders.alt_phone`), shown on the full order page, in Shop Orders and in the owner's WhatsApp alert. It is never used to look up or open an order.
- Live on knite.in since about 2:51 pm. Undo on the server: `sudo bash /home/sanchit.agrawal/knite-backups/altphone-20261228/rollback.sh`.
- Checked on the live site: real Google sign-in, checkout and the Cashfree payment page. A completed payment has not been tested yet.

### 28 December 2026 — Two-step checkout and website tracking

- Why: most visitors from the ads leave the product page without tapping anything, and nobody has bought. We could not see how long they stayed, what they read or where they stopped, and the checkout page stayed blank until Cashfree's script had loaded.
- Checkout: rebuilt in two steps, order summary on top, button always on screen, email optional. The page shows at once even when Cashfree is slow. The phone's back button goes from step 2 to step 1, and coming back from the payment page opens the saved order, where it can still be paid.
- Tracking: reading time per part of the page, page speed, repeated taps, errors, each checkout step, payment result, full ad details, one question for visitors who read for 40 seconds, test mode. New admin report "Why visitors leave" and new list "Unfinished Checkouts".
- `Referrer-Policy` is now `strict-origin`, so the private key in an order link is never passed on to the next page or another website.
- `run-local.js` now works on a fresh copy of the repository: it makes its own throwaway key for WhatsApp forms. The live server is unchanged, because it does not set `FLOW_PRIVATE_KEY_PATH`.
- New database columns and the `checkout_leads` table are added by themselves when the server starts.
- Validation: browser tests on a local PostgreSQL database with stand-ins for Cashfree, Meta and Clarity, with the Facebook app's browser identity on a 360 x 640 screen, and on a computer. Not tested yet: a real iPhone, a real Android phone inside the Facebook app, a completed payment, real Meta and Clarity accounts.
- Deployment: live on knite.in since 28 December 2026, about 4:50 pm. 30 files; `admin.html` and `server.js` were merged with the live versions, so the Smart TDS and Nearest Technicians work in `master` is still not released. Undo on the server: `sudo bash /home/anmolkumar33/kn/backup-20261228-111932/rollback.sh` (the new database columns can stay).
- Checked on the live site with a TEST order without an email address: every step was recorded, the Cashfree payment page opened, and leaving it led back to the saved order. The order was not paid and was cancelled.
- Still off until their settings are added on the server: Meta Pixel and Conversions API, Clarity, state and city.
- Known: the store pages wait for Google's fonts before showing anything; the checkout page does not.

### 28 December 2026 — Meta Pixel switched on

- The Pixel "KNITE website" belongs to the Knite business portfolio and is linked to the ad account that runs the Instagram ads. `META_PIXEL_ID` is set in the server's `.env`.
- It sends PageView, ViewContent, AddToCart and InitiateCheckout. A footer notice appears on the same pages, and `/privacy` now mentions Meta.
- Paid orders are not reported to Meta yet: that needs `META_CAPI_TOKEN` in the server's `.env`.
- To switch it off: remove `META_PIXEL_ID` from `.env` and restart the backend. The footer notice and the Meta lines on `/privacy` disappear with it.

### 28 December 2026 — Cash on delivery

- Built on 560afba: checkout choice, change to cash after a failed payment, admin labels, stock handling, FAQ and product page line. New column `shop_orders.stock_taken` is added by itself at start.
- Validation: API and browser tests on a local PostgreSQL database with a stand-in for Cashfree. Not tested with a real courier or a real payment.
- Deployment: live on knite.in since 28 December 2026, evening. 12 files; `server.js` and `admin.html` were merged with the live versions, so Smart TDS and Nearest Technicians in `master` are still not released. Undo on the server: `sudo bash /home/sanchit.agrawal/knite-backups/cod-20261228/rollback.sh` (the new column can stay).
- Known: nobody is told about a new order. The WhatsApp number was removed from Meta and the site has no email, so check Admin > Shop Orders.

### 28 December 2026 — No "Install app" message, and free installation only for Edge and Edge Max

- `site.webmanifest` now has `"display": "browser"`, so Chrome no longer offers "Install app" to shoppers. Don't set it back to `standalone`.
- Installation is free only with Edge and Edge Max; other models cost ₹500–700 by area. Never write "free installation" without naming these two. (Replaced on 2 January 2027: free with every purifier ordered from us, see the last entry. Before that also Aqua Flux, see below.) Corrected: the web app file, the "order delivered" WhatsApp text and the sample products in `shop_seed.sql`.
- Deployment: live on knite.in since 28 December 2026, evening (2 files). Undo on the server: `sudo bash /home/sanchit.agrawal/knite-backups/install-20261228/rollback.sh`.

### 28 December 2026 — Copy buttons and Shadowfax booking in Shop Orders

- The order details open in a window with Copy buttons instead of a browser alert. Shadowfax can be booked from the same window. Checked with the real API: token, tracking, linking and label. Price and booking are only tested against a stand-in so far.
- (`infra/shadowfax-token.sh`) The production token is entered on the server with `sudo bash /home/sanchit.agrawal/knite-tools/shadowfax-token.sh`. It asks for the token (hidden), checks it without booking anything, saves it in `.env` and restarts the site.
- Deployment: live on knite.in since 28 December 2026, night (4 files). Undo on the server: `sudo bash /home/sanchit.agrawal/knite-backups/shadowfax-20261228/rollback.sh`. A fix the same night (2 files, linking and cancelled parcels) has its own undo in `shadowfax2-20261228`; run that one first.

## Coupons (Admin > Coupons)
- `shop_coupons` holds the codes; `backend/src/controllers/couponController.js` has every rule. The discount is taken off each order line before GST, so `total_amount`, the invoice and the cash amount already include it. Never subtract `discount_amount` again.
- The server works the coupon out again when the order is placed, and checks it before an unpaid order is paid or changed to cash.
- Codes that start with TEST work only in test mode. TEST orders don't count towards limits.
- `frontend/coupon.js` is the one coupon box used by both the cart and the checkout.

### 30 December 2026 — The live site runs in normal mode, not developer mode

- The container's `npm run dev` started nodemon, so every file copied to the server restarted the site for a few seconds, and a crash left it down until someone changed a file. `npm run dev` and `npm start` now both run `node server.js`. For local work with automatic restarts use `npm run dev:watch`.
- **After changing backend files on the server, run `sudo docker restart knite-backend`.** They no longer load by themselves. Front-end files need no restart.
- If the site crashes, Docker starts it again (`restart: unless-stopped`).
- WhatsApp links are back on across the site: `WHATSAPP` in `frontend/nav.js`. Automatic WhatsApp messages are still not possible.

### 30 December 2026 — Shadowfax webhook, and the brand name KNITE in Shadowfax 360

- Parcel news now reaches the site when it happens (`webhook` and `news` in `courierController.js`). The check every 20 minutes stays as a safety net.
- The brand name in Shadowfax 360 is KNITE instead of Axios Enterprise LLP. Shadowfax uses it in messages to customers. It can be changed only one more time.
- Validation: real server, temporary PostgreSQL database, stand-in for Shadowfax: forged, repeated, unknown and broken messages.
- Deployment: live on knite.in since 30 December 2026 (2 backend files), checked with the real parcel of KN-26-00004. Registered in Shadowfax 360 for FWD Marketplace and FWD Warehouse, because their documentation does not say which of the two our bookings are. No message from Shadowfax itself has been seen yet: look for `[COURIER] news` in `docker logs knite-backend`.
- Undo on the server: `sudo bash /home/sanchit.agrawal/knite-backups/sfxhook-20261230/rollback.sh`.

### 30 December 2026 — Courier status in the Shop Orders list

- New column "Courier status" with what Shadowfax says about the parcel, the expected day and when it was last checked. Failed deliveries and returning parcels are red. The wording is in `SFX_WORDS` and the red ones in `SFX_BAD` in `admin.html`; the order window uses the same words.
- The list refreshes by itself every minute while it is on screen, except while an order window or a status menu is in use.
- `item_manifested` (in transit between hubs) now also counts as on the way, so it makes an order Shipped.
- Tracking numbers of other couriers show "No live status".
- Validation: browser test on a temporary database with nine kinds of orders. Deployment: live on knite.in since 30 December 2026 (3 files), read correctly with the real orders.
- Undo on the server, before the undo of the Shadowfax webhook: `sudo bash /home/sanchit.agrawal/knite-backups/couriercol-20261230/rollback.sh`.

### 30 December 2026 — Comments on Website Leads

- Admin > Website Leads has a Comments column. The last comment shows in the list; the button under it opens all of them and a box for a new one. Each comment keeps who wrote it and when. Only its writer can change or delete it.
- Code: `websiteLeadCommentsController.js` (table `website_lead_comments`, created when the server starts) and the `wc…` functions in `admin.html`. Comments are deleted together with their lead, so those on call-back requests go after 180 days.
- Validation: browser test with two admin users on a temporary database, computer and phone width.
- Deployment: live on knite.in since 30 December 2026 (3 files). Undo on the server: `sudo bash /home/sanchit.agrawal/knite-backups/leadcomments-20261230/rollback.sh` (comments already written stay in the database).

### 30 December 2026 — Comments on Unfinished Checkouts too

- Admin > Unfinished Checkouts has the same Comments column as Website Leads. Both use `leadCommentsController.js` (it replaces `websiteLeadCommentsController.js`) and the `wc…` functions in `admin.html`. The table is `checkout_lead_comments`, created when the server starts. Comments go with their row after 180 days.
- Someone marked Called leaves the "To call" list; their comments are under "Everyone, also called and ordered".
- On both pages, a status that would take the row off the list is refused while a comment is half written, so the text is not lost.
- Validation: browser tests of both pages with two admin users on a temporary database, computer and phone width.
- Deployment: live on knite.in since 30 December 2026 (4 files, one removed). Undo on the server, before the undo of the Website Leads comments: `sudo bash /home/sanchit.agrawal/knite-backups/checkoutcomments-20261230/rollback.sh` (comments already written stay in the database).

### 30 December 2026 — Meta is told about orders

- Checked in Events Manager: the Pixel works (2 to 29 December: 2,600 page views, 1,800 product views, 74 checkouts, 25 add to cart) and is shared with the ad account. But ads boosted in Instagram are not linked to it and can't be edited in Ads Manager, so Meta credits them with nothing. Ads that should be linked must be created in Ads Manager, with "KNITE website" chosen under Tracking. "Auto-tracking" was switched on for the ad account.
- No order had ever been reported: only paid orders were, and `META_CAPI_TOKEN` is not set.
- Now a cash on delivery order is reported when it is placed (not again when it is delivered), an online order when it is paid. The browser reports a cash order too (`kn:ordered`, `tags.js`), so it works without the token; both use the order number as id and Meta counts it once. Orders that are cancelled later stay counted at Meta.
- Online payments need the token: `infra/meta-token.sh` asks for it (hidden), checks it and restarts the site.
- `/privacy` says orders "placed" instead of "paid".
- Validation: browser and API tests on a temporary database with stand-ins for Meta and Cashfree.
- Deployment: live on knite.in since 30 December 2026 (5 files). The Conversions API token was set on 30 December 2026; to replace it: `sudo bash /home/sanchit.agrawal/knite-tools/meta-token.sh`. Undo on the server: `sudo bash /home/sanchit.agrawal/knite-backups/metaorders-20261230/rollback.sh`.

### 30 December 2026 — Emails to the owner about orders and requests

- Until now nobody was told about a new order, a payment, a change to cash on delivery, a call-back request or a contact form message: the first four only went out by WhatsApp, which Meta refuses, and the last had no alert.
- `services/ownerAlert.js` sends all five by email, and still tries WhatsApp. It never delays or fails an order. If the mail server is down it tries again for about two and a half hours; a restart in that time loses the email, the order itself is always in admin.
- Off until `MAIL_USER` and `MAIL_PASS` (a Gmail app password) are in the server's `.env`: `infra/email-alerts.sh` asks for them (hidden), sends a test email, saves them and restarts the site. `ALERT_EMAIL` can hold several addresses, comma separated.
- The order alert now links to `#shop-orders`; `#orders` does not exist.
- Validation: API tests on a temporary database with a stand-in mail server, also with the server down, a wrong password and unsafe text in the contact form. Not tested with Gmail yet.
- Deployment: live on knite.in since 30 December 2026 (5 files, one new). The sender is axios.enterprise26@gmail.com; its app password was set and tested on 30 December 2026; to replace it: `sudo bash /home/sanchit.agrawal/knite-tools/email-alerts.sh`. Undo on the server: `sudo bash /home/sanchit.agrawal/knite-backups/mailalerts-20261230/rollback.sh`.

### 30 December 2026 — Restarts no longer show errors to visitors

- Every `docker restart knite-backend` gave visitors "502" for about 10 seconds. Now Caddy (`infra/Caddyfile`) holds their requests until the site is back, so they only wait. If it stays down for 30 seconds they see a short page with the phone number that reloads by itself.
- How: Caddy asks `/robots.txt` with the header `X-Front-Check` twice a second. On `docker restart` the backend first answers 503 to that check for 1.2 s, then finishes open requests and stops (`SIGTERM` in `server.js`). `npm start` uses `exec` so that node gets the signal.
- Caddy can't resend a request that has a body after a failed try, so don't rely on retries alone and don't add `request_buffers`: orders then fail or arrive without their content.
- After a change to the Caddyfile: `sudo docker exec knite-caddy caddy reload --config /etc/caddy/Caddyfile` (no downtime). Write into the file (`cat new > Caddyfile`); replacing the file breaks the link into the container.
- Validation: on a local copy with the same kind of Caddy, six restarts under constant traffic without an error (before: about half of all requests failed). After a crash, only requests with a body sent in the first half second fail. The previous `server.js` also works behind the new Caddyfile.
- Deployment: live on knite.in since 30 December 2026 (3 files, Caddy 2.11.7). Two restarts on the server with visits going on: no errors, 6 s and 4 s. Undo on the server: `sudo bash /home/sanchit.agrawal/knite-backups/restarts-20261230/rollback.sh`.

### 30 December 2026 — Emails about installation requests and support tickets

- A new installation request or support ticket, from the website or the voice agent, also goes to the owner by email: `alertNew()` in `supportController.js`, with the same `services/ownerAlert.js`. It shows who it is assigned to.
- Changes of status and fee payments send no email.
- Validation: API tests on a temporary database with a stand-in mail server.
- Deployment: live on knite.in since 30 December 2026 (3 files). Undo on the server: `sudo bash /home/sanchit.agrawal/knite-backups/supportalerts-20261230/rollback.sh`.

### 30 December 2026 — Google tells us when knite.in is down

- Google Cloud > Monitoring > Uptime checks: "knite.in website" opens `https://knite.in/api/health` (website and database) every 5 minutes from several continents. The alert policy "knite.in is down" emails axios.enterprise26@gmail.com when it fails for 5 minutes, and again when it works.
- It lives only in the Google Cloud project, not in this repository. Don't remove or rename `/api/health`.
- The email itself has not been seen yet: that needs a real outage.

### 2 January 2027 — Send to technician (RO in 24 Hours)

- Booking requests and confirmed customers have "Send to technician": it opens WhatsApp with the name, number, address, map link, price to collect and the customer's own note. The admin presses send there. We record that WhatsApp was opened, not that the message went.
- The technician of each region is in `fast_technicians`, set with the Technician button. Without a number, WhatsApp asks for the chat, which is the way to send to a group.
- What our team typed in "What they asked" is never sent to the technician, only `fast_leads.note` from the form.
- Undo on the server: `sudo bash /home/sanchit.agrawal/knite-backups/sendtech-20270102/rollback.sh`.

### 2 January 2027 — Booking form for Mumbai (/mumbai)

- knite.in/mumbai takes booking requests for the 24-hour offer: name, mobile, address, pincode, note. They are saved in `fast_leads` (`source = 'form'`, `booked_at`) and show in Admin > RO in 24 Hours with a "Booking request" badge. No order is made and no stock is taken: we call to confirm.
- A number that is already open in the list keeps its one entry, and the form is added to it. After "Confirmed", the form no longer changes the address.
- 24 hours is promised only for the pincodes in `backend/src/data/fastPins.js`, the same as the ad. Others can send the form, and admin shows "Not in the 24-hour area".
- The page is `noindex` and is not linked from the site: share the link ("Copy form link" in admin). Test with `?test=1` or a name that starts with TEST.
- Undo on the server: `sudo bash /home/sanchit.agrawal/knite-backups/mumbaiform-20270102/rollback.sh`.

### 2 January 2027 — Shop Orders: a technician for every delivered order

- A delivered order has "Find technician" in the list (also inside View): the nearby technicians, and "Send details" on each one. One press saves the technician and opens WhatsApp with the customer's details, a map link and the TDS link. "Tell the customer" opens WhatsApp with the technician's name and number. A person presses Send in WhatsApp.
- The job is a normal installation request (`orderTechController.js`): the one the customer booked after ordering, otherwise a new one with `source` "shop order". `order_ref` holds the order number, and there is one per order. It shows up in Installations, Messages and the technician's job count.
- The charge: free as in `installFree` (Edge, Edge Max, Aqua Flux), already paid online, or ₹600 filled in and editable. `assignTech` in `supportController.js` is shared with Installations.
- Validation: API and browser tests on a temporary database, with stand-ins for Google and WhatsApp.
- Undo on the server: `sudo bash /home/sanchit.agrawal/knite-backups/ordertech-20270102/rollback.sh`.

### 2 January 2027 — /mumbai says the same as the ad

- The points on `/mumbai` match the greeting of the Mumbai WhatsApp ad (owner's words): 12 litre food grade tank, 1-year warranty on electricals, 30 days free service. Change both together. The product page still says 10 days free service.
- "Questions" on the page: all filters next year ₹1,699 and AMC after the first year ₹2,899. These prices are typed in `mumbai.html`, not read from the shop.
- Filter life (owner's words): about 1 year, sooner where the water is very bad. Changed on the product pages and /faq. Some blog posts still give 6–8 months for pre-filters and 18–24 for the membrane.
- We don't call to confirm a booking. The page says the technician calls before coming.
- Undo on the server: `sudo bash /home/sanchit.agrawal/knite-backups/mumbaipage-20270102/rollback.sh`.

### 2 January 2027 — RO in 24 Hours (admin page)

- Admin > RO in 24 Hours lists the customers who wrote on WhatsApp after the 24-hour ad: number, address, what they asked, comments, status, owner. Table `fast_leads`, code `fastLeadsController.js`. Region is Mumbai only for now: a new one goes in `REGIONS` there, in `FL_REGIONS` and in the filter in `admin.html`.
- Admins add the customers ("Add customer"). The WhatsApp number runs in the WhatsApp Business app and is not connected to the site, so nothing arrives by itself.
- A new customer belongs to nobody: both owners get the email, and one takes it with "Assign to me" (the second one is told who has it). "Confirmed" starts the 24 hours and shows "Install by".
- Customers' details are entered in the admin, never in this public repository.
- Undo on the server: `sudo bash /home/sanchit.agrawal/knite-backups/fastleads-20270102/rollback.sh`. The table stays.

### 2 January 2027 — Aqua Flux is rated up to 3000 TDS

- Changed from 2000 on the owner's word, to match the Mumbai ad: product text and `specs.max_input_tds`, the model line, FAQ, /find, five blog posts and the limit used for technicians' readings (`limitFor`). /find still suggests Core or Flux first for water above 2000 TDS.
- The 80 GPD service kit still says up to 2000 TDS, and so did the Amazon listing on this day.
- Undo on the server: `sudo bash /home/sanchit.agrawal/knite-backups/tds3000-20270102/rollback.sh`.

### 2 January 2027 — Free installation with Aqua Flux

- Aqua Flux ordered from us (knite.in, phone, WhatsApp) has free installation. Service visits stay chargeable. Bought on Amazon or Flipkart it is not free, as their pages say: change `installFree` in `supportController.js` and `installIsFree` in `support.html` together if that changes.
- The switch is `products.specs.installation = 'Free'`. Free service visits, filters and labour are a separate promise, for Edge and Edge Max only (`freeService` in `seoPages.js`).
- The booking form on /support asked ₹600 for every model, Edge included. A free booking now has payment method and status `free`, amount 0 and no payment link. "Where did you buy it?" is required.
- Aqua Flux costs ₹4,999 since the same day (changed in the admin panel).
- Undo on the server: `sudo bash /home/sanchit.agrawal/knite-backups/freeinstall-20270102/rollback.sh`.

### 2 January 2027 — The weight is asked for every Shadowfax parcel

- Replaces the fixed 8 kg below. Admin > Shop Orders > View > Courier has an empty weight box; the price appears for the typed weight, and "Book Shadowfax" needs it. `WEIGHT_KG` is gone.
- Validation: on a temporary database with a stand-in for Shadowfax, on computer and mobile. Undo on the server: `sudo bash /home/sanchit.agrawal/knite-backups/weight-20270102/rollback.sh`.

### 1 January 2027 — Shadowfax parcels are booked as 8 kg

- Bookings from Admin > Shop Orders now tell Shadowfax 8 kg (before: no weight), and the price shown next to the button is for 8 kg (before: 1 kg). To change it, edit `WEIGHT_KG` in `shadowfaxService.js`.
- Parcels booked before this, or by hand on the Shadowfax website, keep their own weight.
- Validation: quote and booking on a temporary database with a stand-in for Shadowfax. Undo on the server: `sudo bash /home/anmolkumar33/kn/backup-weight-20270101/rollback.sh`.

### 1 January 2027 — Checkout: cash on delivery first, fewer boxes, and the reason an order fails

- Cash on delivery is the first choice and is selected. Email and the second mobile number open with "Add an email or another mobile number". A saved coupon is checked again for cash on delivery when the page opens.
- New visit event `order_problem` (insightsController.js) with a reason: `box` (and which one), `connection`, `server`, `refused`, `coupon`, `stock`, `limit` or `payment_page`. It is sent at once, without waiting for the next batch. No typed text is stored.
- `place_order` now counts only after the address is complete. Before, it also counted people with an empty or wrong box.
- Admin: "Why orders did not go through" in Website Clicks, and the reason in Unfinished Checkouts ("Got as far as").
- Validation: browser tests on a phone and a computer size with a temporary database, and a coupon with cash on delivery. A real online payment has not been tested.
- Undo on the server: `sudo bash /home/sanchit.agrawal/knite-backups/checkout-20270101/rollback.sh`.

### 1 January 2027 — Buyers get an email about their order

- `services/orderEmail.js` emails the buyer when they gave an email address: a cash on delivery order when it is placed (also when an unpaid online order is changed to cash), an online order when the payment has arrived. An unpaid online order gets no email.
- Same mailbox as the owner's alerts (`MAIL_USER`, `MAIL_PASS`); replies go to support@knite.in. It never delays or fails an order, and tries again for about two and a half hours if the mail server is down. A Gmail mailbox can send about 500 emails a day.
- Links in the name and address are taken out, because anyone can type somebody else's email at checkout. TEST orders get the email too, with "TEST:" in the subject.
- Checkout: "We'll email you your order details." under the email box.
- Validation: real server with a temporary database and a stand-in mail server.
- Undo on the server: `sudo bash /home/sanchit.agrawal/knite-backups/ordermail-20270101/rollback.sh`.

### 1 January 2027 — Every lead and ticket has an owner, and the owner gets the emails

- Website leads, unfinished checkouts, installations and support tickets go to Anmol and Sanchit one by one: one shared turn for all four lists (`services/owners.js`, sequence `owner_rr_seq`). An unfinished checkout gets its owner 10 minutes after the customer stops, checked once a minute, because most people finish by themselves.
- Admin > Website Leads and Unfinished Checkouts have an Owner box and an owner filter, like Installations and Support Tickets.
- Emails about these four go to the alerts mailbox and to the owner, not to the other owner: when one comes in, and for every change after that (status, owner, note, comment, technician, charge, payment, water reading, WhatsApp messages marked as sent, deletion), also what the customer or technician does (pays, adds an invoice, comes back to checkout, orders). When the owner changes, both get the email. Saving without a change sends nothing. Order alerts are as before.
- `owners.track` runs before all admin routes: it compares the row before and after. A new admin action on these rows is covered by itself when it changes a column listed in `SHOW`.
- The owners' addresses are in the server's `.env`, not in the code, because this repository is public: `OWNER_EMAILS=Anmol:<address>,Sanchit:<address>`. Restart the site after changing it.
- Leads from before this change were shared out once, without emails.
- Validation: API and browser tests on a temporary database with a stand-in mail server.
- Undo on the server: `sudo bash /home/sanchit.agrawal/knite-backups/owners-20270101/rollback.sh`.

### 1 January 2027 — Orders have an owner too

- Website orders take part in the same turn (`shop_orders.owner`, given by `ownOrder` in `services/owners.js` right after the order is saved). A customer who already has an owner from an unfinished checkout or another order in the last 7 days stays with that owner. Leads, installations and tickets of the same customer still simply go to the next in turn.
- All order emails (new order, payment, change to cash on delivery) now go to the alerts mailbox and the owner only, and so does every change: status, owner, tracking, courier booking and courier news (`watch`, also from the 20-minute check and the Shadowfax webhook), payment failed, refund, invoice sent.
- When an unfinished checkout becomes an order with the same owner, only the order email is sent.
- In all five lists the owner filter starts on the person who is signed in (`owner` in `/api/admin/me`: the login name `anmol` or `sanchit`; `admin` sees all). "All owners" shows the rest; opening admin again goes back to one's own. The Overview tiles keep counting everybody's and say how many are yours.
- Fixed: the owner change above broke the totals table on Overview (`/api/admin/metrics` answered 500).
- Admin > Shop Orders: Owner box and owner filter. Customers never see the owner. Older orders were shared out once, without emails.
- Validation: API and browser tests on a temporary database with stand-ins for the mail server, Cashfree and Shadowfax.
- Undo on the server, before the undo of the change above: `sudo bash /home/sanchit.agrawal/knite-backups/orderowners-20270101/rollback.sh`.

### 2 January 2027 — Nearest technician inside the order window

- Admin > Shop Orders > View shows how far the nearest technician is from the delivery address: distance, name and number, how many are within 15 km, and how many approved partners cover the area. "Show list" opens the closest eight, approved partners, and everyone within 40 km who has done a KNITE job. "See all" opens the same place in Nearest Technicians.
- "Expand coverage" is there too, and stands out when nobody is within 15 km. It is the same search as in Nearest Technicians (`expandCoverage('order')`), so a place searched in one is not searched again in the other. It runs only when pressed, because Google charges for it.
- Only `frontend/admin.html` changed (`soPlace`, `soNearLoad`, `soNearList`, `soNearAll`); it uses the existing `/api/admin/locate` and `/api/admin/nearest-leads`.
- The typed address counts only when Google finds it at the customer's pincode (same pincode, or within 10 km of its middle); otherwise the middle of the pincode is used, and the list says so. Distances are in a straight line.
- Validation: 92 browser checks on a temporary database with made-up technicians and a stand-in for Google, at computer and phone width.
### 1 January 2027 — Pages in every admin list

- One pager in `admin.html` (`pgDraw`) works by itself on every table and on the Team Board columns: 25, 50 or 100 rows a page (remembered per browser), 10 in the Website Clicks reports, 15 cards per board column. A new table gets it without extra code. It only hides rows; the browser still loads the whole list. Left out: the totals on Overview, and Invite Technicians, which already had pages from the server.
- The page stays after Refresh or a status change and goes back to 1 after a filter. Open comments stay with their lead (`wc-row`).
- Lists used to stop without saying so (200 installations or tickets, 300 checkouts, 100 jobs and ledger entries, 500 for the rest, 12 to 20 in the reports). They now load up to 2,000. Near that, move the pages to the server.
- Nearest Technicians: "Show more" is now "Look for more, further away" and only appears when there can be more.
- Validation: browser tests on a phone and a computer size with a few hundred rows per list.
- Undo on the server: `sudo bash /home/sanchit.agrawal/knite-backups/pages-20270101/rollback.sh`.

### 2 January 2027 — An order's delivery details can be changed

- Shop Orders > View > "Edit delivery details": name, mobile numbers, house and street, area, pincode, city and state (`PATCH /api/admin/shop/orders/:id/delivery`). For customers who send a new address after ordering.
- Not possible once a courier is booked, a tracking number is saved, or the order is shipped, delivered, cancelled or refunded: the parcel would still go to the old address. Cancel the booking first.
- The customer is not told. The owner and the alerts mailbox get an email with the old and the new details. An invoice that already exists is not changed.

### 2 January 2027 — Free installation with every purifier

- Every purifier ordered from us (knite.in, phone, WhatsApp) has free installation: `products.specs.installation = 'Free'` on all 12. Service visits stay chargeable except for Edge and Edge Max.
- Bought on Amazon or Flipkart, only Edge and Edge Max are free; the others stay ₹600 in the booking form, as the pages there say it is chargeable. `installFree` in `supportController.js` and `installIsFree` in `support.html` decide this the same way: change them together.
- Product pictures: the "Need installation support?" picture said Rs. 500-700. Ours now say Free and have a QR code that works (it opens /support?flow=install): `https://knite.in/products/install/free-installation.webp` (Core, Flux, Prime, Shield) and `free-installation-aqua-flux.webp`. Amazon's own pictures were not changed. The site needs full links (`imagesOf` in `seoPages.js` skips others). If product pictures are ever copied from Amazon again, keep these two.
- The "Free installation" filter on /shop was removed, because every purifier now has it.
- Undo on the server: `sudo bash /home/sanchit.agrawal/knite-backups/freeall-20270102/rollback.sh`.
