'use strict'
const { readFileSync, writeFileSync, renameSync, existsSync, mkdirSync } = require('node:fs')
const { dirname } = require('node:path')
const { isPrivateIPv4, allowedPort } = require('./lan-hardware.cjs')

const THEMES = ['light', 'dark', 'system']
const AUTO_PRINT_MODES = ['auto', 'ask', 'manual']
const IDLE_LOCK_OPTIONS = [0, 2, 5, 15, 30]
const VALID_SECTIONS = new Set(['general', 'printing', 'devices', 'shortcuts', 'system'])

const DEFAULT_SETTINGS = Object.freeze({
  theme: 'system',
  zoom: 1,
  autostart: false,
  keepAwake: false,
  notifications: true,
  kiosk: false,
  kioskTouchEscape: true,
  trayEnabled: true,
  idleLockMinutes: 0,
  startModule: '',
  startPage: '',
  printer: '',
  receiptAutoPrint: 'auto',
  networkPrinter: Object.freeze({ enabled: false, host: '', port: 9100, width: 80 }),
  cashDrawer: Object.freeze({ enabled: false, autoOpenOnCash: true, pin: 0 }),
  scanner: Object.freeze({ enabled: true, maxIntervalMs: 90, minLength: 4, azertyNormalize: true }),
  audio: Object.freeze({ enabled: true, volume: 0.35 }),
  customerDisplay: Object.freeze({ enabled: false, displayIndex: 1 }),
  bounds: null
})

function clampInt(v, min, max, fallback) {
  const n = typeof v === 'number' ? v : Number(v)
  return Number.isFinite(n) ? Math.max(min, Math.min(max, Math.round(n))) : fallback
}

function cleanBounds(b) {
  if (!b || typeof b !== 'object') return null
  const x = typeof b.x === 'number' && Number.isFinite(b.x) ? Math.round(b.x) : null
  const y = typeof b.y === 'number' && Number.isFinite(b.y) ? Math.round(b.y) : null
  const width = typeof b.width === 'number' && Number.isFinite(b.width) ? Math.round(b.width) : null
  const height = typeof b.height === 'number' && Number.isFinite(b.height) ? Math.round(b.height) : null
  if (x === null || y === null || width === null || height === null) return null
  if (width < 400 || height < 300 || width > 10000 || height > 10000) return null
  return { x, y, width, height, maximized: b.maximized === true }
}

