/* 抽帧框选 · 数据层：IndexedDB 图片库、功能库读写、拼音命名、zip 导出 */

// ---------------- IndexedDB ----------------
const IMG = {
  db: null,
  open() {
    if (this.db) return Promise.resolve(this.db)
    return new Promise((res, rej) => {
      const req = indexedDB.open('framestep', 1)
      req.onupgradeneeded = () => {
        const db = req.result
        if (!db.objectStoreNames.contains('imgs')) db.createObjectStore('imgs')
      }
      req.onsuccess = () => {
        this.db = req.result
        res(this.db)
      }
      req.onerror = () => rej(req.error)
    })
  },
  async tx(mode) {
    const db = await this.open()
    return db.transaction('imgs', mode).objectStore('imgs')
  },
  async put(key, blob) {
    const store = await this.tx('readwrite')
    return new Promise((res, rej) => {
      const r = store.put(blob, key)
      r.onsuccess = () => res(key)
      r.onerror = () => rej(r.error)
    })
  },
  async get(key) {
    const store = await this.tx('readonly')
    return new Promise((res, rej) => {
      const r = store.get(key)
      r.onsuccess = () => res(r.result || null)
      r.onerror = () => rej(r.error)
    })
  },
  async del(key) {
    const store = await this.tx('readwrite')
    return new Promise((res) => {
      const r = store.delete(key)
      r.onsuccess = () => res()
      r.onerror = () => res()
    })
  },
  async keys() {
    const store = await this.tx('readonly')
    return new Promise((res) => {
      const r = store.getAllKeys()
      r.onsuccess = () => res(r.result || [])
      r.onerror = () => res([])
    })
  },
}

// 缩略图 / 预览用的 objectURL 缓存
const URL_CACHE = new Map()
async function imageUrl(key) {
  if (!key) return null
  if (URL_CACHE.has(key)) return URL_CACHE.get(key)
  const blob = await IMG.get(key)
  if (!blob) return null
  const url = URL.createObjectURL(blob)
  URL_CACHE.set(key, url)
  return url
}
async function imageBlob(key) {
  return IMG.get(key)
}
async function imageBitmapOf(key) {
  const blob = await IMG.get(key)
  if (!blob) return null
  try {
    return await createImageBitmap(blob)
  } catch {
    return null
  }
}

// ---------------- 模型 ----------------
const BOX_ROLES = [
  { id: 'ACTION', cn: '动作', hint: '点它 / 长按 / 划它，同时存模板' },
  { id: 'STATE', cn: '状态', hint: '不点，只判断这块画面在不在（出现 / 消失）' },
  { id: 'RECOGNIZE', cn: '识别', hint: '只存模板当锚点，不点也不判断' },
  { id: 'JUDGE', cn: '判定', hint: '给别的框当条件用，只要求它在或不在' },
]
const ROLE_CN = Object.fromEntries(BOX_ROLES.map((r) => [r.id, r.cn]))

// 关联的一组图都没认出来时怎么处理
const MISS_POLICIES = [
  { id: 'WAIT_RETRY', cn: '隔一会再找', hint: '每隔一段时间重新找一次，找够次数还没有再按失败算' },
  { id: 'RETRY_PREV', cn: '重做上一步', hint: '把上一步整段重做一次，适合弹窗没关掉、页面卡在上一层' },
  { id: 'SKIP', cn: '跳过这个位置', hint: '不报错，直接执行下一个流程位置' },
  { id: 'ABORT', cn: '停在这里', hint: '整条功能停下，标记失败' },
]
const DEFAULT_POLICY = { onMiss: 'WAIT_RETRY', waitMs: 3000, retries: 2 }

function policySummary(p) {
  const v = Object.assign({}, DEFAULT_POLICY, p || {})
  if (v.onMiss === 'SKIP') return '都没认出 → 跳过这个位置'
  if (v.onMiss === 'ABORT') return '都没认出 → 停下'
  if (v.onMiss === 'RETRY_PREV') return `都没认出 → 重做上一步，最多 ${v.retries} 次`
  return `都没认出 → 每 ${v.waitMs}ms 重找，最多 ${v.retries} 次`
}

const ACTIONS = [
  { id: 'CLICK', cn: '点击', hint: '在框中心点一下' },
  { id: 'LONG_PRESS', cn: '长按', hint: '按住框中心指定时长再松手' },
  { id: 'SWIPE', cn: '滑动', hint: '从框中心朝一个方向拖一段距离' },
  { id: 'WAIT', cn: '只等待', hint: '不点不动，只等画面出现/消失，或干等固定时长' },
  { id: 'BACK', cn: '返回键', hint: '按一次系统返回，框的位置只用来识别' },
  { id: 'INPUT_TEXT', cn: '输入文本', hint: '先点一下框，再输入一串文字' },
  { id: 'NOTHING', cn: '不操作', hint: '只做识别确认，一个手指都不动，用来占位或断点' },
]
const ACTION_CN = Object.fromEntries(ACTIONS.map((a) => [a.id, a.cn]))
const SWIPE_DIRS = [
  { id: 'UP', cn: '向上' },
  { id: 'DOWN', cn: '向下' },
  { id: 'LEFT', cn: '向左' },
  { id: 'RIGHT', cn: '向右' },
]
const WAIT_MODES = [
  { id: 'APPEAR', cn: '等待出现' },
  { id: 'DISAPPEAR', cn: '等待消失' },
  { id: 'NONE', cn: '固定时长' },
]
const WAIT_CN = Object.fromEntries(WAIT_MODES.map((w) => [w.id, w.cn]))

