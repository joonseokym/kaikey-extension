/**
 * Korea University second-factor email OTP, using the page's existing session.
 *
 * Protocol checked against the public SSO page's otpReq/otpVerify functions and
 * ku-portal-mcp at b15886080faa0c721b57859ff0d9baa81c42d4e8. No password or SSO
 * form value is read, copied into extension storage, or sent to another origin.
 */
export const KOREA_SSO_ORIGIN = "https://sso.korea.ac.kr"
export const KOREA_OTP_TTL_MS = 5 * 60 * 1000

export type KoreaSsoOptions = {
  document?: Document
  url?: string
  fetch?: typeof fetch
  now?: () => number
  expectedEmail?: string
  signal?: AbortSignal
}

export type KoreaEmailOtpRequest = {
  maskedEmail: string
  requestedAt: number
  expiresAt: number
}

type JsonObject = Record<string, unknown>
type Attempt = {
  form: HTMLFormElement
  request: Promise<KoreaEmailOtpRequest>
  result?: KoreaEmailOtpRequest
  verification?: Promise<void>
  verified: boolean
  submitted: boolean
  busy: boolean
}

// Retain only operation state for this document. In particular, do not retain
// OTPs, credentials, hidden form fields, cookies, or responses.
const attempts = new WeakMap<Document, Attempt>()

function context(options: KoreaSsoOptions) {
  const doc = options.document ?? document
  const url = options.url ?? doc.location?.href
  return {
    doc,
    url,
    request: options.fetch ?? globalThis.fetch.bind(globalThis),
    now: options.now ?? Date.now
  }
}

function secondAuthForm(doc: Document, url: string): HTMLFormElement | null {
  try {
    if (new URL(url).origin !== KOREA_SSO_ORIGIN) return null
    const form = doc.getElementById("sso_option_change") as HTMLFormElement | null
    if (!form || form.tagName !== "FORM") return null
    const action = new URL(form.getAttribute("action") || "", url)
    if (
      action.origin !== KOREA_SSO_ORIGIN ||
      !["/Login.eps", "/svc/tk/Auth.eps"].includes(action.pathname) ||
      (form.getAttribute("method") || "").toLowerCase() !== "post"
    ) {
      return null
    }
    return form
  } catch {
    return null
  }
}

/** The password-login page also loads OTP JavaScript; never use that as a signal. */
export function isKoreaSecondAuthPage(
  doc: Document = document,
  url: string = doc.location?.href
): boolean {
  return secondAuthForm(doc, url) !== null
}

function requireSecondAuth(doc: Document, url: string): HTMLFormElement {
  const form = secondAuthForm(doc, url)
  if (!form) {
    throw new Error("고려대 2차 보안인증 화면에서만 실행할 수 있습니다.")
  }
  return form
}

async function postJson(
  request: typeof fetch,
  path: string,
  body?: URLSearchParams,
  signal?: AbortSignal
): Promise<JsonObject> {
  const controller = new AbortController()
  const abort = () => controller.abort()
  if (signal?.aborted) controller.abort()
  signal?.addEventListener("abort", abort, { once: true })
  const timeout = setTimeout(abort, 10_000)
  try {
    if (controller.signal.aborted) throw new Error("cancelled")
    const response = await request(KOREA_SSO_ORIGIN + path, {
      method: "POST",
      credentials: "same-origin",
      mode: "same-origin",
      redirect: "error",
      cache: "no-store",
      signal: controller.signal,
      headers: {
        Accept: "application/json",
        "X-Requested-With": "XMLHttpRequest",
        ...(body
          ? { "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8" }
          : {})
      },
      ...(body ? { body: body.toString() } : {})
    })
    if (!response.ok) {
      throw new Error("인증 세션이 만료되었습니다.")
    }
    const result: unknown = await response.json()
    if (!result || typeof result !== "object" || Array.isArray(result)) {
      throw new Error("인증 응답 형식이 변경되었습니다.")
    }
    return result as JsonObject
  } catch {
    // Fetch errors can contain request details; expose only a fixed message.
    throw new Error(signal?.aborted ? "자동 인증이 중단됐습니다." :
      "고려대 인증 서버의 응답을 확인하지 못했습니다. 인증 화면에서 결과를 확인한 뒤 다시 시도해 주세요.")
  } finally {
    clearTimeout(timeout)
    signal?.removeEventListener("abort", abort)
  }
}

function hasServerError(result: JsonObject): boolean {
  // EmailMasking returns the successful error code as the string "0".
  return result.errCd != null && result.errCd !== "" && result.errCd !== 0 && result.errCd !== "0"
}

function successful(result: JsonObject): boolean {
  return !hasServerError(result) && result.returnCode === "0000"
}

function maskedAddress(value: unknown): string {
  return typeof value === "string" && value.length <= 320 && value.includes("@")
    ? value.trim()
    : ""
}

