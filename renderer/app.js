/* 抽帧框选 · 界面层 */

const S = {
  features: [],
  currentId: null,
  view: { name: 'empty' },
  picked: new Set(),
  stepPick: new Set(),
  video: null,
  videoUrl: null,
  frames: [],
  edit: { stepIndex: 0, boxId: null, zoom: 1, ox: 0, oy: 0 },
  exporting: false,
}

const el = (sel) => document.querySelector(sel)
const esc = (s) =>
  String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))

function toast(msg, ms = 2200) {
  const t = el('#toast')
  t.textContent = msg
  t.classList.add('show')
  clearTimeout(t._timer)
  t._timer = setTimeout(() => t.classList.remove('show'), ms)
}

// ---------------- 持久化 ----------------
let saveTimer = null
function scheduleSave() {
  clearTimeout(saveTimer)
  saveTimer = setTimeout(async () => {
    await window.api.saveDB(JSON.stringify({ features: S.features }))
  }, 350)
}

async function loadDB() {
  const raw = await window.api.loadDB()
  if (!raw) return
  try {
    const data = JSON.parse(raw)
    S.features = data.features || []
    let migrated = false
    S.features.forEach((f) => {
      ensureFeatureExtra(f)
      if (migrateFeature(f)) migrated = true
    })
    if (migrated) await window.api.saveDB(JSON.stringify({ features: S.features }))
  } catch {
    S.features = []
  }
}

function current() {
  return S.features.find((f) => f.id === S.currentId) || null
}
async function initVersion() {
  try {
    const r = await window.api.appVersion()
    APP_VER = (r && r.version) || ''
  } catch {
    APP_VER = ''
  }
  renderTop()
  setTimeout(() => doCheckUpdate(true), 2500)
}

function touch(feature) {
  feature.updatedAt = Date.now()
  scheduleSave()
}

// ---------------- 侧栏 ----------------
function renderSidebar() {
  const box = el('#featureList')
  if (!S.features.length) {
    box.innerHTML = `<div style="padding:18px 10px;font-size:12px;color:var(--faint);line-height:1.7">
      还没有功能。<br/>点右上「新建功能」，<br/>选视频抽帧或直接导入图片。</div>`
    return
  }
  const list = [...S.features].sort((a, b) => b.updatedAt - a.updatedAt)
  box.innerHTML = list
    .map((f) => {
      const on = S.picked.has(f.id)
      const active = f.id === S.currentId
      return `<div class="feature-item ${active ? 'active' : ''}" data-open="${f.id}">
        <div class="tick ${on ? 'on' : ''}" data-pick="${f.id}">${on ? '✓' : ''}</div>
        <div class="name">${esc(f.name)}</div>
        <div class="meta">${f.steps.filter((s) => s.enabled).length} 步</div>
      </div>`
    })
    .join('')
}

// ---------------- 主区路由 ----------------
function renderAll() {
  renderSidebar()
  const f = current()
  el('#crumb').textContent =
    S.view.name === 'detail' && f ? f.name : S.view.name === 'editor' && f ? `${f.name} / 框选` : S.view.name === 'extract' ? '抽帧' : '功能库'
  renderTop()
  if (S.view.name === 'detail' && f) renderDetail(f)
  else if (S.view.name === 'editor' && f) renderEditor(f)
  else if (S.view.name === 'extract' && f) renderExtract(f)
  else renderEmpty()
}

function renderTop() {
  const bar = el('#topActions')
  const pickedCount = S.picked.size
  bar.innerHTML = `
    ${pickedCount ? `<button class="btn" id="btnExportPicked">导出选中 ${pickedCount} 个</button>` : ''}
    <button class="btn" id="btnCheckUpdate">检查更新</button>
    <button class="btn primary" id="btnNew">新建功能</button>
    <span class="pill gray" id="verPill" title="当前版本">v${APP_VER}</span>`
  el('#btnCheckUpdate')?.addEventListener('click', () => doCheckUpdate(false))
}

let APP_VER = ''

/** 查更新：有新版就下载并启动新 exe。silent=true 时没问题就不打扰 */
async function doCheckUpdate(silent) {
  if (!window.api || !window.api.checkUpdate) return
  const res = await window.api.checkUpdate()
  if (!res || !res.ok) {
    if (!silent) toast('检查更新失败：' + ((res && res.error) || '网络不通'))
    return
  }
  if (!res.hasUpdate) {
    if (!silent) toast('已经是最新版（v' + res.current + '）')
    return
  }
  if (!res.asset) {
    if (!silent) toast('新版 v' + res.latest + ' 还没上传安装包，去 Releases 页面看看')
    return
  }
  const size = res.asset.size ? `（约 ${(res.asset.size / 1024 / 1024).toFixed(0)} MB）` : ''
  const ok = await askConfirm(`有新版 v${res.latest}（现在 v${res.current}），现在下载并启动？${size}`)
  if (!ok) return
  startUpdate(res.asset, res.latest, res.page)
}

// ---------------- 更新进度 ----------------
let upd = { open: false, phase: 'idle', percent: 0, received: 0, total: 0, msg: '', error: '', asset: null, latest: '', page: '', startedAt: 0 }

function fmtMB(n) {
  return (n / 1048576).toFixed(1) + ' MB'
}

function drawUpdateModal() {
  const mask = el('#modalMask')
  if (!upd.open) {
    mask.classList.remove('show')
    mask.innerHTML = ''
    return
  }
  const pct = Math.max(0, Math.min(100, upd.percent || 0))
  const speed =
    upd.phase === 'download' && upd.received > 0 && upd.startedAt
      ? (upd.received / 1048576 / Math.max(0.5, (Date.now() - upd.startedAt) / 1000)).toFixed(1) + ' MB/s'
      : ''
  const bar =
    upd.phase === 'error'
      ? `<div style="height:6px;border-radius:3px;background:#f2dede;overflow:hidden"><div style="height:100%;width:${pct}%;background:#e23b3b"></div></div>`
      : `<div style="height:6px;border-radius:3px;background:#EDEDF0;overflow:hidden">
           <div style="height:100%;width:${upd.phase === 'done' ? 100 : pct}%;background:${upd.phase === 'done' ? '#2f9e44' : '#1C1C1E'};transition:width .18s"></div>
         </div>`
  const sub =
    upd.phase === 'connect'
      ? '正在连接…'
      : upd.phase === 'download'
      ? `${fmtMB(upd.received)}${upd.total ? ' / ' + fmtMB(upd.total) : ''}${speed ? ' · ' + speed : ''}`
      : upd.phase === 'verify'
      ? '正在校验文件…'
      : upd.phase === 'launch'
      ? '正在启动新版…'
      : upd.phase === 'done'
      ? '新版已经启动，这个窗口可以关掉了'
      : upd.phase === 'error'
      ? '下载没完成'
      : '准备中…'

  const actions =
    upd.phase === 'error'
      ? `<button class="btn" id="uPage">去发布页手动下载</button>
         <button class="btn primary" id="uRetry">重试</button>
         <button class="btn ghost" id="uClose">关闭</button>`
      : upd.phase === 'done'
      ? `<button class="btn primary" id="uClose">知道了</button>`
      : `<button class="btn ghost" id="uClose" disabled>下载中…</button>`

  mask.innerHTML = `<div class="modal" style="width:440px">
    <h3>更新到 v${esc(upd.latest)}</h3>
    ${bar}
    <div style="margin-top:8px;font-size:12px;color:var(--sub)">${esc(sub)}</div>
    ${
      upd.phase === 'error'
        ? `<div style="margin-top:10px;padding:10px;border-radius:8px;background:#FCF1F1;border:1px solid #F3D6D6;font-size:12px;color:#B02A2A;line-height:1.5;word-break:break-all">${esc(
            upd.error
          )}</div>
           <div class="hint" style="margin-top:8px">${
             upd.received > 1024 * 1024
               ? '已经下到的部分保留着，点「重试」会接着下，不用从头来。'
               : '多半是网络或发布页的问题，点「重试」再试一次；一直不行就去发布页手动下。'
           }</div>`
        : ''
    }
    <div class="actions">${actions}</div>
  </div>`
  mask.classList.add('show')
  el('#uClose')?.addEventListener('click', () => {
    upd.open = false
    drawUpdateModal()
  })
  el('#uRetry')?.addEventListener('click', () => {
    upd.phase = 'connect'
    upd.error = ''
    upd.percent = 0
    upd.received = 0
    upd.startedAt = Date.now()
    drawUpdateModal()
    runUpdateDownload()
  })
  el('#uPage')?.addEventListener('click', () => {
    if (window.api.openExternal && upd.page) window.api.openExternal(upd.page)
  })
}

function onUpdateProgress(p) {
  if (!p) return
  upd.phase = p.phase || upd.phase
  if (p.phase === 'download') {
    upd.received = p.received || 0
    upd.total = p.total || upd.total
    upd.percent = p.percent || 0
  }
  if (p.phase === 'error') {
    upd.error = p.message || '下载失败'
    // 第 1、2 次失败主进程会自动重试，这里不当成终止
    if (p.retryable) upd.phase = 'connect'
  }
  if (p.phase === 'done') upd.percent = 100
  if (upd.open) drawUpdateModal()
}

let updateListenerReady = false

async function startUpdate(asset, latest, page) {
  if (!updateListenerReady && window.api.onUpdateProgress) {
    window.api.onUpdateProgress(onUpdateProgress)
    updateListenerReady = true
  }
  upd = { open: true, phase: 'connect', percent: 0, received: 0, total: asset.size || 0, msg: '', error: '', asset, latest, page: page || '', startedAt: Date.now() }
  drawUpdateModal()
  await runUpdateDownload()
}

async function runUpdateDownload() {
  upd.error = ''
  const r = await window.api.installUpdate(upd.asset)
  if (r && r.ok) {
    upd.phase = 'done'
    upd.percent = 100
  } else {
    upd.phase = 'error'
    upd.error = (r && r.error) || '未知错误'
    if (r && r.path) upd.error += `（目标文件：${r.path}）`
  }
  if (upd.open) drawUpdateModal()
}

function renderEmpty() {
  el('#main').innerHTML = `<div class="empty">
    <div class="big">先建一个功能</div>
    <div class="small">一个功能 = 一条自动化流程，里面是一组带框选和动作的画面</div>
  </div>`
}

