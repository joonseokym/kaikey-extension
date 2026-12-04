import assert from "node:assert/strict"
import test from "node:test"
import { loadTypeScript } from "./helpers/load-typescript.mjs"

const { installKoreaBackground, reattachKoreaTabs } = await loadTypeScript("src/lib/korea/background.ts")
const { KOREA_JOB_KEY, KOREA_SETTINGS_KEY, KOREA_STATUS_KEY, disableKoreaAutomation } =
  await loadTypeScript("src/lib/korea/settings.ts")

function fixture({ poll = null, baseline } = {}) {
  const local = { [KOREA_SETTINGS_KEY]: { enabled: true, email: "student@daum.net" } }
  const session = {}
  const listeners = {}
  const event = (name) => ({ addListener: (listener) => { listeners[name] = listener } })
  const area = (values) => ({
    get: async (key) => ({ [key]: structuredClone(values[key]) }),
    set: async (data) => { Object.assign(values, structuredClone(data)) },
    remove: async (key) => { delete values[key] }
  })
  const mailCalls = []
  globalThis.chrome = {
    runtime: { id: "test-extension", onMessage: event("message"), onInstalled: event("installed") },
    storage: { local: area(local), session: area(session), onChanged: event("storage") },
    tabs: {
      query: async () => [{ id: 22, discarded: false, url: "https://mail.daum.net/" }],
      get: async () => ({ id: 22, status: "complete", url: "https://mail.daum.net/" }),
      create: async () => { throw new Error("An existing mailbox should be reused") },
      sendMessage: async (id, message) => {
        assert.equal(id, 22)
        mailCalls.push(message)
        if (message.type === "korea-mail:ready") return { ok: true }
        if (message.type === "korea-mail:baseline") {
          return baseline ? baseline(message) : { ok: true, data: { baselineIds: ["old-mail"] } }
        }
        return { ok: true, data: typeof poll === "function" ? poll(message) : poll }
      },
      onRemoved: event("removed"), onUpdated: event("updated")
    }
  }
  installKoreaBackground()
  const sender = { id: "test-extension", tab: { id: 11 }, frameId: 0,
    documentId: "original-document", url: "https://sso.korea.ac.kr/svc/tk/Auth.eps" }
  const send = (message, source = sender) => new Promise((resolve) => {
    assert.equal(listeners.message(message, source, resolve), true)
  })
  async function prepare() {
    const result = await send({ type: "korea:prepare" })
    assert.equal(result.ok, true, result.error)
    return result.data.requestId
  }
  async function requested(requestId) {
    const requestedAt = Date.now()
    const reply = await send({ type: "korea:requested", requestId, requestedAt,
      expiresAt: requestedAt + 300_000 })
    assert.equal(reply.ok, true, reply.error)
    return requestedAt
  }
  return { local, session, listeners, sender, send, prepare, requested, mailCalls }
}

test("baseline precedes the request, and a new code is delivered once without persistence", async () => {
  const f = fixture({ poll: () => ({ code: "123456", messageId: "new-mail", receivedAt: Date.now() }) })
  const requestId = await f.prepare()
  assert.equal(f.session[KOREA_JOB_KEY].phase, "prepared")
  assert.deepEqual(f.mailCalls.map((call) => call.type), ["korea-mail:ready", "korea-mail:baseline"])
  await f.requested(requestId)
  const reply = await f.send({ type: "korea:poll", requestId })
  assert.deepEqual(reply, { ok: true, data: { code: "123456" } })
  assert.equal(f.session[KOREA_JOB_KEY].phase, "verifying")
  assert.ok(!JSON.stringify(f.session).includes("123456"))
  assert.ok(!JSON.stringify(f.local).includes("123456"))
  assert.equal((await f.send({ type: "korea:poll", requestId })).ok, false)
  await f.send({ type: "korea:finish", requestId, success: true })
  assert.equal(f.session[KOREA_JOB_KEY], undefined)
  assert.equal(f.session[KOREA_STATUS_KEY].state, "success")
})

test("initial credentials, foreign pages, frames and other documents cannot own a job", async () => {
  const f = fixture()
  for (const change of [{ url: "https://example.com/" }, { frameId: 1 }, { id: "other-extension" }]) {
    assert.equal((await f.send({ type: "korea:prepare" }, { ...f.sender, ...change })).ok, false)
  }
  assert.equal(f.mailCalls.length, 0)
  const requestId = await f.prepare()
  for (const change of [{ tab: { id: 33 } }, { documentId: "new-document" }]) {
    assert.equal((await f.send({ type: "korea:poll", requestId }, { ...f.sender, ...change })).ok, false)
  }
  assert.equal(f.session[KOREA_JOB_KEY].phase, "prepared")
})

