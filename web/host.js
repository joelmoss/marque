// The browser end of the game: memory, clicks, saves and the frame loop. All rules live in Blood.
import { createRenderer } from './render.js'

const SAVE = 'marque.save'
const OP = { screen: 1, end: 2, start: 20, notice: 23 }
const $ = (s, from = document) => from.querySelector(s)
const ui = $('#ui'), canvas = $('#stage')

const { instance } = await WebAssembly.instantiateStreaming(fetch('marque.wasm'), {})
const x = instance.exports
x.__wasm_call_ctors?.()

const block = bytes => {
  const at = x.blood_alloc(bytes, 16) >>> 0
  if (!at) throw new Error('Out of memory')
  return at
}
const f32 = (at, n) => new Float32Array(x.memory.buffer, at, n)
const u32 = (at, n) => new Uint32Array(x.memory.buffer, at, n)
const u8 = (at, n) => new Uint8Array(x.memory.buffer, at, n)

const SIZE = x.mq_game_size()
const VERTS = 420000, UI = 1 << 17
const game = block(SIZE), html = block(UI), verts = block(VERTS * 32), parts = block(64), view = block(64), out = block(8192), small = block(128)
x.mq_reset(game)

// ---- Page -------------------------------------------------------------------------------------

const text = new TextDecoder(), next = document.createElement('div')

// Patches the page towards new markup, keeping elements (and so focus, scrolling and drags) alive.
function patch(from, to) {
  const a = [...from.childNodes], b = [...to.childNodes]
  for (let i = 0; i < b.length; i++) {
    const o = a[i], n = b[i]
    if (!o) from.append(n)
    else if (o.nodeType !== n.nodeType || o.nodeName !== n.nodeName || o.dataset?.k !== n.dataset?.k || o.type !== n.type) o.replaceWith(n)
    else if (o.nodeType === 3) { if (o.data !== n.data) o.data = n.data }
    else {
      for (const { name } of [...o.attributes]) if (!n.hasAttribute(name) && name !== 'data-live') o.removeAttribute(name)
      for (const { name, value } of n.attributes) if (o.getAttribute(name) !== value) o.setAttribute(name, value)
      if (o.nodeName === 'INPUT') {
        if (o.type === 'radio' || o.type === 'checkbox') o.checked = n.hasAttribute('checked')
        else if (o.type === 'range') o.value = n.getAttribute('value')
      }
      patch(o, n)
      if (o.nodeName === 'SELECT') o.value = n.value
    }
  }
  for (let i = b.length; i < a.length; i++) a[i].remove()
}

let running = 0
function paint() {
  const n = x.mq_ui(game, html, UI)
  next.innerHTML = text.decode(u8(html, n))
  patch(ui, next)
  const run = $('[data-h=run]')
  if (run) {
    run.setAttribute('aria-pressed', running > 0)
    run.lastElementChild.textContent = running ? 'Stop' : 'Run months'
  }
  measure()
}

let saveTimer
function save() {
  clearTimeout(saveTimer)
  saveTimer = setTimeout(() => {
    const phase = u8(game, SIZE)[12]
    try {
      if (phase === 1) localStorage.setItem(SAVE, btoa(String.fromCharCode(...u8(game, SIZE))))
      else if (phase > 1) localStorage.removeItem(SAVE)
    } catch {}
  }, 250)
}
function stored() {
  try {
    const raw = atob(localStorage.getItem(SAVE) ?? '')
    const bytes = Uint8Array.from(raw, c => c.charCodeAt(0))
    return bytes.length >= 4 && x.mq_save_ok(new DataView(bytes.buffer).getUint32(0, true), bytes.length) ? bytes : null
  } catch { return null }
}

function act(op, a = 0, b = 0) {
  const stop = x.mq_act(game, op, a, b)
  if (stop && running) halt()
  const moved = op === OP.screen || op === 4
  paint()
  if (moved) {
    const panel = $('.panel')
    if (panel) {
      panel.scrollTop = 0
      panel.focus({ preventScroll: true })
    }
  }
  save()
  return stop
}
function halt() {
  clearInterval(running)
  running = 0
}
function run() {
  if (running) halt()
  else {
    running = setInterval(() => act(OP.end), 900)
    act(OP.end)
  }
  paint()
}

