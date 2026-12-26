// Draws whatever the game puts in its vertex buffer. Knows nothing about cars or companies.
import { MESH_VS, MESH_FS, SHADOW_FS, FULL_VS, SKY_FS, DOWN_FS, UP_FS, FINAL_FS } from './shaders.js'

const SHADOW = 2048

export function createRenderer(canvas) {
  const gl = canvas.getContext('webgl2', { antialias: false, alpha: false, powerPreference: 'high-performance' })
  if (!gl || !gl.getExtension('EXT_color_buffer_float')) return null

  const program = (vs, fs) => {
    const p = gl.createProgram()
    for (const [type, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) {
      const s = gl.createShader(type)
      gl.shaderSource(s, src)
      gl.compileShader(s)
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS) && !gl.isContextLost()) throw new Error(gl.getShaderInfoLog(s))
      gl.attachShader(p, s)
    }
    gl.linkProgram(p)
    if (!gl.getProgramParameter(p, gl.LINK_STATUS) && !gl.isContextLost()) throw new Error(gl.getProgramInfoLog(p))
    const at = {}
    for (let i = 0; i < gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS); i++) {
      const name = gl.getActiveUniform(p, i).name.replace('[0]', '')
      at[name] = gl.getUniformLocation(p, name)
    }
    return { p, at }
  }

  const mesh = program(MESH_VS, MESH_FS)
  const shadow = program(MESH_VS, SHADOW_FS)
  const sky = program(FULL_VS, SKY_FS)
  const down = program(FULL_VS, DOWN_FS)
  const up = program(FULL_VS, UP_FS)
  const final = program(FULL_VS, FINAL_FS)

  const vao = gl.createVertexArray()
  const vbo = gl.createBuffer()
  const empty = gl.createVertexArray()
  gl.bindVertexArray(vao)
  gl.bindBuffer(gl.ARRAY_BUFFER, vbo)
  for (const [i, size, off] of [[0, 3, 0], [1, 3, 12], [2, 2, 24]]) {
    gl.enableVertexAttribArray(i)
    gl.vertexAttribPointer(i, size, gl.FLOAT, false, 32, off)
  }

  const texture = (w, h, format, filter, levels = 1) => {
    const t = gl.createTexture()
    gl.bindTexture(gl.TEXTURE_2D, t)
    gl.texStorage2D(gl.TEXTURE_2D, levels, format, w, h)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, levels > 1 ? gl.LINEAR_MIPMAP_LINEAR : filter)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    return t
  }
  const target = (attach) => {
    const f = gl.createFramebuffer()
    gl.bindFramebuffer(gl.FRAMEBUFFER, f)
    attach()
    return f
  }

  const shadowTex = texture(SHADOW, SHADOW, gl.DEPTH_COMPONENT24, gl.LINEAR)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE)
  const shadowFbo = target(() => gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, shadowTex, 0))

  let size = null
  const resize = (w, h) => {
    if (size && size.w === w && size.h === h) return
    if (size) {
      size.textures.forEach(t => gl.deleteTexture(t))
      size.buffers.forEach(b => gl.deleteRenderbuffer(b))
      size.fbos.forEach(f => gl.deleteFramebuffer(f))
    }
    canvas.width = w
    canvas.height = h
    const s = { w, h, textures: [], buffers: [], fbos: [], bloom: [] }
    const samples = Math.min(4, gl.getParameter(gl.MAX_SAMPLES))
    const store = (format, sw, sh, n) => {
      const b = gl.createRenderbuffer()
      gl.bindRenderbuffer(gl.RENDERBUFFER, b)
      gl.renderbufferStorageMultisample(gl.RENDERBUFFER, n, format, sw, sh)
      s.buffers.push(b)
      return b
    }
    const color = store(gl.RGBA16F, w, h, samples), depth = store(gl.DEPTH_COMPONENT24, w, h, samples)
    s.msaa = target(() => {
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, color)
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depth)
    })
    s.color = texture(w, h, gl.RGBA16F, gl.LINEAR)
    s.resolved = target(() => gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, s.color, 0))
    s.mw = Math.max(w >> 1, 8)
    s.mh = Math.max(h >> 1, 8)
    s.mirror = texture(s.mw, s.mh, gl.RGBA16F, gl.LINEAR, 4)
    const mdepth = store(gl.DEPTH_COMPONENT24, s.mw, s.mh, 0)
    s.mirrorFbo = target(() => {
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, s.mirror, 0)
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, mdepth)
    })
    s.textures.push(s.color, s.mirror)
    s.fbos.push(s.msaa, s.resolved, s.mirrorFbo)
    for (let i = 1; i <= 4; i++) {
      const bw = Math.max(w >> i + 1, 2), bh = Math.max(h >> i + 1, 2), t = texture(bw, bh, gl.RGBA16F, gl.LINEAR)
      const f = target(() => gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0))
      s.bloom.push({ t, f, w: bw, h: bh })
      s.textures.push(t)
      s.fbos.push(f)
    }
    size = s
  }

  const use = (prog, f, light, clearFrom, mirror, state) => {
    gl.useProgram(prog.p)
    const u = prog.at
    gl.uniformMatrix4fv(u.uVP, false, light ? f.subarray(16, 32) : f.subarray(0, 16))
    gl.uniform1f(u.uTime, state.time)
    gl.uniform1f(u.uMirror, mirror)
    gl.uniform1i(u.uScene, state.scene)
    gl.uniform3fv(u.uLands, state.lands)
    if (u.uEye) {
      gl.uniform3f(u.uEye, f[32], f[33] * mirror, f[34])
      gl.uniform3f(u.uSun, f[36], f[37], f[38])
      gl.uniformMatrix4fv(u.uLight, false, f.subarray(16, 32))
      gl.uniform3fv(u.uLivery, state.colors.subarray(0, 3))
      gl.uniform1i(u.uFinish, state.colors[3])
      gl.uniform4f(u.uFoot, f[42], f[43], f[44], 0)
      gl.uniform2f(u.uView, size.w, size.h)
      gl.uniform1i(u.uShadow, 0)
      gl.uniform1i(u.uMirrorTex, 1)
    }
    gl.bindVertexArray(vao)
    const n = f[40]
    for (let i = clearFrom; i < n; i++) {
      const at = 48 + i * 20, clear = f[at + 2] > 0
      if (clear && light) continue
      gl.uniformMatrix4fv(u.uM, false, f.subarray(at + 4, at + 20))
      if (u.uPaint && f[at + 3] > 0) {
        const c = f[at + 3] - 1
        gl.uniform3f(u.uPaint, (c >> 16) / 255, (c >> 8 & 255) / 255, (c & 255) / 255)
      }
      if (clear) {
        gl.enable(gl.BLEND)
        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
        gl.depthMask(false)
      }
      gl.drawArrays(gl.TRIANGLES, f[at], f[at + 1])
      if (clear) {
        gl.disable(gl.BLEND)
        gl.depthMask(true)
      }
    }
  }

  const full = (prog, fbo, w, h) => {
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo)
    gl.viewport(0, 0, w, h)
    gl.useProgram(prog.p)
    gl.bindVertexArray(empty)
  }
  const bind = (unit, t) => {
    gl.activeTexture(gl.TEXTURE0 + unit)
    gl.bindTexture(gl.TEXTURE_2D, t)
  }

  return {
    gl,
    resize,
    upload(data) {
      gl.bindBuffer(gl.ARRAY_BUFFER, vbo)
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW)
    },
    draw(f, state) {
      gl.enable(gl.DEPTH_TEST)
      gl.bindFramebuffer(gl.FRAMEBUFFER, shadowFbo)
      gl.viewport(0, 0, SHADOW, SHADOW)
      gl.clear(gl.DEPTH_BUFFER_BIT)
      gl.enable(gl.POLYGON_OFFSET_FILL)
      gl.polygonOffset(2, 3)
      bind(1, null)
      bind(0, null)
      use(shadow, f, true, 0, 1, state)
      gl.disable(gl.POLYGON_OFFSET_FILL)
      bind(0, shadowTex)

      if (state.scene === 1) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, size.mirrorFbo)
        gl.viewport(0, 0, size.mw, size.mh)
        gl.clearColor(0, 0, 0, 0)
        gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT)
        use(mesh, f, false, 1, -1, state)
        bind(1, size.mirror)
        gl.generateMipmap(gl.TEXTURE_2D)
      }

      full(sky, size.msaa, size.w, size.h)
      gl.clear(gl.DEPTH_BUFFER_BIT)
      gl.disable(gl.DEPTH_TEST)
      gl.uniformMatrix4fv(sky.at.uInv, false, invert(f))
      gl.uniform3f(sky.at.uEye, f[32], f[33], f[34])
      gl.uniform3f(sky.at.uSun, f[36], f[37], f[38])
      gl.uniform1i(sky.at.uScene, state.scene)
      gl.uniform1f(sky.at.uTime, state.time)
      gl.drawArrays(gl.TRIANGLES, 0, 3)
      gl.enable(gl.DEPTH_TEST)
      use(mesh, f, false, 0, 1, state)

      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, size.msaa)
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, size.resolved)
      gl.blitFramebuffer(0, 0, size.w, size.h, 0, 0, size.w, size.h, gl.COLOR_BUFFER_BIT, gl.NEAREST)
      gl.invalidateFramebuffer(gl.READ_FRAMEBUFFER, [gl.COLOR_ATTACHMENT0, gl.DEPTH_ATTACHMENT])
      gl.disable(gl.DEPTH_TEST)

      let from = { t: size.color, w: size.w, h: size.h }
      for (const [i, b] of size.bloom.entries()) {
        full(down, b.f, b.w, b.h)
        bind(0, from.t)
        gl.uniform1i(down.at.uT, 0)
        gl.uniform2f(down.at.uPx, 1 / from.w, 1 / from.h)
        gl.uniform1f(down.at.uCut, i ? 0 : 1.1)
        gl.drawArrays(gl.TRIANGLES, 0, 3)
        from = b
      }
      gl.enable(gl.BLEND)
      gl.blendFunc(gl.ONE, gl.ONE)
      for (let i = size.bloom.length - 1; i > 0; i--) {
        const b = size.bloom[i], to = size.bloom[i - 1]
        full(up, to.f, to.w, to.h)
        bind(0, b.t)
        gl.uniform1i(up.at.uT, 0)
        gl.uniform2f(up.at.uPx, 1 / b.w, 1 / b.h)
        gl.drawArrays(gl.TRIANGLES, 0, 3)
      }
      gl.disable(gl.BLEND)

      full(final, null, size.w, size.h)
      bind(0, size.color)
      bind(1, size.bloom[0].t)
      gl.uniform1i(final.at.uT, 0)
      gl.uniform1i(final.at.uB, 1)
      gl.uniform1f(final.at.uFade, state.fade)
      gl.drawArrays(gl.TRIANGLES, 0, 3)
    },
  }
}

