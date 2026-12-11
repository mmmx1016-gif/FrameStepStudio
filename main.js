const { app, BrowserWindow, ipcMain, dialog, shell, Menu } = require('electron')
const fs = require('fs')
const path = require('path')
const https = require('https')
const { spawn } = require('child_process')

let win = null

// 更新源（只发 PC 端）
const REPO = process.env.FRAME_REPO || 'mmmx1016-gif/FrameStepStudio'
const exePath = () => process.env.PORTABLE_EXECUTABLE_FILE || process.execPath
const exeDir = () => path.dirname(exePath())
const setupFile = () => path.join(app.getPath('userData'), 'setup.json')

function readSetup() {
  try {
    return JSON.parse(fs.readFileSync(setupFile(), 'utf8'))
  } catch {
    return {}
  }
}
function writeSetup(o) {
  try {
    fs.mkdirSync(path.dirname(setupFile()), { recursive: true })
    fs.writeFileSync(setupFile(), JSON.stringify(o, null, 2))
  } catch {}
}

function createWindow() {
  win = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 1100,
    minHeight: 680,
    backgroundColor: '#F7F7F8',
    title: '帧序',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false,
    },
  })
  win.setMenuBarVisibility(false)
  win.webContents.on('console-message', (_e, level, message, line, source) => {
    console.log(`[renderer:${level}] ${message} (${source}:${line})`)
  })
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'))
}

// ---------- 首次运行：放到桌面 / 装到 D 盘 ----------
function desktopDir() {
  return path.join(app.getPath('home'), 'Desktop')
}

async function firstRunSetup() {
  if (process.platform !== 'win32') return false
  if (!process.env.PORTABLE_EXECUTABLE_FILE) return false // 不是便携版就不管
  const st = readSetup()
  if (st.placed) return false
  const choice = await dialog.showMessageBox({
    type: 'question',
    title: '放到哪里？',
    message: '第一次用，把「帧序」放个好找的地方',
    detail:
      '放到桌面：桌面出现一个快捷方式，双击就能开。\n' +
      '装到 D 盘：在 D:\\帧序 里放一份，桌面同时给快捷方式。\n' +
      '两个都不改，就用现在这个文件，下次可能找不到。',
    buttons: ['放到桌面', '装到 D 盘', '先不装'],
    defaultId: 1,
    cancelId: 2,
    noLink: true,
  })
  if (choice.response === 2) {
    writeSetup(Object.assign({}, st, { placed: true, mode: 'portable' }))
    return false
  }
  try {
    let targetExe = ''
    if (choice.response === 0) {
      targetExe = path.join(desktopDir(), '帧序.exe')
      await fs.promises.copyFile(exePath(), targetExe)
    } else {
      const dir = 'D:\\帧序'
      await fs.promises.mkdir(dir, { recursive: true })
      targetExe = path.join(dir, '帧序.exe')
      await fs.promises.copyFile(exePath(), targetExe)
      await makeShortcut(targetExe, path.join(desktopDir(), '帧序.lnk'))
    }
    writeSetup(Object.assign({}, st, { placed: true, mode: choice.response === 0 ? 'desktop' : 'd', path: targetExe }))
    const child = spawn(targetExe, [], { detached: true, stdio: 'ignore' })
    child.unref()
    app.quit()
    return true
  } catch (err) {
    await dialog.showMessageBox({
      type: 'error',
      title: '没放成功',
      message: '复制失败：' + String(err && err.message ? err.message : err),
      detail: '可以直接用现在这个 exe，功能都是全的。',
      buttons: ['知道了'],
    })
    return false
  }
}

function makeShortcut(target, lnk) {
  return new Promise((resolve) => {
    const ps = [
      '$s=(New-Object -ComObject WScript.Shell).CreateShortcut(' + JSON.stringify(lnk) + ');',
      '$s.TargetPath=' + JSON.stringify(target) + ';',
      '$s.WorkingDirectory=' + JSON.stringify(path.dirname(target)) + ';',
      '$s.Save()',
    ].join('')
    const p = spawn('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', ps], { windowsHide: true })
    p.on('exit', () => resolve())
    p.on('error', () => resolve())
  })
}