function newBox(x0, y0, x1, y1) {
  return {
    id: uid(),
    x0, y0, x1, y1,
    label: '',
    role: 'ACTION',
    expectVisible: true,
    action: 'CLICK',
    longPressMs: 800,
    swipeDir: 'UP',
    swipeDistance: 0.35,
    swipeDurationMs: 300,
    inputText: '',
    waitMode: 'APPEAR',
    timeoutMs: 8000,
    waitMs: 1000,
    preDelayMs: 0,
    postDelayMs: 600,
    repeat: 1,
    recognize: true,
    link: null,
  }
}

function newStep(patch) {
  return Object.assign(
    {
      id: uid(),
      imageKey: '',
      w: 0,
      h: 0,
      timeMs: null,
      source: 'VIDEO_FRAME',
      note: '',
      stateLabel: '',
      enabled: true,
      settleMs: 0,
      groupId: '',
      boxes: [],
    },
    patch || {}
  )
}

function newFeature(name) {
  return {
    id: uid(),
    name: name || '未命名功能',
    groupPolicies: {},
    sections: [],
    judge: newJudge(),
    createdAt: Date.now(),
    updatedAt: Date.now(),
    sourceVideoName: '',
    baseWidth: 0,
    baseHeight: 0,
    steps: [],
  }
}

function uid() {
  return 'f' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4)
}

const CONDITION_LOGIC = [
  { id: 'ALL', cn: '全部满足', hint: '下面每一条都成立，才算成立（与）' },
  { id: 'ANY', cn: '任一满足', hint: '只要有一条成立就算成立（或）' },
  { id: 'NOR', cn: '全部不满足', hint: '下面每一条都不成立，才算成立（都不是）' },
]

/** 把老库里的单条件 onFailBoxId 迁到新的条件结构 */
function migrateFeature(feature) {
  let changed = false
  ;(feature.steps || []).forEach((st) => {
    ;(st.boxes || []).forEach((b) => {
      if (!b.link && b.onFailBoxId) {
        b.link = {
          logic: 'ALL',
          conditions: [{ boxId: b.id, visible: true }],
          thenBoxIds: [b.onFailBoxId],
          outcome: 'CONTINUE',
          outcomeWaitMs: 1000,
          timeoutMs: b.timeoutMs || 5000,
          once: true,
        }
        b.onFailBoxId = ''
        changed = true
      }
      if (b.link === undefined) b.link = null
    })
  })
  return changed
}

// ---------------- 功能级判定 / 功能内分组 ----------------
const JUDGE_KINDS = [
  { id: 'STEP_OK', cn: '某一步走完', hint: '指定那一步执行完（含它的框和条件）就算成立', need: 'step' },
  { id: 'BOX_STATE', cn: '某个框的状态', hint: '指定步骤里的某个框，要求它出现 / 不出现', need: 'box' },
  { id: 'GROUP_OK', cn: '某个分组通过', hint: '这个分组里的步骤整体走完就算成立', need: 'group' },
  { id: 'FEATURE_DONE', cn: '另一条功能走完', hint: '引用别的功能，它整条跑完就算成立（做前置判断用）', need: 'feature' },
]
const JUDGE_KIND_CN = Object.fromEntries(JUDGE_KINDS.map((k) => [k.id, k.cn]))
const JUDGE_LOGIC = [
  { id: 'ALL', cn: '全部满足', hint: '每一条都成立才算通过（与）' },
  { id: 'ANY', cn: '任一满足', hint: '有一条成立就算通过（或）' },
  { id: 'NOR', cn: '全都不满足', hint: '每一条都不成立才算通过' },
  { id: 'MIN', cn: '至少 N 条', hint: '成立的条件达到指定条数就算通过' },
]
const JUDGE_LOGIC_CN = Object.fromEntries(JUDGE_LOGIC.map((k) => [k.id, k.cn]))
const JUDGE_TIMING = [
  { id: 'BEFORE', cn: '开始前先判', hint: '进这条功能之前先检查，不通过就不开始' },
  { id: 'AFTER', cn: '跑完再判', hint: '整条功能执行完再检查，用来确认结果' },
  { id: 'BOTH', cn: '前后都判', hint: '开始前和跑完后各判一次，两次都要过' },
]
const JUDGE_TIMING_CN = Object.fromEntries(JUDGE_TIMING.map((k) => [k.id, k.cn]))
const JUDGE_FAIL = [
  { id: 'ABORT', cn: '停在这里', hint: '整条功能算失败，直接结束' },
  { id: 'RETRY_FEATURE', cn: '整条功能重跑', hint: '从头再跑一遍，次数用完还不过就算失败' },
  { id: 'SKIP_FEATURE', cn: '跳过这条功能', hint: '不报错，直接换下一条功能' },
]
const JUDGE_FAIL_CN = Object.fromEntries(JUDGE_FAIL.map((k) => [k.id, k.cn]))

