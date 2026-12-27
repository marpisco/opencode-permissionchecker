import path from "node:path"

export interface ModelRef {
  providerID: string
  id: string
  variant?: string
}

export interface CheckerOptions {
  /** Models to ask, in order; the next one is tried when one fails. */
  models: ModelRef[]
  /** Permission actions the models review; the others go to the user, unless a subagent's main session allows them. */
  actions: string[]
  /** Folders where the agent may run scripts it wrote without the model seeing them, besides the project. */
  trustedPaths: string[]
  /** Commands the permission rules already approve, described for the model, which leaves them out of its verdict. */
  approvedCommands: string[]
  /** Time each model gets to answer. */
  timeoutMs: number
  /** How long a verdict is reused for the same tool call. 0 turns reuse off. */
  cacheMinutes: number
  /** JSON Lines file with every decision. */
  logFile: string
}

const DEFAULT_ACTIONS = ["shell", "external_directory"]
const DEFAULT_APPROVED_COMMANDS = ["git commands, except force pushes, git reset --hard, git clean and deleting remote branches"]
const DEFAULT_TIMEOUT_MS = 20_000
const DEFAULT_CACHE_MINUTES = 30

export function parseModelRef(ref: string): ModelRef {
  const [name, variant] = ref.split("#", 2)
  const slash = name.indexOf("/")
  if (slash <= 0 || slash === name.length - 1) {
    throw new Error(`Model "${ref}" must look like provider/model or provider/model#variant`)
  }
  const model: ModelRef = { providerID: name.slice(0, slash), id: name.slice(slash + 1) }
  if (variant) model.variant = variant
  return model
}

export function modelLabel(model: ModelRef): string {
  return `${model.providerID}/${model.id}${model.variant ? `#${model.variant}` : ""}`
}

export function readOptions(raw: unknown, home: string): CheckerOptions {
  const input = (raw ?? {}) as Record<string, unknown>
  const models = stringList(input.models) ?? []
  if (models.length === 0) {
    throw new Error("opencode-permissionchecker needs at least one model in options.models")
  }
  return {
    models: models.map(parseModelRef),
    actions: stringList(input.actions) ?? DEFAULT_ACTIONS,
    trustedPaths: (stringList(input.trustedPaths) ?? []).map((folder) => expandHome(folder, home)),
    approvedCommands: stringList(input.approvedCommands) ?? DEFAULT_APPROVED_COMMANDS,
    timeoutMs: numberAtLeast(input.timeoutMs, 1) ?? DEFAULT_TIMEOUT_MS,
    cacheMinutes: numberAtLeast(input.cacheMinutes, 0) ?? DEFAULT_CACHE_MINUTES,
    logFile:
      typeof input.logFile === "string"
        ? expandHome(input.logFile, home)
        : path.join(home, ".local", "share", "opencode-permissionchecker", "decisions.jsonl"),
  }
}

function stringList(value: unknown): string[] | undefined {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : undefined
}

function numberAtLeast(value: unknown, minimum: number): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= minimum ? value : undefined
}

function expandHome(folder: string, home: string): string {
  if (folder === "~") return home
  if (folder.startsWith("~/") || folder.startsWith("~\\")) return path.join(home, folder.slice(2))
  return path.normalize(folder)
}
