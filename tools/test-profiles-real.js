// 真实站点验证：B站 -> 长屏；漫画站 -> 竖屏；再回 B 站应自动长屏
(async () => {
  const out = []
  const wait = (ms) => new Promise((r) => setTimeout(r, ms))
  const nav = async (url) => {
    document.getElementById('sp-url').value = url
    document.getElementById('sp-go').click()
    for (let i = 0; i < 120; i++) {
      await wait(150)
      if (document.getElementById('loading').classList.contains('hidden')) break
    }
    await wait(800)
  }
  const snap = async (tag) => {
    const b = await window.sneakPeek.getBounds()
    out.push(`${tag} ${b.width}x${b.height} r=${(b.width / b.height).toFixed(3)}`)
    return b
  }

  await nav('https://www.bilibili.com')
  await window.sneakPeek.setConfig({ mode: 'game', baseW: 1280, baseH: 720 })
  await wait(600)
  await snap('B站长屏')

  await nav('http://rumanhua2.com/')
  await snap('漫画站(未设)')
  await window.sneakPeek.setConfig({ mode: 'game', baseW: 720, baseH: 1280 })
  await wait(600)
  await snap('漫画站设竖屏')

  await nav('https://www.bilibili.com')
  const b = await snap('回B站自动')
  out.push(b.width / b.height > 1.7 ? 'B站恢复长屏 PASS' : 'B站恢复长屏 FAIL')

  const cfg = (await window.sneakPeek.init()).config
  out.push('规则=' + JSON.stringify(cfg.profiles))

  // 打开设置面板并滚到规则区，便于截图
  document.getElementById('btn-settings').click()
  await wait(500)
  const grp = document.getElementById('rules').closest('.grp')
  document.querySelector('.panel-body').scrollTop = grp.offsetTop - 24
  await wait(500)
  return out.join(' || ')
})()