function newJudge() {
  return {
    enabled: false,
    timing: 'AFTER',
    logic: 'ALL',
    minCount: 1,
    timeoutMs: 3000,
    onFail: 'ABORT',
    retries: 1,
    conditions: [],
  }
}

function ensureFeatureExtra(feature) {
  if (!feature.sections) feature.sections = []
  if (!feature.judge) feature.judge = newJudge()
  ;(feature.steps || []).forEach((st) => {
    if (st.sectionId === undefined) st.sectionId = ''
  })
  return feature
}

function judgeUsable(j) {
  return !!(j && j.enabled && (j.conditions || []).length)
}

function judgeCondText(c, feature) {
  const k = c.kind || 'STEP_OK'
  const step = (feature.steps || []).find((s) => s.id === c.stepId)
  const stepNo = step ? (feature.steps || []).indexOf(step) + 1 : 0
  if (k === 'STEP_OK') return step ? `第 ${stepNo} 步走完` : '（未选步骤）'
  if (k === 'BOX_STATE') {
    if (!step) return '（未选步骤）'
    const bi = step.boxes.filter(boxValid).findIndex((b) => b.id === c.boxId)
    return `第 ${stepNo} 步的框 ${bi >= 0 ? bi + 1 : '?'} ${c.visible === false ? '不出现' : '出现'}`
  }
  if (k === 'GROUP_OK') {
    const sec = (feature.sections || []).find((x) => x.id === c.sectionId)
    return sec ? `分组「${sec.name}」通过` : '（未选分组）'
  }
  if (k === 'FEATURE_DONE') {
    const other = (window.S && S.features ? S.features : []).find((x) => x.id === c.featureId)
    return other ? `功能「${other.name}」走完` : '（未选功能）'
  }
  return JUDGE_KIND_CN[k] || k
}

function judgeSummary(j, feature) {
  if (!j || !j.enabled) return '未启用'
  const conds = (j.conditions || []).map((c) => judgeCondText(c, feature))
  if (!conds.length) return '开了但没加条件'
  let body = ''
  if (j.logic === 'ANY') body = conds.join(' 或 ')
  else if (j.logic === 'NOR') body = '以下都不成立：' + conds.join('、')
  else if (j.logic === 'MIN') body = `凑够 ${j.minCount || 1} 条：` + conds.join('、')
  else body = conds.join(' 且 ')
  return `${body}（${JUDGE_TIMING_CN[j.timing] || '跑完再判'}，不通过→${JUDGE_FAIL_CN[j.onFail] || '停下'}）`
}

/** 功能判定导出成 JSON（脚本直接读这段决定这条功能算不算过） */
function judgeJson(j, feature, indent) {
  const pad = indent || '  '
  if (!judgeUsable(j)) return 'null'
  const rows = (j.conditions || []).map((c) => {
    const step = (feature.steps || []).find((s) => s.id === c.stepId)
    const stepNo = step ? (feature.steps || []).indexOf(step) + 1 : 0
    if (c.kind === 'STEP_OK') return `{"kind": "STEP_OK", "step": ${stepNo}}`
    if (c.kind === 'BOX_STATE') {
      const bi = step ? step.boxes.filter(boxValid).findIndex((b) => b.id === c.boxId) + 1 : 0
      return `{"kind": "BOX_STATE", "step": ${stepNo}, "box": ${bi}, "state": ${quote(c.visible === false ? 'NOT_VISIBLE' : 'VISIBLE')}}`
    }
    if (c.kind === 'GROUP_OK') return `{"kind": "GROUP_OK", "group": ${quote(c.sectionId || '')}}`
    return `{"kind": "FEATURE_DONE", "featureId": ${quote(c.featureId || '')}, "featureName": ${quote(c.featureName || '')}}`
  })
  return (
    `{` +
    `"enabled": true, "timing": ${quote(j.timing || 'AFTER')}, "logic": ${quote(j.logic || 'ALL')},` +
    ` "minCount": ${j.minCount || 1}, "timeoutMs": ${j.timeoutMs || 0},` +
    ` "onFail": ${quote(j.onFail || 'ABORT')}, "retries": ${j.retries || 0},` +
    ` "conditions": [${rows.join(', ')}]` +
    `}`
  )
}