// ---------------- 详情 ----------------
function renderDetail(f) {
  const [bw, bh] = effectiveBase(f)
  const steps = f.steps
  const totalBoxes = steps.filter((s) => s.enabled).reduce((n, s) => n + s.boxes.filter(boxValid).length, 0)
  const selecting = S.stepPick.size > 0

  const cards = steps
    .map((s, i) => {
      const group = s.groupId ? f.steps.filter((x) => x.groupId === s.groupId) : []
      const gi = group.findIndex((x) => x.id === s.id)
      const diff = bw > 0 && s.w > 0 && (s.w !== bw || s.h !== bh)
      const picked = S.stepPick.has(s.id)
      return `<div class="step-card ${s.enabled ? '' : 'disabled'} ${picked ? 'picked' : ''}"
                   data-step="${i}" draggable="true">
        <div class="step-thumb" data-thumb="${i}">${s.source === 'WAIT_ONLY' ? '等待' : '<img data-img="' + esc(s.imageKey) + '" />'}</div>
        <div class="step-body">
          <div class="step-name">${esc(s.stateLabel || s.note || '第 ' + (i + 1) + ' 步')}</div>
          <div class="chips">
            ${
              s.boxes.filter(boxValid).length
                ? s.boxes
                    .filter(boxValid)
                    .map(
                      (b, bi) =>
                        `<span class="pill ${b.recognize ? '' : 'blue'}">${bi + 1}·${esc(boxSummary(b))}</span>` +
                        (linkReady(b.link)
                          ? (() => {
                              const validBoxes = s.boxes.filter(boxValid)
                              const logicCn = b.link.logic === 'ANY' ? '或' : b.link.logic === 'NOR' ? '都不是' : '且'
                              const nos = linkActions(b.link)
                                .map((id) => validBoxes.findIndex((x) => x.id === id) + 1)
                                .filter((n) => n > 0)
                              const actCn = nos.length ? nos.map((n) => '框' + n).join('→') : '只判定'
                              const outCn = b.link.outcome && b.link.outcome !== 'CONTINUE' ? '·' + OUTCOME_CN[b.link.outcome] : ''
                              return `<span class="pill gray">${b.link.conditions.length} 条${logicCn}→${actCn}${outCn}</span>`
                            })()
                          : '')
                    )
                    .join('')
                : s.source === 'WAIT_ONLY'
                ? '<span class="pill gray">只等待</span>'
                : '<span class="pill warn">未框选</span>'
            }
            ${s.stateLabel ? `<span class="pill">状态·${esc(s.stateLabel)}</span>` : ''}
            ${s.timeMs ? `<span class="pill gray">${(s.timeMs / 1000).toFixed(1)}s</span>` : ''}
            ${diff ? `<span class="pill gray">${s.w}×${s.h}</span>` : ''}
            ${group.length > 1 ? `<span class="pill">${gi + 1}/${group.length} 变体</span>` : ''}
            ${(() => {
              const gp = s.groupId ? (f.groupPolicies || {})[s.groupId] : null
              return gp ? `<span class="pill gray">${esc(policySummary(gp))}</span>` : ''
            })()}
          </div>
          <div class="step-ops">
            ${s.source === 'WAIT_ONLY' ? '' : `<span data-box="${i}">框选</span>`}
            <span data-up="${i}">上移</span>
            <span data-down="${i}">下移</span>
            ${s.groupId ? `<span data-policy="${i}">变体策略</span>` : ''}
            <span data-toggle="${i}">${s.enabled ? '停用' : '启用'}</span>
            <span class="del" data-del="${i}">删除</span>
          </div>
        </div>
      </div>`
    })
    .join('')

  el('#main').innerHTML = `
    <div class="detail" id="detailScroll" style="position:relative">
      <div class="detail-head">
        <h2>${esc(f.name)}</h2>
        <button class="btn mini" id="btnRename">改名</button>
        <button class="btn mini danger" id="btnDeleteFeature">删除功能</button>
      </div>
      <div class="detail-meta">
        ${steps.filter((s) => s.enabled).length} 步 · ${totalBoxes} 个框 ·
        基准 ${bw ? bw + '×' + bh : '未设置'}
        <button class="btn mini" id="btnBase" style="margin-left:8px">改基准分辨率</button>
        <button class="btn mini" id="btnJudge" style="margin-left:6px" title="这条功能整体算不算成功，由这里的条件决定；导出时会给脚本读">功能判定${judgeUsable(f.judge) ? ' · 已设' : ''}</button>
        <button class="btn mini" id="btnSections" style="margin-left:6px" title="把步骤分成段落，便于查看和用「分组通过」做条件">分组 ${(f.sections || []).length}</button>
      </div>
      ${
        judgeUsable(f.judge)
          ? `<div class="hint" style="margin-top:6px">判定：${esc(judgeSummary(f.judge, f))}</div>`
          : ''
      }
      <div class="step-grid">${cards || '<div class="empty" style="height:220px"><div class="big">还没有步骤</div><div class="small">下面导入图片或抽帧</div></div>'}</div>
      <div class="bottom-bar">
        ${
          selecting
            ? `<span style="font-size:12px;color:var(--sub)">已选 ${S.stepPick.size}</span>
               <div style="flex:1"></div>
               <button class="btn" id="btnUnlink">解除关联</button>
               <button class="btn primary" id="btnLink" ${S.stepPick.size < 2 ? 'disabled' : ''}>关联为变体</button>
               <button class="btn ghost" id="btnCancelPick">取消</button>`
            : `<button class="btn" id="btnAddImages">导入图片</button>
               <button class="btn" id="btnExtract">从视频抽帧</button>
               <button class="btn" id="btnAddWait">加一步等待</button>
               <div style="flex:1"></div>
               <button class="btn primary" id="btnExportOne">导出这个功能</button>`
        }
      </div>
    </div>`

  // 缩略图异步加载
  el('#main')
    .querySelectorAll('img[data-img]')
    .forEach(async (img) => {
      const url = await imageUrl(img.dataset.img)
      if (url) img.src = url
      else img.remove()
    })

  bindDetail(f)
  el('#btnJudge')?.addEventListener('click', () => openFeaturePanel(f))
  el('#btnSections')?.addEventListener('click', () => openFeaturePanel(f))
}

function bindDetail(f) {
  const m = el('#main')

  el('#btnRename')?.addEventListener('click', async () => {
    const name = await askText('功能名', f.name)
    if (name) {
      f.name = name.trim() || f.name
      touch(f)
      renderAll()
    }
  })

  el('#btnDeleteFeature')?.addEventListener('click', async () => {
    if (!(await askConfirm(`删除「${f.name}」？里面的图和框都会一起删掉。`))) return
    await Promise.all(f.steps.map((s) => (s.imageKey ? IMG.del(s.imageKey) : null)))
    S.features = S.features.filter((x) => x.id !== f.id)
    S.currentId = S.features[0]?.id || null
    S.view = { name: S.currentId ? 'detail' : 'empty' }
    scheduleSave()
    renderAll()
  })

  el('#btnBase')?.addEventListener('click', async () => {
    const [bw, bh] = effectiveBase(f)
    const v = await askText('基准分辨率（宽×高，目标设备屏幕分辨率）', bw ? `${bw}×${bh}` : '1080×2400')
    if (!v) return
    const match = v.match(/(\d+)\D+(\d+)/)
    if (!match) return toast('格式不对，像这样：1080×2400')
    f.baseWidth = +match[1]
    f.baseHeight = +match[2]
    touch(f)
    renderAll()
    toast(`基准已设为 ${f.baseWidth}×${f.baseHeight}，导出时所有图会重采样到这个尺寸`)
  })

  m.querySelectorAll('[data-policy]').forEach((node) => {
    node.addEventListener('click', async (e) => {
      e.stopPropagation()
      const step = f.steps[+node.dataset.policy]
      if (!step.groupId) return
      f.groupPolicies = f.groupPolicies || {}
      const count = f.steps.filter((x) => x.groupId === step.groupId).length
      const next = await askPolicy(f.groupPolicies[step.groupId], count)
      if (!next) return
      f.groupPolicies[step.groupId] = next
      touch(f)
      renderDetail(f)
      toast('策略已保存：' + policySummary(next))
    })
  })

  el('#btnAddImages')?.addEventListener('click', () => importImages(f))
  el('#btnExtract')?.addEventListener('click', () => startExtract(f))
  el('#btnAddWait')?.addEventListener('click', () => {
    f.steps.push(
      newStep({
        source: 'WAIT_ONLY',
        note: '等待',
        boxes: [Object.assign(newBox(0.4, 0.45, 0.6, 0.55), { label: '等待', action: 'WAIT', waitMode: 'NONE', waitMs: 1500, recognize: false })],
      })
    )
    touch(f)
    renderDetail(f)
  })

  el('#btnExportOne')?.addEventListener('click', () => doExport([f]))
  el('#btnExportPicked')?.addEventListener('click', () => doExport(S.features.filter((x) => S.picked.has(x.id))))

  el('#btnCancelPick')?.addEventListener('click', () => {
    S.stepPick.clear()
    renderDetail(f)
  })
  el('#btnLink')?.addEventListener('click', () => {
    const ids = [...S.stepPick]
    if (ids.length < 2) return
    const gid = 'g' + Date.now().toString(36)
    const head = Math.min(...f.steps.map((s, i) => (ids.includes(s.id) ? i : 1e9)))
    const members = f.steps.filter((s) => ids.includes(s.id))
    const rest = f.steps.filter((s) => !ids.includes(s.id))
    members.forEach((s) => (s.groupId = gid))
    const insertAt = f.steps.slice(0, head).filter((s) => !ids.includes(s.id)).length
    rest.splice(insertAt, 0, ...members)
    f.steps = rest
    S.stepPick.clear()
    touch(f)
    renderDetail(f)
    toast('已关联为同一流程位置的变体')
  })
  el('#btnUnlink')?.addEventListener('click', () => {
    const groups = new Set(f.steps.filter((s) => S.stepPick.has(s.id) && s.groupId).map((s) => s.groupId))
    if (!groups.size) return toast('选中的步骤没有关联关系')
    f.steps.forEach((s) => {
      if (groups.has(s.groupId)) s.groupId = ''
    })
    S.stepPick.clear()
    touch(f)
    renderDetail(f)
    toast('已解除关联')
  })

  // 步骤卡片交互
  m.querySelectorAll('[data-step]').forEach((node) => {
    const i = +node.dataset.step
    node.addEventListener('click', (e) => {
      if (e.target.closest('[data-del],[data-up],[data-down],[data-toggle],[data-box]')) return
      if (e.target.closest('[data-thumb]')) return
      if (e.shiftKey || e.ctrlKey || e.metaKey || S.stepPick.size) {
        const id = f.steps[i].id
        if (S.stepPick.has(id)) S.stepPick.delete(id)
        else S.stepPick.add(id)
        renderDetail(f)
      }
    })
    node.querySelector('[data-thumb]')?.addEventListener('click', (e) => {
      e.stopPropagation()
      if (f.steps[i].source === 'WAIT_ONLY') return
      openEditor(i)
    })
    node.querySelector('[data-box]')?.addEventListener('click', (e) => {
      e.stopPropagation()
      openEditor(i)
    })
    node.querySelector('[data-up]')?.addEventListener('click', (e) => {
      e.stopPropagation()
      if (i > 0) {
        ;[f.steps[i - 1], f.steps[i]] = [f.steps[i], f.steps[i - 1]]
        touch(f)
        renderDetail(f)
      }
    })
    node.querySelector('[data-down]')?.addEventListener('click', (e) => {
      e.stopPropagation()
      if (i < f.steps.length - 1) {
        ;[f.steps[i + 1], f.steps[i]] = [f.steps[i], f.steps[i + 1]]
        touch(f)
        renderDetail(f)
      }
    })
    node.querySelector('[data-toggle]')?.addEventListener('click', (e) => {
      e.stopPropagation()
      f.steps[i].enabled = !f.steps[i].enabled
      touch(f)
      renderDetail(f)
    })
    node.querySelector('[data-del]')?.addEventListener('click', async (e) => {
      e.stopPropagation()
      const s = f.steps[i]
      const groupMembers = s.groupId ? f.steps.filter((x) => x.groupId === s.groupId) : []
      const extra = groupMembers.length > 1 ? `（它是 ${groupMembers.length} 个变体之一）` : ''
      if (!(await askConfirm(`删除第 ${i + 1} 步${extra}？`))) return
      if (s.imageKey) IMG.del(s.imageKey)
      f.steps.splice(i, 1)
      touch(f)
      renderDetail(f)
    })

    // 拖拽排序
    node.addEventListener('dragstart', (e) => {
      e.dataTransfer.setData('text/plain', String(i))
      node.classList.add('dragging')
    })
    node.addEventListener('dragend', () => node.classList.remove('dragging'))
    node.addEventListener('dragover', (e) => {
      e.preventDefault()
      node.classList.add('drop-target')
    })
    node.addEventListener('dragleave', () => node.classList.remove('drop-target'))
    node.addEventListener('drop', (e) => {
      e.preventDefault()
      node.classList.remove('drop-target')
      const from = +e.dataTransfer.getData('text/plain')
      if (Number.isNaN(from) || from === i) return
      const [moved] = f.steps.splice(from, 1)
      f.steps.splice(i, 0, moved)
      touch(f)
      renderDetail(f)
    })
  })
}

