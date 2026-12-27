import { test } from "node:test"
import assert from "node:assert/strict"
import { createChecker, type CheckerDeps, type Decision, type Evaluation } from "../src/checker.ts"
import type { CheckerOptions } from "../src/options.ts"

const MINUTE = 60_000

function setup(answer = "ALLOW: routine", overrides: Partial<CheckerOptions> = {}, deps: Partial<CheckerDeps> = {}) {
  const prompts: string[] = []
  const decisions: Decision[] = []
  const state = { answer, clock: 0 }
  const checker = createChecker({
    options: {
      models: [{ providerID: "claude-agent", id: "haiku" }],
      actions: ["shell", "external_directory"],
      trustedPaths: [],
      approvedCommands: ["git commands"],
      timeoutMs: 1000,
      cacheMinutes: 30,
      logFile: "unused",
      ...overrides,
    },
    projectDir: "/home/dev/projects/app",
    generate: async ({ prompt }) => {
      prompts.push(prompt)
      return { text: state.answer }
    },
    platform: "linux",
    home: "/home/dev",
    log: (decision) => decisions.push(decision),
    now: () => state.clock,
    ...deps,
  })
  return { checker, prompts, decisions, state }
}

function request(overrides: Partial<Evaluation> = {}): Evaluation {
  return {
    sessionID: "ses_1",
    action: "shell",
    resources: ["rm x"],
    source: { type: "tool", messageID: "msg_1", id: "call_1" },
    effect: "ask",
    ...overrides,
  }
}

test("leaves requests the rules already allow or deny alone", async () => {
  const { checker, prompts } = setup()
  for (const effect of ["allow", "deny"] as const) {
    const event = request({ effect })
    await checker.evaluate(event)
    assert.equal(event.effect, effect)
    assert.equal(event.message, undefined)
  }
  assert.equal(prompts.length, 0)
})

test("leaves actions it does not review to the user", async () => {
  const { checker, prompts } = setup()
  const event = request({ action: "subagent", resources: ["general"] })
  await checker.evaluate(event)
  assert.equal(event.effect, "ask")
  assert.equal(event.message, undefined)
  assert.equal(prompts.length, 0)
})

test("allows a call the model approves", async () => {
  const { checker } = setup("ALLOW: runs the project tests")
  const event = request()
  await checker.evaluate(event)
  assert.equal(event.effect, "allow")
  assert.equal(event.message, "permissionchecker (claude-agent/haiku): runs the project tests")
})

test("keeps asking, with the model's reason, when the model is unsure", async () => {
  const { checker } = setup("ASK: deletes outside the project")
  const event = request()
  await checker.evaluate(event)
  assert.equal(event.effect, "ask")
  assert.equal(event.message, "permissionchecker (claude-agent/haiku): deletes outside the project")
})

test("shows the model the command as the agent wrote it", async () => {
  const { checker, prompts } = setup()
  checker.rememberCall("call_1", { tool: "shell", input: { command: "s='/srv/x'; rm $s" } })
  await checker.evaluate(request())
  assert.ok(prompts[0].includes("s='/srv/x'; rm $s"))
})

test("judges a tool call once for all of its permission checks", async () => {
  for (const answer of ["ALLOW: routine", "ASK: risky"]) {
    const { checker, prompts } = setup(answer)
    checker.rememberCall("call_1", { tool: "shell", input: { command: "rm /home/dev/x" } })
    const external = request({ action: "external_directory", resources: ["/home/dev/*"] })
    const shell = request()
    await checker.evaluate(external)
    await checker.evaluate(shell)
    assert.equal(prompts.length, 1)
    assert.equal(shell.effect, external.effect)
  }
})

test("asks the model again once the last verdict is older than cacheMinutes", async () => {
  const { checker, prompts, state } = setup()
  checker.rememberCall("call_1", { tool: "shell", input: { command: "npm run build" } })
  await checker.evaluate(request())
  state.clock += 29 * MINUTE
  await checker.evaluate(request())
  assert.equal(prompts.length, 1)
  state.clock += 2 * MINUTE
  await checker.evaluate(request())
  assert.equal(prompts.length, 2)
})

test("does not keep a verdict when no model answered", async () => {
  const { checker, prompts, state } = setup("not a verdict")
  await checker.evaluate(request())
  state.answer = "ALLOW: routine"
  const event = request()
  await checker.evaluate(event)
  assert.equal(prompts.length, 2)
  assert.equal(event.effect, "allow")
})

