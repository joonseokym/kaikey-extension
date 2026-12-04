export class ServiceError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

// Only one registered identity is supported. Restrict imported endpoint URLs
// before reusing browser code that otherwise trusts the registration QR.
export function validateState(state) {
  if (!state || typeof state.device_id !== "string" || !state.device_id ||
      typeof state.device_nm !== "string" || typeof state.os_ver !== "string" ||
      !Array.isArray(state.sites) || state.sites.length !== 1) {
    throw new Error("Import exactly one registered KAIST device.")
  }
  const site = state.sites[0]
  const url = new URL(site.base_url)
  if (url.origin !== "https://sso.kaist.ac.kr" || url.username || url.password || url.search || url.hash ||
      site.authenticator !== "push" || site.version === "2.0" ||
      !/^[a-f0-9]{64}$/i.test(site.ecc_private_key) ||
      !/^[a-f0-9]+[\^:][a-f0-9]+$/i.test(site.server_pubkey) ||
      typeof site.sln_uu_id !== "string" || !site.sln_uu_id) {
    throw new Error("Invalid or unsupported KAIST registration.")
  }
  return state
}

export function createApprover({ state, authCheck, generateVnumber, approveAuth, now = Date.now }) {
  validateState(state)
  const site = state.sites[0]
  let busy = false
  // A small global attempt budget also covers requests whose challenge changes.
  // Failed approvals consume the request until it expires; ambiguous network
  // failures must not trigger a second approval automatically.
  let attempts = []
  const consumed = new Map()

  return async (digits) => {
    if (typeof digits !== "string" || !/^\d{2}$/.test(digits)) {
      throw new ServiceError(400, "로그인 화면의 두 자리 숫자를 입력하세요.")
    }
    if (busy) throw new ServiceError(409, "다른 승인 요청을 처리 중입니다. 잠시 후 다시 시도하세요.")
    const time = now()
    attempts = attempts.filter((t) => t > time - 60_000)
    if (attempts.length >= 3) throw new ServiceError(429, "시도 횟수를 초과했습니다. 1분 후 다시 시도하세요.")
    attempts.push(time)
    for (const [token, expiry] of consumed) if (expiry <= time) consumed.delete(token)
    busy = true
    try {
      const request = await authCheck(site, state)
      if (!request.result) throw new ServiceError(409, "대기 중인 요청이 없습니다. KAIST 로그인 화면에서 인증을 먼저 시작하세요.")
      if (!request.id_token || !request.challenge) throw new Error("Incomplete upstream challenge")
      if (consumed.has(request.id_token)) throw new ServiceError(409, "이미 처리한 요청입니다. 결과를 확인하고 필요하면 새 로그인을 시작하세요.")
      const expected = await generateVnumber(request.challenge, site.version)
      if (digits !== expected) throw new ServiceError(422, "숫자가 일치하지 않습니다. 로그인 화면을 확인하세요.")
      consumed.set(request.id_token, time + 10 * 60_000)
      const result = await approveAuth(site, state, request.id_token)
      if (!result.result) throw new Error("Upstream rejected approval")
      return { approved: true }
    } finally {
      busy = false
    }
  }
}
