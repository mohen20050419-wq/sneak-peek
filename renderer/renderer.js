'use strict'

/**
 * Sneak Peek —— 渲染进程
 * 负责：内容加载与兜底、缩放适配、设置面板双向绑定、拖拽缩放、快捷键录入
 */

const api = window.sneakPeek
const $ = (id) => document.getElementById(id)

const view = $('view')
const stage = $('stage')
const startpage = $('startpage')
const panel = $('panel')
const loadingEl = $('loading')
const errorEl = $('error')
const toastEl = $('toast')

let cfg = null
let viewReady = false
let pendingUrl = ''
let currentUrl = ''
let loadTimer = null
let loadStartAt = 0
let muted = false
let panelOpen = false
let isError = false
let loadFailed = false
let currentHost = ''
let lastRulesKey = null

const PRESETS = [
  { name: '哔哩哔哩', url: 'https://www.bilibili.com' },
  { name: '知乎', url: 'https://www.zhihu.com' },
  { name: '微博', url: 'https://weibo.com' },
  { name: '斗鱼', url: 'https://www.douyu.com' },
  { name: 'Hacker News', url: 'https://news.ycombinator.com' },
  { name: 'YouTube', url: 'https://www.youtube.com' }
]

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v))

// ------------------------------------------------------------ 工具

function toast(msg, ms = 2200) {
  toastEl.textContent = msg
  toastEl.classList.remove('hidden')
  clearTimeout(toast._t)
  toast._t = setTimeout(() => toastEl.classList.add('hidden'), ms)
}

function normalizeUrl(raw) {
  let s = String(raw || '').trim()
  if (!s) return ''
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) return s
  if (/^localhost(:\d+)?(\/|$)/i.test(s)) return 'http://' + s
  if (/^\d{1,3}(\.\d{1,3}){3}(:\d+)?(\/|$)/.test(s)) return 'http://' + s
  if (!/\s/.test(s) && /^[\w-]+(\.[\w-]+)+/.test(s)) return 'https://' + s
  // 不是网址，当搜索词处理
  return 'https://www.baidu.com/s?wd=' + encodeURIComponent(s)
}

function hostOf(url) {
  try { return new URL(url).hostname.replace(/^www\./, '') } catch { return url }
}

function setDot(state) {
  const dot = $('state-dot')
  dot.className = 'dot' + (state ? ' ' + state : '')
}

function showLoading(show) {
  loadingEl.classList.toggle('hidden', !show)
  setDot(show ? 'busy' : '')
}

function showError(title, desc, detail) {
  isError = true
  $('err-title').textContent = title
  $('err-desc').textContent = desc
  $('err-url').textContent = detail || currentUrl || ''
  setDot('err')
  updateLayout()
}

function clearError() {
  isError = false
  setDot('')
  updateLayout()
}

/** 起始页 / 网页 / 错误页三态切换的唯一出口，避免各处零散改 class 打架 */
function updateLayout() {
  const hasPage = !!currentUrl
  startpage.classList.toggle('hidden', hasPage || isError)
  errorEl.classList.toggle('hidden', !isError)
  view.classList.toggle('active', hasPage && !isError)
}

// ------------------------------------------------------------ 内容

function navigate(input, opts = {}) {
  const url = normalizeUrl(input)
  if (!url) {
    showStart()
    return
  }
  clearError()
  loadFailed = false
  currentUrl = url
  $('page-title').textContent = hostOf(url)
  updateLayout()
  showLoading(true)
  loadStartAt = Date.now()

  clearTimeout(loadTimer)
  loadTimer = setTimeout(() => {
    if (!loadingEl.classList.contains('hidden')) {
      showLoading(false)
      showError('加载有点慢', '超过 40 秒还没有加载完成，可能是网络太慢或网站拒绝了访问。', url)
    }
  }, 40000)

  if (opts.remember !== false) {
    api.setConfig({ url })
    addHistory(url)
  }

  if (viewReady) {
    // loadURL 的 reject 与 did-fail-load 是同一件事，交给事件统一处理，避免详情文案被内部错误信息覆盖
    view.loadURL(url).catch(() => {})
  } else {
    pendingUrl = url
  }
}

