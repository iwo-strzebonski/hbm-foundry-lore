/**
 * Topical vault-folder parser.
 *
 * Recursively walks a folder and converts every `.md` file into a
 * `JournalDoc`. Strips YAML frontmatter, the infobox table that follows it
 * and Obsidian tag lines; converts the remaining body to HTML pages (one per
 * `____` separator). Obsidian directories are NOT flattened: each doc records
 * its `folderPath` so the build can recreate them as Foundry folders.
 *
 * Notes with no content at all (empty stubs) are skipped - they would only
 * show up as blank, broken entries.
 *
 * Stable `_id` derivation: `slugify(packId + '/' + relativePathWithoutExt)`.
 */

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { resolve, relative, basename, extname, sep } from 'node:path';
import type { JournalDoc, JournalPage } from './journal-parser';
import { markdownToHtml, stripLeadingTable, titleFromLines, toVaultPath, withLinkSource } from './markdown';

export interface TopicalParseConfig {
  /** Absolute path to the folder to walk. */
  folderPath: string;
  /** Foundry pack id (e.g. `organizations`). */
  pack: string;
  /**
   * Optional top-level grouping folder, derived from a note's vault-relative
   * path and raw text. Return null for "no extra folder". The group is
   * prepended to the folder path recorded from the vault's own directories.
   */
  groupBy?: (note: { relPath: string; rawText: string }) => string | null;
}

const SEPARATOR = /^_{3,}$/;
const FRONTMATTER_FENCE = /^---\s*$/;
const OBSIDIAN_TOC_BULLET = /^[-*]\s+\[\[#/;

export function parseTopicalFolder(cfg: TopicalParseConfig): JournalDoc[] {
  const docs: JournalDoc[] = [];
  walkDir(cfg.folderPath, cfg.folderPath, cfg, docs);
  return docs;
}

function walkDir(rootPath: string, currentPath: string, cfg: TopicalParseConfig, out: JournalDoc[]): void {
  let entries: string[];
  try {
    entries = readdirSync(currentPath).sort((a, b) => a.localeCompare(b, 'pl'));
  } catch {
    return;
  }
  for (const entry of entries) {
    if (entry.startsWith('.')) continue;
    const fullPath = resolve(currentPath, entry);
    let stat;
    try {
      stat = statSync(fullPath);
    } catch {
      continue;
    }
    if (stat.isDirectory()) {
      walkDir(rootPath, fullPath, cfg, out);
    } else if (stat.isFile() && extname(entry).toLowerCase() === '.md') {
      const doc = parseTopicalFile(rootPath, fullPath, cfg);
      if (doc) out.push(doc);
    }
  }
}

function parseTopicalFile(rootPath: string, filePath: string, cfg: TopicalParseConfig): JournalDoc | null {
  const pack = cfg.pack;
  let rawText = '';
  try {
    rawText = readFileSync(filePath, 'utf8');
  } catch {
    return null;
  }

  const rawLines = rawText.split(/\r?\n/);
  const bodyStart = skipFrontmatter(rawLines);
  const bodyLines = stripLeadingTable(rawLines.slice(bodyStart));

  const relPath = relative(rootPath, filePath);
  const id = `${pack}-${slugifyPath(relPath)}`;
  const name = basename(filePath, extname(filePath));
  const group = cfg.groupBy?.({ relPath, rawText }) ?? null;
  const folderPath = [...(group ? [group] : []), ...relPath.split(sep).slice(0, -1)];
  const vaultPath = toVaultPath(filePath) ?? undefined;

  const pages = withLinkSource(vaultPath, () => bodyToPages(bodyLines, name));
  if (pages.length === 0) return null; // empty stub

  return { id, name, pack, source: { book: pack, chapter: name, line: bodyStart + 1 }, pages, vaultPath, folderPath };
}

/** Split body into pages separated by `____`; empty pages are dropped. */
function bodyToPages(lines: string[], defaultName: string): JournalPage[] {
  const segments: string[][] = [[]];
  for (const line of lines) {
    if (SEPARATOR.test(line.trim())) segments.push([]);
    else if (!OBSIDIAN_TOC_BULLET.test(line.trim())) segments[segments.length - 1]!.push(line);
  }

  const pages: JournalPage[] = [];
  for (const seg of segments) {
    const cleaned = trimEdges(seg);
    const html = cleaned.length > 0 ? markdownToHtml(cleaned, { skipTagLines: true }) : '';
    if (!html.trim()) continue;
    const no = pages.length + 1;
    const name = no === 1 ? (titleFromLines(cleaned) ?? defaultName) : (titleFromLines(cleaned) ?? `Część ${no}`);
    pages.push({ name, html, sort: no * 100 });
  }
  return pages;
}

function trimEdges(arr: string[]): string[] {
  let lo = 0;
  let hi = arr.length;
  while (lo < hi && arr[lo]!.trim() === '') lo++;
  while (hi > lo && arr[hi - 1]!.trim() === '') hi--;
  return arr.slice(lo, hi);
}

function skipFrontmatter(lines: string[]): number {
  if (lines.length === 0 || !FRONTMATTER_FENCE.test(lines[0]!.trim())) return 0;
  for (let i = 1; i < lines.length; i++) {
    if (FRONTMATTER_FENCE.test(lines[i]!.trim())) return i + 1;
  }
  return 0;
}

function slugifyPath(relPath: string): string {
  return relPath
    .replace(/\.md$/i, '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/ł/g, 'l')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 80);
}
