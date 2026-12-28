# Guardian Monitor subscription API

All endpoints are read-only and live under `/api/v1/subscriptions`. The generated OpenAPI document describes all six operations, their response schemas and their query parameters.

## Authentication and organisation selection

Send `Authorization: Bearer <token>` with an unexpired Guardian login token. Access requires a current, approved database administrator and an active organisation. An administrator belongs to an organisation through its owner or staff relationship, or through the administrator's approved user-to-organisation link.

Use `?orgId=<24-character ObjectId>` to select an organisation. The API resolves it against the caller's membership. The ID can be omitted when the caller has exactly one active organisation. It is required when the caller has multiple active organisations.

## Endpoints

| Method and path | Query parameters beyond `orgId` | Response |
| --- | --- | --- |
| GET `/api/v1/subscriptions` | `page`, `limit`, `status` (active, pending, cancelled, expired), `billingCycle` (monthly, yearly) | Paginated subscriptions, newest start date first |
| GET `/api/v1/subscriptions/:id` | None | Subscription object |
| GET `/api/v1/subscriptions/invoices` | `page`, `limit`, `status` (draft, pending, paid, overdue, cancelled), `subscriptionId` | Paginated invoices, newest issue date first |
| GET `/api/v1/subscriptions/invoices/:id` | None | Invoice object |
| GET `/api/v1/subscriptions/payments` | `page`, `limit`, `status` (pending, completed, failed, refunded), `invoiceId` | Paginated payments, newest payment date first |
| GET `/api/v1/subscriptions/stats` | None | All-time invoice counts and totals grouped by currency |

List responses use `{ data: [...], pagination: { page, limit, total } }`. Page defaults to 1 and accepts 1 through 1,000. Limit defaults to 20 and accepts 1 through 100. Filters are case-sensitive, single-valued and optional. Omit the status parameter for all statuses. Equal dates sort by descending record ID. Empty results use an empty array and keep the matching total in pagination. Details return the record directly.

| HTTP status | Meaning |
| --- | --- |
| 400 | Invalid JWT under the existing token verifier, invalid ID/query, or missing organisation selection when several are available |
| 401 | Missing or malformed bearer credentials, expired JWT, or unsuitable login claims |
| 403 | The account or organisation is outside the authorised scope |
| 404 | The requested detail is missing or outside the caller's visible records |
| 429 | The existing server rate limiter rejected the request |
| 500 | Authorisation or retrieval failed, including a totals overflow |

Subscription errors use `{ message }`. The existing global rate limiter uses `{ error }`. Billing responses set `Cache-Control: no-store`.

## Response fields

- Subscription fields are `id`, `planName`, `billingCycle`, `amountCents`, `currency`, `status`, `startDate`, `endDate`, and `autoRenew`.
- Invoice fields are `id`, `subscriptionId`, `invoiceNumber`, `description`, `amountCents`, `currency`, `status`, `issueDate`, `dueDate`, and `paidDate`. An absent paid date is returned as null.
- Payment fields are `id`, `invoiceId`, `invoiceNumber`, `description` (from the linked invoice), `amountCents`, `currency`, `status`, `paymentDate`, and `paymentMethod`. Transaction references and internal timestamps are omitted.
- Statistics return `totalInvoices`, `paidInvoices`, `pendingInvoices`, and `byCurrency`. Each currency entry includes those counts plus `currency`, `paidRevenueCents`, `pendingBalanceCents`, `overdueBalanceCents`, and `outstandingBalanceCents`. Empty organisations return zero counts and an empty currency array.

Dates are ISO date-time strings. Monetary values are safe integer cents. Paid revenue is the gross face value of invoices marked paid. Outstanding is the sum of pending and overdue balances after subtracting same-currency completed payments, floored at zero per invoice. Draft and cancelled invoices count toward total invoice records and contribute zero revenue and outstanding balance. Failed, pending and refunded payments do not reduce the balance. Currency conversion and net cash or refund reporting are outside this contract.

## Existing frontend Subscription page

The current `guardian-admin-dashboard` page imports mock-backed functions from `src/services/subscriptionService.js`. Point that service at the plural `/api/v1/subscriptions` path, taking care to account for any `/api` already included in `VITE_API_URL`. Forward the existing bearer token and selected organisation. The frontend was not edited in these steps.

| Frontend field or behavior | API mapping |
| --- | --- |
| Invoice rows and detail | Use the list response's `data` for rows and the invoice detail object for the modal. `id`, `invoiceNumber`, `description`, `status`, `issueDate`, and `dueDate` have the same names. |
| Invoice/payment `amount` | Convert `amountCents / 100` at display time. Format with `Intl.NumberFormat` and the record's `currency` rather than a hard-coded dollar sign. |
| Payment `date` | Map from `paymentDate`. The linked invoice already supplies `invoiceNumber` and `description` in the payment response. |
| Payment badge | Display the API status or map `completed` to the existing paid visual treatment. |
| Transactions and organisation label | Payment rows do not use the mock `transactionId`. Use the existing organisation selection for its display name if required. |
| Pagination and filter | Send `page`, `limit=10`, and a concrete status when filtering. Use `pagination.total` for page counts and remove client-side slicing of the returned page. |
| Summary cards | Read organisation-wide invoice counts from `/stats`. Use `paidRevenueCents` and `pendingBalanceCents` per currency. Show separate amounts for different currencies. |

Invoice downloads and mutation operations in the mock service have no corresponding endpoints in this release.

## Release configuration and billing organisation discovery

GET /api/v1/subscriptions/organizations requires an approved current database
administrator and accepts no query parameters. It returns an object with data
containing only id and name for each active billing organisation. The same
owner, staff or approved direct membership rule is used for the six billing
reads. An approved unlinked administrator receives an empty data array.
The general /orgs/mine route retains its existing contract.

For production, route the dashboard same-origin /api/v1/ through the deployment
proxy, or set VITE_API_BASE_URL to the deployed HTTPS backend with /api/v1/
when building the dashboard. If using separate origins, allow the dashboard
origin in CORS_ALLOWED_ORIGINS. Vite's development proxy is not active in the
production bundle. Swagger uses the current origin by default. Set BASE_URL
when an external reverse proxy or API mount requires a different server URL.
