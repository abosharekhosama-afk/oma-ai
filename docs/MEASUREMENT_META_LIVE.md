# Measurement centre and Meta live preparation

Phase 1 of the media-buyer strengthening plan. Built locally; no real account
connected, no spend, no secret in chat.

## What exists

- Unified events: view_product, add_to_cart, begin_checkout, purchase, lead,
  whatsapp, booking, call, mapped to Meta ViewContent, AddToCart,
  InitiateCheckout, Purchase, Lead, Contact, Schedule, Contact.
- Browser Pixel and server Conversions API deduplicate on the same
  event_name + event_id; one stored event carries pixel/capi seen flags.
- Real CAPI sending is gated: OMA_META_CAPI_LIVE=1, enabled brand config,
  dataset id, and a token (encrypted per brand with
  SOCIAL_TOKEN_ENCRYPTION_KEY, or META_CAPI_ACCESS_TOKEN env). Otherwise the
  send is a labelled simulation and no HTTP leaves OMA. Test events also need
  a test_event_code. Demo events never send.
- UTM builder and tracked links /r/:slug with click counting; only
  pre-registered http(s) destinations resolve.
- Spend-versus-conversion summary with the platform-vs-OMA attribution gap
  shown, coverage status, and tracking-break alerts. Demo data is labelled.
- Existing Meta social/ads connection, ads.manage permission, approval, and
  create-PAUSED-then-explicit-start gates are unchanged.

## Owner inputs for live proof

1. First brand, Meta Business account, Page/Instagram, ad account, payment
   method, and app review for ads_management (plus business verification when
   managing client accounts).
2. Dataset/Pixel id and CAPI token entered in OMA settings or Render env,
   never chat; test_event_code from Events Manager.
3. Client website access to install the Pixel snippet and server events with
   shared event_id values.
4. A small test budget and acceptable CPA/ROAS limits, approved explicitly
   before any campaign starts. Campaigns are created PAUSED first.

## Live check plan (problem points only)

After merge and Render API+worker redeploy: save dataset config, send a test
event and see it in Meta Test Events, fire browser+server twins and confirm
one deduplicated event, create a tracked link and click it, then compare
spend, platform conversions, OMA conversions, and the attribution gap.
