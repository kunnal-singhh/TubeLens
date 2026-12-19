import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { config } from './config.js'

let lockQueue = Promise.resolve()

function withStoreLock(task) {
  const next = lockQueue.then(task, task)
  lockQueue = next.catch(() => {})
  return next
}

function emptyStore() {
  return { videos: {} }
}

function emptyVideoState(videoId) {
  return {
    video_id: videoId,
    messages: [],
    summary: null,
    updated_at: null,
  }
}

async function readStore() {
  try {
    const raw = await fs.readFile(config.storePath, 'utf-8')
    const parsed = JSON.parse(raw)
    if (parsed && typeof parsed === 'object' && parsed.videos && typeof parsed.videos === 'object') {
      return parsed
    }
    return emptyStore()
  } catch {
    return emptyStore()
  }
}

async function writeStore(store) {
  await fs.mkdir(path.dirname(config.storePath), { recursive: true })
  const tmpPath = `${config.storePath}.${process.pid}.${Date.now()}.tmp`
  await fs.writeFile(tmpPath, JSON.stringify(store, null, 2), 'utf-8')
  await fs.rename(tmpPath, config.storePath)
}

export async function getAllVideoStates() {
  const store = await readStore()
  return store.videos
}

export async function getVideoState(videoId) {
  const store = await readStore()
  return store.videos[videoId] || emptyVideoState(videoId)
}

export async function appendChatTurn(videoId, { question, answer, sources, language }) {
  return withStoreLock(async () => {
    const store = await readStore()
    const state = store.videos[videoId] || emptyVideoState(videoId)
    const now = new Date().toISOString()

    const userMessage = {
      id: crypto.randomUUID(),
      role: 'user',
      content: question,
      language: language || 'en',
      created_at: now,
    }
    const assistantMessage = {
      id: crypto.randomUUID(),
      role: 'assistant',
      content: answer,
      sources: Array.isArray(sources) ? sources : [],
      language: language || 'en',
      created_at: now,
    }

    state.messages.push(userMessage, assistantMessage)
    state.updated_at = now
    store.videos[videoId] = state
    await writeStore(store)

    return { userMessage, assistantMessage, state }
  })
}

export async function saveSummary(videoId, summaryPayload) {
  return withStoreLock(async () => {
    const store = await readStore()
    const state = store.videos[videoId] || emptyVideoState(videoId)
    const now = new Date().toISOString()

    state.summary = {
      ...summaryPayload,
      generated_at: now,
    }
    state.updated_at = now
    store.videos[videoId] = state
    await writeStore(store)

    return state.summary
  })
}

export async function clearChatHistory(videoId) {
  return withStoreLock(async () => {
    const store = await readStore()
    if (!store.videos[videoId]) return emptyVideoState(videoId)
    store.videos[videoId].messages = []
    store.videos[videoId].updated_at = new Date().toISOString()
    await writeStore(store)
    return store.videos[videoId]
  })
}

export async function deleteVideoState(videoId) {
  return withStoreLock(async () => {
    const store = await readStore()
    if (store.videos[videoId]) {
      delete store.videos[videoId]
      await writeStore(store)
    }
  })
}