// ---------------- 导入图片 ----------------
async function importImages(f) {
  const files = await window.api.pickImages()
  if (!files || !files.length) return
  toast(`正在导入 ${files.length} 张…`)
  let added = 0
  for (const file of files) {
    const r = await window.api.readMedia(file.path)
    if (!r.ok) continue
    const blob = new Blob([r.bytes])
    const bmp = await createImageBitmap(blob)
    const long = Math.max(bmp.width, bmp.height)
    const k = long > 2560 ? 2560 / long : 1
    const w = Math.round(bmp.width * k)
    const h = Math.round(bmp.height * k)
    let outBlob = blob
    if (k !== 1) {
      const c = document.createElement('canvas')
      c.width = w
      c.height = h
      c.getContext('2d').drawImage(bmp, 0, 0, w, h)
      outBlob = await new Promise((res) => c.toBlob(res, 'image/png'))
    }
    const key = 'k' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6)
    await IMG.put(key, outBlob)
    f.steps.push(newStep({ imageKey: key, w, h, source: 'IMAGE' }))
    added++
    bmp.close && bmp.close()
  }
  if (f.baseWidth === 0 && f.steps.length) {
    const first = f.steps.find((s) => s.w > 0)
    if (first) {
      f.baseWidth = first.w
      f.baseHeight = first.h
    }
  }
  touch(f)
  renderAll()
  toast(`导入 ${added} 张，按选择顺序排好了`)
}

// ---------------- 抽帧 ----------------
async function startExtract(f) {
  const picked = await window.api.pickVideo()
  if (!picked) return
  try {
    const r = await window.api.readMedia(picked.path)
    if (!r.ok) return toast('读取视频失败')
    const blob = new Blob([r.bytes])
    const url = URL.createObjectURL(blob)
    const video = document.createElement('video')
    video.src = url
    video.muted = true
    video.preload = 'auto'
    await new Promise((res, rej) => {
      video.onloadedmetadata = res
      video.onerror = () => rej(new Error('这个视频的编码解不开，换个 mp4 试试'))
    })
    S.video = video
    S.videoUrl = url
    S.frames = []
    f.sourceVideoName = picked.name
    S.view = { name: 'extract' }
    touch(f)
    renderAll()
  } catch (e) {
    toast(String(e.message || e))
  }
}

function renderExtract(f) {
  el('#main').innerHTML = `
    <div class="extract">
      <div class="video-box" id="videoBox"></div>
      <div class="extract-bar">
        <span class="label">方式</span>
        <select id="exMode" style="width:110px">
          <option value="interval">按间隔</option>
          <option value="count">按数量</option>
        </select>
        <span class="label" id="exLabel">每</span>
        <input type="number" id="exValue" value="2" min="0.1" step="0.5" style="width:80px" />
        <span class="label" id="exUnit">秒一帧</span>
        <span id="exInfo" class="label"></span>
        <div style="flex:1"></div>
        <button class="btn" id="btnExBack">返回</button>
        <button class="btn primary" id="btnExGo">开始抽帧</button>
      </div>
      <div class="bar" id="exBarWrap" style="display:none"><div id="exBar"></div></div>
      <div class="frames" id="frames"></div>
      <div class="extract-bar" id="exFoot" style="display:none">
        <span class="label" id="exSel">已选 0 帧</span>
        <div style="flex:1"></div>
        <button class="btn" id="btnExAll">全选 / 全不选</button>
        <button class="btn primary" id="btnExAdd">加入功能</button>
      </div>
    </div>`

  const box = el('#videoBox')
  if (S.video) box.appendChild(S.video)
  const v = S.video
  const info = () => {
    if (!v) return
    el('#exInfo').textContent = `片长 ${v.duration.toFixed(1)}s · ${v.videoWidth}×${v.videoHeight}`
  }
  info()

  el('#exMode').addEventListener('change', () => {
    const count = el('#exMode').value === 'count'
    el('#exLabel').textContent = count ? '抽' : '每'
    el('#exUnit').textContent = count ? '张（均匀分布）' : '秒一帧'
    el('#exValue').value = count ? 10 : 2
  })

  el('#btnExBack').addEventListener('click', () => {
    S.view = { name: 'detail' }
    S.frames = []
    renderAll()
    renderDetail(f)
  })

  el('#btnExGo').addEventListener('click', async () => {
    if (!v) return
    const mode = el('#exMode').value
    const val = parseFloat(el('#exValue').value) || (mode === 'count' ? 10 : 2)
    const duration = v.duration
    let times = []
    if (mode === 'count') {
      const n = Math.max(1, Math.min(60, Math.round(val)))
      for (let i = 0; i < n; i++) times.push((duration * (i + 0.5)) / n)
    } else {
      const step = Math.max(0.1, val)
      for (let t = Math.min(step / 2, duration); t < duration - 0.02; t += step) times.push(t)
      if (times.length > 120) times = times.slice(0, 120)
    }
    el('#exBarWrap').style.display = 'block'
    S.frames = []
    el('#frames').innerHTML = ''
    for (let i = 0; i < times.length; i++) {
      const t = times[i]
      el('#exBar').style.width = `${Math.round((i / times.length) * 100)}%`
      try {
        await seekTo(v, t)
        const shot = await grabFrame(v)
        shot.time = t
        S.frames.push(shot)
        addFrameThumb(shot, S.frames.length - 1)
      } catch (e) {
        /* 单帧失败就跳过 */
      }
      await new Promise((r) => setTimeout(r, 0))
    }
    el('#exBar').style.width = '100%'
    el('#exSel').textContent = `已选 ${S.frames.length} 帧`
    el('#exFoot').style.display = 'flex'
    setTimeout(() => (el('#exBarWrap').style.display = 'none'), 400)
  })

  el('#btnExAll').addEventListener('click', () => {
    const allOn = S.frames.every((x) => x.sel !== false)
    S.frames.forEach((x, i) => {
      x.sel = !allOn
      const node = el(`#frames .frame[data-i="${i}"]`)
      if (node) node.classList.toggle('sel', x.sel)
    })
    updateSelCount()
  })

  el('#btnExAdd').addEventListener('click', async () => {
    const chosen = S.frames.filter((x) => x.sel !== false)
    if (!chosen.length) return toast('一帧都没选')
    for (const fr of chosen) {
      const key = 'k' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6)
      await IMG.put(key, fr.blob)
      f.steps.push(newStep({ imageKey: key, w: fr.w, h: fr.h, timeMs: Math.round(fr.time * 1000), source: 'VIDEO_FRAME' }))
    }
    if (f.baseWidth === 0 && f.steps.length) {
      const first = f.steps.find((s) => s.w > 0)
      if (first) {
        f.baseWidth = first.w
        f.baseHeight = first.h
      }
    }
    touch(f)
    S.view = { name: 'detail' }
    renderAll()
    toast(`加入 ${chosen.length} 步`)
  })
}

function updateSelCount() {
  const n = S.frames.filter((x) => x.sel !== false).length
  el('#exSel').textContent = `已选 ${n} 帧`
}

