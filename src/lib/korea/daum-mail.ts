/**
 * Read-only Daum / Kakao webmail adapter. Run inside the matching logged-in
 * mail tab: session cookies stay in the browser and are never inspected.
 *
 * Routes and fields were observed in Kakao's public production webmail bundle:
 * https://t1.kakaocdn.net/kakaomail_static/mint/dist/1.2.8/static/js/index-kuMjpuHT.js
 * The shared Daum/Kakao client uses cmail.{daum.net,kakao.com}, with the
 * same-origin /api fallback used here. Its list/detail GETs are separate from
 * the POST that changes read/unread labels. No modification routes are used.
 * Authenticated Daum settings/list/detail schemas and text/plain JSON transport
 * were verified in Chrome on 2026-10-14. Kakao uses the shared public client;
 * a separate authenticated Kakao session has not been tested.
 */

export type DaumMailErrorCode =
  | "AUTH_REQUIRED"
  | "WRONG_ACCOUNT"
  | "UNSUPPORTED_MAIL_PAGE"
  | "API_UNAVAILABLE"
  | "INVALID_REQUEST"
  | "AMBIGUOUS_OTP"

export class DaumMailError extends Error {
  constructor(public readonly code: DaumMailErrorCode, message: string) {
    super(message)
    this.name = "DaumMailError"
  }
}

export interface DaumOtpWatch {
  baselineIds: string[]
  accountEmail?: string
}

export interface DaumOtp {
  code: string
  messageId: string
  receivedAt: number
}

interface MailAddress {
  addr?: unknown
  name?: unknown
}

/** Only fields observed in the provider's webmail client are accepted. */
export interface DaumMailMessage {
  id?: unknown
  from?: MailAddress
  subject?: unknown
  recvTime?: unknown
  toList?: MailAddress[]
  contents?: unknown
  isForged?: unknown
  isPretend?: unknown
  folderId?: unknown
}

interface WatchOptions {
  expectedRecipient: string
  signal?: AbortSignal
}

export interface PollDaumOtpOptions extends WatchOptions {
  requestedAt: number
  baselineIds: readonly string[]
}

const LIST_LIMIT = 50
const MAX_REQUEST_AGE_MS = 5 * 60_000
const KU_IDENTITY = /고려\s*대(?:학교)?|\bkupid\b|\bkorea\s+university\b/i
const OTP_CONTEXT = /인증\s*(?:번호|코드)|\botp\b|(?:verification|authentication)\s*code|one[\s-]?time\s*(?:password|code)/i
const KU_SENDER = /^[^\s<>@]+@(?:[a-z0-9-]+\.)*korea\.ac\.kr$/i

