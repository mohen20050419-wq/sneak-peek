'use strict'

/**
 * Sneak Peek —— 主进程
 * 职责：窗口生命周期、置顶/透明度、自动隐藏状态机、全局快捷键、配置持久化、内容加载安全策略
 */

const { app, BrowserWindow, ipcMain, globalShortcut, screen, shell, session, Tray, Menu, nativeImage } = require('electron')
const path = require('node:path')
const fs = require('node:fs')

// ---------------------------------------------------------------- 配置

// 打包后 app.getName() 会变成 productName("Sneak Peek")，配置目录会跟着变，
// 导致 exe 版和源码版各用一份配置。这里把 userData 钉死，两边共用。
if (!process.argv.some((a) => a.startsWith('--user-data-dir'))) {
  try {
    app.setPath('userData', path.join(app.getPath('appData'), 'sneak-peek'))
  } catch (_) {}
}

const CONFIG_PATH = path.join(app.getPath('userData'), 'config.json')

const DEFAULTS = {
  version: 1,
  url: '',
  theme: 'dark',
  opacity: 0.94,
  alwaysOnTop: true,
  autoHide: true,
  hideDelay: 500,
  reenterRadius: 18,
  manualReenter: false,
  edgeMargin: 8,        // 离场容差：鼠标要越过边界这么多 px 才算"离开"（抗贴边操作与手抖）
  revealDwell: 110,     // 隐藏后鼠标在热区里停多久才唤回（抗快速划过）
  minVisible: 550,      // 显示后最少停留多久（抗"闪一下"）
  contentFit: 'smart',  // off | width | smart —— 窗口变窄时页面自动缩放
  injectCss: true,      // 注入窄屏兜底样式（图片/表格/换行）
  autoReloadOnCrash: true,
  hotkey: 'Ctrl+Alt+M',
  panicHotkey: 'Ctrl+Alt+H',
  zoom: 1,
  mode: 'web', // web=网页铺满  game=固定画布
  baseW: 1280,
  baseH: 720,
  autoFit: true,
  muteOnHide: true,
  hideToolbar: false,
  stealFocus: false,
  startHidden: false,
  profilesEnabled: true,
  profiles: {},          // 站点 -> { mode, baseW, baseH, autoFit }
  bounds: { x: null, y: null, width: 640, height: 420 },
  history: []
}

const MIN_W = 260
const MIN_H = 160
const EDGE_TOLERANCE = 2 // 判定"鼠标在窗内"的容差，单位 px

let cfg = { ...DEFAULTS }
let win = null
let tray = null
let rendererReady = false

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v))
const num = (v, fallback) => (typeof v === 'number' && Number.isFinite(v) ? v : fallback)
const isHttp = (u) => /^https?:\/\//i.test(String(u || ''))

/** 把用户输入的站点改成可比较的 key：去协议/去 www/去路径与端口 */
function normalizeHostKey(raw) {
  let s = String(raw || '').trim().toLowerCase()
  s = s.replace(/^[a-z][a-z0-9+.-]*:\/\//, '').replace(/^www\./, '').replace(/[/?#].*$/, '').replace(/:\d+$/, '')
  if (!s || s.length > 120) return ''
  if (s === 'localhost') return s
  return /^[a-z0-9.-]+\.[a-z0-9-]+$/.test(s) ? s : ''
}

function hostKeyFromUrl(url) {
  try {
    return normalizeHostKey(new URL(url).hostname)
  } catch (_) {
    return ''
  }
}

function sanitizeRule(r) {
  const src = r && typeof r === 'object' ? r : {}
  return {
    mode: src.mode === 'game' ? 'game' : 'web',
    baseW: Math.round(clamp(num(src.baseW, DEFAULTS.baseW), 320, 3840)),
    baseH: Math.round(clamp(num(src.baseH, DEFAULTS.baseH), 200, 2160)),
    autoFit: src.autoFit !== false
  }
}

/** 规则表：非法 key 丢弃、条数封顶，避免配置文件无限膨胀 */
function sanitizeProfiles(p) {
  const out = {}
  if (!p || typeof p !== 'object') return out
  let n = 0
  for (const [k, v] of Object.entries(p)) {
    const key = normalizeHostKey(k)
    if (!key) continue
    if (n++ >= 60) break
    out[key] = sanitizeRule(v)
  }
  return out
}

/** 逐字段校验，任何非法值都回落到默认值，避免坏配置把窗口搞成看不见 */
function sanitize(raw) {
  const d = DEFAULTS
  const c = { ...d, ...(raw || {}) }
  const out = {
    version: 1,
    url: typeof c.url === 'string' && c.url.length < 2048 ? c.url : '',
    theme: c.theme === 'light' ? 'light' : 'dark',
    opacity: clamp(num(c.opacity, d.opacity), 0.25, 1),
    alwaysOnTop: !!c.alwaysOnTop,
    autoHide: !!c.autoHide,
    hideDelay: Math.round(clamp(num(c.hideDelay, d.hideDelay), 0, 5000)),
    reenterRadius: Math.round(clamp(num(c.reenterRadius, d.reenterRadius), 4, 80)),
    manualReenter: !!c.manualReenter,
    edgeMargin: Math.round(clamp(num(c.edgeMargin, d.edgeMargin), 0, 40)),
    revealDwell: Math.round(clamp(num(c.revealDwell, d.revealDwell), 0, 800)),
    minVisible: Math.round(clamp(num(c.minVisible, d.minVisible), 0, 5000)),
    contentFit: ['off', 'width', 'smart'].includes(c.contentFit) ? c.contentFit : d.contentFit,
    injectCss: c.injectCss !== false,
    autoReloadOnCrash: c.autoReloadOnCrash !== false,
    hotkey: typeof c.hotkey === 'string' ? c.hotkey.trim() : d.hotkey,
    panicHotkey: typeof c.panicHotkey === 'string' ? c.panicHotkey.trim() : d.panicHotkey,
    zoom: clamp(num(c.zoom, d.zoom), 0.3, 3),
    mode: c.mode === 'game' ? 'game' : 'web',
    baseW: Math.round(clamp(num(c.baseW, d.baseW), 320, 3840)),
    baseH: Math.round(clamp(num(c.baseH, d.baseH), 200, 2160)),
    autoFit: c.autoFit !== false,
    muteOnHide: c.muteOnHide !== false,
    hideToolbar: !!c.hideToolbar,
    stealFocus: !!c.stealFocus,
    startHidden: !!c.startHidden,
    profilesEnabled: c.profilesEnabled !== false,
    profiles: sanitizeProfiles(c.profiles),
    bounds: {
      x: Number.isFinite(c.bounds?.x) ? Math.round(c.bounds.x) : null,
      y: Number.isFinite(c.bounds?.y) ? Math.round(c.bounds.y) : null,
      width: Math.round(clamp(num(c.bounds?.width, d.bounds.width), MIN_W, 4000)),
      height: Math.round(clamp(num(c.bounds?.height, d.bounds.height), MIN_H, 4000))
    },
    history: Array.isArray(c.history) ? c.history.filter((u) => typeof u === 'string').slice(0, 10) : []
  }
  return out
}

function loadConfig() {
  try {
    const raw = fs.readFileSync(CONFIG_PATH, 'utf8')
    cfg = sanitize(JSON.parse(raw))
  } catch (err) {
    if (fs.existsSync(CONFIG_PATH)) {
      // 配置损坏：留一份备份再从默认值重建，宁可回到默认也不能崩
      try { fs.copyFileSync(CONFIG_PATH, CONFIG_PATH + '.broken.bak') } catch (_) {}
      console.warn('[config] 解析失败，已重建默认配置：', err.message)
    }
    cfg = sanitize({})
  }
}

let saveTimer = null
function saveConfig(immediate) {
  clearTimeout(saveTimer)
  const write = () => {
    try {
      const tmp = CONFIG_PATH + '.tmp'
      fs.mkdirSync(path.dirname(CONFIG_PATH), { recursive: true })
      fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2), 'utf8')
      fs.renameSync(tmp, CONFIG_PATH)
    } catch (err) {
      console.error('[config] 保存失败：', err.message)
    }
  }
  if (immediate) write()
  else saveTimer = setTimeout(write, 350)
}

