import { useEffect, useState } from "react"

import { Button } from "~components/ui/button"
import { Card, CardContent } from "~components/ui/card"
import {
  KOREA_STATUS_KEY, disableKoreaAutomation, loadKoreaSettings, mailUrl, saveKoreaSettings,
  type KoreaStatus
} from "~lib/korea/settings"

export function KoreaView() {
  const [email, setEmail] = useState("")
  const [enabled, setEnabled] = useState(false)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState("")
  const [status, setStatus] = useState<KoreaStatus>()
  useEffect(() => {
    void loadKoreaSettings().then((value) => { setEmail(value.email); setEnabled(value.enabled) })
    void chrome.storage.session.get(KOREA_STATUS_KEY).then((value) => setStatus(value[KOREA_STATUS_KEY]))
    const listener = (changes: { [key: string]: chrome.storage.StorageChange }, area: string) => {
      if (area === "session" && changes[KOREA_STATUS_KEY]) setStatus(changes[KOREA_STATUS_KEY].newValue)
    }
    chrome.storage.onChanged.addListener(listener)
    return () => chrome.storage.onChanged.removeListener(listener)
  }, [])

  const save = async (nextEnabled: boolean) => {
    setBusy(true); setNotice("")
    try {
      if (nextEnabled) await saveKoreaSettings({ email, enabled: true })
      else await disableKoreaAutomation()
      setEnabled(nextEnabled)
      setNotice(nextEnabled ? "저장했습니다. 고려대 2차 인증 화면에서 자동으로 시작합니다." : "자동 인증을 껐습니다.")
    } catch (error) { setNotice((error as Error).message) }
    finally { setBusy(false) }
  }

  const retry = async () => {
    setBusy(true); setNotice("")
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true })
      if (tab?.id == null || !tab.url?.startsWith("https://sso.korea.ac.kr/")) {
        throw new Error("고려대 2차 인증 탭에서 이 버튼을 눌러 주세요.")
      }
      const result = await chrome.tabs.sendMessage(tab.id, { type: "korea-page:retry" }, { frameId: 0 })
      if (!result?.ok) throw new Error(result?.error || "인증 화면을 확인할 수 없습니다.")
      setNotice("자동 인증을 시작했습니다.")
    } catch (error) { setNotice((error as Error).message || "인증 탭을 새로고침해 주세요.") }
    finally { setBusy(false) }
  }

  return (
    <div className="space-y-3">
      <Card><CardContent className="pt-4 space-y-3">
        <div>
          <h2 className="text-sm font-semibold">고려대 이메일 OTP</h2>
          <p className="mt-1 text-xs text-muted-foreground leading-relaxed">
            다음/카카오 메일에 로그인해 두면, 새 고려대 인증 메일의 번호를 가져와 인증을 완료합니다.
          </p>
        </div>
        <label className="block text-xs font-medium" htmlFor="korea-email">고려대에 등록한 개인 이메일</label>
        <input id="korea-email" type="email" value={email} autoComplete="email"
          placeholder="name@daum.net" onChange={(event) => setEmail(event.target.value)}
          className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm" />
        <p className="text-xs text-muted-foreground">daum.net · hanmail.net · kakao.com 지원</p>
        <Button className="w-full" disabled={busy} onClick={() => save(true)}>저장하고 자동 인증 켜기</Button>
        <div className="flex gap-2">
          <Button className="flex-1" variant="outline" onClick={() => chrome.tabs.create({ url: mailUrl(email) })}>메일 로그인</Button>
          <Button className="flex-1" variant="outline" disabled={busy || !enabled} onClick={retry}>현재 탭에서 다시 시도</Button>
        </div>
        {enabled && <Button className="w-full" variant="ghost" disabled={busy} onClick={() => save(false)}>자동 인증 끄기</Button>}
      </CardContent></Card>
      <p className="text-xs font-medium">자동 인증: {enabled ? "켜짐" : "꺼짐"}</p>
      {status && <p role="status" className={`text-xs leading-relaxed ${status.state === "error" ? "text-destructive" : "text-muted-foreground"}`}>{status.message}</p>}
      {notice && <p role="status" className="text-xs leading-relaxed">{notice}</p>}
      <p className="text-xs text-muted-foreground leading-relaxed">
        포털 아이디·비밀번호 로그인은 직접 진행합니다. 비밀번호와 인증번호는 저장하지 않으며, 새 인증 요청이 있을 때만 메일을 확인합니다.
      </p>
    </div>
  )
}
