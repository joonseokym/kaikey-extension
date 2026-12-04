import assert from "node:assert/strict"
import test from "node:test"
import { loadTypeScript } from "./helpers/load-typescript.mjs"

const {
  KOREA_OTP_TTL_MS,
  completeKoreaSecondAuth,
  isKoreaSecondAuthPage,
  matchesMaskedEmail,
  requestKoreaEmailOtp,
  resetKoreaOtpAttempt,
  verifyKoreaEmailOtp
} = await loadTypeScript("src/lib/korea/sso.ts")

class Form {
  tagName = "FORM"
  submitted = false
  attrs = { action: "/Login.eps", method: "POST" }
  getAttribute(name) { return this.attrs[name] ?? null }
  submit() { this.submitted = true }
}

function fixture(replies = []) {
  const form = new Form()
  const doc = {
    location: { href: "https://sso.korea.ac.kr/svc/tk/Auth.eps?id=ams" },
    getElementById(id) { return id === "sso_option_change" ? form : null },
    defaultView: { HTMLFormElement: Form }
  }
  const calls = []
  let time = 1_000_000
  const options = {
    document: doc,
    expectedEmail: "student@daum.net",
    now: () => time,
    fetch: async (url, init) => {
      calls.push({ url, init })
      assert.ok(replies.length, `Unexpected request: ${url}`)
      const next = replies.shift()
      if (next instanceof Error) throw next
      return new Response(JSON.stringify(next), { status: 200 })
    }
  }
  return { form, doc, calls, options, setTime: (value) => { time = value } }
}

const masked = { maskEmail: "stu****@daum.net" }
const sent = { returnCode: "0000", maskEmail: "stu****@daum.net" }
const verified = { returnCode: "0000" }

test("recognizes only the KU second-auth form and its real login destination", () => {
  const { doc, form } = fixture()
  assert.equal(isKoreaSecondAuthPage(doc), true)
  assert.equal(isKoreaSecondAuthPage(doc, "https://example.com/Login.eps"), false)
  form.attrs.action = "https://example.com/Login.eps"
  assert.equal(isKoreaSecondAuthPage(doc), false)
  form.attrs.action = "/Login.eps"
  form.attrs.method = "GET"
  assert.equal(isKoreaSecondAuthPage(doc), false)
  form.attrs.method = "POST"
  form.tagName = "DIV"
  assert.equal(isKoreaSecondAuthPage(doc), false)
  doc.getElementById = () => null // The password page has no second-auth form.
  assert.equal(isKoreaSecondAuthPage(doc), false)
})

test("recipient masks must match the configured mailbox and exact domain", () => {
  assert.equal(matchesMaskedEmail("stu****@Daum.net", "student@daum.net"), true)
  assert.equal(matchesMaskedEmail("st•••nt@daum.net", "student@daum.net"), true)
  assert.equal(matchesMaskedEmail("stu***@daum.net", "another@daum.net"), false)
  assert.equal(matchesMaskedEmail("stu***@daum.net", "student@kakao.com"), false)
  assert.equal(matchesMaskedEmail("stu***@d***.net", "student@daum.net"), false)
  assert.equal(matchesMaskedEmail("a.b***@daum.net", "axbanything@daum.net"), false)
  assert.equal(matchesMaskedEmail("student@daum.net", "student@daum.net"), true)
  assert.equal(matchesMaskedEmail("invalid", "student@daum.net"), false)
})

test("SSO step-up from an existing session submits to the observed Auth.eps destination", async () => {
  const { doc, form, options } = fixture([masked, sent, verified])
  form.attrs.action = "https://sso.korea.ac.kr/svc/tk/Auth.eps"
  assert.equal(isKoreaSecondAuthPage(doc), true)
  await requestKoreaEmailOtp(options)
  await verifyKoreaEmailOtp("123456", options)
  completeKoreaSecondAuth(options)
  assert.equal(form.submitted, true)
  form.attrs.action = "/unrelated.eps"
  assert.equal(isKoreaSecondAuthPage(doc), false)
})

test("the observed string zero error code is successful for email masking and OTP", async () => {
  const { form, options } = fixture([
    { ...masked, errCd: "0" }, { ...sent, errCd: "0" }, { ...verified, errCd: "0" }
  ])
  await requestKoreaEmailOtp(options)
  await verifyKoreaEmailOtp("123456", options)
  completeKoreaSecondAuth(options)
  assert.equal(form.submitted, true)
})

test("a primary-login page cannot send or verify an OTP", () => {
  const { doc, calls, options } = fixture([])
  doc.getElementById = () => null
  assert.throws(() => requestKoreaEmailOtp(options), /2차 보안인증/)
  assert.throws(() => verifyKoreaEmailOtp("123456", options), /2차 보안인증/)
  assert.equal(calls.length, 0)
})