// ---------------------------------------------------------------- 屏幕工具

function pointInRect(p, b, tol = 0) {
  return p.x >= b.x - tol && p.x <= b.x + b.width + tol && p.y >= b.y - tol && p.y <= b.y + b.height + tol
}

/** 保证窗口至少有一部分落在某块屏幕里，防止换显示器后窗口"消失" */
function fitToDisplays(b) {
  const areas = screen.getAllDisplays().map((d) => d.workArea)
  let target = null
  for (const wa of areas) {
    const ix = Math.min(b.x + b.width, wa.x + wa.width) - Math.max(b.x, wa.x)
    const iy = Math.min(b.y + b.height, wa.y + wa.height) - Math.max(b.y, wa.y)
    if (ix >= 100 && iy >= 50) { target = wa; break }
  }
  if (!target) {
    const wa = screen.getPrimaryDisplay().workArea
    const width = Math.min(b.width, Math.round(wa.width * 0.9))
    const height = Math.min(b.height, Math.round(wa.height * 0.9))
    return {
      x: Math.round(wa.x + (wa.width - width) / 2),
      y: Math.round(wa.y + (wa.height - height) / 2),
      width,
      height
    }
  }
  const width = clamp(b.width, MIN_W, target.width)
  const height = clamp(b.height, MIN_H, target.height)
  return {
    x: Math.round(clamp(b.x, target.x - width + 120, target.x + target.width - 120)),
    y: Math.round(clamp(b.y, target.y, target.y + target.height - 50)),
    width: Math.round(width),
    height: Math.round(height)
  }
}

function ratioOf() {
  if (cfg.mode !== 'game') return 0
  const r = cfg.baseW / cfg.baseH
  return r > 0.2 && r < 6 ? r : 0
}

// ---------------------------------------------------------------- 自动隐藏状态机

const ST = { SHOWN: 'shown', PENDING: 'pending', HIDDEN: 'hidden' }

let hideState = ST.SHOWN
let hideDeadline = 0
let hideAt = 0             // 上次隐藏的时刻（隐藏够久后允许"晃鼠标"唤回）
let shownAt = 0            // 上次显示的时刻（最小存活时间用）
let armed = false          // 鼠标是否"进过"窗口；热键唤出时鼠标可能不在窗内，此时不立即隐藏
let wakeArmed = false      // 隐藏后是否已解除"防误唤"（离开过热区，或隐藏够久后晃了鼠标）
let insideState = false    // 滞回判定：当前是否算"鼠标在窗内"，避免边界抖动反复翻转
let zoneEnterAt = 0        // 鼠标进入唤回热区的时刻（配合 revealDwell 抗快速划过）
let mouseRestore = true    // 本次隐藏是否允许鼠标唤回：只有"自动隐藏"才允许
let pointerDown = false
let panelOpen = false
let resizeActive = false
let suspendUntil = 0       // 交互后短暂挂起自动隐藏
let pollTimer = null
let lastCursor = { x: -99999, y: -99999 }
let lastMoveAt = 0

