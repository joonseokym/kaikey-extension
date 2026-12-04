import { setTimeout as delay } from "node:timers/promises"
import { ServiceError } from "./core.mjs"

export class TelegramError extends Error {
  constructor(code, retryAfter = 0) {
    super(`Telegram API request failed (${code}).`)
    this.code = code
    this.retryAfter = retryAfter
  }
}

export function validateTelegramSettings(settings) {
  if (!settings || !/^\d+:[A-Za-z0-9_-]{20,}$/.test(settings.botToken) ||
      !Number.isSafeInteger(settings.ownerUserId) || settings.ownerUserId <= 0 ||
      settings.ownerChatId !== settings.ownerUserId) {
    throw new Error("Invalid Telegram settings. Run telegram-setup again.")
  }
  return settings
}

export function telegramApi(token, fetcher = fetch) {
  if (typeof token !== "string" || !/^\d+:[A-Za-z0-9_-]{20,}$/.test(token)) throw new Error("Invalid Telegram bot token.")
  return async (method, parameters = {}, signal) => {
    if (!["getMe", "getWebhookInfo", "getUpdates", "sendMessage"].includes(method)) throw new Error("Unsupported Telegram method.")
    try {
      const response = await fetcher(`https://api.telegram.org/bot${token}/${method}`, {
        method: "POST", redirect: "error",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(parameters),
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(35_000)]) : AbortSignal.timeout(35_000)
      })
      const data = await response.json()
      if (!response.ok || !data.ok) throw new TelegramError(data.error_code || response.status,
        Number.isInteger(data.parameters?.retry_after) ? data.parameters.retry_after : 0)
      return data.result
    } catch (error) {
      // fetch errors can contain the token-bearing URL. Never propagate them.
      if (error instanceof TelegramError) throw error
      throw new TelegramError(signal?.aborted ? "cancelled" : "connection")
    }
  }
}

export function freshPrivateMessage(update, now = Date.now()) {
  const message = update?.message
  if (!Number.isSafeInteger(update?.update_id) || !message ||
      message.chat?.type !== "private" || !Number.isSafeInteger(message.from?.id) || message.from.id <= 0 ||
      message.from.is_bot !== false || message.chat.id !== message.from.id ||
      !Number.isSafeInteger(message.message_id) || typeof message.text !== "string" ||
      !Number.isInteger(message.date) || now / 1000 - message.date > 60 || message.date > now / 1000 + 5 ||
      message.forward_origin || message.forward_date || message.forward_from || message.forward_from_chat ||
      message.edit_date || message.via_bot || message.business_connection_id || message.guest_query_id ||
      message.is_from_offline || message.sender_chat) return null
  return message
}

function nextOffset(updates, offset = 0) {
  if (!Array.isArray(updates)) throw new TelegramError("invalid-response")
  return updates.reduce((value, item) => Number.isSafeInteger(item.update_id) ? Math.max(value, item.update_id + 1) : value, offset)
}

export async function discardTelegramBacklog(api, signal) {
  // Skip everything queued while stopped, even if it is only seconds old.
  const updates = await api("getUpdates", { offset: -1, timeout: 0, allowed_updates: ["message"] }, signal)
  return nextOffset(updates)
}

export async function waitForTelegramPair({ api, code, offset, signal, now = Date.now }) {
  if (!/^[a-f0-9]{32}$/.test(code)) throw new Error("Invalid pairing code.")
  while (!signal.aborted) {
    const updates = await api("getUpdates", { offset, timeout: 20, allowed_updates: ["message"] }, signal)
    const minimum = offset
    offset = nextOffset(updates, offset)
    for (const update of updates) {
      if (update.update_id < minimum) continue
      const message = freshPrivateMessage(update, now())
      if (message?.text === `/start kaikey_${code}`) return message
    }
  }
  throw new Error("Telegram pairing timed out. Run telegram-setup again.")
}

export function createTelegramHandler({ settings, approve, api, now = Date.now }) {
  validateTelegramSettings(settings)
  return async (update, signal) => {
    const message = freshPrivateMessage(update, now())
    if (!message || message.from.id !== settings.ownerUserId || message.chat.id !== settings.ownerChatId) return
    const text = message.text.trim()
    let reply
    if (/^\d{1,2}$/.test(text)) {
      try {
        await approve(text.padStart(2, "0"))
        reply = "승인했습니다. KAIST 로그인 화면으로 돌아가세요."
      } catch (error) {
        reply = error instanceof ServiceError ? error.message : "KAIST 서버와 통신하지 못했습니다. 로그인 결과를 확인하고 필요하면 새 로그인을 시작하세요."
      }
    } else {
      reply = "KAIST 로그인을 시작한 뒤, 화면에 표시된 두 자리 숫자만 보내세요. 예: 37"
    }
    // Failure to deliver a reply must never repeat the approval operation.
    await api("sendMessage", { chat_id: settings.ownerChatId, text: reply }, signal)
  }
}

export async function runTelegram({ settings, approve, signal, api = telegramApi(settings.botToken),
  onError = () => {}, sleep = delay, now = Date.now }) {
  const handle = createTelegramHandler({ settings, approve, api, now })
  let offset
  let seen = -1
  let backoff = 1000
  while (!signal.aborted) {
    try {
      if (offset === undefined) {
        const webhook = await api("getWebhookInfo", {}, signal)
        if (webhook.url) throw new TelegramError("webhook-active")
        offset = await discardTelegramBacklog(api, signal)
      }
      const updates = await api("getUpdates", { offset, timeout: 20, allowed_updates: ["message"] }, signal)
      const minimum = offset
      offset = nextOffset(updates, offset)
      for (const update of updates) {
        if (signal.aborted) break
        if (!Number.isSafeInteger(update.update_id) || update.update_id < minimum) continue
        // Mark each update before executing; duplicate IDs in a response are ignored.
        if (update.update_id <= seen) continue
        seen = update.update_id
        try { await handle(update, signal) } catch { if (!signal.aborted) onError("Telegram reply failed; approval was not retried.") }
      }
      backoff = 1000
    } catch (error) {
      if (signal.aborted) break
      onError(error instanceof TelegramError ? error.message : "Telegram worker failed.")
      const wait = Math.min(60_000, Math.max(backoff, (error.retryAfter || 0) * 1000))
      try { await sleep(wait, undefined, { signal }) } catch { break }
      backoff = Math.min(backoff * 2, 30_000)
    }
  }
}
