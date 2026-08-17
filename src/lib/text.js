/** "ALONSO CANO" / "BLANCO ARGIBAY - MULLER" → "Alonso Cano" / "Blanco Argibay - Muller" */
const KEEP_LOWER = new Set(['de', 'del', 'la', 'las', 'el', 'los', 'y', 'a', 'en']);

export function titleCaseName(name) {
  if (!name) return name;
  return name
    .toLowerCase()
    .split(/\s+/)
    .map((w, i) =>
      KEEP_LOWER.has(w) && i > 0 ? w : w.charAt(0).toUpperCase() + w.slice(1)
    )
    .join(' ');
}
