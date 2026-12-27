import type { Generate, Judgement } from "./judge.ts"
import { judge } from "./judge.ts"
import type { CheckerOptions, ModelRef } from "./options.ts"
import type { ToolCall } from "./prompt.ts"
import { buildPrompt, shellCommand } from "./prompt.ts"

/** The permission check OpenCode hands to the `evaluate` hook. */
export interface Evaluation {
  readonly sessionID: string
  readonly action: string
  readonly resources: readonly string[]
  readonly source?: { readonly type: string; readonly id: string }
  effect: "allow" | "ask" | "deny"
  message?: string
}

export interface Decision {
  time: string
  sessionID: string
  action: string
  resources: readonly string[]
  command?: string
  verdict: "allow" | "ask"
  reason: string
  model?: string
  cached: boolean
  /** Characters sent to the model, a measure of the review's cost; 0 when no model was asked. */
  promptChars: number
  errors: string[]
}

export interface CheckerDeps {
  options: CheckerOptions
  projectDir: string
  /** The user's home folder. */
  home: string
  platform: NodeJS.Platform
  generate: Generate
  /** The model the session uses, the last attempt when no configured model answers. */
  sessionModel?: (sessionID: string) => Promise<ModelRef | undefined>
  /** Why the main session already allows this request, when it does; a subagent inherits it. */
  mainSessionAllows?: (input: {
    sessionID: string
    action: string
    resources: readonly string[]
  }) => Promise<string | undefined>
  log: (decision: Decision) => void
  now?: () => number
}

// Longer commands are left to the user: cutting them could hide the part that matters.
const MAX_COMMAND_CHARS = 8_000
const LOG_COMMAND_CHARS = 500
// OpenCode sends no execute.after for an interrupted call, so the oldest ones are dropped.
const MAX_CALLS = 200
const MESSAGE_PREFIX = "permissionchecker"

export function createChecker(deps: CheckerDeps) {
  const { options } = deps
  const now = deps.now ?? Date.now
  const reuseMs = options.cacheMinutes * 60_000
  // Raw input of the calls that are running, by call ID: the permission check only carries the scanner's view.
  const calls = new Map<string, ToolCall>()
  const verdicts = new Map<string, { judgement: Judgement; at: number }>()

  async function decide(
    event: Evaluation,
    call: ToolCall | undefined,
  ): Promise<{ judgement: Judgement; cached: boolean; promptChars: number }> {
    // A call can need several permissions (external_directory, then shell): judge the call once. Sessions can share a
    // verdict: the input holds the working directory, and each project directory has its own checker.
    const key = call ? `${call.tool}\n${JSON.stringify(call.input)}` : `${event.action}\n${event.resources.join("\n")}`
    const previous = verdicts.get(key)
    if (previous && now() - previous.at < reuseMs) return { judgement: previous.judgement, cached: true, promptChars: 0 }

    const command = shellCommand(call)
    if (command !== undefined && command.length > MAX_COMMAND_CHARS) {
      const reason = `command too long to review (${command.length} characters)`
      return { judgement: { verdict: "ask", reason, errors: [] }, cached: false, promptChars: 0 }
    }

    const prompt = buildPrompt({
      action: event.action,
      resources: event.resources,
      call,
      projectDir: deps.projectDir,
      home: deps.home,
      platform: deps.platform,
      trustedPaths: options.trustedPaths,
      approvedCommands: options.approvedCommands,
    })
    const sessionModel = deps.sessionModel
    const judgement = await judge(
      deps.generate,
      options.models,
      prompt,
      options.timeoutMs,
      sessionModel ? () => sessionModel(event.sessionID) : undefined,
    )
    for (const [entry, value] of verdicts) if (now() - value.at >= reuseMs) verdicts.delete(entry)
    if (judgement.model) verdicts.set(key, { judgement, at: now() })
    return { judgement, cached: false, promptChars: prompt.length }
  }

  /** The main session answers first: a subagent of a session without approvals is not asked again. */
  async function inheritedAllow(event: Evaluation): Promise<{ judgement?: Judgement; error?: string }> {
    const mainSessionAllows = deps.mainSessionAllows
    if (!mainSessionAllows) return {}
    try {
      const reason = await mainSessionAllows({ sessionID: event.sessionID, action: event.action, resources: event.resources })
      return reason ? { judgement: { verdict: "allow", reason, errors: [] } } : {}
    } catch (error) {
      return { error: `main session: ${error instanceof Error ? error.message : String(error)}` }
    }
  }

  return {
    rememberCall(id: string, call: ToolCall): void {
      calls.set(id, call)
      if (calls.size > MAX_CALLS) calls.delete(calls.keys().next().value!)
    },

    forgetCall(id: string): void {
      calls.delete(id)
    },

    async evaluate(event: Evaluation): Promise<void> {
      if (event.effect !== "ask") return
      const call = event.source ? calls.get(event.source.id) : undefined
      // Before the cache, which sessions share: this answer belongs to one session only.
      const inherited = await inheritedAllow(event)
      if (!inherited.judgement && !options.actions.includes(event.action)) return
      const { judgement, cached, promptChars } = inherited.judgement
        ? { judgement: inherited.judgement, cached: false, promptChars: 0 }
        : await decide(event, call)
      const errors = cached ? [] : judgement.errors
      if (judgement.verdict === "allow") event.effect = "allow"
      event.message = `${MESSAGE_PREFIX} (${judgement.model ?? "no model"}): ${judgement.reason}`
      deps.log({
        time: new Date(now()).toISOString(),
        sessionID: event.sessionID,
        action: event.action,
        resources: event.resources,
        command: shellCommand(call)?.slice(0, LOG_COMMAND_CHARS),
        verdict: judgement.verdict,
        reason: judgement.reason,
        model: judgement.model,
        cached,
        promptChars,
        // The lookup error rides along with the decision, so a broken shortcut is visible in the log.
        errors: inherited.error ? [inherited.error, ...errors] : errors,
      })
    },
  }
}