function addFrameThumb(frame, i) {
  frame.sel = true
  const url = URL.createObjectURL(frame.blob)
  const node = document.createElement('div')
  node.className = 'frame sel'
  node.dataset.i = String(i)
  node.innerHTML = `<img src="${url}" /><div class="no">${i + 1}</div><div class="tm">${frame.time.toFixed(1)}s</div>`
  node.addEventListener('click', () => {
    frame.sel = frame.sel === false
    node.classList.toggle('sel', frame.sel)
    updateSelCount()
  })
  el('#frames').appendChild(node)
}

function seekTo(video, t) {
  return new Promise((res) => {
    const on = () => {
      video.removeEventListener('seeked', on)
      res()
    }
    video.addEventListener('seeked', on)
    video.currentTime = Math.max(0, Math.min(t, Math.max(0, video.duration - 0.03)))
  })
}

async function grabFrame(video) {
  const w0 = video.videoWidth
  const h0 = video.videoHeight
  const long = Math.max(w0, h0)
  const k = long > 2560 ? 2560 / long : 1
  const w = Math.round(w0 * k)
  const h = Math.round(h0 * k)
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  c.getContext('2d').drawImage(video, 0, 0, w, h)
  const blob = await new Promise((res) => c.toBlob(res, 'image/png'))
  return { blob, w, h }
}

// ---------------- 编辑器 ----------------
let editorCleanup = null

function openEditor(index) {
  S.edit.stepIndex = index
  S.edit.boxId = null
  S.edit.zoom = 1
  S.edit.ox = 0
  S.edit.oy = 0
  S.view = { name: 'editor' }
  renderAll()
}

function renderEditor(f) {
  const i = Math.min(S.edit.stepIndex, f.steps.length - 1)
  const step = f.steps[i]
  if (!step) {
    S.view = { name: 'detail' }
    return renderAll()
  }
  const [bw, bh] = effectiveBase(f)
  const diff = bw > 0 && step.w > 0 && (step.w !== bw || step.h !== bh)

  el('#main').innerHTML = `
    <div class="editor">
      <div class="canvas-wrap" id="canvasWrap">
        <canvas id="cv"></canvas>
        <div class="canvas-tip" id="cvTip">左键拖拽框选 · 滚轮缩放 · 右键拖动平移</div>
      </div>
      <div class="panel" id="panel"></div>
    </div>
    <div class="bottom-bar" style="left:0">
      <button class="btn" id="edPrev">上一步</button>
      <button class="btn" id="edNext">下一步</button>
      <span style="font-size:12px;color:var(--sub)">第 ${i + 1} / ${f.steps.length} 步
        ${step.w ? `· 本步 ${step.w}×${step.h}` : ''}
        ${bw ? `· 基准 ${bw}×${bh}` : ''}
        ${diff ? '· 分辨率不同，坐标按比例换算' : ''}
      </span>
      <div style="flex:1"></div>
      <button class="btn" id="edReset">复位视图</button>
      <button class="btn primary" id="edDone">完成</button>
    </div>`

  el('#edPrev').addEventListener('click', () => {
    if (i > 0) openEditor(i - 1)
  })
  el('#edNext').addEventListener('click', () => {
    if (i < f.steps.length - 1) openEditor(i + 1)
  })
  el('#edDone').addEventListener('click', () => {
    S.view = { name: 'detail' }
    renderAll()
  })
  el('#edReset').addEventListener('click', () => {
    S.edit.zoom = 1
    S.edit.ox = 0
    S.edit.oy = 0
    drawCanvas()
  })

  renderPanel(f, i)
  mountCanvas(f, i)
}

function renderPanel(f, i) {
  const step = f.steps[i]
  const boxes = step.boxes.filter(boxValid)
  const sel = boxes.find((b) => b.id === S.edit.boxId) || null

  let html = `
    <h3>这一步</h3>
    <div class="field">
      <label>备注（可选）</label>
      <input type="text" id="pNote" value="${esc(step.note)}" placeholder="例如 关掉开屏广告" />
    </div>
    <div class="field">
      <label>状态名（可选）</label>
      <input type="text" id="pState" value="${esc(step.stateLabel)}" placeholder="例如 主页 / 弹窗" />
      <div class="hint">填了它就按「功能名+zhuangtai_序号」命名，和普通步骤分开编号</div>
    </div>
    <div class="hr"></div>
    <h3>框（${boxes.length}）</h3>`

  if (!boxes.length) {
    html += `<div style="font-size:12px;color:var(--faint);line-height:1.7;margin-bottom:10px">
      在左边图上按住左键拖一个框。框既是「点哪里」，也是「认哪块画面」。</div>`
  } else {
    html += boxes
      .map(
        (b, bi) => `<div class="box-item ${sel && sel.id === b.id ? 'active' : ''}" data-selbox="${b.id}">
          <div class="box-no ${b.recognize ? '' : 'plain'}">${bi + 1}</div>
          <div class="s">${esc(b.label || boxSummary(b))}</div>
          ${b.recognize ? '' : '<span class="pill blue">不识别</span>'}
          <span class="del" data-delbox="${b.id}" style="color:var(--sub)">✕</span>
        </div>`
      )
      .join('')
  }

  if (sel) {
    const idx = boxes.findIndex((b) => b.id === sel.id) + 1
    html += `<div class="hr"></div><h3>框 ${idx} 的设置</h3>`
    html += `<div class="field"><label>名称</label>
      <input type="text" id="bLabel" value="${esc(sel.label)}" placeholder="例如 关闭按钮" /></div>`

    const role = sel.role || 'ACTION'
    html += `<div class="field"><label>这个框用来做什么</label>
      ${BOX_ROLES.map(
        (r) => `<div class="action-opt ${role === r.id ? 'active' : ''}" data-role="${r.id}">
          <div class="t1">${r.cn}</div><div class="t2">${r.hint}</div></div>`
      ).join('')}
      <div class="hint">同一张图上会同时有点的、等的、认的几种框，分开标清楚，导出时也分开写。</div></div>`

    if (role !== 'ACTION') {
      if (role === 'STATE' || role === 'JUDGE') {
        html += `<div class="field"><label>要它出现还是消失</label>
          <select id="bExpect">
            <option value="1" ${sel.expectVisible !== false ? 'selected' : ''}>要它出现</option>
            <option value="0" ${sel.expectVisible === false ? 'selected' : ''}>要它消失</option>
          </select>
          <div class="hint">出现=必须有，消失=必须没有。判定按这块模板画面来。</div></div>`
      }
      html += `<div class="hint">${
        role === 'STATE'
          ? '执行到这一步时检查这块画面，不符合就按失败处理，不会点它。'
          : role === 'JUDGE'
          ? '只作为条件项：别的框的关联动作里可以选它「出现 / 消失」。'
          : '只把这块裁成模板，给关联判定当锚点；不点、不单独判断。'
      }</div>`
    }

    if (role === 'ACTION') {
    html += `<div class="field"><label>这一步做什么</label>`
    html += ACTIONS.map(
      (a) => `<div class="action-opt ${sel.action === a.id ? 'active' : ''}" data-act="${a.id}">
        <div class="t1">${a.cn}</div><div class="t2">${a.hint}</div></div>`
    ).join('')
    html += `</div>`

    if (sel.action === 'LONG_PRESS') {
      html += `<div class="field"><label>按住多久 (ms)</label>
        <input type="number" id="bLong" value="${sel.longPressMs}" step="100" min="200" max="8000" /></div>`
    }
    if (sel.action === 'SWIPE') {
      html += `<div class="field"><label>方向</label>
        <select id="bDir">${SWIPE_DIRS.map((d) => `<option value="${d.id}" ${sel.swipeDir === d.id ? 'selected' : ''}>${d.cn}</option>`).join('')}</select></div>
        <div class="field"><label>滑多远（占短边比例）</label>
        <input type="number" id="bDist" value="${sel.swipeDistance}" step="0.05" min="0.05" max="1" /></div>
        <div class="field"><label>滑多久 (ms)</label>
        <input type="number" id="bDur" value="${sel.swipeDurationMs}" step="50" min="80" max="3000" /></div>`
    }
    if (sel.action === 'INPUT_TEXT') {
      html += `<div class="field"><label>输入内容</label>
        <input type="text" id="bText" value="${esc(sel.inputText)}" /></div>`
    }

    html += `<div class="switch-row">
      <div class="txt">
        <div class="t1">${sel.recognize ? '识别这块区域' : '不识别，只当坐标'}</div>
        <div class="t2">${
          sel.recognize
            ? '会把这块裁成模板，执行时先在屏幕上找它。点按钮、点明显的图标就开着。'
            : '不存模板、不做匹配。点空白收键盘、点屏幕角落这种就关掉——空白图当模板会到处乱匹配。'
        }</div>
      </div>
      <div class="switch ${sel.recognize ? 'on' : ''}" data-switch="recognize"></div>
    </div>`

    html += `<div class="field"><label>动作前先确认画面</label>
      <select id="bWait">
        ${WAIT_MODES.map(
          (w) =>
            `<option value="${w.id}" ${sel.waitMode === w.id ? 'selected' : ''} ${!sel.recognize && w.id !== 'NONE' ? 'disabled' : ''}>${w.cn}</option>`
        ).join('')}
      </select>
      <div class="hint">${
        sel.waitMode === 'APPEAR'
          ? '等到这块画面出现在屏幕上，最多等超时时长'
          : sel.waitMode === 'DISAPPEAR'
          ? '等到这块画面从屏幕上消失，最多等超时时长'
          : '不判断画面，直接干等一段时间'
      }</div></div>`

    if (sel.waitMode !== 'NONE') {
      html += `<div class="field"><label>超时 (ms)</label>
        <input type="number" id="bTimeout" value="${sel.timeoutMs}" step="500" min="500" max="120000" /></div>`
    } else {
      html += `<div class="field"><label>等多久 (ms)</label>
        <input type="number" id="bWaitMs" value="${sel.waitMs}" step="100" min="0" max="30000" /></div>`
    }

    html += `<div class="field"><label>动作前 / 后停顿 (ms)</label>
      <div class="row"><input type="number" id="bPre" value="${sel.preDelayMs}" step="100" min="0" max="10000" />
      <input type="number" id="bPost" value="${sel.postDelayMs}" step="100" min="0" max="10000" /></div>
      <div class="hint">前：动手之前先停一下；后：动完等界面反应</div></div>`

    html += `<div class="field"><label>重复几次</label>
      <input type="number" id="bRepeat" value="${sel.repeat}" step="1" min="1" max="20" /></div>`

    const others = boxes.filter((b) => b.id !== sel.id)
    const link = sel.link
    html += `<div class="field"><label>关联动作</label>`
    if (!sel.recognize) {
      html += `<div class="hint">没开识别，判断不了画面，关联动作用不了。</div>`
    } else {
      html += `<div class="row" style="justify-content:space-between;align-items:center">
        <div class="t1" style="font-size:12px">${link ? '已开启条件关联' : '不关联'}</div>
        <div class="switch ${link ? 'on' : ''}" data-switch="link"></div>
      </div>
      <div class="hint">${
        link
          ? '做完这一步先判断画面；条件成立就按顺序做几个动作，再按「做完之后」决定往哪走。'
          : '点完就往下走，不额外判断。'
      }</div>`

      if (link) {
        const noOf = (id) => boxes.findIndex((x) => x.id === id) + 1
        html += `<label style="margin-top:8px">几条条件怎么组合</label>
          <select id="bLogic">
            ${CONDITION_LOGIC.map(
              (l) => `<option value="${l.id}" ${link.logic === l.id ? 'selected' : ''}>${l.cn} —— ${l.hint}</option>`
            ).join('')}
          </select>`

        html += `<label style="margin-top:8px">条件</label>`
        link.conditions.forEach((c, ci) => {
          html += `<div class="cond-card">
            <div class="row" style="justify-content:space-between;align-items:center">
              <span style="font-size:12px;font-weight:600">条件 ${ci + 1}</span>
              <span class="link-del" data-delcond="${ci}" style="font-size:11px;color:#e23b3b;cursor:pointer">删除</span>
            </div>
            <div class="row" style="margin-top:4px">
              <select data-condbox="${ci}">
                ${boxes
                  .map(
                    (b) =>
                      `<option value="${b.id}" ${c.boxId === b.id ? 'selected' : ''}>框 ${noOf(b.id)}${b.label ? '·' + esc(b.label) : ''}</option>`
                  )
                  .join('')}
              </select>
              <select data-condstate="${ci}">
                <option value="1" ${c.visible ? 'selected' : ''}>要它出现</option>
                <option value="0" ${!c.visible ? 'selected' : ''}>要它消失</option>
              </select>
            </div>
          </div>`
        })
        html += `<button class="btn ghost" id="bAddCond" style="width:100%;margin-top:4px">＋ 加一条条件</button>`

        const acts = linkActions(link)
        html += `<label style="margin-top:8px">条件成立时依次做（按顺序）</label>`
        if (!acts.length) html += `<div class="hint">还没选动作，只做判定</div>`
        acts.forEach((id, ai) => {
          const no = noOf(id)
          html += `<div class="cond-card" style="display:flex;align-items:center;gap:8px">
            <span style="font-size:12px;flex:1">${ai + 1}. ${no > 0 ? '框 ' + no : '（已失效的框）'}</span>
            ${ai > 0 ? `<span class="link-del" data-actup="${ai}" style="font-size:11px;color:var(--sub);cursor:pointer">上移</span>` : ''}
            <span class="link-del" data-delact="${ai}" style="font-size:11px;color:#e23b3b;cursor:pointer">删除</span>
          </div>`
        })
        html += `<select id="bAddAct"><option value="">＋ 加一个动作（选一个框）</option>
          ${others
            .map((b) => `<option value="${b.id}">框 ${noOf(b.id)}${b.label ? '·' + esc(b.label) : ''}</option>`)
            .join('')}
        </select>`

        html += `<label style="margin-top:8px">做完这些之后</label>
          <select id="bOutcome">
            ${LINK_OUTCOMES.map(
              (o) => `<option value="${o.id}" ${(link.outcome || 'CONTINUE') === o.id ? 'selected' : ''}>${o.cn} —— ${o.hint}</option>`
            ).join('')}
          </select>`
        if ((link.outcome || 'CONTINUE') === 'WAIT') {
          html += `<label style="margin-top:8px">停多久 (ms)</label>
            <input type="number" id="bOutcomeWait" value="${link.outcomeWaitMs || 1000}" step="500" min="100" max="60000" />`
        }

        html += `<label style="margin-top:8px">最多判定多久 (ms)</label>
          <input type="number" id="bLinkTimeout" value="${link.timeoutMs}" step="500" min="300" max="60000" />`

        const selfNo = noOf(sel.id)
        html += `<div class="hint">${esc(linkDescribe(link, noOf, selfNo))}</div>`
      }
    }
    html += `</div>`

    }

    html += `<button class="btn danger" id="bDelete" style="width:100%;margin-top:6px">删除这个框</button>`
  }

  el('#panel').innerHTML = html
  bindPanel(f, i, sel)
}