ui.addEventListener('click', e => {
  const el = e.target.closest('[data-a],[data-h]')
  if (!el || el.disabled) return
  if (el.dataset.a && el.nodeName !== 'INPUT') act(...el.dataset.a.split(',').map(Number))
  else if (el.dataset.h === 'run') run()
  else if (el.dataset.h === 'start') act(OP.start, crypto.getRandomValues(new Uint32Array(1))[0] >>> 1)
  else if (el.dataset.h === 'continue') {
    const bytes = stored()
    if (bytes) u8(game, SIZE).set(bytes)
    paint()
  } else if (el.dataset.h === 'copy') {
    // The desktop game takes this text from its menu.
    navigator.clipboard.writeText(localStorage.getItem(SAVE) ?? '').then(() => { el.textContent = 'Copied' }, () => { el.textContent = 'Could not copy' })
  }
})
ui.addEventListener('change', e => {
  if (e.target.type === 'radio' || e.target.type === 'checkbox') act(...e.target.dataset.a.split(',').map(Number))
  else if (e.target.nodeName === 'SELECT') act(...e.target.dataset.r.split(',').map(Number), Number(e.target.value))
})
ui.addEventListener('input', e => {
  const el = e.target
  if (el.type === 'range') act(...el.dataset.r.split(',').map(Number), Number(el.value))
  else if (el.dataset.h === 'name') {
    const bytes = new TextEncoder().encode(el.value).slice(0, 64)
    u8(small, 64).set(bytes)
    x.mq_name(game, small, bytes.length)
  }
})
addEventListener('keydown', e => {
  if (e.metaKey || e.ctrlKey || e.altKey || e.repeat && e.code === 'Space') return
  const typing = e.target.closest?.('input,select,button,textarea')
  if (e.code === 'Space' && !typing && $('[data-key=space]')) {
    e.preventDefault()
    act(OP.end)
  } else if (/^[1-7]$/.test(e.key) && !e.target.closest?.('input[type=text],select') && $('.depts')) act(OP.screen, Number(e.key) - 1)
})

// ---- Picture ----------------------------------------------------------------------------------

const still = matchMedia('(prefers-reduced-motion: reduce)')
let renderer = null
try { renderer = createRenderer(canvas) } catch (e) { console.error(e) }
if (!renderer) document.body.classList.add('flat')

let stage = { x: 0, y: 0, w: innerWidth, h: innerHeight }
function measure() {
  const w = innerWidth, h = innerHeight, panel = $('.panel, .title', ui)?.getBoundingClientRect()
  const top = $('.bar', ui)?.getBoundingClientRect().bottom ?? 0, dock = $('.depts', ui)?.getBoundingClientRect()
  const s = { x: 0, y: top, w, h: h - top }
  if (panel) {
    if (panel.width > w * 0.8) s.h = Math.max(panel.top - top, 80)
    else if (panel.left > w / 2) s.w = panel.left
    else { s.x = panel.right; s.w = w - panel.right }
  }
  if (dock && dock.top < s.y + s.h) s.h = Math.max(dock.top - s.y, 80)
  stage = s
}

const orbit = { yaw: 0, pitch: 0, zoom: 1 }
let cam = null, key = -1, scene = -1, fade = 0, last = 0, clock = 0, scale = 1, slow = 0
const lift = new Float32Array(24)
const colors = new Float32Array(4)

canvas.addEventListener('pointerdown', e => {
  canvas.setPointerCapture(e.pointerId)
  let { clientX: px, clientY: py } = e
  const move = e => {
    orbit.yaw -= (e.clientX - px) * 0.006
    orbit.pitch = Math.min(0.9, Math.max(-0.35, orbit.pitch + (e.clientY - py) * 0.004))
    px = e.clientX
    py = e.clientY
  }
  canvas.addEventListener('pointermove', move)
  for (const end of ['pointerup', 'pointercancel']) canvas.addEventListener(end, () => canvas.removeEventListener('pointermove', move), { once: true })
})
canvas.addEventListener('wheel', e => {
  e.preventDefault()
  orbit.zoom = Math.min(1.7, Math.max(0.55, orbit.zoom * Math.exp(e.deltaY * 0.001)))
}, { passive: false })
canvas.addEventListener('webglcontextlost', e => {
  e.preventDefault()
  document.body.classList.add('flat')
})
canvas.addEventListener('webglcontextrestored', () => location.reload())

