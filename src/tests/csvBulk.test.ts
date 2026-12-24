import { describe, expect, it } from 'vitest';
import {
  findExistingDuplicates,
  findLikelyDuplicates,
  vendorNameKey,
  parseVendorCsv,
  splitCsvLine,
  buildVendorCsvTemplate,
} from '../lib/vendor/csvBulk';

describe('csv bulk vendor import', () => {
  it('splits quoted CSV fields', () => {
    expect(splitCsvLine('Acme, "Cloud, SaaS", High')).toEqual(['Acme', 'Cloud, SaaS', 'High']);
  });

  it('parses valid rows and reports validation errors', () => {
    const csv = `name,category,criticality,primaryContactEmail
Good Co,SaaS,High,a@b.com
,Bad Category,High,x@y.com
Dup Co,IT Services,Medium,d@e.com
Dup Co,IT Services,Low,d2@e.com
`;
    const result = parseVendorCsv(csv);
    expect(result.rows.length).toBe(3);
    expect(result.errors.some((e) => /Row 2.*name/i.test(e))).toBe(true);
    expect(result.duplicatesInFile).toContain('Dup Co');
  });

  it('requires name and category headers', () => {
    const result = parseVendorCsv('foo,bar\n1,2');
    expect(result.rows).toEqual([]);
    expect(result.errors[0]).toMatch(/name and category/i);
  });

  it('detects duplicates against existing vendors', () => {
    const hits = findExistingDuplicates(
      [{ name: 'Acme', category: 'SaaS' }, { name: 'NewCo', category: 'SaaS' }],
      ['acme', 'Other']
    );
    expect(hits).toEqual(['Acme']);
  });

  it('builds a downloadable template with headers', () => {
    const t = buildVendorCsvTemplate();
    expect(t).toMatch(/^name,category,criticality/);
    expect(t.split('\n').length).toBeGreaterThan(2);
  });

  it('handles BOM, blank lines, aliases, and bad emails under stress', () => {
    const csv = `\uFEFFvendor name, category , risk level , email

"Quoted, Inc",SaaS,Critical,ok@ex.com

Bad Email Co,Cloud Services,High,not-an-email
Weird Crit,IT Services,Extreme,a@b.com
Ok Two,Data Processing,,c@d.com
`;
    const result = parseVendorCsv(csv);
    expect(result.rows.some((r) => r.name === 'Quoted, Inc')).toBe(true);
    expect(result.rows.some((r) => r.name === 'Ok Two' && r.criticality === 'Medium')).toBe(true);
    expect(result.errors.some((e) => /invalid email/i.test(e))).toBe(true);
    expect(result.errors.some((e) => /criticality must be/i.test(e))).toBe(true);
  });

  it('accepts lowercase criticality and semicolon-delimited Excel CSV', () => {
    const csv = `name;category;criticality;email
Euro Co;SaaS;high;a@b.com
Nordic AS;Cloud Services;LOW;c@d.com
`;
    const result = parseVendorCsv(csv);
    expect(result.errors).toEqual([]);
    expect(result.rows).toHaveLength(2);
    expect(result.rows[0].criticality).toBe('High');
    expect(result.rows[1].criticality).toBe('Low');
  });

  it('parses a large valid CSV without dropping rows', () => {
    const header = 'name,category,criticality,primaryContactName,primaryContactEmail';
    const lines = Array.from({ length: 120 }, (_, i) =>
      `Vendor ${i},SaaS,${['Low', 'Medium', 'High', 'Critical'][i % 4]},Contact ${i},v${i}@ex.com`
    );
    const result = parseVendorCsv([header, ...lines].join('\n'));
    expect(result.errors).toEqual([]);
    expect(result.rows).toHaveLength(120);
    expect(result.duplicatesInFile).toEqual([]);
  });
});

