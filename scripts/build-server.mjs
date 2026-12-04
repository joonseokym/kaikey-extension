import { mkdir, readFile, writeFile } from "node:fs/promises"
import ts from "typescript"

const root = new URL("../", import.meta.url)
const files = ["auth/index", "auth/crypto", "auth/encoding", "auth/lea", "share"]

for (const name of files) {
  const source = await readFile(new URL(`src/lib/${name}.ts`, root), "utf8")
  const { outputText, diagnostics } = ts.transpileModule(source, {
    reportDiagnostics: true,
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext }
  })
  if (diagnostics?.some((d) => d.category === ts.DiagnosticCategory.Error)) {
    throw new Error(`Could not compile ${name}`)
  }
  const target = new URL(`build/server/${name}.mjs`, root)
  await mkdir(new URL("./", target), { recursive: true })
  await writeFile(target, outputText.replace(/from (["'])(\.[^"']+)\1/g, 'from "$2.mjs"'))
}
console.log("Built shared authentication modules in build/server.")