// ---------- 内置更新（只查 GitHub Release 的 PC exe） ----------
function httpsJson(url) {
  return new Promise((resolve, reject) => {
    https
      .get(url, { headers: { 'User-Agent': 'FrameStepStudio', Accept: 'application/vnd.github+json' } }, (res) => {
        let buf = ''
        res.on('data', (d) => (buf += d))
        res.on('end', () => {
          try {
            resolve(JSON.parse(buf))
          } catch (e) {
            reject(e)
          }
        })
      })
      .on('error', reject)
  })
}

function cmpVer(a, b) {
  const pa = String(a || '').replace(/^v/i, '').split('.').map((x) => parseInt(x, 10) || 0)
  const pb = String(b || '').replace(/^v/i, '').split('.').map((x) => parseInt(x, 10) || 0)
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0)
    if (d) return d
  }
  return 0
}

/** 不带 token 时 GitHub API 容易撞限流，退一步用 releases/latest 的跳转拿版本号 */
function latestTagByRedirect() {
  return new Promise((resolve, reject) => {
    const req = https.get(
      `https://github.com/${REPO}/releases/latest`,
      { headers: { 'User-Agent': 'FrameStepStudio' } },
      (res) => {
        res.resume()
        const loc = res.headers.location || ''
        const m = loc.match(/\/releases\/tag\/(.+)$/)
        if (m) resolve(decodeURIComponent(m[1]))
        else reject(new Error('没有 release'))
      }
    )
    req.on('error', reject)
    req.setTimeout(8000, () => req.destroy(new Error('超时')))
  })
}

async function checkUpdate() {
  const cur = app.getVersion()
  try {
    const rel = await httpsJson(`https://api.github.com/repos/${REPO}/releases/latest`)
    let tag = (rel && rel.tag_name) || ''
    if (!tag) {
      tag = await latestTagByRedirect()
      if (!tag) return { ok: false, error: '没拿到版本信息' }
      return {
        ok: true,
        current: cur,
        latest: tag,
        hasUpdate: cmpVer(tag, cur) > 0,
        notes: '',
        asset:
          cmpVer(tag, cur) > 0
            ? {
                name: `FrameStepStudio-${String(tag).replace(/^v/i, '')}-win64.exe`,
                url: `https://github.com/${REPO}/releases/download/${tag}/FrameStepStudio-${String(tag).replace(/^v/i, '')}-win64.exe`,
                size: 0,
              }
            : null,
        page: `https://github.com/${REPO}/releases`,
      }
    }
    const assets = (rel.assets || []).filter((a) => /\.exe$/i.test(a.name))
    if (cmpVer(tag, cur) <= 0) return { ok: true, current: cur, latest: tag, hasUpdate: false }
    return {
      ok: true,
      current: cur,
      latest: tag,
      hasUpdate: true,
      notes: rel.body || '',
      asset: assets[0] ? { name: assets[0].name, url: assets[0].browser_download_url, size: assets[0].size } : null,
      page: rel.html_url,
    }
  } catch (err) {
    try {
      const tag = await latestTagByRedirect()
      if (!tag) return { ok: false, error: String(err && err.message ? err.message : err) }
      const has = cmpVer(tag, cur) > 0
      return {
        ok: true,
        current: cur,
        latest: tag,
        hasUpdate: has,
        notes: '',
        asset: has
          ? {
              name: `FrameStepStudio-${String(tag).replace(/^v/i, '')}-win64.exe`,
              url: `https://github.com/${REPO}/releases/download/${tag}/FrameStepStudio-${String(tag).replace(/^v/i, '')}-win64.exe`,
              size: 0,
            }
          : null,
        page: `https://github.com/${REPO}/releases`,
      }
    } catch {
      return { ok: false, error: String(err && err.message ? err.message : err) }
    }
  }
}

function downloadTo(url, dest) {
  return new Promise((resolve, reject) => {
    const go = (u, depth) => {
      if (depth > 6) return reject(new Error('跳转太多'))
      https
        .get(u, { headers: { 'User-Agent': 'FrameStepStudio' } }, (res) => {
          if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
            res.resume()
            return go(res.headers.location, depth + 1)
          }
          if (res.statusCode !== 200) {
            res.resume()
            return reject(new Error('下载失败 ' + res.statusCode))
          }
          const tmp = dest + '.part'
          const f = fs.createWriteStream(tmp)
          res.pipe(f)
          f.on('finish', () => {
            f.close(() => {
              try {
                fs.renameSync(tmp, dest)
                resolve(dest)
              } catch (e) {
                reject(e)
              }
            })
          })
          f.on('error', reject)
        })
        .on('error', reject)
    }
    go(url, 0)
  })
}

