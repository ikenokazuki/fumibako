# Fumibako（文箱）

**Send confidential files to people outside your company, without passwords — and without your server being able to read them.**

Fumibako is a self-hosted, end-to-end encrypted file delivery server. Files are encrypted in the sender's browser and decrypted in the recipient's. People prove who they are with passkeys, so there is no ZIP password to email separately, no account form to fill in, and nothing to forget.

[日本語](README.ja.md) · [Security model](docs/THREAT_MODEL.md) · [File format](docs/FORMAT.md) · [Operations](docs/OPERATIONS.md)

## What it does

- **Deliver to a person, not to a link.** The first time, your recipient opens a link you mail them, confirms a code and creates a passkey. After that, a passkey is all they need.
- **Or make a link**, with an optional passphrase, a limit on how often it can be opened, and an expiry date.
- **Keys come from passkeys.** The WebAuthn PRF extension gives each person a key pair that no server stores, encrypted or otherwise.
- **Post-quantum key exchange.** Keys are wrapped with X-Wing (ML-KEM-768 + X25519), files with XChaCha20-Poly1305, and passphrases go through Argon2id.
- **Tampering is noticed.** Changed, reordered, shortened or swapped files are refused; a damaged file is never saved.
- **A swapped key is noticed too.** The recipient's key is vouched for by a secret that only ever existed in your link, so a server cannot quietly replace it.
- **Made for organizations.** Members and owners, single sign-on (OpenID Connect), delivery records, revocation, and optional audit keys that senders and recipients can see.
- **Mail through your own relay**, with DKIM. Mail from the server never contains a key or a file name.
- **Ready for hosting.** Many organizations on one server, with limits, usage figures for billing, sign-up by invitation, and abuse reports.
- **Small.** One process, one SQLite file, disk or S3-compatible storage. The container has no shell, no package manager and no JavaScript source: the server is compiled ahead of time to machine code.

## Try it

You need Docker or Podman.

```bash
mkdir -m 700 secrets
head -c 32 /dev/urandom > secrets/master-key && chmod 444 secrets/master-key
docker run -d --name fumibako -p 127.0.0.1:3000:3000 \
  --read-only --cap-drop=ALL --security-opt no-new-privileges \
  -e ORIGIN=http://localhost:3000 \
  -v "$PWD/secrets/master-key:/run/secrets/master-key:ro" \
  -v fumibako-data:/data \
  ghcr.io/ikenokazuki/fumibako:0.1.0
docker logs fumibako
```

Open the setup link from the log. Passkeys work on `http://localhost` and on `https://` addresses, not on other `http://` addresses.

For a real server with HTTPS, use [deploy/compose.yaml](deploy/compose.yaml):

```bash
DOMAIN=files.example.com docker compose -f deploy/compose.yaml up -d
docker compose -f deploy/compose.yaml logs fumibako
```

Mail, single sign-on, S3 storage, backups and hosting for others are described in [Operations](docs/OPERATIONS.md).

## From the command line

`fumibako-cli.js` is attached to every release and runs with Bun 1.5+ or Node.js 22+.

```bash
export FUMIBAKO_TOKEN=...        # made in the web client under "API tokens"
node fumibako-cli.js send report.csv --server https://files.example.com
node fumibako-cli.js receive --dir ./in     # asks for the link, so the key stays out of your shell history
```

## What it cannot do

We would rather tell you here than have you find out later.

- **The server delivers the program.** A web application is sent by the server each time you open it. Someone who controls the server and *changes the program* could steal keys. Fumibako protects against stolen disks, backups and databases, and against curious operators, but not against an operator who actively attacks you. Each release lists the SHA-256 of every web file, and `verify-assets` compares them with what a server delivers to you.
- **It cannot scan for viruses**, because it cannot read the files.
- **The first link is a secret.** Whoever can read your recipient's mailbox before they do can open the first delivery. For very sensitive files, send the first link another way.
- **A lost passkey is lost.** Nobody can recover earlier files. Use passkeys that sync, or register again.
- **The server sees who, when and how much**: addresses, times and sizes, but not names or contents.
- **It has not been audited** by an outside party, nor has the post-quantum library it uses. X-Wing is still an IETF draft.

The [threat model](docs/THREAT_MODEL.md) has the details.

## Requirements

| | |
| :-- | :-- |
| Browsers | Recent Chrome, Edge, Safari or Firefox, with a passkey provider that supports the PRF extension. If yours does not, Fumibako says so before anything is created. |
| Server | Linux on amd64 or arm64, Docker or Podman, 512 MB of memory |
| Limits | 1 GB and 200 files per delivery, up to 30 days, 20 recipients at a time |

## Contributing

Bug reports, translations, interoperability reports for passkey providers and reviews of the format are all welcome. See [CONTRIBUTING.md](CONTRIBUTING.md) and the [roadmap](ROADMAP.md). Please report security problems privately: [SECURITY.md](SECURITY.md).

Fumibako（文箱）is the lacquered box in which letters were once carried by hand.

## License

[Apache License 2.0](LICENSE). There is no paid edition and no telemetry.