function recipientAddress(value: unknown): string | null {
  if (typeof value !== "string") return null
  const email = value.trim().toLowerCase()
  return /^[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+$/.test(email) ? email : null
}

function requireRecipient(value: unknown): string {
  const recipient = recipientAddress(value)
  if (!recipient) {
    throw new DaumMailError("INVALID_REQUEST", "OTP를 받을 이메일 주소를 설정해 주세요.")
  }
  return recipient
}

function canonicalDaumAccount(value: unknown): string | null {
  // The public provider bundle's Uie helper treats these two exact domains as
  // one account address. Keep the full local part; Kakao and other domains
  // remain distinct. Only account identity uses this alias comparison: the
  // message's To header must still match the configured recipient exactly.
  return recipientAddress(value)?.replace(/@hanmail\.net$/, "@daum.net") ?? null
}

function mailId(value: unknown): string | null {
  if (typeof value !== "string" && typeof value !== "number") return null
  const id = String(value)
  return /^[a-zA-Z0-9_-]{1,160}$/.test(id) ? id : null
}

/** The provider's yyyyMMddHHmmss timestamps use Asia/Seoul (UTC+09:00). */
export function parseDaumReceivedAt(value: unknown): number | null {
  if (typeof value !== "string" || !/^\d{14}$/.test(value)) return null
  const parts = value.match(/^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/)
  if (!parts) return null
  const [, year, month, day, hour, minute, second] = parts
  const time = Date.parse(`${year}-${month}-${day}T${hour}:${minute}:${second}+09:00`)
  if (!Number.isFinite(time)) return null
  // Date.parse may normalize invalid dates such as February 30.
  const koreaDate = new Date(time + 9 * 60 * 60_000)
  const roundTrip = koreaDate.toISOString().slice(0, 19).replace(/[-T:]/g, "")
  return roundTrip === value ? time : null
}

/** Extract text without mounting HTML, executing scripts, or loading images. */
export function mailText(value: unknown): string {
  if (typeof value !== "string" || value.length > 250_000) return ""
  return value
    .replace(/<!--[^]*?-->/g, " ")
    .replace(/<(script|style|blockquote)\b[^>]*>[^]*?<\/\1\s*>/gi, " ")
    .replace(/<[^>]*>/g, " ")
    .replace(/&(?:#(\d+)|#x([\da-f]+)|([a-z]+));/gi, (_, decimal, hex, named) => {
      if (decimal || hex) {
        const point = parseInt(decimal || hex, decimal ? 10 : 16)
        return point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : " "
      }
      return ({ nbsp: " ", amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" } as Record<string, string>)[named.toLowerCase()] ?? " "
    })
    .replace(/[\u200b-\u200f\ufeff]/g, "")
    .replace(/\s+/g, " ")
    .trim()
}

/** Codes must occur next to an OTP label. Multiple different codes are unsafe. */
export function extractKoreaOtpCode(subject: unknown, contents: unknown): string | null {
  const fields = [mailText(subject), mailText(contents)]
  const text = fields.join(" ")
  if (!KU_IDENTITY.test(text) || !OTP_CONTEXT.test(text)) return null
  const label = "(?:인증\\s*(?:번호|코드)|OTP(?:\\s*(?:인증)?\\s*(?:번호|코드))?|(?:verification|authentication)\\s*code|one[\\s-]?time\\s*(?:password|code))"
  const afterLabel = new RegExp(`${label}[^0-9]{0,80}(?<![0-9])([0-9]{6})(?![0-9])`, "gi")
  const beforeLabel = new RegExp(`(?<![0-9])([0-9]{6})(?![0-9])[^a-zA-Z0-9가-힣]{0,15}${label}`, "gi")
  const codes = new Set<string>()
  for (const field of fields) {
    for (const expression of [afterLabel, beforeLabel]) {
      for (const match of field.matchAll(expression)) codes.add(match[1])
    }
  }
  return codes.size === 1 ? [...codes][0] : null
}

/** Pure validation used for both provider responses and synthetic fixtures. */
export function parseKoreaOtpMessage(
  message: DaumMailMessage,
  options: PollDaumOtpOptions,
  now = Date.now()
): DaumOtp | null {
  const id = mailId(message.id)
  const sender = recipientAddress(message.from?.addr)
  const receivedAt = parseDaumReceivedAt(message.recvTime)
  const recipient = recipientAddress(options.expectedRecipient)
  if (!id || !sender || !KU_SENDER.test(sender) || !recipient || !receivedAt) return null
  if (message.isForged || message.isPretend) return null
  if (message.folderId && message.folderId !== "INBOX") return null
  if (options.baselineIds.includes(id)) return null
  // Provider precision is one second. The before-request ID snapshot remains
  // necessary: time alone cannot distinguish codes from separate challenges.
  if (receivedAt < Math.floor(options.requestedAt / 1000) * 1000 || receivedAt > now + 10_000) return null
  if (!Array.isArray(message.toList) || !message.toList.some((to) => recipientAddress(to.addr) === recipient)) return null
  const code = extractKoreaOtpCode(message.subject, message.contents)
  return code ? { code, messageId: id, receivedAt } : null
}

function currentMailOrigin(): string {
  if (typeof location === "undefined" || location.protocol !== "https:" || !["mail.daum.net", "mail.kakao.com"].includes(location.hostname)) {
    throw new DaumMailError("UNSUPPORTED_MAIL_PAGE", "다음 또는 카카오 메일 탭을 열어 주세요.")
  }
  return location.origin
}

async function readMailJson(path: string, signal?: AbortSignal): Promise<Record<string, unknown>> {
  const origin = currentMailOrigin()
  const controller = new AbortController()
  const abort = () => controller.abort()
  if (signal?.aborted) controller.abort()
  signal?.addEventListener("abort", abort, { once: true })
  const timeout = setTimeout(abort, 10_000)
  try {
    const response = await fetch(`${origin}/api/v2/${path}`, {
      method: "GET",
      credentials: "same-origin",
      cache: "no-store",
      redirect: "error",
      headers: { Accept: "application/json" },
      signal: controller.signal
    })
    if (response.status === 401 || response.status === 403) {
      throw new DaumMailError("AUTH_REQUIRED", "다음/카카오 메일 탭에서 먼저 로그인해 주세요.")
    }
    if (!response.ok) throw new DaumMailError("API_UNAVAILABLE", "메일 조회에 실패했습니다. 메일 탭을 새로고침한 뒤 다시 시도해 주세요.")
    // The provider serves successful API JSON with text/plain; its own Axios
    // client parses JSON independently of MIME. Validate the actual JSON shape
    // below instead of treating a non-application/json header as logout.
    const raw = await response.text()
    let data: unknown
    try {
      data = JSON.parse(raw)
    } catch {
      const contentType = response.headers.get("content-type") || ""
      const html = contentType.includes("text/html") || /^\s*(?:<!doctype\s+html|<html\b|<head\b|<body\b)/i.test(raw)
      if (html) {
        throw new DaumMailError("AUTH_REQUIRED", "메일 세션을 확인할 수 없습니다. 메일 탭에서 로그인 상태를 확인해 주세요.")
      }
      throw new DaumMailError("API_UNAVAILABLE", "메일 응답을 확인할 수 없어 자동 조회를 중단했습니다.")
    }
    if (!data || typeof data !== "object" || Array.isArray(data)) {
      throw new DaumMailError("API_UNAVAILABLE", "메일 응답 형식이 변경되어 자동 조회를 중단했습니다.")
    }
    return data as Record<string, unknown>
  } catch (error) {
    if (error instanceof DaumMailError || signal?.aborted) throw error
    throw new DaumMailError("API_UNAVAILABLE", "메일 조회가 지연되거나 차단되었습니다. 로그인한 메일 탭에서 다시 시도해 주세요.")
  } finally {
    clearTimeout(timeout)
    signal?.removeEventListener("abort", abort)
  }
}

async function inbox(signal?: AbortSignal): Promise<DaumMailMessage[]> {
  const data = await readMailJson(`mails?folderId=INBOX&offset=0&limit=${LIST_LIMIT}&includeVIPLabel=true`, signal)
  if (!Array.isArray(data.mails) || data.mails.some((mail) => !mail || typeof mail !== "object")) {
    throw new DaumMailError("API_UNAVAILABLE", "메일 목록 형식이 변경되어 자동 조회를 중단했습니다.")
  }
  return data.mails as DaumMailMessage[]
}

/** Capture BEFORE requesting an OTP. It never requests or changes any mail. */
export async function beginDaumOtpWatch(options: WatchOptions): Promise<DaumOtpWatch> {
  const recipient = requireRecipient(options.expectedRecipient)
  const settings = await readMailJson("setting/basic", options.signal)
  if (!Array.isArray(settings.accounts)) {
    throw new DaumMailError("API_UNAVAILABLE", "메일 계정 정보를 확인할 수 없어 자동 인증을 중단했습니다.")
  }
  const account = settings.accounts.find((value) => value && typeof value === "object" && canonicalDaumAccount(value.email) === canonicalDaumAccount(recipient))
  if (!account) {
    throw new DaumMailError("WRONG_ACCOUNT", "설정한 OTP 수신 주소와 로그인한 메일 계정이 다릅니다.")
  }
  const messages = await inbox(options.signal)
  const baselineIds = messages.map((message) => mailId(message.id)).filter((id): id is string => id !== null)
  if (baselineIds.length !== messages.length) {
    throw new DaumMailError("API_UNAVAILABLE", "메일 ID 형식이 변경되어 자동 인증을 중단했습니다.")
  }
  return { baselineIds, accountEmail: recipient }
}

/** One read-only polling pass. The caller controls interval and total timeout. */
export async function pollDaumOtp(options: PollDaumOtpOptions): Promise<DaumOtp | null> {
  requireRecipient(options.expectedRecipient)
  const now = Date.now()
  if (!Number.isFinite(options.requestedAt) || options.requestedAt > now + 10_000 || now - options.requestedAt > MAX_REQUEST_AGE_MS || !Array.isArray(options.baselineIds) || options.baselineIds.length > 200) {
    throw new DaumMailError("INVALID_REQUEST", "인증 요청이 만료되었습니다. 고려대 화면에서 다시 시작해 주세요.")
  }
  const messages = await inbox(options.signal)
  const candidates = messages.filter((message) => {
    const id = mailId(message.id)
    const sender = recipientAddress(message.from?.addr)
    const receivedAt = parseDaumReceivedAt(message.recvTime)
    const subject = mailText(message.subject)
    return id && !options.baselineIds.includes(id) && sender && KU_SENDER.test(sender) && receivedAt && receivedAt >= Math.floor(options.requestedAt / 1000) * 1000 && receivedAt <= now + 10_000 && (OTP_CONTEXT.test(subject) || KU_IDENTITY.test(subject))
  })
  if (candidates.length > 5) {
    throw new DaumMailError("AMBIGUOUS_OTP", "새 고려대 인증 메일이 너무 많아 자동 인증을 중단했습니다.")
  }
  const matches: DaumOtp[] = []
  for (const candidate of candidates.slice(0, 5)) {
    const id = mailId(candidate.id)!
    const detail = await readMailJson(`mails/${encodeURIComponent(id)}?headerFields=Date&includeVIPLabel=true`, options.signal)
    if (mailId(detail.id) !== id) throw new DaumMailError("API_UNAVAILABLE", "메일 응답 ID가 일치하지 않아 자동 인증을 중단했습니다.")
    const match = parseKoreaOtpMessage(detail, options, now)
    if (match) matches.push(match)
  }
  if (matches.length > 1) {
    throw new DaumMailError("AMBIGUOUS_OTP", "새 고려대 인증 메일이 여러 통입니다. 자동 인증을 중단했으니 수동 인증하거나 다시 시작해 주세요.")
  }
  return matches[0] ?? null
}
