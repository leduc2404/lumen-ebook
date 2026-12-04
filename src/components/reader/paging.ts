/** Spread maths shared by the paged renderer and keyboard navigation. */

export function spreadStart(page: number) {
  if (page <= 1) return 1
  return page % 2 === 0 ? page : page - 1
}

export function spreadPages(page: number, numPages: number) {
  const start = spreadStart(page)
  if (start >= numPages) return [numPages]
  return start + 1 <= numPages ? [start, start + 1] : [start]
}

export function nextPage(page: number, numPages: number, spread: boolean) {
  if (!spread) return Math.min(numPages, page + 1)
  const start = spreadStart(page)
  const step = start <= 1 ? 1 : 2
  return Math.min(numPages, start + step)
}

export function previousPage(page: number, spread: boolean) {
  if (!spread) return Math.max(1, page - 1)
  const start = spreadStart(page)
  if (start <= 2) return 1
  return start - 2
}
