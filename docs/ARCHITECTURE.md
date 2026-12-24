# Architecture

```
browser ── encrypts, decrypts, derives keys from the passkey (web/, shared/)
   │ HTTPS: ciphertext, wrapped keys, public keys
reverse proxy (TLS)
   │
one process (src/) ── SQLite (/data/db) ── disk (/data/blobs) or S3
   └── SMTP relay: codes and notices      └── identity provider (optional)
```

| Directory | Contents |
| :-- | :-- |
| `shared/` | The file format, and the client logic for sending, opening, registering and trusting keys. Used by the browser, the command line client and the tests, so there is one implementation |
| `web/` | React client. Encryption runs in a worker |
| `cli/`, `npm/` | The command and the library of the npm package, which contains the server too |
| `src/api/` | HTTP routes ([Hono](https://hono.dev)); `context.ts` holds sign-in checks, input checks and rate limits |
| `src/packages/` | Deliveries, grants, limits, usage and expiry |
| `src/tenants/scope.ts` | The only way to an organization's data |
| `src/mail/`, `src/auth/`, `src/blobs/`, `src/net/` | Relay, passkeys and single sign-on, storage, address checks |

## A delivery

1. The client asks for the organization's audit keys, encrypts each file as a stream, and uploads it in 8 MiB parts. A part that fails is sent again.
2. It sends the encrypted manifest and the package key, wrapped once per target. The server checks that no active audit key is missing, then makes the delivery available in one transaction.
3. A target opens a *grant*: with proof of a link key, or with a passkey. The server counts the opening and answers with the wrapped key and a ticket for four hours.
4. The client unwraps the key, reads the manifest and downloads files in 8 MiB parts, with the ticket in a header, never in the URL. A part that fails is fetched again.
5. Every request checks expiry and revocation. A cleanup every 10 minutes deletes the ciphertext and wrapped keys of ended deliveries and uploads that were never finished.

## Rules the code keeps

- `GET` changes nothing.
- Organization data is read and written only through `Scope`, which refuses SQL without `tenant_id`.
- Secrets in links come after `#`. Nothing secret is logged; unexpected errors are logged by type and place only.
- No outgoing connections, except to the relay, identity provider and S3 server someone configured. On servers with sign-up, addresses chosen by organizations must be public.
- The content security policy allows only the server's own scripts and styles.

## Build

The server uses only what Bun and Node.js share (`node:sqlite`, `fetch`, web streams). `src/server.ts` is the listener for the container and `src/node.ts` the one for the npm package; `src/instance.ts` is everything they have in common.

The pages of `docs/` are rendered into the web client at build time, so every server explains its own design at `/docs/HOW_IT_WORKS.html`.

Bun bundles the web client and compiles the server to machine code (`bun build --compile --aot`). The option is experimental, so the Bun version is pinned, and `COMPILE_FLAGS="--compile --bytecode"` builds the same program with the normal engine. See [ADR-0002](decisions/ADR-0002-compiled-server.md).