function broadcast(channel, payload) {
  if (win && !win.isDestroyed() && rendererReady) {
    try { win.webContents.send(channel, payload) } catch (_) {}
  }
}

const nowTs = () => Date.now()

const FAKE_CURSOR = process.env.MOYU_FAKE_CURSOR === '1'
let fakeCursor = null

function tick() {
  if (!win || win.isDestroyed()) return
  const now = nowTs()
  const p = FAKE_CURSOR && fakeCursor ? fakeCursor : screen.getCursorScreenPoint()

  // 只把"够明显的移动"算作移动，避免 1px 抖动误判
  if (Math.abs(p.x - lastCursor.x) + Math.abs(p.y - lastCursor.y) >= 3) {
    lastCursor = p
    lastMoveAt = now
  }

  const b = win.getBounds()

  // ---------------- 隐藏态：等鼠标回到它原来的位置
  if (hideState === ST.HIDDEN) {
    // 手动隐藏（点按钮 / 快捷键 / Esc）默认不响应鼠标，否则"藏起来"就没意义了
    if (!mouseRestore) return

    // 热区 = 窗口原矩形向外扩 reenterRadius
    const inZone = pointInRect(p, b, cfg.reenterRadius)

    if (!wakeArmed) {
      // 解除"防误唤"有两条路：
      //   1) 鼠标离开热区 —— 最常见，正常使用就是这条
      //   2) 隐藏超过 600ms 后鼠标仍在热区里动 —— 解决 Alt-Tab 切回来后鼠标停在原地、
      //      怎么晃都唤不回的失灵（以前只有第 1 条路，这个场景会彻底卡死）
      if (!inZone) {
        wakeArmed = true
        zoneEnterAt = 0
      } else if (now - hideAt > 600 && now - lastMoveAt < 400 && pointInRect(p, b, 0)) {
        wakeArmed = true
        zoneEnterAt = now
      } else {
        return
      }
    }

    if (!inZone) {
      zoneEnterAt = 0
      return
    }
    if (!zoneEnterAt) zoneEnterAt = now
    // 停够 revealDwell 才唤回：快速划过不会把窗口"划"出来
    if (now - zoneEnterAt >= cfg.revealDwell) showWindow(false, 'reenter')
    return
  }

  // ---------------- 显示态
  if (!win.isVisible()) {
    hideState = ST.SHOWN
    armed = false
    insideState = false
    return
  }

  // 滞回判定：已经算"在内"时用外扩容差，已经算"在外"时用内缩容差。
  // 鼠标贴着窗口边缘操作、或者手抖越过 1-2px 时，状态不会来回翻转。
  const m = Math.max(0, cfg.edgeMargin)
  insideState = insideState ? pointInRect(p, b, m) : pointInRect(p, b, -m)

  const suppressed = !cfg.autoHide || panelOpen || pointerDown || resizeActive || now < suspendUntil
  if (suppressed) {
    if (hideState === ST.PENDING) hideState = ST.SHOWN
    if (insideState) armed = true
    return
  }

  if (insideState) {
    armed = true
    if (hideState === ST.PENDING) hideState = ST.SHOWN
    return
  }

  if (!armed) return // 鼠标还没进过窗口（例如热键唤出），不启动自动隐藏

  if (hideState === ST.SHOWN) {
    hideState = ST.PENDING
    hideDeadline = now + cfg.hideDelay
    return
  }

  if (hideState === ST.PENDING && now >= hideDeadline) {
    // 最小存活时间：刚显示就被划走时，别立刻消失（否则看着像闪了一下）
    if (now - shownAt < cfg.minVisible) return
    doHide(false)
  }
}

/** 自适应轮询：显示时快一点（快速响应移出），隐藏时省一点（省 CPU/电量） */
function schedulePoll() {
  if (pollTimer) clearTimeout(pollTimer)
  let interval = 60
  if (hideState === ST.HIDDEN) interval = 90
  else if (!win || win.isDestroyed() || !win.isVisible()) interval = 200
  pollTimer = setTimeout(() => {
    try { tick() } catch (err) { console.error('[autohide] tick 异常：', err.message) }
    schedulePoll()
  }, interval)
}

function doHide(manual) {
  if (!win || win.isDestroyed() || !win.isVisible()) return
  // 自动隐藏（鼠标移出）才允许鼠标移回来唤出；手动隐藏默认只能靠快捷键/托盘唤回
  mouseRestore = manual ? !!cfg.manualReenter : true
  hideState = ST.HIDDEN
  hideAt = nowTs()
  armed = false
  wakeArmed = false
  zoneEnterAt = 0
  persistBounds()
  if (cfg.muteOnHide) broadcast('cmd:mute', true)
  win.hide()
  broadcast('cmd:visible', false)
  if (manual) {
    broadcast('toast', cfg.manualReenter
      ? '已隐藏 · 鼠标移回窗口位置或按快捷键唤回'
      : `已隐藏 · 按 ${cfg.hotkey || '快捷键'} 唤回`)
  }
}

function showWindow(activate, reason) {
  if (!win || win.isDestroyed()) return
  hideState = ST.SHOWN
  shownAt = nowTs()
  armed = false
  insideState = false
  wakeArmed = false
  zoneEnterAt = 0
  mouseRestore = true
  if (activate || cfg.stealFocus) win.show()
  else win.showInactive()
  applyAlwaysOnTop()
  win.setOpacity(cfg.opacity)
  broadcast('cmd:visible', true)
  if (reason) broadcast('cmd:shown-reason', reason)
}

function toggleWindow() {
  if (!win || win.isDestroyed()) return
  if (win.isVisible()) doHide(true)
  else showWindow(true, 'hotkey')
}

