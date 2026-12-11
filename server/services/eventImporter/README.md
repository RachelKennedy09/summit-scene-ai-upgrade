# Event importer maintenance

Run focused offline checks with `npm run test:event-importer` from the repository root. The tests use HTML fixtures and model stubs; they do not import into the live database.

## Deploying these changes

The updated admin client starts a background run with authenticated, admin-only
`POST /api/event-import/runs` (optional `sourceId` for a single-source retry), then
reads `GET /api/event-import/runs/current`. Deploy the backend before releasing
the updated app. Older installed clients retain their synchronous `/run` and
source retry endpoints and can still hit their existing 90-second timeout.

Run status and the completion summary are saved in the `EventImportRun` MongoDB
collection. A shared singleton slot prevents simultaneous background admin runs
across instances; pressing Run while one is active reconnects to it. Status
responses are not cached. The app polls for three minutes, then reports that the
run is still in progress rather than reporting a failed import. Press Run again
to reconnect while it remains active. Source failures are included in the summary.

The worker runs inside the backend process, so deploys, process termination or
free-service suspension can interrupt it. It does not automatically resume after
a restart. A run with no heartbeat for ten minutes is marked interrupted and can
be retried; already saved candidates and rejection history remain. Use an always-on
backend for reliable long runs. This is not an external durable job queue, and
standalone CLI imports should not be run concurrently with admin imports.

Deploy the backend for the importer fixes. The admin review checklist requires the updated client as well; deploy the backend before releasing that client so its bulk rejection endpoint is available. Ensure the `ImportCandidate` model's unique partial `identityKey` index is installed in MongoDB. Existing rows without that field remain valid, including older duplicate records. If production disables Mongoose automatic indexes, create the equivalent index through the normal database migration process:

```javascript
db.importcandidates.createIndex(
  { identityKey: 1 },
  { unique: true, partialFilterExpression: { identityKey: { $type: "string" } } }
)
```

Run the importer again through the admin screen. Rejected records are retained as suppression history, including matching occurrences imported from another source. A matching rejected listing also suppresses pending copies encountered on that run. Do not delete rejected records to clean up the queue: deleting them removes that history. Different dates/showtimes remain separate occurrences; the same rejected source detail URL continues to suppress that source listing if its details change.

Approval and Apply Update acknowledge the current source snapshot and clear review
flags on both the candidate and published event. An unchanged later import keeps
accepted manual corrections and does not reapply missing-detail warnings. The raw
source baseline remains separate, so genuine subsequent source changes can still
be reviewed. Tracking-link changes are normalized, and legacy records can be
matched using their original snapshot and canonical detail URL. Seen-source checks
use the stored source key even when an admin corrected the title or date. These
decision-preservation changes require a backend deployment; the existing admin
client uses the same approval and rejection endpoints.

Use the existing duplicate cleanup action for old pending records. It marks duplicates without deleting published events. Already published duplicate events need an admin review and removal of the unwanted copies; this importer does not delete live events automatically.

The review checklist supports selecting individual unpublished events or all loaded events (up to 100), then rejecting them in one batch. It retains rejection history, excludes published events, and reports selections that changed or disappeared before the request completed. Failed requests keep the client selection available for retry.

Recurring series use a date-independent source identity, matched by source URL,
title, town, venue, and start time. A changed next-occurrence date therefore
updates the existing importer candidate instead of creating another series.
The duplicate matcher also recognizes the same recurring source series even when
its recurrence window changes. The importer never deletes already-published
events automatically; use the duplicate review to clean up older copies safely.
If Apply Update fails, the API returns validation/conflict details and the app
refreshes the review list before offering a retry.

## Extraction and review

Event-page photos are opt-in per source. Set `allowEventImages: true` only when
the photographer or rights holder has authorized republication, or the image
license clearly allows it. The importer then reads the event's structured image
or page social-preview image and displays `Photo: <source name>` over the image.
The default is off; source attribution alone does not grant image-use rights.
Keep any license or permission details in `imagePermissionNote`. Sources without
permission continue to import event facts and link to the original page without
reusing its photo. A source's existing `permittedImageUrl` remains supported.

The admin review screen separates new items, items needing review, past imports,
and possible duplicates. Duplicate cleanup marks candidates instead of deleting
them. Past pending listings can be archived to the `expired` state; this keeps
their source identity and importer history while removing them from the active
approval queue. The older `Date:` cleanup now retains those records as rejected
history as well.

When an admin approves or applies an update, the importer records the accepted
source snapshot separately from the latest fetched snapshot. If the published
event has a field that differs from the last accepted source value, applying a
source update keeps that published value. Newly fetched values remain reviewable
in the candidate and source-change summary. This also protects edits made on the
published event detail screen. Past events remain hidden by the existing public
feed date filtering; archiving past candidates does not hard-delete event or
candidate records.

The importer reads structured JSON-LD graphs, referenced places, postal addresses, ISO timestamps and HTML microdata. It combines overlapping calendar representations and follows same-site detail links for missing venue/time facts. Existing reviewed venue, address and time values survive partial source responses. UTC event timestamps are converted to America/Edmonton; offset timestamps preserve the source's local clock.

Detail requests use the existing robots rules, rate limits, retries and timeouts. `EVENT_IMPORT_MAX_DETAIL_PAGES_PER_SOURCE` defaults to 40 additional detail pages per source per run. A detail failure leaves calendar facts intact. Missing venue/time values are flagged and excluded from bulk approval; they are never invented. Date-only/all-day listings also need manual review when no time is supplied. A capped batch does not mark unprocessed events as missing.

Duplicate checks use occurrence dates, normalized times, titles, towns, venues and canonical URLs, stripping common tracking parameters. Generic titles such as “Live Music” require the same venue. The approval endpoint checks again against published events. The unique occurrence index prevents concurrent insertions of the same source occurrence; fuzzy matches across different sources are review heuristics, not a database uniqueness guarantee.