test("concurrent SSO tabs cannot create competing OTP requests", async () => {
  let release
  const gate = new Promise((resolve) => { release = resolve })
  const f = fixture({ baseline: async () => { await gate; return { ok: true, data: { baselineIds: [] } } } })
  const first = f.send({ type: "korea:prepare" })
  // Wait for the first asynchronous mailbox check to hold the reservation.
  await new Promise((resolve) => setImmediate(resolve))
  const second = await f.send({ type: "korea:prepare" }, { ...f.sender, tab: { id: 33 } })
  assert.equal(second.ok, false)
  release()
  assert.equal((await first).ok, true)
  assert.equal(f.mailCalls.filter((call) => call.type === "korea-mail:baseline").length, 1)
})

test("wrong mailbox stops before requesting OTP and releases the reservation", async () => {
  const f = fixture({ baseline: async () => ({ ok: false, error: "설정한 OTP 수신 주소와 로그인한 메일 계정이 다릅니다." }) })
  assert.equal((await f.send({ type: "korea:prepare" })).ok, false)
  assert.equal(f.session[KOREA_JOB_KEY], undefined)
  assert.equal(f.session[KOREA_STATUS_KEY].state, "error")
})

test("stale, baseline, invalid and future OTP replies never reach verification", async () => {
  for (const candidate of [
    { code: "123456", messageId: "old-mail", receivedAt: Date.now() },
    { code: "123456", messageId: "new-mail", receivedAt: Date.now() - 60_000 },
    { code: "not-an-otp", messageId: "new-mail", receivedAt: Date.now() },
    { code: "123456", messageId: "new-mail", receivedAt: Date.now() + 60_000 }
  ]) {
    const f = fixture({ poll: candidate })
    const requestId = await f.prepare()
    await f.requested(requestId)
    assert.equal((await f.send({ type: "korea:poll", requestId })).ok, false)
    assert.equal(f.session[KOREA_JOB_KEY].phase, "waiting")
  }
})

test("invalid expiry and polling before OTP dispatch are rejected", async () => {
  const f = fixture()
  const requestId = await f.prepare()
  assert.equal((await f.send({ type: "korea:poll", requestId })).ok, false)
  for (const expiresAt of [NaN, Infinity, Date.now() - 1000, Date.now() + 999_000]) {
    assert.equal((await f.send({ type: "korea:requested", requestId, requestedAt: Date.now(), expiresAt })).ok, false)
  }
  assert.equal(f.mailCalls.filter((call) => call.type === "korea-mail:poll").length, 0)
})

test("disabled settings cancel work and disabling is independent of unsaved email input", async () => {
  const f = fixture()
  const requestId = await f.prepare()
  await disableKoreaAutomation()
  assert.deepEqual(f.local[KOREA_SETTINGS_KEY], { email: "student@daum.net", enabled: false })
  assert.equal((await f.send({ type: "korea:poll", requestId })).ok, false)
  assert.equal((await f.send({ type: "korea:prepare" })).ok, false)
})

test("closing or navigating the SSO tab releases its active job", async () => {
  for (const event of ["removed", "updated"]) {
    const f = fixture()
    await f.prepare()
    if (event === "removed") f.listeners.removed(11)
    else f.listeners.updated(11, { status: "loading" })
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(f.session[KOREA_JOB_KEY], undefined)
    assert.equal(f.session[KOREA_STATUS_KEY].state, "error")
  }
})

test("extension reload reattaches mailbox before SSO without refreshing either page", async () => {
  const injected = []
  globalThis.chrome = {
    runtime: { getManifest: () => ({ content_scripts: [
      { matches: ["https://sso.kaist.ac.kr/*"], js: ["kaist.js"] },
      { matches: ["https://sso.korea.ac.kr/*"], js: ["korea-otp.js"] },
      { matches: ["https://mail.daum.net/*", "https://mail.kakao.com/*"], js: ["korea-mail.js"] }
    ] }) },
    tabs: { query: async ({ url }) => url[0].includes("mail.")
      ? [{ id: 22, status: "complete" }, { id: 33, status: "loading" }, { id: 44, status: "complete", discarded: true }]
      : [{ id: 11, status: "complete" }] },
    scripting: { executeScript: async (args) => { injected.push(args) } }
  }
  await reattachKoreaTabs()
  assert.deepEqual(injected.map((args) => [args.target.tabId, args.files]), [
    [22, ["korea-mail.js"]], [11, ["korea-otp.js"]]
  ])
  assert.ok(injected.every((args) => args.world === "ISOLATED" && args.target.frameIds[0] === 0))
})
