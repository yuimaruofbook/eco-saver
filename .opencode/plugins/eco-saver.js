// Keeps tool results small enough for a 32K-64K local context.
// Results are changed once, before the model first sees them, so the server's prompt cache stays valid.
import { createHash } from "node:crypto"
import { mkdir, readdir, readFile, stat, unlink, writeFile } from "node:fs/promises"
import path from "node:path"

const READ_DEFAULT = 150 // lines, when the model gives no limit
const READ_MAX = 400
const MIN_CHARS = 4000
const HEAD = 15
const TAIL = 30
const MAX_SIGNALS = 20
const MAX_LINE = 300
const KEEP_DAYS = 7

const ANSI = /\x1b\[[0-9;?]*[A-Za-z]/g
const WARN = /warn/i
const ERROR = /error|fail|exception|traceback|panic|fatal|assert|denied|not found/i

// Replaces OpenCode's bash description of about 5,000 characters. $OS is its own "OS: ..., Shell: ..." text.
const BASH = `Run a shell command ($OS) in the project directory. Use \`workdir\` instead of \`cd\`, and quote paths that contain spaces.
Use it for tests, builds, git and other programs. To find, read or change files, use grep, glob, read, edit and write.
Chain dependent commands with \`&&\`. The default timeout is 120000 ms.
Commit, amend, push or open a PR only when asked. Never commit secrets, skip hooks, force-push or use interactive flags.`

const cut = (line) => (line.length > MAX_LINE ? `${line.slice(0, MAX_LINE)}... (+${line.length - MAX_LINE} chars)` : line)

/** Returns the shortened text, or null when shortening would not save at least 20%. */
function shorten(text) {
  if (text.length < MIN_CHARS) return null
  // Split on \n only, so that line numbers match the saved log. A progress bar keeps its last state.
  const lines = text.replace(ANSI, "").split("\n").map((l) => l.replace(/\r$/, "").split("\r").pop())
  let kept
  if (lines.length <= HEAD + TAIL + MAX_SIGNALS) {
    kept = lines.map(cut)
  } else {
    const last = lines.length - TAIL
    const errors = []
    const warnings = []
    const seen = new Set()
    for (let i = HEAD; i < last; i++) {
      const line = lines[i]
      if (seen.has(line)) continue
      seen.add(line)
      if (WARN.test(line)) warnings.push(i)
      else if (ERROR.test(line)) errors.push(i)
    }
    // Warnings only get the places that errors leave free.
    const signals = [...errors, ...warnings].slice(0, MAX_SIGNALS).sort((a, b) => a - b)
    kept = [
      ...lines.slice(0, HEAD).map(cut),
      `... [lines ${HEAD + 1}-${last} left out; ${signals.length} of ${errors.length + warnings.length} error/warning lines follow]`,
      ...signals.map((i) => `${i + 1}: ${cut(lines[i])}`),
      `... [last ${TAIL} lines]`,
      ...lines.slice(last).map(cut),
    ]
  }
  const out = kept.join("\n")
  return out.length > text.length * 0.8 ? null : { out, total: lines.length }
}

async function openLogDir(root) {
  const dir = path.join(root, ".opencode", "eco-saver-logs")
  await mkdir(dir, { recursive: true, mode: 0o700 })
  await writeFile(path.join(dir, ".gitignore"), "*\n")
  const oldest = Date.now() - KEEP_DAYS * 86400_000
  for (const name of await readdir(dir)) {
    const file = path.join(dir, name)
    if (name.endsWith(".log") && (await stat(file)).mtimeMs < oldest) await unlink(file)
  }
  return dir
}

export const EcoSaver = async ({ directory }) => {
  let logDir
  const previous = new Map() // sessionID -> { key, count }

  async function shortenBash(output) {
    // OpenCode has already cut very large output; its own file has all of it.
    const saved = output.metadata?.outputPath
    const full = saved ? await readFile(saved, "utf8") : output.output
    const short = shorten(full)
    if (!short) return
    logDir ??= await openLogDir(directory)
    const file = path.join(logDir, `${createHash("sha256").update(full).digest("hex").slice(0, 12)}.log`)
    await writeFile(file, full, { mode: 0o600 })
    output.output = `${short.out}\n[eco-saver: ${short.total} lines shortened; full log: ${file.replaceAll("\\", "/")}]`
  }

  return {
    "tool.definition": async (input, output) => {
      const os = input.toolID === "bash" && output.description.match(/OS: .+/)
      if (os) output.description = BASH.replace("$OS", () => os[0].trim())
      // Reading many files in one turn can overflow a 32K context.
      if (input.toolID === "read") output.description = output.description.replace(/^- Call this tool in parallel.*\n?/m, "")
    },

    "tool.execute.before": async (input, output) => {
      if (input.tool === "read") output.args.limit = Math.min(output.args.limit || READ_DEFAULT, READ_MAX)
    },

    "tool.execute.after": async (input, output) => {
      if (typeof output?.output !== "string") return
      const notes = []

      const key = createHash("sha256").update(JSON.stringify([input.tool, input.args, output.output])).digest("hex")
      const last = previous.get(input.sessionID)
      const count = last?.key === key ? last.count + 1 : 1
      previous.set(input.sessionID, { key, count })
      if (count > 1) notes.push(`[eco-saver: same call, same result, ${count} times in a row. Do something different.]`)

      if (input.tool === "bash") {
        try {
          await shortenBash(output)
        } catch (e) {
          notes.push(`[eco-saver: output not shortened: ${e.message}]`)
        }
        const exit = output.metadata?.exit
        if (typeof exit === "number" && exit !== 0) notes.push(`[exit code ${exit}: the command failed]`)
      }
      if (notes.length) output.output += `\n${notes.join("\n")}`
    },
  }
}