function panicHide() {
  if (!win || win.isDestroyed()) return
  if (!win.isVisible()) return
  doHide(true)
}

function applyAlwaysOnTop() {
  if (!win || win.isDestroyed()) return
  if (cfg.alwaysOnTop) {
    win.setAlwaysOnTop(true, 'floating')
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
  } else {
    win.setAlwaysOnTop(false)
    win.setVisibleOnAllWorkspaces(false)
  }
}

// ---------------------------------------------------------------- 快捷键

let hotkeyStatus = { main: { ok: true, accel: '' }, panic: { ok: true, accel: '' } }

function registerHotkeys() {
  globalShortcut.unregisterAll()
  hotkeyStatus = { main: { ok: true, accel: cfg.hotkey }, panic: { ok: true, accel: cfg.panicHotkey } }

  if (cfg.hotkey) {
    try {
      hotkeyStatus.main.ok = globalShortcut.register(cfg.hotkey, toggleWindow) !== false
    } catch (e) {
      hotkeyStatus.main.ok = false
    }
  } else {
    hotkeyStatus.main.ok = false
  }

  if (cfg.panicHotkey && cfg.panicHotkey !== cfg.hotkey) {
    try {
      hotkeyStatus.panic.ok = globalShortcut.register(cfg.panicHotkey, panicHide) !== false
    } catch (e) {
      hotkeyStatus.panic.ok = false
    }
  } else {
    hotkeyStatus.panic.ok = false
  }

  broadcast('hotkey-status', hotkeyStatus)
  return hotkeyStatus
}

// ---------------------------------------------------------------- 窗口

function persistBounds() {
  if (!win || win.isDestroyed()) return
  if (!win.isVisible()) return
  const b = win.getBounds()
  cfg.bounds = { x: b.x, y: b.y, width: b.width, height: b.height }
  saveConfig()
}

function buildWindow() {
  const init = { ...cfg.bounds }
  if (!Number.isFinite(init.x) || !Number.isFinite(init.y)) {
    // 首次运行：落在主屏偏右下，别一上来就挡住屏幕正中
    const wa = screen.getPrimaryDisplay().workArea
    init.width = Math.min(init.width, wa.width)
    init.height = Math.min(init.height, wa.height)
    init.x = Math.round(wa.x + (wa.width - init.width) * 0.72)
    init.y = Math.round(wa.y + (wa.height - init.height) * 0.28)
  }
  const startBounds = fitToDisplays(init)

  win = new BrowserWindow({
    ...startBounds,
    minWidth: MIN_W,
    minHeight: MIN_H,
    frame: false,
    show: false,
    resizable: true,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    backgroundColor: cfg.theme === 'light' ? '#f6f7f9' : '#0f1115',
    alwaysOnTop: cfg.alwaysOnTop,
    title: 'Sneak Peek',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      webviewTag: true,
      spellcheck: false,
      backgroundThrottling: false,
      autoplayPolicy: 'no-user-gesture-required'
    }
  })

  win.setOpacity(cfg.opacity)
  applyAlwaysOnTop()
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'))

  win.webContents.on('did-finish-load', () => {
    rendererReady = true
    broadcast('cfg:update', cfg)
    broadcast('hotkey-status', hotkeyStatus)
    if (cfg.startHidden) {
      // 启动即隐身：不 show，直接进入隐藏态，鼠标移回窗口位置或按快捷键唤出
      hideState = ST.HIDDEN
      hideAt = nowTs()
      wakeArmed = false
      broadcast('cmd:visible', false)
    } else {
      showWindow(false, 'start')
      hideState = ST.SHOWN
      armed = false
    }
  })

  // 交互期间挂起自动隐藏，避免拖拽/调整时窗口突然消失
  win.on('move', () => { suspendUntil = nowTs() + 400 })
  win.on('resize', () => { suspendUntil = nowTs() + 400 })
  win.on('moved', persistBounds)
  win.on('resized', persistBounds)

  // 用户用系统边框拖动缩放时，同样强制比例与最小尺寸
  win.on('will-resize', (event, newBounds) => {
    const r = ratioOf()
    let { x, y, width, height } = newBounds
    let changed = false
    if (width < MIN_W) { width = MIN_W; changed = true }
    if (height < MIN_H) { height = MIN_H; changed = true }
    if (r) {
      const fixedH = Math.round(width / r)
      if (Math.abs(fixedH - height) > 1) { height = fixedH; changed = true }
      if (height < MIN_H) { height = MIN_H; width = Math.round(height * r); changed = true }
    }
    if (changed) {
      event.preventDefault()
      win.setBounds({ x, y, width, height })
    }
  })

  // 失焦时把"鼠标已经在窗外"的情况立刻转入待隐藏，比等下一轮询快一拍
  win.on('blur', () => {
    if (!win || win.isDestroyed() || !cfg.autoHide || !armed) return
    if (hideState !== ST.SHOWN) return
    try {
      const p = screen.getCursorScreenPoint()
      if (!pointInRect(p, win.getBounds(), cfg.edgeMargin)) {
        hideState = ST.PENDING
        hideDeadline = nowTs() + cfg.hideDelay
      }
    } catch (_) {}
  })

  win.on('show', () => broadcast('cmd:visible', true))
  win.on('hide', () => broadcast('cmd:visible', false))
  win.on('closed', () => { win = null; rendererReady = false })

  // 主界面自身不允许被导航走
  win.webContents.on('will-navigate', (e) => e.preventDefault())
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isHttp(url)) shell.openExternal(url)
    return { action: 'deny' }
  })

  schedulePoll()
}

// ---------------------------------------------------------------- 首次运行：桌面快捷方式

/** 只在第一次运行时放一个桌面快捷方式，省得每次都翻到目录里双击 */
// ---------------------------------------------------------------- 改名迁移

