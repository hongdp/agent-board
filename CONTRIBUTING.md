# Contributing to Agent Board

Thank you for contributing to Agent Board!

## Prerequisites

- **Node.js** `>= 22.13.0` (Node 24 LTS recommended; CI runs Node 24)
- **npm** (uses committed `package-lock.json`)
- **Python 3 + Playwright** (optional, for running `npm run test:e2e`)

## Development Workflow

```bash
npm ci
npm run build                        # Build server (tsc) + single-file UI (vite)
npx tsc -p tsconfig.ui.json --noEmit # Type-check React UI
npm test                             # Run unit & integration tests (vitest)
```

To verify plugin bundling without modifying your global Antigravity config:

```bash
AGENT_BOARD_PLUGIN_DIR=/tmp/ci-plugin npm run install:plugin
node --check /tmp/ci-plugin/dist/mcp/server.mjs
node --check /tmp/ci-plugin/dist/sidecar/dispatcher.mjs
node --check /tmp/ci-plugin/dist/hooks/session-start.mjs
node --check /tmp/ci-plugin/dist/hooks/pre-invocation.mjs
```

To run the real browser Playwright UI end-to-end suite:

```bash
npm run test:e2e
```

## Coding & Verification Standards

- **Verify end-to-end**: Never claim a change works based solely on mocks or
  type checks. Run `npm run build`, `npx tsc -p tsconfig.ui.json --noEmit`, and
  `npm test`; include E2E verification for UI, approval gate, or layout changes.
- **UI constraints**: Keep the MCP App UI clean and zero-jargon. Use native
  `<dialog>`, CSS custom properties with `light-dark()`, zero inline `style`
  attributes, zero `dangerouslySetInnerHTML`, and zero `alert()`/`confirm()`.
- **Security & privacy**:
  - Keep the daemon strictly loopback-only (`127.0.0.1` / `localhost`).
  - Use parameterized SQL queries only.
  - Do not commit personal paths, private LAN IPs, real conversation IDs, or
    secrets. Use synthetic RFC 5737 addresses (e.g. `203.0.113.42`) and generic
    project slugs (`support-bot`, `backend-api`, `web-client`) in tests and docs.
- **Documentation & i18n**: Update `docs/api.md`, `docs/protocol.md`,
  `README.md`, and `README.zh-CN.md` whenever REST endpoints, MCP tools, CLI
  flags, or schemas change. Add new UI/server translations under
  `src/ui/locales/` and `src/shared/i18n.ts` while keeping `en` as the default
  locale.

## Pull Request Process

1. Fork the repository and create a feature branch from `main`.
2. Make minimal, focused changes with tests covering new behavior or bug fixes.
3. Ensure all CI checks pass (`npm run build`, UI type-check, `npm test`, and
   plugin bundle checks).
4. Open a pull request using the PR template and sign off your commits (DCO).

## Licensing (Inbound = Outbound)

By submitting a contribution to Agent Board, you agree that your contribution
will be licensed under the same [MIT License](LICENSE) that covers the project.

## Developer Certificate of Origin (DCO 1.1)

All commits must include a `Signed-off-by:` trailer certifying the
[Developer Certificate of Origin v1.1](https://developercertificate.org/):

```text
Signed-off-by: Your Name <you@example.com>
```

Add it automatically with `git commit -s`:

```text
Developer Certificate of Origin
Version 1.1

Copyright (C) 2004, 2006 The Linux Foundation and its contributors.

Everyone is permitted to copy and distribute verbatim copies of this
license document, but changing it is not allowed.

Developer's Certificate of Origin 1.1

By making a contribution to this project, I certify that:

(a) The contribution was created in whole or in part by me and I
    have the right to submit it under the open source license
    indicated in the project; or

(b) The contribution is based upon previous work that, to the best
    of my knowledge, is covered under an appropriate open source
    license and I have the right under that license to submit that
    work with modifications, whether created in whole or in part
    by me, under the same open source license (unless I am
    permitted to submit under a different license), as indicated
    in the file; or

(c) The contribution was provided directly to me by some other
    person who certified (a), (b), or (c) and I have not modified
    it.

(d) I understand and agree that this project and the contribution
    are public and that a record of the contribution (including all
    of the personal information I submit with it, including my
    personal information and my contribution) is maintained indefinitely
    and may be redistributed consistent with this project or
    the open source license(s) involved.
```
