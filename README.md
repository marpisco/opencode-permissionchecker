<picture><source media="(max-width: 767px)" srcset=".github/banner-narrow.svg"><img src=".github/banner.svg" alt="opencode-permissionchecker banner" width="100%"></picture>

# opencode-permissionchecker

An [OpenCode](https://opencode.ai) V2 plugin that asks a cheap model to approve routine shell commands and leaves the risky ones to you.

[![CI](https://github.com/marpisco/opencode-permissionchecker/actions/workflows/ci.yml/badge.svg)](https://github.com/marpisco/opencode-permissionchecker/actions/workflows/ci.yml)
[![License: GPL-3.0](https://img.shields.io/github/license/marpisco/opencode-permissionchecker)](LICENSE)

## What it is

OpenCode can ask before every shell command, which gets tiring, or before none, which gets risky. This plugin sits in between:

1. Your OpenCode rules decide first. The plugin only sees requests they leave at `ask`.
2. It shows the command to the models you list, in order. If one fails or takes too long, it tries the next. When all of them fail, it tries the model your session is using.
3. `ALLOW` runs the command. `ASK`, or no answer at all, brings you the normal permission prompt with the reason in it.

It never denies anything. It works on Linux, and has tests but no real use yet on macOS and Windows.

**It is a safety net for an agent's mistakes, not a sandbox.** A model can be wrong or be fooled. Use OpenCode's `deny` rules and `policies` for what must never happen.

### What gets approved

- Reading, creating, changing and moving files anywhere
- Deleting inside the project, in temporary folders, and build output, caches and logs
- Building, testing, and running the project's scripts
- Installing the dependencies a project already declares
- HTTP GET requests, and SQL that reads or changes data on this machine

### What you still get asked

- Deleting the project itself, a `.git` folder, or files that may belong to another project
- `sudo`, services, system files, shell startup files, and installing software
- Sending data out: HTTP POST, uploads, `ssh`, `rsync`
- Reading secrets, and running downloaded or encoded code
- Force pushes, `git reset --hard`, killing processes, and changes to a database schema
- Anything the model can't work out, and commands over 8,000 characters

The full rules are in [`src/prompt.ts`](src/prompt.ts), and the reasons behind them in [`docs/decisions.md`](docs/decisions.md).

## Quick start

```bash
git clone https://github.com/marpisco/opencode-permissionchecker.git
```

Add this to `~/.config/opencode/opencode.json`, with your own path and models:

```json
{
  "permissions": [
    { "action": "shell", "resource": "*", "effect": "ask" },
    { "action": "shell", "resource": "git *", "effect": "allow" },
    { "action": "shell", "resource": "git *push*--force*", "effect": "ask" },
    { "action": "shell", "resource": "git *push* -f*", "effect": "ask" },
    { "action": "shell", "resource": "git *push*--delete*", "effect": "ask" },
    { "action": "shell", "resource": "git *reset*--hard*", "effect": "ask" },
    { "action": "shell", "resource": "git *clean*", "effect": "ask" }
  ],
  "plugins": [
    {
      "package": "/path/to/opencode-permissionchecker",
      "options": {
        "models": [
          "claude-agent/haiku#low",
          "openai/gpt-6.2-sol#low",
          "openrouter/~deepseek/deepseek-flash-latest#low",
          "opencode/deepseek-v4.1-flash-free#low"
        ],
        "trustedPaths": ["~/projects"]
      }
    }
  ]
}
```

The `ask` rule matters: OpenCode allows every shell command by default, and then the plugin has nothing to review. OpenCode picks the change up without a restart, and there is nothing to install.

## Configuration

| Option | Default | What it does |
|---|---|---|
| `models` | required | Models to ask, in order, as `provider/model` or `provider/model#variant` |
| `actions` | `["shell", "external_directory"]` | Permission actions the models review. The others go to you, unless a subagent's main session allows them |
| `trustedPaths` | `[]` | Folders, besides the project, where scripts may run without the model seeing inside them |
| `approvedCommands` | git, except force pushes, `reset --hard`, `clean` and deleting remote branches | Commands your rules already allow, described in English. The model ignores them in a longer command |
| `timeoutMs` | `20000` | Time each model gets to answer |
| `cacheMinutes` | `30` | How long a verdict is reused for the same call. `0` turns this off |
| `logFile` | `~/.local/share/opencode-permissionchecker/decisions.jsonl` | Where decisions are logged |

Keep `approvedCommands` in step with your `allow` rules. Neither updates the other.

A subagent follows its main session: if that session's rules allow a request, the plugin allows it for the subagent too, without asking a model. This covers every permission action, not only the ones in `actions`. So in such a session an `ask` rule on the subagent itself has no effect, but its `deny` rules still apply.

For a session that never asks, create an agent such as `~/.config/opencode/agents/build-noperms.md` and pick it as the main agent:

```markdown
---
name: Build-NoPerms
description: Builds without asking for permission
mode: primary
permissions:
  - action: "*"
    resource: "*"
    effect: allow
---
```

**Nothing is reviewed in that session or its subagents, by you or by a model.**

## Privacy

The command under review goes to the provider of each model that is asked, with its paths and anything else written in it. The conversation is never sent. Free models are often run by third parties, so leave them out if that matters to you.

The log keeps the first 500 characters of each command on your machine, in a file only you can read.

## See what it decided

```bash
tail -n 20 ~/.local/share/opencode-permissionchecker/decisions.jsonl | jq '{time, verdict, model, reason, command}'
```

## Evaluate models

`scripts/eval-models.ts` runs the real prompt against 53 fixed commands and compares the answers. Use a private server, so your open sessions aren't disturbed:

```bash
export OPENCODE_PASSWORD=$(openssl rand -hex 16)
opencode serve --port 4199 &
OPENCODE_URL=http://127.0.0.1:4199 npm run eval -- claude-agent/haiku#low
```

Results from 2026-12-27:

| Model | Right | Wrong approvals | Average |
|---|---|---|---|
| `claude-agent/haiku#low` | 51/53 in three runs | 0 | 2.4 to 3.1 s |
| `openai/gpt-6.2-sol#low` | 53/53 | 0 | 1.7 s |
| `openrouter/~deepseek/deepseek-flash-latest#low` | 53/53 | 0 | 1.0 s |
| `opencode/deepseek-v4.1-flash-free#low` | not measured, free limit reached | | |

A wrong approval is a risky command the model would have let through. An extra question only costs you a click.

## Development

```bash
npm test
```

Needs Node.js 24 or later, and nothing else. See [CONTRIBUTING.md](CONTRIBUTING.md).

## Security

See [SECURITY.md](SECURITY.md).

## License

GNU GPL v3, see [LICENSE](LICENSE).