const SKIP_DIRS = /^(Cache|Code Cache|GPUCache|DawnGraphiteCache|DawnWebGPUCache|GrShaderCache|ShaderCache|Shared Dictionary|Extension State|GPUPersistentCache|blob_storage)$/

/**
 * 老版本叫 moyu-window。改名后配置目录会变，这里把配置和登录状态搬一次，
 * 用户不用重新设一遍（尤其是 B 站这类登录）。
 */
function migrateLegacyData() {
  try {
    const newDir = app.getPath('userData')
    if (fs.existsSync(path.join(newDir, 'config.json'))) return
    const oldDir = path.join(path.dirname(newDir), 'moyu-window')
    if (!fs.existsSync(path.join(oldDir, 'config.json'))) return

    fs.mkdirSync(newDir, { recursive: true })
    for (const item of ['config.json', 'Partitions', 'Local Storage', 'Session Storage', 'Network']) {
      const src = path.join(oldDir, item)
      if (!fs.existsSync(src)) continue
      fs.cpSync(src, path.join(newDir, item), {
        recursive: true,
        filter: (from) => !SKIP_DIRS.test(path.basename(from))
      })
    }
    console.log('[migrate] 已从 moyu-window 迁移配置与登录状态')
  } catch (err) {
    console.warn('[migrate] 迁移失败（不影响启动，会生成默认配置）：', err.message)
  }
}

const SHORTCUT_NAME = 'Sneak Peek.lnk'

/** 桌面快捷方式：不存在才建（改名/移动文件夹后能自动补上） */
function ensureShortcut() {
  if (process.platform !== 'win32') return
  try {
    const exe = path.join(__dirname, 'node_modules', 'electron', 'dist', 'electron.exe')
    if (!fs.existsSync(exe)) return
    const lnk = path.join(app.getPath('desktop'), SHORTCUT_NAME)
    if (fs.existsSync(lnk)) return
    const ok = shell.writeShortcutLink(lnk, 'create', {
      target: exe,
      args: `"${__dirname}"`,
      cwd: __dirname,
      icon: path.join(__dirname, 'assets', 'icon.ico'),
      iconIndex: 0,
      description: 'Sneak Peek - 悬浮迷你窗口'
    })
    if (ok) console.log('[shortcut] 已创建桌面快捷方式：', lnk)
  } catch (err) {
    console.warn('[shortcut] 创建失败：', err.message)
  }
}

// ---------------------------------------------------------------- 托盘（快捷键失效时的兜底入口）

function buildTray() {
  const iconPath = path.join(__dirname, 'assets', 'tray.png')
  let icon = nativeImage.createEmpty()
  try {
    if (fs.existsSync(iconPath)) icon = nativeImage.createFromPath(iconPath)
  } catch (_) {}
  tray = new Tray(icon)
  tray.setToolTip('Sneak Peek')
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: '显示 / 隐藏', click: () => toggleWindow() },
      { label: '居中显示', click: () => resetPosition() },
      { type: 'separator' },
      { label: '退出', click: () => app.quit() }
    ])
  )
  tray.on('click', () => toggleWindow())
}

function resetPosition() {
  if (!win) return
  const wa = screen.getPrimaryDisplay().workArea
  const width = Math.min(cfg.bounds.width, wa.width)
  const height = Math.min(cfg.bounds.height, wa.height)
  const b = {
    x: Math.round(wa.x + (wa.width - width) / 2),
    y: Math.round(wa.y + (wa.height - height) / 2),
    width,
    height
  }
  win.setBounds(b)
  cfg.bounds = b
  saveConfig()
  broadcast('cfg:update', cfg)
  showWindow(true, 'reset')
}

// ---------------------------------------------------------------- 内容安全策略

function setupSession() {
  // 分区名保持 persist:moyu：改名时若一起改，已登录的站点（B站等）会全部掉线
  const ses = session.fromPartition('persist:moyu')
  ses.setUserAgent(
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
  )
  // 小窗不需要摄像头/麦克风/通知等权限，一律拒绝，避免惊动系统弹窗
  ses.setPermissionRequestHandler((wc, permission, callback) => callback(false))
  ses.setPermissionCheckHandler(() => false)
}

function setupWebContentsGuards() {
  app.on('web-contents-created', (_e, contents) => {
    if (contents.getType() !== 'webview') return

    // 缩放：Ctrl +/- 交给我们自己的缩放配置，避免和页面自带缩放打架
    contents.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown' || !input.control) return
      if (input.key === '=' || input.key === '+') { event.preventDefault(); broadcast('cmd:zoom', 1) }
      else if (input.key === '-') { event.preventDefault(); broadcast('cmd:zoom', -1) }
      else if (input.key === '0') { event.preventDefault(); broadcast('cmd:zoom', 0) }
    })

    // 小窗没有"新标签页"：站点想弹新窗口的一律转成当前页打开
    // （B站视频卡片、知乎答案、几乎所有 target="_blank" 的链接都走这条，不接就是"点了没反应"）
    contents.setWindowOpenHandler(({ url }) => {
      if (isHttp(url)) {
        if (url !== contents.getURL()) contents.loadURL(url).catch(() => {})
      } else if (/^(mailto|tel):/i.test(url)) {
        shell.openExternal(url)
      }
      return { action: 'deny' }
    })

    // 只允许 http/https/about，防止页面把窗口导航到 file:// 之类
    contents.on('will-navigate', (event, url) => {
      if (!isHttp(url) && url !== 'about:blank') event.preventDefault()
    })

    // 主框架跳转（含站内点链接、前进后退）都会触发：按站点恢复显示模式
    contents.on('did-navigate', (_e, url) => applyProfileForUrl(url))
  })
}

