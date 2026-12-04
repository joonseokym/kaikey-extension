import { spawnSync } from "node:child_process"
import { mkdirSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const scriptDirectory = dirname(fileURLToPath(import.meta.url))
const projectRoot = resolve(scriptDirectory, "..")
const extensionPath = resolve(projectRoot, "build/safari-mv3-prod")
const projectPath = resolve(projectRoot, "build/safari-xcode")

function hasXcrunTool(name) {
  return spawnSync("xcrun", ["--find", name], { stdio: "ignore" }).status === 0
}

const packager = [
  "safari-web-extension-packager",
  "safari-web-extension-converter"
].find(hasXcrunTool)

if (!packager) {
  console.error(
    "Safari's Web Extension Packager was not found. Install the full Xcode app, " +
      "select it with xcode-select, and run this command again."
  )
  process.exit(1)
}

const build = spawnSync(
  resolve(projectRoot, "node_modules/.bin/plasmo"),
  ["build", "--target=safari-mv3"],
  { cwd: projectRoot, stdio: "inherit" }
)

if (build.error) {
  console.error(build.error.message)
  process.exit(1)
}

if (build.status !== 0) {
  process.exit(build.status ?? 1)
}

// Finder/provenance metadata copied into an extension bundle can make
// macOS code signing reject otherwise valid resources.
const xattr = spawnSync("xattr", ["-cr", extensionPath], { stdio: "inherit" })
if (xattr.error || xattr.status !== 0) {
  console.error(xattr.error?.message ?? "Failed to clear resource metadata.")
  process.exit(xattr.status ?? 1)
}

mkdirSync(projectPath, { recursive: true })

const result = spawnSync(
  "xcrun",
  [
    packager,
    extensionPath,
    "--project-location",
    projectPath,
    "--app-name",
    "Kaikey",
    "--bundle-identifier",
    "com.engineer-hama.Kaikey",
    "--swift",
    "--macos-only",
    "--copy-resources",
    "--no-open",
    "--no-prompt",
    "--force"
  ],
  { stdio: "inherit" }
)

if (result.error) {
  console.error(result.error.message)
  process.exit(1)
}

process.exit(result.status ?? 1)
