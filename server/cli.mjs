import { readFile, mkdir, rm, cp } from "node:fs/promises"
import { resolve, join } from "node:path"
import { homedir } from "node:os"
import { fileURLToPath } from "node:url"
import { createInterface } from "node:readline/promises"
import { Writable } from "node:stream"
import { spawnSync } from "node:child_process"
import { randomBytes } from "node:crypto"
import { createApprover } from "./core.mjs"
import { createApprovalServer } from "./http.mjs"
import { dataDirectory, launchAgentPlist, loadConfig, privateWrite, saveConfig } from "./config.mjs"
import { discardTelegramBacklog, runTelegram, telegramApi, waitForTelegramPair } from "./telegram.mjs"

const usage = `Kaikey personal approval server (Node.js 22+)
  node server/cli.mjs setup --import /path/to/export.txt --origin https://YOUR-MINI.YOUR-TAILNET.ts.net
  node server/cli.mjs start
  node server/cli.mjs install-agent
  node server/cli.mjs uninstall-agent
  node server/cli.mjs show-token
  node server/cli.mjs rotate-token
  node server/cli.mjs telegram-setup

Setup reads the export passphrase interactively (hidden). For scripted use,
pipe a single passphrase line to stdin; do not pass it as a command argument.
Default local port: 3210; setup accepts --port PORT.
KAIKEY_SERVER_DIR overrides the private configuration directory.
`

async function passphrase(label = "Export passphrase: ") {
  if (!process.stdin.isTTY) {
    let value = ""
    for await (const chunk of process.stdin) {
      value += chunk
      if (value.length > 4096) throw new Error("Passphrase is too long.")
    }
    return value.replace(/\r?\n$/, "")
  }
  process.stdout.write(label)
  const muted = new Writable({ write(_chunk, _encoding, callback) { callback() } })
  const prompt = createInterface({ input: process.stdin, output: muted, terminal: true })
  try { return await prompt.question("") }
  finally { prompt.close(); process.stdout.write("\n") }
}

function launchctl(args, allowFailure = false) {
  const result = spawnSync("launchctl", args, { encoding: "utf8" })
  if (!allowFailure && (result.error || result.status !== 0)) {
    throw new Error(result.error?.message || result.stderr.trim() || "launchctl failed")
  }
}

