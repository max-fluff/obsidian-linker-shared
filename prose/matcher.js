'use strict';

// Finding term occurrences in prose, shared by the two prose linkers. The scan is shared;
// building the index is not — a glossary term is a note, a heading term is "File#Heading",
// different data models. An index candidate must carry { words, wordCount } plus the
// plugin's own fields.
//
// createMatcher(config):
//   idOf(c)             identity for dedup and for the alternatives list
//   selfIdOf(c)         what a candidate is compared against to keep a note from linking
//                       to itself (a file basename for headings, the term title for glossary)
//   fieldsOf(c)         the plugin-specific fields copied onto a match result
//   accepts(plugin, m, token)  optional veto; a single token includes its matched symbols
//   caseFits(plugin, c, surface)  optional case rule; heading uses it for acronyms

// Ranges that must never be linked, whatever the plugin. `%%` protects both: heading keeps
// its aliases inside those comments, so linking there would corrupt them.
const PROTECT = [
  /```[\s\S]*?```/g,
  /~~~[\s\S]*?~~~/g,
  /`[^`\n]+`/g,
  /%%[\s\S]*?%%/g,
  /\[\[[^\]]*\]\]/g,
  /\[[^\]]*\]\([^)]*\)/g,
  /(?:https?:\/\/|www\.)\S+/g,
];

// The same spans as PROTECT, but anchored to one line — what isProtectedAt tests.
const PROTECT_INLINE = [
  /`[^`\n]+`/g,
  /%%[^%\n]*%%/g,
  /\[\[[^\]]*\]\]/g,
  /\[[^\]]*\]\([^)]*\)/g,
  /(?:https?:\/\/|www\.)\S+/g,
];

const frontmatterEnd = (text) => {
  if (!/^---\r?\n/.test(text)) return -1;
  const end = text.indexOf('\n---', 3);
  return end === -1 ? -1 : end + 4;
};

function inMatch(line, col, re) {
  let m;
  while ((m = re.exec(line)) !== null) {
    if (col > m.index && col < m.index + m[0].length) return true;
  }
  return false;
}

// Acronym-shaped ("IT", "NASA"). Two letters minimum, or every capitalised sentence opener
// would qualify.
function isAcronymish(text) {
  const letters = [...text].filter((ch) => /\p{L}/u.test(ch));
  if (letters.length < 2) return false;
  const upper = letters.filter((ch) => ch !== ch.toLowerCase() && ch === ch.toUpperCase()).length;
  return upper / letters.length > 0.75;
}

// Decided per form, not per term: an acronym alias stays cased even when its term is not.
// `cs` and `caseText` come off the index entry, so a plugin that sets neither is unaffected.
const smartCaseFits = (plugin, c, surface) => !plugin.settings.smartCase || !c.cs || surface === c.caseText;

