/**
 * Build LevelDB JournalEntry packs from book chapters.
 *
 * One pack per book / topic (mapped via PACK_CONFIGS + TOPICAL_CONFIGS).
 *
 * Split-book packs accept multiple source files: a list of `SourceFile`
 * entries each pointing at a `rules/` or `lore/` markdown file (instead of a
 * single monolithic `_books/` file). An optional `prefaceTitle` per source
 * captures the introductory content before the first chapter heading.
 *
 * Run: `bun scripts/build-journal-packs.ts` from `.src/foundry-lore/`.
 */

import { mkdirSync, rmSync, writeFileSync, existsSync, readdirSync, statSync, readFileSync } from 'node:fs';
import { dirname, resolve, basename, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compilePack } from '@foundryvtt/foundryvtt-cli';
import { parseJournalBook, parseSplitBookFolder, type JournalDoc, type JournalPage } from './parsers/journal-parser';
import { parseTopicalFolder, type TopicalParseConfig } from './parsers/topical-parser';
import { vaultKey } from './parsers/markdown';
import { parseCheatsheet } from './parsers/cheatsheet-parser';

const __dirname = dirname(fileURLToPath(import.meta.url));
const moduleRoot = resolve(__dirname, '..');
const repoRoot = process.env.HBM_REPO_ROOT ? resolve(process.env.HBM_REPO_ROOT) : resolve(moduleRoot, '..', '..');
const booksDir = resolve(repoRoot, '_books');
const packsSrcDir = resolve(moduleRoot, 'packs-src');
const packsOutDir = resolve(moduleRoot, 'packs');

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface SourceFile {
  /** Path relative to repoRoot. */
  path: string;
  /**
   * If set, lines before the first chapter heading are collected and emitted
   * as a synthetic journal entry with this title (e.g. "Wstęp").
   */
  prefaceTitle?: string;
  /**
   * Since `bab5a62`, `path`'s chapter bodies were replaced with links into
   * this per-topic subfolder (relative to repoRoot). When set, chapters are
   * read from that folder instead of sliced out of `path` - `path` is then
   * used only to extract `prefaceTitle`'s intro paragraph, which is still
   * real prose in the hub file.
   */
  splitFolder?: string;
  /**
   * Foundry folder that holds this source's entries. Used when one pack merges
   * several books whose chapter numbering would otherwise collide
   * (e.g. two "Rozdział I").
   */
  folder?: string;
}

interface PackConfig {
  pack: string;
  /** For provenance / flags. */
  sourceBook: string;
  /** One or more source files that together make up this pack. */
  sources: SourceFile[];
  /** Skip chapters whose title matches this regex. */
  skip?: RegExp;
}

// ---------------------------------------------------------------------------
// Pack configurations
// ---------------------------------------------------------------------------

