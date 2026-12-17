# Deployment

## Publishing to npm

agent-skill-manager is distributed as a global CLI package.

### 1. Bump the version

Update `"version"` in `package.json`. `npm run build` injects it (and the git
short SHA) into `dist/`, which `asm --version` prints.

### 2. Build and publish

```bash
npm run build
npm publish
```

Run the build yourself: the repo `.npmrc` sets `ignore-scripts=true` (a
supply-chain control for dependency installs), so a plain `npm publish` skips
the `prepublishOnly` build. `package.json` `publishConfig` sets
`ignore-scripts: false` for the pack step of `npm publish` only, so `prepack`
still runs `scripts/verify-dist-version.cjs`: it runs the built CLI's
`--version` and fails the publish, before any tarball is written, when that
version differs from `package.json`'s, naming both (#883).
`npm publish --ignore-scripts=false` runs `prepublishOnly` (the build) as well.
The re-enabled pack step would also run `prepare` and `postpack` if either
were ever defined in `package.json`; neither is today.

`npm pack` does not read `publishConfig`; run the same check with
`npm pack --ignore-scripts=false`, as CI's build job does. Publish from the
repo directory, never from a tarball: `npm publish <file>.tgz` runs no
scripts, so a tarball made by a plain `npm pack` ships unverified.

### 3. Install globally

Users install with:

```bash
npm install -g agent-skill-manager
```

Or use the one-command installer:

```bash
curl -sSL https://raw.githubusercontent.com/luongnv89/asm/main/install.sh | bash
```

## Install Script (`install.sh`)

The install script automates the full setup:

1. Detects OS (Linux, macOS, Windows/WSL) and architecture
2. Checks for Node.js >= 22 and npm >= 9 (instructs you to install them if missing)
3. Installs `agent-skill-manager` globally via `npm install -g`
4. Verifies installation — npm's `bin` field provides both `asm` and `agent-skill-manager`
5. Warns if a stale `asm` binary on PATH shadows the fresh install

## Running from Source

For development or CI environments:

```bash
git clone https://github.com/luongnv89/asm.git
cd asm
npm install
npm start
```

## CI Pipeline

GitHub Actions runs on every push to `main` and on all PRs:

1. Checkout code
2. Setup Node.js (matrix: 22, 24, 26)
3. Install dependencies (`npm ci`)
4. Run unit tests (`npx vitest run src/`)
5. Audit production dependencies (`npx tsx scripts/ci-npm-audit.ts --omit=dev`) in a separate `audit` job (timeout 10 min, per-step 3 min) — hard-fails on high/critical advisories; skips (exit 0, not a lockfile rebuild) when the npm audit endpoint returns HTTP 400, is retired, or hangs past 90s (#608)
6. Audit all dependencies (`npx tsx scripts/ci-npm-audit.ts`) — same skip/fail policy, including `devDependencies`
7. Build (`npm run build`), verify the `dist/` entry point, and pack with `npm pack --ignore-scripts=false`, so the `prepack` guard (`scripts/verify-dist-version.cjs`) fails the job if the built CLI's version differs from `package.json` (#883)
8. Run Node.js E2E and npm-install E2E suites against the packed tarball

See `.github/workflows/ci.yml` for the full pipeline.