function showStart() {
  showLoading(false)
  currentUrl = ''
  isError = false
  setDot('')
  updateLayout()
  $('page-title').textContent = 'Sneak Peek'
  if (cfg && cfg.url) api.setConfig({ url: '' })
}

function addHistory(url) {
  if (!cfg) return
  const list = [url, ...(cfg.history || []).filter((u) => u !== url)].slice(0, 8)
  cfg.history = list
  renderHistory()
}

function renderHistory() {
  const box = $('history')
  box.innerHTML = ''
  const list = (cfg && cfg.history) || []
  for (const u of list) {
    const b = document.createElement('button')
    b.className = 'chip'
    b.textContent = hostOf(u)
    b.title = u
    b.addEventListener('click', () => navigate(u))
    box.appendChild(b)
  }
}

// ------------------------------------------------------------ 站点显示规则

function findRuleKey(host) {
  const profiles = (cfg && cfg.profiles) || {}
  if (!host) return ''
  if (profiles[host]) return host
  let best = ''
  for (const k of Object.keys(profiles)) {
    if (host === k || host.endsWith('.' + k)) {
      if (k.length > best.length) best = k
    }
  }
  return best
}

function ratioLabel(w, h) {
  const r = w / h
  const near = (x) => Math.abs(r - x) < 0.02
  if (near(16 / 9)) return '长屏 16:9'
  if (near(16 / 10)) return '长屏 16:10'
  if (near(21 / 9)) return '长屏 21:9'
  if (near(4 / 3)) return '长屏 4:3'
  if (near(9 / 16)) return '竖屏 9:16'
  if (near(3 / 4)) return '竖屏 3:4'
  if (near(1)) return '方形 1:1'
  return (w > h ? '长屏 ' : w < h ? '竖屏 ' : '方形 ') + w + '×' + h
}

function describeRule(rule) {
  if (!rule || rule.mode === 'web') return '网页铺满'
  return ratioLabel(rule.baseW, rule.baseH)
}

function rulePresetOf(rule) {
  if (!rule || rule.mode === 'web') return 'web'
  if (rule.baseW === 1280 && rule.baseH === 720) return 'wide'
  if (rule.baseW === 720 && rule.baseH === 1280) return 'portrait'
  return 'custom'
}

function ruleFromPreset(v) {
  if (v === 'web') return { mode: 'web', baseW: 1280, baseH: 720, autoFit: true }
  if (v === 'portrait') return { mode: 'game', baseW: 720, baseH: 1280, autoFit: true }
  return { mode: 'game', baseW: 1280, baseH: 720, autoFit: true }
}

function updateCurrentRule() {
  if (!cfg) return
  const el = $('current-rule')
  if (!currentHost) {
    el.textContent = '当前站点：还没有打开网页'
    return
  }
  const key = findRuleKey(currentHost)
  el.textContent = key
    ? `当前站点：${currentHost} → 正在用「${describeRule(cfg.profiles[key])}」`
    : `当前站点：${currentHost} → 暂无规则，改一次显示模式就记住了`
}