let screenWas = ''
function tick(now) {
  requestAnimationFrame(tick)
  const dt = Math.min((now - last) / 1000, 0.1)
  last = now
  if (!renderer || !innerWidth) return
  if (!still.matches) clock += dt

  // Drop resolution rather than frames on a slow GPU.
  slow = slow * 0.95 + dt * 0.05
  if (slow > 0.03 && scale > 0.5 && now > 4000) { scale -= 0.25; slow = 0.016 }
  const dpr = Math.min(devicePixelRatio, 2) * scale
  renderer.resize(Math.max(1, Math.round(innerWidth * dpr)), Math.max(1, Math.round(innerHeight * dpr)))

  const place = x.mq_scene(game), fresh = x.mq_scene_key(game)
  if (fresh !== key) {
    const n = x.mq_mesh(game, verts, VERTS * 8, parts, 16)
    renderer.upload(f32(verts, n * 8))
    key = fresh
  }
  x.mq_camera(game, small, 7)
  const rest = [...f32(small, 7)]
  const here = place + ':' + rest.map(v => v.toFixed(1)).join()
  if (here !== screenWas) {
    screenWas = here
    orbit.yaw = orbit.pitch = 0
    orbit.zoom = 1
  }
  if (place !== scene) {
    scene = place
    fade = still.matches ? 1 : 0
    cam = rest.slice()
    if (!still.matches) { cam[3] += 0.22; cam[5] *= 1.12 }
  }
  fade = Math.min(1, fade + dt * 3)
  const k = still.matches ? 1 : 1 - Math.exp(-dt * 3.6)
  cam = cam.map((v, i) => v + (rest[i] - v) * k)

  const w = innerWidth, h = innerHeight
  const lowest = scene === 0 || scene === 3 ? 0.12 : 0.02
  f32(view, 12).set([
    clock, w / h, stage.w / stage.h * 0.9,
    (stage.x + stage.w / 2) / w * 2 - 1, 1 - (stage.y + stage.h / 2) / h * 2,
    cam[3] + orbit.yaw * (scene === 3 ? 0.3 : 1), Math.min(1.45, Math.max(lowest, cam[4] + orbit.pitch)),
    cam[5] * orbit.zoom * h / stage.h, cam[6], cam[0], cam[1], cam[2],
  ])
  const n = x.mq_frame(game, view, 12, parts, 16, out, 2048)
  const f = f32(out, n)

  x.mq_lands(game, small, 16)
  const lands = f32(small, 16)
  for (let i = 0; i < 8; i++) {
    const up = 0.12 + lands[i * 2] * 1.6 + lands[i * 2 + 1] * 0.75, e = still.matches ? 1 : 1 - Math.exp(-dt * 7)
    lift[i * 3] += (up - lift[i * 3]) * e
    lift[i * 3 + 1] += (lands[i * 2] - lift[i * 3 + 1]) * e
    lift[i * 3 + 2] += (lands[i * 2 + 1] - lift[i * 3 + 2]) * e
  }
  x.mq_colors(game, small, 4)
  colors.set(f32(small, 4))
  renderer.draw(f, { time: clock, scene, lands: lift, colors, fade })

  const pins = ui.querySelectorAll('.pin'), from = 48 + f[40] * 20
  pins.forEach((el, i) => {
    if (i >= f[41]) return
    const px = f[from + i * 4] * w, py = f[from + i * 4 + 1] * h
    el.style.transform = `translate(${px.toFixed(1)}px,${py.toFixed(1)}px) translate(-50%,-100%)`
    el.style.visibility = px > stage.x + 24 && px < stage.x + stage.w - 24 && py > stage.y + 20 && py < stage.y + stage.h ? '' : 'hidden'
  })
}

if (stored()) x.mq_act(game, OP.notice, 1, 0)
paint()
addEventListener('resize', measure)
document.fonts?.ready.then(measure)
document.body.classList.add('ready')
requestAnimationFrame(tick)