const PACK_CONFIGS: PackConfig[] = [
  {
    pack: 'core-rules-lore',
    sourceBook: 'core-rules',
    sources: [
      { path: 'ObsidianNotes/rules/00. Podręcznik Gry.md', prefaceTitle: 'Wstęp', splitFolder: 'ObsidianNotes/rules/00. Podręcznik Gry' },
    ],
    skip: /^(Talenty|Zaklęcia|Atrybuty|Umiejętności|Wyposażenie)/i,
  },
  {
    pack: 'bestiary-lore',
    sourceBook: 'bestiary',
    sources: [
      { path: 'ObsidianNotes/rules/06. Bestiariusz.md', prefaceTitle: 'Wstęp', splitFolder: 'ObsidianNotes/rules/06. Bestiariusz' },
    ],
    skip: /^Talenty/i,
  },

  // ── Split books: combine lore/ chapters + Wstęp intro from rules/ ──
  {
    pack: 'magic-book-lore',
    sourceBook: 'magic-book',
    sources: [
      // Lore intro lives inside the rules file (no dedicated lore/ file).
      { path: 'ObsidianNotes/rules/01. Księga Magii.md', prefaceTitle: 'Wstęp', splitFolder: 'ObsidianNotes/rules/01. Księga Magii' },
    ],
    skip: /^(Zaklęcia|Lista zaklęć)/i,
  },
  {
    pack: 'abyss',
    sourceBook: 'abyss-curse',
    sources: [
      // Pure lore narrative.
      { path: 'ObsidianNotes/lore/02. Otchłań i Magia.md', folder: 'Lore - Otchłań i Magia' },
      // Rules intro (Wstęp only - mechanics chapters are skipped).
      { path: 'ObsidianNotes/rules/02. Klątwa Otchłani.md', prefaceTitle: 'Wstęp', splitFolder: 'ObsidianNotes/rules/02. Klątwa Otchłani', folder: 'Podręcznik - Klątwa Otchłani' },
    ],
    skip: /^(Talenty|Dary|Choroby|Zaklęcia|Artefakty)/i,
  },
  {
    pack: 'blood-magic-history',
    sourceBook: 'arcanum-sanguinis',
    sources: [
      { path: 'ObsidianNotes/rules/04. Arcanum Sanguinis.md', prefaceTitle: 'Wstęp', splitFolder: 'ObsidianNotes/rules/04. Arcanum Sanguinis' },
    ],
    skip: /^Talenty/i,
  },
  {
    pack: 'crimson-cult',
    sourceBook: 'crimson-cult',
    sources: [
      // Lore narrative (former Chwała Szkarłatnemu Kultowi lore section).
      { path: 'ObsidianNotes/lore/05. Szkarłatny Kult.md', folder: 'Lore - Szkarłatny Kult' },
      // Rules intro only (spells/artifacts skipped). This book was NOT split
      // into a per-topic subfolder (bab5a62) - it stayed a monolith, so the
      // old heading-slicing approach still applies unmodified.
      { path: 'ObsidianNotes/rules/05. Vivat Patriarcha coccineus!.md', prefaceTitle: 'Wstęp', folder: 'Podręcznik - Vivat Patriarcha coccineus!' },
    ],
    skip: /^(Rozdział I - Zaklęcia|Rozdział II - Artefakty)/i,
  },
  {
    pack: 'economy',
    sourceBook: 'gold-steel-magic',
    sources: [
      { path: 'ObsidianNotes/lore/03. Ekonomia Magicznego Świata.md', folder: 'Lore - Ekonomia Magicznego Świata' },
      { path: 'ObsidianNotes/rules/03. Złoto, Stal i Magia.md', prefaceTitle: 'Wstęp', splitFolder: 'ObsidianNotes/rules/03. Złoto, Stal i Magia', folder: 'Podręcznik - Złoto, Stal i Magia' },
    ],
    skip: /^(Nowe Talenty|Przedmioty)/i,
  },

  // ── New: Humanity Guide ──
  {
    pack: 'humanity-guide',
    sourceBook: 'humanity-guide',
    sources: [{ path: 'ObsidianNotes/lore/10. Przewodnik Ludzkości po Magicznym Świecie.md' }],
  },
];

// ---------------------------------------------------------------------------
// Topical vault-folder configurations
// ---------------------------------------------------------------------------

interface TopicalConfig {
  /** Folder path relative to repoRoot. */
  folder: string;
  /** Foundry pack id. */
  pack: string;
  /** Optional top-level grouping folder (see `TopicalParseConfig.groupBy`). */
  groupBy?: TopicalParseConfig['groupBy'];
}

/**
 * Disciplines mirror the spell compendia: academic schools together, forbidden
 * knowledge and witch magic apart. Sacred Magic already has its own vault
 * folder (same as the separate sacred spell pack), so it gets no extra group.
 */
const DISCIPLINE_GROUP: Record<string, string | null> = {
  'Magia Sakralna': null,
  'Magia Krwi': 'Magia Zakazana',
  'Magia Otchłani': 'Magia Zakazana',
  'Magia Szkarłatu': 'Magia Zakazana',
  'Wiedźmia Magia': 'Magia Wiedźmia',
  'Dzika Wiedźmia Magia': 'Magia Wiedźmia',
};
const groupDiscipline: TopicalParseConfig['groupBy'] = ({ relPath }) => {
  const top = relPath.split(/[\\/]/)[0]!.replace(/\.md$/i, '');
  return top in DISCIPLINE_GROUP ? DISCIPLINE_GROUP[top]! : 'Magia Akademicka';
};

/** Player characters are grouped by the class named in their "Organizacje" row, e.g. "(Klasa 2Pd". */
const groupPlayerCharacter: TopicalParseConfig['groupBy'] = ({ rawText }) => {
  const m = rawText.match(/\(Klasa\s+([^\s,)]+)/i);
  return m ? `Klasa ${m[1]}` : 'Bez przypisanej klasy';
};

