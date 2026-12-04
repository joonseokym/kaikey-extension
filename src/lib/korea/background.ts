import {
  KOREA_JOB_KEY,
  KOREA_SETTINGS_KEY,
  loadKoreaSettings,
  mailUrl,
  setKoreaStatus
} from "./settings"

type Job = {
  id: string
  tabId: number
  documentId?: string
  mailTabId?: number
  email: string
  baselineIds: string[]
  requestedAt: number
  expiresAt: number
  phase: "preparing" | "prepared" | "waiting" | "verifying"
}
type Reply = { ok: boolean; data?: any; error?: string }
let preparing = false

function isSsoSender(sender: chrome.runtime.MessageSender): boolean {
  try {
    return sender.id === chrome.runtime.id && sender.tab?.id != null &&
      sender.frameId === 0 && new URL(sender.url || "").origin === "https://sso.korea.ac.kr"
  } catch { return false }
}

async function readJob(): Promise<Job | undefined> {
  return (await chrome.storage.session.get(KOREA_JOB_KEY))[KOREA_JOB_KEY]
}

async function saveJob(job: Job) {
  await chrome.storage.session.set({ [KOREA_JOB_KEY]: job })
}

async function ownedJob(sender: chrome.runtime.MessageSender, id: string): Promise<Job> {
  const job = await readJob()
  const settings = await loadKoreaSettings()
  if (!job || job.id !== id || job.tabId !== sender.tab?.id ||
      job.documentId !== sender.documentId || job.expiresAt <= Date.now() ||
      !settings.enabled || settings.email !== job.email) {
    throw new Error("인증 요청이 종료됐습니다. 설정을 확인하고 다시 시도해 주세요.")
  }
  return job
}

async function mailMessage(tabId: number, message: object): Promise<Reply> {
  return chrome.tabs.sendMessage(tabId, message, { frameId: 0 })
}

async function ensureMailTab(email: string): Promise<number> {
  const url = mailUrl(email)
  const tabs = await chrome.tabs.query({ url: `${url}*` })
  const tab = tabs.find((candidate) => !candidate.discarded) ||
    await chrome.tabs.create({ url, active: false })
  if (tab.id == null) throw new Error("메일 탭을 열 수 없습니다.")
  for (let attempt = 0; attempt < 24; attempt++) {
    try {
      const reply = await mailMessage(tab.id, { type: "korea-mail:ready" })
      if (reply?.ok) return tab.id
    } catch { /* The content script may still be loading. */ }
    const current = await chrome.tabs.get(tab.id)
    if (current.status === "complete" && current.url &&
        new URL(current.url).origin !== new URL(url).origin) {
      throw new Error("다음/카카오 메일에 먼저 로그인해 주세요. 열린 메일 탭에서 로그인한 뒤 다시 시도할 수 있습니다.")
    }
    await new Promise((resolve) => setTimeout(resolve, 500))
  }
  throw new Error("메일 탭에 연결할 수 없습니다. 확장을 다시 로드했다면 메일 탭도 새로고침해 주세요.")
}

