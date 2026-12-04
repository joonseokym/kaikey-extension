import assert from "node:assert/strict"
import test from "node:test"
import { mkdtemp, readFile, rm, stat, chmod } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { request } from "node:http"
import { createApprover, validateState } from "../server/core.mjs"
import { createApprovalServer, validateOrigin } from "../server/http.mjs"
import { launchAgentPlist, loadConfig, saveConfig } from "../server/config.mjs"
import { loadTypeScript } from "./helpers/load-typescript.mjs"

const { generateVnumber } = await loadTypeScript("src/lib/auth/index.ts")
const { encryptState, decryptState } = await loadTypeScript("src/lib/share.ts")
const state = () => ({
  device_id: "device-test", device_nm: "Test", os_ver: "Test", push_token: "manual-test",
  sites: [{ base_url: "https://sso.kaist.ac.kr/auth/twofactor/mfa", authenticator: "push", version: "",
    ecc_private_key: "01".repeat(32), server_pubkey: "010001^aabb", sln_uu_id: "site-test" }]
})
const challenge = "0123456789abcdef^test"
const digits = await generateVnumber(challenge, "")

function fixture(options = {}) {
  const approvals = []
  let time = 100_000
  const approve = createApprover({
    state: state(), generateVnumber, now: () => time,
    authCheck: async () => ({ result: true, id_token: "pending-token", challenge }),
    approveAuth: async (...args) => { approvals.push(args); return { result: true } },
    ...options
  })
  return { approve, approvals, advance: () => { time += 60_001 } }
}

test("server requires the displayed digits, approves using the pending token, and prevents replay", async () => {
  const f = fixture()
  await assert.rejects(f.approve("1"), { status: 400 })
  await assert.rejects(f.approve(digits === "00" ? "01" : "00"), { status: 422 })
  assert.equal(f.approvals.length, 0)
  assert.deepEqual(await f.approve(digits), { approved: true })
  assert.equal(f.approvals[0][2], "pending-token")
  await assert.rejects(f.approve(digits), { status: 409 })
  assert.equal(f.approvals.length, 1)
})

test("missing or incomplete pending challenges never approve", async () => {
  for (const result of [{ result: false }, { result: true }, { result: true, id_token: "token" }]) {
    const f = fixture({ authCheck: async () => result })
    await assert.rejects(f.approve(digits))
    assert.equal(f.approvals.length, 0)
  }
})

test("attempt budget cannot be bypassed with new challenges and expires after a minute", async () => {
  const f = fixture()
  const wrong = digits === "00" ? "01" : "00"
  for (let i = 0; i < 3; i++) await assert.rejects(f.approve(wrong), { status: 422 })
  await assert.rejects(f.approve(digits), { status: 429 })
  f.advance()
  await f.approve(digits)
  assert.equal(f.approvals.length, 1)
})

test("concurrent requests and ambiguous upstream approval failures cannot submit twice", async () => {
  let release
  let calls = 0
  const f = fixture({ approveAuth: () => { calls++; return new Promise((resolve) => { release = resolve }) } })
  const first = f.approve(digits)
  while (!release) await new Promise((resolve) => setImmediate(resolve))
  await assert.rejects(f.approve(digits), { status: 409 })
  release({ result: true })
  await first
  assert.equal(calls, 1)
  const broken = fixture({ approveAuth: async () => { throw new Error("network failure") } })
  await assert.rejects(broken.approve(digits), /network failure/)
  await assert.rejects(broken.approve(digits), { status: 409 })
})

test("import rejects untrusted endpoints, unsupported registrations, or multiple identities", () => {
  for (const base_url of ["http://sso.kaist.ac.kr/", "https://evil.test/", "https://sso.kaist.ac.kr.evil.test/", "https://name:password@sso.kaist.ac.kr/"]) {
    const input = state()
    input.sites[0].base_url = base_url
    assert.throws(() => validateState(input))
  }
  const multiple = state()
  multiple.sites.push(multiple.sites[0])
  assert.throws(() => validateState(multiple))
  for (const change of [{ version: "2.0" }, { ecc_private_key: "bad" }, { authenticator: "otp" }]) {
    const input = state()
    Object.assign(input.sites[0], change)
    assert.throws(() => validateState(input))
  }
  assert.throws(() => validateOrigin("http://100.64.0.1:3210"))
  assert.throws(() => validateOrigin("https://mini.example/path"))
})

