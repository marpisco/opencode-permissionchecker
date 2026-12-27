import { test } from "node:test"
import assert from "node:assert/strict"
import type { Agents, Rule, Sessions } from "../src/permissions.ts"
import * as permissions from "../src/permissions.ts"

const allowsEvery = (rules: readonly Rule[], action: string, resources: readonly string[], platform: NodeJS.Platform = "linux") =>
  permissions.allowsEvery(rules, action, resources, platform)
const mainSessionAllows = (sessions: Sessions, agents: Agents, input: { sessionID: string; action: string; resources: string[] }) =>
  permissions.mainSessionAllows(sessions, agents, input, "linux")

const allowAll: Rule = { action: "*", resource: "*", effect: "allow" }

test("allowsEvery follows the last rule that matches", () => {
  const rules: Rule[] = [
    { action: "shell", resource: "*", effect: "ask" },
    { action: "shell", resource: "git *", effect: "allow" },
  ]
  assert.equal(allowsEvery(rules, "shell", ["git status"]), true)
  assert.equal(allowsEvery(rules, "shell", ["rm x"]), false)
  assert.equal(allowsEvery(rules, "edit", ["git status"]), false, "no rule matches")
})

test("allowsEvery wants every resource allowed", () => {
  const rules: Rule[] = [allowAll, { action: "shell", resource: "rm *", effect: "ask" }]
  assert.equal(allowsEvery(rules, "shell", ["git status", "npm run build"]), true)
  assert.equal(allowsEvery(rules, "shell", ["git status", "rm x"]), false)
  assert.equal(allowsEvery(rules, "shell", []), false)
})

test("allowsEvery ignores case and the kind of slash on Windows only", () => {
  const rules: Rule[] = [{ action: "edit", resource: "C:/Projects/*", effect: "allow" }]
  assert.equal(allowsEvery(rules, "edit", ["c:\\projects\\app\\file.ts"], "win32"), true)
  assert.equal(allowsEvery(rules, "edit", ["C:/Other/file.ts"], "win32"), false)
  for (const platform of ["linux", "darwin"] as const) {
    assert.equal(allowsEvery(rules, "edit", ["C:/Projects/app/file.ts"], platform), true)
    assert.equal(allowsEvery(rules, "edit", ["c:/projects/app/file.ts"], platform), false)
    assert.equal(allowsEvery(rules, "edit", ["C:\\Projects\\app"], platform), false)
  }
})

test("allowsEvery takes ? for exactly one character", () => {
  const rules: Rule[] = [{ action: "shell", resource: "git ?", effect: "allow" }]
  assert.equal(allowsEvery(rules, "shell", ["git s"]), true)
  assert.equal(allowsEvery(rules, "shell", ["git "]), false)
  assert.equal(allowsEvery(rules, "shell", ["git status"]), false)
})

test("allowsEvery lets a shell pattern ending in ' *' match the command without arguments", () => {
  const rules = (action: string): Rule[] => [{ action, resource: "git status *", effect: "allow" }]
  assert.equal(allowsEvery(rules("shell"), "shell", ["git status"]), true)
  assert.equal(allowsEvery(rules("shell"), "shell", ["git status --short"]), true)
  assert.equal(allowsEvery(rules("shell"), "shell", ["git statusx"]), false)
  assert.equal(allowsEvery(rules("*"), "shell", ["git status"]), true)
  assert.equal(allowsEvery(rules("edit"), "edit", ["git status"]), false)
})

test("allowsEvery sees a pattern with regex characters literally", () => {
  const rules: Rule[] = [{ action: "shell", resource: "$env:X[0].Replace(a.b, *)", effect: "allow" }]
  assert.equal(allowsEvery(rules, "shell", ["$env:X[0].Replace(a.b, 'c')"]), true)
  assert.equal(allowsEvery(rules, "shell", ["$envX0xReplaceaxb"]), false)
})

function sources(sessions: Record<string, any>, agents: Record<string, readonly Rule[]> = {}) {
  const asked: string[] = []
  const fake: Sessions = {
    async get({ sessionID }) {
      asked.push(`session:${sessionID}`)
      const session = sessions[sessionID]
      if (!session) throw new Error(`unknown session ${sessionID}`)
      return session
    },
  }
  const agentsFake: Agents = {
    async get({ agentID }) {
      asked.push(`agent:${agentID}`)
      const rules = agents[agentID]
      if (!rules) throw new Error(`unknown agent ${agentID}`)
      return rules
    },
  }
  return { sessions: fake, agents: agentsFake, asked }
}

test("mainSessionAllows copies the rules of the main session", async () => {
  const { sessions, agents, asked } = sources(
    { ses_child: { parentID: "ses_main", agent: "general" }, ses_main: { agent: "builder" } },
    { "builder": [allowAll] },
  )
  const reason = await mainSessionAllows(sessions, agents, {
    sessionID: "ses_child",
    action: "shell",
    resources: ["npm run build"],
  })
  assert.equal(reason, "the main session (builder) does not ask for approval")
  assert.deepEqual(asked, ["session:ses_child", "session:ses_main", "agent:builder"])
})

test("mainSessionAllows leaves a main session alone", async () => {
  const { sessions, agents } = sources({ ses_main: { agent: "build" } }, { build: [allowAll] })
  const reason = await mainSessionAllows(sessions, agents, { sessionID: "ses_main", action: "shell", resources: ["x"] })
  assert.equal(reason, undefined)
})

test("mainSessionAllows reads the session rules after the agent rules", async () => {
  const child = { parentID: "ses_main", agent: "general" }
  const main = { agent: "builder", permissions: [{ action: "shell", resource: "rm *", effect: "deny" }] }
  const { sessions, agents } = sources({ ses_child: child, ses_main: main }, { "builder": [allowAll] })
  assert.equal(
    (await mainSessionAllows(sessions, agents, { sessionID: "ses_child", action: "shell", resources: ["npm run build"] }))?.includes("does not ask"),
    true,
  )
  assert.equal(
    await mainSessionAllows(sessions, agents, { sessionID: "ses_child", action: "shell", resources: ["rm /srv/x"] }),
    undefined,
  )
})

test("mainSessionAllows walks up to the session the user is talking to", async () => {
  const { sessions, agents, asked } = sources(
    {
      ses_deep: { parentID: "ses_middle", agent: "explore" },
      ses_middle: { parentID: "ses_main", agent: "general" },
      ses_main: { agent: "builder" },
    },
    { "builder": [allowAll] },
  )
  const reason = await mainSessionAllows(sessions, agents, { sessionID: "ses_deep", action: "shell", resources: ["x"] })
  assert.ok(reason)
  assert.deepEqual(asked, ["session:ses_deep", "session:ses_middle", "session:ses_main", "agent:builder"])
})

test("mainSessionAllows stops at a session it already saw", async () => {
  const { sessions, agents } = sources({ ses_a: { parentID: "ses_b" }, ses_b: { parentID: "ses_a" } })
  const reason = await mainSessionAllows(sessions, agents, { sessionID: "ses_a", action: "shell", resources: ["x"] })
  assert.equal(reason, undefined, "the circular chain ends in a session with no agent and no rules")
})

test("mainSessionAllows does not shortcut a main session without rules of its own", async () => {
  const { sessions, agents } = sources({ ses_child: { parentID: "ses_main" }, ses_main: { agent: "build" } }, { build: [] })
  const reason = await mainSessionAllows(sessions, agents, { sessionID: "ses_child", action: "shell", resources: ["x"] })
  assert.equal(reason, undefined)
})