const LINK_OUTCOMES = [
  { id: 'CONTINUE', cn: '继续往下走', hint: '接着执行本步后面的框' },
  { id: 'WAIT', cn: '停一会再继续', hint: '先停一段指定时长，再往下走' },
  { id: 'NEXT_STEP', cn: '直接进下一个位置', hint: '不再执行本步剩下的框' },
  { id: 'RETRY_STEP', cn: '重做这个位置', hint: '把这个位置整套重来一遍（含变体判断）' },
  { id: 'SKIP_STEP', cn: '跳过这个位置', hint: '跳到下一个流程位置，不报错' },
  { id: 'ABORT', cn: '停下，算失败', hint: '整条功能终止' },
]
const OUTCOME_CN = Object.fromEntries(LINK_OUTCOMES.map((o) => [o.id, o.cn]))

function newLink(selfId, otherId, timeoutMs) {
  return {
    logic: 'ALL',
    conditions: [{ boxId: selfId, visible: true }],
    thenBoxIds: otherId ? [otherId] : [],
    outcome: 'CONTINUE',
    outcomeWaitMs: 1000,
    timeoutMs: timeoutMs || 5000,
    once: true,
  }
}

/** 老数据里是 thenBoxId / stopOnly，读的时候并过来 */
function linkActions(link) {
  if (!link) return []
  if (Array.isArray(link.thenBoxIds) && link.thenBoxIds.length) return link.thenBoxIds
  return link.thenBoxId ? [link.thenBoxId] : []
}

function linkReady(link) {
  if (!link) return false
  const hasCond = (link.conditions || []).some((c) => c.boxId)
  return hasCond && (linkActions(link).length > 0 || (link.outcome || 'CONTINUE') !== 'CONTINUE')
}

function triggerJson(link, orderOf) {
  if (!linkReady(link)) return 'null'
  const conds = link.conditions
    .filter((c) => c.boxId)
    .map((c) => ({ no: orderOf(c.boxId), state: c.visible ? 'VISIBLE' : 'NOT_VISIBLE' }))
    .filter((c) => c.no > 0)
  if (!conds.length) return 'null'
  const actionNos = linkActions(link)
    .map((id) => orderOf(id))
    .filter((no) => no > 0)
  const acts = actionNos.map((no) => `{"box": ${no}, "action": "RUN_BOX"}`).join(',')
  const then = `{"actions": [${acts}], "outcome": "${link.outcome || 'CONTINUE'}", "waitMs": ${link.outcomeWaitMs || 0}}`
  const list = conds.map((c) => `{"box": ${c.no}, "state": "${c.state}"}`).join(',')
  return `{"when": {"logic": "${link.logic}", "conditions": [${list}]}, "then": ${then}, "timeoutMs": ${link.timeoutMs}, "once": ${!!link.once}}`
}

function linkDescribe(link, noOf, selfNo) {
  const joiner = link.logic === 'ANY' ? ' 或 ' : link.logic === 'NOR' ? ' 且都不成立：' : ' 且 '
  const conds = (link.conditions || [])
    .map((c) => {
      const n = noOf(c.boxId)
      return n > 0 ? `框 ${n} ${c.visible ? '出现' : '消失'}` : null
    })
    .filter(Boolean)
  const actNos = linkActions(link)
    .map((id) => noOf(id))
    .filter((n) => n > 0)
  const actText = actNos.length ? '依次做 ' + actNos.map((n) => `「框 ${n}」`).join(' → ') : '不做动作'
  const after =
    link.outcome === 'WAIT'
      ? `，做完停 ${link.outcomeWaitMs || 0} ms 再继续`
      : link.outcome === 'NEXT_STEP'
      ? '，然后直接进下一个位置'
      : link.outcome === 'RETRY_STEP'
      ? '，然后把这个位置重做一遍'
      : link.outcome === 'SKIP_STEP'
      ? '，然后跳过这个位置'
      : link.outcome === 'ABORT'
      ? '，然后整条功能停下'
      : '，做完继续'
  return (
    `点完「框 ${selfNo}」后，在 ${link.timeoutMs} ms 内盯着：` +
    (conds.length ? conds.join(joiner) : '（还没选条件）') +
    `。成立就${actText}${after}；不成立就直接继续。`
  )
}

function boxValid(b) {
  return Math.abs(b.x1 - b.x0) > 0.004 && Math.abs(b.y1 - b.y0) > 0.004
}
function boxNorm(b) {
  return {
    ...b,
    x0: Math.min(b.x0, b.x1),
    y0: Math.min(b.y0, b.y1),
    x1: Math.max(b.x0, b.x1),
    y1: Math.max(b.y0, b.y1),
  }
}
function stepHasState(s) {
  return !!(s.note && s.note.trim()) || !!(s.stateLabel && s.stateLabel.trim())
}
function effectiveBase(feature) {
  if (feature.baseWidth > 0 && feature.baseHeight > 0) {
    return [feature.baseWidth, feature.baseHeight]
  }
  const first = feature.steps.find((s) => s.w > 0 && s.h > 0)
  return first ? [first.w, first.h] : [0, 0]
}

function performsAction(b) {
  return (b.role || 'ACTION') === 'ACTION'
}

