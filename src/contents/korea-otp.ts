import type { PlasmoCSConfig } from "plasmo"

import { KOREA_SETTINGS_KEY, loadKoreaSettings } from "~lib/korea/settings"
import {
  completeKoreaSecondAuth, isKoreaSecondAuthPage, requestKoreaEmailOtp,
  resetKoreaOtpAttempt, verifyKoreaEmailOtp
} from "~lib/korea/sso"

export const config: PlasmoCSConfig = {
  matches: ["https://sso.korea.ac.kr/*"],
  run_at: "document_idle",
  all_frames: false
}

let running = false
let attempted = false
let cancelled = false
let controller: AbortController | undefined
let statusText: HTMLDivElement | undefined

function showStatus(text: string, error = false) {
  if (!statusText) {
    const host = document.createElement("div")
    host.id = "kaikey-korea-otp-status"
    host.style.cssText = "position:fixed;bottom:20px;right:20px;z-index:2147483647;max-width:360px;"
    const shadow = host.attachShadow({ mode: "closed" })
    statusText = document.createElement("div")
    statusText.setAttribute("role", "status")
    statusText.style.cssText = "padding:14px 18px;border-radius:12px;background:#fff;box-shadow:0 3px 20px #0002;border:1px solid #ddd;color:#292929;font:14px/1.6 system-ui,sans-serif;"
    shadow.append(statusText)
    document.documentElement.append(host)
  }
  statusText.style.borderColor = error ? "#b42318" : "#ddd"
  statusText.textContent = `Kaikey · ${text}`
}

async function send<T = unknown>(message: object): Promise<T> {
  const reply = await chrome.runtime.sendMessage(message)
  if (!reply?.ok) throw new Error(reply?.error || "확장과 연결할 수 없습니다. 페이지를 새로고침해 주세요.")
  return reply.data as T
}

async function run(retry = false) {
  if (running || (attempted && !retry) || !isKoreaSecondAuthPage()) return
  // Reserve synchronously: several DOM mutations can precede the storage read.
  running = true
  cancelled = false
  controller = new AbortController()
  let requestId: string | undefined
  try {
    const settings = await loadKoreaSettings()
    if (!settings.enabled) return
    if (retry && !resetKoreaOtpAttempt()) {
      throw new Error("이미 인증번호를 제출했거나 요청 중입니다. 결과를 확인한 뒤 페이지를 새로고침해 주세요.")
    }
    attempted = true
    showStatus("다음/카카오 메일 연결을 확인하고 있습니다.")
    const prepared = await send<{ requestId: string; email: string }>({ type: "korea:prepare" })
    requestId = prepared.requestId
    if (cancelled) throw new Error("자동 인증을 껐습니다.")
    showStatus("이메일 인증번호를 요청하고 있습니다.")
    const request = await requestKoreaEmailOtp({ expectedEmail: prepared.email, signal: controller.signal })
    await send({ type: "korea:requested", requestId, ...request })
    showStatus("새 고려대 인증 메일을 기다리고 있습니다.")
    const deadline = Math.min(request.expiresAt, Date.now() + 120_000)
    while (Date.now() < deadline) {
      if (cancelled) throw new Error("자동 인증을 껐습니다.")
      const result = await send<{ code: string } | null>({ type: "korea:poll", requestId })
      if (result) {
        if (cancelled) throw new Error("자동 인증을 껐습니다.")
        showStatus("인증번호를 확인하고 있습니다.")
        await verifyKoreaEmailOtp(result.code, { signal: controller.signal })
        await send({ type: "korea:finish", requestId, success: true })
        showStatus("이메일 인증 완료. 이동하고 있습니다.")
        completeKoreaSecondAuth()
        return
      }
      await new Promise((resolve) => setTimeout(resolve, 3000))
    }
    throw new Error("2분 안에 새 인증 메일을 찾지 못했습니다. 수신 주소와 스팸함을 확인한 뒤 팝업에서 다시 시도해 주세요.")
  } catch (error) {
    if (requestId) {
      try { await send({ type: "korea:finish", requestId, success: false }) } catch { /* Expired or cancelled. */ }
    }
    showStatus(error instanceof Error ? error.message : "자동 인증을 완료하지 못했습니다.", true)
  } finally { running = false; controller = undefined }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id || sender.tab || message?.type !== "korea-page:retry") return
  if (running || !isKoreaSecondAuthPage()) {
    sendResponse({ ok: false, error: running ? "이미 자동 인증 중입니다." : "아이디·비밀번호 로그인 후 표시되는 2차 인증 화면에서 실행해 주세요." })
    return
  }
  loadKoreaSettings().then((settings) => {
    if (!settings.enabled) { sendResponse({ ok: false, error: "자동 인증을 먼저 켜 주세요." }); return }
    void run(true).catch((error) => showStatus((error as Error).message, true))
    sendResponse({ ok: true })
  }).catch(() => sendResponse({ ok: false, error: "설정을 확인할 수 없습니다." }))
  return true
})

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local" || !changes[KOREA_SETTINGS_KEY]) return
  if (running) { cancelled = true; controller?.abort() }
  else void run().catch(() => showStatus("설정을 확인할 수 없습니다.", true))
})

// The SSO loads its phone/OTP panel asynchronously into the same document.
const observer = new MutationObserver(() => {
  if (!running && !attempted && isKoreaSecondAuthPage()) void run()
})
observer.observe(document.documentElement, { childList: true, subtree: true })
void run().catch(() => showStatus("설정을 확인할 수 없습니다.", true))
