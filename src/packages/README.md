# Packages (`src/packages/`)

Every package under `src/packages/` is a **deep module**: rich behavior behind minimal root entry points.

## Layout

```text
src/packages/
  <name>/
    index.ts        <- public entry point (root files are public)
    lib/            <- private implementation (unreachable from outside)
    tests/          <- co-located tests + fixtures (imports only root entry points)
```

Do not create barrel `index.ts` files that blindly `export *` an entire subtree. Keep entry points small and explicit, and expose multiple narrow entry points (such as `host/index.ts`, `host/tools.ts`, `host/commands.ts`, or `client/index.ts`, `client/preview.ts`) instead of widening one entry point.

## Boundary Rules

Enforced by `.dependency-cruiser.cjs` via `pnpm run lint:boundaries`:

1. **Entry-point boundary from app**: code outside `src/packages/` may import only root files of a package, never anything inside subfolders.
2. **Entry-point boundary across packages**: files inside a package import each other freely, but reach other packages only through root entry points.
3. **Tests through entry points**: files in `<pkg>/tests/` may import any package's root entry points and their own `tests/` fixtures, never any package's subfolders (not even their own `lib/`).
4. **No cycles & strict layering**: `protocol` is a leaf package; `client` never imports Node packages (`board`, `wake`, `workspace`, `swarm`, `host`); Node packages never import `client`.
5. **Client internal layering (`client/lib/`)**: one-way dependencies `domain/` (framework-free) -> `state/` -> `primitives/` -> `views/` -> `dsh/`, with `playground/` isolated from `client/index.ts` and `lib/dsh/`.
