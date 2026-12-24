# Contributing

Contributions are welcome under the Apache License 2.0, in English or Japanese（日本語の issue・PR も歓迎します）.

## Good places to start

- **Passkey reports.** Tell us which browser, operating system and passkey provider you used and whether registration, sending and receiving worked. This is the most useful thing you can do without writing code.
- **Translations.** All texts are in `web/src/i18n/`. Copy `en.ts`, translate the values and add the language in `index.tsx`. A test checks that nothing is missing.
- **Reviews of [the format](docs/FORMAT.md)** and independent implementations. `tests/fixtures/format-v1.json` has test vectors.
- **Anything in the [roadmap](ROADMAP.md)** or labelled "good first issue".

## Set up

You need [Bun](https://bun.sh) 1.5.0.

```bash
bun install --frozen-lockfile
mkdir -m 700 secrets && head -c 32 /dev/urandom > secrets/master-key
ORIGIN=http://localhost:3000 DATA_DIR=./secrets/data MASTER_KEY_FILE=./secrets/master-key bun run dev:app
```

Before you open a pull request:

```bash
bun run typecheck
bun run build:npm && bun run scripts/verify-npm.ts
bun run test
bun run check:licenses
```

The browser walkthrough runs against the real container and uses the Chrome on your computer; it downloads no browser:

```bash
docker build -f Containerfile -t fumibako:e2e .
bun run test:e2e
```

With Podman, add `E2E_CONTAINER_CLI=podman E2E_IMAGE=localhost/fumibako:e2e`. For another Chromium, set `CHROME_PATH`. Traces and screenshots of failures are in `test-results/`.

## Ground rules

- Use [Conventional Commits](https://www.conventionalcommits.org/).
- New features and fixes come with a test that fails without them.
- Every query on an organization's data goes through `Scope`, which requires the organization's id.
- The server must never receive a file key, a link key, a passphrase or a PRF output. The browser walkthrough searches all traffic, logs, mail and storage for them.
- Changes to the format, or to what the server learns, need a record in `docs/decisions/` first.
- `docs/*.ja.md` are translations of the pages next to them; change both. The build turns them into the pages at `/docs/`.
- Report security problems privately, as described in [SECURITY.md](SECURITY.md).

## Releases (maintainers)

1. Set the version in `package.json`, the README files and `deploy/`, and merge to `main`.
2. Push a tag such as `v0.1.0`. The checks run again; then the workflow publishes the image and the GitHub release.
3. The npm job waits for a maintainer's approval in the `npm` environment. It publishes without a stored token: npm trusts this repository, `cd.yml` and that environment ([trusted publishing](https://docs.npmjs.com/trusted-publishers)).
