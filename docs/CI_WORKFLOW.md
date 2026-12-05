# CI workflow

`.github/workflows/ci.yml` is committed and running (commit `84e893e`): it
runs lint, typecheck, unit tests, and build on the feature branch and PRs.
On `86b431b` both runs are green (push `47371478825`, pull_request
`47371491499`).

## Pending: the Playwright e2e job

Status 4 Dec 2026: the e2e job is committed locally on
feat/production-readiness-phase1 (top of the branch) and will reach CI on the
next push; pushes are currently rejected by GitHub because the saved token
still lacks the Workflows write permission, so it is NOT in CI yet.

The e2e job below was written earlier. Committing it needs a credential
with Workflows read/write (currently refused with HTTP 403 on both the
contents API and the Git Data API), so it sits uncommitted in the local
working tree of `.github/workflows/ci.yml` and, verbatim, here. Do not claim
Playwright CI runs until the job is committed and observed running.

To add it without a token: open the workflow in GitHub's web editor and paste
this `e2e` job alongside the existing `verify` job. It needs no real
credentials: the demo suite builds with the demo configuration and the
authenticated suite uses a local mock Supabase server with throwaway keys.

```yaml
  e2e:
    runs-on: ubuntu-latest
    needs: verify
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 20
      - name: Install
        run: npm ci
      - name: Install Playwright Chromium
        run: npx playwright install --with-deps chromium
      - name: E2E (public/guest flows, demo configuration)
        run: |
          npm run build
          npm run e2e:demo
        env:
          CI: true
      - name: E2E (authenticated flows, explicitly mocked local Supabase)
        run: |
          NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:54321 \
          NEXT_PUBLIC_SUPABASE_ANON_KEY=e2e-anon-key \
          SUPABASE_SERVICE_ROLE_KEY=e2e-service-role-key \
          npm run build
          cp -r .next .next-e2e-mock
          npm run e2e:mocked
        env:
          CI: true
      - name: Upload traces on failure
        if: failure()
        uses: actions/upload-artifact@v4
        with:
          name: playwright-traces
          path: test-results/
          retention-days: 5
```
