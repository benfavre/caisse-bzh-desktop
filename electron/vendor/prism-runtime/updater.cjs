'use strict'
const { EventEmitter } = require('node:events')

const NIGHT_START = 3
const NIGHT_END = 5
const NIGHT_IDLE_SECONDS = 30 * 60

function nightlyInstallDue(date, idleSeconds) {
  const h = date.getHours()
  return h >= NIGHT_START && h < NIGHT_END && Number(idleSeconds) >= NIGHT_IDLE_SECONDS
}

function isNewerVersion(latest, current) {
  const parse = (v) => {
    const m = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(String(v || '').trim())
    return m ? m.slice(1).map(Number) : null
  }
  const a = parse(latest)
  const b = parse(current)
  if (!a || !b) return false
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i]
  return false
}

class UpdateController extends EventEmitter {
  constructor(updater, opts) {
    super()
    const o = opts || {}
    this.updater = updater
    this.enabled = o.enabled !== false && Boolean(updater)
    this.canInstall = typeof o.canInstall === 'function' ? o.canInstall : () => true
    this.onInstall = typeof o.onInstall === 'function' ? o.onInstall : () => {}
    this.downloadUrl = String(o.downloadUrl || '')
    this.state = {
      phase: this.enabled ? 'idle' : 'disabled',
      version: null,
      percent: 0,
      message: String(o.reason || '')
    }
    this.listeners = []
    this.pending = null
    this.startTimer = null
    this.interval = null

    if (this.updater) {
      this.updater.autoDownload = this.enabled
      this.updater.autoInstallOnAppQuit = false
      this.updater.allowDowngrade = false
      this.updater.allowPrerelease = false
      const listen = (event, handler) => {
        const fn = (...args) => { if (this.enabled) handler(...args) }
        this.updater.on(event, fn)
        this.listeners.push([event, fn])
      }
      listen('checking-for-update', () => this.set({ phase: 'checking', message: '' }))
      listen('update-available', (info) => this.set({ phase: 'downloading', version: info && info.version ? info.version : null, percent: 0, message: '' }))
      listen('download-progress', (info) => this.set({ phase: 'downloading', percent: Math.max(0, Math.min(100, Number(info && info.percent) || 0)) }))
      listen('update-downloaded', (info) => this.set({ phase: 'ready', version: info && info.version ? info.version : null, percent: 100, message: '' }))
      listen('update-not-available', () => this.set({ phase: 'current', message: '' }))
      listen('error', () => this.set({ phase: 'error', message: 'Impossible de vérifier ou télécharger la mise à jour.' }))
    }
  }

  set(next) {
    this.state = { ...this.state, ...next }
    this.emit('state', this.snapshot())
  }

  snapshot() {
    return { ...this.state }
  }

  async check() {
    if (!this.enabled || ['downloading', 'ready', 'installing'].includes(this.state.phase)) {
      return this.snapshot()
    }
    if (this.pending) return this.pending
    this.set({ phase: 'checking', message: '' })
    this.pending = (async () => {
      try {
        const res = await this.updater.checkForUpdates()
        if (res && res.downloadPromise) res.downloadPromise.catch(() => {})
      } catch {
        this.set({ phase: 'error', message: 'Impossible de vérifier les mises à jour.' })
      } finally {
        this.pending = null
      }
      return this.snapshot()
    })()
    return this.pending
  }

  install(opts) {
    const silent = Boolean(opts && opts.silent)
    if (!this.enabled || this.state.phase !== 'ready') return { ok: false, reason: 'not-ready' }
    if (!this.canInstall()) {
      return {
        ok: false,
        reason: 'unsaved',
        message: 'Terminez les opérations en cours et synchronisez le poste avant de redémarrer.'
      }
    }
    this.set({ phase: 'installing' })
    this.onInstall()
    this.updater.quitAndInstall(silent, true)
    return { ok: true }
  }

  setManual(version) {
    const suffix = this.downloadUrl ? ' sur ' + this.downloadUrl : ''
    this.set({
      phase: 'available',
      version: String(version || ''),
      percent: 0,
      message: 'Version ' + String(version || '') + ' disponible' + suffix
    })
  }

  start() {
    if (!this.enabled) return
    this.startTimer = setTimeout(() => this.check(), 15000)
    this.interval = setInterval(() => this.check(), 4 * 60 * 60 * 1000)
    if (this.startTimer.unref) this.startTimer.unref()
    if (this.interval.unref) this.interval.unref()
  }

  dispose() {
    clearTimeout(this.startTimer)
    clearInterval(this.interval)
    if (this.updater) {
      for (const [ev, fn] of this.listeners) this.updater.off(ev, fn)
    }
    this.removeAllListeners()
  }
}

module.exports = {
  NIGHT_START,
  NIGHT_END,
  NIGHT_IDLE_SECONDS,
  nightlyInstallDue,
  isNewerVersion,
  UpdateController
}
