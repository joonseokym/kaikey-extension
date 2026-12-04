import { chmod, mkdir, open, readFile, rename, rm, stat } from "node:fs/promises"
import { randomBytes } from "node:crypto"
import { homedir } from "node:os"
import { join } from "node:path"
import { validateState } from "./core.mjs"
import { validateOrigin } from "./http.mjs"
import { validateTelegramSettings } from "./telegram.mjs"

export function dataDirectory() {
  return process.env.KAIKEY_SERVER_DIR || join(homedir(), "Library", "Application Support", "Kaikey Server")
}

export async function privateWrite(file, value) {
  const temporary = `${file}.${randomBytes(8).toString("hex")}.tmp`
  const handle = await open(temporary, "wx", 0o600)
  try {
    await handle.writeFile(value, "utf8")
    await handle.close()
    await rename(temporary, file)
  } finally {
    await handle.close()
    await rm(temporary, { force: true })
  }
}

export async function saveConfig(directory, { state, origin, port = 3210 }) {
  validateState(state)
  validateOrigin(origin)
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid port.")
  await mkdir(directory, { recursive: true, mode: 0o700 })
  await chmod(directory, 0o700)
  let previous = {}
  try {
    previous = JSON.parse(await readFile(join(directory, "config.json"), "utf8"))
  } catch (error) {
    if (error.code !== "ENOENT") throw error
  }
  const token = typeof previous.token === "string" && /^[a-f0-9]{64}$/.test(previous.token)
    ? previous.token : randomBytes(32).toString("hex")
  const config = { ...previous, state, token, origin, port }
  await privateWrite(join(directory, "config.json"), JSON.stringify(config, null, 2) + "\n")
  return config
}

export async function loadConfig(directory) {
  const file = join(directory, "config.json")
  const info = await stat(file)
  if (info.mode & 0o077) throw new Error("Config permissions must be 600. Run chmod 600 on config.json.")
  const config = JSON.parse(await readFile(file, "utf8"))
  if (config.telegram !== undefined) validateTelegramSettings(config.telegram)
  if (config.webEnabled !== undefined && typeof config.webEnabled !== "boolean") throw new Error("Invalid web setting.")
  if (config.webEnabled === false && !config.telegram) throw new Error("No approval channel is enabled.")
  validateState(config.state)
  validateOrigin(config.origin)
  if (!Number.isInteger(config.port) || config.port < 1 || config.port > 65535 ||
      typeof config.token !== "string" || !/^[a-f0-9]{64}$/.test(config.token)) {
    throw new Error("Invalid server config.")
  }
  return config
}

export function launchAgentPlist({ node, cli, directory, logs }) {
  const xml = (value) => String(value).replace(/[<>&"']/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;" })[c])
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>com.kaikey.server</string>
<key>ProgramArguments</key><array><string>${xml(node)}</string><string>${xml(cli)}</string><string>start</string></array>
<key>EnvironmentVariables</key><dict><key>KAIKEY_SERVER_DIR</key><string>${xml(directory)}</string></dict>
<key>RunAtLoad</key><true/>
<key>KeepAlive</key><true/>
<key>ThrottleInterval</key><integer>10</integer>
<key>Umask</key><integer>63</integer>
<key>StandardOutPath</key><string>${xml(join(logs, "server.log"))}</string>
<key>StandardErrorPath</key><string>${xml(join(logs, "error.log"))}</string>
</dict></plist>
`
}
