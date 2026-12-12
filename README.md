# Lumen

Local-first multi-format PDF, ebook, and comic reader PWA with SHA-256 persistence, spaced-repetition review, optional cloud sync, and a BYOK AI reading panel.

**Live:** [leducisme.cv/lumen/](https://leducisme.cv/lumen/) · **Stack:** TypeScript, React 19, Vite 8, Tailwind CSS v4, Dexie, PDF.js · **Author:** [Lê Đức](https://leducisme.cv)


<p align="center">
  <a href="https://leducisme.cv/lumen/">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="./docs/preview-dark.png" />
      <source media="(prefers-color-scheme: light)" srcset="./docs/preview-light.png" />
      <img alt="Lumen — Local-first PDF and ebook reader interface" src="./docs/preview-light.png" width="100%" />
    </picture>
  </a>
</p>

---

## Overview

Lumen is engineered as an offline-capable personal reading workspace with Vietnamese-first typography (`Be Vietnam Pro` and `Noto Serif`). Documents stay stored locally in IndexedDB via Dexie, with optional Firebase / Supabase sync when configured.

## Core Capabilities

- **Multi-Format & Archive Support** — Reads PDF via `pdfjs-dist` and unpacks archive-backed reading formats (`.zip`, `.7z`, `.rar`) directly in the browser using `@zip.js/zip.js`, `7z-wasm`, `fflate`, and `node-unrar-js`.
- **Local-First Persistence** — Stores library metadata, reading progress, annotations, and search state in IndexedDB (`dexie` / `dexie-react-hooks`) with SHA-256 asset identity and offline PWA caching (`vite-plugin-pwa`).
- **Reading & Study Workspace** — Dedicated ebook, page-turn (`PagedView`), and comic readers, alongside an integrated BYOK AI panel (`AiPanelTab` / `AiMarkdown`).
- **Optional Cloud Sync & Book Sharing** — Supports Firebase authentication and cloud backup (`VITE_STORAGE_PROVIDER=auto`, defaulting to Firestore chunks or optional Supabase Storage).

## Technical Stack

| Layer | Technologies |
|---|---|
| **UI & Routing** | React 19, TypeScript, React Router 7, Tailwind CSS v4, Lucide Icons, Sonner |
| **Storage & Offline** | Dexie (IndexedDB), `vite-plugin-pwa` |
| **Document & Archive Engines** | `pdfjs-dist`, `@zip.js/zip.js`, `7z-wasm`, `fflate`, `node-unrar-js` |
| **Typography** | `@fontsource/be-vietnam-pro`, `@fontsource/noto-serif` |
| **Optional Cloud** | Firebase (`firebase`), Supabase Storage |

## Local Development

```bash
npm install
npm run dev      # Start Vite dev server
npm run build    # Type-check and build production bundle
npm run lint     # Run oxlint
npm run preview  # Preview production build
```

To enable optional cloud sync, copy `.env.example` to `.env` and fill in your `VITE_FIREBASE_*` (and optional `VITE_SUPABASE_*`) variables.