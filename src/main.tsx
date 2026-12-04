import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { registerSW } from 'virtual:pwa-register'
// The reading font is serif by default, and no system serif reliably carries
// Vietnamese (U+1EA0–U+1EF9). Without this the browser decomposes "bất" into
// "bâ" plus a fallback accent, which is what tore words apart on screen.
// These are the combined Fontsource sheets: each subset keeps its own
// `unicode-range`, so the Vietnamese block is served from the Vietnamese file.
// The single-subset sheets omit the range and shadow each other.
import '@fontsource/noto-serif/400.css'
import '@fontsource/noto-serif/400-italic.css'
import '@fontsource/noto-serif/500.css'
import '@fontsource/noto-serif/600.css'
import App from './App'
import { reconcileLocalLibrary, requestDurableLocalStorage } from './lib/db'
import './index.css'

registerSW({ immediate: true })
void requestDurableLocalStorage()
  .then(() => reconcileLocalLibrary())
  .catch(() => undefined)

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