/** 原地删框：画布持有的是同一个数组，换成新数组会让后续画的框写进旧数组了 */
function removeBoxInPlace(step, id) {
  const idx = step.boxes.findIndex((b) => b.id === id)
  if (idx >= 0) step.boxes.splice(idx, 1)
}

function bindPanel(f, i, sel) {
  const step = f.steps[i]
  const p = el('#panel')

  el('#pNote')?.addEventListener('input', (e) => {
    step.note = e.target.value
    touch(f)
  })
  el('#pState')?.addEventListener('input', (e) => {
    step.stateLabel = e.target.value
    touch(f)
  })

  p.querySelectorAll('[data-selbox]').forEach((node) => {
    node.addEventListener('click', (e) => {
      if (e.target.closest('[data-delbox]')) return
      S.edit.boxId = node.dataset.selbox
      renderPanel(f, i)
      drawCanvas()
    })
  })
  p.querySelectorAll('[data-delbox]').forEach((node) => {
    node.addEventListener('click', (e) => {
      e.stopPropagation()
      removeBoxInPlace(step, node.dataset.delbox)
      if (S.edit.boxId === node.dataset.delbox) S.edit.boxId = null
      touch(f)
      renderPanel(f, i)
      drawCanvas()
    })
  })

  if (!sel) return

  const set = (patch) => {
    Object.assign(sel, patch)
    touch(f)
    renderPanel(f, i)
    drawCanvas()
  }

  el('#bLabel')?.addEventListener('input', (e) => {
    sel.label = e.target.value
    touch(f)
    drawCanvas()
  })
  el('#bLong')?.addEventListener('input', (e) => set({ longPressMs: +e.target.value || 800 }))
  el('#bDir')?.addEventListener('change', (e) => set({ swipeDir: e.target.value }))
  el('#bDist')?.addEventListener('input', (e) => set({ swipeDistance: +e.target.value || 0.35 }))
  el('#bDur')?.addEventListener('input', (e) => set({ swipeDurationMs: +e.target.value || 300 }))
  el('#bText')?.addEventListener('input', (e) => {
    sel.inputText = e.target.value
    touch(f)
  })
  el('#bWait')?.addEventListener('change', (e) => set({ waitMode: e.target.value }))
  el('#bTimeout')?.addEventListener('input', (e) => set({ timeoutMs: +e.target.value || 8000 }))
  el('#bWaitMs')?.addEventListener('input', (e) => set({ waitMs: +e.target.value || 0 }))
  el('#bPre')?.addEventListener('input', (e) => set({ preDelayMs: +e.target.value || 0 }))
  el('#bPost')?.addEventListener('input', (e) => set({ postDelayMs: +e.target.value || 0 }))
  el('#bRepeat')?.addEventListener('input', (e) => set({ repeat: Math.max(1, +e.target.value || 1) }))
  el('#bLogic')?.addEventListener('change', (e) => {
    sel.link.logic = e.target.value
    touch(f)
    renderPanel(f, i)
  })
  p.querySelectorAll('[data-condbox]').forEach((node) =>
    node.addEventListener('change', (e) => {
      sel.link.conditions[+node.dataset.condbox].boxId = e.target.value
      touch(f)
      renderPanel(f, i)
    })
  )
  p.querySelectorAll('[data-condstate]').forEach((node) =>
    node.addEventListener('change', (e) => {
      sel.link.conditions[+node.dataset.condstate].visible = e.target.value === '1'
      touch(f)
      renderPanel(f, i)
    })
  )
  p.querySelectorAll('[data-delcond]').forEach((node) =>
    node.addEventListener('click', () => {
      sel.link.conditions.splice(+node.dataset.delcond, 1)
      touch(f)
      renderPanel(f, i)
    })
  )
  el('#bAddCond')?.addEventListener('click', () => {
    const all = step.boxes.filter(boxValid)
    const used = new Set(sel.link.conditions.map((c) => c.boxId))
    const next = all.find((b) => !used.has(b.id)) || all[0]
    if (!next) return
    sel.link.conditions.push({ boxId: next.id, visible: true })
    touch(f)
    renderPanel(f, i)
  })
  el('#bAddAct')?.addEventListener('change', (e) => {
    if (!e.target.value) return
    sel.link.thenBoxIds = linkActions(sel.link).concat(e.target.value)
    delete sel.link.thenBoxId
    delete sel.link.stopOnly
    touch(f)
    renderPanel(f, i)
  })
  p.querySelectorAll('[data-delact]').forEach((node) =>
    node.addEventListener('click', () => {
      const list = linkActions(sel.link)
      list.splice(+node.dataset.delact, 1)
      sel.link.thenBoxIds = list
      delete sel.link.thenBoxId
      touch(f)
      renderPanel(f, i)
    })
  )
  p.querySelectorAll('[data-actup]').forEach((node) =>
    node.addEventListener('click', () => {
      const ai = +node.dataset.actup
      const list = linkActions(sel.link)
      const v = list.splice(ai, 1)[0]
      list.splice(ai - 1, 0, v)
      sel.link.thenBoxIds = list
      touch(f)
      renderPanel(f, i)
    })
  )
  el('#bOutcome')?.addEventListener('change', (e) => {
    sel.link.outcome = e.target.value
    touch(f)
    renderPanel(f, i)
  })
  el('#bOutcomeWait')?.addEventListener('input', (e) => {
    sel.link.outcomeWaitMs = Math.min(60000, Math.max(100, +e.target.value || 1000))
  })
  el('#bLinkTimeout')?.addEventListener('input', (e) => {
    sel.link.timeoutMs = Math.min(60000, Math.max(300, +e.target.value || 5000))
    touch(f)
    renderPanel(f, i)
  })

  p.querySelectorAll('[data-role]').forEach((node) => {
    node.addEventListener('click', () => {
      const next = node.dataset.role
      sel.role = next
      if (next !== 'ACTION') {
        sel.recognize = true
        sel.waitMode = 'NONE'
        sel.link = null
      }
      touch(f)
      renderPanel(f, i)
      drawCanvas()
    })
  })

  el('#bExpect')?.addEventListener('change', (e) => {
    sel.expectVisible = e.target.value === '1'
    touch(f)
    renderPanel(f, i)
  })

  p.querySelectorAll('[data-act]').forEach((node) => {
    node.addEventListener('click', () => set({ action: node.dataset.act }))
  })

  p.querySelector('[data-switch="recognize"]')?.addEventListener('click', () => {
    const next = !sel.recognize
    set({
      recognize: next,
      waitMode: next ? sel.waitMode : 'NONE',
      link: next ? sel.link : null,
    })
  })

  p.querySelector('[data-switch="link"]')?.addEventListener('click', () => {
    if (sel.link) {
      sel.link = null
    } else {
      const boxesNow = step.boxes.filter(boxValid)
      const other = boxesNow.find((b) => b.id !== sel.id)
      sel.link = newLink(sel.id, other ? other.id : '', sel.timeoutMs)
    }
    touch(f)
    renderPanel(f, i)
  })

  el('#bDelete')?.addEventListener('click', () => {
    removeBoxInPlace(step, sel.id)
    S.edit.boxId = null
    touch(f)
    renderPanel(f, i)
    drawCanvas()
  })
}

