import { deflateSync } from "node:zlib"
import { mkdirSync, writeFileSync } from "node:fs"
import path from "node:path"
import { BRAND_COLOURS } from "../../../packages/shared/src/brand"

const SIZE = 128
const SAMPLES = 4
const RADIUS = 34

function hex(value: string): [number, number, number] {
  return [
    Number.parseInt(value.slice(1, 3), 16),
    Number.parseInt(value.slice(3, 5), 16),
    Number.parseInt(value.slice(5, 7), 16),
  ]
}

function crc32(data: Buffer): number {
  let crc = 0xffffffff
  for (const byte of data) {
    crc ^= byte
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0)
    }
  }
  return (crc ^ 0xffffffff) >>> 0
}

function chunk(type: string, data: Buffer): Buffer {
  const name = Buffer.from(type, "ascii")
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.length)
  const checksum = Buffer.alloc(4)
  checksum.writeUInt32BE(crc32(Buffer.concat([name, data])))
  return Buffer.concat([length, name, data, checksum])
}

const ink = hex(BRAND_COLOURS.ink)
const orange = hex(BRAND_COLOURS.hotOrange)
const rows: Buffer[] = []
for (let y = 0; y < SIZE; y += 1) {
  const row = Buffer.alloc(1 + SIZE * 4)
  row[0] = 0
  for (let x = 0; x < SIZE; x += 1) {
    let covered = 0
    for (let sampleY = 0; sampleY < SAMPLES; sampleY += 1) {
      for (let sampleX = 0; sampleX < SAMPLES; sampleX += 1) {
        const dx = x + (sampleX + 0.5) / SAMPLES - SIZE / 2
        const dy = y + (sampleY + 0.5) / SAMPLES - SIZE / 2
        if (dx * dx + dy * dy <= RADIUS * RADIUS) covered += 1
      }
    }
    const alpha = covered / (SAMPLES * SAMPLES)
    const offset = 1 + x * 4
    row[offset] = Math.round(ink[0] * (1 - alpha) + orange[0] * alpha)
    row[offset + 1] = Math.round(ink[1] * (1 - alpha) + orange[1] * alpha)
    row[offset + 2] = Math.round(ink[2] * (1 - alpha) + orange[2] * alpha)
    row[offset + 3] = 255
  }
  rows.push(row)
}

const header = Buffer.alloc(13)
header.writeUInt32BE(SIZE, 0)
header.writeUInt32BE(SIZE, 4)
header[8] = 8
header[9] = 6
header[10] = 0
header[11] = 0
header[12] = 0

const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk("IHDR", header),
  chunk("IDAT", deflateSync(Buffer.concat(rows))),
  chunk("IEND", Buffer.alloc(0)),
])

const output = path.resolve(import.meta.dir, "../images/icon.png")
mkdirSync(path.dirname(output), { recursive: true })
writeFileSync(output, png)
console.log(`wrote ${output}`)