async function handle(message: any, sender: chrome.runtime.MessageSender): Promise<Reply> {
  if (!isSsoSender(sender)) return { ok: false, error: "허용되지 않은 인증 페이지입니다." }
  if (message.type === "korea:prepare") {
    if (preparing) throw new Error("다른 탭에서 인증을 준비하고 있습니다.")
    preparing = true
    let id: string | undefined
    try {
      const settings = await loadKoreaSettings()
      if (!settings.enabled) throw new Error("팝업에서 고려대 이메일 자동 인증을 켜 주세요.")
      const active = await readJob()
      if (active && active.expiresAt > Date.now()) {
        throw new Error("다른 인증이 진행 중입니다. 해당 탭의 인증이 끝난 뒤 다시 시도해 주세요.")
      }
      id = crypto.randomUUID()
      const job: Job = {
        id, tabId: sender.tab!.id!, documentId: sender.documentId,
        email: settings.email, baselineIds: [], requestedAt: 0,
        expiresAt: Date.now() + 150_000, phase: "preparing"
      }
      await saveJob(job)
      await setKoreaStatus("preparing", "다음/카카오 메일 연결을 확인하고 있습니다.")
      const mailTabId = await ensureMailTab(settings.email)
      const baseline = await mailMessage(mailTabId, {
        type: "korea-mail:baseline", expectedRecipient: settings.email
      })
      if (!baseline?.ok || !Array.isArray(baseline.data?.baselineIds)) {
        throw new Error(baseline?.error || "메일함을 확인할 수 없습니다.")
      }
      await ownedJob(sender, id)
      await saveJob({ ...job, mailTabId, baselineIds: baseline.data.baselineIds, phase: "prepared" })
      return { ok: true, data: { requestId: id, email: settings.email } }
    } catch (error) {
      if (id && (await readJob())?.id === id) await chrome.storage.session.remove(KOREA_JOB_KEY)
      throw error
    } finally { preparing = false }
  }

  const job = await ownedJob(sender, message.requestId)
  if (message.type === "korea:requested") {
    if (job.phase !== "prepared" || !Number.isFinite(message.requestedAt) ||
        !Number.isFinite(message.expiresAt) || message.expiresAt <= Date.now() ||
        message.expiresAt > message.requestedAt + 300_000 ||
        Math.abs(Date.now() - message.requestedAt) > 30_000) {
      throw new Error("인증 요청 상태가 올바르지 않습니다.")
    }
    await saveJob({ ...job, requestedAt: message.requestedAt,
      expiresAt: Math.min(message.expiresAt, Date.now() + 120_000), phase: "waiting" })
    await setKoreaStatus("waiting", "새 고려대 인증 메일을 기다리고 있습니다. (최대 2분)")
    return { ok: true }
  }
  if (message.type === "korea:poll") {
    if (job.phase !== "waiting" || job.mailTabId == null) throw new Error("메일 대기 상태가 아닙니다.")
    const reply = await mailMessage(job.mailTabId, {
      type: "korea-mail:poll", expectedRecipient: job.email,
      requestedAt: job.requestedAt, baselineIds: job.baselineIds
    })
    if (!reply?.ok) throw new Error(reply?.error || "인증 메일을 확인할 수 없습니다.")
    const candidate = reply.data
    if (!candidate) return { ok: true, data: null }
    if (!/^\d{6}$/.test(candidate.code) || !Number.isFinite(candidate.receivedAt) ||
        candidate.receivedAt < job.requestedAt - 1000 || candidate.receivedAt > Date.now() + 5000 ||
        job.baselineIds.includes(String(candidate.messageId))) {
      throw new Error("현재 요청과 일치하는 인증 메일을 확인할 수 없습니다.")
    }
    await ownedJob(sender, job.id)
    await saveJob({ ...job, phase: "verifying" })
    await setKoreaStatus("verifying", "메일의 인증번호를 고려대 SSO에 제출하고 있습니다.")
    return { ok: true, data: { code: candidate.code } }
  }
  if (message.type === "korea:finish") {
    await chrome.storage.session.remove(KOREA_JOB_KEY)
    await setKoreaStatus(message.success ? "success" : "error",
      message.success ? "이메일 인증을 완료했습니다." : "자동 인증을 완료하지 못했습니다. 인증 탭의 안내를 확인해 주세요.")
    return { ok: true }
  }
  return { ok: false, error: "알 수 없는 인증 요청입니다." }
}

export function installKoreaBackground() {
  chrome.runtime.onInstalled.addListener(() => {
    // Reattach after an unpacked extension reload without resubmitting the
    // user's password-login POST. Mail must be ready before starting SSO.
    void reattachKoreaTabs().catch(() => { /* A closed or restricted tab is harmless. */ })
  })
  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (typeof message?.type !== "string" || !message.type.startsWith("korea:")) return
    handle(message, sender).then(sendResponse).catch(async (error) => {
      const message = error instanceof Error ? error.message : "자동 인증 중 오류가 발생했습니다."
      if (isSsoSender(sender)) await setKoreaStatus("error", message)
      sendResponse({ ok: false, error: message })
    })
    return true
  })
  chrome.tabs.onRemoved.addListener((tabId) => {
    void readJob().then(async (job) => {
      if (job && (job.tabId === tabId || job.mailTabId === tabId)) {
        await chrome.storage.session.remove(KOREA_JOB_KEY)
        await setKoreaStatus("error", "인증 또는 메일 탭이 닫혀 자동 인증이 중단됐습니다.")
      }
    })
  })
  chrome.tabs.onUpdated.addListener((tabId, change) => {
    if (change.status !== "loading") return
    void readJob().then(async (job) => {
      if (job?.tabId === tabId) {
        await chrome.storage.session.remove(KOREA_JOB_KEY)
        await setKoreaStatus("error", "인증 페이지가 이동하여 이전 자동 인증을 중단했습니다.")
      }
    })
  })
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && changes[KOREA_SETTINGS_KEY]) {
      void chrome.storage.session.remove(KOREA_JOB_KEY)
    }
  })
}

export async function reattachKoreaTabs() {
  const manifest = chrome.runtime.getManifest()
  for (const matches of [
    ["https://mail.daum.net/*", "https://mail.kakao.com/*"],
    ["https://sso.korea.ac.kr/*"]
  ]) {
    const entry = manifest.content_scripts?.find((script) =>
      matches.every((match) => script.matches?.includes(match)))
    if (!entry?.js?.length) continue
    const tabs = await chrome.tabs.query({ url: matches })
    for (const tab of tabs) {
      if (tab.id == null || tab.status !== "complete" || tab.discarded) continue
      try {
        await chrome.scripting.executeScript({
          target: { tabId: tab.id, frameIds: [0] }, files: entry.js, world: "ISOLATED"
        })
      } catch { /* Navigation or tab closure: the normal content script takes over. */ }
    }
  }
}