const TOPICAL_CONFIGS: TopicalConfig[] = [
  { folder: 'ObsidianNotes/disciplines', pack: 'disciplines-lore', groupBy: groupDiscipline },
  { folder: 'ObsidianNotes/organizations', pack: 'organizations' },
  { folder: 'ObsidianNotes/races', pack: 'races-lore' },
  { folder: 'ObsidianNotes/classes', pack: 'classes' },
  { folder: 'ObsidianNotes/concepts', pack: 'concepts' },
  { folder: 'ObsidianNotes/locations', pack: 'locations' },
  { folder: 'ObsidianNotes/npcs', pack: 'npcs' },
  { folder: 'ObsidianNotes/conflicts', pack: 'conflicts' },
  { folder: 'ObsidianNotes/player-characters', pack: 'player-characters', groupBy: groupPlayerCharacter },
  { folder: 'ObsidianNotes/adventures', pack: 'adventures' },
];

/** Single-page vault cheat sheets → one pack each (page per `##` section). */
const CHEATSHEET_CONFIGS: Array<{ file: string; pack: string; id: string }> = [
  { file: 'ObsidianNotes/rules/Ściągawka Gracza.md', pack: 'cheatsheet-player', id: 'sciagawka-gracza' },
  { file: 'ObsidianNotes/rules/Ściągawka Mistrza Gry.md', pack: 'cheatsheet-gm', id: 'sciagawka-mistrza-gry' },
];

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

console.log(`[lore] repo root: ${repoRoot}`);

const allDocs: JournalDoc[] = [];

// ── Book packs ──
for (const cfg of PACK_CONFIGS) {
  let packDocs: JournalDoc[] = [];
  for (const src of cfg.sources) {
    const startIdx = packDocs.length;
    /** Nest this source's docs under its `folder` (keeps colliding chapter numbers apart). */
    const applyFolder = (): void => {
      if (!src.folder) return;
      for (let i = startIdx; i < packDocs.length; i++) {
        packDocs[i]!.folderPath = [src.folder, ...(packDocs[i]!.folderPath ?? [])];
      }
    };
    const bookPath = resolve(repoRoot, src.path);
    if (!existsSync(bookPath)) {
      console.warn(`  · skip source ${src.path}: file not found`);
      continue;
    }
    if (src.splitFolder) {
      const folderPath = resolve(repoRoot, src.splitFolder);
      if (!existsSync(folderPath)) {
        console.warn(`  · skip splitFolder ${src.splitFolder}: folder not found`);
      } else {
        if (src.prefaceTitle) {
          // Preface only - skip every real chapter (they come from the folder walk below).
          packDocs.push(
            ...parseJournalBook({
              bookPath,
              pack: cfg.pack,
              sourceBook: cfg.sourceBook,
              prefaceTitle: src.prefaceTitle,
              chapterSkip: /./,
            }),
          );
        }
        packDocs.push(
          ...parseSplitBookFolder({
            folderPath,
            pack: cfg.pack,
            sourceBook: cfg.sourceBook,
            chapterSkip: cfg.skip,
          }),
        );
      }
      applyFolder();
      continue;
    }

    const docs = parseJournalBook({
      bookPath,
      pack: cfg.pack,
      sourceBook: cfg.sourceBook,
      chapterSkip: cfg.skip,
      prefaceTitle: src.prefaceTitle,
    });

    packDocs.push(...docs);
    applyFolder();
  }
  console.log(`  · ${cfg.pack}: ${packDocs.length} entries`);
  allDocs.push(...packDocs);
}

// ── Topical packs ──
for (const top of TOPICAL_CONFIGS) {
  const folderPath = resolve(repoRoot, top.folder);
  if (!existsSync(folderPath)) {
    console.warn(`  · skip topical ${top.pack}: folder not found (${top.folder})`);
    continue;
  }
  const docs = parseTopicalFolder({ folderPath, pack: top.pack, groupBy: top.groupBy });
  console.log(`  · ${top.pack}: ${docs.length} entries`);
  allDocs.push(...docs);
}

// ── Cheat sheets (one entry per pack, one page per section) ──
for (const cs of CHEATSHEET_CONFIGS) {
  const filePath = resolve(repoRoot, cs.file);
  if (!existsSync(filePath)) {
    console.warn(`  · skip cheat sheet ${cs.pack}: file not found (${cs.file})`);
    continue;
  }
  const docs = parseCheatsheet({ filePath, pack: cs.pack, id: cs.id, sourceBook: 'cheat-sheet' });
  console.log(`  · ${cs.pack}: ${docs[0]?.pages.length ?? 0} pages`);
  allDocs.push(...docs);
}

console.log(`[lore] parsed ${allDocs.length} journal entries total`);

postProcess(allDocs);