// The words of a text as regex matches, so a caller has each one's position as well.
const wordRuns = (text) => [...String(text).matchAll(/[\p{L}\p{Nd}]+/gu)];
const attachedSign = /[+#]/;
const hasLeadingDot = (text, start) => text[start - 1] === '.' && text[start - 2] !== '.';
const edgeLength = ({ prefix = '', suffix = '' }) => prefix.length + suffix.length;

function formEdges(text, runs) {
  const last = runs[runs.length - 1];
  const after = last.index + last[0].length;
  const prefix = hasLeadingDot(text, runs[0].index) ? '.' : '';
  const suffix = text.slice(after).match(/^[+#]+/)?.[0] || '';
  return { prefix, suffix };
}

function createMatcher(config) {
  const { idOf, selfIdOf, fieldsOf } = config;
  const accepts = config.accepts || (() => true);
  // Smart case is the family rule; a plugin only passes its own if it wants a different one.
  const caseFits = config.caseFits || smartCaseFits;

  // Every term id among scan results, the alternatives on a span included, `except` one.
  const idsIn = (matches, except) => {
    const out = new Set();
    for (const m of matches) {
      out.add(idOf(m));
      if (m.alts) for (const a of m.alts) out.add(a);
    }
    if (except) out.delete(except);
    return [...out];
  };

  return {
    // Keys for a word: the union from every language that claims it (same-script
    // languages overlap); words no language claims fall back to the exact form.
    keysFor(word) {
      const cacheKey = word.toLowerCase();
      if (!this.keysCache) this.keysCache = new Map();
      const cached = this.keysCache.get(cacheKey);
      if (cached) return cached;

      const out = [];
      const seen = new Set();
      for (const lang of this.activeLanguages) {
        if (!lang.match(word)) continue;
        for (const k of lang.keys(word, this.settings.matchMode)) {
          if (!seen.has(k)) { seen.add(k); out.push(k); }
        }
      }
      if (!out.length) out.push(cacheKey);
      this.keysCache.set(cacheKey, out);
      return out;
    },

    tokenizeForm(form) {
      return wordRuns(form).map(([raw]) => ({ raw, keys: this.keysFor(raw) }));
    },

    // The fields every index entry carries for one written form, or null if the form holds
    // no word at all. Built here rather than by each plugin's index: a forgotten `cs` or
    // `caseText` disables smart case for that form silently, with nothing to notice.
    //
    // `seps` keeps what the form itself writes between its words, so "1234/1234", "TCP/IP"
    // or "Node.js" match where the text spells them the same way. Spaces and hyphens are
    // accepted in place of ordinary separators. Attached signs in C++ Primer are literal.
    formEntry(form) {
      const runs = wordRuns(form);
      if (!runs.length) return null;
      const words = runs.map((m) => ({ raw: m[0], keys: this.keysFor(m[0]) }));
      const seps = runs.slice(1)
        .map((m, k) => form.slice(runs[k].index + runs[k][0].length, m.index));
      return { words, wordCount: words.length, seps, ...formEdges(form, runs), cs: isAcronymish(form), caseText: form };
    },

    // Every term id whose form matches `text`, `except` one. Runs the same scan as the
    // highlighter, so collisions agree with what actually gets linked.
    termsMatchingText(text, except) {
      return idsIn(this.findMatches(text, null), except);
    },

    // Every term id whose form covers all of `text`, `except` one — whether `text` as a term
    // or alias of its own would collide. A form matching only part of it does not: the scan
    // takes the longest form at each spot, so a new "natural language" wins over an existing
    // "language" wherever both fit, and is no duplicate of it.
    termsMatchingWhole(text, except) {
      const runs = wordRuns(text);
      if (!runs.length) return [];
      const last = runs[runs.length - 1];
      const { prefix, suffix } = formEdges(text, runs);
      const from = runs[0].index - prefix.length;
      const to = last.index + last[0].length + suffix.length;
      const whole = this.findMatches(text, null).filter((m) => m.start === from && m.end === to);
      return idsIn(whole, except);
    },

    // `selfId` identifies the note being scanned when it is itself a term source; its own
    // entries are skipped so a note doesn't link to itself.
    findMatches(text, selfId, opts = {}) {
      const protect = opts.protect ? this.computeProtected(text) : null;
      const tokens = wordRuns(text)
        .map((m) => {
          const raw = m[0];
          return { raw, start: m.index, end: m.index + raw.length, keys: this.keysFor(raw) };
        });

      const results = [];
      let i = 0;
      while (i < tokens.length) {
        const tk = tokens[i];
        const cands = [];
        const seen = new Set();
        for (const k of tk.keys) {
          const bucket = this.index.byKey.get(k);
          if (!bucket) continue;
          for (const c of bucket) { if (!seen.has(c)) { seen.add(c); cands.push(c); } }
        }

        const previousEnd = results[results.length - 1]?.end || 0;
        const matchAtToken = (c) => {
          const wc = c.wordCount;
          if (i + wc > tokens.length) return null;
          const { prefix = '', suffix = '' } = c;
          const last = tokens[i + wc - 1];
          const start = tk.start - prefix.length;
          const end = last.end + suffix.length;
          if (start < previousEnd || end > text.length) return null;
          if (prefix && !hasLeadingDot(text, tk.start)) return null;
          if (suffix && (!text.startsWith(suffix, last.end) || attachedSign.test(text[end] || ''))) return null;

          for (let k = 0; k < wc; k++) {
            const t2 = tokens[i + k];
            const w = c.words[k];
            if (k > 0) {
              const between = text.slice(tokens[i + k - 1].end, t2.start);
              const separator = c.seps?.[k - 1] || '';
              if (between !== separator && (/[^\s-]/.test(between) || attachedSign.test(separator))) return null;
            }
            if (!t2.keys.some((key) => w.keys.includes(key))) return null;
          }
          const display = text.slice(start, end);
          return caseFits(this, c, display) ? { c, start, end, wc, display } : null;
        };

        let matched = null;
        let sorted = null;
        if (cands.length) {
          sorted = cands.length > 1 ? cands.sort((a, b) =>
            b.wordCount - a.wordCount || edgeLength(b) - edgeLength(a)) : cands;
          for (const c of sorted) {
            matched = matchAtToken(c);
            if (matched) break;
          }
        }

        if (matched && selfIdOf(matched.c) !== selfId) {
          const { start, end, display, wc } = matched;
          const inProtected = protect && this.overlapsProtected(protect, start, end);
          const token = wc === 1 && display !== tk.raw ? { ...tk, raw: display, start, end } : tk;
          if (accepts(this, matched, token) && !inProtected) {
            // The other terms matching the same span, left for the reader to resolve.
            let alts = null;
            if (sorted.length > 1) {
              const seenId = new Set([idOf(matched.c)]);
              for (const c of sorted) {
                if (c.wordCount !== wc || seenId.has(idOf(c))) continue;
                const alt = matchAtToken(c);
                if (alt && alt.start === start && alt.end === end) {
                  seenId.add(idOf(c));
                  (alts || (alts = [])).push(idOf(c));
                }
              }
            }
            results.push(Object.assign({ start, end, display, alts }, fieldsOf(matched.c)));
            i += wc;
            continue;
          }
        }
        i++;
      }
      return results;
    },

    // Ranges in raw markdown that must not be linked: frontmatter, code, comments, links,
    // urls and — when the setting asks — headings.
    computeProtected(text) {
      const ranges = [];
      const fm = frontmatterEnd(text);
      if (fm !== -1) ranges.push([0, fm]);
      for (const re of PROTECT) {
        re.lastIndex = 0;
        let m;
        while ((m = re.exec(text)) !== null) ranges.push([m.index, m.index + m[0].length]);
      }
      if (this.settings.skipHeadings) {
        const re = /^[ \t]*#{1,6}[ \t].*$/gm;
        let m;
        while ((m = re.exec(text)) !== null) ranges.push([m.index, m.index + m[0].length]);
      }
      return ranges.sort((a, b) => a[0] - b[0]);
    },

    // Frontmatter and code (fenced or inline) — the spans where a [[...]] isn't a real link.
    // Unlike computeProtected it keeps wikilinks and headings, since unlink acts on links and
    // a link inside a heading is still real.
    codeFrontmatterRanges(text) {
      const ranges = [];
      const fm = frontmatterEnd(text);
      if (fm !== -1) ranges.push([0, fm]);
      for (const re of [/```[\s\S]*?```/g, /~~~[\s\S]*?~~~/g, /`[^`\n]+`/g]) {
        re.lastIndex = 0;
        let m;
        while ((m = re.exec(text)) !== null) ranges.push([m.index, m.index + m[0].length]);
      }
      return ranges.sort((a, b) => a[0] - b[0]);
    },

    overlapsProtected(ranges, s, e) {
      for (const [rs, re] of ranges) {
        if (rs >= e) break;
        if (re > s) return true;
      }
      return false;
    },

    // Same spans as computeProtected, but tested at a single position so it stays cheap on
    // every keystroke — no whole-document scan with greedy [\s\S]*? regexes.
    isProtectedAt(text, pos) {
      const fm = frontmatterEnd(text);
      if (fm !== -1 && pos <= fm) return true;

      const lines = text.split('\n');
      let lineStart = 0, lineIdx = 0;
      for (; lineIdx < lines.length; lineIdx++) {
        if (pos <= lineStart + lines[lineIdx].length) break;
        lineStart += lines[lineIdx].length + 1; // + the '\n'
      }
      // Fenced code: parity of fence lines above the cursor.
      let fenced = false;
      for (let i = 0; i < lineIdx; i++) {
        const s = lines[i].trimStart();
        if (s.startsWith('```') || s.startsWith('~~~')) fenced = !fenced;
      }
      if (fenced) return true;

      const line = lines[lineIdx] || '';
      if (this.settings.skipHeadings && /^[ \t]*#{1,6}[ \t]/.test(line)) return true;
      // Inline code, comments, links and urls stay within the cursor's line.
      const col = pos - lineStart;
      return PROTECT_INLINE.some((re) => { re.lastIndex = 0; return inMatch(line, col, re); });
    },
  };
}

module.exports = { createMatcher, isAcronymish, smartCaseFits };
