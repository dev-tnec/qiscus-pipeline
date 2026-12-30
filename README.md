# Qiscus Pipeline Management Dashboard

Pipeline management dashboard for Qiscus Omnichannel conversations, stored in Neon Postgres and updated by Qiscus API sync and signed webhooks.

## Run

1. Install dependencies in `qiscus/pipeline`:

```bash
npm install
```

2. Check `qiscus/pipeline/.env`. It holds `DATABASE_URL` and server settings. Qiscus credentials are read from `qiscus/.env` (`Qiscus-App-Id`, `Qiscus-Secret-Key`, `Qiscus Secret Key`, `API token`).

3. Start the server:

```bash
npm start
```

4. Open `http://localhost:4317`.

The server creates its tables on first start, runs an initial Qiscus sync in the background, then polls unresolved rooms every 60 seconds and resolved rooms every 5 minutes. A failed poll backs off to 3 minutes, so Qiscus rate limits do not turn into a retry loop. The dashboard uses Server-Sent Events from `/api/events`, so webhook and sync changes appear without a reload. All conversations come from the live Qiscus API and signed webhooks.

## Views And Card Moves

The dashboard has three views in the top switcher and the left navigation. Kanban board shows four stage columns (Untagged, Baru, Konsultasi, Closing) with draggable cards and a stage menu on every card. Clicking a card opens its detail dialog. Database view lists conversations in a paged table, and clicking a row opens detail. Calendar view groups conversations by last activity date in Asia/Jakarta, with month navigation and up to two room chips per day.

Dragging a card to another column, or changing its stage menu, saves a manual stage override in `conversations.manual_stage`. Later Qiscus sync and webhook updates keep that override until the room's Qiscus tags change, at which point the stage follows the tags again. Filters for search, category, lead type, lead temperature, branch, other tag, and channel apply to all three views. Every tag filter matches tag names case-insensitively.

## Realtime Webhooks

Qiscus needs a public HTTPS URL. When the server is reachable at `https://your-domain.example`, register `https://your-domain.example/api/qiscus/webhook` for the Qiscus events you need.

For the room tag webhook:

```bash
curl --location --request POST 'https://omnichannel.qiscus.com/api/v2/admin/webhook_config' \
  --header 'Qiscus-App-Id: YOUR_APP_ID' \
  --header 'Qiscus-Secret-Key: YOUR_SECRET_KEY' \
  --header 'Content-Type: application/json' \
  --data-raw '{
    "type": "ROOM_TAG_WEBHOOK",
    "url": "https://your-domain.example/api/qiscus/webhook",
    "is_active": true
  }'
```

In the Qiscus dashboard, set the Bot Webhook, New Session Webhook, and Mark as Resolved Webhook to the same URL. Every webhook request is verified with the `Qiscus-Signature-Key` header using HMAC-SHA256 and the Qiscus Secret Key. Set `QISCUS_WEBHOOK_ALLOW_UNSIGNED=true` only for local testing.

The poller works without webhooks, so the local dashboard still receives new and updated rooms every minute. Webhooks make new customer messages, tag changes, and resolutions appear immediately.

## Dedupe

Every conversation uses Qiscus `room_id` as the primary key. Sync upserts by `room_id`, so the same room never creates a second row. Webhook events are deduplicated in `webhook_events.event_key`. Messages are deduplicated by `(room_id, message_key)`, where `message_key` is the Qiscus message `id_str`, `id`, or `unique_temp_id`.

## Pipeline Stages

Stages come from Qiscus room tags, matched case-insensitively from the combined `tags` array.

| Stage | Rule |
| --- | --- |
| Untagged | Room has no tag exactly equal to Baru, Konsultasi, or Closing |
| Closing | Room has a tag exactly equal to Closing |
| Konsultasi | Room has a tag exactly equal to Konsultasi and no Closing tag |
| Baru | Room has a tag exactly equal to Baru and no Closing or Konsultasi tag |

The Untagged column sits before Baru and holds every room without an exact stage tag. Rooms with other tags such as Hot or Pare stay in Untagged until a stage tag is added.

Category is derived from notes and message text: Enrollment for DP, closing, or registration notes; Program Inquiry for program, level, price, or schedule keywords; Support for complaint or refund keywords; General otherwise.

## Tags And Notes

The dashboard keeps two sources side by side. `qiscus_tags` come from `GET /api/v2/room_tags/{room_id}`, `GET /api/v2/tags` with per-tag room lists, and signed webhooks. `notes` come from the Qiscus detail endpoint. `dashboard_tags` and `dashboard_notes` are edited in the conversation detail dialog and saved through the meta endpoint. The combined `tags` array is the union of both tag sources, so cards, the database view, and every tag filter show both.

Tag filters read the same `tags` array. Tipe Leads matches B2B or B2C, Leads matches Hot, Warm, or Cold, Branch matches Pare, Medan, Jogja, or Online, and Other Tag lists Program Lain, Anomali, and any other tag that is not part of the stage or the fixed filter groups.

The list sync fills room rows. A tag map sync reads `GET /api/v2/tags` and the room list for each tag, refreshes assigned tags every 5 minutes, and preserves older tags that are no longer in the tag list. A per-room tag backfill fills legacy tags on rooms that were never synced. Opening a conversation returns the cached row immediately and refreshes that room from Qiscus in the background when the detail is older than 30 seconds. Native dashboard tags and notes survive Qiscus sync, and Qiscus tag removal leaves dashboard tags untouched.

## Tests

`scripts/test-webhook.js` sends signed webhook payloads to a running local server and checks signature rejection, duplicate suppression, message dedupe, tag add and remove, combined Qiscus and dashboard tags, dashboard notes, SSE broadcast, stage derivation, manual stage moves, the database list endpoint, and the calendar endpoint:

```bash
node scripts/test-webhook.js
```

## Endpoints

| Endpoint | Purpose |
| --- | --- |
| `GET /api/dashboard` | Pipeline counts, Kanban cards, categories, tags, channels, sync state |
| `GET /api/overview` | KPI summary, agent workload and reply lag, stage distribution, channel mix |
| `GET /api/leads` | Paged unique leads with stage tags, channels, and recent activity |
| `GET /api/conversations` | Paged conversation list for database view |
| `GET /api/calendar` | Month summary and day items for calendar view |
| `PATCH /api/conversations/:room_id/stage` | Save a manual stage move |
| `GET /api/conversations/:room_id` | Conversation detail and stored messages, with background Qiscus detail refresh |
| `PATCH /api/conversations/:room_id/meta` | Save dashboard tags and dashboard notes |
| `GET /api/events` | Server-Sent Events stream |
| `POST /api/sync` | Start an incremental Qiscus room sync in the background |
| `POST /api/sync?full=1` | Page through every Qiscus room, unresolved then resolved, 100 per page |
| `POST /api/sync/details?limit=N` | Start a background Qiscus detail backfill for rooms missing notes and tags |
| `POST /api/sync/tags?limit=N` | Start a background per-room Qiscus tag backfill |
| `POST /api/sync/tag-map` | Start a background tag map refresh from Qiscus tags and tagged room lists |
| `POST /api/qiscus/webhook` | Signed Qiscus webhook receiver |
| `GET /api/health` | Database and Qiscus configuration check |
