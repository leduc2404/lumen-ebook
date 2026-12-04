import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

export interface ViewInsets {
  /** Pixels of floating chrome that overlap the top of the reading area. */
  top: number
  /** Pixels of floating chrome that overlap the bottom of the reading area. */
  bottom: number
}

/** Gap between the mobile bar and the bottom of the shell (`bottom-2`). */
const FOOTER_GAP = 8
/** Breathing room kept between the page and whatever chrome is on screen. */
const MARGIN = 10

const readHeight = (element: HTMLElement) => element.getBoundingClientRect().height

/**
 * Callback ref that reports the box height of whatever it is attached to.
 *
 * A callback ref rather than a RefObject because the mobile bar mounts and
 * unmounts with the chrome: an effect keyed on a ref object would keep holding
 * the detached node and never measure its replacement. Transforms are ignored,
 * so sliding the bar off screen does not change the number.
 */
function useMeasuredHeight() {
  const [height, setHeight] = useState(0)
  const observer = useRef<ResizeObserver | null>(null)

  const attach = useCallback((element: HTMLElement | null) => {
    observer.current?.disconnect()
    observer.current = null
    if (!element) {
      setHeight(0)
      return
    }
    const update = () => setHeight(Math.max(0, Math.round(readHeight(element))))
    update()
    const next = new ResizeObserver(update)
    next.observe(element)
    observer.current = next
  }, [])

  useEffect(() => () => observer.current?.disconnect(), [])

  return [attach, height] as const
}

/**
 * The single source of truth for how much of the reading area the chrome covers.
 *
 * Geometry, padding and every view derive from these numbers, so a page can no
 * longer be fitted to one size and laid out in another — which is what cropped
 * pages at 100% zoom.
 */
export function useViewInsets({
  headerOverlays,
  footerOverlays,
}: {
  /** True when the header floats over the text instead of sitting above it. */
  headerOverlays: boolean
  /** True when the mobile bar floats over the text. */
  footerOverlays: boolean
}) {
  const [attachHeader, headerHeight] = useMeasuredHeight()
  const [attachFooter, footerHeight] = useMeasuredHeight()

  const insets = useMemo<ViewInsets>(
    () => ({
      top: (headerOverlays ? headerHeight : 0) + MARGIN,
      bottom: (footerOverlays ? footerHeight + FOOTER_GAP : 0) + MARGIN,
    }),
    [footerHeight, footerOverlays, headerHeight, headerOverlays],
  )

  return { attachHeader, attachFooter, insets }
}