app.whenReady().then(async () => {
  if (await firstRunSetup()) return
  createWindow()
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

// ---------- 文件选择 ----------
ipcMain.handle('pick-video', async () => {
  const r = await dialog.showOpenDialog(win, {
    title: '选一个录屏视频',
    properties: ['openFile'],
    filters: [{ name: '视频', extensions: ['mp4', 'mov', 'm4v', 'mkv', 'webm', 'avi'] }],
  })
  if (r.canceled || !r.filePaths.length) return null
  return { path: r.filePaths[0], name: path.basename(r.filePaths[0]) }
})

ipcMain.handle('pick-images', async () => {
  const r = await dialog.showOpenDialog(win, {
    title: '选图片（可多选，按选择顺序排列）',
    properties: ['openFile', 'multiSelections'],
    filters: [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'webp', 'bmp'] }],
  })
  if (r.canceled || !r.filePaths.length) return []
  return r.filePaths.map((p) => ({ path: p, name: path.basename(p) }))
})

// 读成二进制，渲染端转 Blob —— 比 dataURL 省内存，且画布不会被跨源污染
ipcMain.handle('read-media', async (_e, filePath) => {
  try {
    const buf = await fs.promises.readFile(filePath)
    return { ok: true, bytes: buf }
  } catch (err) {
    return { ok: false, error: String(err) }
  }
})

// ---------- 保存 zip ----------
ipcMain.handle('save-zip', async (_e, { defaultName, bytes }) => {
  const r = await dialog.showSaveDialog(win, {
    title: '导出 zip',
    defaultPath: path.join(app.getPath('downloads'), defaultName || 'FrameSteps.zip'),
    filters: [{ name: 'ZIP', extensions: ['zip'] }],
  })
  if (r.canceled || !r.filePath) return { ok: false, canceled: true }
  try {
    await fs.promises.writeFile(r.filePath, Buffer.from(bytes))
    return { ok: true, path: r.filePath }
  } catch (err) {
    return { ok: false, error: String(err) }
  }
})

ipcMain.handle('reveal', async (_e, filePath) => {
  shell.showItemInFolder(filePath)
})

// ---------- 功能库落盘 ----------
const dbFile = () => path.join(app.getPath('userData'), 'library.json')

ipcMain.handle('load-db', async () => {
  try {
    const txt = await fs.promises.readFile(dbFile(), 'utf8')
    return txt
  } catch {
    return null
  }
})

ipcMain.handle('app-version', () => ({ version: app.getVersion(), repo: REPO }))

ipcMain.handle('check-update', async () => checkUpdate())

ipcMain.handle('install-update', async (_e, asset) => {
  if (!asset || !asset.url) return { ok: false, error: '没有可下载的安装包' }
  const dir = exeDir()
  const name = /^v/i.test(asset.name || '') ? asset.name : '帧序-' + (asset.name || 'new.exe')
  const dest = path.join(dir, name.replace(/\.exe$/i, '') + '-new.exe')
  try {
    await downloadTo(asset.url, dest)
    const child = spawn('cmd', ['/c', 'start', '', dest], { detached: true, stdio: 'ignore', windowsHide: true })
    child.unref()
    return { ok: true, path: dest }
  } catch (err) {
    return { ok: false, error: String(err && err.message ? err.message : err) }
  }
})

ipcMain.handle('open-external', async (_e, url) => {
  if (!url || !/^https?:/i.test(url)) return false
  await shell.openExternal(url)
  return true
})

ipcMain.handle('save-db', async (_e, json) => {
  try {
    await fs.promises.mkdir(path.dirname(dbFile()), { recursive: true })
    await fs.promises.writeFile(dbFile(), json, 'utf8')
    return { ok: true }
  } catch (err) {
    return { ok: false, error: String(err) }
  }
})
