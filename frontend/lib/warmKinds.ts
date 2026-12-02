// Which AI server kinds the 🔥 Warm up button loads. The operator ticks them in a small drop-down; the choice is remembered.
export const WARM_KINDS_KEY = 'robotapp_warm_kinds'                         // localStorage key (a JSON array of kind ids)
export const WARM_KIND_LIST: [string, string][] = [['vlms', 'VLMs'], ['visions', 'Visions'], ['voices', 'Voices'], ['vlas', 'VLAs']]
export const WARM_KINDS_DEFAULT: string[] = ['visions']                      // never saved yet: only the vision server

const ORDER = WARM_KIND_LIST.map(([id]) => id)

// A saved or edited value as a list of known kinds in the fixed order. Nothing saved (null) or unreadable gives the default;
// a saved empty list is kept (the operator ticked nothing).
export const parseWarmKinds = (raw: string | null): string[] => {
  if (raw === null) return [...WARM_KINDS_DEFAULT]
  try {
    const v: unknown = JSON.parse(raw)
    if (!Array.isArray(v)) return [...WARM_KINDS_DEFAULT]
    return ORDER.filter(id => v.includes(id))                                  // drop unknown ids, fix the order
  } catch { return [...WARM_KINDS_DEFAULT] }
}

export const readWarmKinds = (): string[] => {
  try { return parseWarmKinds(localStorage.getItem(WARM_KINDS_KEY)) } catch { return [...WARM_KINDS_DEFAULT] }
}

export const writeWarmKinds = (kinds: string[]): void => {
  try { localStorage.setItem(WARM_KINDS_KEY, JSON.stringify(parseWarmKinds(JSON.stringify(kinds)))) } catch { /* no storage */ }
}

// Tick or untick one kind; returns the new list in the fixed order.
export const toggleWarmKind = (kinds: string[], id: string): string[] =>
  ORDER.filter(k => (k === id ? !kinds.includes(k) : kinds.includes(k)))