function invert(m) {
  const o = new Float32Array(16)
  const b = []
  for (const [i, j] of [[0, 1], [0, 2], [0, 3], [1, 2], [1, 3], [2, 3]]) b.push(m[i] * m[4 + j] - m[j] * m[4 + i])
  for (const [i, j] of [[0, 1], [0, 2], [0, 3], [1, 2], [1, 3], [2, 3]]) b.push(m[8 + i] * m[12 + j] - m[8 + j] * m[12 + i])
  const d = 1 / (b[0] * b[11] - b[1] * b[10] + b[2] * b[9] + b[3] * b[8] - b[4] * b[7] + b[5] * b[6])
  o[0] = (m[5] * b[11] - m[6] * b[10] + m[7] * b[9]) * d
  o[1] = (m[2] * b[10] - m[1] * b[11] - m[3] * b[9]) * d
  o[2] = (m[13] * b[5] - m[14] * b[4] + m[15] * b[3]) * d
  o[3] = (m[10] * b[4] - m[9] * b[5] - m[11] * b[3]) * d
  o[4] = (m[6] * b[8] - m[4] * b[11] - m[7] * b[7]) * d
  o[5] = (m[0] * b[11] - m[2] * b[8] + m[3] * b[7]) * d
  o[6] = (m[14] * b[2] - m[12] * b[5] - m[15] * b[1]) * d
  o[7] = (m[8] * b[5] - m[10] * b[2] + m[11] * b[1]) * d
  o[8] = (m[4] * b[10] - m[5] * b[8] + m[7] * b[6]) * d
  o[9] = (m[1] * b[8] - m[0] * b[10] - m[3] * b[6]) * d
  o[10] = (m[12] * b[4] - m[13] * b[2] + m[15] * b[0]) * d
  o[11] = (m[9] * b[2] - m[8] * b[4] - m[11] * b[0]) * d
  o[12] = (m[5] * b[7] - m[4] * b[9] - m[6] * b[6]) * d
  o[13] = (m[0] * b[9] - m[1] * b[7] + m[2] * b[6]) * d
  o[14] = (m[13] * b[1] - m[12] * b[3] - m[14] * b[0]) * d
  o[15] = (m[8] * b[3] - m[9] * b[1] + m[10] * b[0]) * d
  return o
}
