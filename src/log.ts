import fs from "node:fs"
import path from "node:path"

export function appendDecision(file: string, decision: object): void {
  // The log holds commands, so only the user may read it.
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  fs.appendFileSync(file, `${JSON.stringify(decision)}\n`, { mode: 0o600 })
}
