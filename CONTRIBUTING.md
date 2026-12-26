# Contributing to Hydra Mesh Device Profiler

Use English for code, documentation, examples, pull requests and issues.

## Start locally

Use a full Git checkout with tags, Node 24, npm and Git. On Linux run

```sh
npm ci
npx playwright install --with-deps chromium firefox webkit
npm run build:example
npm run serve:example
```

Open [the demo](http://127.0.0.1:3000/). On Windows and macOS omit
`--with-deps`. Builds replace dist/ and site/. Use a separate checkout for timing runs.

## Make a change

1. Edit [src](src/) and add a focused regression test using the public API.
   Keep the worker, WASM and GPU workloads bounded. Preserve missing values.
2. Run `npm test`, `npx publint --strict`, `npm run test:mutation` and `npm audit`.
   Inspect [browser coverage](tests/README.md) and run [stress checks](scripts/README.md)
   for the relevant risks. Record seeds, operating system, engine and renderer.
3. Review the generated declarations, update the [API guide](docs/api.md) and
   [changelog](CHANGELOG.md). Keep generated bundles and local reports out of Git.
4. Follow [release and rollback](docs/releases.md). Report sensitive issues
   through the [security policy](SECURITY.md).
