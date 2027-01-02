# Changelog

## 0.1.7 - 2027-01-02

- New optional `comparison` config block: `threshold` (color tolerance per pixel, 0 to 1) and `maxDiffPixels` (different pixels accepted per screenshot) override the limits that `verify` and `update` use. The defaults stay 0.02 and 10, so existing configs behave as before. The README lists example color changes with their difference.

## 0.1.6 - 2026-12-30

- `verify` now fails on visible color changes. It allowed zero different pixels but left Playwright's per-pixel color `threshold` at its default of 0.2, so a changed color could pass as equal, even white against `#d9d9d9`. The threshold is now 0.02: white against `#f5f5f5` fails, while differences too small to notice, such as one-step rounding between two runs, still pass. Playwright also skips pixels it takes for anti-aliasing.
- `verify` accepts up to 10 changed pixels per screenshot (it was 0), because Chromium can draw the edge of the same icon in two slightly different ways.
- **Expect a one-time rebaseline:** the first `verify` after upgrading can fail on color changes that earlier versions let through. Check the diffs, then run one full `update`.

## 0.1.5 - 2026-12-18

- `typescript` is now an optional peer dependency instead of a pinned dependency, so a TypeScript project no longer installs a second TypeScript copy next to its own. The config loader uses the project's `typescript` when it is installed (any version from 5), and otherwise Node's built-in type stripping (Node.js 22.13+, erasable syntax only, so no `enum` or `namespace` in the config). The container gets the project's `typescript` mounted too. Tested with npm without `typescript` (the e2e test) and with pnpm and TypeScript 6.

## 0.1.4 - 2026-12-11

- On Linux the container runs as the host user (`--user <uid>:<gid>`, `HOME=/tmp`). Before, it ran as root, so every baseline and folder it wrote into the project was owned by root and could not be edited or deleted without sudo; Docker Desktop on macOS maps ownership back and hid it. The e2e test now checks the baseline's owner.
- CI runs again: `E2E_WORKSPACE` moved from job-level `env` (where the `runner` context is not allowed, so GitHub rejected the workflow) to the e2e step.
- `verify`/`update` work under pnpm. The container now mounts every runtime dependency of the package plus the `node_modules` folders holding the links Node follows to them; before, only the package and `@playwright/test` were mounted, so in pnpm's store layout Playwright failed with `Cannot find module 'playwright/lib/program'`. npm's flat layout hid it.
- The app-port check now *connects* instead of binding. On macOS a bind to `127.0.0.1` succeeds beside a listener on the IPv6 wildcard, so a stray server on `server.port` went unseen and was silently rendered instead of the configured one. Anything answering on `127.0.0.1` or `::1` now fails fast with the "port occupied" error.
- `engines.node` is `>=22`, the oldest maintained LTS; nothing in the package needs 24 (the config loader transpiles with the `typescript` package, not Node type stripping). `doctor` and the README say 22+. CI runs on 22 and 24.
- README install line no longer pins a version that goes stale after every release; `--save-exact` pins it in the consumer.
- End-to-end test (`npm run test:e2e`, needs Docker): packs the tarball, installs it into `fixtures/static` like a consumer, runs `update`, `verify` twice (baseline byte-identical, tree clean, no runtime files left), then edits the page and expects `verify` to fail with a diff image. Runs in CI on every push and pull request and before every release; it reproduces the 0.1.1/0.1.2 "No tests found" bug when that fix is reverted.
- `fixtures/static` serves itself with a zero-dependency `server.mjs` instead of `npx serve`.

## 0.1.3 - 2026-09-06

- `verify` and `update` no longer fail with "No tests found": the generated runtime spec lived inside Playwright's `outputDir`, which Playwright clears before loading tests. It now lives next to the results directory (`.portable-vrt-runtime`, removed after the run — gitignore it).
- `doctor` checks Node >= 24, matching `engines` (it said 20).

## 0.1.2 - 2026-09-05

- `update` rejects `--grep` as documented; filtered runs are `verify` only.
- README and CI example say Node.js 24+ and `@0.1.1`, matching `engines`.
- Release workflow uses `npm stage publish`; each version must be approved on npmjs.com before it goes live.

## 0.1.1 - 2026-08-28

- Release version check fix; Node engine raised to 24. First published version.

## 0.1.0 - 2026-08-28

- Initial deterministic VRT, preview, probe, pixel, doctor, and CI workflow.