function renderRules(force) {
  if (!cfg) return
  const box = $('rules')
  const entries = Object.entries(cfg.profiles || {})
  const sig = JSON.stringify(entries)
  if (!force && sig === lastRulesKey) return
  lastRulesKey = sig
  box.innerHTML = ''

  if (!entries.length) {
    const tip = document.createElement('p')
    tip.className = 'hint'
    tip.textContent = '还没有规则。在某个站点上改一次显示模式，这里就会出现一条。'
    box.appendChild(tip)
    return
  }

  for (const [host, rule] of entries) {
    const row = document.createElement('div')
    row.className = 'rule'

    const name = document.createElement('span')
    name.className = 'rule-host'
    name.textContent = host
    name.title = `${host} · ${describeRule(rule)}`

    const sel = document.createElement('select')
    const preset = rulePresetOf(rule)
    const opts = [['wide', '长屏 16:9'], ['portrait', '竖屏 9:16'], ['web', '网页铺满']]
    if (preset === 'custom') opts.push(['custom', describeRule(rule)])
    for (const [v, label] of opts) {
      const o = document.createElement('option')
      o.value = v
      o.textContent = label
      if (v === preset) o.selected = true
      sel.appendChild(o)
    }
    sel.addEventListener('change', async () => {
      if (sel.value === 'custom') return
      const res = await api.setProfile(host, ruleFromPreset(sel.value))
      if (!res || !res.ok) toast((res && res.reason) || '保存失败')
    })

    const del = document.createElement('button')
    del.className = 'ib del'
    del.title = '删除这条规则'
    del.textContent = '×'
    del.addEventListener('click', async () => {
      await api.deleteProfile(host)
      toast(`已删除 ${host} 的规则`, 1500)
    })

    row.append(name, sel, del)
    box.appendChild(row)
  }
}

// ------------------------------------------------------------ 缩放 / 画布适配

function effectiveZoom() {
  if (cfg && cfg.mode === 'game' && cfg.autoFit) {
    const w = stage.clientWidth || cfg.baseW
    return clamp(w / cfg.baseW, 0.3, 3)
  }
  return cfg ? cfg.zoom : 1
}

function applyZoom() {
  if (!cfg) return
  const z = effectiveZoom()
  if (viewReady && Math.abs(z - lastAppliedZoom) > 0.002) {
    lastAppliedZoom = z
    try { view.setZoomFactor(z) } catch (_) {}
  }
  const fixed = cfg.mode === 'game' && cfg.autoFit
  $('zoom-val').textContent = Math.round(z * 100) + '%'
  $('zoom-hint').textContent = fixed
    ? `固定画布模式下按窗口宽度自动适配（基准 ${cfg.baseW}×${cfg.baseH}）`
    : '调整网页内容的显示比例，不影响窗口大小。'
  $('zoom').disabled = fixed
}

let zoomRaf = 0
let lastAppliedZoom = -1

function applyZoomForce() {
  lastAppliedZoom = -1
  applyZoom()
}
function scheduleZoom() {
  cancelAnimationFrame(zoomRaf)
  zoomRaf = requestAnimationFrame(applyZoom)
}

// ------------------------------------------------------------ webview 事件

