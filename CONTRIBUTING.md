# Contributing

Use Node.js 22 or newer (the oldest maintained LTS; `engines` follows it). Run `npm ci`, then `npm run test:all`. With Docker
running, `npm run test:e2e` exercises the packed tarball through a real
container run (about a minute; CI runs it on every push and release). Changes to the
pinned Playwright version must be isolated because Chromium upgrades can change
every baseline. Open an issue before changing the public configuration schema.