function boxSummary(b) {
  const role = b.role || 'ACTION'
  if (role === 'STATE') return `状态·要它${b.expectVisible === false ? '消失' : '出现'}`
  if (role === 'RECOGNIZE') return '只识别'
  if (role === 'JUDGE') return `判定·要它${b.expectVisible === false ? '消失' : '出现'}`
  let s = ''
  switch (b.action) {
    case 'LONG_PRESS': s = `长按 ${b.longPressMs}ms`; break
    case 'SWIPE': {
      const dir = (SWIPE_DIRS.find((d) => d.id === b.swipeDir) || SWIPE_DIRS[0]).cn
      s = `${dir}滑动 ${Math.round(b.swipeDistance * 100)}%`
      break
    }
    case 'WAIT': s = b.waitMode === 'NONE' ? `等待 ${b.waitMs}ms` : WAIT_CN[b.waitMode]; break
    case 'INPUT_TEXT': s = `输入「${(b.inputText || '').slice(0, 8)}」`; break
    default: s = ACTION_CN[b.action] || b.action
  }
  if (!b.recognize) s += ' · 不识别'
  return s
}

// ---------------- 拼音命名（与安卓版一致）----------------
function prefixOf(name) {
  try {
    const arr = window.pinyinPro.pinyin(name || '', { toneType: 'none', type: 'array' })
    const s = (arr || []).join('').toLowerCase().replace(/[^a-z0-9]/g, '')
    return s || 'feature'
  } catch {
    return 'feature'
  }
}

function plan(prefix, steps) {
  let normal = 0
  let state = 0
  const out = []
  const groupHead = new Map()
  const groupCount = new Map()
  steps
    .filter((s) => s.enabled)
    .forEach((step, i) => {
      const gid = step.groupId || ''
      if (gid && groupHead.has(gid)) {
        const head = groupHead.get(gid)
        const n = (groupCount.get(gid) || 1) + 1
        groupCount.set(gid, n)
        out.push({
          order: head.order,
          base: head.base,
          isState: head.isState,
          variantIndex: n - 1,
          fileBase: `${head.base}_v${n}`,
        })
        return
      }
      let name
      if (stepHasState(step)) {
        state++
        name = { order: i + 1, base: `${prefix}zhuangtai_${pad2(state)}`, isState: true, variantIndex: 0, fileBase: '' }
      } else {
        normal++
        name = { order: i + 1, base: `${prefix}_${pad2(normal)}`, isState: false, variantIndex: 0, fileBase: '' }
      }
      name.fileBase = name.base
      if (gid) {
        groupHead.set(gid, name)
        groupCount.set(gid, 1)
      }
      out.push(name)
    })
  return out
}

function pad2(n) {
  return String(n).padStart(2, '0')
}
function frameFile(base) {
  return `${base}.png`
}
function boxFile(stepBase, i) {
  return `${stepBase}_${i}.png`
}
/** 需要识别的框 → 模板文件名；不识别的不生成、不占号 */
function templateNames(step, fileBase) {
  let n = 0
  const map = new Map()
  step.boxes.filter(boxValid).forEach((b) => {
    if (b.recognize) {
      n++
      map.set(b.id, boxFile(fileBase, n))
    }
  })
  return map
}

// ---------------- 导出 ----------------
function canvasToBlob(canvas) {
  return new Promise((res) => canvas.toBlob((b) => res(b), 'image/png'))
}

function quote(s) {
  return JSON.stringify(String(s == null ? '' : s))
}
function f5(v) {
  return Number(v).toFixed(5)
}

async function buildFeatureJson(feature, dirName, names) {
  const steps = feature.steps.filter((s) => s.enabled)
  const [bw, bh] = effectiveBase(feature)
  const groups = new Map()
  steps.forEach((step, i) => {
    const name = names[i]
    if (!name) return
    if (!groups.has(name.base)) groups.set(name.base, [])
    groups.get(name.base).push({ step, name })
  })

  const lines = []
  lines.push('{')
  lines.push(`  "id": ${quote(feature.id)},`)
  lines.push(`  "name": ${quote(feature.name)},`)
  lines.push(`  "prefix": ${quote(dirName)},`)
  lines.push(`  "createdAt": ${feature.createdAt},`)
  lines.push(`  "sourceVideoName": ${feature.sourceVideoName ? quote(feature.sourceVideoName) : 'null'},`)
  lines.push(`  "baseWidth": ${bw},`)
  lines.push(`  "baseHeight": ${bh},`)
  lines.push(`  "resampled": true,`)
  const mism = aspectMismatch(feature)
  lines.push(`  "aspectMismatch": [${mism.join(',')}],`)
  lines.push(`  "judge": ${judgeJson(feature.judge, feature, '  ')},`)
  const usedSections = (feature.sections || []).filter((sec) =>
    steps.some((st) => st.sectionId === sec.id)
  )
  const secRows = usedSections.map((sec) => {
    const mem = steps.filter((st) => st.sectionId === sec.id)
    const orders = mem.map((st) => {
      const i = steps.indexOf(st)
      return names[i] ? names[i].order : 0
    })
    return `{"id": ${quote(sec.id)}, "name": ${quote(sec.name)}, "steps": [${orders.join(', ')}]}`
  })
  lines.push(`  "groups": [${secRows.join(', ')}],`)
  lines.push(`  "stepCount": ${groups.size},`)
  lines.push('  "steps": [')
  ;[...groups.values()].forEach((members, gi) => {
    const gid = members[0].step.groupId || ''
    const policy = gid ? (feature.groupPolicies || {})[gid] : null
    lines.push(
      stepJson(members, bw, bh, policy, members[0].step.sectionId || '') +
        (gi === groups.size - 1 ? '' : ',')
    )
  })
  lines.push('  ]')
  lines.push('}')
  return lines.join('\n')
}

