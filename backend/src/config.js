import path from 'node:path'
import { fileURLToPath } from 'node:url'
import dotenv from 'dotenv'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
export const BACKEND_ROOT = path.resolve(__dirname, '..')

dotenv.config({ path: path.join(BACKEND_ROOT, '.env') })

const DEFAULT_ALLOWED_ORIGINS =
  'http://localhost:5173,http://127.0.0.1:5173,http://localhost:5174,http://127.0.0.1:5174,http://localhost:4173,http://127.0.0.1:4173,http://localhost:3000,http://127.0.0.1:3000'

const rawOrigins = (process.env.ALLOWED_ORIGINS || '').trim() || DEFAULT_ALLOWED_ORIGINS
const parsedPort = Number(process.env.PORT)
const parsedTimeout = Number(process.env.REQUEST_TIMEOUT_MS)

export const config = {
  port: Number.isFinite(parsedPort) && parsedPort > 0 ? parsedPort : 5000,
  aiServiceUrl: ((process.env.AI_SERVICE_URL || '').trim() || 'http://127.0.0.1:8000').replace(
    /\/+$/,
    '',
  ),
  allowedOrigins: rawOrigins
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean),
  requestTimeoutMs:
    Number.isFinite(parsedTimeout) && parsedTimeout > 0 ? parsedTimeout : 180000,
  storePath: path.join(BACKEND_ROOT, 'data', 'store.json'),
}
