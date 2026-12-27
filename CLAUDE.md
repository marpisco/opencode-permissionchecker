# opencode-permissionchecker

AGENTS.md is a symlink to this file. Edit CLAUDE.md only.

An OpenCode V2 plugin that reviews the permission requests the rules leave at `ask`. It asks cheap models, in order, for
`ALLOW` or `ASK`, approves routine work and leaves the rest to the user. Usage is in `README.md`, the reasons behind the
design in `docs/decisions.md`.

## Commands

- `npm test`
- `npm run eval -- <provider/model#variant> ...` (real model calls against a private OpenCode server, see `README.md`)

## Layout

- `src/index.ts`: plugin entry, connects OpenCode's hooks to the checker
- `src/checker.ts`: decides one request (main session shortcut, cache, models, log)
- `src/judge.ts`: asks the models in order
- `src/prompt.ts`: the prompt
- `src/paths.ts`: finds the paths in a command and works out where they are
- `src/permissions.ts`: whether the main session already allows a subagent's request
- `src/options.ts`, `src/log.ts`: options and the decision log

## Rules

- The plugin never denies, and every failure ends in `ask`. Only a clear `ALLOW` changes the effect.
- No dependencies. OpenCode loads `src/index.ts` as it is and Node 24 or later runs the tests with type stripping: use
  `import type`, `.ts` in imports, and no `enum`, `namespace` or parameter properties.
- After any change to `src/prompt.ts`, run the evaluation three times on the first model and once on the others. One run
  can miss a wrong approval. A case a model gets wrong goes into `scripts/eval-models.ts`.
- Never run the evaluation against the shared OpenCode service. Start a private one with `opencode serve --port`.
- OpenCode reloads a local plugin on every save in `src/`, so a half-done edit is already deciding permissions. Work in a
  git worktree and merge when it is done.
- Conventional Commits. No personal or machine details in the repo.
