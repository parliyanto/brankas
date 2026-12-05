import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'

function png(size, pixels) {
  const raw = Buffer.alloc((size * 4 + 1) * size)
  for (let y = 0; y < size; y += 1) {
    const row = y * (size * 4 + 1)
    raw[row] = 0
    for (let x = 0; x < size; x += 1) {
      const i = row + 1 + x * 4
      const [r, g, b, a] = pixels(x, y)
      raw[i] = r
      raw[i + 1] = g
      raw[i + 2] = b
      raw[i + 3] = a
    }
  }
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(size, 0)
  ihdr.writeUInt32BE(size, 4)
  ihdr[8] = 8
  ihdr[9] = 6
  return Buffer.concat([
    signature,
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

function chunk(type, data) {
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.length)
  const body = Buffer.concat([Buffer.from(type), data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(body) >>> 0)
  return Buffer.concat([length, body, crc])
}

const table = new Uint32Array(256)
for (let n = 0; n < 256; n += 1) {
  let c = n
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  table[n] = c
}
function crc32(buf) {
  let c = 0xffffffff
  for (const byte of buf) c = table[(c ^ byte) & 255] ^ (c >>> 8)
  return c ^ 0xffffffff
}

function paint(size) {
  const bg = [18, 23, 20, 255]
  const lime = [214, 242, 92, 255]
  const ink = [18, 23, 20, 255]
  const margin = size * 0.08
  const radius = size * 0.22
  const cx = size * 0.42
  const cy = size * 0.48
  const head = size * 0.13
  const stroke = Math.max(3, size * 0.045)
  return (x, y) => {
    const inset = rounded(x, y, margin, size - margin, radius)
    if (inset > 0) return bg
    if (key(x, y, cx, cy, head, stroke, size)) return ink
    return lime
  }
}

function rounded(x, y, x0, x1, radius) {
  const cx = Math.min(Math.max(x, x0 + radius), x1 - radius)
  const cy = Math.min(Math.max(y, x0 + radius), x1 - radius)
  const dx = x - cx
  const dy = y - cy
  return Math.hypot(dx, dy) - radius
}

function key(x, y, cx, cy, head, stroke, size) {
  const dx = x - cx
  const dy = y - cy
  const dist = Math.hypot(dx, dy)
  const ring = Math.abs(dist - head) <= stroke / 2 && dist <= head + stroke
  const shaftY = Math.abs(dy) <= stroke / 2
  const shaft = shaftY && x >= cx + head * 0.6 && x <= cx + head + size * 0.28
  const tooth1 = x >= cx + head + size * 0.12 && x <= cx + head + size * 0.12 + stroke && y >= cy && y <= cy + size * 0.08
  const tooth2 = x >= cx + head + size * 0.22 && x <= cx + head + size * 0.22 + stroke && y >= cy && y <= cy + size * 0.055
  return ring || shaft || tooth1 || tooth2
}

const dir = path.resolve('public/icons')
fs.mkdirSync(dir, { recursive: true })
for (const size of [192, 512]) {
  fs.writeFileSync(path.join(dir, `icon-${size}.png`), png(size, paint(size)))
}
