import { test } from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import plugin from "../src/index.ts"

type Hook = (event: any) => unknown

type Model = { providerID: string; id: string; variant?: string }

function fakeContext(answer: string | ((model: Model) => string)) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "permissionchecker-"))
  const hooks = new Map<string, Hook>()
  const disposed: string[] = []
  const prompts: string[] = []
  const asked: string[] = []
  const register = (domain: string) => async (name: string, callback: Hook) => {
    hooks.set(`${domain}.${name}`, callback)
    return { dispose: async () => void disposed.push(`${domain}.${name}`) }
  }
  const ctx = {
    location: { directory: "/home/dev/projects/app" },
    options: { models: ["claude-agent/haiku#low"], logFile: path.join(dir, "decisions.jsonl") },
    session: {
      get: async ({ sessionID }: { sessionID: string }) => {
        if (sessionID === "ses_main") return { agent: "builder" }
        if (sessionID === "ses_noperms") return { agent: "Build-NoPerms" }
        if (sessionID === "ses_noperms_sub") return { parentID: "ses_noperms", agent: "general" }
        if (sessionID === "ses_sub") {
          return {
            parentID: "ses_main",
            agent: "general",
            model: { providerID: "openrouter", id: "deepseek-v4.1-flash" },
          }
        }
        return { model: sessionID === "ses_1" ? { providerID: "openrouter", id: "deepseek-v4.1-flash" } : undefined }
      },
    },
    // As OpenCode answers it: the agent read carries a location beside the rules.
    agent: {
      get: async ({ agentID }: { agentID: string }) => ({
        location: { directory: "/home/dev/projects/app" },
        data: {
          permissions: ["builder", "Build-NoPerms"].includes(agentID)
            ? [{ action: "*", resource: "*", effect: "allow" as const }]
            : [],
        },
      }),
    },
    experimental: {
      generate: {
        text: async ({ prompt, model }: { prompt: string; model: Model }) => {
          prompts.push(prompt)
          asked.push(`${model.providerID}/${model.id}`)
          return { text: typeof answer === "function" ? answer(model) : answer }
        },
      },
    },
    tool: { hook: register("tool") },
    permission: { hook: register("permission") },
  }
  const cleanupDir = () => fs.rmSync(dir, { recursive: true, force: true })
  return { ctx, hooks, disposed, prompts, asked, cleanupDir, logFile: ctx.options.logFile }
}

test("the plugin judges a call with the command the agent wrote and logs the decision", async () => {
  const { ctx, hooks, prompts, cleanupDir, logFile } = fakeContext("ALLOW: builds the project")
  try {
    await plugin.setup(ctx as any)
    hooks.get("tool.execute.before")!({ id: "call_1", tool: "shell", input: { command: "npm run build" } })
    const event = {
      sessionID: "ses_1",
      action: "shell",
      resources: ["npm run build"],
      source: { type: "tool", messageID: "msg_1", id: "call_1" },
      effect: "ask",
    }
    await hooks.get("permission.evaluate")!(event)
    assert.equal(event.effect, "allow")
    assert.ok(prompts[0].includes("npm run build"))
    assert.equal(JSON.parse(fs.readFileSync(logFile, "utf8")).verdict, "allow")
  } finally {
    cleanupDir()
  }
})

test("the plugin asks the session's model when no configured model answers", async () => {
  const { ctx, hooks, asked, cleanupDir, logFile } = fakeContext((model) => {
    if (model.providerID === "claude-agent") throw new Error("usage limit reached")
    return "ALLOW: routine"
  })
  try {
    await plugin.setup(ctx as any)
    const event = {
      sessionID: "ses_1",
      action: "shell",
      resources: ["npm run build"],
      effect: "ask",
    }
    await hooks.get("permission.evaluate")!(event)
    assert.equal(event.effect, "allow")
    assert.deepEqual(asked, ["claude-agent/haiku", "openrouter/deepseek-v4.1-flash"])
    assert.equal(JSON.parse(fs.readFileSync(logFile, "utf8")).model, "openrouter/deepseek-v4.1-flash")
  } finally {
    cleanupDir()
  }
})

test("the plugin allows a subagent request the main session already allows", async () => {
  const { ctx, hooks, prompts, asked, cleanupDir, logFile } = fakeContext("ASK: should not get here")
  try {
    await plugin.setup(ctx as any)
    const event = { sessionID: "ses_sub", action: "shell", resources: ["npm run build"], effect: "ask" }
    await hooks.get("permission.evaluate")!(event)
    assert.equal(event.effect, "allow")
    assert.equal(event.message, "permissionchecker (no model): the main session (builder) does not ask for approval")
    assert.equal(prompts.length, 0)
    assert.deepEqual(asked, [])
    const logged = JSON.parse(fs.readFileSync(logFile, "utf8"))
    assert.equal(logged.model, undefined)
    assert.equal(logged.reason, "the main session (builder) does not ask for approval")
  } finally {
    cleanupDir()
  }
})

test("the plugin allows a subagent of Build-NoPerms to read .env", async () => {
  const { ctx, hooks, asked, cleanupDir } = fakeContext("ASK: should not get here")
  try {
    await plugin.setup(ctx as any)
    const event = { sessionID: "ses_noperms_sub", action: "read", resources: [".env"], effect: "ask" }
    await hooks.get("permission.evaluate")!(event)
    assert.equal(event.effect, "allow")
    assert.deepEqual(asked, [])
  } finally {
    cleanupDir()
  }
})

test("the plugin leaves the request with the user when checking fails unexpectedly", async () => {
  const { ctx, hooks, cleanupDir } = fakeContext("ALLOW: routine")
  try {
    await plugin.setup(ctx as any)
    const broken: { action: string; effect: string; message?: string } = { action: "shell", effect: "ask" }
    await hooks.get("permission.evaluate")!(broken)
    assert.equal(broken.effect, "ask")
    assert.match(broken.message ?? "", /permissionchecker: internal error/)
  } finally {
    cleanupDir()
  }
})

test("the plugin removes its hooks when it unloads", async () => {
  const { ctx, disposed, cleanupDir } = fakeContext("ALLOW: routine")
  try {
    const cleanup = await plugin.setup(ctx as any)
    await cleanup()
    assert.deepEqual(disposed.sort(), ["permission.evaluate", "tool.execute.after", "tool.execute.before"])
  } finally {
    cleanupDir()
  }
})
