declare module '@/lib/foliate/view.js' {
  export interface FoliateMetadata {
    title?: string | Record<string, string>
    subtitle?: string | Record<string, string>
    author?: string | Array<string | { name?: string | Record<string, string> }> | { name?: string | Record<string, string> }
    publisher?: string | { name?: string | Record<string, string> }
    language?: string | string[]
    description?: string
    subject?: Array<string | { name?: string }>
    identifier?: string
    belongsTo?: {
      series?: { name?: string | Record<string, string>; position?: string | number; total?: string | number }
      collection?: { name?: string | Record<string, string>; position?: string | number }
    }
  }

  export interface FoliateTocItem {
    label: string
    href: string
    subitems?: FoliateTocItem[] | null
  }

  export interface FoliateSection {
    id: string
    linear?: string
    cfi?: string
    size?: number
    load?: () => Promise<string>
    unload?: () => void
    createDocument?: () => Promise<Document>
    resolveHref?: (href: string) => string
  }

  export interface FoliateBook {
    metadata?: FoliateMetadata
    toc?: FoliateTocItem[]
    landmarks?: Array<{ type: string[]; href: string; label?: string }>
    sections: FoliateSection[]
    dir?: 'ltr' | 'rtl'
    rendition?: {
      layout?: 'pre-paginated' | 'reflowable'
      spread?: string
      orientation?: string
    }
    getCover?: () => Promise<Blob | null>
    destroy?: () => void
    resolveHref?: (href: string) => { index: number; anchor?: (doc: Document) => Range | Element | null } | Promise<{ index: number; anchor?: (doc: Document) => Range | Element | null }>
    splitTOCHref?: (href: string) => [string, string | null]
    getTOCFragment?: (doc: Document, id: string) => Element | null
    isExternal?: (uri: string) => boolean
  }

  export interface FoliateRelocateDetail {
    fraction: number
    section?: { current: number; total: number }
    location?: { current: number; next: number; total: number }
    tocItem?: { label?: string; href?: string; id?: number }
    pageItem?: { label?: string }
    cfi?: string
    range?: Range
    index?: number
  }

  export interface FoliateRenderer extends HTMLElement {
    setStyles?: (styles: string | string[]) => void
    getContents: () => Array<{ index: number; doc: Document; overlayer?: unknown }>
    scrollToAnchor?: (anchor: Range | Element, select?: boolean) => void
    next?: () => Promise<void>
    prev?: () => Promise<void>
    goTo?: (target: unknown) => Promise<void>
    goLeft?: () => Promise<void>
    goRight?: () => Promise<void>
    primaryIndex?: number
  }

  export interface FoliateViewElement extends HTMLElement {
    book: FoliateBook
    renderer: FoliateRenderer
    isFixedLayout: boolean
    lastLocation: FoliateRelocateDetail | null
    history: {
      canGoBack: boolean
      canGoForward: boolean
      back: () => void
      forward: () => void
      clear: () => void
    }
    open: (file: File | Blob | FoliateBook) => Promise<void>
    close: () => void
    init: (opts: { lastLocation?: string | { fraction: number } | number; showTextStart?: boolean }) => Promise<void>
    goTo: (target: string | number | { fraction: number; index?: number }) => Promise<unknown>
    goToFraction: (fraction: number) => Promise<void>
    goLeft: () => Promise<void>
    goRight: () => Promise<void>
    next: (distance?: number) => Promise<void>
    prev: (distance?: number) => Promise<void>
    getCFI: (index: number, range?: Range) => string
    resolveNavigation: (target: unknown) => Promise<{ index: number; anchor?: (doc: Document) => Range | Element | null } | null>
    addAnnotation: (annotation: { value: string; color?: string; note?: string }, remove?: boolean) => Promise<unknown>
    deleteAnnotation: (annotation: { value: string }) => Promise<unknown>
    search: (opts: { query: string; index?: number; matchCase?: boolean; matchDiacritics?: boolean }) => AsyncGenerator<{
      progress?: number
      cfi?: string
      excerpt?: { pre: string; match: string; post: string }
      label?: string
      subitems?: Array<{ cfi: string; excerpt?: { pre: string; match: string; post: string } }>
    }>
    clearSearch: () => void
  }

  export function makeBook(file: File | Blob): Promise<FoliateBook>
  export const View: { new (): FoliateViewElement }
}

declare module '@/lib/foliate/overlayer.js' {
  export class Overlayer {
    static highlight(rects: DOMRect[], options?: { color?: string; padding?: number }): SVGElement
    static underline(rects: DOMRect[], options?: { color?: string; width?: number }): SVGElement
    static squiggly(rects: DOMRect[], options?: { color?: string; width?: number }): SVGElement
    static outline(rects: DOMRect[], options?: { color?: string; width?: number }): SVGElement
  }
}

declare module '@/lib/foliate/mobi.js' {
  export function isMOBI(file: Blob): Promise<boolean>
  export function readMobiMetadata(
    file: Blob,
    options?: { unzlib?: (data: Uint8Array) => Uint8Array },
  ): Promise<{
    metadata?: import('@/lib/foliate/view.js').FoliateMetadata
    getCover?: () => Promise<Blob | null>
  }>
  export class MOBI {
    constructor(opts?: { unzlib?: (data: Uint8Array) => Uint8Array })
    open(file: Blob, opts?: { metadataOnly?: boolean }): Promise<import('@/lib/foliate/view.js').FoliateBook>
  }
}

declare module '@/lib/foliate/epub.js' {
  export class EPUB {
    constructor(loader: {
      entries: Array<{ filename: string; uncompressedSize?: number }>
      loadText: (name: string) => Promise<string | null>
      loadBlob: (name: string, type?: string) => Promise<Blob | null>
      getSize: (name: string) => number
    })
    init(): Promise<import('@/lib/foliate/view.js').FoliateBook>
  }
}

declare module '@/lib/foliate/fb2.js' {
  export function makeFB2(file: Blob): Promise<import('@/lib/foliate/view.js').FoliateBook>
}

declare module '@/lib/foliate/footnotes.js' {
  export class FootnoteHandler extends EventTarget {
    handle(book: import('@/lib/foliate/view.js').FoliateBook, e: { a: HTMLAnchorElement; href: string }): Promise<boolean>
  }
}
