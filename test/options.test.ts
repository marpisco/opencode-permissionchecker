import { test } from "node:test"
import assert from "node:assert/strict"
import path from "node:path"
import { modelLabel, parseModelRef, readOptions } from "../src/options.ts"

const home = path.resolve("home-for-tests")

test("parseModelRef splits provider, model and variant", () => {
  assert.deepEqual(parseModelRef("claude-agent/haiku#low"), { providerID: "claude-agent", id: "haiku", variant: "low" })
})

test("parseModelRef leaves the variant out when there is none", () => {
  assert.deepEqual(parseModelRef("openai/gpt-6-luna"), { providerID: "openai", id: "gpt-6-luna" })
})

test("parseModelRef keeps the slashes that belong to the model id", () => {
  assert.deepEqual(parseModelRef("openrouter/qwen/qwen4-max"), { providerID: "openrouter", id: "qwen/qwen4-max" })
})

test("parseModelRef rejects a reference without a provider", () => {
  assert.throws(() => parseModelRef("haiku"), /provider\/model/)
})

test("modelLabel writes a model back the way the config names it", () => {
  assert.equal(modelLabel({ providerID: "claude-agent", id: "haiku", variant: "low" }), "claude-agent/haiku#low")
  assert.equal(modelLabel({ providerID: "openai", id: "gpt-6-luna" }), "openai/gpt-6-luna")
})

test("readOptions needs at least one model", () => {
  assert.throws(() => readOptions({}, home), /options\.models/)
  assert.throws(() => readOptions({ models: [] }, home), /options\.models/)
})

test("readOptions fills in the defaults", () => {
  const options = readOptions({ models: ["claude-agent/haiku"] }, home)
  assert.deepEqual(options.models, [{ providerID: "claude-agent", id: "haiku" }])
  assert.deepEqual(options.actions, ["shell", "external_directory"])
  assert.deepEqual(options.trustedPaths, [])
  assert.deepEqual(options.approvedCommands, ["git commands, except force pushes, git reset --hard, git clean and deleting remote branches"])
  assert.equal(options.timeoutMs, 20_000)
  assert.equal(options.cacheMinutes, 30)
  assert.equal(options.logFile, path.join(home, ".local", "share", "opencode-permissionchecker", "decisions.jsonl"))
})

test("readOptions takes the values the config gives", () => {
  const options = readOptions(
    {
      models: ["a/b"],
      actions: ["shell"],
      approvedCommands: ["git commands", "deploy commands"],
      timeoutMs: 5000,
      cacheMinutes: 0,
      logFile: "~/logs/pc.jsonl",
    },
    home,
  )
  assert.deepEqual(options.actions, ["shell"])
  assert.deepEqual(options.approvedCommands, ["git commands", "deploy commands"])
  assert.equal(options.timeoutMs, 5000)
  assert.equal(options.cacheMinutes, 0)
  assert.equal(options.logFile, path.join(home, "logs", "pc.jsonl"))
})

test("readOptions expands ~ in the trusted paths", () => {
  const options = readOptions({ models: ["a/b"], trustedPaths: ["~/.work", "/home/dev/projects"] }, home)
  assert.deepEqual(options.trustedPaths, [path.join(home, ".work"), path.normalize("/home/dev/projects")])
})
