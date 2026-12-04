import { cp, mkdir, rm } from "node:fs/promises"
import { fileURLToPath } from "node:url"
import { spawnSync } from "node:child_process"

await import("./build-server.mjs")
const root = new URL("../", import.meta.url)
const staging = new URL("build/server-release/", root)
const bundle = new URL("kaikey-server/", staging)
await rm(staging, { recursive: true, force: true })
await mkdir(new URL("build/", bundle), { recursive: true })
await cp(new URL("server/", root), new URL("server/", bundle), { recursive: true })
await cp(new URL("build/server/", root), new URL("build/server/", bundle), { recursive: true })
await cp(new URL("docs/KAIST-SERVER.md", root), new URL("README.md", bundle))
const archive = fileURLToPath(new URL("build/kaikey-server.tar.gz", root))
const result = spawnSync("tar", ["-czf", archive, "-C", fileURLToPath(staging), "kaikey-server"], { stdio: "inherit" })
if (result.error || result.status !== 0) throw new Error("Could not package approval server.")
console.log(`Server bundle: ${archive}`)
console.log("The target Mac only needs Node.js 22+. No pnpm or browser is required at runtime.")
