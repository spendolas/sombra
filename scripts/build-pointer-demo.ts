/**
 * Builds the pointer + host-image demo scene (scripts/lib/pointer-demo-graph.ts) into
 * docs/embed-inputs/: pointer-warp.sombra (open it in the editor) and pointer-warp.ombra
 * (the published scene a host mounts). Run: npx tsx scripts/build-pointer-demo.ts
 */
import { writeFileSync } from 'node:fs'
import { deflateSync } from 'node:zlib'
import { resolve } from 'node:path'
import { initializeNodeLibrary } from '../src/nodes'
import { publishScene } from '../src/embed/publish'
import { exportToFile, encodeSombraPackage } from '../src/utils/sombra-file'
import { buildPointerDemo } from './lib/pointer-demo-graph'

initializeNodeLibrary()
// publishScene adds the WGSL shaders only when it sees WebGPU; Node has none, so say so — otherwise the
// scene would carry GLSL only and a WebGPU browser would silently fall back to WebGL2.
;(globalThis as { navigator?: unknown }).navigator ??= { gpu: {} }

/** A 128×128 PNG (RGB gradient + faint grid) — the placeholder until the host calls setImage. */
function placeholderPng(): string {
  const W = 128, H = 128
  const raw = Buffer.alloc((W * 3 + 1) * H)
  for (let y = 0; y < H; y++) {
    raw[y * (W * 3 + 1)] = 0
    for (let x = 0; x < W; x++) {
      const o = y * (W * 3 + 1) + 1 + x * 3
      const grid = (x % 16 === 0 || y % 16 === 0) ? 40 : 0
      raw[o] = Math.min(255, 40 + x + grid); raw[o + 1] = Math.min(255, 60 + y + grid); raw[o + 2] = Math.min(255, 200 - (x + y) / 2 + grid)
    }
  }
  const crcT = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0 })
  const crc = (b: Buffer) => { let c = 0xffffffff; for (const v of b) c = crcT[(c ^ v) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0 }
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length)
    const td = Buffer.concat([Buffer.from(type, 'ascii'), data])
    const c = Buffer.alloc(4); c.writeUInt32BE(crc(td))
    return Buffer.concat([len, td, c])
  }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(W, 0); ihdr.writeUInt32BE(H, 4); ihdr[8] = 8; ihdr[9] = 2
  const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))])
  return `data:image/png;base64,${png.toString('base64')}`
}

const g = buildPointerDemo(placeholderPng())
const out = resolve(import.meta.dirname, '..', 'docs', 'embed-inputs')
const res = publishScene(g.nodes, g.edges)
writeFileSync(resolve(out, 'pointer-warp.ombra'), res.sceneBytes)
writeFileSync(resolve(out, 'pointer-warp.sombra'), encodeSombraPackage(exportToFile(g.nodes, g.edges)))
console.log('hostImages:', JSON.stringify(res.hostImages))
console.log('knobs:', res.manifest.map((k) => k.key).join(', '))
console.log(`wrote pointer-warp.ombra (${res.fileBytes} B) + .sombra`)
