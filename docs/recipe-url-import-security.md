# Recipe URL Import Security

Recipe URL import is an optional network capability. Manual recipe creation and
recipe backup import do not use the network transport and remain available when
URL import is disabled.

## Runtime toggle

Set `RECIPE_URL_IMPORTS_ENABLED=false` in the backend process environment and
restart the backend to disable recipe URL fetching. The default is `true` to
preserve the existing deployment contract. Only `1`, `true`, `yes`, and `on`
(case-insensitive) enable it; an empty, misspelled, or otherwise unrecognized
value fails closed and disables the capability.

When disabled, `POST /chore-api/recipes/import-url` returns `503` with
`Recipe URL imports are disabled.` Manual creation and backup import endpoints
are unaffected.

## Application transport policy

The recipe importer has a dedicated transport with these constraints:

- only `http` and `https` URLs without credentials are accepted;
- literal targets and every DNS answer must pass a fixed public-unicast policy;
  it rejects private, loopback, link-local, unspecified, shared, multicast,
  reserved, and documentation space without relying on version-dependent
  `ipaddress.is_global` behavior;
- IPv6 admission is limited to global-unicast space and conservatively excludes
  scoped, mapped, translation, transition, protocol-assignment,
  documentation, and other special-use ranges;
- DNS runs in a bounded subprocess. It returns at most one more than the
  16-address ceiling so overflow is rejected explicitly instead of being
  silently truncated, and the selected validated numeric address is used
  directly for the socket connection;
- HTTPS still uses the original URL hostname for certificate verification and
  TLS SNI;
- proxy environment variables are not used;
- redirects and non-success responses are rejected;
- compressed response bodies are rejected, and response headers, transfer
  framing, numeric length fields, chunk count, and body bytes are bounded;
- response charset labels are normalized to a small allowlist of bounded
  UTF-8/ASCII/single-byte decoders; unknown labels fall back to UTF-8;
- the single wall-clock deadline covers DNS, connect, TLS, response headers,
  and response body;
- at most four recipe URL fetches can be active in one backend process; new
  requests are rejected immediately while all four slots are busy.

The importer currently accepts HTML containing Recipe JSON-LD. It does not
follow redirects or retry another DNS address. A site that requires redirects,
content compression, authentication, cookies, or browser scripting must be
entered manually or imported from a backup instead.

## Operator egress isolation recommendation

Treat the application checks as one layer, not the network security boundary.
Run the backend in a dedicated container or network namespace with default-deny
egress. Allow DNS only to an operator-controlled resolver and allow recipe HTTP
and HTTPS egress only to public address space. Explicitly deny loopback,
link-local, private, carrier-grade NAT, unique-local, multicast, reserved,
service-network, and cloud metadata ranges at the egress boundary for both IPv4
and IPv6.

If the deployment cannot isolate recipe-fetch egress from internal services,
set `RECIPE_URL_IMPORTS_ENABLED=false` and use manual or backup import. This
repository change intentionally does not alter service units, containers,
firewalls, proxies, or other infrastructure.
