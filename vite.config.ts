import { cpSync, existsSync, readFileSync, statSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { networkInterfaces } from 'node:os'
import path from 'node:path'
import { fileURLToPath, URL } from 'node:url'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig, type Plugin } from 'vite'
import { VitePWA } from 'vite-plugin-pwa'

const PDFJS_ASSET_DIRS = ['cmaps', 'standard_fonts', 'wasm', 'iccs'] as const

function mimeTypeFor(filePath: string) {
  if (filePath.endsWith('.wasm')) return 'application/wasm'
  if (filePath.endsWith('.js') || filePath.endsWith('.mjs')) return 'application/javascript'
  if (filePath.endsWith('.ttf')) return 'font/ttf'
  if (filePath.endsWith('.bcmap') || filePath.endsWith('.pfb') || filePath.endsWith('.icc')) {
    return 'application/octet-stream'
  }
  return 'application/octet-stream'
}

/**
 * Serves PDF.js optional runtime assets (CMaps for CJK/CID fonts, standard
 * PDF fonts, WASM decoders for JBIG2/JPEG2000/ICC) from node_modules during
 * dev and copies them into dist/pdfjs/ on production builds. Loaded on demand
 * by pdf.js so initial page load pays zero cost while complex PDFs render cleanly.
 */
function pdfjsAssetsPlugin(): Plugin {
  const rootDir = fileURLToPath(new URL('.', import.meta.url))
  const pdfjsRoot = path.join(rootDir, 'node_modules', 'pdfjs-dist')
  let outDir = path.join(rootDir, 'dist')

  return {
    name: 'lumen-pdfjs-assets',
    configResolved(config) {
      outDir = path.resolve(config.root, config.build.outDir)
    },
    configureServer(server) {
      server.middlewares.use('/pdfjs', (req, res, next) => {
        const cleanUrl = (req.url ?? '').split('?')[0]
        const rel = decodeURIComponent(cleanUrl).replace(/^\/+/, '')
        const top = rel.split('/')[0]
        if (!PDFJS_ASSET_DIRS.includes(top as (typeof PDFJS_ASSET_DIRS)[number])) {
          next()
          return
        }
        const fullPath = path.resolve(pdfjsRoot, rel)
        if (!fullPath.startsWith(pdfjsRoot + path.sep) || !existsSync(fullPath)) {
          next()
          return
        }
        try {
          if (!statSync(fullPath).isFile()) {
            next()
            return
          }
          res.setHeader('Content-Type', mimeTypeFor(fullPath))
          res.setHeader('Cache-Control', 'public, max-age=86400')
          res.end(readFileSync(fullPath))
        } catch {
          next()
        }
      })
    },
    writeBundle() {
      for (const dir of PDFJS_ASSET_DIRS) {
        const src = path.join(pdfjsRoot, dir)
        const dest = path.join(outDir, 'pdfjs', dir)
        if (!existsSync(src)) continue
        cpSync(src, dest, { recursive: true, force: true })
      }
    },
  }
}

/**
 * Prints the address other devices on the same Wi-Fi should open.
 * The dev server already listens on every interface; this only makes the
 * network URL and its caveats impossible to miss.
 */
function lanPreviewBanner(): Plugin {
  let printed = false
  return {
    name: 'lumen-lan-banner',
    apply: 'serve',
    configureServer(server) {
      server.httpServer?.once('listening', () => {
        if (printed) return
        printed = true
        const addresses: string[] = []
        for (const entries of Object.values(networkInterfaces())) {
          for (const entry of entries ?? []) {
            if (entry.family === 'IPv4' && !entry.internal) addresses.push(entry.address)
          }
        }
        if (addresses.length === 0) return
        const bound = server.httpServer?.address()
        const port =
          bound && typeof bound === 'object' ? bound.port : (server.config.server.port ?? 5173)
        const lines = addresses.map((address) => `http://${address}:${port}/`)
        setTimeout(() => {
          console.log(
            `\n  \u001b[35m➜\u001b[0m  \u001b[1mXem trước trên thiết bị cùng mạng:\u001b[0m\n` +
              lines.map((url) => `     \u001b[36m${url}\u001b[0m`).join('\n') +
              `\n     \u001b[90mBản xem trước qua LAN chạy trên HTTP nên PWA/cài đặt ngoại tuyến bị tắt.\u001b[0m\n`,
          )
        }, 60)
      })
    },
  }
}