// ---------------- 画布 ----------------
let cvState = null

async function mountCanvas(f, i) {
  const step = f.steps[i]
  if (editorCleanup) editorCleanup()
  const canvas = el('#cv')
  const wrap = el('#canvasWrap')
  const dpr = window.devicePixelRatio || 1

  const bmp = await imageBitmapOf(step.imageKey)
  if (!bmp) {
    el('#cvTip').textContent = '这张图读不出来'
    return
  }

  const st = {
    canvas,
    wrap,
    dpr,
    bmp,
    step,
    feature: f,
    boxes: step.boxes,
    drag: null,
    pan: null,
    hover: null,
  }
  cvState = st

  const baseRect = () => {
    const w = wrap.clientWidth
    const h = wrap.clientHeight
    const s = Math.min(w / bmp.width, h / bmp.height)
    const dw = bmp.width * s
    const dh = bmp.height * s
    return { left: (w - dw) / 2, top: (h - dh) / 2, width: dw, height: dh }
  }
  const viewRect = () => {
    const b = baseRect()
    const z = S.edit.zoom
    const w = b.width * z
    const h = b.height * z
    return {
      left: b.left + (b.width - w) / 2 + S.edit.ox,
      top: b.top + (b.height - h) / 2 + S.edit.oy,
      width: w,
      height: h,
    }
  }
  // 先挂到 st 上再初始化尺寸：ResizeObserver 首次回调会立刻调用 drawCanvas
  st.baseRect = baseRect
  st.viewRect = viewRect

  const resize = () => {
    const w = wrap.clientWidth
    const h = wrap.clientHeight
    canvas.width = Math.round(w * dpr)
    canvas.height = Math.round(h * dpr)
    canvas.style.width = w + 'px'
    canvas.style.height = h + 'px'
    drawCanvas()
  }
  const ro = new ResizeObserver(resize)
  ro.observe(wrap)
  resize()

  const toNorm = (px, py) => {
    const r = viewRect()
    return {
      x: Math.max(0, Math.min(1, (px - r.left) / r.width)),
      y: Math.max(0, Math.min(1, (py - r.top) / r.height)),
    }
  }
  const toScreen = (nx, ny) => {
    const r = viewRect()
    return { x: r.left + nx * r.width, y: r.top + ny * r.height }
  }

  const pos = (e) => {
    const rect = canvas.getBoundingClientRect()
    return { x: e.clientX - rect.left, y: e.clientY - rect.top }
  }

  const onDown = (e) => {
    if (e.button === 2) {
      st.pan = { x: e.clientX, y: e.clientY, ox: S.edit.ox, oy: S.edit.oy }
      e.preventDefault()
      return
    }
    if (e.button !== 0) return
    const p = pos(e)
    // 点中已有框 → 选中
    const hit = [...st.boxes].reverse().find((b) => {
      if (!boxValid(b)) return false
      const a = toScreen(Math.min(b.x0, b.x1), Math.min(b.y0, b.y1))
      const c = toScreen(Math.max(b.x0, b.x1), Math.max(b.y0, b.y1))
      return p.x >= a.x && p.x <= c.x && p.y >= a.y && p.y <= c.y
    })
    if (hit) {
      S.edit.boxId = hit.id
      renderPanel(f, i)
      drawCanvas()
      return
    }
    st.drag = { start: toNorm(p.x, p.y), end: toNorm(p.x, p.y), moved: false }
    S.edit.boxId = null
    renderPanel(f, i)
    drawCanvas()
  }

  const onMove = (e) => {
    if (st.pan) {
      S.edit.ox = st.pan.ox + (e.clientX - st.pan.x)
      S.edit.oy = st.pan.oy + (e.clientY - st.pan.y)
      drawCanvas()
      return
    }
    if (!st.drag) return
    const p = pos(e)
    st.drag.end = toNorm(p.x, p.y)
    st.drag.moved = true
    drawCanvas()
  }

  const onUp = (e) => {
    if (st.pan) {
      st.pan = null
      return
    }
    if (!st.drag) return
    const d = st.drag
    st.drag = null
    if (d.moved) {
      const b = boxNorm(newBox(d.start.x, d.start.y, d.end.x, d.end.y))
      if (boxValid(b)) {
        st.boxes.push(b)
        S.edit.boxId = b.id
        touch(f)
        renderPanel(f, i)
      }
    }
    drawCanvas()
  }

  const onWheel = (e) => {
    e.preventDefault()
    const p = pos(e)
    const before = viewRect()
    const nx = (p.x - before.left) / before.width
    const ny = (p.y - before.top) / before.height
    const next = Math.max(1, Math.min(8, S.edit.zoom * (e.deltaY < 0 ? 1.12 : 1 / 1.12)))
    S.edit.zoom = next
    const b = baseRect()
    // 让鼠标下的那个点保持不动
    const cx = b.left + b.width / 2
    const cy = b.top + b.height / 2
    S.edit.ox = p.x - cx - (nx - 0.5) * b.width * next
    S.edit.oy = p.y - cy - (ny - 0.5) * b.height * next
    clampPan()
    drawCanvas()
  }

  function clampPan() {
    const b = baseRect()
    const w = b.width * S.edit.zoom
    const h = b.height * S.edit.zoom
    const maxX = Math.max(0, (w - wrap.clientWidth) / 2)
    const maxY = Math.max(0, (h - wrap.clientHeight) / 2)
    S.edit.ox = Math.max(-maxX, Math.min(maxX, S.edit.ox))
    S.edit.oy = Math.max(-maxY, Math.min(maxY, S.edit.oy))
  }

  const onCtx = (e) => e.preventDefault()

  canvas.addEventListener('mousedown', onDown)
  window.addEventListener('mousemove', onMove)
  window.addEventListener('mouseup', onUp)
  canvas.addEventListener('wheel', onWheel, { passive: false })
  canvas.addEventListener('contextmenu', onCtx)

  st.cleanup = () => {
    ro.disconnect()
    canvas.removeEventListener('mousedown', onDown)
    window.removeEventListener('mousemove', onMove)
    window.removeEventListener('mouseup', onUp)
    canvas.removeEventListener('wheel', onWheel)
    canvas.removeEventListener('contextmenu', onCtx)
    // 不主动 close ImageBitmap：并发重挂时会话到已被关闭的位图，导致画布直接报错。
    // 交给 GC 回收即可。
  }
  editorCleanup = () => {
    if (cvState === st) cvState = null
    st.cleanup()
  }

  drawCanvas()
}

function drawCanvas() {
  const st = cvState
  if (!st) return
  const { canvas, dpr, bmp, step } = st
  const ctx = canvas.getContext('2d')
  const W = canvas.width / dpr
  const H = canvas.height / dpr
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  ctx.clearRect(0, 0, W, H)

  const r = st.viewRect()
  ctx.imageSmoothingQuality = 'high'
  try {
    ctx.drawImage(bmp, r.left, r.top, r.width, r.height)
  } catch (err) {
    // 位图已失效：留个提示，不把异常抛给手势逻辑
    const tip = document.getElementById('cvTip')
    if (tip) tip.textContent = '这张图加载失败了，重新进入这一步试试'
    return
  }

  const boxes = step.boxes.filter(boxValid)
  boxes.forEach((b, i) => {
    const a = st.viewRect()
    const x = a.left + Math.min(b.x0, b.x1) * a.width
    const y = a.top + Math.min(b.y0, b.y1) * a.height
    const w = Math.abs(b.x1 - b.x0) * a.width
    const h = Math.abs(b.y1 - b.y0) * a.height
    const active = b.id === S.edit.boxId
    ctx.lineWidth = active ? 3.5 : 2.5
    ctx.strokeStyle = b.recognize ? '#ff3b30' : '#3a7afe'
    ctx.strokeRect(x, y, w, h)

    const badge = 22
    ctx.fillStyle = b.recognize ? '#ff3b30' : '#3a7afe'
    ctx.fillRect(x, y, badge, badge)
    ctx.fillStyle = '#fff'
    ctx.font = '600 13px system-ui'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillText(String(i + 1), x + badge / 2, y + badge / 2 + 0.5)
  })

  if (st.drag) {
    const a = st.viewRect()
    const x1 = a.left + Math.min(st.drag.start.x, st.drag.end.x) * a.width
    const y1 = a.top + Math.min(st.drag.start.y, st.drag.end.y) * a.height
    const x2 = a.left + Math.max(st.drag.start.x, st.drag.end.x) * a.width
    const y2 = a.top + Math.max(st.drag.start.y, st.drag.end.y) * a.height
    ctx.setLineDash([6, 4])
    ctx.strokeStyle = '#ff3b30'
    ctx.lineWidth = 2
    ctx.strokeRect(x1, y1, x2 - x1, y2 - y1)
    ctx.setLineDash([])
  }
}

