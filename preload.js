'use strict'

const { contextBridge, ipcRenderer } = require('electron')

const listeners = new Map()

function on(channel, cb) {
  const wrapped = (_e, payload) => cb(payload)
  ipcRenderer.on(channel, wrapped)
  listeners.set(cb, { channel, wrapped })
}

contextBridge.exposeInMainWorld('sneakPeek', {
  init: () => ipcRenderer.invoke('app:init'),
  setConfig: (patch) => ipcRenderer.invoke('cfg:set', patch),
  resetConfig: () => ipcRenderer.invoke('cfg:reset'),

  getBounds: () => ipcRenderer.invoke('win:get-bounds'),
  hide: () => ipcRenderer.invoke('win:hide'),
  show: () => ipcRenderer.invoke('win:show'),
  resetPos: () => ipcRenderer.invoke('win:reset-pos'),
  quit: () => ipcRenderer.invoke('win:quit'),
  openExternal: (url) => ipcRenderer.invoke('shell:open', url),

  // 仅供自动化测试：主进程未启用 MOYU_FAKE_CURSOR 时不会响应
  testCursor: (x, y) => ipcRenderer.send('test:cursor', x, y),
  testState: () => ipcRenderer.invoke('test:state'),

  setProfile: (host, rule) => ipcRenderer.invoke('profile:set', host, rule),
  deleteProfile: (host) => ipcRenderer.invoke('profile:delete', host),

  panelOpen: (open) => ipcRenderer.invoke('ui:panel', open),
  pointerDown: (down) => ipcRenderer.send('ui:pointer', down),

  resizeStart: () => ipcRenderer.send('win:resize-start'),
  resizeMove: (dx, dy, dir) => ipcRenderer.send('win:resize-move', dx, dy, dir),
  resizeEnd: () => ipcRenderer.send('win:resize-end'),

  onConfig: (cb) => on('cfg:update', cb),
  onProfileCurrent: (cb) => on('profile:current', cb),
  onHotkeyStatus: (cb) => on('hotkey-status', cb),
  onVisible: (cb) => on('cmd:visible', cb),
  onMute: (cb) => on('cmd:mute', cb),
  onZoom: (cb) => on('cmd:zoom', cb),
  onToast: (cb) => on('toast', cb),
  off: (cb) => {
    const item = listeners.get(cb)
    if (item) {
      ipcRenderer.removeListener(item.channel, item.wrapped)
      listeners.delete(cb)
    }
  }
})
