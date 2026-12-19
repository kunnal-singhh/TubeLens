import { config } from './config.js'

export class HttpError extends Error {
  constructor(status, message, details = undefined) {
    super(message)
    this.status = status
    this.details = details
  }
}

export async function callAiService(endpoint, { method = 'GET', body, timeoutMs } = {}) {
  const url = `${config.aiServiceUrl}${endpoint}`
  const headers = {}
  const init = {
    method,
    headers,
    signal: AbortSignal.timeout(timeoutMs || config.requestTimeoutMs),
  }

  if (body !== undefined) {
    headers['Content-Type'] = 'application/json'
    init.body = JSON.stringify(body)
  }

  let response
  try {
    response = await fetch(url, init)
  } catch (err) {
    if (err.name === 'TimeoutError' || err.name === 'AbortError') {
      throw new HttpError(
        504,
        'The AI service took too long to respond. The first video index may still be loading embeddings.',
      )
    }
    throw new HttpError(
      503,
      `Cannot reach the AI service at ${config.aiServiceUrl}. Start it with "uvicorn main:app --reload" inside ai-service/.`,
    )
  }

  const text = await response.text()
  let data = null
  if (text) {
    try {
      data = JSON.parse(text)
    } catch {
      data = { detail: text }
    }
  }

  if (!response.ok) {
    const message =
      (data && (data.detail || data.message || data.error)) ||
      `AI service responded with HTTP ${response.status}`
    throw new HttpError(response.status, String(message), data)
  }

  return data
}