// ---------------- 导出 ----------------
async function doExport(list) {
  if (S.exporting) return
  const features = list.filter((x) => x.steps.length)
  if (!features.length) return toast('这些功能里还没有步骤')
  S.exporting = true
  const oldTop = el('#topActions').innerHTML
  el('#topActions').innerHTML = `<span style="font-size:12px;color:var(--sub)">打包中…</span>`
  try {
    const bytes = await buildZip(features, (msg, pct) => {
      el('#topActions').innerHTML = `<span style="font-size:12px;color:var(--sub)">${msg} ${Math.round(pct * 100)}%</span>`
    })
    const stamp = new Date()
    const name = `FrameSteps_${features.length === 1 ? prefixOf(features[0].name) : 'batch'}_${stamp
      .toISOString()
      .slice(0, 10)}.zip`
    const r = await window.api.saveZip(name, bytes)
    if (r.ok) {
      toast(`已导出：${r.path}`)
      setTimeout(() => window.api.reveal(r.path), 600)
    } else if (!r.canceled) {
      toast('导出失败：' + (r.error || '未知错误'))
    }
  } catch (e) {
    console.error(e)
    toast('导出出错：' + (e.message || e))
  } finally {
    S.exporting = false
    el('#topActions').innerHTML = oldTop
    renderTop()
  }
}

// ---------------- 弹窗 ----------------
function askText(title, defaultValue = '') {
  return new Promise((res) => {
    const mask = el('#modalMask')
    mask.innerHTML = `<div class="modal">
      <h3>${esc(title)}</h3>
      <input type="text" id="mInput" value="${esc(defaultValue)}" />
      <div class="actions">
        <button class="btn" id="mCancel">取消</button>
        <button class="btn primary" id="mOk">确定</button>
      </div>
    </div>`
    mask.classList.add('show')
    const input = el('#mInput')
    input.focus()
    input.select()
    const close = (v) => {
      mask.classList.remove('show')
      mask.innerHTML = ''
      res(v)
    }
    el('#mCancel').onclick = () => close(null)
    el('#mOk').onclick = () => close(input.value)
    input.onkeydown = (e) => {
      if (e.key === 'Enter') close(input.value)
      if (e.key === 'Escape') close(null)
    }
  })
}

/** 上一步没触发时怎么办：选择 + 等待时长 + 次数 */
function askPolicy(current, variantCount) {
  const cur = Object.assign({}, DEFAULT_POLICY, current || {})
  const n = variantCount || 2
  return new Promise((res) => {
    const mask = el('#modalMask')
    const draw = () => {
      mask.innerHTML = `<div class="modal" style="width:460px">
        <h3>这 ${n} 张图都没认出来时</h3>
        <div class="hint" style="margin:-6px 0 6px">这个位置关联了 ${n} 张图。执行到这里时，如果 ${n} 张一张都没在画面上匹配到，就按下面选的来。</div>
        <div class="hint" style="margin:0 0 10px">只影响这一组图整体。框里的「等出现 / 等消失」是单个框自己的识别时间，和这里不冲突。</div>
        <div id="mRoles">
          ${MISS_POLICIES.map(
            (p) => `<div class="action-opt ${cur.onMiss === p.id ? 'active' : ''}" data-miss="${p.id}">
              <div class="t1">${p.cn}</div><div class="t2">${p.hint}</div></div>`
          ).join('')}
        </div>
        ${
          cur.onMiss === 'WAIT_RETRY' || cur.onMiss === 'RETRY_PREV'
            ? `<div class="field" style="margin-top:12px"><label>隔多久重找一次 (ms)</label>
                 <input type="number" id="mWait" value="${cur.waitMs}" step="500" min="200" max="60000" /></div>
               <div class="field"><label>最多找几次</label>
                 <input type="number" id="mRetry" value="${cur.retries}" step="1" min="0" max="10" /></div>`
            : `<div class="hint" style="margin-top:10px">这个策略不等待，直接按选择处理。</div>`
        }
        <div class="hint" style="margin-top:6px">现在：${policySummary(cur)}</div>
        <div class="actions">
          <button class="btn" id="mCancel">取消</button>
          <button class="btn primary" id="mOk">保存</button>
        </div>
      </div>`
      mask.classList.add('show')
      mask.querySelectorAll('[data-miss]').forEach((n) =>
        n.addEventListener('click', () => {
          cur.onMiss = n.dataset.miss
          draw()
        })
      )
      el('#mWait')?.addEventListener('input', (e) => {
        cur.waitMs = Math.max(200, Math.min(60000, +e.target.value || 0))
      })
      el('#mRetry')?.addEventListener('input', (e) => {
        cur.retries = Math.max(0, Math.min(10, +e.target.value || 0))
      })
      el('#mCancel').onclick = () => close(null)
      el('#mOk').onclick = () => close(Object.assign({}, cur))
    }
    const close = (v) => {
      mask.classList.remove('show')
      mask.innerHTML = ''
      res(v)
    }
    draw()
  })
}

