import assert from "node:assert/strict"
import test from "node:test"
import { loadTypeScript } from "./helpers/load-typescript.mjs"
const {
  beginDaumOtpWatch,
  pollDaumOtp,
  parseDaumReceivedAt,
  extractKoreaOtpCode,
  parseKoreaOtpMessage
} = await loadTypeScript("src/lib/korea/daum-mail.ts")

// Synthetic messages only: no real account, mail contents, or OTPs are fixtures.
const receivedAt = Date.parse("2026-10-14T21:30:01+09:00")
const request = { expectedRecipient: "fixture@daum.net", requestedAt: receivedAt - 1000, baselineIds: ["old"] }
const message = {
  id: "new-otp",
  from: { addr: "no-reply@korea.ac.kr", name: "고려대학교" },
  toList: [{ addr: request.expectedRecipient }],
  subject: "[고려대학교] 통합로그인 이메일 OTP 인증",
  recvTime: "20261014213001",
  contents: '<div>고려대학교 KUPID 인증번호: <strong>123456</strong></div>',
  folderId: "INBOX"
}

function koreaTimestamp(time) {
  return new Date(time + 9 * 60 * 60_000).toISOString().slice(0, 19).replace(/[-T:]/g, "")
}

async function withMailbox(replies, run, hostname = "mail.daum.net") {
  const originalFetch = globalThis.fetch
  const originalLocation = globalThis.location
  const calls = []
  globalThis.location = { protocol: "https:", hostname, origin: `https://${hostname}` }
  globalThis.fetch = async (url, init) => {
    calls.push({ url, init })
    assert.equal(init.method, "GET")
    assert.equal(init.credentials, "same-origin")
    assert.equal(init.redirect, "error")
    assert.equal(init.body, undefined)
    assert.ok(url.startsWith(`https://${hostname}/api/v2/`))
    assert.ok(replies.length, "Unexpected mail query")
    const next = replies.shift()
    if (next instanceof Response) return next
    return new Response(JSON.stringify(next), { headers: { "content-type": "application/json" } })
  }
  try {
    await run(calls)
  } finally {
    globalThis.fetch = originalFetch
    if (originalLocation === undefined) delete globalThis.location
    else globalThis.location = originalLocation
  }
}

test("provider timestamps use Korea time and invalid dates fail closed", () => {
  assert.equal(parseDaumReceivedAt(message.recvTime), receivedAt)
  for (const value of ["20260230213001", "20261014246000", "20260014213001", "123456", 20261014213001, undefined]) {
    assert.equal(parseDaumReceivedAt(value), null)
  }
})

test("only a uniquely labelled KU code is extracted, never arbitrary six digits", () => {
  assert.equal(extractKoreaOtpCode(message.subject, message.contents), "123456")
  assert.equal(extractKoreaOtpCode(message.subject, '<table><tr><td>인증번호</td><td style="font-size:24px">123456</td></tr></table>'), "123456")
  assert.equal(extractKoreaOtpCode("Korea University", "Your verification code is 123456."), "123456")
  assert.equal(extractKoreaOtpCode(message.subject, "인증번호: &#49;&#50;&#51;&#52;&#53;&#54;"), "123456")
  assert.equal(extractKoreaOtpCode(message.subject, '<style>123456</style><div>로그인 관련 연락처 123456</div>'), null)
  assert.equal(extractKoreaOtpCode("other service", "인증번호: 123456"), null)
  assert.equal(extractKoreaOtpCode(message.subject, "인증번호: 1234567"), null)
  assert.equal(extractKoreaOtpCode(message.subject, "인증번호: 123456, 새 인증번호: 654321"), null)
  assert.equal(extractKoreaOtpCode(message.subject, "인증번호: 123456, 인증번호: 123456"), "123456")
  assert.equal(extractKoreaOtpCode(message.subject, "<blockquote>인증번호: 123456</blockquote>"), null)
  assert.equal(extractKoreaOtpCode(message.subject, '<script>"인증번호 123456"</script>'), null)
})