function cleanSettings(raw, defaults) {
  const base = { ...DEFAULT_SETTINGS, ...(defaults || {}) }
  const r = raw && typeof raw === 'object' ? raw : {}
  const zoom = typeof r.zoom === 'number' && Number.isFinite(r.zoom) ? Math.min(3, Math.max(0.5, r.zoom)) : base.zoom
  const idle = IDLE_LOCK_OPTIONS.includes(Number(r.idleLockMinutes)) ? Number(r.idleLockMinutes) : base.idleLockMinutes

  const rawNet = r.networkPrinter && typeof r.networkPrinter === 'object' ? r.networkPrinter : {}
  const netHost = typeof rawNet.host === 'string' && isPrivateIPv4(rawNet.host.trim()) ? rawNet.host.trim() : ''
  const netPortRaw = clampInt(rawNet.port, 1024, 65535, 9100)
  const netPort = allowedPort(netPortRaw) ? netPortRaw : 9100
  const netWidth = rawNet.width === 58 || rawNet.width === '58' ? 58 : 80

  const rawDrawer = r.cashDrawer && typeof r.cashDrawer === 'object' ? r.cashDrawer : {}
  const rawScanner = r.scanner && typeof r.scanner === 'object' ? r.scanner : {}
  const rawAudio = r.audio && typeof r.audio === 'object' ? r.audio : {}
  const rawCd = r.customerDisplay && typeof r.customerDisplay === 'object' ? r.customerDisplay : {}

  const vol = typeof rawAudio.volume === 'number' && Number.isFinite(rawAudio.volume)
    ? Math.round(Math.max(0, Math.min(1, rawAudio.volume)) * 100) / 100
    : base.audio.volume

  return {
    theme: THEMES.includes(r.theme) ? r.theme : base.theme,
    zoom: Math.round(zoom * 100) / 100,
    autostart: r.autostart === true,
    keepAwake: r.keepAwake !== undefined ? r.keepAwake === true : base.keepAwake,
    notifications: r.notifications !== undefined ? r.notifications === true : base.notifications,
    kiosk: r.kiosk === true,
    kioskTouchEscape: r.kioskTouchEscape !== false,
    trayEnabled: r.trayEnabled !== undefined ? r.trayEnabled === true : base.trayEnabled,
    idleLockMinutes: idle,
    startModule: typeof r.startModule === 'string' && /^[a-z0-9._-]{0,48}$/i.test(r.startModule) ? r.startModule : '',
    startPage: typeof r.startPage === 'string' && /^[a-z0-9._-]{0,48}$/i.test(r.startPage) ? r.startPage : '',
    printer: typeof r.printer === 'string' ? r.printer.slice(0, 200) : '',
    receiptAutoPrint: AUTO_PRINT_MODES.includes(r.receiptAutoPrint) ? r.receiptAutoPrint : base.receiptAutoPrint,
    networkPrinter: { enabled: rawNet.enabled === true && Boolean(netHost), host: netHost, port: netPort, width: netWidth },
    cashDrawer: {
      enabled: rawDrawer.enabled === true,
      autoOpenOnCash: rawDrawer.autoOpenOnCash !== false,
      pin: rawDrawer.pin === 1 || rawDrawer.pin === '1' ? 1 : 0
    },
    scanner: {
      enabled: rawScanner.enabled !== false,
      maxIntervalMs: clampInt(rawScanner.maxIntervalMs, 30, 250, 90),
      minLength: clampInt(rawScanner.minLength, 3, 20, 4),
      azertyNormalize: rawScanner.azertyNormalize !== false
    },
    audio: { enabled: rawAudio.enabled !== false, volume: vol },
    customerDisplay: {
      enabled: rawCd.enabled === true,
      displayIndex: clampInt(rawCd.displayIndex, 0, 8, 1)
    },
    bounds: cleanBounds(r.bounds)
  }
}

function loadSettings(file, defaults) {
  try {
    if (!existsSync(file)) return cleanSettings({}, defaults)
    return cleanSettings(JSON.parse(readFileSync(file, 'utf8')), defaults)
  } catch {
    return cleanSettings({}, defaults)
  }
}

function saveSettings(file, settings, defaults) {
  const clean = cleanSettings(settings, defaults)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file + '.tmp', JSON.stringify(clean, null, 2) + '\n')
  renameSync(file + '.tmp', file)
  return clean
}

function visibleBounds(bounds, workAreas) {
  if (!bounds || !Array.isArray(workAreas)) return null
  const overlaps = workAreas.some((a) => {
    const w = Math.min(bounds.x + bounds.width, a.x + a.width) - Math.max(bounds.x, a.x)
    const h = Math.min(bounds.y + bounds.height, a.y + a.height) - Math.max(bounds.y, a.y)
    return w >= 200 && h >= 150
  })
  return overlaps ? bounds : null
}