// ---------------- 功能判定 / 功能内分组 ----------------
function openFeaturePanel(f) {
  ensureFeatureExtra(f)
  const draft = JSON.parse(JSON.stringify(f.judge || newJudge()))
  let tab = 'judge'
  let sections = JSON.parse(JSON.stringify(f.sections || []))

  const steps = f.steps || []
  const stepOptions = (sel) =>
    steps
      .map((st, i) => `<option value="${st.id}" ${st.id === sel ? 'selected' : ''}>第 ${i + 1} 步 · ${esc(st.stateLabel || st.note || '未命名')}</option>`)
      .join('')
  const boxOptions = (st, sel) => {
    if (!st) return ''
    return st.boxes
      .filter(boxValid)
      .map((b, bi) => `<option value="${b.id}" ${b.id === sel ? 'selected' : ''}>框 ${bi + 1} · ${esc(boxSummary(b))}</option>`)
      .join('')
  }
  const groupOptions = (sel) =>
    sections.map((sec) => `<option value="${sec.id}" ${sec.id === sel ? 'selected' : ''}>${esc(sec.name)}</option>`).join('')
  const featOptions = (sel) =>
    (S.features || [])
      .filter((x) => x.id !== f.id)
      .map((x) => `<option value="${x.id}" ${x.id === sel ? 'selected' : ''}>${esc(x.name)}</option>`)
      .join('')

  const condRow = (c, i) => {
    const kind = c.kind || 'STEP_OK'
    const st = steps.find((x) => x.id === c.stepId)
    let target = ''
    if (kind === 'STEP_OK') {
      target = `<select data-c="step" data-i="${i}"><option value="">选择步骤</option>${stepOptions(c.stepId)}</select>`
    } else if (kind === 'BOX_STATE') {
      target =
        `<select data-c="step" data-i="${i}"><option value="">选择步骤</option>${stepOptions(c.stepId)}</select>` +
        `<select data-c="box" data-i="${i}">${boxOptions(st, c.boxId) || '<option value="">先选步骤</option>'}</select>` +
        `<select data-c="visible" data-i="${i}">
           <option value="1" ${c.visible !== false ? 'selected' : ''}>出现</option>
           <option value="0" ${c.visible === false ? 'selected' : ''}>不出现</option>
         </select>`
    } else if (kind === 'GROUP_OK') {
      target = `<select data-c="section" data-i="${i}"><option value="">选择分组</option>${groupOptions(c.sectionId)}</select>`
    } else {
      target = `<select data-c="feature" data-i="${i}"><option value="">选择功能</option>${featOptions(c.featureId)}</select>`
    }
    return `<div class="cond-row" data-row="${i}">
      <select data-c="kind" data-i="${i}">
        ${JUDGE_KINDS.map((k) => `<option value="${k.id}" ${k.id === kind ? 'selected' : ''}>${k.cn}</option>`).join('')}
      </select>
      ${target}
      <span class="del" data-delcond="${i}">删除</span>
    </div>`
  }

  const draw = () => {
    const mask = el('#modalMask')
    const logicHint = (JUDGE_LOGIC.find((x) => x.id === draft.logic) || JUDGE_LOGIC[0]).hint
    const lastCond = draft.conditions[draft.conditions.length - 1] || {}
    const kindHint = (JUDGE_KINDS.find((k) => k.id === lastCond.kind) || JUDGE_KINDS[0]).hint
    mask.innerHTML = `<div class="modal" style="width:560px;max-height:86vh;overflow:auto">
      <h3>「${esc(f.name)}」的判定</h3>
      <div class="tabs">
        <span class="tab ${tab === 'judge' ? 'on' : ''}" data-tab="judge">功能判定</span>
        <span class="tab ${tab === 'sections' ? 'on' : ''}" data-tab="sections">功能内分组</span>
      </div>
      ${
        tab === 'judge'
          ? `
        <div class="hint" style="margin:8px 0 10px">这里管的是「整条功能算不算跑成了」，写脚本时直接读这段判断。和每个框自己的「等出现 / 等消失」不冲突：那些是框的识别时间，这里是功能级门槛。</div>
        <div class="row-between">
          <div><b style="font-size:13px">启用功能判定</b><div class="hint" style="margin-top:2px">关掉就只看步骤能不能走完</div></div>
          <button class="btn mini ${draft.enabled ? 'primary' : ''}" id="fToggle">${draft.enabled ? '已启用' : '未启用'}</button>
        </div>
        ${
          draft.enabled
            ? `
        <div class="field" style="margin-top:14px"><label>什么时候判</label>
          <div class="opt-row">
            ${JUDGE_TIMING.map(
              (t) => `<span class="chip ${draft.timing === t.id ? 'on' : ''}" data-timing="${t.id}" title="${t.hint}">${t.cn}</span>`
            ).join('')}
          </div>
          <div class="hint" style="margin-top:6px">${(JUDGE_TIMING.find((t) => t.id === draft.timing) || JUDGE_TIMING[1]).hint}</div>
        </div>
        <div class="field"><label>条件怎么组合</label>
          <div class="opt-row">
            ${JUDGE_LOGIC.map(
              (l) => `<span class="chip ${draft.logic === l.id ? 'on' : ''}" data-logic="${l.id}" title="${l.hint}">${l.cn}</span>`
            ).join('')}
          </div>
          <div class="hint" style="margin-top:6px">${logicHint}</div>
        </div>
        ${
          draft.logic === 'MIN'
            ? `<div class="field"><label>至少几条成立</label><input type="number" id="fMin" value="${draft.minCount}" min="1" max="20" step="1" /></div>`
            : ''
        }
        <div class="field"><label>条件（${draft.conditions.length} 条）</label>
          ${draft.conditions.map(condRow).join('') || '<div class="hint">还没有条件，点下面「加一条」。</div>'}
          <div class="hint" style="margin-top:4px">${kindHint}</div>
          <button class="btn mini" id="fAddCond" style="margin-top:8px">加一条</button>
        </div>
        <div class="field"><label>最多等多久 (ms)</label>
          <input type="number" id="fTimeout" value="${draft.timeoutMs}" min="0" max="120000" step="500" />
          <div class="hint" style="margin-top:4px">条件要等画面出现时，最多等这么久；超过就按不通过处理。</div>
        </div>
        <div class="field"><label>不通过怎么办</label>
          <div class="opt-row">
            ${JUDGE_FAIL.map(
              (x) => `<span class="chip ${draft.onFail === x.id ? 'on' : ''}" data-fail="${x.id}" title="${x.hint}">${x.cn}</span>`
            ).join('')}
          </div>
          <div class="hint" style="margin-top:6px">${(JUDGE_FAIL.find((x) => x.id === draft.onFail) || JUDGE_FAIL[0]).hint}</div>
        </div>
        ${
          draft.onFail === 'RETRY_FEATURE'
            ? `<div class="field"><label>最多重跑几次</label><input type="number" id="fRetries" value="${draft.retries}" min="0" max="10" step="1" /></div>`
            : ''
        }
        <div class="hint" style="margin-top:8px">现在：${judgeSummary(draft, f)}</div>`
            : '<div class="hint" style="margin:10px 0">没启用功能判定，这条功能只要步骤能走完就算过。</div>'
        }`
          : `
        <div class="hint" style="margin:8px 0 10px">分组只是把步骤归堆，方便看、方便判定（上面可以选「某个分组通过」当条件）。这里的分组和「关联为变体」不是一回事：变体是同一位置的多张图，分组是流程里的段落。</div>
        <div class="field"><label>已有分组</label>
          ${
            sections.length
              ? sections
                  .map(
                    (sec, i) =>
                      `<div class="cond-row"><span style="flex:1">${esc(sec.name)}<span class="hint" style="margin-left:6px">${steps.filter((st) => st.sectionId === sec.id).length} 步</span></span>
                       <span data-rename="${i}">改名</span><span class="del" data-delsec="${i}">删除</span></div>`
                  )
                  .join('')
              : '<div class="hint">还没有分组</div>'
          }
          <button class="btn mini" id="fAddSec" style="margin-top:8px">新建分组</button>
        </div>
        <div class="field"><label>每步归到哪个分组</label>
          ${
            steps.length
              ? steps
                  .map(
                    (st, i) =>
                      `<div class="cond-row"><span style="flex:1">第 ${i + 1} 步 · ${esc(st.stateLabel || st.note || '未命名')}</span>
                        <select data-sec="${i}"><option value="">不分组</option>${groupOptions(st.sectionId)}</select></div>`
                  )
                  .join('')
              : '<div class="hint">还没有步骤</div>'
          }
        </div>`
      }
      <div class="actions">
        <button class="btn" id="mCancel">取消</button>
        <button class="btn primary" id="mOk">保存</button>
      </div>
    </div>`
    mask.classList.add('show')

    mask.querySelectorAll('[data-tab]').forEach((n) =>
      n.addEventListener('click', () => {
        tab = n.dataset.tab
        draw()
      })
    )
    el('#fToggle')?.addEventListener('click', () => {
      draft.enabled = !draft.enabled
      draw()
    })
    mask.querySelectorAll('[data-timing]').forEach((n) =>
      n.addEventListener('click', () => {
        draft.timing = n.dataset.timing
        draw()
      })
    )
    mask.querySelectorAll('[data-logic]').forEach((n) =>
      n.addEventListener('click', () => {
        draft.logic = n.dataset.logic
        draw()
      })
    )
    mask.querySelectorAll('[data-fail]').forEach((n) =>
      n.addEventListener('click', () => {
        draft.onFail = n.dataset.fail
        draw()
      })
    )
    el('#fMin')?.addEventListener('input', (e) => {
      draft.minCount = Math.max(1, +e.target.value || 1)
    })
    el('#fRetries')?.addEventListener('input', (e) => {
      draft.retries = Math.max(0, +e.target.value || 0)
    })
    el('#fTimeout')?.addEventListener('input', (e) => {
      draft.timeoutMs = Math.max(0, +e.target.value || 0)
    })
    el('#fAddCond')?.addEventListener('click', () => {
      draft.conditions.push({ kind: 'STEP_OK', stepId: '', boxId: '', visible: true, sectionId: '', featureId: '' })
      draw()
    })
    mask.querySelectorAll('[data-delcond]').forEach((n) =>
      n.addEventListener('click', () => {
        draft.conditions.splice(+n.dataset.delcond, 1)
        draw()
      })
    )
    mask.querySelectorAll('select[data-c]').forEach((sel) =>
      sel.addEventListener('change', () => {
        const i = +sel.dataset.i
        const c = draft.conditions[i]
        if (sel.dataset.c === 'kind') {
          c.kind = sel.value
          c.stepId = ''
          c.boxId = ''
        } else if (sel.dataset.c === 'step') {
          c.stepId = sel.value
          const st = steps.find((x) => x.id === sel.value)
          c.boxId = st ? (st.boxes.filter(boxValid)[0] || {}).id || '' : ''
        } else if (sel.dataset.c === 'box') c.boxId = sel.value
        else if (sel.dataset.c === 'visible') c.visible = sel.value === '1'
        else if (sel.dataset.c === 'section') c.sectionId = sel.value
        else if (sel.dataset.c === 'feature') {
          c.featureId = sel.value
          const other = S.features.find((x) => x.id === sel.value)
          c.featureName = other ? other.name : ''
        }
        draw()
      })
    )
    el('#fAddSec')?.addEventListener('click', async () => {
      const name = await askText('分组名（比如「开局」「点进副本」）', `分组 ${sections.length + 1}`)
      if (!name) return draw()
      sections.push({ id: 's' + Math.random().toString(36).slice(2, 8), name: name.trim() })
      draw()
    })
    mask.querySelectorAll('[data-rename]').forEach((n) =>
      n.addEventListener('click', async () => {
        const i = +n.dataset.rename
        const name = await askText('分组名', sections[i].name)
        if (name) sections[i].name = name.trim()
        draw()
      })
    )
    mask.querySelectorAll('[data-delsec]').forEach((n) =>
      n.addEventListener('click', async () => {
        const i = +n.dataset.delsec
        const sec = sections[i]
        if (!(await askConfirm(`删除分组「${sec.name}」？里面的步骤会变成不分组。`))) return draw()
        steps.forEach((st) => {
          if (st.sectionId === sec.id) st.sectionId = ''
        })
        draft.conditions.forEach((c) => {
          if (c.kind === 'GROUP_OK' && c.sectionId === sec.id) c.sectionId = ''
        })
        sections.splice(i, 1)
        draw()
      })
    )
    mask.querySelectorAll('select[data-sec]').forEach((sel) =>
      sel.addEventListener('change', () => {
        steps[+sel.dataset.sec].sectionId = sel.value
      })
    )
    el('#mCancel').onclick = () => {
      mask.classList.remove('show')
      mask.innerHTML = ''
    }
    el('#mOk').onclick = () => {
      f.judge = draft
      f.sections = sections
      touch(f)
      scheduleSave()
      mask.classList.remove('show')
      mask.innerHTML = ''
      renderAll()
      toast(draft.enabled ? '判定已保存' : '已关闭功能判定')
    }
  }
  draw()
}

function askConfirm(text) {
  return new Promise((res) => {
    const mask = el('#modalMask')
    mask.innerHTML = `<div class="modal">
      <h3>${esc(text)}</h3>
      <div class="actions">
        <button class="btn" id="mCancel">取消</button>
        <button class="btn primary" id="mOk">确定</button>
      </div>
    </div>`
    mask.classList.add('show')
    const close = (v) => {
      mask.classList.remove('show')
      mask.innerHTML = ''
      res(v)
    }
    el('#mCancel').onclick = () => close(false)
    el('#mOk').onclick = () => close(true)
  })
}

// ---------------- 全局事件 ----------------
function bindGlobal() {
  document.addEventListener('click', async (e) => {
    const pick = e.target.closest('[data-pick]')
    if (pick) {
      e.stopPropagation()
      const id = pick.dataset.pick
      if (S.picked.has(id)) S.picked.delete(id)
      else S.picked.add(id)
      renderSidebar()
      renderTop()
      return
    }
    const open = e.target.closest('[data-open]')
    if (open) {
      S.currentId = open.dataset.open
      S.stepPick.clear()
      S.view = { name: 'detail' }
      renderAll()
      return
    }
    if (e.target.id === 'btnNew') {
      const name = await askText('新功能叫什么？', '启动')
      if (!name) return
      const f = newFeature(name.trim() || '未命名功能')
      S.features.unshift(f)
      S.currentId = f.id
      S.view = { name: 'detail' }
      scheduleSave()
      renderAll()
      toast('功能建好了，接着导入图片或抽帧')
    }
  })

  window.addEventListener('keydown', (e) => {
    if (S.view.name !== 'editor') return
    if (e.key === 'Escape') {
      S.view = { name: 'detail' }
      renderAll()
    }
  })
}

// ---------------- 启动 ----------------
async function boot() {
  await loadDB()
  bindGlobal()
  await initVersion()
  S.currentId = S.features[0]?.id || null
  S.view = { name: S.currentId ? 'detail' : 'empty' }
  renderAll()
}

boot()
