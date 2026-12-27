import { test } from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { appendDecision } from "../src/log.ts"

test("appendDecision writes one JSON line per decision and creates the folder", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "permissionchecker-"))
  try {
    const file = path.join(dir, "logs", "decisions.jsonl")
    appendDecision(file, { verdict: "allow" })
    appendDecision(file, { verdict: "ask" })
    const lines = fs.readFileSync(file, "utf8").trim().split("\n").map((line) => JSON.parse(line))
    assert.deepEqual(lines.map((line) => line.verdict), ["allow", "ask"])
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test("appendDecision keeps the log private, since it holds commands", { skip: process.platform === "win32" }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "permissionchecker-"))
  try {
    const file = path.join(dir, "logs", "decisions.jsonl")
    appendDecision(file, { verdict: "allow" })
    assert.equal(fs.statSync(file).mode & 0o777, 0o600)
    assert.equal(fs.statSync(path.dirname(file)).mode & 0o777, 0o700)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