function stepJson(members, bw, bh, policy, sectionId) {
  const main = members[0].step
  const mainName = members[0].name
  const out = []
  out.push('    {')
  out.push(`      "order": ${mainName.order},`)
  out.push(`      "file": ${quote(frameFile(mainName.fileBase))},`)
  out.push(`      "isState": ${mainName.isState},`)
  out.push(`      "id": ${quote(main.id)},`)
  out.push(`      "note": ${quote(main.note)},`)
  out.push(`      "state": ${quote(main.stateLabel)},`)
  out.push(`      "source": ${quote(main.source)},`)
  out.push(`      "group": ${sectionId ? quote(sectionId) : 'null'},`)
  out.push(`      "waitOnly": ${main.source === 'WAIT_ONLY'},`)
  out.push(`      "settleMs": ${main.settleMs},`)
  out.push(`      "timeMs": ${main.timeMs || 0},`)
  out.push(`      "imageWidth": ${main.w},`)
  out.push(`      "imageHeight": ${main.h},`)
  out.push(`      "variantCount": ${members.length},`)
  const pol = Object.assign({}, DEFAULT_POLICY, policy || {})
  out.push(
    `      "policy": {"onMiss": ${quote(pol.onMiss)}, "waitMs": ${pol.waitMs}, "retries": ${pol.retries}, "scope": "VARIANTS"},`
  )
  out.push(`      "boxes": ${boxJson(main, bw, bh, mainName.fileBase, '      ')},`)
  out.push('      "variants": [')
  members.forEach((m, vi) => {
    const b = ['        {']
    b.push(`"index": ${vi + 1},`)
    b.push(` "file": ${quote(frameFile(m.name.fileBase))},`)
    b.push(` "imageWidth": ${m.step.w},`)
    b.push(` "imageHeight": ${m.step.h},`)
    b.push(` "note": ${quote(m.step.note)},`)
    b.push(` "boxes": ${boxJson(m.step, bw, bh, m.name.fileBase, '')}`)
    b.push('}')
    out.push(b.join('') + (vi === members.length - 1 ? '' : ','))
  })
  out.push('      ]')
  out.push('    }')
  return out.join('\n')
}

function boxJson(step, bw, bh, fileBase, indent) {
  const valid = step.boxes.filter(boxValid)
  if (!valid.length) return '[]'
  const tpl = templateNames(step, fileBase)
  const inner = indent + '  '
  const W = bw > 0 ? bw : step.w
  const H = bh > 0 ? bh : step.h
  const orderOf = (id) => {
    const i = valid.findIndex((b) => b.id === id)
    return i >= 0 ? i + 1 : -1
  }
  const rows = valid.map((b, bi) => {
    const left = Math.min(b.x0, b.x1)
    const top = Math.min(b.y0, b.y1)
    const right = Math.max(b.x0, b.x1)
    const bottom = Math.max(b.y0, b.y1)
    const px = [Math.round(left * W), Math.round(top * H), Math.round(right * W), Math.round(bottom * H)]
    const src = [Math.round(left * step.w), Math.round(top * step.h), Math.round(right * step.w), Math.round(bottom * step.h)]
    const cx = px[0] + Math.round((px[2] - px[0]) / 2)
    const cy = px[1] + Math.round((px[3] - px[1]) / 2)
    let ex = cx
    let ey = cy
    const d = b.swipeDistance
    if (b.swipeDir === 'UP') ey = Math.round((b.y0 + b.y1) / 2 * H - d * H)
    if (b.swipeDir === 'DOWN') ey = Math.round((b.y0 + b.y1) / 2 * H + d * H)
    if (b.swipeDir === 'LEFT') ex = Math.round((b.x0 + b.x1) / 2 * W - d * W)
    if (b.swipeDir === 'RIGHT') ex = Math.round((b.x0 + b.x1) / 2 * W + d * W)
    ex = Math.max(0, Math.min(W, ex))
    ey = Math.max(0, Math.min(H, ey))

    const trigger = triggerJson(b.link, orderOf)

    return (
      inner +
      `{"order": ${bi + 1}, "label": ${quote(b.label)},` +
      ` "template": ${tpl.has(b.id) ? quote(tpl.get(b.id)) : 'null'},` +
      ` "norm": [${f5(left)}, ${f5(top)}, ${f5(right)}, ${f5(bottom)}],` +
      ` "px": [${px.join(', ')}],` +
      ` "srcPx": [${src.join(', ')}],` +
      ` "role": ${quote(b.role || 'ACTION')}, "expect": ${quote(b.expectVisible === false ? 'NOT_VISIBLE' : 'VISIBLE')},` +
      ` "action": ${quote(performsAction(b) ? b.action : 'NONE')},` +
      ` "params": {"longPressMs": ${b.longPressMs}, "swipeDir": ${quote(b.swipeDir)},` +
      ` "swipeBegin": [${cx}, ${cy}], "swipeEnd": [${ex}, ${ey}], "swipeDurationMs": ${b.swipeDurationMs},` +
      ` "inputText": ${quote(b.inputText)}},` +
      ` "wait": {"mode": ${quote(b.waitMode)}, "timeoutMs": ${b.timeoutMs}, "waitMs": ${b.waitMs},` +
      ` "preDelayMs": ${b.preDelayMs}, "postDelayMs": ${b.postDelayMs}},` +
      ` "repeat": ${b.repeat}, "recognize": ${!!b.recognize}, "trigger": ${trigger}}`
    )
  })
  return '[\n' + rows.join(',\n') + '\n' + indent + ']'
}