function autostartDesktopEntry(appName, execPath) {
  const safeName = String(appName || 'PRISM App').replace(/[\r\n]/g, ' ').slice(0, 80)
  const exec = '"' + String(execPath).replace(/(["`$\\])/g, '\\$1') + '"'
  return [
    '[Desktop Entry]',
    'Type=Application',
    'Name=' + safeName,
    'Exec=' + exec,
    'X-GNOME-Autostart-enabled=true',
    'Terminal=false',
    ''
  ].join('\n')
}

function cashDrawerKickBase64(pin) {
  return Buffer.from([0x1b, 0x70, pin === 1 ? 1 : 0, 0x19, 0xfa]).toString('base64')
}

const AZERTY_DIGIT_MAP = {
  '&': '1', 'é': '2', '"': '3', "'": '4', '(': '5', '-': '6', 'è': '7', '_': '8', 'ç': '9', 'à': '0'
}

function normalizeAzertyBarcode(raw) {
  const s = String(raw || '').trim()
  if (!s) return ''
  if (!/^[0-9&é"'(\-è_çà]+$/.test(s)) return s
  let out = ''
  for (const ch of s) out += AZERTY_DIGIT_MAP[ch] ?? ch
  return out
}

function normalizePreferencesSection(section) {
  const s = String(section || '').trim().toLowerCase()
  if (VALID_SECTIONS.has(s)) return s
  if (s === 'printers' || s === 'printer' || s === 'netprint' || s === 'drawer') return 'printing'
  if (s === 'tpe' || s === 'scanner') return 'devices'
  if (s === 'diagnostics' || s === 'updates') return 'system'
  return 'general'
}

function exportableSettings(appId, settings) {
  const clean = cleanSettings(settings)
  const { bounds: _b, ...portable } = clean
  return {
    format: 'prism-desktop-config-1',
    appId: String(appId || 'prism-app'),
    exportedAt: new Date().toISOString(),
    settings: portable
  }
}

function importableSettings(expectedAppId, raw) {
  const obj = typeof raw === 'string' ? JSON.parse(raw) : raw
  if (!obj || typeof obj !== 'object' || obj.format !== 'prism-desktop-config-1' || !obj.settings || typeof obj.settings !== 'object') {
    throw new Error('Invalid PRISM desktop configuration file')
  }
  if (expectedAppId && obj.appId && obj.appId !== expectedAppId) {
    throw new Error('Configuration belongs to a different app: ' + obj.appId)
  }
  const { bounds: _b, ...portable } = cleanSettings(obj.settings)
  return portable
}

function extractCustomerDisplayState(frame, opts) {
  const o = opts || {}
  const title = String(o.title || 'PRISM').slice(0, 80)
  const theme = o.theme === 'dark' ? 'dark' : 'light'
  const explicit = frame && typeof frame === 'object' ? frame.customerDisplay : null
  if (explicit && typeof explicit === 'object') {
    return {
      title: String(explicit.title || title).slice(0, 80),
      theme,
      mode: ['idle', 'items', 'summary'].includes(explicit.mode) ? explicit.mode : 'idle',
      items: Array.isArray(explicit.items) ? explicit.items.slice(0, 24) : [],
      totalLabel: String(explicit.totalLabel || 'Total').slice(0, 40),
      totalText: String(explicit.totalText || '').slice(0, 40),
      footerText: String(explicit.footerText || '').slice(0, 120)
    }
  }
  const cp = frame && typeof frame === 'object' ? frame.checkpoint : null
  const draft = cp && typeof cp === 'object' ? cp.draft : null
  const rawLines = Array.isArray(draft?.lines) ? draft.lines : []
  if (rawLines.length > 0) {
    const eur = (c) => (Number(c || 0) / 100).toFixed(2).replace('.', ',') + ' €'
    let total = 0
    const items = rawLines.slice(0, 24).map((l) => {
      const qty = Number(l?.qty ?? l?.quantity ?? 1) || 1
      const lineCents = Number(l?.totalCents ?? l?.lineTotalCents ?? Math.round(qty * (Number(l?.unitCents ?? l?.priceCents ?? 0) || 0))) || 0
      total += lineCents
      return { label: String(l?.name ?? l?.label ?? 'Article').slice(0, 80), qty, amountText: eur(lineCents) }
    })
    const finalCents = typeof draft.totalCents === 'number' ? draft.totalCents : Math.max(0, total - (Number(draft.discountCents || 0) || 0))
    return { title, theme, mode: 'items', items, totalLabel: 'Total TTC', totalText: eur(finalCents), footerText: '' }
  }
  return { title, theme, mode: 'idle', items: [], totalLabel: '', totalText: '', footerText: '' }
}

module.exports = {
  THEMES,
  AUTO_PRINT_MODES,
  IDLE_LOCK_OPTIONS,
  DEFAULT_SETTINGS,
  cleanSettings,
  loadSettings,
  saveSettings,
  visibleBounds,
  autostartDesktopEntry,
  cashDrawerKickBase64,
  normalizeAzertyBarcode,
  normalizePreferencesSection,
  exportableSettings,
  importableSettings,
  extractCustomerDisplayState
}
