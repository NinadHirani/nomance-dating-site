# CI workflow (pending push)

The GitHub Actions workflow lives at `.github/workflows/ci.yml`. Committing a
workflow file requires a GitHub credential with the `workflow` scope, which the
current fine-grained token does not have, so the file ships here until the
credential is updated or a maintainer adds it.

Content for `.github/workflows/ci.yml`:

```yaml
name: CI

on:
  pull_request:
  push:
    branches: [main]

jobs:
  verify:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 20
          cache: npm
      - run: npm ci
      - run: npm run lint
      - run: npx tsc --noEmit
      - run: npm test
      - run: npm run build
```
