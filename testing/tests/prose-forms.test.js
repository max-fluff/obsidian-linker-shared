'use strict';

// Two things a prose form must do beyond plain words: match where the text writes its own
// punctuation between words (glossary-linker #5), and count as taken only when it covers the
// whole wording, not part of it (glossary-linker #6).

const { describe, it, assert } = require('../harness');
const { fakeProsePlugin, hitsIn: hits } = require('../prose-fixture');
const { createMatcher } = require('../../prose/matcher');

describe('a form with its own punctuation between words', () => {
  it('matches the text written the same way', () => {
    const plugin = fakeProsePlugin([
      { id: 'n', text: '1234/1234' },
      { id: 't', text: 'TCP/IP' },
      { id: 'j', text: 'Node.js' },
    ]);
    assert.deepStrictEqual(hits(plugin, 'see 1234/1234 here'), ['1234/1234']);
    assert.deepStrictEqual(hits(plugin, 'over TCP/IP and Node.js'), ['TCP/IP', 'Node.js']);
  });

  it('still takes a space or a hyphen there, as every form does', () => {
    const plugin = fakeProsePlugin([{ id: 't', text: 'TCP/IP' }]);
    assert.deepStrictEqual(hits(plugin, 'TCP IP'), ['TCP IP']);
    assert.deepStrictEqual(hits(plugin, 'TCP-IP'), ['TCP-IP']);
  });

  it('does not take other punctuation in its place', () => {
    const plugin = fakeProsePlugin([{ id: 'n', text: '1234/1234' }]);
    assert.deepStrictEqual(hits(plugin, '1234.1234'), []);
    assert.deepStrictEqual(hits(plugin, '1234 / 1234'), []);
  });

  it('leaves a plain multi-word form as strict as before', () => {
    const plugin = fakeProsePlugin([{ id: 'n', text: 'natural language' }]);
    assert.deepStrictEqual(hits(plugin, 'natural language'), ['natural language']);
    assert.deepStrictEqual(hits(plugin, 'natural/language'), []);
    assert.deepStrictEqual(hits(plugin, 'natural, language'), []);
  });
});

describe('a form with attached symbols', () => {
  it('requires the suffix and includes it in the match', () => {
    const plugin = fakeProsePlugin([{ id: 'cpp', text: 'C++' }]);
    assert.deepStrictEqual(hits(plugin, 'C, C#, C+++, C++#, C/C++, (C++)'), ['C++', 'C++']);
  });

  it('distinguishes forms sharing the same word and only groups identical spans', () => {
    const plugin = fakeProsePlugin([
      { id: 'c', text: 'C' },
      { id: 'cpp', text: 'C++' },
      { id: 'cpp-alias', text: 'C++' },
      { id: 'csharp', text: 'C#' },
    ]);
    const matches = plugin.findMatches('C, C++, C#', null);
    assert.deepStrictEqual(matches.map(({ id, display, alts }) => [id, display, alts]), [
      ['c', 'C', null], ['cpp', 'C++', ['cpp-alias']], ['csharp', 'C#', null],
    ]);
  });

  it('requires a leading dot and checks case on the full spelling', () => {
    const plugin = fakeProsePlugin([{ id: 'dotnet', text: '.NET' }], true);
    assert.deepStrictEqual(hits(plugin, 'NET, .NET, .net'), ['.NET']);
  });

  it('requires attached symbols in a longer form', () => {
    const plugin = fakeProsePlugin([{ id: 'primer', text: 'C++ Primer' }]);
    assert.deepStrictEqual(hits(plugin, 'C Primer, C# Primer, C++ Primer'), ['C++ Primer']);
  });

  it('leaves the emphasis markers outside the match', () => {
    const plugin = fakeProsePlugin([{ id: 'cpp', text: 'C++' }, { id: 'astar', text: 'A*' }]);
    const text = '**C++** and **A**';
    const matched = plugin.findMatches(text, null, { protect: true });
    assert.deepStrictEqual(matched.filter((m) => m.id === 'cpp').map((m) => [m.start, m.end]), [[2, 5]]);
    assert.ok(matched.filter((m) => m.id === 'astar').every((m) => m.display === 'A'));
  });

  it('passes the full spelling to the single-word veto', () => {
    const plugin = fakeProsePlugin([{ id: 'c', text: 'C' }, { id: 'cpp', text: 'C++' }]);
    const matcher = createMatcher({
      idOf: (c) => c.id,
      selfIdOf: (c) => c.id,
      fieldsOf: (c) => ({ id: c.id }),
      accepts: (_plugin, _match, token) => token.raw !== 'C',
    });
    assert.deepStrictEqual(matcher.findMatches.call(plugin, 'C and C++', null).map((m) => m.display), ['C++']);
  });
});

describe('termsMatchingWhole', () => {
  const plugin = fakeProsePlugin([
    { id: 'language', text: 'language' },
    { id: 'tongue', text: 'language' },
  ]);
  const both = ['language', 'tongue'];

  it('ignores a term that covers only part of the wording', () => {
    assert.deepStrictEqual(plugin.termsMatchingWhole('natural language'), []);
    assert.deepStrictEqual(plugin.termsMatchingWhole('large language models'), []);
    // Unlike the partial question, which still sees it.
    assert.deepStrictEqual(plugin.termsMatchingText('natural language').sort(), both);
  });

  it('finds every term covering all of it, punctuation around it aside', () => {
    assert.deepStrictEqual(plugin.termsMatchingWhole('language').sort(), both);
    assert.deepStrictEqual(plugin.termsMatchingWhole(' "Language". ').sort(), both);
    assert.deepStrictEqual(plugin.termsMatchingWhole('language', 'tongue'), ['language']);
  });

  it('sees a longer term that already covers the wording', () => {
    const p = fakeProsePlugin([
      { id: 'language', text: 'language' },
      { id: 'nl', text: 'natural language' },
    ]);
    assert.deepStrictEqual(p.termsMatchingWhole('natural language'), ['nl']);
  });

  it('requires the symbols in a selected form and allows surrounding Markdown emphasis', () => {
    const p = fakeProsePlugin([{ id: 'c', text: 'C' }, { id: 'cpp', text: 'C++' }]);
    assert.deepStrictEqual(p.termsMatchingWhole('**C++**'), ['cpp']);
    assert.deepStrictEqual(p.termsMatchingWhole('`C++`'), ['cpp']);
    assert.deepStrictEqual(p.termsMatchingWhole('C#'), []);
    assert.deepStrictEqual(p.termsMatchingWhole('_C_'), ['c']);
  });

  it('answers nothing for wording without a word in it', () => {
    assert.deepStrictEqual(plugin.termsMatchingWhole('—'), []);
  });
});
