// 站点显示规则回归测试：在渲染进程里执行，结果以字符串返回
(async () => {
  const out = []
  const wait = (ms) => new Promise((r) => setTimeout(r, ms))
  const nav = async (url) => {
    document.getElementById('sp-url').value = url
    document.getElementById('sp-go').click()
    for (let i = 0; i < 80; i++) {
      await wait(150)
      if (document.getElementById('loading').classList.contains('hidden')) break
    }
    await wait(500)
  }
  const ratioOf = async () => {
    const b = await window.sneakPeek.getBounds()
    return { w: b.width, h: b.height, r: +(b.width / b.height).toFixed(3) }
  }
  const cfg = async () => (await window.sneakPeek.init()).config

  // 1. 打开 A 站，手动设长屏 -> 应自动建规则
  await nav('https://example.com')
  await window.sneakPeek.setConfig({ mode: 'game', baseW: 1280, baseH: 720 })
  await wait(400)
  out.push('A站设长屏 ' + JSON.stringify(await ratioOf()))

  // 2. 打开 B 站，设竖屏 -> 建规则，窗口应变窄高
  await nav('https://example.org')
  await window.sneakPeek.setConfig({ mode: 'game', baseW: 720, baseH: 1280 })
  await wait(500)
  out.push('B站设竖屏 ' + JSON.stringify(await ratioOf()))

  // 3. 回 A 站 -> 应自动恢复长屏
  await nav('https://example.com')
  await wait(500)
  const a = await ratioOf()
  out.push('回A站自动 ' + JSON.stringify(a) + (a.r > 1.7 ? ' PASS' : ' FAIL'))

  // 4. 回 B 站 -> 应自动恢复竖屏
  await nav('https://example.org')
  await wait(500)
  const b = await ratioOf()
  out.push('回B站自动 ' + JSON.stringify(b) + (b.r < 0.6 ? ' PASS' : ' FAIL'))

  // 5. 回 A 站后手动覆盖成竖屏 -> 规则应被改写
  await nav('https://example.com')
  await wait(400)
  await window.sneakPeek.setConfig({ mode: 'game', baseW: 720, baseH: 1280 })
  await wait(500)
  const c1 = await cfg()
  out.push('A站覆盖后规则=' + JSON.stringify(c1.profiles['example.com']) + (c1.profiles['example.com'].baseW === 720 ? ' PASS' : ' FAIL'))

  // 6. 离开再回来 -> 应保持覆盖后的竖屏
  await nav('https://example.org')
  await wait(500)
  await nav('https://example.com')
  await wait(500)
  const d = await ratioOf()
  out.push('覆盖后回A站 ' + JSON.stringify(d) + (d.r < 0.6 ? ' PASS' : ' FAIL'))

  // 7. 规则表与界面
  const finalCfg = await cfg()
  const rows = document.querySelectorAll('#rules .rule').length
  out.push('规则条数=' + Object.keys(finalCfg.profiles).length + ' 列表行=' + rows)
  out.push('当前站点提示=' + document.getElementById('current-rule').textContent)

  return out.join(' || ')
})()
