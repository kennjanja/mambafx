/**
 * Phase 4.8.5.9 (LOW-2) - shared source scanner for forbidden unfenced
 * administrative mutation aliases in `src/preparation/**`.
 *
 * Tokenizes source so that comments and string literals are never mistaken for
 * code identifiers, while still detecting bracket-notation access with a string
 * literal. No external dependencies.
 */

export const PROHIBITED_ALIASES = Object.freeze(['updateStatus', 'expireRecord', 'cancelActiveOrReady']);

export function tokenize(source) {
  const tokens = [];
  const n = source.length;
  let i = 0;
  while (i < n) {
    const ch = source[i];
    const next = source[i + 1];
    if (ch === '/' && next === '/') { i += 2; while (i < n && source[i] !== '\n') i += 1; continue; }
    if (ch === '/' && next === '*') { i += 2; while (i < n && !(source[i] === '*' && source[i + 1] === '/')) i += 1; i += 2; continue; }
    if (ch === '\'' || ch === '"') {
      const quote = ch; let j = i + 1; let value = '';
      while (j < n && source[j] !== quote) {
        if (source[j] === '\\') { value += source[j + 1]; j += 2; } else { value += source[j]; j += 1; }
      }
      tokens.push({ type: 'string', value });
      i = j + 1; continue;
    }
    if (ch === '`') {
      let j = i + 1; let value = '';
      while (j < n && source[j] !== '`') {
        if (source[j] === '\\') { value += source[j + 1]; j += 2; continue; }
        if (source[j] === '$' && source[j + 1] === '{') {
          let depth = 1; let k = j + 2; const start = k;
          while (k < n && depth > 0) {
            if (source[k] === '{') depth += 1;
            else if (source[k] === '}') depth -= 1;
            k += 1;
          }
          const expr = source.slice(start, k - 1);
          for (const t of tokenize(expr)) tokens.push(t);
          j = k; continue;
        }
        value += source[j]; j += 1;
      }
      tokens.push({ type: 'template', value });
      i = j + 1; continue;
    }
    if (/[A-Za-z_$]/.test(ch)) {
      let j = i;
      while (j < n && /[A-Za-z0-9_$]/.test(source[j])) j += 1;
      tokens.push({ type: 'ident', value: source.slice(i, j) });
      i = j; continue;
    }
    if (/\s/.test(ch)) { i += 1; continue; }
    tokens.push({ type: 'punct', value: ch });
    i += 1;
  }
  return tokens;
}

/**
 * Scan a source string for any use of a prohibited unfenced administrative
 * alias: identifier usage (direct call, destructuring, aliasing, .bind, imports,
 * re-exports) OR bracket access with a string/template literal.
 * Comments and plain string literals never produce hits.
 */
export function scanForProhibitedAliases(source) {
  const tokens = tokenize(source);
  const hits = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const t = tokens[i];
    if (t.type === 'ident' && PROHIBITED_ALIASES.includes(t.value)) {
      hits.push({ name: t.value, index: i, form: 'identifier' });
    }
    if (t.type === 'punct' && t.value === '[' && tokens[i + 1]
      && (tokens[i + 1].type === 'string' || tokens[i + 1].type === 'template')
      && PROHIBITED_ALIASES.includes(tokens[i + 1].value)) {
      hits.push({ name: tokens[i + 1].value, index: i, form: 'bracket' });
    }
  }
  return hits;
}
