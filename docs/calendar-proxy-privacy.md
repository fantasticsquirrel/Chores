# Family Calendar edge access-log privacy

This is a review-only Nginx 1.24 logging change. It does not change routing,
rewrites, proxy headers, authentication, response headers, TLS, or error-log
behavior. Do not deploy the example files directly.

## Resulting access-log behavior

Calendar requests and requests carrying a Calendar referrer are written only to
the proposed `family-calendar-privacy.log`. Each line contains exactly a fixed
aggregate route tag, ISO-8601 timestamp, HTTP method, response status, and
response byte count. It contains no request line, URI, query, request ID, IP
address, user agent, request headers, referrer, or application/child data.
The method is bounded to `GET`, `HEAD`, `POST`, `PUT`, `PATCH`, `DELETE`, or
`OPTIONS`; any extension method is recorded as the constant `OTHER` rather than
copying attacker-chosen text.

The fixed route tags are:

- `calendar_api` for `/chore-api/calendar` and descendants;
- `calendar_api_alias` for `/api/calendar` and descendants, including after the
  existing `/api/` prefix-stripping rewrite;
- `calendar_spa` for `/chore/calendar` and descendants;
- `calendar_spa_alias` for `/chore/child/calendar` and descendants; and
- `calendar_referrer` when the request itself is not a Calendar route but its
  absolute HTTP(S) referrer has one of those bounded paths.

The match uses normalized `$uri`, raw `$request_uri`, and `$http_referer` only
for classification. This covers percent-encoded `calendar` path characters,
preserves classification through redirect/rewrite processing, and survives the
SPA's internal redirect to `/chore/index.html`. Exact slash, query, or end
boundaries prevent false positives such as
`/chore/calendar-notes`. Query and referrer values never become log fields.

Ordinary requests in an affected server continue to be written exactly once to
the existing `/var/log/nginx/access.log` in `combined` format. The two `if=`
conditions are complementary. Existing child locations such as
`/chore/assets/` that declare `access_log off` keep that location-level override
and must not receive the server-scope include.

## Narrow review and placement procedure

1. Review [the HTTP-context map example](../ops/nginx/family-calendar-privacy-maps.conf.example).
   If approved, stage its contents once in the `http {}` context. On the stated
   Ubuntu layout, a dedicated `conf.d` file is evaluated before site files and
   is an appropriate place. Do not wrap it in another `http {}` block.
2. Review [the server-context access example](../ops/nginx/family-calendar-privacy-access.conf.example).
   If approved, stage its two directives as a logging-only include in exactly
   these existing server scopes: the named Family/Chore HTTPS server, the
   catchall HTTPS server that serves `/chore-api/` and `/chore/`, and each shared
   HTTP-to-HTTPS redirect server that can receive those paths.
3. Do not place the access include at global `http {}` scope, in unrelated
   virtual hosts, or inside any location. In particular, do not add it to the
   existing `/chore/assets/` location whose `access_log off` is intentional.
4. Before any deployment, the coordinator must select ownership, permissions,
   and rotation/retention for the new aggregate log, then verify that its parent
   directory is already managed. Those operational choices are not staged here.
5. The coordinator should compare each affected server's active access-log
   directives with the stated baseline before using the fragment. If a server
   no longer inherits exactly `/var/log/nginx/access.log combined`, stop and
   adapt the review; otherwise the example could change its ordinary log format
   or destination.

No global logging is disabled. No error logging is disabled or redirected. No
route or security directive is included in either staged example.

## Portable synthetic QA checklist

This remains a review-only, offline test; completing it does not stage or deploy
the examples.

1. As an unprivileged user, create a new private disposable directory. Keep the
   test prefix, configuration, PID, diagnostics, fixtures, logs and Unix socket
   beneath it. Do not use system includes, certificates, TCP ports, upstreams,
   live paths, real requests or credentials.
2. Build a standalone test configuration from the checked-in
   `family-calendar-privacy-maps.conf.example` and
   `family-calendar-privacy-access.conf.example`. Copy their contents exactly,
   except that the two access-log destinations must be private files below the
   disposable directory. Use only synthetic sentinel values and a Unix socket.
3. Perform the local Nginx syntax check against that private prefix and
   configuration. If it passes, start only that unprivileged test instance;
   confirm its PID belongs to the private configuration before stopping it.
   Never point the test at a system configuration, live socket or production
   log.
4. Exercise direct and percent-encoded Calendar API paths, the `/api/` rewrite
   alias, literal and encoded SPA internal redirects, the child SPA alias,
   named and catchall scopes, HTTP redirect classification, a Calendar
   referrer and a nonstandard method. Also exercise an ordinary path, bounded
   false positives such as `/chore/calendar-notes`, query-only matches and the
   static `access_log off` scope.
5. Verify response statuses and that each privacy entry has exactly the fixed
   timestamp, route, method, status and byte-count schema. Calendar cases must
   appear once only in the privacy log; ordinary and false-positive cases must
   appear once only in the ordinary log; the suppressed static case must not
   appear in either. Confirm nonstandard methods become `OTHER` and no
   synthetic URI, query, referrer, request ID, address, header or credential
   sentinel appears in the privacy log.
6. Retain diagnostics only inside the private directory and inspect failures
   there. Error logs are not protected by this access-log format and may expose
   request context, so use synthetic values only; do not disable error logging.
   Stop only the private instance and remove only the disposable directory it
   created.

## Remaining limitation: error-log privacy

This change protects only access logs. Nginx error logs are deliberately left
enabled and unchanged. Depending on error type and configured severity, Nginx
or an upstream may still write an original or normalized URI, query, upstream
address, request context, or other sensitive detail to an error log. The safe
aggregate access format does not redact those messages. Error-log privacy needs
a separate review of levels, upstream behavior, retention, access controls, and
real failure modes; it must not be addressed by globally disabling the error
log. Application logs and upstream logs are also outside this change.
