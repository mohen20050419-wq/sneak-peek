// 状态机确定性回归（配合 MOYU_FAKE_CURSOR=1，不受真实鼠标干扰）
(async () => {
  const api = window.sneakPeek
  const wait = (ms) => new Promise((r) => setTimeout(r, ms))
  const S = () => api.testState()
  const C = (x, y) => api.testCursor(x, y)
  const out = []
  const check = (label, expect, got, extra) => {
    out.push(`${got === expect ? 'PASS' : 'FAIL'} ${label}${extra ? ' ' + extra : ''}`)
  }

  const b = await api.getBounds()
  const cx = b.x + Math.round(b.width / 2)
  const cy = b.y + Math.round(b.height / 2)
  const edge = b.x + b.width - 2      // 右边缘内侧 2px
  const outX = b.x + b.width + 4      // 右边缘外侧 4px（在热区内、在窗外）
  const farX = b.x - 400
  const farY = b.y - 300

  // ---------- 场景 1：贴边抖动不应触发隐藏（edgeMargin 滞回）
  C(cx, cy); await wait(250)
  check('进场后可见', true, (await S()).visible)
  for (let i = 0; i < 14; i++) {
    C(edge + (i % 2 ? 4 : 0), cy)   // 在边界内外反复横跳 4px
    await wait(55)
  }
  check('② 贴边抖动 0.8s 不隐藏', true, (await S()).visible)

  // ---------- 场景 2：真正移出后应隐藏
  C(farX, farY); await wait(800)
  check('③ 移出窗口后隐藏', false, (await S()).visible)

  // ---------- 场景 3：快速划过（70ms）不应把窗口带出来
  C(cx, cy); await wait(70); C(farX, farY); await wait(400)
  check('⑤ 快速划过 70ms 不弹出', false, (await S()).visible)

  // ---------- 场景 4：慢速进入并停留应唤回
  C(cx, cy); await wait(400)
  check('⑥ 停留 400ms 应出现', true, (await S()).visible)

  // ---------- 场景 5：显示后立刻划走，应受最小存活保护但最终隐藏
  C(farX, farY); await wait(900)
  check('⑦ 再次移出后隐藏', false, (await S()).visible)

  // ---------- 场景 6：隐藏的那一刻鼠标就停在边界外（热区内），原地抖动不应弹回
  // 这才是真正会"刚藏就闪回来"的场景，必须按住
  const outX2 = b.x + b.width + 12   // 超出 edgeMargin(8)，但仍在 reenterRadius(18) 内
  C(cx, cy); await wait(500)
  C(outX2, cy); await wait(800)
  check('⑧a 从边界外触发隐藏', false, (await S()).visible)
  for (let i = 0; i < 16; i++) {
    C(outX2 + (i % 2 ? 3 : 0), cy)
    await wait(60)
  }
  check('⑧b 原地抖动 1s 不弹回', false, (await S()).visible)

  // ---------- 场景 7：不离开热区、直接移进窗口 → 应被唤回（旧逻辑此处永久卡死）
  for (let i = 0; i < 20; i++) {
    C(cx + (i % 2 ? 4 : 0), cy)
    await wait(60)
    if ((await S()).visible) break
  }
  check('⑨ 进入窗口后能唤回', true, (await S()).visible)

  // ---------- 场景 8：手动隐藏后鼠标不应唤回
  await api.hide()
  await wait(300)
  C(cx, cy); await wait(900)
  check('⑩ 手动隐藏不被鼠标唤回', false, (await S()).visible)

  return out.join(' | ')
})()