function bindView() {
  view.addEventListener('dom-ready', () => {
    viewReady = true
    if (pendingUrl) {
      const u = pendingUrl
      pendingUrl = ''
      view.loadURL(u).catch(() => {})
    }
    applyZoomForce()
    try { view.setAudioMuted(muted) } catch (_) {}
  })

  view.addEventListener('did-start-loading', () => {
    if (!currentUrl || isError) return
    showLoading(true)
  })

  view.addEventListener('did-stop-loading', () => {
    clearTimeout(loadTimer)
    showLoading(false)
    updateLayout()
    updateNavButtons()
  })

  view.addEventListener('did-finish-load', () => {
    clearTimeout(loadTimer)
    showLoading(false)
    // 加载失败的页面也会触发 finish（Chromium 会给一张空白错误页），此时必须保留我们自己的错误卡片
    if (loadFailed) return
    const u = view.getURL()
    if (u && /^https?:/i.test(u)) {
      currentUrl = u
      // 站内点进来的页面（比如 B 站视频）标题要显示真实标题，拿不到才退回域名
      let t = ''
      try { t = (view.getTitle() || '').trim() } catch (_) {}
      $('page-title').textContent = t ? (t.length > 42 ? t.slice(0, 42) + '…' : t) : hostOf(u)
      clearError()
    }
    updateLayout()
    applyZoomForce()
  })

  view.addEventListener('did-fail-load', (e) => {
    if (!e.isMainFrame) return
    if (e.errorCode === -3) return // 主动中断，不算错误
    clearTimeout(loadTimer)
    showLoading(false)
    loadFailed = true
    const map = {
      '-105': ['域名解析失败', '这个网址找不到对应的服务器，检查一下拼写。'],
      '-106': ['设备没有联网', '检查网络连接后再试一次。'],
      '-118': ['连接超时', '服务器响应太慢，稍后重试。'],
      '-102': ['服务器拒绝连接', '对方服务器没有响应这个请求。'],
      '-202': ['证书有问题', '网站证书校验没通过，为安全起见已阻止加载。'],
      '-501': ['不安全的连接', '网站使用了不安全的加密方式。'],
      '-20': ['被网站拦截', '对方可能禁止了内嵌浏览，换用系统浏览器试试。']
    }
    const hit = map[String(e.errorCode)]
    showError(
      hit ? hit[0] : '页面没能打开',
      hit ? hit[1] : `加载失败（错误码 ${e.errorCode}）。可能是网络问题，或该网站不允许被嵌入。`,
      e.validatedURL || currentUrl
    )
  })

  view.addEventListener('page-title-updated', (e) => {
    const t = (e.title || '').trim()
    if (t && !isError) $('page-title').textContent = t.length > 42 ? t.slice(0, 42) + '…' : t
  })

  view.addEventListener('did-navigate', () => updateNavButtons())
  view.addEventListener('did-navigate-in-page', () => updateNavButtons())

  const crashed = () => {
    showLoading(false)
    showError('页面崩溃了', '这个页面消耗了太多资源被系统回收，重新加载一般就能恢复。', currentUrl)
  }
  view.addEventListener('render-process-gone', crashed)
  view.addEventListener('crashed', crashed)

  stage.addEventListener('click', (e) => {
    // 页面里点出来的链接若被拦截，聚焦到窗口，避免"点了没反应"
    if (e.target === stage) view.focus()
  })
}

function updateNavButtons() {
  try {
    $('btn-back').disabled = !view.canGoBack()
    $('btn-forward').disabled = !view.canGoForward()
  } catch (_) {}
}

// ------------------------------------------------------------ 设置面板