describe('duplicate vendor warning on import (#436 B10)', () => {
  it('reduces a name to what identifies the company', () => {
    for (const name of ['Acme Inc.', 'ACME, Inc', ' acme  LLC ', 'The Acme Company', 'Acme Co., Ltd.', 'Acmé GmbH']) {
      expect(vendorNameKey(name), name).toBe('acme');
    }
    expect(vendorNameKey('Johnson & Johnson')).toBe(vendorNameKey('Johnson and Johnson'));
    expect(vendorNameKey('Acme Cloud')).not.toBe(vendorNameKey('Acme'));
    expect(vendorNameKey('Acme 2')).not.toBe(vendorNameKey('Acme'));
    // A name that is only a company-form word keeps it, and a name without letters has no key.
    expect(vendorNameKey('Co')).toBe('co');
    expect(vendorNameKey('The')).toBe('the');
    expect(vendorNameKey('!!!')).toBe('');
  });

  const register = [
    { name: 'Acme Inc.', primaryContactEmail: 'Security@Acme.example' },
    { name: 'Northwind', primaryContactEmail: '' },
  ];
  const row = (name: string, primaryContactEmail = '') => ({ name, category: 'SaaS', primaryContactEmail });

  it('finds the same name, almost the same name and the same contact email on the list', () => {
    const found = findLikelyDuplicates(
      [row('acme inc.'), row('ACME LLC'), row('Brand New Co'), row('Totally Different', 'security@acme.example'), row('NORTHWIND GmbH')],
      register,
    );
    expect(found).toEqual([
      { rowIndex: 0, rowName: 'acme inc.', matchName: 'Acme Inc.', matchIn: 'register', reason: 'same_name' },
      { rowIndex: 1, rowName: 'ACME LLC', matchName: 'Acme Inc.', matchIn: 'register', reason: 'similar_name' },
      { rowIndex: 3, rowName: 'Totally Different', matchName: 'Acme Inc.', matchIn: 'register', reason: 'same_email' },
      { rowIndex: 4, rowName: 'NORTHWIND GmbH', matchName: 'Northwind', matchIn: 'register', reason: 'similar_name' },
    ]);
  });

  it('finds repeats inside the file and keeps the first row', () => {
    const found = findLikelyDuplicates([row('Zeta Ltd', 'a@zeta.example'), row('Zeta'), row('Other', 'A@zeta.example'), row('Zeta Ltd')], []);
    expect(found.map((d) => [d.rowIndex, d.matchName, d.matchIn, d.reason])).toEqual([
      [1, 'Zeta Ltd', 'file', 'similar_name'],
      [2, 'Zeta Ltd', 'file', 'same_email'],
      [3, 'Zeta Ltd', 'file', 'same_name'],
    ]);
  });

  it('does not match on an empty email, an empty name key or different companies', () => {
    expect(findLikelyDuplicates([row('!!!'), row('???'), row('Alpha'), row('Beta')], [{ name: '###' }, { name: 'Gamma' }])).toEqual([]);
  });
});

describe('vendor names in other scripts', () => {
  it('keeps non-Latin letters, so different names that share a number or a city are not matched', () => {
    expect(vendorNameKey('Банка 24')).toBe('банка 24');
    expect(vendorNameKey('Банка 24')).not.toBe(vendorNameKey('Аптека 24'));
    expect(vendorNameKey('Đuro Đaković d.o.o.')).toBe('đuro đakovic');
    expect(vendorNameKey('Acme S.A.')).toBe('acme');
    // A mark that changes the letter keeps two names apart (kana voicing, vowel signs).
    expect(vendorNameKey('パナソニック')).not.toBe(vendorNameKey('バナソニック'));
    expect(vendorNameKey('कीरन')).not.toBe(vendorNameKey('किरन'));
    expect(vendorNameKey('Müller')).toBe('muller');
    expect(vendorNameKey('St. Gallen Bank')).toBe(vendorNameKey('St.Gallen Bank'));
    const rows = [
      { name: 'Аптека 24', category: 'Other' },
      { name: 'Телеком Skopje', category: 'Other' },
      { name: 'БАНКА 24 ДООЕЛ', category: 'Other' },
    ] as Parameters<typeof findLikelyDuplicates>[0];
    const found = findLikelyDuplicates(rows, [{ name: 'Банка 24' }, { name: 'Пошта Skopje' }]);
    expect(found.map((d) => d.rowIndex)).toEqual([2]);
  });
});
