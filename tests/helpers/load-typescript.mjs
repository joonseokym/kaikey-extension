import { readFile } from "node:fs/promises"
import ts from "typescript"
import path from "node:path"

const moduleUrls = new Map()

async function moduleUrl(relativePath) {
  if (moduleUrls.has(relativePath)) return moduleUrls.get(relativePath)
  const source = await readFile(new URL(`../../${relativePath}`, import.meta.url), "utf8")
  let { outputText } = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext }
  })
  for (const match of [...outputText.matchAll(/from\s+["'](\.[^"']+)["']/g)]) {
    const dependency = path.posix.normalize(path.posix.join(path.posix.dirname(relativePath), `${match[1]}.ts`))
    outputText = outputText.replace(match[0], `from ${JSON.stringify(await moduleUrl(dependency))}`)
  }
  const url = `data:text/javascript;base64,${Buffer.from(outputText).toString("base64")}`
  moduleUrls.set(relativePath, url)
  return url
}

// Self-contained production modules are tested as ES modules without adding a
// runtime dependency or relying on Node's experimental TypeScript transforms.
export async function loadTypeScript(relativePath) {
  return import(await moduleUrl(relativePath))
}