test("the observed KU email template extracts only the labelled OTP", () => {
  // Structure matches the observed template; all values remain synthetic.
  const template = {
    ...message,
    from: { addr: "mfa@korea.ac.kr" },
    subject: "[고려대학교] 일회용 인증번호(OTP) 안내",
    contents: '<div>[인증번호 안내]</div><p>요청하신 일회용 인증번호(OTP)입니다.</p><table><tr><td>인증번호:</td><td>[ 123456 ]</td></tr><tr><td>유효시간:</td><td>[2026-10-14 21:35:00]</td></tr></table><p>고려대학교</p>'
  }
  assert.equal(parseKoreaOtpMessage(template, request, receivedAt + 1000)?.code, "123456")
})

test("stale, baseline, wrong sender or recipient, forged and future messages are rejected", () => {
  assert.deepEqual(parseKoreaOtpMessage(message, request, receivedAt + 1000), {
    code: "123456", messageId: "new-otp", receivedAt
  })
  const rejected = [
    { ...message, id: "old" },
    { ...message, recvTime: "20261014212959" },
    { ...message, from: { addr: "fake@korea.ac.kr.evil.example" } },
    { ...message, from: { addr: "school@example.com", name: "고려대학교" } },
    { ...message, toList: [{ addr: "someone-else@daum.net" }] },
    { ...message, toList: undefined },
    { ...message, isForged: true },
    { ...message, isPretend: true },
    { ...message, folderId: "SENT" },
    { ...message, recvTime: "20261014213100" }
  ]
  for (const candidate of rejected) assert.equal(parseKoreaOtpMessage(candidate, request, receivedAt + 1000), null)
})

test("baseline checks logged-in recipient and snapshots existing IDs before sending", async () => {
  await withMailbox([
    { accounts: [{ email: request.expectedRecipient, defaultFrom: true }] },
    { mails: [{ id: "old" }, { id: "another-old" }] }
  ], async (calls) => {
    assert.deepEqual(await beginDaumOtpWatch(request), { baselineIds: ["old", "another-old"], accountEmail: request.expectedRecipient })
    assert.equal(calls.length, 2)
    assert.ok(calls[0].url.endsWith("setting/basic"))
    assert.ok(calls[1].url.includes("folderId=INBOX"))
  })
})

test("account identity accepts documented hanmail/daum alias only with the same full local part", async () => {
  for (const [expectedRecipient, accountEmail] of [
    ["fixture@hanmail.net", "fixture@daum.net"],
    ["fixture@daum.net", "fixture@hanmail.net"]
  ]) {
    await withMailbox([{ accounts: [{ email: accountEmail }] }, { mails: [] }], async () => {
      assert.deepEqual(await beginDaumOtpWatch({ expectedRecipient }), { baselineIds: [], accountEmail: expectedRecipient })
    })
  }
  for (const accountEmail of ["different@daum.net", "fixture@kakao.com", "fixture@hanmail.net.evil.example", "fixture@hanmail2.net"]) {
    await withMailbox([{ accounts: [{ email: accountEmail }] }], async (calls) => {
      await assert.rejects(beginDaumOtpWatch({ expectedRecipient: "fixture@hanmail.net" }), { code: "WRONG_ACCOUNT" })
      assert.equal(calls.length, 1)
    })
  }
  assert.equal(parseKoreaOtpMessage(message, { ...request, expectedRecipient: "fixture@hanmail.net" }, receivedAt + 1000), null)
})

test("wrong accounts and changed baseline schema stop before OTP request", async () => {
  await withMailbox([{ accounts: [{ email: "other@daum.net" }] }], async (calls) => {
    await assert.rejects(beginDaumOtpWatch(request), { code: "WRONG_ACCOUNT" })
    assert.equal(calls.length, 1)
  })
  await withMailbox([{ accounts: [{ email: request.expectedRecipient }] }, { mails: [{ id: "../bad-id" }] }], async () => {
    await assert.rejects(beginDaumOtpWatch(request), { code: "API_UNAVAILABLE" })
  })
})

