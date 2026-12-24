# Sent inbox (persisted)

Author: Graeme Thomas · 2026-08-08

The email tool now keeps a **persisted Sent inbox**: every message it produces
(sent, dry-run, blocked or failed) is written to MongoDB, so you can browse the
full history in any environment and it survives restarts — unlike the original
in-memory outbox, which resets when the app stops.

## How it works

- On every send, the message is recorded in the in-memory outbox **and** written
  through to MongoDB (collection `sent_emails`). The database write is awaited,
  so a read immediately after a send always sees it.
- Writes are best-effort: if the database is momentarily unavailable, sending
  still succeeds — persistence just no-ops for that message and logs a warning.
- If no database is connected at all (e.g. a DB-less dev run), the inbox
  endpoints automatically **fall back to the in-memory outbox**. Each response
  says which it used via a `source` field (`"db"` or `"memory"`).

## Browse it in the browser

Open **http://localhost:3000/api/v1/email/inbox-view**, paste an admin bearer
token, and press Connect. You get a read-only mail client: a searchable,
filterable list on the left (by status, template, or free text over
subject/recipient), and a preview on the right that renders the exact HTML that
was produced, with all the metadata (provider, message id, attachments, errors).

It's disabled in production unless `EMAIL_INBOX_ENABLED=true`.

## Or use the API

All require an admin bearer token, and all appear in Swagger (`/swaggerDocs`).

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/api/v1/email/inbox` | List sent messages (filters: `status`, `template`, `to`, `q`; paging: `page`, `limit`; `includeBody`) |
| GET | `/api/v1/email/inbox/stats` | Totals grouped by status |
| GET | `/api/v1/email/inbox/{id}` | One message including the rendered body |
| GET | `/api/v1/email/inbox/{id}/html` | The rendered HTML alone |
| DELETE | `/api/v1/email/inbox` | Clear the stored inbox |

Example:

```bash
curl "http://localhost:3000/api/v1/email/inbox?status=sent&limit=20" \
  -H "Authorization: Bearer $TOKEN"
```

## Settings

```
EMAIL_INBOX_PERSIST=true          # write sends to MongoDB (default true)
EMAIL_INBOX_ENABLED=true          # serve the browsable page (default: on outside production)
EMAIL_INBOX_RETENTION_DAYS=0      # auto-expire old messages after N days (0 = keep forever)
```

## Retention and the sentAt index

`EMAIL_INBOX_RETENTION_DAYS` controls the one ascending index on `sentAt`,
called `sentAt_1`:

- **A positive number** (for example `30`) makes `sentAt_1` a TTL index.
  MongoDB then deletes messages older than that many days. Part days are
  rounded to whole seconds.
- **`0`, unset or not a number** keeps `sentAt_1` as a normal index, and
  messages are kept forever.

MongoDB stores the TTL in seconds (`days x 86400`):

| Days | `expireAfterSeconds` |
| --- | --- |
| 7 | 604800 |
| 30 | 2592000 |
| 90 | 7776000 |
| 365 | 31536000 |

### New databases

Nothing to do. The app creates the right index when it starts.

### Existing databases

MongoDB will not change an index that already exists. So when you turn retention
on, turn it off, or change the number of days on a database that already has
`sentAt_1`, the app logs a warning at startup like this:

```
[sent-inbox] The sentAt index on sent_emails does not match EMAIL_INBOX_RETENTION_DAYS. ...
```

Until you update the index, the old setting stays in force. Update it with
`mongosh` (or the Atlas shell) connected to the app's database:

**1. Check the current index**

```js
db.sent_emails.getIndexes().filter((i) => i.name === 'sentAt_1')
```

If the result has `expireAfterSeconds`, retention is on with that many seconds.
If not, retention is off.

**2. Turn retention on, or change the number of days**

Set `expireAfterSeconds` to the new number of days x 86400. For 30 days:

```js
db.runCommand({
  collMod: 'sent_emails',
  index: { keyPattern: { sentAt: 1 }, expireAfterSeconds: 2592000 },
})
```

This works on MongoDB 5.1 or newer, whether retention was on or off before.
Then set `EMAIL_INBOX_RETENTION_DAYS` to the same number of days and restart
the app.

**Warning:** as soon as the TTL is set, MongoDB starts deleting every message
older than the limit, within about a minute. This cannot be undone. Export
anything you need to keep first.

**3. Turn retention off**

MongoDB cannot remove a TTL from an index, so drop the index and let the app
rebuild it:

```js
db.sent_emails.dropIndex('sentAt_1')
```

Then set `EMAIL_INBOX_RETENTION_DAYS=0` (or remove it) and restart the app. The
app creates a normal `sentAt_1` index again. Dropping an index does not delete
any messages.

**4. Check it worked**

Run step 1 again, and check that the startup warning is gone. Restarting the
app again with the same setting gives no warning.

## Inbox vs Mailpit — what's the difference?

- **Mailpit** is a fake *receiving* server for development: it shows mail the app
  *tried to send* over SMTP, and only in dev. Great for eyeballing rendering.
- **The Sent inbox** is part of the app itself: it records *every* send through
  *any* provider (Brevo, SMTP, dry-run…), persists it to your database, and is
  available in production. It's a durable audit log of outbound mail, not a dev
  catcher.

This is a **sent** inbox (outbound history). Receiving real incoming email
(replies to an address) is a separate feature and is not included here.

## Tests

- No-database behaviour (fallback + safe no-op persistence) is covered in
  `src/test/emailFlow.cjs` and runs with no database.
- Full persistence (write-through, survives an outbox clear, filtering, stats,
  clear) is covered in `src/test/emailRoutesFlow.cjs`, which runs against
  MongoDB like the other `*Flow.cjs` suites: `docker compose up -d mongo` then
  `npm run test:email:routes`.
- The `sentAt` retention index (TTL on and off, and the update steps above for
  existing databases) is covered in `src/test/sentEmailRetentionIndex.cjs`.
