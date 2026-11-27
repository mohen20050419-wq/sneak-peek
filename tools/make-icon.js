'use strict'
// 生成托盘图标与应用图标（PNG + ICO），不依赖任何第三方库
const fs = require('node:fs')
const path = require('node:path')
const zlib = require('node:zlib')

const crcTable = (() => {
  const t = []
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    t[n] = c >>> 0
  }
  return t
})()

function crc32(buf) {
  let crc = 0xffffffff
  for (const b of buf) crc = crcTable[(crc ^ b) & 0xff] ^ (crc >>> 8)
  return (crc ^ 0xffffffff) >>> 0
}

function chunk(type, data) {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length)
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(body))
  return Buffer.concat([len, body, crc])
}

/** 画一个圆角渐变方块 + 一个白点，作为品牌图标 */
function makePng(size) {
  const raw = Buffer.alloc(size * (size * 4 + 1))
  const r = size * 0.26
  const ex = size * 0.635
  const ey = size * 0.4
  const er = size * 0.1

  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0
    for (let x = 0; x < size; x++) {
      const o = y * (size * 4 + 1) + 1 + x * 4
      const dx = Math.max(r - x, 0, x - (size - 1 - r))
      const dy = Math.max(r - y, 0, y - (size - 1 - r))
      const inside = Math.hypot(dx, dy) <= r
      const t = (x + y) / (size * 2)
      const eye = Math.hypot(x - ex, y - ey) <= er
      raw[o] = eye ? 255 : Math.round(75 + (138 - 75) * t)
      raw[o + 1] = eye ? 255 : Math.round(139 + (92 - 139) * t)
      raw[o + 2] = 255
      // 边缘 1px 做抗锯齿
      const edge = Math.hypot(dx, dy) - r
      raw[o + 3] = inside ? 255 : edge > 0 && edge < 1.2 ? Math.round(255 * (1 - edge / 1.2)) : 0
    }
  }

  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(size, 0)
  ihdr.writeUInt32BE(size, 4)
  ihdr[8] = 8
  ihdr[9] = 6
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0))
  ])
}

/**
 * ICO 容器：多尺寸 PNG 打包（Vista 以后系统原生支持 PNG 压缩的图标）
 * electron-builder 要求至少 256x256，所以这里从 16 一路做到 256。
 */
function makeIco(sizes) {
  const pngs = sizes.map((s) => ({ s, data: makePng(s) }))
  const head = Buffer.alloc(6)
  head.writeUInt16LE(0, 0)
  head.writeUInt16LE(1, 2)
  head.writeUInt16LE(pngs.length, 4)

  let offset = 6 + 16 * pngs.length
  const entries = pngs.map(({ s, data }) => {
    const e = Buffer.alloc(16)
    e[0] = s >= 256 ? 0 : s
    e[1] = s >= 256 ? 0 : s
    e[2] = 0
    e[3] = 0
    e.writeUInt16LE(1, 4)
    e.writeUInt16LE(32, 6)
    e.writeUInt32LE(data.length, 8)
    e.writeUInt32LE(offset, 12)
    offset += data.length
    return e
  })

  return Buffer.concat([head, ...entries, ...pngs.map((p) => p.data)])
}

const outDir = path.join(__dirname, '..', 'assets')
fs.mkdirSync(outDir, { recursive: true })

const tray = makePng(32)
fs.writeFileSync(path.join(outDir, 'tray.png'), tray)
fs.writeFileSync(path.join(outDir, 'icon.png'), makePng(256))
fs.writeFileSync(path.join(outDir, 'icon.ico'), makeIco([16, 32, 48, 64, 128, 256]))

console.log('icons ready:', tray.length, 'bytes (tray)')