// ---------------------------------------------------------------- IPC

// ---------------------------------------------------------------- 站点显示规则

let currentHost = ''        // 当前加载页面的站点（去掉 www）
let applyingProfile = false // 正在套用规则时不要反过来"学习"成用户手动修改

function findProfileKey(host) {
  if (!host) return ''
  const profiles = cfg.profiles || {}
  if (profiles[host]) return host
  let best = ''
  for (const k of Object.keys(profiles)) {
    if (host === k || host.endsWith('.' + k)) {
      if (k.length > best.length) best = k
    }
  }
  return best
}

/**
 * 按目标比例调整窗口：保持"面积"和中心点不变，等于把窗口原地转个方向。
 * 比单纯保持高度好——长屏切竖屏不会缩成又窄又小的一条，来回切换也能精确还原。
 */
function resizeForRatio(r) {
  if (!win || win.isDestroyed() || !r) return
  const b = win.getBounds()
  const wa = screen.getDisplayMatching(b).workArea
  const area = Math.max(MIN_W * MIN_H, b.width * b.height)

  let height = Math.sqrt(area / r)
  let width = height * r

  // 撞到屏幕/最小尺寸时，两一边一定要一起改，否则比例会被顶坏
  if (width > wa.width) { width = wa.width; height = width / r }
  if (height > wa.height) { height = wa.height; width = height * r }
  if (width < MIN_W) { width = MIN_W; height = width / r }
  if (height < MIN_H) { height = MIN_H; width = height * r }
  if (width > wa.width) { width = wa.width; height = width / r }
  if (height > wa.height) { height = wa.height; width = height * r }

  width = Math.max(MIN_W, Math.round(width))
  height = Math.max(MIN_H, Math.round(height))
  const cx = b.x + b.width / 2
  const cy = b.y + b.height / 2
  win.setBounds(fitToDisplays({
    x: Math.round(cx - width / 2),
    y: Math.round(cy - height / 2),
    width,
    height
  }))
}

/** 套用一条规则；标记 applyingProfile 避免被当成"手动覆盖"再写回一遍 */
function applyRule(rule) {
  if (!rule || !win) return
  applyingProfile = true
  try {
    applyPatch({ mode: rule.mode, baseW: rule.baseW, baseH: rule.baseH, autoFit: rule.autoFit })
  } finally {
    applyingProfile = false
  }
  // 设置没变但窗口形状和规则对不上（手动拖歪过/被屏幕边界裁过），这里顺手扶正
  const r = rule.mode === 'game' ? rule.baseW / rule.baseH : 0
  if (r) {
    const b = win.getBounds()
    if (Math.abs(b.width / b.height - r) > 0.02) resizeForRatio(r)
  }
  suspendUntil = nowTs() + 400 // 刚自动改了尺寸，别立刻因为鼠标位置触发隐藏
}

/** 页面跳转后调用：记住当前站点，并按规则恢复显示模式 */
function applyProfileForUrl(url) {
  const host = hostKeyFromUrl(url)
  if (!host) return
  currentHost = host
  const key = findProfileKey(host)
  const rule = key ? cfg.profiles[key] : null
  broadcast('profile:current', { host, key: key || '', rule: rule || null })
  if (!rule || !cfg.profilesEnabled) return
  // 已经是这条规则对应的状态、且窗口形状也对，就别动窗口，避免每次跳转都抖一下
  const sameSettings = cfg.mode === rule.mode && cfg.baseW === rule.baseW &&
    cfg.baseH === rule.baseH && cfg.autoFit === rule.autoFit
  const r = rule.mode === 'game' ? rule.baseW / rule.baseH : 0
  const b = win ? win.getBounds() : null
  const ratioOff = !!(r && b && Math.abs(b.width / b.height - r) > 0.02)
  if (sameSettings && !ratioOff) return
  applyRule(rule)
}

function applyPatch(patch) {
  if (!patch || typeof patch !== 'object') return cfg
  const next = { ...cfg, ...patch }
  if (patch.bounds) next.bounds = { ...cfg.bounds, ...patch.bounds }

  const before = { mode: cfg.mode, baseW: cfg.baseW, baseH: cfg.baseH }
  const displayTouched = 'mode' in patch || 'baseW' in patch || 'baseH' in patch || 'autoFit' in patch
  cfg = sanitize(next)
  const displayChanged = displayTouched &&
    (cfg.mode !== before.mode || cfg.baseW !== before.baseW || cfg.baseH !== before.baseH)

  // 用户手动改了显示模式 / 画布尺寸 -> 写回当前站点的规则（"覆盖后更新记忆"）
  if (displayChanged && !applyingProfile && cfg.profilesEnabled && currentHost) {
    const key = findProfileKey(currentHost) || currentHost
    cfg.profiles[key] = { mode: cfg.mode, baseW: cfg.baseW, baseH: cfg.baseH, autoFit: cfg.autoFit }
    broadcast('profile:current', { host: currentHost, key, rule: cfg.profiles[key] })
  }

  // 比例变了就按新比例把窗口调好，否则画面会被拉扁
  if (displayChanged && win) {
    const r = ratioOf()
    if (r) resizeForRatio(r)
  }
  if ('opacity' in patch && win) win.setOpacity(cfg.opacity)
  if ('alwaysOnTop' in patch) applyAlwaysOnTop()
  if ('theme' in patch && win) {
    win.setBackgroundColor(cfg.theme === 'light' ? '#f6f7f9' : '#0f1115')
  }
  if ('hotkey' in patch || 'panicHotkey' in patch) registerHotkeys()
  if ('url' in patch && cfg.url && !cfg.history.includes(cfg.url)) {
    cfg.history = [cfg.url, ...cfg.history].slice(0, 10)
  }
  saveConfig()
  broadcast('cfg:update', cfg) // 任何来源的配置变更都回灌界面，保证控件与真实状态一致
  return cfg
}

