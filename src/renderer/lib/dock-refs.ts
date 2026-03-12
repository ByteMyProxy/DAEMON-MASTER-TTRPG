/**
 * Registry mapping componentKey -> HTMLElement for dock icons.
 * Used by WindowFrame minimize/restore animation to get the target position.
 */
const dockIconRefs = new Map<string, HTMLElement>()

export function registerDockIconRef(componentKey: string, el: HTMLElement | null): void {
  if (el) {
    dockIconRefs.set(componentKey, el)
  } else {
    dockIconRefs.delete(componentKey)
  }
}

export function getDockIconRect(componentKey: string): DOMRect | null {
  const el = dockIconRefs.get(componentKey)
  return el ? el.getBoundingClientRect() : null
}