test("Kakao uses the same observed GET contract and only fetches new KU message bodies", async () => {
  const requestedAt = Date.now() - 1000
  const fresh = { ...message, recvTime: koreaTimestamp(Date.now()) }
  await withMailbox([
    { mails: [{ ...fresh, id: "old" }, { ...fresh, id: "unrelated", from: { addr: "other@example.com" } }, fresh] },
    fresh
  ], async (calls) => {
    const otp = await pollDaumOtp({ ...request, requestedAt })
    assert.equal(otp.code, "123456")
    assert.equal(otp.messageId, fresh.id)
    assert.equal(calls.length, 2)
    assert.ok(calls[1].url.includes(`mails/${fresh.id}?`))
  }, "mail.kakao.com")
})

test("valid JSON served as text/plain works for account baseline and OTP polling", async () => {
  const requestedAt = Date.now() - 1000
  const fresh = { ...message, recvTime: koreaTimestamp(Date.now()) }
  const plainJson = (data) => new Response(JSON.stringify(data), { headers: { "content-type": "text/plain; charset=utf-8" } })
  await withMailbox([
    plainJson({ accounts: [{ email: request.expectedRecipient }] }),
    plainJson({ mails: [{ id: "old" }] }),
    plainJson({ mails: [fresh], total: 1 }),
    plainJson(fresh)
  ], async (calls) => {
    const baseline = await beginDaumOtpWatch(request)
    assert.deepEqual(baseline.baselineIds, ["old"])
    const otp = await pollDaumOtp({ ...request, requestedAt, baselineIds: baseline.baselineIds })
    assert.equal(otp.code, "123456")
    assert.equal(calls.length, 4)
  })
})

test("multiple matching new messages stop instead of choosing a potentially wrong challenge", async () => {
  const requestedAt = Date.now() - 1000
  const fresh = { ...message, recvTime: koreaTimestamp(Date.now()) }
  const another = { ...fresh, id: "second-new", contents: "고려대학교 인증번호: 654321" }
  await withMailbox([{ mails: [fresh, another] }, fresh, another], async () => {
    await assert.rejects(pollDaumOtp({ ...request, requestedAt }), { code: "AMBIGUOUS_OTP" })
  })
})

test("auth errors and changed responses never expose provider response contents", async () => {
  for (const response of [
    new Response("private server details", { status: 401 }),
    new Response("<!doctype html><html><title>로그인</title><body>private login page</body></html>", { headers: { "content-type": "text/html" } }),
    new Response("<!doctype html><html><title>로그인</title><body>private login page</body></html>", { headers: { "content-type": "text/plain" } })
  ]) {
    await withMailbox([response], async () => {
      await assert.rejects(beginDaumOtpWatch(request), (error) => error.code === "AUTH_REQUIRED" && !error.message.includes("private"))
    })
  }
  await withMailbox([{ accounts: [{ email: request.expectedRecipient }] }, { changed: true }], async () => {
    await assert.rejects(beginDaumOtpWatch(request), { code: "API_UNAVAILABLE" })
  })
  for (const body of ["private malformed JSON {", "null", "[]"]) {
    await withMailbox([new Response(body, { headers: { "content-type": "text/plain" } })], async () => {
      await assert.rejects(beginDaumOtpWatch(request), (error) => error.code === "API_UNAVAILABLE" && !error.message.includes("private"))
    })
  }
})

test("expired polls and unsupported pages make no mailbox requests", async () => {
  await withMailbox([], async (calls) => {
    await assert.rejects(pollDaumOtp({ ...request, requestedAt: Date.now() - 301_000 }), { code: "INVALID_REQUEST" })
    assert.equal(calls.length, 0)
  })
  await withMailbox([], async (calls) => {
    await assert.rejects(beginDaumOtpWatch(request), { code: "UNSUPPORTED_MAIL_PAGE" })
    assert.equal(calls.length, 0)
  }, "example.com")
})
