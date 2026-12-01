// 内容自适应回归：窗口变窄后页面是否自动缩放、是否还有横向溢出
(async () => {
  const out = []
  const wait = (ms) => new Promise((r) => setTimeout(r, ms))
  const v = document.getElementById('view')
  const api = window.sneakPeek

  const nav = async (url) => {
    document.getElementById('sp-url').value = url
    document.getElementById('sp-go').click()
    for (let i = 0; i < 120; i++) {
      await wait(150)
      if (document.getElementById('loading').classList.contains('hidden')) break
    }
    await wait(1200)
  }

  const probe = async (tag) => {
    let info = null
    try {
      info = JSON.parse(await v.executeJavaScript(`JSON.stringify((() => {
        const de = document.documentElement
        const img = document.querySelector('img')
        return {
          cw: window.innerWidth,
          sw: Math.max(de.scrollWidth, document.body ? document.body.scrollWidth : 0),
          imgMaxW: img ? getComputedStyle(img).maxWidth : 'no-img'
        }
      })())`))
    } catch (e) { info = { err: e.message } }
    const b = await api.getBounds()
    const z = +v.getZoomFactor().toFixed(3)
    out.push(`${tag}: 窗口${b.width}x${b.height} zoom=${z} 页面${info.cw}/${info.sw}px 溢出=${info.sw > info.cw + 2}`)
    return { z, info, b }
  }

  await nav('https://www.bilibili.com')
  await probe('A 原尺寸')

  // 把窗口压窄到接近最小值，模拟"桌面站在小窗里"
  api.resizeStart(); api.resizeMove(-300, 0, 'e'); api.resizeEnd()
  await wait(1500)
  const b2 = await probe('B 压窄后')
  out.push(`B 判断: ${b2.info.sw <= b2.info.cw + 2 ? '无横向溢出 PASS' : '仍有溢出(智能模式允许) '}`)

  // 切到「整页可见」，应该进一步缩小直到不溢出
  await api.setConfig({ contentFit: 'width' })
  await wait(1200)
  const b3 = await probe('C 整页可见')
  out.push(`C 判断: ${b3.info.sw <= b3.info.cw + 2 ? '整页放下 PASS' : '仍溢出 FAIL'}`)

  // 兜底样式是否生效
  out.push(`图片 max-width = ${b2.info.imgMaxW}`)

  return out.join('  ||  ')
})()
