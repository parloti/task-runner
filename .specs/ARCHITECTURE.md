# Architecture

| Component            | Ownership                                                                                              | Dependencies                          |
| -------------------- | ------------------------------------------------------------------------------------------------------ | ------------------------------------- |
| `src/domain`         | Task/config/event contracts, graph compilation, readable task names, and optional preset construction  | `ts-brand`                            |
| `src/application`    | Scheduler, executor/cache/concurrency ports, cache-scope selection, and run options                    | Domain                                |
| `src/infrastructure` | Config parsing, processes, resource sampling, npm CLI discovery, file fingerprints, records, and locks | Application, domain, and Node         |
| `src/presentation`   | CLI arguments, nested progress view, terminal redraw                                                   | Application, domain, Node, log-update |
| `src/bootstrap`      | Runtime composition, logging, signals, executable                                                      | All layers                            |
| `tests/e2e`          | Real subprocess and consumer behavior                                                                  | Public/runtime boundaries             |

- Version-2 and version-3 package-local JSON is validated at the IO boundary,
  including optional runner defaults. Bootstrap combines configured defaults with explicit
  CLI values before presentation starts; runtime defaults are also applied by
  the library runner, including cache bypass. Graph compilation resolves
  local and qualified references into one graph with canonical readable IDs
  (root names or
  `<package>#<task>`). No serialized arrays or entrypoint map.
- The runner reads the explicit config and does not inspect package manifests.
  npm command execution is delegated to the configured npm CLI invocation,
  including `--if-present` for optional tasks.
- Graph task IDs become nominal `TaskId` values after reference validation.
- Graph selection recursively expands commandless groups but stops at commands.
  Version 2 reads group membership from `dependsOn`; version 3 reads it from
  `subtasks` and reserves `dependsOn` for command ordering. After selection,
  command dependencies are retained only when their targets are selected.
  Groups explicitly list their members; aliases use the same rule.
- A single scheduler admits ready leaf commands and owns cancellation/state.
- The scheduler uses a concurrency-controller port to wake when an adaptive
  command limit changes. Infrastructure samples host CPU/memory and Linux
  cgroup v1/v2 limits; fixed numeric limits do not start the adaptive sampler.
- Independent selected work remains eligible after failure by default outside
  CI. CI defaults to fail-fast; `keepGoing: false` also stops admission and
  cancels active work. Dependents of failed tasks are blocked in either mode.
- Prior failed command targets receive retry priority only when they are
  already in the requested graph. The scheduler prioritizes those selected
  targets and their selected prerequisites without creating a second execution
  path.
- Ready-task admission order is randomized by default (`random` option,
  `--random`/`--no-random`, `defaults.random`); `random: false` restores graph
  order. Shuffling never bypasses `dependsOn` gating or retry priority.
- Caller-declared `CacheDefinition` values survive config parsing, preset
  construction, and graph compilation. Application cache planning checks outer
  groups first and marks selected members reusable without changing task
  selection or dependency ordering. `cached` is a successful terminal state
  distinct from new execution. Completed checkpoints are persisted after owned
  commands settle; cache failures remain unsuccessful and retain command errors.
- Infrastructure hashes explicit input/output files and named environment
  values; no manifest interpretation or dependency discovery is involved.
  Input snapshots optionally use Git's ignore decisions while retaining tracked
  files; file contents are streamed into their digests.
  `temp/task-runner/cache` contains atomic successful-result records independently
  of transient logs. Bootstrap injects this adapter, and `noCache` or CI mode
  bypasses reads while refreshing successful results. No artifact archive or
  remote cache exists.
- Infrastructure stores failed task IDs from the latest completed run in a
  config-scoped record under `temp/task-runner/cache`; locked, timestamp-ordered
  updates keep overlapping runs from replacing newer results. Bootstrap
  considers only still-configured command IDs already in the requested graph;
  it does not add out-of-plan tasks. Application scheduling prioritizes those
  selected retries with their selected prerequisites.
  Globby performs dot-inclusive discovery behind the fingerprint adapter.
- Process adapters implement npm/shell execution, tree termination, and streams.
- The executor's optional diagnostics callback supplies observed process
  lifecycle evidence and bounded host resource samples to the scheduler.
  Infrastructure owns sampling and process observations; application owns
  cancellation origins and attaches diagnostics to terminal task events.
  Bootstrap adds runner context and bounded structured error serialization
  to JSONL without changing the existing readable error message.
  No adapter identifies tools or interprets their output or report formats.
- Domain execution errors distinguish expected command failure/cancellation.
  The CLI prints concise command failures; cancellation retains status without
  error diagnostics. Infrastructure owns safe timestamp/task/PID log paths;
  bootstrap clears stale logs only when no other invocation is active and keeps
  UUID-correlated event streams separate in the shared log folder.
- `qualifiedTaskName` derives a unique package suffix from configured package
  paths and falls back to the full path on collisions. Bootstrap supplies those
  paths to the process adapter and CLI progress display; event identities and
  log paths retain full package paths.
- Outside CI, CLI progress and library subscribers receive the same scheduler
  events. CI omits the CLI progress subscriber.
- `onPlan` delivers the selected validated graph before execution; `onEvent`
  delivers state transitions. The presentation-only view deduplicates shared
  tasks and groups prerequisites without interpreting shell commands. Prior
  failed tasks receive priority only when they are already in the requested
  graph; they do not add work outside the selected task plan.
- Presentation tracks group wall-clock durations from the first activity in
  their owned display subtree, sums command durations for group real time, and
  freezes both values at terminal events. A started group presents `running`
  while a displayed command descendant runs and `waiting` otherwise. Shared
  work displayed elsewhere does not activate a waiting group. Scheduler events
  and command execution timing remain unchanged.
- `log-update` redraws interactive stderr with terminal wrapping/resize support.
  Presentation owns the animation timer, not task promises or cancellation.
  Live redraw is viewport-limited; final persistence uses the configured task
  cap without terminal-height clipping.
  CI omits runner progress output and streams child output directly; non-TTY
  and dumb terminals use plain event output.
- Opt-in `ScrollView` owns alternate-screen drawing, wrapped viewport lines,
  keyboard/SGR mouse input, and terminal restoration. Bootstrap wires raw-mode
  Ctrl+C to the existing cancellation handler; scheduling stays unchanged.
- Node's `styleText` colors live status icons; presentation applies color opt-outs
  and leaves scheduler events, labels, and plain output unstyled.
- Listr2 is not a dependency; rendering never introduces a second scheduler.
- The optional config constructor accepts complete task definitions from its
  caller and returns schema-compatible version-3 JSON. It does not create
  repository-specific scripts, task groups, or package inventories.
- Preset construction lives in `src/domain/presets.ts` and depends only on
  domain config types, so it follows the existing domain boundary.
- The package exports compiled JavaScript, declarations, optional presets, and
  a JSON schema. Production consumers do not resolve TypeScript source.
- ESLint enforces inward imports for domain/application; preset construction
  lives within the domain boundary and follows its dependency rule.
