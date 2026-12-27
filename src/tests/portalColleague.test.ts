import { describe, expect, it } from 'vitest';
import {
  COLLEAGUE_LINK_WARNING,
  buildColleagueLink,
  buildColleagueMailto,
  colleagueQuestionFromLocation,
} from '../lib/vendor/portalColleague';
import { portalLinkKeyFromLocation } from '../lib/vendor/portalLinkKey';

const here = { origin: 'https://guardentra.com', pathname: '/portal/assess_1', hash: '#k=KEY-abc_123' };

describe('ask a colleague: the link (#436 B8)', () => {
  it("is the vendor's own link, pointed at the question", () => {
    const link = buildColleagueLink(here, 'q_7');
    expect(link).toBe('https://guardentra.com/portal/assess_1#k=KEY-abc_123&q=q_7');
    const hash = new URL(link).hash;
    expect(portalLinkKeyFromLocation({ hash })).toBe('KEY-abc_123');
    expect(colleagueQuestionFromLocation({ hash })).toBe('q_7');
  });

  it('keeps key and question in the fragment, which browsers do not send to a server', () => {
    const url = new URL(buildColleagueLink(here, 'q_7'));
    expect(url.search).toBe('');
    expect(url.pathname).toBe('/portal/assess_1');
  });

  it('carries nothing else from the address bar', () => {
    const link = buildColleagueLink(
      { origin: 'https://guardentra.com', pathname: '/portal/assess_1', hash: '#k=KEY&q=old&next=https://evil.example&x=1' },
      'q.2/odd id',
    );
    expect(link).toBe('https://guardentra.com/portal/assess_1#k=KEY&q=q.2%2Fodd+id');
    expect(colleagueQuestionFromLocation({ hash: new URL(link).hash })).toBe('q.2/odd id');
  });

  it('a link without a key (older invitation) and without a question still works', () => {
    expect(buildColleagueLink({ ...here, hash: '' })).toBe('https://guardentra.com/portal/assess_1');
    expect(buildColleagueLink({ ...here, hash: '' }, 'q1')).toBe('https://guardentra.com/portal/assess_1#q=q1');
    expect(colleagueQuestionFromLocation({ hash: '' })).toBe('');
    expect(colleagueQuestionFromLocation({})).toBe('');
  });

  it('ignores an absurdly long question id', () => {
    const long = 'q'.repeat(200);
    expect(buildColleagueLink(here, long)).toBe('https://guardentra.com/portal/assess_1#k=KEY-abc_123');
    expect(colleagueQuestionFromLocation({ hash: `#q=${long}` })).toBe('');
  });
});

describe('ask a colleague: the email draft (#436 B8)', () => {
  it('has no recipient, names the customer and the question, and carries the link', () => {
    const link = buildColleagueLink(here, 'q_7');
    const href = buildColleagueMailto({ link, requesterOrgName: 'Acme & Sons', questionText: 'Is MFA\nenforced?' });
    expect(href.startsWith('mailto:?subject=')).toBe(true);
    const params = new URLSearchParams(href.slice('mailto:?'.length));
    expect(params.get('subject')).toBe('Can you help with a security questionnaire from Acme & Sons?');
    const body = params.get('body') || '';
    expect(body).toContain('Question: Is MFA enforced?');
    expect(body).toContain(link);
    expect(body).toContain('keep the link inside our company');
  });

  it('a line break in a name cannot add mail headers', () => {
    const href = buildColleagueMailto({ link: 'https://x/portal/a', requesterOrgName: 'Acme\r\nBcc: someone@example.com' });
    const query = href.slice('mailto:?'.length);
    expect(query.split('&').map((part) => part.split('=')[0])).toEqual(['subject', 'body']);
    expect(new URLSearchParams(query).get('subject')).not.toMatch(/[\r\n]/);
  });

  it('the warning says what the link can do', () => {
    expect(COLLEAGUE_LINK_WARNING).toMatch(/read and change every answer/);
    expect(COLLEAGUE_LINK_WARNING).toMatch(/submit/);
  });
});