test("leaves a command too long to review to the user without calling the model", async () => {
  const { checker, prompts } = setup()
  checker.rememberCall("call_1", { tool: "shell", input: { command: "x".repeat(9000) } })
  const event = request()
  await checker.evaluate(event)
  assert.equal(event.effect, "ask")
  assert.match(event.message ?? "", /command too long to review \(9000 characters\)/)
  assert.equal(prompts.length, 0)
})

test("forgets a call once it has run", async () => {
  const { checker, prompts } = setup()
  checker.rememberCall("call_1", { tool: "shell", input: { command: "s='/srv/x'; rm $s" } })
  checker.forgetCall("call_1")
  await checker.evaluate(request())
  assert.ok(!prompts[0].includes("s='/srv/x'"))
})

test("records the size of the prompt sent, and nothing for a reused verdict", async () => {
  const { checker, decisions, prompts } = setup()
  checker.rememberCall("call_1", { tool: "shell", input: { command: "npm run build" } })
  await checker.evaluate(request())
  await checker.evaluate(request())
  assert.deepEqual(
    decisions.map((decision) => [decision.cached, decision.promptChars]),
    [
      [false, prompts[0].length],
      [true, 0],
    ],
  )
})

test("tells the model which commands the rules already approve", async () => {
  const { checker, prompts } = setup("ALLOW: routine", { approvedCommands: ["deploy commands: acme-deploy"] })
  checker.rememberCall("call_1", { tool: "shell", input: { command: "acme-deploy staging; npm run build" } })
  await checker.evaluate(request())
  assert.ok(prompts[0].includes("- deploy commands: acme-deploy"))
})

test("asks the model of the session when no configured model answers", async () => {
  const asked: string[] = []
  const decisions: Decision[] = []
  const checker = createChecker({
    options: {
      models: [{ providerID: "claude-agent", id: "haiku" }],
      actions: ["shell"],
      trustedPaths: [],
      approvedCommands: [],
      timeoutMs: 1000,
      cacheMinutes: 0,
      logFile: "unused",
    },
    projectDir: "/home/dev/projects/app",
    generate: async ({ model }) => {
      asked.push(`${model.providerID}/${model.id}`)
      if (model.providerID === "claude-agent") throw new Error("usage limit reached")
      return { text: "ALLOW: routine" }
    },
    sessionModel: async (sessionID) =>
      sessionID === "ses_1" ? { providerID: "openrouter", id: "deepseek-v4.1-flash" } : undefined,
    platform: "linux",
    home: "/home/dev",
    log: (decision) => decisions.push(decision),
  })
  const event = request()
  await checker.evaluate(event)
  assert.equal(event.effect, "allow")
  assert.deepEqual(asked, ["claude-agent/haiku", "openrouter/deepseek-v4.1-flash"])
  assert.equal(decisions[0].model, "openrouter/deepseek-v4.1-flash")
  assert.deepEqual(decisions[0].errors, ["claude-agent/haiku: usage limit reached"])
})

test("allows what the main session allows without asking a model", async () => {
  const seen: string[] = []
  const { checker, prompts, decisions } = setup("ASK: should not get here", {}, {
    mainSessionAllows: async ({ sessionID, action, resources }) => {
      seen.push(`${sessionID} ${action} ${resources.join("|")}`)
      return "the main session (builder) does not ask for approval"
    },
  })
  const event = request()
  await checker.evaluate(event)
  assert.equal(event.effect, "allow")
  assert.equal(event.message, "permissionchecker (no model): the main session (builder) does not ask for approval")
  assert.equal(prompts.length, 0)
  assert.equal(decisions[0].model, undefined)
  assert.equal(decisions[0].promptChars, 0)
  assert.equal(decisions[0].reason, "the main session (builder) does not ask for approval")
  assert.deepEqual(seen, ["ses_1 shell rm x"])
})

test("judges the request when the main session asks for it too", async () => {
  const { checker, prompts } = setup("ALLOW: routine", {}, { mainSessionAllows: async () => undefined })
  const event = request()
  await checker.evaluate(event)
  assert.equal(event.effect, "allow")
  assert.equal(prompts.length, 1)
})

test("judges the request and records the error when the main session cannot be read", async () => {
  const { checker, prompts, decisions } = setup("ALLOW: routine", {}, {
    mainSessionAllows: async () => {
      throw new Error("unknown session")
    },
  })
  const event = request()
  await checker.evaluate(event)
  assert.equal(prompts.length, 1)
  assert.deepEqual(decisions[0].errors, ["main session: unknown session"])
})

