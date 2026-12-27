/** A permission rule as OpenCode stores it in a ruleset. */
export interface Rule {
  action: string
  resource: string
  effect: "allow" | "ask" | "deny"
}

/** The part of `ctx.session` this uses: enough to find the session that started the work. */
export interface Sessions {
  get(input: { sessionID: string }): Promise<{
    parentID?: string
    agent?: string
    permissions?: readonly Rule[] | null
  }>
}

/** The part of `ctx.agent` this uses: the rules the agent was configured with. */
export interface Agents {
  get(input: { agentID: string }): Promise<readonly Rule[] | undefined>
}

// A session that is a long way down a chain of subagents is not the main session any more.
const MAX_ANCESTORS = 10

/**
 * Whether the main session of this request already allows the action on every resource.
 * A child session does not inherit the rules of the session that launched it, so the plugin
 * copies the main session's answer instead of sending the request to a model.
 */
export async function mainSessionAllows(
  sessions: Sessions,
  agents: Agents,
  input: { sessionID: string; action: string; resources: readonly string[] },
  platform: NodeJS.Platform,
): Promise<string | undefined> {
  const session = await sessions.get({ sessionID: input.sessionID })
  // A main session already had its own rules applied: an ask here is the answer of those rules.
  if (!session.parentID) return undefined

  const main = await rootSession(sessions, session.parentID)
  const rules = [...(await agentRules(agents, main.agent)), ...(main.permissions ?? [])]
  if (!allowsEvery(rules, input.action, input.resources, platform)) return undefined
  return `the main session${main.agent ? ` (${main.agent})` : ""} does not ask for approval`
}

/** Every resource has to be allowed by the last rule that matches it. */
export function allowsEvery(
  rules: readonly Rule[],
  action: string,
  resources: readonly string[],
  platform: NodeJS.Platform,
): boolean {
  if (resources.length === 0) return false
  return resources.every((resource) => lastEffect(rules, action, resource, platform) === "allow")
}

function lastEffect(
  rules: readonly Rule[],
  action: string,
  resource: string,
  platform: NodeJS.Platform,
): Rule["effect"] | undefined {
  let effect: Rule["effect"] | undefined
  for (const rule of rules) {
    if (!matches(rule.action, action, platform)) continue
    // `git status *` also stands for `git status`, in shell rules only.
    const withoutArguments = action === "shell" && rule.resource.endsWith(" *") ? rule.resource.slice(0, -2) : undefined
    if (
      matches(rule.resource, resource, platform) ||
      (withoutArguments !== undefined && matches(withoutArguments, resource, platform))
    ) {
      effect = rule.effect
    }
  }
  return effect
}

/** `*` and `?` as OpenCode matches them; letter case and the kind of slash are ignored on Windows only. */
function matches(pattern: string, value: string, platform: NodeJS.Platform): boolean {
  const windows = platform === "win32"
  const slashes = (text: string) => (windows ? text.replaceAll("\\", "/") : text)
  const source = slashes(pattern)
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*/g, "[\\s\\S]*")
    .replace(/\?/g, "[\\s\\S]")
  return new RegExp(`^${source}$`, windows ? "i" : "").test(slashes(value))
}

async function rootSession(sessions: Sessions, start: string) {
  let session = await sessions.get({ sessionID: start })
  const seen = new Set([start])
  while (session.parentID && !seen.has(session.parentID) && seen.size < MAX_ANCESTORS) {
    seen.add(session.parentID)
    session = await sessions.get({ sessionID: session.parentID })
  }
  return session
}

async function agentRules(agents: Agents, agentID: string | undefined): Promise<readonly Rule[]> {
  if (!agentID) return []
  return (await agents.get({ agentID })) ?? []
}