test("extension export imports with correct passphrase and config has private permissions", async () => {
  const directory = await mkdtemp(join(tmpdir(), "kaikey-server-"))
  try {
    const blob = await encryptState(state(), "test-passphrase")
    await assert.rejects(decryptState(blob, "wrong"))
    const imported = await decryptState(blob, "test-passphrase")
    const config = await saveConfig(directory, { state: imported, origin: "https://mini.example" })
    assert.deepEqual(await loadConfig(directory), config)
    assert.match(config.token, /^[a-f0-9]{64}$/)
    assert.equal((await stat(directory)).mode & 0o777, 0o700)
    const file = join(directory, "config.json")
    assert.equal((await stat(file)).mode & 0o777, 0o600)
    assert.equal((await saveConfig(directory, { state: imported, origin: "https://mini.example" })).token, config.token)
    await chmod(file, 0o644)
    await assert.rejects(loadConfig(directory), /permissions/)
  } finally { await rm(directory, { recursive: true, force: true }) }
})

test("LaunchAgent safely quotes paths with spaces and XML characters", () => {
  const plist = launchAgentPlist({ node: "/path/node", cli: "/path/a&b/cli.mjs", directory: "/path/Application Support/Kaikey", logs: "/path/logs" })
  assert.ok(plist.includes("/path/a&amp;b/cli.mjs"))
  assert.ok(plist.includes("/path/Application Support/Kaikey"))
  assert.ok(plist.includes("<key>RunAtLoad</key><true/>"))
  assert.ok(!plist.includes("ecc_private_key"))
})

async function httpFixture(t) {
  const f = fixture()
  const token = "a".repeat(64)
  const server = await createApprovalServer({ token, origins: ["https://mini.example"], approve: f.approve })
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
  t.after(() => new Promise((resolve) => { server.close(resolve); server.closeAllConnections() }))
  const base = `http://127.0.0.1:${server.address().port}`
  const post = (changes = {}, body = { digits }) => httpFetch(`${base}/api/approve`, {
    method: "POST", headers: { host: "mini.example", origin: "https://mini.example", "content-type": "application/json", authorization: `Bearer ${token}`, ...changes },
    body: typeof body === "string" ? body : JSON.stringify(body)
  })
  return { ...f, post, base }
}

// Node fetch deliberately rewrites Host. Raw HTTP lets these tests exercise
// reverse-proxy hosts and malicious Host/Origin headers at the real boundary.
function httpFetch(url, { method = "GET", headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = request(url, { method, headers }, async (res) => {
      let content = ""
      for await (const chunk of res) content += chunk
      resolve({ status: res.statusCode, headers: new Headers(res.headers),
        json: async () => JSON.parse(content), text: async () => content })
    })
    req.on("error", reject)
    req.end(body)
  })
}

test("HTTP denies unauthenticated, cross-origin, forged host, malformed, and oversized requests", async (t) => {
  const f = await httpFixture(t)
  assert.equal((await f.post({ authorization: "Bearer wrong" })).status, 401)
  assert.equal((await f.post({ origin: "https://evil.example" })).status, 403)
  assert.equal((await f.post({ origin: "" })).status, 403)
  assert.equal((await f.post({ host: "evil.example" })).status, 403)
  assert.equal((await f.post({ "sec-fetch-site": "cross-site" })).status, 403)
  assert.equal((await f.post({ "content-type": "text/plain" })).status, 415)
  assert.equal((await f.post({}, "broken")).status, 400)
  assert.equal((await f.post({}, null)).status, 400)
  assert.equal((await f.post({}, "x".repeat(1025))).status, 413)
  assert.equal(f.approvals.length, 0)
  const approved = await f.post()
  assert.equal(approved.status, 200)
  assert.deepEqual(await approved.json(), { approved: true })
  assert.equal(f.approvals.length, 1)
  assert.equal(approved.headers.get("cache-control"), "no-store")
  assert.ok(approved.headers.get("content-security-policy").includes("frame-ancestors 'none'"))
})

test("HTTP throttles wrong access keys before querying KAIST", async (t) => {
  const f = await httpFixture(t)
  for (let i = 0; i < 5; i++) assert.equal((await f.post({ authorization: "wrong" })).status, 401)
  assert.equal((await f.post()).status, 429)
  assert.equal(f.approvals.length, 0)
})

test("approval page and script never contain device secrets and GET cannot approve", async (t) => {
  const f = await httpFixture(t)
  const page = await httpFetch(f.base, { headers: { host: "mini.example" } })
  assert.equal(page.status, 200)
  const html = await page.text()
  assert.ok(html.includes('inputmode="numeric"'))
  assert.ok(!html.includes("pending-token"))
  assert.ok(!html.includes("ecc_private_key"))
  assert.equal((await httpFetch(`${f.base}/api/approve`, { headers: { host: "mini.example" } })).status, 404)
  assert.equal(f.approvals.length, 0)
  const script = await readFile(new URL("../server/public/app.js", import.meta.url), "utf8")
  assert.ok(!script.includes("innerHTML"))
})
