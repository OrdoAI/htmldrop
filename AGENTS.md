# Repository Guidelines

## Project Structure & Module Organization

HTMLDrop is a Cloudflare Worker that serves temporary, password-bearing HTML
and Markdown previews at `baseurl.ai`.

- `src/index.ts` is the Worker entrypoint and route dispatcher.
- `src/upload.ts`, `src/serve.ts`, `src/auth.ts`, `src/security.ts`, and `src/utils.ts` hold core behavior.
- `src/envelope.ts` is the dependency-free encryption-at-rest layer (page key derivation, the chunked v3 page object that upload and serve stream through, the older v2 JSON records, sealed comment records, cookie/token key wrapping). `scripts/pin-page.mjs` and `scripts/migrate-encrypt.mjs` import it directly under Node type stripping, so it must keep erasable-syntax TypeScript and no relative imports.
- `src/cleanup.ts` is the daily cron sweep of expired pages, orphaned comments and orphaned `seen:<id>` visit records; the schedule lives under `[triggers]` in `wrangler.toml`.
- `src/widget.ts` builds the injected comment widget script; `src/anchor.ts` owns quote anchoring and the Copy-for-LLM formatter it injects.
- `src/storage-shim.ts` is the in-memory `localStorage`/`sessionStorage` that `src/serve.ts` puts at the top of every preview, where the sandbox blocks the real ones. Bump `INJECT_REV` in `src/serve.ts` when what a preview is served with changes; it is part of the ETag.
- `src/serve.ts` also handles `GET /:id/v` version probes and injects the stale-preview refresh notice; `src/auth.ts` owns the `PageRecord.version` field used for revalidation.
- Expiry: `src/auth.ts` holds the pure expiry helpers (`windowStartOf`, `expiresAtMs`, `isPageExpired`, `expiryFields`) and the renew-on-view visit record. A renew page's last counted visit lives in a plaintext `seen:<id>` R2 object, read only for renew pages and written by `src/serve.ts` at most about once a day. `DEFAULT_TTL_DAYS` (7) is what a record without `ttlDays` means; new pages write `NEW_PAGE_TTL_DAYS` (14) explicitly.
- `src/pages/` contains server-rendered HTML pages.
- `mascot/` is browser code for the animated brand mark: `mascot/bot/` is bloub's engine (MIT, `mascot/LICENSE`), copied unchanged, and `mascot/main.ts` draws it in the drop and has the brand mark react to the upload window. `npm run build:mascot` bundles it into the committed `src/mascot.gen.ts`, which `src/mascot.ts` serves at a hashed `/_assets/` path; `npm run test:pages` fails when the bundle is stale. The static mark in `src/pages/theme.ts` stays as the fallback for reduced motion and no script.
- `src/__tests__/` contains Vitest tests that run with the Cloudflare Workers test pool.
- `cli/` contains the published `htmldrop-cli` package and install script.
- `skills/htmldrop/SKILL.md` documents agent usage of the CLI.
- `.github/workflows/` deploys the Worker and publishes the CLI.

## Build, Test, and Development Commands

- `npm run dev` serves the Worker at http://localhost:8787 with a local R2 bucket and a throwaway `AUTH_SECRET`; its `--local-upstream` keeps the `baseurl.ai` route from turning every request into an HTTPS redirect.
- `npm run typecheck` runs `tsc --noEmit` with strict TypeScript settings, for the Worker and for `mascot/`.
- `npm run build:mascot` rebuilds `src/mascot.gen.ts` after a change under `mascot/`.
- `npm test` runs the Cloudflare Worker Vitest suite.
- `npm run test:cli` runs the pure Node CLI compression and upload tests.
- `npm run test:pages` bundles the server-rendered pages and compiles their inline scripts with Node; tsc never parses those template literals. It also checks `src/mascot.gen.ts` against `mascot/`.
- `npm run test:cli:shell` runs the shell CLI integration tests; it is local-only because it depends on host tools.
- `npm run test:browser-compression` runs the browser compression regression test; it is local-only because it needs Chrome.
- `npm run build` performs a Wrangler dry-run deploy into `dist/`.
- `npm run deploy` deploys the Worker with Wrangler.

Use `npm ci` for root dependencies and `npm ci --prefix cli` for CLI package
dependencies when validating from a clean dependency state.

## Coding Style & Naming Conventions

Use TypeScript ES modules and strict typing. Keep route decisions in
`src/index.ts`; put reusable protocol, auth, or security logic in focused
helpers. Prefer small pure functions for behavior that needs tests. Existing
code uses two-space indentation, double quotes, semicolons, and camelCase names.
Worker test files use `*.test.ts`; CLI regression tests live under
`cli/__tests__/` as Node `.mjs` tests.

## Testing Guidelines

Vitest is configured through `@cloudflare/vitest-pool-workers` in
`vitest.config.ts`, with Miniflare bindings for R2 and `AUTH_SECRET`. Add
focused Worker tests beside related behavior under `src/__tests__/`. For CLI
behavior, add focused tests under `cli/__tests__/` and expose them through
`cli/package.json` when they should run in CI.

For auth, transport, upload, or asset inlining changes, cover both success and
rejection or fallback paths, including headers, status codes, payload size, and
package contents when relevant. Run `npm run typecheck`, `npm test`,
`npm run test:cli`, and `npm run test:pages` before handing off changes that
touch runtime behavior.

## Commit & Pull Request Guidelines

The history uses conventional commits, for example
`fix: align HEAD preview responses with GET` and
`docs: harden htmldrop skill workflow`. Use `fix:`, `feat:`, `docs:`, `ci:`,
or `chore:` based on intent. PRs should explain user-visible behavior, list
validation commands, and call out deploy, publish, or post-deploy checks. For
production-facing security changes, include concrete `curl` probes when
relevant.

## Security & Configuration Tips

Preview URLs include access passwords as query parameters; treat returned links
as secrets. Do not commit `.dev.vars`, API keys, generated `dist/`, or local
`.claude/` state. Production deploys are triggered by pushes to `main` and
require Cloudflare secrets configured in GitHub Actions. CLI publishes are
triggered by changes under `cli/` or `skills/htmldrop/`; the CLI rejects an
installed skill whose hash differs from the one baked at publish, so bump
`cli/package.json` and `cli/package-lock.json` in the same change as any
skill edit.