if (existsSync(packsSrcDir)) rmSync(packsSrcDir, { recursive: true });
const byPack = new Map<string, JournalDoc[]>();
for (const doc of allDocs) {
  const list = byPack.get(doc.pack) ?? [];
  list.push(doc);
  byPack.set(doc.pack, list);
}

for (const [pack, docs] of byPack) {
  const dir = resolve(packsSrcDir, pack);
  mkdirSync(dir, { recursive: true });

  // Obsidian directories → Foundry folders (nesting preserved).
  const folders = new Map<string, { id: string; name: string; parent: string | null }>();
  const folderIdFor = (parts: string[]): string | null => {
    let parent: string | null = null;
    for (let i = 0; i < parts.length; i++) {
      const key = parts.slice(0, i + 1).join('/');
      let f = folders.get(key);
      if (!f) {
        f = { id: makeFoundryId(`${pack}-folder-${key}`, 16), name: parts[i]!, parent };
        folders.set(key, f);
      }
      parent = f.id;
    }
    return parent;
  };

  let sort = 0;
  for (const doc of docs) {
    sort += 100;
    const foundryDoc = toFoundryJournal(doc, sort);
    foundryDoc.folder = folderIdFor(doc.folderPath ?? []);
    writeFileSync(resolve(dir, `${doc.id}.json`), `${JSON.stringify(foundryDoc, null, 2)}\n`, 'utf8');
  }
  let fsort = 0;
  for (const f of [...folders.values()].sort((a, b) => a.name.localeCompare(b.name, 'pl'))) {
    fsort += 100;
    writeFileSync(
      resolve(dir, `_folder-${f.id}.json`),
      `${JSON.stringify({ _key: `!folders!${f.id}`, _id: f.id, name: f.name, type: 'JournalEntry', folder: f.parent, sorting: 'a', sort: fsort, color: null, description: '', flags: {}, _stats: {} }, null, 2)}\n`,
      'utf8',
    );
  }
  console.log(`  · wrote ${pack}: ${docs.length} entries, ${folders.size} folders`);
}

if (existsSync(packsOutDir)) rmSync(packsOutDir, { recursive: true });
for (const pack of byPack.keys()) {
  const src = resolve(packsSrcDir, pack);
  const dest = resolve(packsOutDir, pack);
  await compilePack(src, dest, {
    recursive: false,
    log: false,
    transformEntry: (doc: any, context: any) => {
      if (!doc._key) {
        console.error(`[build-journal-packs] ERROR: Document missing _key! Name: ${doc.name}, ID: ${doc._id}`);
      }
      if (doc.pages) {
        for (const page of doc.pages) {
          if (!page._key) {
            console.error(`[build-journal-packs] ERROR: Page missing _key! Journal: ${doc.name}, Page: ${page.name}, Page ID: ${page._id}`);
          }
        }
      }
      return true;
    }
  });
  console.log(`  ✓ compiled ${pack}`);
}

console.log(`[lore] done - ${byPack.size} packs in packs/`);

function toFoundryJournal(doc: JournalDoc, sort: number): Record<string, unknown> {
  const fId = makeFoundryId(doc.id);
  return {
    _key: `!journal!${fId}`,
    _id: fId,
    name: doc.name,
    folder: null,
    sort,
    pages: doc.pages.map((page, i) => {
      const pageFId = makeFoundryId(`${doc.id}-page-${i}`);
      return {
        _key: `!journal.pages!${fId}.${pageFId}`,
        _id: pageFId,
        name: page.name,
        type: 'text',
        title: { show: true, level: 1 },
        text: { content: page.html, format: 1 /* HTML */ },
        sort: page.sort,
      };
    }),
    flags: {
      'hbm-rpg-v3-lore': {
        slug: doc.id,
        sourceBook: doc.source.book,
        sourceChapter: doc.source.chapter,
        sourceLine: doc.source.line,
      },
    },
    _stats: {},
  };
}

/**
 * Derive a stable 12-character Foundry document ID from a slug.
 * Uses two independent FNV-1a 32-bit hashes to spread entropy across the
 * *entire* slug (not just the first 12 bytes), avoiding collisions between
 * slugs that share a long common prefix (e.g. page-0 vs page-1).
 */