function bindUI() {
  // 顶栏
  $('btn-back').addEventListener('click', () => { try { if (view.canGoBack()) view.goBack() } catch (_) {} })
  $('btn-forward').addEventListener('click', () => { try { if (view.canGoForward()) view.goForward() } catch (_) {} })
  $('btn-reload').addEventListener('click', () => {
    if (!currentUrl) { navigate($('sp-url').value || (cfg && cfg.url)); return }
    clearError()
    loadFailed = false
    showLoading(true)
    try { view.reload() } catch (_) {}
  })
  $('btn-mute').addEventListener('click', () => {
    muted = !muted
    try { view.setAudioMuted(muted) } catch (_) {}
    $('btn-mute').classList.toggle('muted', muted)
    toast(muted ? '已静音' : '已取消静音', 1200)
  })
  $('btn-pin').addEventListener('click', () => api.setConfig({ alwaysOnTop: !cfg.alwaysOnTop }))
  $('btn-hide').addEventListener('click', () => api.hide())
  $('btn-quit').addEventListener('click', () => api.quit())
  $('btn-settings').addEventListener('click', () => togglePanel())
  $('panel-close').addEventListener('click', () => togglePanel(false))

  // 起始页
  $('sp-go').addEventListener('click', () => navigate($('sp-url').value))
  $('sp-url').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') navigate($('sp-url').value)
  })
  const presetBox = $('sp-presets')
  for (const p of PRESETS) {
    const b = document.createElement('button')
    b.className = 'chip'
    b.textContent = p.name
    b.addEventListener('click', () => navigate(p.url))
    presetBox.appendChild(b)
  }
  $('sp-keys').innerHTML = '快捷键 <kbd id="k-main">Ctrl+Alt+M</kbd> 显示/隐藏 · <kbd>Esc</kbd> 隐藏 · <kbd>F5</kbd> 刷新'

  // 错误卡片
  $('err-retry').addEventListener('click', () => {
    if (currentUrl) navigate(currentUrl, { remember: false })
  })
  $('err-external').addEventListener('click', () => {
    if (currentUrl) api.openExternal(currentUrl)
  })
  $('err-settings').addEventListener('click', () => {
    togglePanel(true)
    setTimeout(() => $('url-input').focus(), 220)
  })

  // 内容
  $('url-go').addEventListener('click', () => navigate($('url-input').value))
  $('url-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') navigate($('url-input').value)
  })

  $('seg-mode').addEventListener('click', (e) => {
    const v = e.target.dataset && e.target.dataset.v
    if (!v) return
    api.setConfig({ mode: v })
  })
  $('seg-theme').addEventListener('click', (e) => {
    const v = e.target.dataset && e.target.dataset.v
    if (!v) return
    api.setConfig({ theme: v })
  })

  $('base-w').addEventListener('change', () => {
    api.setConfig({ baseW: clamp(parseInt($('base-w').value, 10) || 1280, 320, 3840) })
  })
  $('base-h').addEventListener('change', () => {
    api.setConfig({ baseH: clamp(parseInt($('base-h').value, 10) || 720, 200, 2160) })
  })

  bindRange('zoom', (v) => ({ zoom: v / 100 }), (v) => Math.round(v * 100) + '%')
  bindRange('opacity', (v) => ({ opacity: v / 100 }), (v) => Math.round(v * 100) + '%')
  bindRange('hide-delay', (v) => ({ hideDelay: v }), (v) => v + 'ms')
  bindRange('reenter-radius', (v) => ({ reenterRadius: v }), (v) => v + 'px')

  bindCheck('always-on-top', 'alwaysOnTop')
  bindCheck('hide-toolbar', 'hideToolbar')
  bindCheck('mute-on-hide', 'muteOnHide')
  bindCheck('steal-focus', 'stealFocus')
  bindCheck('profiles-enabled', 'profilesEnabled')
  bindCheck('auto-hide', 'autoHide')
  bindCheck('manual-reenter', 'manualReenter')
  bindCheck('start-hidden', 'startHidden')

  $('btn-reset-pos').addEventListener('click', async () => {
    await api.resetPos()
    toast('窗口已居中')
  })
  $('btn-reset-cfg').addEventListener('click', async () => {
    const next = await api.resetConfig()
    applyConfig(next)
    toast('已恢复默认设置')
  })

  // 站点规则：手动添加
  $('rule-add').addEventListener('click', async () => {
    const host = $('rule-host').value.trim()
    if (!host) { toast('先填一个域名，例如 bilibili.com'); return }
    const res = await api.setProfile(host, ruleFromPreset($('rule-mode').value))
    if (!res || !res.ok) { toast((res && res.reason) || '保存失败'); return }
    $('rule-host').value = ''
    toast('已添加规则', 1500)
  })
  $('rule-host').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') $('rule-add').click()
  })

  // 快捷键录入
  bindRecorder($('rec-main'), 'hotkey')
  bindRecorder($('rec-panic'), 'panicHotkey')

  // 缩放手柄
  bindGrips()

  // 指针状态：按住鼠标时不自动隐藏
  document.addEventListener('pointerdown', () => api.pointerDown(true), true)
  document.addEventListener('pointerup', () => api.pointerDown(false), true)
  window.addEventListener('blur', () => api.pointerDown(false))

  // 窗口尺寸变化 -> 重新适配缩放
  window.addEventListener('resize', scheduleZoom)

  // 本地快捷键
  document.addEventListener('keydown', (e) => {
    if (recordingBtn) return
    const tag = (e.target && e.target.tagName) || ''
    const typing = tag === 'INPUT' || tag === 'TEXTAREA'
    if (e.key === 'Escape') {
      if (panelOpen) { togglePanel(false); return }
      if (typing) { e.target.blur(); return }
      api.hide()
      return
    }
    if (typing) return
    if (e.key === 'F5') { e.preventDefault(); $('btn-reload').click() }
    if (e.altKey && e.key === 'ArrowLeft') { e.preventDefault(); $('btn-back').click() }
    if (e.altKey && e.key === 'ArrowRight') { e.preventDefault(); $('btn-forward').click() }
    if (e.ctrlKey && (e.key === '=' || e.key === '+')) { e.preventDefault(); bumpZoom(1) }
    if (e.ctrlKey && e.key === '-') { e.preventDefault(); bumpZoom(-1) }
    if (e.ctrlKey && e.key === '0') { e.preventDefault(); bumpZoom(0) }
  })
}

