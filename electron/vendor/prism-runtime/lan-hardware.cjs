'use strict'
const net = require('node:net')
const { readFileSync, writeFileSync, renameSync, existsSync, mkdirSync } = require('node:fs')
const { dirname } = require('node:path')

const MAX_BYTES = 512 * 1024
const MAX_REPLY = 64 * 1024
const MAX_MS = 190000
const MAX_IDLE_MS = 10000
const OPEN_PORTS = new Set([9100, 8888, 6001, 4000, 4001, 4002, 4003, 4004, 4005, 4006, 4007, 4008, 4009, 4010])

function isPrivateIPv4(value) {
  if (typeof value !== 'string' || !/^[0-9]{1,3}(\.[0-9]{1,3}){3}$/.test(value)) return false
  const parts = value.split('.')
  const n = parts.map((p) => Number(p))
  for (let i = 0; i < 4; i++) if (n[i] > 255 || String(n[i]) !== parts[i]) return false
  if (n[3] === 0 || n[3] === 255) return false
  return n[0] === 10 || (n[0] === 172 && n[1] >= 16 && n[1] <= 31) || (n[0] === 192 && n[1] === 168)
}

function allowedPort(port) {
  if (typeof port !== 'number' || !Number.isInteger(port)) return false
  return OPEN_PORTS.has(port) || (port >= 1024 && port <= 65535)
}

function portUse(port) {
  if (port === 9100) return 'imprimante ESC/POS'
  if (port === 8888) return 'terminal de paiement'
  return 'appareil reseau local'
}

function targetId(host, port) {
  return host + ':' + port
}

class TargetStore {
  constructor(file) {
    this.file = file
    this.list = []
    this.loaded = false
  }
  load() {
    if (this.loaded) return this.list
    try {
      if (existsSync(this.file)) {
        const raw = JSON.parse(readFileSync(this.file, 'utf8'))
        this.list = (Array.isArray(raw) ? raw : [])
          .filter((t) => t && isPrivateIPv4(t.host) && allowedPort(t.port))
          .slice(0, 64)
          .map((t) => ({ host: t.host, port: t.port, at: typeof t.at === 'string' ? t.at.slice(0, 40) : '' }))
      }
    } catch {
      this.list = []
    }
    this.loaded = true
    return this.list
  }
  has(host, port) {
    this.load()
    return this.list.some((t) => t.host === host && t.port === port)
  }
  add(host, port) {
    this.load()
    if (!this.list.some((t) => t.host === host && t.port === port)) {
      this.list.push({ host, port, at: new Date().toISOString() })
      this.save()
    }
  }
  forget(id) {
    this.load()
    const before = this.list.length
    this.list = this.list.filter((t) => targetId(t.host, t.port) !== id)
    if (this.list.length !== before) this.save()
    return before !== this.list.length
  }
  save() {
    mkdirSync(dirname(this.file), { recursive: true })
    writeFileSync(this.file + '.tmp', JSON.stringify(this.list, null, 2))
    renameSync(this.file + '.tmp', this.file)
  }
}

const busyTargets = new Set()

function cleanRequest(raw) {
  const r = raw && typeof raw === 'object' ? raw : {}
  const clampInt = (v, min, max, d) =>
    typeof v === 'number' && Number.isFinite(v) ? Math.max(min, Math.min(max, Math.floor(v))) : d
  return {
    host: typeof r.host === 'string' ? r.host.trim().slice(0, 15) : '',
    port: typeof r.port === 'number' ? Math.floor(r.port) : Number.parseInt(String(r.port ?? ''), 10),
    data: typeof r.data === 'string' ? r.data : '',
    read: clampInt(r.read, 0, MAX_REPLY, 0),
    timeoutMs: clampInt(r.timeoutMs, 100, MAX_MS, 5000),
    readTimeoutMs: clampInt(r.readTimeoutMs, 0, MAX_MS, 0),
    readIdleMs: clampInt(r.readIdleMs, 0, MAX_IDLE_MS, 0)
  }
}