test("sends and verifies once with the existing browser session, then submits existing form", async () => {
  const { doc, form, calls, options } = fixture([masked, sent, verified])
  const pending = requestKoreaEmailOtp(options)
  assert.equal(resetKoreaOtpAttempt(doc), false)
  assert.equal(requestKoreaEmailOtp(options), pending)
  const result = await pending
  assert.deepEqual(result, {
    maskedEmail: sent.maskEmail,
    requestedAt: 1_000_000,
    expiresAt: 1_000_000 + KOREA_OTP_TTL_MS
  })
  assert.equal(calls.length, 2)
  assert.ok(calls[0].url.endsWith("/korea/EmailMasking.eps"))
  assert.ok(calls[1].url.endsWith("/korea/auth/IOPOtpReq.eps"))
  for (const { init } of calls) {
    assert.equal(init.method, "POST")
    assert.equal(init.credentials, "same-origin")
    assert.equal(init.mode, "same-origin")
    assert.equal(init.redirect, "error")
    assert.equal(init.body, undefined)
  }
  assert.throws(() => completeKoreaSecondAuth(options), /이메일 인증을 완료/)
  await verifyKoreaEmailOtp("123456", options)
  assert.equal(calls[2].init.body, "cert_no=123456&div=scnd")
  assert.ok(calls[2].url.endsWith("/korea/auth/IOPOtpVerify.eps"))
  await assert.rejects(verifyKoreaEmailOtp("654321", options), /이미 제출/)
  assert.equal(calls.length, 3)
  completeKoreaSecondAuth(options)
  assert.equal(form.submitted, true)
  assert.equal(resetKoreaOtpAttempt(doc), false)
  assert.throws(() => completeKoreaSecondAuth(options), /이메일 인증을 완료/)
})

test("missing or mismatched masking never sends an OTP", async () => {
  for (const reply of [{}, { maskEmail: "different@daum.net" }, { errCd: "EXPIRED" }]) {
    const { calls, options } = fixture([reply])
    await assert.rejects(requestKoreaEmailOtp(options))
    assert.equal(calls.length, 1)
  }
})

test("a failed request requires an explicit retry and does not expose server details", async () => {
  const { doc, calls, options } = fixture([
    masked, { returnCode: "1401", returnMessage: "private server data" }, masked, sent
  ])
  await assert.rejects(requestKoreaEmailOtp(options), (error) => {
    assert.ok(!error.message.includes("private server data"))
    return true
  })
  await assert.rejects(requestKoreaEmailOtp(options))
  assert.equal(calls.length, 2)
  assert.equal(resetKoreaOtpAttempt(doc), true)
  await requestKoreaEmailOtp(options)
  assert.equal(calls.length, 4)
})

test("invalid, unsolicited, or expired codes do not reach verification endpoint", async () => {
  const { calls, options, setTime } = fixture([masked, sent])
  await assert.rejects(verifyKoreaEmailOtp("123456", options), /요청이 없습니다/)
  await requestKoreaEmailOtp(options)
  await assert.rejects(verifyKoreaEmailOtp("12 345", options), /숫자 6자리/)
  setTime(1_000_000 + KOREA_OTP_TTL_MS)
  await assert.rejects(verifyKoreaEmailOtp("123456", options), /만료/)
  assert.equal(calls.length, 2)
})

test("rejected verification never submits or retries automatically", async () => {
  const { doc, form, calls, options } = fixture([masked, sent, { returnCode: "1401" }])
  await requestKoreaEmailOtp(options)
  await assert.rejects(verifyKoreaEmailOtp("123456", options), /거절/)
  await assert.rejects(verifyKoreaEmailOtp("123456", options), /이미 제출/)
  assert.throws(() => completeKoreaSecondAuth(options))
  assert.equal(form.submitted, false)
  assert.equal(calls.length, 3)
  assert.equal(resetKoreaOtpAttempt(doc), true)
})

test("changing the destination after verification prevents submitting to it", async () => {
  const { form, options } = fixture([masked, sent, verified])
  await requestKoreaEmailOtp(options)
  await verifyKoreaEmailOtp("123456", options)
  form.attrs.action = "https://example.com/Login.eps"
  assert.throws(() => completeKoreaSecondAuth(options), /2차 보안인증/)
  assert.equal(form.submitted, false)
})

test("cancelling before sending or between masking and sending makes no OTP request", async () => {
  const first = fixture([masked, sent])
  const cancelled = new AbortController()
  cancelled.abort()
  await assert.rejects(requestKoreaEmailOtp({ ...first.options, signal: cancelled.signal }), /중단/)
  assert.equal(first.calls.length, 0)

  const second = fixture([masked, sent])
  const controller = new AbortController()
  const request = second.options.fetch
  await assert.rejects(requestKoreaEmailOtp({ ...second.options, signal: controller.signal,
    fetch: async (...args) => { const result = await request(...args); controller.abort(); return result }
  }), /중단/)
  assert.equal(second.calls.length, 1)
})