function bumpZoom(dir) {
  if (!cfg) return
  const z = dir === 0 ? 1 : clamp(Math.round((effectiveZoom() + dir * 0.1) * 10) / 10, 0.3, 3)
  api.setConfig({ zoom: z })
}

function syncRange(el) {
  const min = Number(el.min) || 0
  const max = Number(el.max) || 100
  const pct = ((Number(el.value) - min) / (max - min)) * 100
  el.style.setProperty('--pct', clamp(pct, 0, 100).toFixed(2) + '%')
}

function bindRange(id, toPatch, fmt) {
  const el = $(id)
  syncRange(el)
  el.addEventListener('input', () => {
    const v = Number(el.value)
    syncRange(el)
    const label = el.closest('.field').querySelector('b')
    if (label) label.textContent = fmt(v)
    if (id === 'zoom') applyZoomLabel(v / 100)
    api.setConfig(toPatch(v))
  })
}

function applyZoomLabel(z) {
  $('zoom-val').textContent = Math.round(z * 100) + '%'
}

function bindCheck(id, key) {
  $(id).addEventListener('change', () => api.setConfig({ [key]: $(id).checked }))
}

// ------------------------------------------------------------ 快捷键录入

let recordingBtn = null

function bindRecorder(btn, key) {
  btn.addEventListener('click', () => {
    if (recordingBtn) return
    recordingBtn = btn
    const old = cfg[key]
    btn.classList.add('listening')
    btn.textContent = '按下组合键…'
    setHotkeyHint('按下想要的组合键，Esc 取消。', '')

    const finish = async (accel) => {
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('mousedown', onOutside, true)
      recordingBtn = null
      btn.classList.remove('listening')
      if (!accel) {
        btn.textContent = old || '未设置'
        setHotkeyHint('已取消修改。', '')
        return
      }
      btn.textContent = accel
      const next = await api.setConfig({ [key]: accel })
      cfg = next
      setTimeout(() => {
        const st = key === 'hotkey' ? hotkeyStatus.main : hotkeyStatus.panic
        if (st && st.ok) {
          setHotkeyHint('设置成功，全局生效（游戏全屏时也能用）。', 'ok')
        } else {
          setHotkeyHint('这个组合键被其它程序占用了，换一个试试。', 'warn')
        }
      }, 120)
    }

    const onKey = (e) => {
      e.preventDefault()
      e.stopPropagation()
      if (e.key === 'Escape') { finish(null); return }
      const accel = toAccelerator(e)
      if (!accel) return
      finish(accel)
    }
    const onOutside = (e) => {
      if (!btn.contains(e.target)) finish(null)
    }
    setTimeout(() => {
      window.addEventListener('keydown', onKey, true)
      window.addEventListener('mousedown', onOutside, true)
    }, 0)
  })
}

