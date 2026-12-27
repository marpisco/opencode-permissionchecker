import path from "node:path"

export interface PathContext {
  projectDir: string
  scriptPlaces: readonly string[]
  home: string
  platform: NodeJS.Platform
}

const MAX_PATHS = 20

const URL = /\b[a-z][a-z0-9+.-]+:\/\/[^\s"'`<>|;()]*/gi
// Where an absolute path can start: after a space, an opening quote, a redirection, `=` and the like. The look-behinds
// keep out relative paths (src/foo), PowerShell drives (HKLM:\) and what follows a closing quote or bracket ("$x"/foo).
const PATH_START =
  /(?<=(?:^|[\s=<>([{,;|&@:$\\])["'`]|^|[\s=<>([{,;|&@])(?:~(?=$|[\s/\\"'`;|&,)])|\$HOME(?![A-Za-z0-9_])|\$\{HOME\}|\/)|(?<![A-Za-z0-9/])[A-Za-z]:[\\/]/g
const POSIX_REST = /(?:\\[^\n]|[^\s"'`;|,:()<>&}\\])*/y
const WINDOWS_REST = /[^\s"'`;|,()<>&}]*/y
// Quoted text that is a command line, or several paths, and not one path with spaces in it.
const NOT_ONE_PATH = /[;|&<>]|\s[-~$./\\]|\s[A-Za-z]:[\\/]/
const DEVICE = /^\/dev\/(null|zero|tty|random|urandom|std(in|out|err)|fd\/\d+)$/
const INSIDE_TEMP = /(^|\/)(tmp|temp)\/./i

/** Models get wrong whether a path is inside a folder in long commands, so the plugin works it out for them. */
export function describePaths(text: string, context: PathContext): string {
  const facts = new Map<string, string>()
  for (const found of findPaths(text, context)) {
    facts.set(comparable(found, context.platform), `- ${JSON.stringify(found)}: ${whereIs(found, context)}`)
  }
  if (facts.size === 0) return ""
  const lines = [...facts.values()].slice(0, MAX_PATHS)
  const left = facts.size - lines.length
  if (left > 0) lines.push(`- ${left} more paths are not listed: work out yourself where they are.`)
  return `Where the absolute paths written in the call are, with ~, $HOME and .. resolved (checked by the plugin, rely on it; the quoted text itself comes from the call; a path that is not listed was not checked):\n${lines.join("\n")}\n`
}

export function forwardSlashes(folder: string): string {
  return folder.replaceAll("\\", "/")
}

/** The paths whose location is certain, normalised. The others are left for the model to work out. */
function findPaths(text: string, { home, platform }: PathContext): string[] {
  const source = text.replace(URL, "URL")
  const homeChanges = /\bHOME\s*=/.test(source)
  const found: string[] = []
  let end = 0
  for (const match of source.matchAll(PATH_START)) {
    if (match.index < end) continue
    const start = match[0]
    const isHome = /^[~$]/.test(start)
    const windows = platform === "win32" || isDrive(start)

    const before = source[match.index - 1]
    const quoted = before === '"' || before === "'" ? quotedText(source, match.index, before) : undefined
    let written: string
    if (quoted !== undefined) {
      written = quoted
      end = match.index + quoted.length + 1
    } else {
      const pattern = windows ? WINDOWS_REST : POSIX_REST
      pattern.lastIndex = match.index + start.length
      written = start + (pattern.exec(source)?.[0] ?? "")
      end = match.index + written.length
    }
    if (!endsHere(source, end, written)) continue
    if (isHome && homeChanges) continue

    let rest = isHome ? written.slice(start.length) : written
    if (isUncertain(rest)) continue
    if (windows) rest = forwardSlashes(rest)
    // Between quotes a backslash can mean several things; outside them it only escapes the next character.
    else if (quoted !== undefined && rest.includes("\\")) continue
    else rest = rest.replace(/\\(.)/g, "$1")

    if (/^\/+$/.test(rest) && !isHome) continue
    // cmd and msiexec options (/i, /qn) look like paths at the root.
    if (platform === "win32" && /^\/[^/]*$/.test(rest) && !isHome) continue
    const resolved = normalise(isHome ? forwardSlashes(home) + rest : rest)
    if (!DEVICE.test(resolved)) found.push(resolved)
  }
  return found
}

function quotedText(source: string, start: number, quote: string): string | undefined {
  const close = source.indexOf(quote, start)
  const text = close < 0 ? "" : source.slice(start, close)
  return text === "" || text.includes("\n") || NOT_ONE_PATH.test(text) ? undefined : text
}

/** Whether the shell word ends with the path: in "/a/b"/../c or /a/".."/c the real target is another one. */
function endsHere(source: string, end: number, written: string): boolean {
  if (source[end] === "(") return false
  const rest = /^[^\s;|&<>()]*/.exec(source.slice(end))![0]
  if (/^["'`]/.test(rest) && /[\\/]$/.test(written)) return false
  return !rest.includes("..") && /^["'`\]}]*($|[:,=])/.test(rest)
}

/** A variable, a command substitution, braces, or a wildcard that can stand for a folder or for `..`. */
function isUncertain(written: string): boolean {
  if (/[$`{]/.test(written)) return true
  const segments = written.replace(/[\\/]+$/, "").split(/[\\/]/)
  const last = segments.pop() ?? ""
  return segments.some((segment) => /[*?[]/.test(segment)) || /^\.+[*?[]/.test(last)
}

function whereIs(found: string, { projectDir, scriptPlaces, platform }: PathContext): string {
  const target = comparable(found, platform)
  const project = comparable(projectDir, platform)
  if (target === project) return "the project directory itself"
  if (isInside(target, project)) return "inside the project directory"
  const facts = ["outside the project directory"]
  if (isInside(project, target)) facts.push("and contains it")
  else if (INSIDE_TEMP.test(target)) facts.push("in a temporary folder")
  if (scriptPlaces.some((place) => isInside(target, comparable(place, platform)))) facts.push("in a script place")
  return facts.join(", ")
}

function isInside(target: string, folder: string): boolean {
  return target === folder || target.startsWith(folder.endsWith("/") ? folder : `${folder}/`)
}

/** Only Windows paths are compared without letter case. */
function comparable(folder: string, platform: NodeJS.Platform): string {
  const windows = platform === "win32" || isDrive(folder)
  const normalised = normalise(windows ? forwardSlashes(folder) : folder)
  return windows ? normalised.toLowerCase() : normalised
}

function isDrive(folder: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(folder)
}

function normalise(folder: string): string {
  const drive = isDrive(folder) ? folder.slice(0, 2) : ""
  // The drive stays out, so that .. cannot go above it.
  const normal = path.posix.normalize(folder.slice(drive.length))
  return drive + (normal.length > 1 ? normal.replace(/\/$/, "") : normal)
}
