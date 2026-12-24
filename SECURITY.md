# Security policy

## Reporting a vulnerability

Please **do not open a public issue or pull request**.

1. Use "Report a vulnerability" on the repository's Security tab (GitHub private vulnerability reporting).
2. Describe the steps, the effect and the version. A small proof of concept helps.
3. Please keep the details private until a fixed release and an advisory are out. We will credit you if you like.

We are especially interested in ways for the server, or someone with its database and storage, to learn a key, a file name or file content; in ways to make a client accept a changed file or a replaced key; and in access across organizations.

## Supported versions

The latest release and the `main` branch.

## Known limits

An operator who changes the web client that the server delivers can steal keys. This and other limits are described in [docs/THREAT_MODEL.md](docs/THREAT_MODEL.md) and are not vulnerabilities by themselves.
