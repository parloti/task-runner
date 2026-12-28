# Task Runner

- Node.js >=24; TypeScript ESM. Compiled CLI and declarations ship in `dist`.
- Graph policy belongs in `src/domain`; scheduling and ports in
  `src/application`; IO and processes in `src/infrastructure`; CLI parsing in
  `src/presentation`; composition in `src/bootstrap`.
- `src/domain/presets.ts` is an optional pure config constructor. It accepts
  complete caller-supplied task definitions and returns schema-compatible
  runner JSON; never discover packages, infer tools, choose scripts, or define
  workflow policy here.
- Use version-2 or version-3 package-local task definitions and readable
  local/qualified references, never serialized array identities or a separate
  entrypoint map. Version 3 lists group members in `subtasks`; `dependsOn`
  orders command tasks only. Omit empty dependencies; keep package pack as a
  direct npm command.
- One scheduler owns execution. Renderers consume events and never schedule
  commands or re-resolve prerequisites.
- Start at the requested task or group members. Command `dependsOn` only orders
  selected tasks; never pull earlier phases into direct commands or aliases.
  Groups must explicitly list every command they intend to run (`subtasks` in
  version 3, `dependsOn` in version 2).
- Consumers own package discovery, task-group policy, npm script definitions,
  and selection of direct npm wrappers. The runner consumes the resulting
  explicit config and never infers repository workflows.
- Persistent caching uses only caller-declared inputs, outputs, and environment;
  hash manifest contents without inspecting scripts or inferring dependencies.
  Preserve direct npm calls; `--no-cache` forces the selected runner plan and
  refreshes successful records. Never cache failed or cancelled work.
- Keep nested terminal progress presentation-only; use the validated plan for
  hierarchy and scheduler events for state. CI/non-TTY output must not animate.
- Qualify cross-workspace task labels as `<unique-package-suffix>:<task>`, using
  the full package path on suffix collisions; keep event identities and log
  paths as package paths.
- Concurrency and footer status counts concern command tasks only, never
  commandless groups. Group spinners/timers start only with their displayed
  subtree, not shared prerequisites owned by another group.
- Live progress uses colored status icons; respect `NO_COLOR` and `FORCE_COLOR=0`
  and keep plain output free of ANSI styling.
- Validate the complete graph before command side effects. Cancel only owned
  process trees, await cleanup, and preserve original errors and failed logs.
- Keep failure diagnostics tool-agnostic: record process evidence and host
  resource context without parsing tool output or treating exit codes, signals,
  or resource pressure as proof of the underlying cause.
- `npm test` runs tests. `npm run validate` is the full gate. Releases publish
  `@codeperfect/task-runner` through semantic-release on `main`; never publish
  manually. Keep the `task-runner` bin and keep pack archives out of `files`.
- E2E tests must tolerate concurrent validation: use source or isolated builds,
  not the repository's `dist`. Retry transient Windows fixture-cleanup errors
  with bounded retries and preserve subprocess failures if cleanup also fails.
- Current contracts: [.specs/SPEC.md](.specs/SPEC.md).
- Current structure: [.specs/ARCHITECTURE.md](.specs/ARCHITECTURE.md).

## Generated files

This section is managed by the repository tooling; edits inside it are
reverted on the next run.

The tooling generates and maintains the following files. Do not edit
them by hand; changes are overwritten on the next run:

- `.czrc`
- `.editorconfig`
- `.github/FUNDING.yml`
- `.github/ISSUE_TEMPLATE/bug_report.md`
- `.github/ISSUE_TEMPLATE/docs_request.md`
- `.github/ISSUE_TEMPLATE/feature_request.md`
- `.github/PULL_REQUEST_TEMPLATE/bug_fix.md`
- `.github/PULL_REQUEST_TEMPLATE/docs_update.md`
- `.github/PULL_REQUEST_TEMPLATE/feature.md`
- `.github/workflows/feature-pr.yml`
- `.github/workflows/release-pr.yml`
- `.github/workflows/release.yml`
- `.gitignore`
- `.husky/commit-msg`
- `.husky/post-merge`
- `.husky/pre-commit`
- `.nvmrc`
- `.prettierignore`
- `commitlint.config.ts`
- `eslint.config.ts`
- `lint-staged.config.ts`
- `patches/eslint-plugin-import-x+4.20.4.patch`
- `prettier.config.ts`
- `release.config.ts`
- `scripts/lint-staged.ts`
- `scripts/linux.ts`
- `scripts/nuke.ts`
- `stryker.config.json`
- `task-runner.json`
- `tsconfig.app.json`
- `tsconfig.base.json`
- `tsconfig.e2e.json`
- `tsconfig.json`
- `tsconfig.spec.json`
- `tsconfig.types.json`
- `typedoc.json`
- `vitest.config.e2e.ts`
- `vitest.config.ts`
- `vitest.setup.ts`

Managed `package.json` fields (`scripts`, `imports`, `exports`,
`engines`, and pinned dev dependencies) are rewritten by the tooling as well.

If you find a bug or incompatibility in a generated file, do not patch
the file. Report the problem to the user or the repository tooling
owner so the generator can be fixed instead.
