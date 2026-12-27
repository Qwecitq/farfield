import { deflateSync } from 'node:zlib'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')

function crc32(buf) {
  let crc = ~0
  for (let i = 0; i < buf.length; i += 1) {
    crc ^= buf[i]
    for (let j = 0; j < 8; j += 1) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1))
  }
  return ~crc >>> 0
}

function chunk(type, data) {
  const typeBuf = Buffer.from(type)
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length)
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])))
  return Buffer.concat([len, typeBuf, data, crc])
}

function png(size, paint) {
  const raw = Buffer.alloc((size * 4 + 1) * size)
  for (let y = 0; y < size; y += 1) {
    raw[y * (size * 4 + 1)] = 0
    for (let x = 0; x < size; x += 1) {
      const [r, g, b, a] = paint(x, y, size)
      const i = y * (size * 4 + 1) + 1 + x * 4
      raw[i] = r
      raw[i + 1] = g
      raw[i + 2] = b
      raw[i + 3] = a
    }
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(size, 0)
  ihdr.writeUInt32BE(size, 4)
  ihdr[8] = 8
  ihdr[9] = 6
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

function paint(x, y, size) {
  const nx = x / size
  const ny = y / size
  const bg = [244, 241, 234, 255]
  const ink = [28, 27, 24, 255]
  const accent = [61, 83, 76, 255]
  const cx = 0.5
  const cy = 0.44
  const dx = nx - cx
  const dy = ny - cy
  const r = Math.sqrt(dx * dx + dy * dy)
  if (Math.abs(ny - 0.62) < 0.012 && nx > 0.16 && nx < 0.84) return accent
  if (r < 0.035) return accent
  if (r > 0.105 && r < 0.128) return ink
  return bg
}

mkdirSync(join(root, 'public/icons'), { recursive: true })
for (const size of [192, 512]) {
  const buf = png(size, paint)
  if (size === 192) writeFileSync(join(root, 'public/icons/icon-192.png'), buf)
  if (size === 512) writeFileSync(join(root, 'public/icons/icon-512.png'), buf)
}
console.log('icons written')