async function exchange(rawReq, opts) {
  const req = cleanRequest(rawReq)
  if (!isPrivateIPv4(req.host)) return { ok: false, sent: false, reply: '', error: 'not_private' }
  if (!allowedPort(req.port)) return { ok: false, sent: false, reply: '', error: 'bad_port' }
  let payload = Buffer.alloc(0)
  if (req.data) {
    payload = Buffer.from(req.data, 'base64')
    if (payload.length > MAX_BYTES) return { ok: false, sent: false, reply: '', error: 'too_large' }
  }
  const store = opts && opts.store
  const approve = opts && typeof opts.approve === 'function' ? opts.approve : null
  if (store && !store.has(req.host, req.port)) {
    const allowed = approve ? await approve(req.host, req.port) : false
    if (!allowed) return { ok: false, sent: false, reply: '', error: 'denied' }
    store.add(req.host, req.port)
  }

  const key = targetId(req.host, req.port)
  if (busyTargets.has(key)) return { ok: false, sent: false, reply: '', error: 'busy' }
  busyTargets.add(key)

  return new Promise((resolve) => {
    let settled = false
    let sent = false
    const chunks = []
    let replyBytes = 0
    let connectTimer = null
    let readTimer = null
    let idleTimer = null

    const finish = (res) => {
      if (settled) return
      settled = true
      clearTimeout(connectTimer)
      clearTimeout(readTimer)
      clearTimeout(idleTimer)
      busyTargets.delete(key)
      try { socket.destroy() } catch {}
      resolve(res)
    }

    const socket = net.createConnection({ host: req.host, port: req.port })
    connectTimer = setTimeout(() => finish({ ok: false, sent, reply: '', error: 'timeout' }), req.timeoutMs)

    socket.on('error', (err) => {
      finish({ ok: false, sent, reply: Buffer.concat(chunks).toString('base64'), error: (err && err.code) || 'connect' })
    })

    socket.on('connect', () => {
      clearTimeout(connectTimer)
      const startRead = () => {
        if (req.read <= 0) {
          finish({ ok: true, sent, reply: '', error: '' })
          return
        }
        const waitMs = req.readTimeoutMs > 0 ? req.readTimeoutMs : req.timeoutMs
        readTimer = setTimeout(() => {
          finish({ ok: chunks.length > 0, sent, reply: Buffer.concat(chunks).toString('base64'), error: chunks.length > 0 ? '' : 'timeout' })
        }, waitMs)
      }
      if (payload.length === 0) {
        startRead()
      } else {
        sent = true
        socket.write(payload, () => startRead())
      }
    })

    socket.on('data', (buf) => {
      const remaining = req.read - replyBytes
      if (remaining > 0) {
        const slice = buf.length > remaining ? buf.subarray(0, remaining) : buf
        chunks.push(slice)
        replyBytes += slice.length
      }
      if (replyBytes >= req.read) {
        finish({ ok: true, sent, reply: Buffer.concat(chunks).toString('base64'), error: '' })
        return
      }
      if (req.readIdleMs > 0) {
        clearTimeout(idleTimer)
        idleTimer = setTimeout(() => {
          finish({ ok: true, sent, reply: Buffer.concat(chunks).toString('base64'), error: '' })
        }, req.readIdleMs)
      }
    })

    socket.on('end', () => {
      finish({ ok: true, sent, reply: Buffer.concat(chunks).toString('base64'), error: '' })
    })
  })
}

function createHardwareBridge(deps) {
  const hwSet = new Set(Array.isArray(deps.hardware) ? deps.hardware : [])
  const store = deps.store || null
  const approve = deps.approve || null
  const getSettings = typeof deps.getSettings === 'function' ? deps.getSettings : () => ({})
  const kickBase64 = typeof deps.cashDrawerKickBase64 === 'function'
    ? deps.cashDrawerKickBase64
    : (pin) => Buffer.from([0x1b, 0x70, pin === 1 ? 1 : 0, 0x19, 0xfa]).toString('base64')

  return async function handleHardwareAction(action, payload) {
    const p = payload && typeof payload === 'object' ? payload : {}
    if (action === 'targets-list') {
      const list = store ? store.load() : []
      return { ok: true, targets: list.map((t) => ({ ...t, use: portUse(t.port) })) }
    }
    if (action === 'targets-forget') {
      if (!store || typeof p.id !== 'string') throw new Error('invalid target id')
      return { ok: true, removed: store.forget(p.id) }
    }
    if (action === 'tcp-probe') {
      if (!hwSet.has('escpos') && !hwSet.has('concert-tpe')) throw new Error('unsupported tcp-probe')
      return exchange({ host: p.host, port: p.port, data: '', read: 0, timeoutMs: 3500 }, { store, approve })
    }
    if (action === 'tcp-exchange') {
      if (!hwSet.has('escpos') && !hwSet.has('concert-tpe')) throw new Error('unsupported tcp-exchange')
      return exchange(p, { store, approve })
    }
    if (action === 'escpos-print') {
      if (!hwSet.has('escpos')) throw new Error('unsupported escpos')
      const cfg = getSettings().networkPrinter || {}
      const host = p.host || cfg.host
      const port = p.port || cfg.port || 9100
      if (!host || !p.data) throw new Error('invalid escpos payload')
      return exchange({ host, port, data: p.data, read: 0, timeoutMs: 5000 }, { store, approve })
    }
    if (action === 'kick-drawer') {
      if (!hwSet.has('cash-drawer')) throw new Error('unsupported cash-drawer')
      const s = getSettings()
      const cfg = s.networkPrinter || {}
      const drawer = s.cashDrawer || {}
      const host = p.host || cfg.host
      const port = p.port || cfg.port || 9100
      if (!host) throw new Error('invalid drawer printer host')
      const pin = p.pin !== undefined ? Number(p.pin) : Number(drawer.pin || 0)
      return exchange({ host, port, data: kickBase64(pin), read: 0, timeoutMs: 4000 }, { store, approve })
    }
    throw new Error('unsupported hardware action: ' + action)
  }
}

module.exports = {
  isPrivateIPv4,
  allowedPort,
  portUse,
  targetId,
  TargetStore,
  exchange,
  createHardwareBridge
}