function makeFoundryId(slug: string, length = 16): string {
  const alphabet = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  // FNV-1a 32-bit, two independent passes with different offsets
  let h1 = 0x811c9dc5;
  let h2 = 0x4b9ace3f;
  for (let i = 0; i < slug.length; i++) {
    const c = slug.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (c + i + 1), 0x01000193) >>> 0;
  }
  // Encode 64 bits (two 32-bit hashes) into 12 base-62 chars
  let out = '';
  let lo = h1;
  let hi = h2;
  for (let i = 0; i < length; i++) {
    // Combine both halves cycling
    const combined = (i % 2 === 0 ? lo : hi) >>> 0;
    out += alphabet[combined % alphabet.length];
    lo = Math.imul(lo, 1664525) + 1013904223 >>> 0;
    hi = Math.imul(hi, 22695477) + 1013904223 >>> 0;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Post-processing: folding hubs, de-duplication, unique ids, link resolution
// ---------------------------------------------------------------------------

function contentSize(d: JournalDoc): number {
  return d.pages.reduce((n, p) => n + p.html.length, 0);
}

function postProcess(docs: JournalDoc[]): void {
  // 1. A hub note `X.md` that sits next to a folder `X/` moves into that folder,
  //    so Foundry shows one "X" folder instead of a folder and a same-named entry.
  const folderKeys = new Set<string>();
  for (const d of docs) {
    const fp = d.folderPath ?? [];
    for (let i = 1; i <= fp.length; i++) folderKeys.add(`${d.pack}|${fp.slice(0, i).join('/')}`);
  }
  for (const d of docs) {
    if (!d.folderPath) continue;
    const own = `${d.pack}|${[...d.folderPath, d.name].join('/')}`;
    if (folderKeys.has(own)) d.folderPath = [...d.folderPath, d.name];
  }

  // 2. Same name in the same folder → keep a single entry (the one with most content).
  const seen = new Map<string, JournalDoc>();
  const drop = new Set<JournalDoc>();
  for (const d of docs) {
    const key = `${d.pack}|${(d.folderPath ?? []).join('/')}|${d.name.normalize('NFC').toLowerCase()}`;
    const prev = seen.get(key);
    if (!prev) {
      seen.set(key, d);
      continue;
    }
    const [keep, lose] = contentSize(d) > contentSize(prev) ? [d, prev] : [prev, d];
    seen.set(key, keep);
    drop.add(lose);
    console.warn(`  ! duplicate "${d.name}" in ${d.pack} - dropped ${lose.id}`);
  }
  for (let i = docs.length - 1; i >= 0; i--) if (drop.has(docs[i]!)) docs.splice(i, 1);

  // 3. Ids must be unique per pack (slugs are truncated, so collisions are possible).
  const ids = new Set<string>();
  for (const d of docs) {
    let id = d.id;
    for (let n = 2; ids.has(`${d.pack}|${id}`); n++) id = `${d.id}-${n}`;
    d.id = id;
    ids.add(`${d.pack}|${id}`);
  }

  // 4. Resolve `<a class="hbm-link">` placeholders to compendium links; degrade the rest to text.
  const byVault = new Map<string, JournalDoc>();
  const byName = new Map<string, JournalDoc[]>();
  for (const d of docs) {
    if (d.vaultPath) byVault.set(vaultKey(d.vaultPath), d);
    const k = vaultKey(d.name);
    byName.set(k, [...(byName.get(k) ?? []), d]);
  }
  const uuid = (d: JournalDoc, label: string) =>
    `@UUID[Compendium.hbm-rpg-v3-lore.${d.pack}.JournalEntry.${makeFoundryId(d.id)}]{${label}}`;
  let resolved = 0;
  let unresolved = 0;
  const linkRe = /<a class="hbm-link" data-(vault|wiki)="([^"]*)">([^<]*)<\/a>/g;
  const unesc = (t: string) => t.replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&amp;/g, '&');
  for (const d of docs) {
    for (const page of d.pages) {
      page.html = page.html.replace(linkRe, (_m, kind: string, target: string, label: string) => {
        const t = unesc(target);
        let hit: JournalDoc | undefined;
        if (kind === 'vault') {
          hit = byVault.get(vaultKey(t));
          // folder-note / hub fallback: `dir/Name` → `dir/Name/Name`
          hit ??= byVault.get(vaultKey(`${t}/${t.split('/').pop()}`));
        } else {
          hit = byVault.get(vaultKey(t)) ?? (byName.get(vaultKey(t.split('/').pop()!)) ?? [])[0];
        }
        if (hit && hit !== d) {
          resolved++;
          return uuid(hit, label);
        }
        unresolved++;
        return label;
      });
    }
  }
  console.log(`[lore] links: ${resolved} resolved, ${unresolved} left as plain text`);
}
