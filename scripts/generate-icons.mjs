import { mkdir } from 'node:fs/promises'
import sharp from 'sharp'

const mark = `
  <ellipse cx="256" cy="300" rx="170" ry="120" fill="url(#glow)" />
  <path
    d="M256 386c-38-25-82-37-132-35-8 .3-12-5-12-13V208c0-9 5-14 14-14 50-2 95 10 130 34 35-24 80-36 130-34 9 0 14 5 14 14v130c0 8-4 14-12 13-50-2-94 10-132 35Z"
    fill="#ffffff" fill-opacity="0.97" />
  <path d="M256 198v184" stroke="url(#spine)" stroke-width="13" stroke-linecap="round" opacity="0.9" />
  <path d="M154 240c26 1 52 7 72 19M154 281c26 1 52 7 72 19M154 322c26 1 52 7 72 19"
    stroke="#6D5EFC" stroke-width="10" stroke-linecap="round" opacity="0.26" />
  <path d="M358 240c-26 1-52 7-72 19M358 281c-26 1-52 7-72 19M358 322c-26 1-52 7-72 19"
    stroke="#6D5EFC" stroke-width="10" stroke-linecap="round" opacity="0.26" />
  <path d="M386 132l8 21 21 8-21 8-8 21-8-21-21-8 21-8 8-21Z" fill="#ffffff" opacity="0.92" />
  <circle cx="423" cy="194" r="7" fill="#ffffff" opacity="0.6" />
`

const defs = `
  <defs>
    <linearGradient id="bg" x1="64" y1="32" x2="448" y2="480" gradientUnits="userSpaceOnUse">
      <stop offset="0" stop-color="#5B4BF0" />
      <stop offset="0.52" stop-color="#8B5CF6" />
      <stop offset="1" stop-color="#EC4899" />
    </linearGradient>
    <radialGradient id="shine" cx="0" cy="0" r="1" gradientUnits="userSpaceOnUse" gradientTransform="translate(140 92) rotate(38) scale(430)">
      <stop stop-color="#ffffff" stop-opacity="0.34" />
      <stop offset="1" stop-color="#ffffff" stop-opacity="0" />
    </radialGradient>
    <radialGradient id="glow" cx="0" cy="0" r="1" gradientUnits="userSpaceOnUse" gradientTransform="translate(256 300) scale(180)">
      <stop stop-color="#ffffff" stop-opacity="0.26" />
      <stop offset="1" stop-color="#ffffff" stop-opacity="0" />
    </radialGradient>
    <linearGradient id="spine" x1="256" y1="196" x2="256" y2="382" gradientUnits="userSpaceOnUse">
      <stop stop-color="#8B5CF6" />
      <stop offset="1" stop-color="#EC4899" />
    </linearGradient>
  </defs>
`

function iconSvg({ rounded = true, padded = false } = {}) {
  const scale = padded ? 0.78 : 1
  const offset = (512 - 512 * scale) / 2
  const radius = rounded ? 116 : 0
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">
    ${defs}
    <rect width="512" height="512" rx="${radius}" fill="url(#bg)" />
    <rect width="512" height="512" rx="${radius}" fill="url(#shine)" />
    <g transform="translate(${offset} ${offset}) scale(${scale})">${mark}</g>
  </svg>`
}

await mkdir('public/icons', { recursive: true })

const jobs = [
  { file: 'public/icons/icon-192.png', size: 192, svg: iconSvg() },
  { file: 'public/icons/icon-512.png', size: 512, svg: iconSvg() },
  { file: 'public/icons/maskable-512.png', size: 512, svg: iconSvg({ rounded: false, padded: true }) },
  { file: 'public/icons/apple-touch-icon.png', size: 180, svg: iconSvg({ rounded: false }) },
  { file: 'public/icons/favicon-32.png', size: 32, svg: iconSvg() },
]

for (const job of jobs) {
  await sharp(Buffer.from(job.svg))
    .resize(job.size, job.size, { fit: 'cover' })
    .png({ compressionLevel: 9 })
    .toFile(job.file)
  console.log('wrote', job.file)
}