async function main() {
  if (Number(process.versions.node.split(".")[0]) < 22) throw new Error("Node.js 22+ is required.")
  process.umask(0o077)
  const [command, ...args] = process.argv.slice(2)
  const directory = resolve(dataDirectory())
  if (command === "setup") {
    const options = {}
    for (let i = 0; i < args.length; i += 2) {
      if (!["--import", "--origin", "--port"].includes(args[i]) || !args[i + 1]) throw new Error(usage)
      options[args[i].slice(2)] = args[i + 1]
    }
    if (!options.import || !options.origin) throw new Error(usage)
    const { decryptState } = await import("../build/server/share.mjs")
    const blob = await readFile(resolve(options.import), "utf8")
    const state = await decryptState(blob, await passphrase())
    await saveConfig(directory, { state, origin: options.origin, port: Number(options.port || 3210) })
    console.log(`Registration imported. Config: ${join(directory, "config.json")}`)
    console.log("Run node server/cli.mjs telegram-setup for Telegram approval, or show-token for web approval.")
    console.log("If the server is already running, restart it to apply changes.")
    return
  }
  if (command === "start") {
    const config = await loadConfig(directory)
    const protocol = await import("../build/server/auth/index.mjs")
    const approve = createApprover({ state: config.state, ...protocol })
    let server
    if (config.webEnabled !== false) {
      const origins = [...new Set([config.origin, `http://127.0.0.1:${config.port}`])]
      server = await createApprovalServer({ token: config.token, origins, approve })
      await new Promise((done, reject) => {
        server.once("error", reject)
        server.listen(config.port, "127.0.0.1", done)
      })
      console.log(`Kaikey listening on 127.0.0.1:${config.port}; approval page: ${config.origin}`)
    }
    const controller = new AbortController()
    const worker = config.telegram ? runTelegram({ settings: config.telegram, approve, signal: controller.signal,
      onError: (message) => console.error(message) }) : Promise.resolve()
    if (config.telegram) console.log("Kaikey Telegram worker started. Only the paired private chat can approve.")
    const stop = async () => {
      controller.abort()
      setTimeout(() => process.exit(0), 5000).unref()
      await Promise.all([worker, server ? new Promise((done) => server.close(done)) : Promise.resolve()])
      process.exit(0)
    }
    process.on("SIGTERM", stop)
    process.on("SIGINT", stop)
    return
  }
  if (command === "telegram-setup") {
    if (!process.stdin.isTTY) throw new Error("Run telegram-setup in an interactive terminal.")
    const config = await loadConfig(directory)
    const botToken = (await passphrase("Telegram bot token (hidden): ")).trim()
    const api = telegramApi(botToken)
    const bot = await api("getMe")
    if (!bot.is_bot || !/^[a-z0-9_]+$/i.test(bot.username)) throw new Error("Invalid Telegram bot identity.")
    if ((await api("getWebhookInfo")).url) {
      throw new Error("This bot has an active webhook. Use a dedicated bot; existing webhook settings were not changed.")
    }
    if (config.telegram && process.platform === "darwin") {
      launchctl(["bootout", `gui/${process.getuid()}/com.kaikey.server`], true)
      console.log("Previous Kaikey service stopped for pairing. Run install-agent afterwards, including if you cancel setup.")
    }
    const code = randomBytes(16).toString("hex")
    const signal = AbortSignal.timeout(5 * 60_000)
    const offset = await discardTelegramBacklog(api, signal)
    console.log("Open this one-time link in your Telegram account and press Start (expires in 5 minutes):")
    console.log(`https://t.me/${bot.username}?start=kaikey_${code}`)
    const message = await waitForTelegramPair({ api, code, offset, signal })
    const username = /^[a-z0-9_]+$/i.test(message.from.username || "") ? `@${message.from.username} ` : ""
    const prompt = createInterface({ input: process.stdin, output: process.stdout })
    let answer
    try { answer = await prompt.question(`Pair ${username}(Telegram ID ${message.from.id}) with Kaikey? [y/N] `) }
    finally { prompt.close() }
    if (answer.trim().toLowerCase() !== "y") throw new Error("Pairing cancelled. No Telegram settings saved.")
    config.telegram = { botToken, botUsername: bot.username, ownerUserId: message.from.id, ownerChatId: message.chat.id }
    config.webEnabled = false
    await privateWrite(join(directory, "config.json"), JSON.stringify(config, null, 2) + "\n")
    console.log("Telegram paired. Web approval will be disabled after restart.")
    console.log("Run node server/cli.mjs install-agent to install this version and restart.")
    return
  }
  if (command === "show-token") {
    console.log((await loadConfig(directory)).token)
    return
  }
  if (command === "rotate-token") {
    const { randomBytes } = await import("node:crypto")
    const config = await loadConfig(directory)
    config.token = randomBytes(32).toString("hex")
    await privateWrite(join(directory, "config.json"), JSON.stringify(config, null, 2) + "\n")
    console.log("Access key rotated. Restart the server to revoke the previous key, then use show-token.")
    return
  }
  if (["install-agent", "uninstall-agent"].includes(command)) {
    if (process.platform !== "darwin") throw new Error("LaunchAgent installation requires macOS.")
    const target = `gui/${process.getuid()}`
    const agents = join(homedir(), "Library", "LaunchAgents")
    const file = join(agents, "com.kaikey.server.plist")
    if (command === "uninstall-agent") {
      launchctl(["bootout", `${target}/com.kaikey.server`], true)
      await rm(file, { force: true })
      console.log("LaunchAgent removed. Private configuration remains on disk.")
      return
    }
    await loadConfig(directory)
    await import("../build/server/auth/index.mjs") // Fail before changing launchd if not built.
    const logs = join(directory, "logs")
    await mkdir(logs, { recursive: true, mode: 0o700 })
    await mkdir(agents, { recursive: true })
    // launchd cannot reliably access Documents/Downloads under macOS privacy
    // controls. Install an independent runtime outside those directories.
    const runtime = join(directory, "runtime")
    const source = fileURLToPath(new URL("../", import.meta.url))
    if (resolve(source) !== resolve(runtime)) {
      await mkdir(join(runtime, "build"), { recursive: true, mode: 0o700 })
      await cp(join(source, "server"), join(runtime, "server"), { recursive: true })
      await cp(join(source, "build", "server"), join(runtime, "build", "server"), { recursive: true })
    }
    await privateWrite(file, launchAgentPlist({ node: process.execPath, cli: join(runtime, "server", "cli.mjs"), directory, logs }))
    launchctl(["bootout", `${target}/com.kaikey.server`], true)
    launchctl(["bootstrap", target, file])
    launchctl(["kickstart", `${target}/com.kaikey.server`])
    console.log("LaunchAgent installed. Starts at user login and restarts on failure.")
    return
  }
  if (!command || ["help", "--help"].includes(command)) console.log(usage)
  else throw new Error(usage)
}

main().catch((error) => {
  console.error(error.code === "ENOENT" ? "Missing config or build. Run server:build and server setup first." : error.message)
  process.exitCode = 1
})