function aspectMismatch(feature) {
  const [bw, bh] = effectiveBase(feature)
  if (bw <= 0 || bh <= 0) return []
  const baseAspect = bw / bh
  const out = []
  feature.steps
    .filter((s) => s.enabled)
    .forEach((s, i) => {
      if (s.w <= 0 || s.h <= 0) return
      const a = s.w / s.h
      if (Math.abs(a - baseAspect) / baseAspect > 0.03) out.push(i + 1)
    })
  return out
}

const README = `抽帧框选导出包
====================================
命名规则（功能名转拼音）
  <功能名拼音>/                  例如 启动 → qidong
    feature.json                 该功能每一步、每个框的完整描述
    qidong_01.png                普通步骤，从 01 顺延
    qidong_01_1.png              第 01 步第 1 个框的裁剪模板
    qidongzhuangtai_01.png       带备注 / 状态名的步骤，独立顺延

变体（同一流程位置的多种表现）
  qidong_01_v2.png               第 2 个变体，跟在主变体后面，不额外占序号
  feature.json 里该 step 的 variants 数组按顺序列出全部变体

坐标约定
  norm 为归一化坐标 [left, top, right, bottom]，0..1，原点在图片左上角。
  px   为换算到「基准分辨率」baseWidth × baseHeight 下的像素坐标，
       一个功能里混用不同分辨率的帧 / 截图时，px 都落在同一坐标系。
  srcPx 为该框在这张图自身分辨率下的像素坐标。
  导出时所有图片（整图 + 模板）都被重采样成 baseWidth × baseHeight，
  也就是「基准分辨率 = 目标设备分辨率」。
  换设备分辨率了，就把基准改成新分辨率重新导出，别直接复用旧包。
  aspectMismatch 列出宽高比和基准差超过 3% 的步骤，缩放后会变形，需要人工确认。

识别
  recognize = true   这一小块会被裁成模板（见 template 字段），执行时先在屏幕上找它
  recognize = false  只当点击坐标，不生成模板、不做匹配（点空白处就用这个）
  template 为 null 表示该框没有模板文件

关联动作（条件触发）
  trigger = {
    "when": { "logic": "ALL",                          ALL 全部满足 / ANY 任一满足 / NOR 全部不满足
              "conditions": [ {"box": 2, "state": "NOT_VISIBLE"} ] },
    "then": { "box": 3, "action": "RUN_BOX" },         或 {"action": "STOP_CHECK"} 只判定不动作
    "timeoutMs": 5000, "once": true
  }
  执行顺序：做完本框动作 → 在 timeoutMs 内反复判定 conditions（按 logic 组合）
            → 成立则执行 then 指定框的动作（只一次），然后继续本步骤后面的框
            → 一直不成立就不做，直接继续
  state 取值 VISIBLE / NOT_VISIBLE；box 序号是该 step 内 boxes 的 order。
  trigger 为 null 表示不关联。

动作
  action 取值：CLICK / LONG_PRESS / SWIPE / WAIT / BACK / INPUT_TEXT / NOTHING
  非动作角色（STATE / RECOGNIZE / JUDGE）的 action 一律写 NONE
  role 取值
    ACTION     动作框：点 / 长按 / 滑动，按 action 执行
    STATE      状态框：不点，按 expect 检查画面出现或消失，不满足即这一步失败
    RECOGNIZE  识别框：只生成模板当锚点，不点不判断
    JUDGE      判定框：只给别的框的 trigger 当条件项引用
  expect 取值 VISIBLE / NOT_VISIBLE，只有 STATE / JUDGE 有意义
  params 里是动作参数；swipeBegin / swipeEnd 已换算成像素坐标。

等待
  wait.mode：APPEAR 等出现 / DISAPPEAR 等消失 / NONE 不等待识别
  wait.timeoutMs：最多等多久；waitMs：NONE 模式下死等的时长
  preDelayMs / postDelayMs：动作前后停顿

变体组失配策略（policy，只对 variantCount > 1 的位置有效）
  policy = { "onMiss": "WAIT_RETRY", "waitMs": 3000, "retries": 2, "scope": "VARIANTS" }
  含义：这一组变体图执行时一张都没匹配到，按 onMiss 处理：
    WAIT_RETRY  每隔 waitMs 重新找一次，最多 retries 次，还没有按失败
    RETRY_PREV  把上一步整段重做，最多 retries 次
    SKIP        跳过这个位置，直接执行下一个位置（不算失败）
    ABORT       整条功能停下，标记失败
  retries = 0 表示不重找，直接按 onMiss 走。
  与框里的 wait 区分：wait.mode 是单个框等识别的时间，policy 是整组图都没认出来时才生效。

顺序
  order 是执行顺序；同一 step 内 box 的 order 是点击顺序。
`

