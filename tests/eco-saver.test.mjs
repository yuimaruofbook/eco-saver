import assert from "node:assert/strict"
import { mkdtemp, readFile, rm, utimes, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { after, before, test } from "node:test"

const root = path.join(import.meta.dirname, "..", ".opencode")
// The plugin is .js without a package.json, so import its source as an ES module.
const source = await readFile(path.join(root, "plugins", "eco-saver.js"), "utf8")
const { EcoSaver } = await import(`data:text/javascript,${encodeURIComponent(source)}`)

let dir
before(async () => (dir = await mkdtemp(path.join(os.tmpdir(), "eco-saver-test-"))))
after(() => rm(dir, { recursive: true }))

const start = () => EcoSaver({ directory: dir })
async function run(hooks, output, { tool = "bash", args = { command: "x" }, ...metadata } = {}) {
  const result = { title: "", output, metadata }
  await hooks["tool.execute.after"]({ tool, args, sessionID: "s", callID: "c" }, result)
  return result.output
}
const numbered = (n) => Array.from({ length: n }, (_, i) => `step ${i + 1}`)

test("read is capped, a smaller limit is kept", async () => {
  const hooks = await start()
  for (const [limit, want] of [[undefined, 150], [2000, 400], [50, 50]]) {
    const output = { args: { filePath: "a", limit } }
    await hooks["tool.execute.before"]({ tool: "read" }, output)
    assert.equal(output.args.limit, want)
  }
})

test("tool descriptions are shortened, and bash keeps the OS and shell", async () => {
  const hooks = await start()
  const describe = async (toolID, description) => {
    const output = { description, parameters: {} }
    await hooks["tool.definition"]({ toolID }, output)
    return output.description
  }
  assert.match(await describe("bash", "Long text\nBe aware: OS: win32, Shell: bash\nmore"), /^Run a shell command \(OS: win32, Shell: bash\) in/)
  assert.equal(await describe("bash", "unknown format"), "unknown format")
  assert.equal(await describe("edit", "OS: x"), "OS: x")
  assert.equal(await describe("read", "- a\n- Call this tool in parallel when you like.\n- b\n"), "- a\n- b\n")
})

test("long output keeps head, tail and errors; the full log is intact", async () => {
  const lines = numbered(1000)
  for (let i = 100; i < 400; i++) lines[i] = `warning ${i}`
  lines[700] = "\x1b[31mERROR: 壊れた\x1b[0m"
  const text = lines.join("\n")
  const out = await run(await start(), text, { exit: 1 })
  assert.ok(out.startsWith("step 1\n"))
  assert.match(out, /^701: ERROR: 壊れた$/m)
  assert.match(out, /^step 1000$/m)
  assert.match(out, /\[exit code 1: the command failed\]$/)
  assert.ok(out.length < 2500)
  assert.equal(await readFile(out.match(/full log: (.+)\]/)[1], "utf8"), text)
})

test("output that OpenCode already cut is read from its own file", async () => {
  const saved = path.join(dir, "full.txt")
  await writeFile(saved, [...numbered(5000), "FAILED at the end"].join("\n"))
  const out = await run(await start(), numbered(2000).join("\n"), { outputPath: saved, exit: 0 })
  assert.match(out, /FAILED at the end/)
  assert.match(out, /5001 lines shortened/)
})

test("one huge line is cut", async () => {
  const out = await run(await start(), "x".repeat(50000), { exit: 0 })
  assert.match(out, /\(\+49700 chars\)/)
})

test("short output and other tools are left alone", async () => {
  const hooks = await start()
  assert.equal(await run(hooks, "ok", { exit: 0 }), "ok")
  const big = numbered(3000).join("\n")
  assert.equal(await run(hooks, big, { tool: "read" }), big)
})

test("only back-to-back identical results are flagged", async () => {
  const hooks = await start()
  assert.equal(await run(hooks, "bad"), "bad")
  assert.match(await run(hooks, "bad"), /2 times in a row/)
  await run(hooks, "edited", { tool: "edit" })
  assert.equal(await run(hooks, "bad"), "bad")
})

test("a missing saved file does not break the tool call", async () => {
  assert.match(await run(await start(), "text", { outputPath: path.join(dir, "gone") }), /^text\n\[eco-saver: output not shortened/)
})

test("logs older than a week are removed", async () => {
  const file = (out) => out.match(/full log: (.+)\]/)[1]
  const old = file(await run(await start(), numbered(2000).join("\n")))
  await utimes(old, 0, 0)
  await run(await start(), numbered(2001).join("\n"))
  await assert.rejects(readFile(old))
})

test("the config is valid and its prompt file exists", async () => {
  const config = JSON.parse(await readFile(path.join(root, "opencode.json"), "utf8"))
  const agent = config.agent[config.default_agent]
  await readFile(path.join(root, agent.prompt.match(/^\{file:(.+)\}$/)[1]))
  assert.equal(Object.keys(agent.permission)[0], "*") // later rules win, so the deny must come first
})
