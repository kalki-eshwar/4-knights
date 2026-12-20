import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { makeClassifier, nameOfCode, parseTsv, sanTokens } from '../src/shell/eco';

const TSV = 'eco\tname\tpgn\nC20\tKing\'s Pawn Game\t1. e4 e5\nC44\tScotch Game\t1. e4 e5 2. Nf3 Nc6 3. d4\nC50\tItalian Game\t1. e4 e5 2. Nf3 Nc6 3. Bc4\nB20\tSicilian Defense\t1. e4 c5\n';

describe('eco', () => {
  test('tokens drop numbers, check marks and results', () => {
    assert.deepEqual(sanTokens('1. e4 e5 2. Bb5+ a6 1-0'), ['e4', 'e5', 'Bb5', 'a6']);
  });

  test('the longest listed line wins', () => {
    const c = makeClassifier(parseTsv(TSV));
    const m = c(['e4', 'e5', 'Nf3', 'Nc6', 'Bc4', 'Bc5']);
    assert.equal(m?.entry.eco, 'C50');
    assert.equal(m?.plies, 5);
    assert.equal(c(['e4', 'e5', 'Qh5'])?.entry.eco, 'C20');
    assert.equal(c(['d4']), null);
  });

  test('a code is named by its shortest entry', () => {
    assert.equal(nameOfCode(parseTsv(TSV), 'B20'), 'Sicilian Defense');
    assert.equal(nameOfCode(parseTsv(TSV), 'A00'), null);
  });
});