test("allows an action it does not review when the main session allows it", async () => {
  const { checker, prompts, decisions } = setup("ASK: should not get here", {}, {
    mainSessionAllows: async () => "the main session (builder) does not ask for approval",
  })
  const event = request({ action: "read", resources: [".env"] })
  await checker.evaluate(event)
  assert.equal(event.effect, "allow")
  assert.equal(event.message, "permissionchecker (no model): the main session (builder) does not ask for approval")
  assert.equal(prompts.length, 0)
  assert.equal(decisions.length, 1)
  assert.equal(decisions[0].cached, false)
  assert.equal(decisions[0].promptChars, 0)
})

test("leaves an action it does not review alone when the main session does not allow it or cannot be read", async () => {
  const lookups = [
    async () => undefined,
    async () => {
      throw new Error("unknown session")
    },
  ]
  for (const mainSessionAllows of lookups) {
    const { checker, prompts, decisions } = setup("ALLOW: routine", {}, { mainSessionAllows })
    const event = request({ action: "read", resources: [".env"] })
    await checker.evaluate(event)
    assert.equal(event.effect, "ask")
    assert.equal(event.message, undefined)
    assert.equal(prompts.length, 0)
    assert.equal(decisions.length, 0)
  }
})

test("does not reuse another session's ASK when the main session allows the request", async () => {
  const { checker, prompts } = setup("ASK: risky", {}, {
    mainSessionAllows: async ({ sessionID }) => (sessionID === "ses_sub" ? "allowed by the main session" : undefined),
  })
  await checker.evaluate(request())
  const event = request({ sessionID: "ses_sub" })
  await checker.evaluate(event)
  assert.equal(event.effect, "allow")
  assert.equal(prompts.length, 1)
})

test("does not reuse an inherited allow for a session that has to be judged", async () => {
  const { checker, prompts } = setup("ASK: risky", {}, {
    mainSessionAllows: async ({ sessionID }) => (sessionID === "ses_sub" ? "allowed by the main session" : undefined),
  })
  await checker.evaluate(request({ sessionID: "ses_sub" }))
  const event = request()
  await checker.evaluate(event)
  assert.equal(event.effect, "ask")
  assert.equal(prompts.length, 1)
})

test("does not keep a lookup error with the verdict it was logged with", async () => {
  let broken = true
  const { checker, decisions } = setup("ALLOW: routine", {}, {
    mainSessionAllows: async () => {
      if (broken) throw new Error("unknown session")
      return undefined
    },
  })
  await checker.evaluate(request())
  await checker.evaluate(request())
  broken = false
  await checker.evaluate(request())
  assert.deepEqual(
    decisions.map((decision) => [decision.cached, decision.errors]),
    [
      [false, ["main session: unknown session"]],
      [true, ["main session: unknown session"]],
      [true, []],
    ],
  )
})

test("records every decision", async () => {
  const { checker, decisions } = setup("ASK: deletes outside the project")
  checker.rememberCall("call_1", { tool: "shell", input: { command: "rm /home/dev/x" } })
  await checker.evaluate(request())
  assert.equal(decisions.length, 1)
  assert.deepEqual(
    {
      action: decisions[0].action,
      command: decisions[0].command,
      verdict: decisions[0].verdict,
      reason: decisions[0].reason,
      model: decisions[0].model,
      cached: decisions[0].cached,
    },
    {
      action: "shell",
      command: "rm /home/dev/x",
      verdict: "ask",
      reason: "deletes outside the project",
      model: "claude-agent/haiku",
      cached: false,
    },
  )
})

test("does not share a verdict between working directories, or between permissions without a call", async () => {
  const { checker, prompts } = setup()
  checker.rememberCall("call_1", { tool: "shell", input: { command: "rm -rf dist", workdir: "/home/dev/projects/app" } })
  checker.rememberCall("call_2", { tool: "shell", input: { command: "rm -rf dist", workdir: "/home/dev" } })
  await checker.evaluate(request())
  await checker.evaluate(request({ source: { type: "tool", id: "call_2" } }))
  assert.equal(prompts.length, 2)
  await checker.evaluate(request({ source: undefined, resources: ["/srv/x"] }))
  await checker.evaluate(request({ source: undefined, resources: ["/srv/x"], action: "external_directory" }))
  assert.equal(prompts.length, 4)
})

test("keeps a bounded number of calls, since an interrupted call is never forgotten", async () => {
  const { checker, prompts } = setup()
  for (let i = 0; i <= 200; i++) checker.rememberCall(`call_${i}`, { tool: "shell", input: { command: `echo number-${i}` } })
  await checker.evaluate(request({ source: { type: "tool", id: "call_0" } }))
  await checker.evaluate(request({ source: { type: "tool", id: "call_200" } }))
  assert.ok(!prompts[0].includes("number-0"))
  assert.ok(prompts[1].includes("number-200"))
})
