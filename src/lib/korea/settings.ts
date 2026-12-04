export const KOREA_SETTINGS_KEY = "korea_otp_settings"
export const KOREA_STATUS_KEY = "korea_otp_status"
export const KOREA_JOB_KEY = "korea_otp_job"

export type KoreaSettings = { enabled: boolean; email: string }
export type KoreaStatus = {
  state: "idle" | "preparing" | "waiting" | "verifying" | "success" | "error"
  message: string
  updatedAt: number
}

export function isSupportedEmail(email: string): boolean {
  return /^[^\s@]+@(daum\.net|hanmail\.net|kakao\.com)$/i.test(email)
}

export function mailUrl(email: string): string {
  return email.toLowerCase().endsWith("@kakao.com")
    ? "https://mail.kakao.com/"
    : "https://mail.daum.net/"
}

export async function loadKoreaSettings(): Promise<KoreaSettings> {
  const result = await chrome.storage.local.get(KOREA_SETTINGS_KEY)
  const value = result[KOREA_SETTINGS_KEY]
  const email = typeof value?.email === "string" ? value.email.trim().toLowerCase() : ""
  return { email, enabled: value?.enabled === true && isSupportedEmail(email) }
}

export async function saveKoreaSettings(settings: KoreaSettings): Promise<void> {
  const email = settings.email.trim().toLowerCase()
  if (!isSupportedEmail(email)) {
    throw new Error("고려대에 등록한 다음·한메일·카카오 메일 주소를 입력해 주세요.")
  }
  await chrome.storage.local.set({
    [KOREA_SETTINGS_KEY]: { email, enabled: settings.enabled }
  })
}

export async function disableKoreaAutomation(): Promise<void> {
  const settings = await loadKoreaSettings()
  await chrome.storage.local.set({
    [KOREA_SETTINGS_KEY]: { ...settings, enabled: false }
  })
}

export async function setKoreaStatus(state: KoreaStatus["state"], message: string) {
  await chrome.storage.session.set({
    [KOREA_STATUS_KEY]: { state, message, updatedAt: Date.now() } satisfies KoreaStatus
  })
}