/** Match only the registered recipient, allowing the SSO's local-part mask. */
export function matchesMaskedEmail(maskedEmail: string, expectedEmail: string): boolean {
  const masked = maskedEmail.trim().toLowerCase()
  const expected = expectedEmail.trim().toLowerCase()
  const maskedParts = masked.split("@")
  const expectedParts = expected.split("@")
  if (
    maskedParts.length !== 2 ||
    expectedParts.length !== 2 ||
    !maskedParts[0] ||
    !expectedParts[0] ||
    !expectedParts[1] ||
    maskedParts[1] !== expectedParts[1] ||
    /\s/.test(expected) ||
    /[*•●]/.test(maskedParts[1])
  ) return false
  const pattern = maskedParts[0]
    .split(/([*•●]+)/)
    .map((part) => /^[*•●]+$/.test(part)
      ? ".+"
      : part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join("")
  return new RegExp(`^${pattern}$`, "u").test(expectedParts[0])
}

/** Explicit retry only; a request in flight must finish before it can be reset. */
export function resetKoreaOtpAttempt(doc: Document = document): boolean {
  const attempt = attempts.get(doc)
  if (attempt?.busy || attempt?.verified || attempt?.submitted) return false
  attempts.delete(doc)
  return true
}

/** Switch to email and send exactly one code for this loaded document. */
export function requestKoreaEmailOtp(
  options: KoreaSsoOptions = {}
): Promise<KoreaEmailOtpRequest> {
  const { doc, url, request, now } = context(options)
  const form = requireSecondAuth(doc, url)
  const existing = attempts.get(doc)
  if (existing) return existing.request

  const attempt: Attempt = {
    form,
    request: Promise.resolve().then(runRequest).finally(() => { attempt.busy = false }),
    verified: false,
    submitted: false,
    busy: true
  }
  // Install the guard before any network request can re-enter this function.
  attempts.set(doc, attempt)
  async function runRequest(): Promise<KoreaEmailOtpRequest> {
    const masked = await postJson(request, "/korea/EmailMasking.eps", undefined, options.signal)
    if (
      hasServerError(masked) ||
      (masked.returnCode !== undefined && masked.returnCode !== "0000")
    ) {
      throw new Error("이메일 인증 수단으로 전환하지 못했습니다. 등록된 개인 이메일을 확인해 주세요.")
    }
    const recipient = maskedAddress(masked.maskEmail)
    if (!recipient || !options.expectedEmail || !matchesMaskedEmail(recipient, options.expectedEmail)) {
      throw new Error("고려대에 등록된 인증 이메일과 확장 설정의 이메일이 일치하는지 확인해 주세요.")
    }
    if (requireSecondAuth(doc, url) !== form) {
      throw new Error("인증 화면이 바뀌었습니다. 새 화면에서 다시 시도해 주세요.")
    }
    // Record before dispatch so the mailbox's freshness filter excludes mail
    // from earlier requests, including messages delivered during this fetch.
    const requestedAt = now()
    const sent = await postJson(request, "/korea/auth/IOPOtpReq.eps", undefined, options.signal)
    if (!successful(sent)) {
      throw new Error("이메일 인증번호를 발송하지 못했습니다. 등록 이메일과 인증 세션을 확인해 주세요.")
    }
    const result = {
      maskedEmail: maskedAddress(sent.maskEmail) || recipient,
      requestedAt,
      expiresAt: requestedAt + KOREA_OTP_TTL_MS
    }
    if (!matchesMaskedEmail(result.maskedEmail, options.expectedEmail)) {
      throw new Error("발송된 인증 메일의 수신 주소가 설정과 다릅니다. 화면에서 직접 인증해 주세요.")
    }
    attempt.result = result
    return result
  }
  return attempt.request
}

/** Submit one candidate only; an ambiguous or rejected OTP requires a new flow. */
export function verifyKoreaEmailOtp(
  code: string,
  options: KoreaSsoOptions = {}
): Promise<void> {
  if (!/^\d{6}$/.test(code)) {
    return Promise.reject(new Error("인증번호는 숫자 6자리여야 합니다."))
  }
  const { doc, url, request, now } = context(options)
  const form = requireSecondAuth(doc, url)
  const attempt = attempts.get(doc)
  if (!attempt?.result || attempt.form !== form) {
    return Promise.reject(new Error("현재 화면에서 발송한 이메일 인증 요청이 없습니다."))
  }
  if (attempt.verification) {
    return Promise.reject(new Error("이 요청의 인증번호는 이미 제출했습니다. 결과를 확인해 주세요."))
  }
  if (now() >= attempt.result.expiresAt) {
    return Promise.reject(new Error("이메일 인증번호가 만료되었습니다. 화면에서 다시 요청해 주세요."))
  }
  attempt.busy = true
  attempt.verification = (async () => {
    const result = await postJson(
      request,
      "/korea/auth/IOPOtpVerify.eps",
      new URLSearchParams({ cert_no: code, div: "scnd" }),
      options.signal
    )
    if (!successful(result)) {
      throw new Error("인증번호가 거절되었습니다. 자동 재시도하지 않으니 화면에서 직접 확인해 주세요.")
    }
    attempt.verified = true
  })().finally(() => { attempt.busy = false })
  return attempt.verification
}

/**
 * Match the page's doSecondLogin: submit the existing encrypted login form.
 * The browser then follows the application's own redirect/form handoff chain.
 * Native submit works from the isolated extension world and avoids inline JS.
 */
export function completeKoreaSecondAuth(options: KoreaSsoOptions = {}): void {
  const { doc, url } = context(options)
  const form = requireSecondAuth(doc, url)
  const attempt = attempts.get(doc)
  if (!attempt?.verified || attempt.form !== form || attempt.submitted) {
    throw new Error("이 화면에서 이메일 인증을 완료한 뒤에만 로그인을 진행할 수 있습니다.")
  }
  const submit = doc.defaultView?.HTMLFormElement.prototype.submit
  if (!submit) throw new Error("인증 완료 폼을 제출할 수 없습니다.")
  attempt.submitted = true
  submit.call(form)
}
