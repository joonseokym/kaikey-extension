import assert from "node:assert/strict"
import test from "node:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createTelegramHandler, freshPrivateMessage, runTelegram, telegramApi,
  TelegramError, validateTelegramSettings, waitForTelegramPair } from "../server/telegram.mjs"
import { createApprover, ServiceError } from "../server/core.mjs"
import { loadTypeScript } from "./helpers/load-typescript.mjs"
import { loadConfig, privateWrite, saveConfig } from "../server/config.mjs"

const time = 1_800_000_000_000
const settings = { botToken: "123456:" + "a".repeat(32), ownerUserId: 123, ownerChatId: 123 }
function update(id = 1, text = "37") {
  return { update_id: id, message: { message_id: id, text, date: time / 1000,
    from: { id: 123, is_bot: false }, chat: { id: 123, type: "private" } } }
}
function fixture(approve = async () => ({ approved: true })) {
  const digits = [], replies = []
  const api = async (method, payload) => { replies.push({ method, payload }); return {} }
  const handle = createTelegramHandler({ settings, now: () => time, api,
    approve: async (number) => { digits.push(number); return approve(number) } })
  return { handle, digits, replies }
}

test("paired private chat can approve by sending only digits, including a leading zero", async () => {
  const f = fixture()
  await f.handle(update())
  await f.handle(update(2, " 7 "))
  assert.deepEqual(f.digits, ["37", "07"])
  assert.equal(f.replies[0].method, "sendMessage")
  assert.equal(f.replies[0].payload.chat_id, 123)
  assert.match(f.replies[0].payload.text, /승인했습니다/)
  assert.ok(!f.replies[0].payload.text.includes("37"))
})

test("foreign senders, groups, forwarded, edited, automated, stale, and business messages cannot approve or receive replies", async () => {
  const invalid = []
  for (const change of [
    { from: { id: 456, is_bot: false }, chat: { id: 456, type: "private" } },
    { chat: { id: -123, type: "group" } }, { chat: { id: 456, type: "private" } },
    { from: { id: 123, is_bot: true } }, { date: time / 1000 - 61 }, { date: time / 1000 + 6 },
    { forward_origin: {} }, { forward_date: 1 }, { forward_from: {} }, { forward_from_chat: {} },
    { edit_date: time / 1000 }, { via_bot: {} }, { business_connection_id: "business" },
    { guest_query_id: "guest" }, { is_from_offline: true }, { sender_chat: {} }
  ]) {
    const item = update()
    Object.assign(item.message, change)
    invalid.push(item)
  }
  invalid.push({ update_id: 1, edited_message: update().message })
  invalid.push({ update_id: 1, channel_post: update().message })
  const f = fixture()
  for (const item of invalid) await f.handle(item)
  assert.deepEqual(f.digits, [])
  assert.deepEqual(f.replies, [])
  assert.ok(freshPrivateMessage(update(), time))
})

test("help and arbitrary text only return instructions, never approve", async () => {
  const f = fixture()
  for (const text of ["/start", "/help", "123", "approve 37", "인증37", ""]) await f.handle(update(1, text))
  assert.deepEqual(f.digits, [])
  assert.equal(f.replies.length, 6)
  assert.ok(f.replies.every(({ payload }) => payload.text.includes("두 자리")))
})

test("mismatch feedback is useful and unexpected upstream errors never expose secrets", async () => {
  const mismatch = fixture(async () => { throw new ServiceError(422, "숫자가 일치하지 않습니다.") })
  await mismatch.handle(update())
  assert.equal(mismatch.replies[0].payload.text, "숫자가 일치하지 않습니다.")
  const broken = fixture(async () => { throw new Error("secret-private-key") })
  await broken.handle(update())
  assert.ok(!broken.replies[0].payload.text.includes("secret-private-key"))
  assert.match(broken.replies[0].payload.text, /KAIST 서버/)
})

test("Telegram digits use the shared KAIST challenge matching and duplicate approval guard", async () => {
  const { generateVnumber } = await loadTypeScript("src/lib/auth/index.ts")
  const challenge = "0123456789abcdef^test"
  const correct = await generateVnumber(challenge, "")
  let calls = 0
  const replies = []
  const approve = createApprover({ state: { device_id: "test", device_nm: "Test", os_ver: "Test", sites: [{
    base_url: "https://sso.kaist.ac.kr/auth/twofactor/mfa", authenticator: "push", version: "",
    ecc_private_key: "01".repeat(32), server_pubkey: "010001^aabb", sln_uu_id: "test" }] },
    generateVnumber, authCheck: async () => ({ result: true, id_token: "pending", challenge }),
    approveAuth: async () => { calls++; return { result: true } } })
  const handle = createTelegramHandler({ settings, approve, now: () => time,
    api: async (_method, payload) => replies.push(payload.text) })
  await handle(update(1, correct === "00" ? "01" : "00"))
  assert.equal(calls, 0)
  await handle(update(2, correct))
  assert.equal(calls, 1)
  await handle(update(3, correct))
  assert.equal(calls, 1)
  assert.match(replies[0], /일치하지/)
  assert.match(replies[1], /승인했습니다/)
  assert.match(replies[2], /이미 처리/)
})

