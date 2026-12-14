# Reading progress HTTP API

Use HTTPS and JSON. Responses use `Cache-Control: no-store`. PUT bodies are limited to 16 KiB. A deployment has exactly one owner. No signup, account management, file transfer or annotation API is provided.

## KOReader compatibility

Send `x-auth-user` with the configured username and `x-auth-key` with the lowercase hex MD5 of the UTF-8 password. Treat the digest as a password. Accepts `Accept: application/vnd.koreader.v1+json`.

| Request | Result |
| --- | --- |
| GET /healthcheck | Public liveness check, HTTP 200, no D1 access |
| GET /users/auth | HTTP 200 on successful login |
| POST /users/create | HTTP 403, accounts are configured through secrets |
| GET /syncs/progress/:document | HTTP 200 with the standard fields and Unix timestamp in seconds, or an empty object if absent |
| PUT /syncs/progress | HTTP 200 with document and timestamp |

Example PUT body using synthetic data

```json
{
  "document": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "progress": "/body/DocFragment[2]/body/p/text().12",
  "percentage": 0.25,
  "device": "Reader",
  "device_id": "reader-one"
}
```

The document identifier is 32 hex digits, normalized to lowercase. Compute KOReader’s partial file MD5 or filename MD5 on the client. Choose the same method on all devices. A digest is a lookup key, not proof of file identity. Progress is an opaque string (up to 4096 UTF-16 units), e.g. EPUB XPointer or PDF page as a string. Percentage is a number in [0,1]. Device fields are nonempty strings up to 128 UTF-16 units. Optional metadata is discarded.

The last committed standard write wins, even on a reread. It clears both extension fields and advances the revision. Never blindly replay writes after connection loss.

## Optional Lokri API v1

This is a reference contract for compatible clients. Existing apps do not automatically gain support. Public `GET /v1/capabilities` returns the protocol, version and features. For other v1 requests send `Authorization: Bearer <SYNC_PASSWORD>` only to a trusted, explicitly configured origin. Do not forward credentials on redirects.

* `GET /v1/progress/:document` returns a standard record plus `revision`, `sha256` and `anchor`. An absent row returns HTTP 404 with revision 0.
* `PUT /v1/progress/:document` accepts the standard body plus required integer `expected_revision`. Use 0 for create-only or the last observed revision for updates. The document field may be omitted but must match the path when supplied. Optional `sha256` is the 64-hex file hash. An optional nonempty `anchor` requires that hash and is an opaque string of at most 4096 UTF-16 units. Supply the full snapshot on every write. Missing optional fields become null. A successful response returns the saved record. HTTP 409 means re-read and resolve the conflict before retrying.
* `GET /v1/changes?since=0&limit=25` returns `items`, `cursor`, and `has_more`. The exclusive cursor is a global revision, not a timestamp. Limit is 1–50. Save the cursor only after processing the page. Repeat with the returned cursor until caught up. Start from zero when changing servers or restoring backups.

The feed contains the latest snapshot per document, not an event history. Revisions increase across all documents. Multiple updates in the same second are distinct. A standard write can always supersede a conditional write. Verify the file hash and anchor format on the client before restoring a precise position. The server does not parse EPUB.

## Errors

400 invalid data, 401 invalid credentials, 403 registration disabled, 404 missing resource, 409 revision conflict, 413 oversized body, 429 repeated failed credentials, 503 unavailable or unconfigured. The failed-auth binding counts rejected attempts per IP per Cloudflare location (20/minute, approximate). Valid requests bypass this counter. Use strong credentials and platform access controls where appropriate.