/**
 * Local same-origin AI relay middleware (`/__lumen_ai_proxy`) for Vite dev &
 * preview servers. Solves browser CORS / Private-Network-Access blocks when
 * talking to self-hosted OpenAI-compatible proxies (e.g. `localhost:8045/v1`,
 * Ollama, LiteLLM, CLIProxyAPI) while preserving real-time SSE streaming.
 */
function lumenAiProxyPlugin(): Plugin {
  const ALLOWED_PATH = /\/(?:models|chat\/completions|completions|interactions)(?:\/)?$/i

  const handler = (req: IncomingMessage, res: ServerResponse, next: () => void) => {
    const reqPath = (req.url ?? '').split('?')[0]
    if (reqPath !== '/__lumen_ai_proxy') {
      next()
      return
    }

    if (req.method === 'OPTIONS') {
      res.statusCode = 204
      res.setHeader('X-Lumen-Proxy', '1')
      res.end()
      return
    }

    if (req.method !== 'GET' && req.method !== 'POST') {
      res.statusCode = 405
      res.setHeader('X-Lumen-Proxy', '1')
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify({ error: { message: 'Method not allowed' } }))
      return
    }

    const rawTarget = req.headers['x-lumen-target']
    const target = Array.isArray(rawTarget) ? rawTarget[0] : rawTarget
    let parsedUrl: URL
    try {
      if (!target) throw new Error('missing')
      parsedUrl = new URL(target)
      if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
        throw new Error('protocol')
      }
      if (!ALLOWED_PATH.test(parsedUrl.pathname)) {
        throw new Error('path')
      }
    } catch {
      res.statusCode = 400
      res.setHeader('X-Lumen-Proxy', '1')
      res.setHeader('Content-Type', 'application/json')
      res.end(
        JSON.stringify({
          error: { message: 'URL endpoint AI không hợp lệ cho proxy nội bộ.' },
        }),
      )
      return
    }

    void (async () => {
      const controller = new AbortController()
      res.on('close', () => {
        if (!res.writableEnded) controller.abort()
      })

      try {
        const chunks: Buffer[] = []
        if (req.method === 'POST') {
          for await (const chunk of req) {
            chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
          }
        }
        const body = req.method === 'POST' ? Buffer.concat(chunks) : undefined

        const forwardHeaders: Record<string, string> = {}
        const copyHeader = (name: string) => {
          const val = req.headers[name]
          if (typeof val === 'string' && val.trim()) forwardHeaders[name] = val
        }
        copyHeader('authorization')
        copyHeader('content-type')
        copyHeader('x-goog-api-key')
        copyHeader('x-api-key')
        copyHeader('accept')

        const upstream = await fetch(parsedUrl.toString(), {
          method: req.method,
          headers: forwardHeaders,
          body,
          signal: controller.signal,
        })

        res.statusCode = upstream.status
        res.setHeader('X-Lumen-Proxy', '1')
        const ct = upstream.headers.get('content-type')
        if (ct) res.setHeader('Content-Type', ct)
        const cc = upstream.headers.get('cache-control')
        if (cc) res.setHeader('Cache-Control', cc)
        if (ct?.includes('text/event-stream')) {
          res.setHeader('Cache-Control', 'no-cache')
          res.setHeader('X-Accel-Buffering', 'no')
        }
        res.flushHeaders()

        if (!upstream.body) {
          res.end()
          return
        }

        const reader = upstream.body.getReader()
        try {
          while (true) {
            const { value, done } = await reader.read()
            if (done) break
            if (value) res.write(Buffer.from(value))
          }
        } finally {
          reader.releaseLock()
        }
        res.end()
      } catch (error) {
        if (controller.signal.aborted || res.writableEnded) return
        const causeCode = (error as { cause?: { code?: string } } | null)?.cause?.code
        const detail =
          causeCode === 'ECONNREFUSED'
            ? `Không có dịch vụ nào đang lắng nghe tại ${parsedUrl.origin} (ECONNREFUSED). Hãy kiểm tra proxy tự host đã khởi chạy đúng cổng chưa.`
            : causeCode === 'ENOTFOUND'
              ? `Không tìm thấy tên miền ${parsedUrl.hostname} (ENOTFOUND).`
              : error instanceof Error
                ? error.message
                : 'Lỗi kết nối tới endpoint AI.'
        res.statusCode = 502
        res.setHeader('X-Lumen-Proxy', '1')
        res.setHeader('Content-Type', 'application/json')
        res.end(JSON.stringify({ error: { message: detail } }))
      }
    })()
  }

  return {
    name: 'lumen-ai-proxy',
    configureServer(server) {
      server.middlewares.use(handler)
    },
    configurePreviewServer(server) {
      server.middlewares.use(handler)
    },
  }
}

