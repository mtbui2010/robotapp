// How many camera images the grid shows side by side. The operator picks it; the choice is remembered for the next visit.
export const GRID_COLUMNS_KEY = 'robotapp_grid_columns'  // localStorage key (one value for the whole browser)
export const GRID_COLUMNS_DEFAULT = 2                     // used when nothing was saved or the saved value is unusable
export const GRID_COLUMNS_MIN = 1
export const GRID_COLUMNS_MAX = 6
export const GRID_COLUMNS_OPTIONS = [1, 2, 3, 4, 5, 6]     // what the picker offers

// Turn any saved or typed value into a whole number inside the allowed range; anything else gives the default.
export const parseGridColumns = (raw: unknown): number => {
  const n = typeof raw === 'number' ? raw : Number(raw)               // storage gives a string
  if (raw === null || raw === undefined || raw === '' || !Number.isInteger(n)) return GRID_COLUMNS_DEFAULT
  return Math.min(GRID_COLUMNS_MAX, Math.max(GRID_COLUMNS_MIN, n))   // clamp a stale or edited value
}

// Read the remembered choice; no storage (private mode, server render) means the default.
export const readGridColumns = (): number => {
  try { return parseGridColumns(localStorage.getItem(GRID_COLUMNS_KEY)) } catch { return GRID_COLUMNS_DEFAULT }
}

// Remember the choice for the next visit; a full or blocked storage is not an error for the picker.
export const writeGridColumns = (n: number): void => {
  try { localStorage.setItem(GRID_COLUMNS_KEY, String(parseGridColumns(n))) } catch { /* no storage */ }
}
