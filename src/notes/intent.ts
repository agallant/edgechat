/**
 * Whether a message explicitly asks about your notes ("what do my notes say about…",
 * "notes: wifi password"), and the question with that phrasing removed.
 */
export function detectNotesQuery(text: string): string | null {
  const t = text.trim();
  const prefix = /^(?:my\s+)?notes?\s*[:>]\s*(.+)$/is.exec(t);
  if (prefix?.[1]) return prefix[1].trim();
  const phrase =
    /\b(?:in|from|according to|based on|using|search|check|look (?:in|through)|what do)\s+(?:my|the|our)\s+notes?\b(?:\s+say)?/i;
  if (!phrase.test(t)) return null;
  const rest = t.replace(phrase, ' ').replace(/\s+/g, ' ').replace(/^[\s,:;-]+|[\s,;-]+$/g, '').trim();
  return rest.length > 1 ? rest : t;
}
