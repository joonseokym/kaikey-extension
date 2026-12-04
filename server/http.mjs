import { createServer } from "node:http"
import { createHash, timingSafeEqual } from "node:crypto"
import { readFile } from "node:fs/promises"
import { ServiceError } from "./core.mjs"

export function validateOrigin(value) {
  const url = new URL(value)
  if (url.origin !== value || url.username || url.password ||
      (url.protocol !== "https:" && !(url.protocol === "http:" && ["127.0.0.1", "localhost"].includes(url.hostname)))) {
    throw new Error("Origin must be an HTTPS origin, or http://127.0.0.1:PORT for local testing.")
  }
  return value
}

const digest = (value) => createHash("sha256").update(value).digest()

export async function createApprovalServer({ token, origins, approve }) {
  if (typeof token !== "string" || token.length < 32) throw new Error("A strong access token is required.")
  origins.forEach(validateOrigin)
  if (!origins.length) throw new Error("At least one origin is required.")
  const hosts = new Set(origins.map((origin) => new URL(origin).host))
  const page = await readFile(new URL("./public/index.html", import.meta.url))
  const script = await readFile(new URL("./public/app.js", import.meta.url))
  const style = await readFile(new URL("./public/style.css", import.meta.url))
  let failedAuth = []

  const server = createServer({ requestTimeout: 10_000, headersTimeout: 10_000, maxHeaderSize: 8192 }, async (req, res) => {
    res.setHeader("Cache-Control", "no-store")
    res.setHeader("Content-Security-Policy", "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'")
    res.setHeader("X-Content-Type-Options", "nosniff")
    res.setHeader("Referrer-Policy", "no-referrer")
    const json = (status, value) => {
      res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" })
      res.end(JSON.stringify(value))
    }
    try {
      // Ignore forwarded headers: only explicitly configured public origins work.
      if (!hosts.has(req.headers.host)) return json(403, { error: "허용되지 않은 호스트입니다." })
      const resources = {
        "/": [page, "text/html; charset=utf-8"],
        "/app.js": [script, "text/javascript; charset=utf-8"],
        "/style.css": [style, "text/css; charset=utf-8"]
      }
      if (req.method === "GET" && Object.hasOwn(resources, req.url)) {
        const [body, contentType] = resources[req.url]
        res.writeHead(200, { "Content-Type": contentType })
        return res.end(body)
      }
      if (req.url !== "/api/approve" || req.method !== "POST") return json(404, { error: "Not found" })
      if (!origins.includes(req.headers.origin) || (req.headers["sec-fetch-site"] && req.headers["sec-fetch-site"] !== "same-origin")) {
        return json(403, { error: "승인 페이지에서 요청하세요." })
      }
      const time = Date.now()
      failedAuth = failedAuth.filter((t) => t > time - 60_000)
      if (failedAuth.length >= 5) return json(429, { error: "접속 시도가 너무 많습니다. 1분 후 다시 시도하세요." })
      if (!timingSafeEqual(digest(req.headers.authorization ?? ""), digest(`Bearer ${token}`))) {
        failedAuth.push(time)
        return json(401, { error: "접속 키가 올바르지 않습니다." })
      }
      if (req.headers["content-type"] !== "application/json") return json(415, { error: "JSON required" })
      if (Number(req.headers["content-length"]) > 1024) return json(413, { error: "Request too large" })
      let body = ""
      for await (const chunk of req) {
        body += chunk.toString("utf8")
        if (Buffer.byteLength(body) > 1024) return json(413, { error: "Request too large" })
      }
      let input
      try { input = JSON.parse(body) } catch { return json(400, { error: "Invalid JSON" }) }
      if (!input || typeof input !== "object" || Array.isArray(input)) return json(400, { error: "Invalid JSON" })
      const result = await approve(input.digits)
      json(200, result)
    } catch (error) {
      // Do not expose upstream URLs, responses, identity, keys, or challenges.
      if (!res.headersSent && !res.destroyed) json(error instanceof ServiceError ? error.status : 502, {
        error: error instanceof ServiceError ? error.message : "KAIST 인증 서버와 통신하지 못했습니다. 로그인 결과를 확인하세요."
      })
    }
  })
  server.maxConnections = 32
  server.timeout = 45_000
  return server
}