const KEY_MAP = {
  ' ': 'Space',
  ArrowUp: 'Up',
  ArrowDown: 'Down',
  ArrowLeft: 'Left',
  ArrowRight: 'Right',
  Escape: 'Esc',
  Enter: 'Return',
  Backspace: 'Backspace',
  Tab: 'Tab',
  Delete: 'Delete',
  Home: 'Home',
  End: 'End',
  PageUp: 'PageUp',
  PageDown: 'PageDown',
  Insert: 'Insert',
  '+': 'Plus',
  '=': '=',
  '-': '-',
  ',': ',',
  '.': '.',
  '/': '/',
  '`': '`',
  '[': '[',
  ']': ']',
  ';': ';',
  "'": "'",
  '\\': '\\'
}

function toAccelerator(e) {
  const mods = []
  if (e.ctrlKey) mods.push('Ctrl')
  if (e.altKey) mods.push('Alt')
  if (e.shiftKey) mods.push('Shift')
  if (e.metaKey) mods.push('Super')

  const k = e.key
  if (['Control', 'Alt', 'Shift', 'Meta'].includes(k)) return ''
  let key = KEY_MAP[k] || (k.length === 1 ? k.toUpperCase() : k)
  if (/^F\d{1,2}$/.test(key)) return [...mods, key].join('+')
  if (!mods.length) return '' // 普通字符必须带修饰键，否则会抢走全局输入
  return [...mods, key].join('+')
}

function setHotkeyHint(text, cls) {
  const el = $('hotkey-status')
  el.textContent = text
  el.className = 'hint' + (cls ? ' ' + cls : '')
}

// ------------------------------------------------------------ 缩放拖拽

function bindGrips() {
  document.querySelectorAll('.grip').forEach((grip) => {
    grip.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return
      e.preventDefault()
      e.stopPropagation()
      const dir = grip.dataset.dir
      const sx = e.screenX
      const sy = e.screenY
      let raf = 0
      let moved = false
      grip.setPointerCapture(e.pointerId)
      api.resizeStart()

      const onMove = (ev) => {
        moved = true
        cancelAnimationFrame(raf)
        raf = requestAnimationFrame(() => {
          api.resizeMove(ev.screenX - sx, ev.screenY - sy, dir)
        })
      }
      const onUp = () => {
        cancelAnimationFrame(raf)
        grip.removeEventListener('pointermove', onMove)
        grip.removeEventListener('pointerup', onUp)
        grip.removeEventListener('pointercancel', onUp)
        try { grip.releasePointerCapture(e.pointerId) } catch (_) {}
        if (moved) api.resizeEnd()
        else api.pointerDown(false)
      }
      grip.addEventListener('pointermove', onMove)
      grip.addEventListener('pointerup', onUp)
      grip.addEventListener('pointercancel', onUp)
    })
  })
}

// ------------------------------------------------------------ 面板 / 配置同步

function togglePanel(force) {
  panelOpen = typeof force === 'boolean' ? force : !panelOpen
  panel.classList.toggle('hidden', !panelOpen)
  $('btn-settings').classList.toggle('on', panelOpen)
  api.panelOpen(panelOpen)
  if (panelOpen) $('url-input').value = (cfg && cfg.url) || ''
}

let hotkeyStatus = { main: { ok: true }, panic: { ok: true } }
let lastHistoryKey = null

