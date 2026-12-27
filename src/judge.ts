import type { ModelRef } from "./options.ts"
import { modelLabel } from "./options.ts"
import type { Verdict } from "./prompt.ts"
import { parseVerdict } from "./prompt.ts"

export type Generate = (input: { prompt: string; model: ModelRef }) => Promise<{ text: string }>

/** The model of the session under review; asked only after every model in the chain fails. */
export type SessionModel = () => Promise<ModelRef | undefined>

export interface Judgement extends Verdict {
  /** The model that gave the verdict; missing when none answered. */
  model?: string
  errors: string[]
}

/**
 * Asks each model in turn until one gives a verdict, then the session's own model;
 * with none, the decision stays with the user.
 */
export async function judge(
  generate: Generate,
  models: readonly ModelRef[],
  prompt: string,
  timeoutMs: number,
  sessionModel?: SessionModel,
): Promise<Judgement> {
  const errors: string[] = []
  const asked = new Set<string>()
  for (const model of models) {
    asked.add(modelLabel(model))
    const verdict = await ask(generate, model, prompt, timeoutMs, errors)
    if (verdict) return { ...verdict, model: modelLabel(model), errors }
  }

  // The session's model is the last attempt: it is the one the user already chose to spend.
  const fallback = await resolveSessionModel(sessionModel, errors)
  if (fallback && !asked.has(modelLabel(fallback))) {
    const verdict = await ask(generate, fallback, prompt, timeoutMs, errors)
    if (verdict) return { ...verdict, model: modelLabel(fallback), errors }
  }
  return { verdict: "ask", reason: "no model answered", errors }
}

async function resolveSessionModel(
  sessionModel: SessionModel | undefined,
  errors: string[],
): Promise<ModelRef | undefined> {
  if (!sessionModel) return undefined
  try {
    return await sessionModel()
  } catch (error) {
    errors.push(`session model: ${error instanceof Error ? error.message : String(error)}`)
    return undefined
  }
}

async function ask(
  generate: Generate,
  model: ModelRef,
  prompt: string,
  timeoutMs: number,
  errors: string[],
): Promise<Verdict | undefined> {
  const label = modelLabel(model)
  try {
    const { text } = await withTimeout(generate({ prompt, model }), timeoutMs)
    const verdict = parseVerdict(text)
    if (verdict) return verdict
    errors.push(`${label}: unrecognised answer "${text.trim().slice(0, 80)}"`)
  } catch (error) {
    errors.push(`${label}: ${error instanceof Error ? error.message : String(error)}`)
  }
  return undefined
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`timed out after ${ms} ms`)), ms)
  })
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer))
}
