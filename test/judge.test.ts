import { test } from "node:test"
import assert from "node:assert/strict"
import { judge } from "../src/judge.ts"

const haiku = { providerID: "claude-agent", id: "haiku", variant: "low" }
const luna = { providerID: "openai", id: "gpt-6-luna" }
const deepseek = { providerID: "openrouter", id: "deepseek-v4.1-flash" }

test("judge uses the first model that answers", async () => {
  const asked: string[] = []
  const result = await judge(
    async ({ model }) => {
      asked.push(model.id)
      return { text: "ALLOW: routine" }
    },
    [haiku, luna],
    "prompt",
    1000,
  )
  assert.deepEqual(asked, ["haiku"])
  assert.deepEqual(result, { verdict: "allow", reason: "routine", model: "claude-agent/haiku#low", errors: [] })
})

test("judge sends the prompt and the model to the provider", async () => {
  let received: unknown
  await judge(
    async (input) => {
      received = input
      return { text: "ASK: x" }
    },
    [haiku],
    "the prompt",
    1000,
  )
  assert.deepEqual(received, { prompt: "the prompt", model: haiku })
})

test("judge moves to the next model when one fails", async () => {
  const result = await judge(
    async ({ model }) => {
      if (model.id === "haiku") throw new Error("usage limit reached")
      return { text: "ASK: deletes outside the project" }
    },
    [haiku, luna],
    "prompt",
    1000,
  )
  assert.equal(result.verdict, "ask")
  assert.equal(result.model, "openai/gpt-6-luna")
  assert.deepEqual(result.errors, ["claude-agent/haiku#low: usage limit reached"])
})

test("judge moves to the next model when one takes too long", async () => {
  const result = await judge(
    ({ model }) => (model.id === "haiku" ? new Promise(() => {}) : Promise.resolve({ text: "ALLOW: routine" })),
    [haiku, luna],
    "prompt",
    20,
  )
  assert.equal(result.model, "openai/gpt-6-luna")
  assert.match(result.errors[0], /claude-agent\/haiku#low: timed out after 20 ms/)
})

test("judge moves to the next model when an answer is not recognised", async () => {
  const result = await judge(
    async ({ model }) => ({ text: model.id === "haiku" ? "Sure, looks fine" : "ALLOW: routine" }),
    [haiku, luna],
    "prompt",
    1000,
  )
  assert.equal(result.model, "openai/gpt-6-luna")
  assert.match(result.errors[0], /claude-agent\/haiku#low: unrecognised answer/)
})

test("judge leaves the decision to the user when no model answers", async () => {
  const result = await judge(
    async () => {
      throw new Error("down")
    },
    [haiku, luna],
    "prompt",
    1000,
  )
  assert.equal(result.verdict, "ask")
  assert.equal(result.reason, "no model answered")
  assert.equal(result.model, undefined)
  assert.equal(result.errors.length, 2)
})

test("judge asks the session model when every model in the chain fails", async () => {
  const asked: string[] = []
  const result = await judge(
    async ({ model }) => {
      asked.push(model.id)
      if (model.id === "deepseek-v4.1-flash") return { text: "ALLOW: routine" }
      throw new Error("usage limit reached")
    },
    [haiku, luna],
    "prompt",
    1000,
    async () => deepseek,
  )
  assert.deepEqual(asked, ["haiku", "gpt-6-luna", "deepseek-v4.1-flash"])
  assert.deepEqual(result, {
    verdict: "allow",
    reason: "routine",
    model: "openrouter/deepseek-v4.1-flash",
    errors: ["claude-agent/haiku#low: usage limit reached", "openai/gpt-6-luna: usage limit reached"],
  })
})

test("judge asks no session model while one in the chain answers", async () => {
  let resolved = false
  const result = await judge(
    async () => ({ text: "ALLOW: routine" }),
    [haiku],
    "prompt",
    1000,
    async () => {
      resolved = true
      return deepseek
    },
  )
  assert.equal(result.model, "claude-agent/haiku#low")
  assert.equal(resolved, false)
})

test("judge does not ask the session model twice when it is already in the chain", async () => {
  const asked: string[] = []
  const result = await judge(
    async ({ model }) => {
      asked.push(model.id)
      throw new Error("down")
    },
    [haiku, luna],
    "prompt",
    1000,
    async () => haiku,
  )
  assert.deepEqual(asked, ["haiku", "gpt-6-luna"])
  assert.equal(result.verdict, "ask")
  assert.equal(result.model, undefined)
})

test("judge leaves the decision to the user when the session model fails too", async () => {
  const result = await judge(
    async () => {
      throw new Error("down")
    },
    [haiku],
    "prompt",
    1000,
    async () => deepseek,
  )
  assert.equal(result.verdict, "ask")
  assert.equal(result.model, undefined)
  assert.deepEqual(result.errors, [
    "claude-agent/haiku#low: down",
    "openrouter/deepseek-v4.1-flash: down",
  ])
})

test("judge leaves the decision to the user when the session model cannot be read", async () => {
  const result = await judge(
    async () => {
      throw new Error("down")
    },
    [haiku],
    "prompt",
    1000,
    async () => {
      throw new Error("session not found")
    },
  )
  assert.equal(result.verdict, "ask")
  assert.deepEqual(result.errors, ["claude-agent/haiku#low: down", "session model: session not found"])
})
