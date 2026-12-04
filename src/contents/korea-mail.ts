import type { PlasmoCSConfig } from "plasmo"

import { beginDaumOtpWatch, pollDaumOtp } from "~lib/korea/daum-mail"

export const config: PlasmoCSConfig = {
  matches: ["https://mail.daum.net/*", "https://mail.kakao.com/*"],
  run_at: "document_idle",
  all_frames: false
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id || sender.tab ||
      typeof message?.type !== "string" || !message.type.startsWith("korea-mail:")) return
  if (message.type === "korea-mail:ready") {
    sendResponse({ ok: true })
    return
  }
  const operation = message.type === "korea-mail:baseline"
    ? beginDaumOtpWatch({ expectedRecipient: message.expectedRecipient })
    : message.type === "korea-mail:poll"
      ? pollDaumOtp({ expectedRecipient: message.expectedRecipient,
          requestedAt: message.requestedAt, baselineIds: message.baselineIds })
      : Promise.reject(new Error("알 수 없는 메일 조회입니다."))
  operation.then((data) => sendResponse({ ok: true, data })).catch((error) => {
    sendResponse({ ok: false, error: error instanceof Error ? error.message : "메일 조회에 실패했습니다." })
  })
  return true
})