test("Telegram API uses only HTTPS, rejects redirects, and redacts token-bearing network errors", async () => {
  let request
  const api = telegramApi(settings.botToken, async (url, options) => {
    request = { url, options }
    throw new Error(`Failed to fetch ${url}`)
  })
  await assert.rejects(api("getUpdates", { offset: 2 }), (error) => {
    assert.ok(error instanceof TelegramError)
    assert.ok(!error.message.includes(settings.botToken))
    return true
  })
  assert.ok(request.url.startsWith("https://api.telegram.org/bot"))
  assert.equal(request.options.redirect, "error")
  assert.deepEqual(JSON.parse(request.options.body), { offset: 2 })
  await assert.rejects(api("deleteWebhook"), /Unsupported/)
  assert.throws(() => telegramApi("bad"), /Invalid/)
  const limited = telegramApi(settings.botToken, async () => ({ ok: false, status: 429,
    json: async () => ({ ok: false, error_code: 429, description: "private response", parameters: { retry_after: 17 } }) }))
  await assert.rejects(limited("getMe"), (error) => error.retryAfter === 17 && !error.message.includes("private response"))
})

test("pairing accepts only the one-time deep link in a fresh direct message", async () => {
  const code = "b".repeat(32)
  const forged = update(11, `/start kaikey_${code}`)
  forged.message.forward_origin = {}
  const polls = []
  const result = await waitForTelegramPair({ code, offset: 10, now: () => time,
    signal: new AbortController().signal, api: async (method, payload) => {
      polls.push(payload.offset)
      return polls.length === 1 ? [update(9, `/start kaikey_${code}`), update(10, "37"), forged,
        update(12, `/start kaikey_${"c".repeat(32)}`)] : [update(13, `/start kaikey_${code}`)]
    } })
  assert.equal(result.from.id, 123)
  assert.deepEqual(polls, [10, 13])
})

test("worker drops offline backlog, handles new updates once, and does not reapprove after reply failure", async () => {
  const controller = new AbortController()
  const approved = [], offsets = [], errors = []
  let polls = 0
  await runTelegram({ settings, signal: controller.signal, now: () => time,
    approve: async (digits) => approved.push(digits), onError: (message) => errors.push(message),
    api: async (method, payload) => {
      if (method === "getWebhookInfo") return { url: "" }
      if (method === "sendMessage") throw new Error("private bot URL")
      offsets.push(payload.offset)
      polls++
      if (polls === 1) return [update(5, "12")]
      if (polls === 2) return [update(5, "12"), update(6), update(6)]
      if (polls === 3) return [update(6)]
      controller.abort()
      return []
    } })
  assert.deepEqual(approved, ["37"])
  assert.deepEqual(offsets, [-1, 6, 7, 7])
  assert.deepEqual(errors, ["Telegram reply failed; approval was not retried."])
})

test("worker retries network/rate-limit errors with backoff and never clears another bot webhook", async () => {
  const controller = new AbortController()
  const sleeps = [], methods = [], errors = []
  await runTelegram({ settings, signal: controller.signal, approve: async () => assert.fail("unexpected approval"),
    onError: (message) => errors.push(message),
    api: async (method) => { methods.push(method); return { url: "https://existing.example/webhook" } },
    sleep: async (wait) => { sleeps.push(wait); if (sleeps.length === 2) controller.abort() } })
  assert.deepEqual(methods, ["getWebhookInfo", "getWebhookInfo"])
  assert.deepEqual(sleeps, [1000, 2000])
  assert.ok(errors.every((message) => !message.includes("existing.example")))
  const retryController = new AbortController()
  await runTelegram({ settings, signal: retryController.signal, approve: async () => assert.fail(),
    api: async () => { throw new TelegramError(429, 17) },
    sleep: async (wait) => { assert.equal(wait, 17_000); retryController.abort() } })
})

test("Telegram config stays private and survives reimport of the browser registration", async () => {
  const directory = await mkdtemp(join(tmpdir(), "kaikey-telegram-"))
  try {
    const state = { device_id: "test", device_nm: "Test", os_ver: "Test", sites: [{
      base_url: "https://sso.kaist.ac.kr/auth/twofactor/mfa", authenticator: "push", version: "",
      ecc_private_key: "01".repeat(32), server_pubkey: "010001^aabb", sln_uu_id: "test" }] }
    const config = await saveConfig(directory, { state, origin: "https://mini.example" })
    await privateWrite(join(directory, "config.json"), JSON.stringify({ ...config, telegram: settings, webEnabled: false }))
    const updated = await saveConfig(directory, { state, origin: "https://mini.example:8443" })
    assert.deepEqual(updated.telegram, settings)
    assert.equal(updated.webEnabled, false)
    assert.equal((await loadConfig(directory)).telegram.ownerUserId, 123)
    assert.throws(() => validateTelegramSettings({ ...settings, ownerChatId: 456 }))
    assert.throws(() => validateTelegramSettings({ ...settings, ownerUserId: "123" }))
  } finally { await rm(directory, { recursive: true, force: true }) }
})
