# File format, version 1

This describes everything a program needs to open or create a Fumibako delivery. The reference implementation is `shared/`; test vectors are in `tests/fixtures/format-v1.json`.

## Notation

- `‖` joins byte strings. Text is UTF-8. `u32be(n)` is a 4-byte and `u56be(n)` a 7-byte big-endian number.
- `L(name)` is the text `fumibako/v1/` followed by `name`.
- `HKDF(ikm, salt, info)` is HKDF-SHA-256 with 32 bytes of output.
- `AEAD(key, nonce, aad, plaintext)` is XChaCha20-Poly1305 with a 24-byte nonce and a 16-byte tag at the end.
- `box(key, aad, plaintext)` is `nonce ‖ AEAD(key, nonce, aad, plaintext)` with a random nonce.
- Binary values in URLs and JSON are base64url without padding.

## Package

A delivery has a random 16-byte `id`, chosen by the server, and a random 32-byte package key `PK`, chosen by the sender's client. Every other key of the delivery is derived from `PK`, so a target needs only `PK`.

| Key | Derivation |
| :-- | :-- |
| File *i* (from 0) | `HKDF(PK, id, L("file") ‖ u32be(i))` |
| Manifest | `HKDF(PK, id, L("manifest"))` |

### File

```
0x01 ‖ prefix(16 random bytes) ‖ chunk 0 ‖ chunk 1 ‖ … ‖ last chunk
chunk n = AEAD(file key, prefix ‖ u56be(n) ‖ last, "", plaintext n)
```

Every chunk but the last holds exactly 1 MiB of plaintext. `last` is `0x01` for the last chunk and `0x00` for the others. An empty file has one empty last chunk. A file whose length is a multiple of 1 MiB ends with a full last chunk, not with an extra empty one.

A reader must refuse the whole file if any chunk fails, if the data ends without a chunk marked as last, or if data follows that chunk. It must not hand out plaintext as a finished file before the last chunk was verified.

### Manifest

`box(manifest key, L("manifest") ‖ id, JSON)` where the JSON is

```json
{ "v": 1, "message": "text", "files": [{ "name": "a.pdf", "size": 123, "type": "application/pdf" }] }
```

`size` is the plaintext length, and a reader must check it. `name` comes from the sender: a reader must make it safe before using it as a path (see `shared/filenames.ts`).

## Wrapping `PK` for a person

Each person has an X-Wing key pair (ML-KEM-768 with X25519, [draft-connolly-cfrg-xwing-kem](https://datatracker.ietf.org/doc/draft-connolly-cfrg-xwing-kem/)). The public key is 1216 bytes.

```
(ct, ss) = X-Wing.Encapsulate(public key)
info     = L("wrap") ‖ purpose ‖ 0x00 ‖ id
wrapped  = 0x01 ‖ ct(1120) ‖ box(HKDF(ss, SHA-256(public key), info), info, secret)
```

`purpose` is `sender`, `recipient` or `audit`. The sender's client wraps `PK` for the sender too, as well as the link key of every ordinary link it makes, so that the sender can add recipients or show a link again. The key of a first-time link is kept in another way, see below.

### Key pairs from passkeys

The WebAuthn PRF extension is evaluated with the input `SHA-256("fumibako/prf/v1")`. From its 32-byte output `P`:

```
seed = HKDF(P, "", L("user-key") ‖ role ‖ 0x00 ‖ organization id)
```

`role` is `member`, `recipient` or `audit`. `seed` is the 32-byte X-Wing decapsulation key. `P`, `seed` and the private key never leave the client.

## Links

A link is `https://<server>/l/<grant id>#<LK>`, where `LK` is a random 32-byte link key. Browsers do not send the part after `#`.

```
S          = LK                                   without a passphrase
S          = LK ‖ Argon2id(NFKC(passphrase), salt) with one
auth token = HKDF(S, id, L("link-auth"))
wrap key   = HKDF(S, id, L("link-wrap"))
link box   = box(wrap key, L("link-box") ‖ id, PK)
```

Argon2id uses 64 MiB, 3 passes, 1 lane, a 16-byte salt and 32 bytes of output. The client sends the auth token to open the link; the server stores only `SHA-256(auth token)`.

## First delivery to a person

A first-time link is `https://<server>/e/<grant id>#<LK>`, without a passphrase. After the person has confirmed a code and created a passkey, the client sends the new public key with a tag:

```
enroll key = HKDF(LK, id, L("enroll"))
tag        = HMAC-SHA-256(enroll key, L("enrollment") ‖ organization id ‖ 0x00 ‖ id ‖ lower-case address ‖ 0x00 ‖ public key)
```

Only someone who had the link can make this tag. The sender keeps `LK` in a box that only the sender can make:

```
sent key = HKDF(P, "", L("sent-enroll") ‖ organization id)
sent box = box(sent key, L("sent-enroll-box") ‖ id ‖ lower-case address, LK)
```

It must not be wrapped for the sender's public key instead. Anyone can do that, so a server could choose an `LK` of its own and "prove" any public key with it.

Before the next delivery the sender opens the box, checks the tag, and remembers the fingerprint `SHA-256(public key)`. A client must refuse a key if the box does not open or the tag is wrong. When a proven key replaces a remembered one, the client remembers the old fingerprint as retired and does not accept that key again.

Remembered fingerprints are stored on the server as `box(HKDF(P, "", L("pins") ‖ organization id), L("pins-box"), JSON)` with the JSON `{ "v": 1, "r": { address: fingerprint }, "a": { audit key id: fingerprint }, "x": { address: [retired fingerprints] } }`, so that the server can neither read nor change them. It could return an older version; a missing fingerprint leads to a new first-time link, never to an unchecked key.

## Confirmation number

`SHA-256(L("confirm") ‖ public key)`, its first 16 bytes as a big-endian number modulo 10³⁰, shown as 30 digits in groups of 5. Two people compare it to check an audit key. All digits have to match: the length is what keeps an attacker from searching for a second key with the same number.

## Changes

A new version gets a new label prefix and a new version byte. Version 1 will stay readable.
