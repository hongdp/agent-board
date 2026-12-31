## Summary
Describe what changed and why.

## Changes
- ...

## Verification
Report real command outputs and observed results:
- [ ] `npm run build`
- [ ] `npx tsc -p tsconfig.ui.json --noEmit`
- [ ] `npm test`
- [ ] `AGENT_BOARD_PLUGIN_DIR=/tmp/ci-plugin npm run install:plugin` (+ `node --check` on bundled `.mjs` files)
- [ ] `npm run test:e2e` (if UI, approval flow, or layout changed)

## Checklist
- [ ] Commits are signed off (`Signed-off-by:` per DCO 1.1) and contributed under MIT License.
- [ ] No secrets, tokens, private LAN IPs, personal paths, or real conversation IDs included.
- [ ] Documentation (`README.md`, `README.zh-CN.md`, `docs/api.md`, `docs/protocol.md`) updated if API/CLI/MCP/schema changed.
- [ ] UI changes preserve zero inline styles, native `<dialog>`, and responsive light/dark rendering.
