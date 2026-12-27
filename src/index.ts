import os from "node:os"
import type { Evaluation } from "./checker.ts"
import { createChecker } from "./checker.ts"
import { appendDecision } from "./log.ts"
import type { ModelRef } from "./options.ts"
import { readOptions } from "./options.ts"
import type { Agents, Rule } from "./permissions.ts"
import { mainSessionAllows } from "./permissions.ts"

function agentRulesReader(agent: Context["agent"]): Agents {
  return {
    async get({ agentID }) {
      const answer = await agent.get({ agentID })
      // Unlike the session read, the agent read is not unwrapped: the rules sit inside `data`, beside a `location`.
      return answer.permissions ?? answer.data?.permissions
    },
  }
}

// Only the parts of the OpenCode plugin context this plugin uses (full types in @opencode/plugin),
// so the plugin needs no dependencies.
interface Registration {
  dispose(): Promise<void>
}

interface ToolEvent {
  id: string
  tool: string
  input: unknown
}

interface Context {
  location: { directory: string }
  options: unknown
  session: {
    get(input: { sessionID: string }): Promise<{
      model?: ModelRef
      parentID?: string
      agent?: string
      permissions?: readonly Rule[] | null
    }>
  }
  agent: {
    get(input: { agentID: string }): Promise<{
      permissions?: readonly Rule[] | null
      data?: { permissions?: readonly Rule[] | null } | null
    }>
  }
  experimental: {
    generate: { text(input: { prompt: string; model: ModelRef }): Promise<{ text: string }> }
  }
  tool: { hook(name: "execute.before" | "execute.after", callback: (event: ToolEvent) => void): Promise<Registration> }
  permission: { hook(name: "evaluate", callback: (event: Evaluation) => Promise<void>): Promise<Registration> }
}

export default {
  id: "opencode-permissionchecker",

  async setup(ctx: Context) {
    const options = readOptions(ctx.options, os.homedir())
    const checker = createChecker({
      options,
      projectDir: ctx.location.directory,
      home: os.homedir(),
      platform: process.platform,
      generate: (input) => ctx.experimental.generate.text(input),
      sessionModel: async (sessionID) => (await ctx.session.get({ sessionID })).model,
      mainSessionAllows: (input) => mainSessionAllows(ctx.session, agentRulesReader(ctx.agent), input, process.platform),
      log: (decision) => {
        try {
          appendDecision(options.logFile, decision)
        } catch {
          // A log that cannot be written must not hold up a permission check.
        }
      },
    })

    const registrations = [
      await ctx.tool.hook("execute.before", (event) => checker.rememberCall(event.id, { tool: event.tool, input: event.input })),
      await ctx.tool.hook("execute.after", (event) => checker.forgetCall(event.id)),
      await ctx.permission.hook("evaluate", async (event) => {
        try {
          await checker.evaluate(event)
        } catch (error) {
          // The effect is only changed after a verdict, so the request stays with the user.
          event.message = `permissionchecker: internal error (${error instanceof Error ? error.message : String(error)})`
        }
      }),
    ]

    return async () => {
      for (const registration of registrations) await registration.dispose()
    }
  },
}