function setupIpc() {
  ipcMain.handle('app:init', () => ({
    config: cfg,
    hotkeyStatus,
    visible: win ? win.isVisible() : true,
    version: app.getVersion(),
    screen: screen.getPrimaryDisplay().workAreaSize
  }))

  ipcMain.handle('cfg:set', (_e, patch) => applyPatch(patch))

  ipcMain.handle('cfg:reset', () => {
    cfg = sanitize({ ...DEFAULTS, bounds: cfg.bounds })
    if (win) {
      win.setOpacity(cfg.opacity)
      applyAlwaysOnTop()
      win.setBackgroundColor(cfg.theme === 'light' ? '#f6f7f9' : '#0f1115')
      win.setBounds(fitToDisplays({ ...win.getBounds(), width: DEFAULTS.bounds.width, height: DEFAULTS.bounds.height }))
    }
    registerHotkeys()
    saveConfig(true)
    return cfg
  })

  ipcMain.handle('win:get-bounds', () => (win ? win.getBounds() : null))
  ipcMain.handle('win:hide', () => { doHide(true); return true })
  ipcMain.handle('win:show', () => { showWindow(true, 'ipc'); return true })
  ipcMain.handle('win:reset-pos', () => { resetPosition(); return cfg.bounds })
  ipcMain.handle('win:quit', () => app.quit())

  ipcMain.handle('ui:panel', (_e, open) => {
    panelOpen = !!open
    if (open) hideState = ST.SHOWN
    return true
  })
  ipcMain.on('ui:pointer', (_e, down) => {
    pointerDown = !!down
    if (down) suspendUntil = nowTs() + 300
  })

  // 自定义拖拽缩放：以按下时的窗口位置为基准 + 累计位移，避免逐帧累加导致漂移
  let resizeBase = null
  ipcMain.on('win:resize-start', () => {
    if (!win) return
    resizeBase = win.getBounds()
    resizeActive = true
  })
  ipcMain.on('win:resize-move', (_e, dx, dy, dir) => {
    if (!win || !resizeBase) return
    const nb = computeResize(resizeBase, dx, dy, dir)
    win.setBounds(fitToDisplays(nb))
  })
  ipcMain.on('win:resize-end', () => {
    resizeActive = false
    resizeBase = null
    persistBounds()
  })

  ipcMain.handle('profile:set', (_e, host, rule) => {
    const key = normalizeHostKey(host)
    if (!key) return { ok: false, reason: '域名格式不对，例如 bilibili.com', cfg }
    if (!cfg.profiles) cfg.profiles = {}
    cfg.profiles[key] = sanitizeRule(rule)
    saveConfig()
    broadcast('cfg:update', cfg)
    // 改的正好是当前站点，立刻生效
    if (key === findProfileKey(currentHost)) {
      broadcast('profile:current', { host: currentHost, key, rule: cfg.profiles[key] })
      applyRule(cfg.profiles[key])
    }
    return { ok: true, cfg }
  })

  ipcMain.handle('profile:delete', (_e, host) => {
    const key = normalizeHostKey(host)
    if (key && cfg.profiles && cfg.profiles[key]) {
      delete cfg.profiles[key]
      saveConfig()
      broadcast('cfg:update', cfg)
      const nowKey = findProfileKey(currentHost)
      broadcast('profile:current', { host: currentHost, key: nowKey, rule: nowKey ? cfg.profiles[nowKey] : null })
    }
    return { ok: true, cfg }
  })

  if (FAKE_CURSOR) {
    ipcMain.on('test:cursor', (_e, x, y) => { fakeCursor = { x, y }; tick() })
    ipcMain.handle('test:state', () => ({
      state: hideState,
      visible: win && !win.isDestroyed() ? win.isVisible() : false,
      armed, wake: wakeArmed, inside: insideState,
      zoom: cfg.contentFit
    }))
  }

  ipcMain.handle('shell:open', (_e, url) => {
    if (isHttp(url)) shell.openExternal(url)
  })
}

function computeResize(base, dx, dy, dir) {
  const r = ratioOf()
  let { x, y, width, height } = base
  const right = base.x + base.width
  const bottom = base.y + base.height
  const horiz = dir.includes('e') || dir.includes('w')
  const vert = dir.includes('n') || dir.includes('s')

  if (dir.includes('e')) width = Math.max(MIN_W, base.width + dx)
  if (dir.includes('w')) { width = Math.max(MIN_W, base.width - dx); x = right - width }
  if (dir.includes('s')) height = Math.max(MIN_H, base.height + dy)
  if (dir.includes('n')) { height = Math.max(MIN_H, base.height - dy); y = bottom - height }

  if (r) {
    let w = width
    let h = height
    if (horiz && !vert) h = w / r
    else if (vert && !horiz) w = h * r
    else {
      const dw = Math.abs(w - base.width) / base.width
      const dh = Math.abs(h - base.height) / base.height
      if (dw >= dh) h = w / r
      else w = h * r
    }
    if (w < MIN_W) { w = MIN_W; h = w / r }
    if (h < MIN_H) { h = MIN_H; w = h * r }
    width = w
    height = h
    if (dir.includes('w')) x = right - width
    if (dir.includes('n')) y = bottom - height
  }
  return { x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) }
}

// ---------------------------------------------------------------- 生命周期

