import { assert, describe, expect, it, vi } from 'vitest';

import { downloadCsv, parseCsvValues } from './csv';

describe('parseCsvValues', () => {
  it('returns values across rows, skipping empty ones', () => {
    expect(parseCsvValues('a,b\r\nc,,\n\nd\n')).toEqual(['a', 'b', 'c', 'd']);
  });

  it('keeps commas and line breaks inside quoted values', () => {
    expect(parseCsvValues('"a,b","c\nd",e')).toEqual(['a,b', 'c\nd', 'e']);
  });

  it('unescapes doubled quotes and trims whitespace', () => {
    expect(parseCsvValues(' "say ""hi""" , " x "')).toEqual(['say "hi"', 'x']);
  });

  it('keeps a padded quoted field together after a BOM', () => {
    expect(parseCsvValues('\uFEFF001, "a,b",003')).toEqual([
      '001',
      'a,b',
      '003',
    ]);
  });

  it('preserves leading zeros and accepts mixed line endings', () => {
    expect(parseCsvValues('001\r\n002\n003\r004')).toEqual([
      '001',
      '002',
      '003',
      '004',
    ]);
  });
});

async function downloadedCsv(...args: Parameters<typeof downloadCsv>) {
  const createObjectURL = vi
    .fn<typeof URL.createObjectURL>()
    .mockReturnValue('blob:sample');
  const revokeObjectURL = vi.fn();
  vi.stubGlobal('URL', { createObjectURL, revokeObjectURL });
  const click = vi
    .spyOn(HTMLAnchorElement.prototype, 'click')
    .mockImplementation(() => {});
  try {
    downloadCsv(...args);
    expect(click.mock.contexts[0]).toMatchObject({
      download: args[0],
      href: 'blob:sample',
    });
    const blob = createObjectURL.mock.calls[0][0];
    assert.instanceOf(blob, Blob);
    const contents = new TextDecoder('utf-8', { ignoreBOM: true }).decode(
      await blob.arrayBuffer(),
    );
    await vi.waitFor(() =>
      expect(revokeObjectURL).toHaveBeenCalledWith('blob:sample'),
    );
    return contents;
  } finally {
    click.mockRestore();
    vi.unstubAllGlobals();
  }
}

describe('downloadCsv', () => {
  it('keeps all sample columns in first-seen order, including literal keys', async () => {
    const contents = await downloadedCsv('samples.csv', [
      { id: '001', text: 'say "hi"', flagged: false, constructor: 'value' },
      { id: '002', 'score.value': 0, text: 'a,b' },
    ]);
    expect(contents).toBe(
      '\uFEFF"id","text","flagged","constructor","score.value"\n' +
        '"001","say ""hi""","false","value",""\n' +
        '"002","a,b","","","0"',
    );
  });

  it('keeps the skips header without a BOM even when no rows match', async () => {
    expect(
      await downloadedCsv('skips.csv', [], {
        columns: ['Reviewer', 'Queue', 'Decision Time', 'Link'],
        bom: false,
      }),
    ).toBe('"Reviewer","Queue","Decision Time","Link"');
  });

  it('protects formula-like values, including multiline cells', async () => {
    const values = ['=1+1', '+1', '-1', '@SUM(A1)', '\t1', '\r1', '=1\nnext'];
    const contents = await downloadedCsv(
      'samples.csv',
      values.map((text) => ({ text })),
    );
    expect(contents).toBe(
      ['\uFEFF"text"', ...values.map((value) => '"\'' + value + '"')].join(
        '\n',
      ),
    );
  });
});
