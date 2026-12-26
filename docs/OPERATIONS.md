# Operations

## Settings

| Variable | Meaning |
| :-- | :-- |
| `ORIGIN` | Required. The address people use, such as `https://files.example.com`. Passkeys are tied to this host name: **changing it later makes every passkey, and therefore every earlier file, unusable** |
| `MASTER_KEY_FILE` | File with 32 random bytes, or 64 hex digits. The image expects `/run/secrets/master-key` |
| `TRUSTED_PROXIES` | Comma-separated addresses of your reverse proxies. Only they may state the client's address, which is used for rate limits |
| `SIGNUP` | `closed` (default): one organization. `invite`: the operator invites organizations. `open`: anyone can create one |
| `ABUSE_CONTACT` | Mail address for abuse reports. Required for `open` |
| `OPERATOR_TOKEN_FILE` | File with a token that may read `/api/operator/orgs`, for billing systems |
| `BLOB_STORE` | `disk` (default) or `s3` |
| `S3_ENDPOINT`, `S3_BUCKET`, `S3_REGION`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY_FILE` | For `s3` |
| `HOST`, `PORT`, `DATA_DIR` | Defaults in the image: `0.0.0.0`, `3000`, `/data` |
| `NODE_EXTRA_CA_CERTS` | PEM file with your own certificate authority, for a private relay or identity provider |

The server speaks plain HTTP and needs a proxy for HTTPS. Files travel in parts of 8 MiB in both directions, so the proxy must pass bodies of that size, and time limits of a few minutes for one request do no harm. It must also set `X-Forwarded-For`. A web application firewall must let `PUT` with `application/octet-stream` through to `/api/packages/*/files/*/parts/*`; the OWASP Core Rule Set blocks that type by default (rule 920420). Caddy does both by default; for nginx set `client_max_body_size 9m` and `proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for`.

## First start

While no organization exists, the log contains a setup link. It changes at every start. The person who uses it becomes the owner of the first organization and the operator of the server.

Then, in the web client: set up mail, invite a **second owner**, and send yourself a test file.

## Without containers

`npx fumibako serve` takes the same settings. Without `MASTER_KEY_FILE` it makes a key in `DATA_DIR` at the first start; on a real server, keep the key elsewhere, so that one backup does not contain both. It listens on `127.0.0.1` unless `HOST` says otherwise.

On a virtual machine such as Amazon EC2, with a proxy like Caddy in front:

```bash
sudo npm install -g fumibako
sudo useradd --system --home /var/lib/fumibako --create-home fumibako
sudo install -d -m 755 /etc/fumibako
head -c 32 /dev/urandom | sudo install -o fumibako -m 400 /dev/stdin /etc/fumibako/master-key
```

```ini
# /etc/systemd/system/fumibako.service
[Unit]
After=network-online.target
Wants=network-online.target

[Service]
User=fumibako
Environment=ORIGIN=https://files.example.com
Environment=DATA_DIR=/var/lib/fumibako
Environment=MASTER_KEY_FILE=/etc/fumibako/master-key
Environment=TRUSTED_PROXIES=127.0.0.1
ExecStart=/usr/bin/env fumibako serve
Restart=always
MemoryMax=512M
NoNewPrivileges=true
ProtectSystem=strict
ReadWritePaths=/var/lib/fumibako

[Install]
WantedBy=multi-user.target
```

The setup link is in `journalctl -u fumibako`. The commands for locked-out owners need the same settings: `sudo -u fumibako env ORIGIN=… DATA_DIR=… MASTER_KEY_FILE=… fumibako owner-invite <organization id> <address>`.

Put `DATA_DIR` on a disk that outlives the machine, such as an EBS volume, and run one process for each `DATA_DIR`. Do not put it on a network file system or a mounted bucket: SQLite would lose data there. The files themselves can go to S3 with `BLOB_STORE=s3`; that needs access keys, because roles of the machine are not read yet.

## Mail

Delivering to people needs mail. The operator sets a relay for the whole server under "Server"; each organization can use its own under "Mail". An own relay that is off or untested stops that organization's mail; it does not fall back to the server's.

1. Enter the relay. Only port 465 (TLS) and 587 (STARTTLS) are possible, and the certificate must be valid.
2. Add the DNS records shown. Mail comes from `no-reply@` the sending domain and is signed with a DKIM key made on the server.
3. Send a test and enter its number.

Changing anything stops sending until a new test passes. The server sends codes, notices of deliveries and of first openings, and abuse reports. It never sends first-time links, because they contain keys. A member can cause at most 200 mails a day. "Accepted by the relay" does not mean delivered: bounces go to the relay.

## Lost passkeys

- **A member:** an owner invites the same address again.
- **A recipient:** the sender adds the address again, to an earlier delivery or a new one, and ticks "The recipient lost the passkey". The recipient then chooses "I lost that passkey".
- **The only owner:**

  ```bash
  docker exec fumibako /app/fumibako owner-invite <organization id> <address>
  ```

  This prints an invitation that works once within 24 hours. Files wrapped for the old passkey stay closed in every case.

If single sign-on locks everyone out: `/app/fumibako disable-sso <organization id>`.

## Single sign-on

Works with OpenID Connect providers that sign with RS256 or ES256 and report `email_verified`. Register the redirect address shown in the settings. Try it once before you require it. People in the listed domains may join without an invitation. Single sign-on controls who can sign in; it cannot open files.

## Backup

Everything is in `/data`. Stop the container for a consistent copy:

```bash
docker stop fumibako
docker run --rm -v fumibako-data:/data:ro -v "$PWD":/backup docker.io/library/busybox tar czf /backup/fumibako.tgz -C /data .
docker start fumibako
```

With the Quadlet unit, use `systemctl --user stop fumibako` and `start` instead, because systemd restarts a stopped container. Check that the archive contains `db/fumibako.sqlite`.

Back up the master key separately. Without it, the relay password, the DKIM key and the single sign-on secret must be entered again; deliveries are not affected. With S3, back up the bucket according to your provider. To restore, unpack into an empty volume owned by `10001:10001`.

Deleted deliveries live on in old backups, but only as ciphertext and wrapped keys. Links that were sent out would still open them if you restored such a backup.

## Updates

Back up, change the image tag and start the new container. The database is updated at startup and may not work with older versions afterwards.

## Hosting for others

Set `SIGNUP` to `invite` or `open`. Under "Server" you can set limits for each organization (storage, monthly transfer, mails, members), see its use, suspend it, and handle reports. You do not see recipients, file names or contents.

For billing, read the figures of a month with the token:

```bash
curl -H "Authorization: Bearer $TOKEN" "https://files.example.com/api/operator/orgs?month=2027-01"
```

Organizations that nobody approved (`open`) start with 5 GiB of storage, 50 GiB of transfer and 500 mails a month and 20 members. Invited ones start without limits. Both can be changed for each organization.

An organization's own relay could send endless answers, and the mail library reads them all. Keep the memory limit and the automatic restart from [deploy/](../deploy/) when strangers may enter a relay.

Transfer counts downloads, including those that were cancelled. Before you offer this as a service, check which rules apply to you, such as telecommunications and data protection law, and tell customers what [the threat model](THREAT_MODEL.md) says about operators.

## Checking the delivered program

```bash
npx fumibako verify-assets https://files.example.com \
  --checksums https://github.com/ikenokazuki/fumibako/releases/download/v0.2.0/web-assets.sha256
```

## Health and logs

`GET /api/health` answers 200 when the database works; `/app/fumibako health` does the same inside the container. Apart from the setup link, logs contain no addresses, links or keys. On `SIGTERM` the server lets transfers finish for up to 8 seconds.