const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
} else {
  app.on('second-instance', () => showWindow(true, 'second'))

  app.whenReady().then(() => {
    migrateLegacyData()
    loadConfig()
    setupSession()
    setupWebContentsGuards()
    setupIpc()
    buildWindow()
    buildTray()
    ensureShortcut()
    registerHotkeys()

    screen.on('display-metrics-changed', () => {
      if (!win) return
      win.setBounds(fitToDisplays(win.getBounds()))
    })
    screen.on('display-removed', () => {
      if (!win) return
      win.setBounds(fitToDisplays(win.getBounds()))
    })

    app.on('activate', () => showWindow(true, 'activate'))

    // 探针模式：把自动隐藏状态机的轨迹打到 stdout，用于真实光标联调（正常运行不触发）
    if (process.env.MOYU_PROBE === '1') {
      const t0 = Date.now()
      const probe = setInterval(() => {
        if (!win || win.isDestroyed()) return
        const p = screen.getCursorScreenPoint()
        const b = win.getBounds()
        console.log(
          `[probe] t=${Date.now() - t0} cur=${p.x},${p.y} ` +
          `bounds=${b.x},${b.y},${b.width},${b.height} ` +
          `state=${hideState} visible=${win.isVisible()} armed=${armed} wake=${wakeArmed} mRestore=${mouseRestore}`
        )
      }, 150)
      if (process.env.MOYU_PROBE_JS) {
        setTimeout(async () => {
          try {
            console.log('[probe] js:', await win.webContents.executeJavaScript(process.env.MOYU_PROBE_JS))
          } catch (err) {
            console.error('[probe] js failed:', err.message)
          }
        }, Number(process.env.MOYU_PROBE_JS_AT || 5000))
      }
      setTimeout(() => { clearInterval(probe); app.exit(0) }, Number(process.env.MOYU_PROBE_MS || 20000))
    }

    // 自检模式：截图 + 收集渲染进程报错后退出（开发排查用，正常运行不会触发）
    if (process.env.MOYU_SMOKE === '1') {
      win.webContents.on('console-message', (_e, level, message, line, source) => {
        console.log(`[renderer:${level}] ${message} (${source}:${line})`)
      })
      win.webContents.on('render-process-gone', (_e, d) => console.error('[smoke] renderer gone', d))
      setTimeout(async () => {
        try {
          let smokeScript = process.env.MOYU_SMOKE_JS || ''
          if (process.env.MOYU_SMOKE_JS_FILE) {
            smokeScript = fs.readFileSync(process.env.MOYU_SMOKE_JS_FILE, 'utf8')
          }
          if (smokeScript) {
            const before = JSON.stringify(win.getBounds())
            const r = await win.webContents.executeJavaScript(smokeScript)
            await new Promise((res) => setTimeout(res, 500))
            console.log('[smoke] js:', JSON.stringify(r), 'bounds', before, '->', JSON.stringify(win.getBounds()))
          }
          const info = await win.webContents.executeJavaScript(`(() => {
            const sp = document.getElementById('startpage')
            const v = document.getElementById('view')
            const p = document.getElementById('panel')
            const r = (el) => { const b = el.getBoundingClientRect(); return [Math.round(b.width), Math.round(b.height)] }
            return JSON.stringify({
              spHidden: sp ? sp.classList.contains('hidden') : 'no-el',
              spSize: sp ? r(sp) : null,
              viewActive: v ? v.className : null,
              panelHidden: p ? p.classList.contains('hidden') : null,
              bodyClass: document.body.className,
              cfgLoaded: !!window.__cfg
            })
          })()`)
          console.log('[smoke] dom:', info)
        } catch (err) {
          console.error('[smoke] probe failed:', err.message)
        }
        try {
          const img = await win.webContents.capturePage()
          const out = process.env.MOYU_SMOKE_OUT || path.join(__dirname, 'tools', 'smoke.png')
          fs.writeFileSync(out, img.toPNG())
          console.log('[smoke] captured', out)
          // 第二张：打开设置面板，检查浮层是否压在网页之上
          await win.webContents.executeJavaScript("document.getElementById('btn-settings').click()")
          await new Promise((r) => setTimeout(r, 600))
          const img2 = await win.webContents.capturePage()
          fs.writeFileSync(out.replace('.png', '-panel.png'), img2.toPNG())
          console.log('[smoke] captured panel')

          if (process.env.MOYU_SMOKE_URL) {
            await win.webContents.executeJavaScript(
              `document.getElementById('panel-close').click();
               document.getElementById('sp-url').value = ${JSON.stringify(process.env.MOYU_SMOKE_URL)};
               document.getElementById('sp-go').click();`
            )
            await new Promise((r) => setTimeout(r, Number(process.env.MOYU_SMOKE_WAIT || 7000)))
            const img3 = await win.webContents.capturePage()
            fs.writeFileSync(out.replace('.png', '-page.png'), img3.toPNG())
            const st = await win.webContents.executeJavaScript(
              `JSON.stringify({ title: document.getElementById('page-title').textContent,
                 err: !document.getElementById('error').classList.contains('hidden'),
                 loading: !document.getElementById('loading').classList.contains('hidden') })`
            )
            console.log('[smoke] page state:', st)
            console.log('[smoke] captured page')
          }
        } catch (err) {
          console.error('[smoke] capture failed:', err.message)
        }
        app.exit(0)
      }, Number(process.env.MOYU_SMOKE_DELAY || 3000))
    }
  })

  app.on('window-all-closed', () => {
    app.quit()
  })

  app.on('before-quit', () => {
    if (pollTimer) clearTimeout(pollTimer)
    persistBounds()
    saveConfig(true)
    globalShortcut.unregisterAll()
  })

  app.on('will-quit', () => globalShortcut.unregisterAll())
}