function applyConfig(next) {
  if (!next) return
  cfg = next
  document.body.className = 'theme-' + cfg.theme + (cfg.hideToolbar ? ' hide-toolbar' : '')

  if (document.activeElement !== $('url-input')) $('url-input').value = cfg.url || ''
  if (document.activeElement !== $('base-w')) $('base-w').value = cfg.baseW
  if (document.activeElement !== $('base-h')) $('base-h').value = cfg.baseH

  $('zoom').value = Math.round(cfg.zoom * 100)
  $('opacity').value = Math.round(cfg.opacity * 100)
  $('hide-delay').value = cfg.hideDelay
  $('reenter-radius').value = cfg.reenterRadius
  ;['zoom', 'opacity', 'hide-delay', 'reenter-radius'].forEach((id) => syncRange($(id)))

  $('opacity-val').textContent = Math.round(cfg.opacity * 100) + '%'
  $('delay-val').textContent = cfg.hideDelay + 'ms'
  $('radius-val').textContent = cfg.reenterRadius + 'px'

  $('always-on-top').checked = cfg.alwaysOnTop
  $('hide-toolbar').checked = cfg.hideToolbar
  $('mute-on-hide').checked = cfg.muteOnHide
  $('steal-focus').checked = cfg.stealFocus
  $('auto-hide').checked = cfg.autoHide
  $('manual-reenter').checked = !!cfg.manualReenter
  $('profiles-enabled').checked = cfg.profilesEnabled !== false
  $('start-hidden').checked = cfg.startHidden

  $('btn-pin').classList.toggle('on', cfg.alwaysOnTop)

  document.querySelectorAll('#seg-mode button').forEach((b) => b.classList.toggle('on', b.dataset.v === cfg.mode))
  document.querySelectorAll('#seg-theme button').forEach((b) => b.classList.toggle('on', b.dataset.v === cfg.theme))
  $('field-canvas').style.display = cfg.mode === 'game' ? '' : 'none'

  if (document.activeElement !== $('rec-main')) $('rec-main').textContent = cfg.hotkey || '未设置'
  if (document.activeElement !== $('rec-panic')) $('rec-panic').textContent = cfg.panicHotkey || '未设置'
  const kMain = $('k-main')
  if (kMain) kMain.textContent = cfg.hotkey || '未设置'

  if (cfg.muteOnHide) { /* 隐藏时由主进程统一静音 */ }

  const hkey = (cfg.history || []).join('|')
  if (hkey !== lastHistoryKey) {
    lastHistoryKey = hkey
    renderHistory()
  }
  applyZoom()
  renderRules()
  updateCurrentRule()
}

// ------------------------------------------------------------ 启动

async function boot() {
  const data = await api.init()
  cfg = data.config
  hotkeyStatus = data.hotkeyStatus || hotkeyStatus
  muted = false

  bindView()
  bindUI()
  applyConfig(cfg)

  if (cfg.url) navigate(cfg.url, { remember: false })
  else showStart()

  api.onConfig((next) => applyConfig(next))
  api.onHotkeyStatus((st) => {
    hotkeyStatus = st || hotkeyStatus
    if (recordingBtn) return
    if (st && st.main && !st.main.ok && st.main.accel) {
      setHotkeyHint(`快捷键 ${st.main.accel} 注册失败，可能被其它程序占用。`, 'warn')
    } else if (st && st.main && st.main.ok) {
      setHotkeyHint('点击后按下组合键即可修改，Esc 取消。', '')
    }
  })
  api.onMute((on) => {
    if (on && !muted) {
      muted = true
      try { view.setAudioMuted(true) } catch (_) {}
      $('btn-mute').classList.add('muted')
    } else if (!on && muted) {
      muted = false
      try { view.setAudioMuted(false) } catch (_) {}
      $('btn-mute').classList.remove('muted')
    }
  })
  api.onProfileCurrent((info) => {
    const host = (info && info.host) || ''
    const changed = host !== currentHost
    currentHost = host
    updateCurrentRule()
    if (changed) renderRules(true) // 只在换站点时重建列表，普通跳转不折腾 DOM
  })
  api.onZoom((dir) => bumpZoom(dir))
  api.onToast((msg) => toast(msg))
  api.onVisible((v) => {
    if (v) {
      // 重新出现时保持静音状态与缩放一致
      try { view.setAudioMuted(muted) } catch (_) {}
      scheduleZoom()
    }
  })
}

boot().catch((err) => {
  document.body.innerHTML =
    '<div style="padding:20px;font:12px/1.7 sans-serif;color:#ff6b6b">启动失败：' +
    (err && err.message ? err.message : err) +
    '</div>'
})
