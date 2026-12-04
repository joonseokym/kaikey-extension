const form = document.querySelector("#approve-form")
const token = document.querySelector("#token")
const remember = document.querySelector("#remember")
const digits = document.querySelector("#digits")
const button = document.querySelector("#submit")
const status = document.querySelector("#status")
try {
  token.value = sessionStorage.getItem("kaikey-access-token") || ""
  remember.checked = Boolean(token.value)
} catch { /* Storage may be disabled. Approval still works. */ }
remember.addEventListener("change", () => {
  if (!remember.checked) {
    try { sessionStorage.removeItem("kaikey-access-token") } catch {}
  }
})
form.addEventListener("submit", async (event) => {
  event.preventDefault()
  if (button.disabled) return
  button.disabled = true
  status.textContent = "확인 중…"
  status.dataset.state = ""
  try {
    const response = await fetch("/api/approve", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token.value.trim()}` },
      body: JSON.stringify({ digits: digits.value }),
      signal: AbortSignal.timeout(45_000)
    })
    const result = await response.json()
    if (!response.ok) {
      if (response.status === 401) {
        try { sessionStorage.removeItem("kaikey-access-token") } catch {}
      }
      throw new Error(result.error || "승인하지 못했습니다.")
    }
    try {
      if (remember.checked) sessionStorage.setItem("kaikey-access-token", token.value.trim())
      else sessionStorage.removeItem("kaikey-access-token")
    } catch {}
    status.textContent = "승인했습니다. KAIST 로그인 화면으로 돌아가세요."
    status.dataset.state = "success"
    digits.value = ""
  } catch (error) {
    status.textContent = error.name === "TimeoutError" || error.name === "TypeError"
      ? "서버에 연결하지 못했습니다. Tailscale 연결과 로그인 결과를 확인하세요."
      : error.message
    status.dataset.state = "error"
  } finally {
    button.disabled = false
  }
})