export default defineConfig({
  base: './',
  plugins: [
    react(),
    tailwindcss(),
    lanPreviewBanner(),
    pdfjsAssetsPlugin(),
    lumenAiProxyPlugin(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['favicon.svg', 'icons/*.png'],
      manifest: {
        name: 'Lumen — Đọc PDF thông minh',
        short_name: 'Lumen',
        description:
          'Thư viện PDF cá nhân, đọc mượt mà, ghi chú, tìm kiếm và hoạt động hoàn toàn ngoại tuyến.',
        lang: 'vi',
        dir: 'ltr',
        start_url: './#/',
        scope: './',
        display: 'standalone',
        orientation: 'any',
        background_color: '#08080c',
        theme_color: '#08080c',
        categories: ['books', 'education', 'productivity'],
        icons: [
          {
            src: 'icons/icon-192.png',
            sizes: '192x192',
            type: 'image/png',
            purpose: 'any',
          },
          {
            src: 'icons/icon-512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'any',
          },
          {
            src: 'icons/maskable-512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'maskable',
          },
        ],
        shortcuts: [
          {
            name: 'Mở thư viện',
            short_name: 'Thư viện',
            description: 'Mở thư viện sách của bạn',
            url: './#/',
            icons: [{ src: 'icons/icon-192.png', sizes: '192x192' }],
          },
        ],
        file_handlers: [
          {
            action: './#/',
            accept: {
              'application/pdf': ['.pdf'],
              'application/epub+zip': ['.epub'],
              'application/x-mobipocket-ebook': ['.mobi', '.prc'],
              'application/vnd.amazon.ebook': ['.azw', '.azw3', '.kf8'],
              'application/x-fictionbook+xml': ['.fb2', '.fbz'],
              'application/vnd.comicbook+zip': ['.cbz'],
              'application/vnd.comicbook-rar': ['.cbr'],
              'application/x-cbt': ['.cbt'],
              'application/x-cb7': ['.cb7'],
            },
          },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,svg,png,woff2,mjs}'],
        globIgnores: ['pdfjs/**'],
        maximumFileSizeToCacheInBytes: 8 * 1024 * 1024,
        navigateFallback: 'index.html',
        navigateFallbackDenylist: [/^\/__lumen_ai_proxy/],
        cleanupOutdatedCaches: true,
        clientsClaim: true,
        skipWaiting: true,
        runtimeCaching: [
          {
            urlPattern: /\/pdfjs\/(?:cmaps|standard_fonts|wasm|iccs)\//,
            handler: 'CacheFirst',
            options: {
              cacheName: 'lumen-pdfjs-assets',
              expiration: {
                maxEntries: 320,
                maxAgeSeconds: 60 * 60 * 24 * 90,
              },
            },
          },
        ],
      },
      devOptions: {
        enabled: false,
      },
    }),
  ],
  resolve: {
    alias: [
      { find: '@', replacement: fileURLToPath(new URL('./src', import.meta.url)) },
      {
        find: /^pdfjs-dist$/,
        replacement: fileURLToPath(
          new URL('./node_modules/pdfjs-dist/legacy/build/pdf.mjs', import.meta.url),
        ),
      },
    ],
  },
  server: {
    // Reachable from phones and tablets on the same network.
    host: true,
    port: 5173,
    // mDNS names such as macbook.local are common on LAN previews.
    allowedHosts: true,
  },
  preview: {
    host: true,
    port: 4173,
    allowedHosts: true,
  },
  optimizeDeps: {
    exclude: ['node-unrar-js', '7z-wasm'],
  },
  build: {
    target: 'es2022',
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            {
              name: 'firebase',
              test: /[\\/]node_modules[\\/](?:@?firebase|idb)[\\/]/,
              priority: 20,
            },
            {
              name: 'archive-libs',
              test: /[\\/]node_modules[\\/](?:@zip\.js|fflate|node-unrar-js|7z-wasm)[\\/]/,
              priority: 18,
            },
            {
              name: 'react-vendor',
              test: /[\\/]node_modules[\\/](?:react|react-dom|react-router|react-router-dom|scheduler)[\\/]/,
              priority: 15,
            },
          ],
        },
      },
    },
  },
})
