/**
 * Shared, conservative Markdown → HTML conversion for the lore parsers.
 *
 * Handles: paragraphs, headings, flat lists, blockquotes / Obsidian callouts,
 * pipe tables, bold / italic, images (dropped), standard Markdown links and
 * `[[wikilinks]]`.
 *
 * Links are emitted as placeholders (`<a class="hbm-link" data-vault="…">`)
 * carrying a normalised vault-relative path. The build step resolves them to
 * `@UUID[Compendium…]` links once every entry has an id, and degrades any
 * that cannot be resolved to plain text (never raw `[x](y.md)` syntax).
 */

import { posix } from 'node:path';

export interface MarkdownOptions {
  /** Drop Obsidian `#tag #tag` lines. */
  skipTagLines?: boolean;
}

export const TAG_LINE = /^(#[a-zA-ZżźćąśęłóńŻŹĆĄŚĘŁÓŃ_-]+\s*)+$/;

// ---------------------------------------------------------------------------
// Link context (parsers are synchronous, so module state is safe)
// ---------------------------------------------------------------------------

let currentSource: string | undefined;

/** Run `fn` with relative links resolved against `vaultPath` (e.g. `npcs/Uczniowie/Aurora`). */
export function withLinkSource<T>(vaultPath: string | undefined, fn: () => T): T {
  const prev = currentSource;
  currentSource = vaultPath;
  try {
    return fn();
  } finally {
    currentSource = prev;
  }
}

/** `…/ObsidianNotes/npcs/A/B.md` → `npcs/A/B` (null if outside the vault). */
export function toVaultPath(absPath: string): string | null {
  const p = absPath.replace(/\\/g, '/');
  const m = p.match(/\/ObsidianNotes\/(.+?)(?:\.md)?$/i);
  return m ? m[1]! : null;
}

export function vaultKey(p: string): string {
  return p.normalize('NFC').toLowerCase();
}

function resolveVaultLink(href: string): string | null {
  let h = href.trim().replace(/^<|>$/g, '');
  if (/^[a-z][a-z0-9+.-]*:/i.test(h)) return null; // http:, mailto:, …
  const hash = h.indexOf('#');
  if (hash >= 0) h = h.slice(0, hash);
  if (!h) return null;
  try {
    h = decodeURIComponent(h);
  } catch {
    /* keep as-is */
  }
  h = h.replace(/\.md$/i, '');
  if (h.startsWith('./') || h.startsWith('../')) {
    const dir = currentSource ? posix.dirname(currentSource) : '.';
    h = posix.normalize(posix.join(dir, h));
  }
  h = h.replace(/^\/+/, '');
  if (h.startsWith('..')) return null;
  return h;
}

// ---------------------------------------------------------------------------
// Inline
// ---------------------------------------------------------------------------

const BR = '\u0001BR\u0001';

const escAttr = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

export function inline(s: string): string {
  let r = s
    .replace(/<img\b[^>]*>/gi, '')
    .replace(/<br\s*\/?>/gi, BR)
    .replace(/<\/?(?:ul|ol)>|<li>|<\/li>/gi, (t) => (/^<li>$/i.test(t) ? `${BR}• ` : ''))
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');

  // Images are dropped (vault-relative asset paths do not exist in Foundry).
  r = r.replace(/!\[[^\]]*\]\([^)]*\)/g, '').replace(/!\[\[[^\]]*\]\]/g, '');

  // Markdown links.
  r = r.replace(/\[([^\]]*)\]\(\s*(&lt;[^&]*?&gt;|(?:[^()\s]|\([^()]*\))+)\s*\)/g, (_m, label: string, href: string) => {
    const raw = href.replace(/&amp;/g, '&').replace(/^&lt;|&gt;$/g, '');
    if (/^https?:\/\//i.test(raw)) {
      return `<a href="${escAttr(raw)}" target="_blank" rel="noopener">${label}</a>`;
    }
    const vault = resolveVaultLink(raw);
    return vault ? `<a class="hbm-link" data-vault="${escAttr(vault)}">${label}</a>` : label;
  });

  // Wikilinks.
  r = r.replace(/\[\[([^\]|]*)(?:\|([^\]]+))?\]\]/g, (_m, target: string, label?: string) => {
    const t = target.trim();
    const text = (label ?? t.replace(/^#/, '')).trim();
    if (!t || t.startsWith('#')) return text;
    return `<a class="hbm-link" data-wiki="${escAttr(t.split('#')[0]!.trim())}">${text}</a>`;
  });

  r = r.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  r = r.replace(/(^|[\s(>])\*([^*\n]+)\*/g, '$1<em>$2</em>');
  return r.split(BR).join('<br>');
}

// ---------------------------------------------------------------------------
// Tables
// ---------------------------------------------------------------------------

const isTableLine = (l: string) => /^\s*\|/.test(l);
const SEPARATOR_ROW = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;

/** Split a table row on `|`, ignoring pipes inside `[[…]]` and escaped `\|`. */
function splitRow(line: string): string[] {
  let t = line.trim();
  if (t.startsWith('|')) t = t.slice(1);
  if (t.endsWith('|') && !t.endsWith('\\|')) t = t.slice(0, -1);
  const cells: string[] = [];
  let cur = '';
  let depth = 0;
  for (let i = 0; i < t.length; i++) {
    const c = t[i]!;
    if (c === '\\' && t[i + 1] === '|') { cur += '|'; i++; continue; }
    if (c === '[' && t[i + 1] === '[') { depth++; cur += '[['; i++; continue; }
    if (c === ']' && t[i + 1] === ']' && depth > 0) { depth--; cur += ']]'; i++; continue; }
    if (c === '|' && depth === 0) { cells.push(cur.trim()); cur = ''; continue; }
    cur += c;
  }
  cells.push(cur.trim());
  return cells;
}

function renderTable(rows: string[]): string {
  const hasHeader = rows.length > 1 && SEPARATOR_ROW.test(rows[1]!);
  const body = rows.filter((_, i) => !(hasHeader && i === 1));
  const cell = (tag: 'th' | 'td') => (c: string) => `<${tag}>${inline(c)}</${tag}>`;
  const out = ['<table>'];
  body.forEach((row, i) => {
    const cells = splitRow(row);
    const tag = hasHeader && i === 0 ? 'th' : 'td';
    if (tag === 'th') out.push('<thead>');
    out.push(`<tr>${cells.map(cell(tag)).join('')}</tr>`);
    if (tag === 'th') out.push('</thead><tbody>');
  });
  out.push(hasHeader ? '</tbody></table>' : '</table>');
  return out.join('\n');
}

/** Remove a leading infobox table (right after the frontmatter) from a note body. */
export function stripLeadingTable(lines: string[]): string[] {
  let i = 0;
  while (i < lines.length && lines[i]!.trim() === '') i++;
  if (i >= lines.length || !isTableLine(lines[i]!)) return lines;
  while (i < lines.length && isTableLine(lines[i]!)) i++;
  return lines.slice(i);
}

// ---------------------------------------------------------------------------
// Block level
// ---------------------------------------------------------------------------

export function markdownToHtml(lines: string[], opts: MarkdownOptions = {}): string {
  const out: string[] = [];
  let para: string[] = [];
  let listType: 'ul' | 'ol' | null = null;

  const flushPara = () => {
    if (para.length === 0) return;
    out.push(`<p>${inline(para.join(' ').trim())}</p>`);
    para = [];
  };
  const flushList = () => {
    if (listType) {
      out.push(`</${listType}>`);
      listType = null;
    }
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!.trimEnd();
    const trimmed = line.trim();

    if (trimmed === '' || (opts.skipTagLines && TAG_LINE.test(trimmed))) {
      flushPara();
      flushList();
      continue;
    }

    if (isTableLine(line)) {
      flushPara();
      flushList();
      const rows: string[] = [];
      while (i < lines.length && isTableLine(lines[i]!)) rows.push(lines[i++]!);
      i--;
      out.push(renderTable(rows));
      continue;
    }

    if (trimmed.startsWith('>')) {
      flushPara();
      flushList();
      const quote: string[] = [];
      while (i < lines.length && lines[i]!.trim().startsWith('>')) {
        quote.push(lines[i]!.trim().replace(/^>\s?/, ''));
        i++;
      }
      i--;
      // Obsidian callout: `> [!tip] Title`
      const callout = quote[0]?.match(/^\[!([a-z-]+)\][+-]?\s*(.*)$/i);
      if (callout) {
        const title = callout[2]!.trim();
        const rest = quote.slice(1);
        out.push(
          `<blockquote class="callout ${callout[1]!.toLowerCase()}">${title ? `<p><strong>${inline(title)}</strong></p>` : ''}${markdownToHtml(rest, opts)}</blockquote>`,
        );
      } else {
        out.push(`<blockquote>${markdownToHtml(quote, opts)}</blockquote>`);
      }
      continue;
    }

    const ulMatch = trimmed.match(/^[*\-]\s+(.+)$/);
    const olMatch = trimmed.match(/^\d+\.\s+(.+)$/);
    if (ulMatch) {
      flushPara();
      if (listType !== 'ul') { flushList(); listType = 'ul'; out.push('<ul>'); }
      out.push(`<li>${inline(ulMatch[1]!)}</li>`);
      continue;
    }
    if (olMatch) {
      flushPara();
      if (listType !== 'ol') { flushList(); listType = 'ol'; out.push('<ol>'); }
      out.push(`<li>${inline(olMatch[1]!)}</li>`);
      continue;
    }
    if (/^#{1,6}\s+/.test(trimmed)) {
      flushPara();
      flushList();
      const lvl = Math.min(6, (trimmed.match(/^#+/)?.[0].length ?? 2) + 1);
      out.push(`<h${lvl}>${inline(trimmed.replace(/^#+\s+/, ''))}</h${lvl}>`);
      continue;
    }

    flushList();
    para.push(line);
  }
  flushPara();
  flushList();
  return out.join('\n');
}

/** Plain-text page title from the first line, or null if it does not look like a title. */
export function titleFromLines(lines: string[]): string | null {
  const first = lines.find((l) => l.trim().length > 0)?.trim() ?? '';
  if (!first || /^[>|!\[\-*\d]/.test(first) && !/^#/.test(first)) return null;
  const bare = first.replace(/^#{1,6}\s+/, '').replace(/\*\*|\*/g, '');
  if (bare.length > 0 && bare.length <= 80 && !/[.!?]$/.test(bare)) return bare;
  return null;
}