/**
 * 把选中的功能打成 zip。
 * @param {Array} features
 * @param {(msg:string, pct:number)=>void} onProgress
 * @returns {Promise<Uint8Array>}
 */
async function buildZip(features, onProgress) {
  const zip = new JSZip()
  zip.file('README.txt', README)
  const usedDirs = new Set()
  const refs = []
  let total = 0
  features.forEach((f) => (total += f.steps.filter((s) => s.enabled).length))
  let done = 0

  for (const feature of features) {
    const prefix = prefixOf(feature.name)
    let dirName = prefix
    let k = 2
    while (usedDirs.has(dirName)) dirName = `${prefix}_${k++}`
    usedDirs.add(dirName)

    const steps = feature.steps.filter((s) => s.enabled)
    const names = plan(dirName, steps)
    const [bw, bh] = effectiveBase(feature)

    const groups = new Map()
    steps.forEach((step, i) => {
      const name = names[i]
      if (!name) return
      if (!groups.has(name.base)) groups.set(name.base, [])
      groups.get(name.base).push({ step, name })
    })

    const folder = zip.folder(dirName)
    let exportedBoxes = 0

    for (const members of groups.values()) {
      for (const { step, name } of members) {
        if (step.source === 'WAIT_ONLY' || !step.imageKey) {
          done++
          onProgress && onProgress('打包中…', total ? done / total : 0)
          continue
        }
        const bmp = await imageBitmapOf(step.imageKey)
        if (!bmp) {
          done++
          continue
        }
        // 重采样到基准分辨率：整图和模板都是目标设备的像素尺度
        const W = bw > 0 ? bw : bmp.width
        const H = bh > 0 ? bh : bmp.height
        const canvas = document.createElement('canvas')
        canvas.width = W
        canvas.height = H
        const ctx = canvas.getContext('2d')
        ctx.drawImage(bmp, 0, 0, W, H)
        folder.file(frameFile(name.fileBase), await canvasToBlob(canvas))

        const tpl = templateNames(step, name.fileBase)
        for (const box of step.boxes.filter(boxValid)) {
          if (!box.recognize) continue
          const tplName = tpl.get(box.id)
          if (!tplName) continue
          const left = Math.min(box.x0, box.x1)
          const top = Math.min(box.y0, box.y1)
          const right = Math.max(box.x0, box.x1)
          const bottom = Math.max(box.y0, box.y1)
          const padX = (right - left) * 0.06
          const padY = (bottom - top) * 0.06
          const x = Math.max(0, Math.floor((left - padX) * W))
          const y = Math.max(0, Math.floor((top - padY) * H))
          const w = Math.min(W - x, Math.ceil((right - left + padX * 2) * W))
          const h = Math.min(H - y, Math.ceil((bottom - top + padY * 2) * H))
          if (w <= 0 || h <= 0) continue
          const c2 = document.createElement('canvas')
          c2.width = w
          c2.height = h
          c2.getContext('2d').drawImage(canvas, x, y, w, h, 0, 0, w, h)
          folder.file(tplName, await canvasToBlob(c2))
          exportedBoxes++
        }
        bmp.close && bmp.close()
        done++
        onProgress && onProgress('打包中…', total ? done / total : 0)
      }
    }

    folder.file('feature.json', await buildFeatureJson(feature, dirName, names))
    refs.push({
      id: feature.id,
      name: feature.name,
      dir: dirName,
      stepCount: groups.size,
      boxCount: exportedBoxes,
    })
  }

  const index = {
    generatedAt: Date.now(),
    app: 'FrameStepStudio-PC',
    appVersion: '1.3.0',
    features: refs,
  }
  zip.file('index.json', JSON.stringify(index, null, 2))
  onProgress && onProgress('压缩中…', 0.98)
  return zip.generateAsync({ type: 'uint8array' }, (m) => {
    onProgress && onProgress('压缩中…', 0.98 + (m.percent || 0) / 100 * 0.02)
  })
}
