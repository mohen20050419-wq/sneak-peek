// 生成 README 截图：设置面板 + 站点规则
(async () => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms))
  const api = window.sneakPeek

  // 造几条规则，让面板看起来是"用过的"
  await api.setProfile('bilibili.com', { mode: 'game', baseW: 1280, baseH: 720, autoFit: true })
  await api.setProfile('rumanhua2.com', { mode: 'game', baseW: 720, baseH: 1280, autoFit: true })
  await api.setProfile('news.ycombinator.com', { mode: 'web', baseW: 1280, baseH: 720, autoFit: true })

  // 载入一个干净的页面当背景
  document.getElementById('sp-url').value = 'https://example.com'
  document.getElementById('sp-go').click()
  for (let i = 0; i < 60; i++) {
    await wait(150)
    if (document.getElementById('loading').classList.contains('hidden')) break
  }
  await wait(600)

  document.getElementById('btn-settings').click()
  await wait(400)
  const grp = document.getElementById('rules').closest('.grp')
  document.querySelector('.panel-body').scrollTop = grp.offsetTop - 20
  await wait(600)
  return 'ready'
})()
