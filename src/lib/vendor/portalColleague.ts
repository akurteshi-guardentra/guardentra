/**
 * "Ask a colleague" in the vendor portal (#436 B8).
 *
 * The vendor passes the questionnaire on by sending their own private link,
 * pointed at one question. Nothing is sent by Guardentra and no new kind of
 * access exists: the colleague holds the same link the vendor holds, which the
 * vendor could always forward. The portal says so in plain words, because the
 * link opens every answer and can submit.
 *
 * The question travels in the URL fragment beside the key (`#k=<key>&q=<id>`),
 * so, like the key, it is never sent to a server.
 */

const QUESTION_ID_MAX = 128;

function fragmentParams(location: { hash?: string }): URLSearchParams {
  return new URLSearchParams(String(location.hash || '').replace(/^#/, ''));
}

/** The question a shared link points at, or '' when it names none. */
export function colleagueQuestionFromLocation(location: { hash?: string }): string {
  const id = fragmentParams(location).get('q') || '';
  return id.length <= QUESTION_ID_MAX ? id : '';
}

/**
 * This browser's own portal address, pointed at `questionId`. Built only from
 * the page's origin and path, the key already in the fragment and the question
 * id: nothing else from the address bar is carried along.
 */
export function buildColleagueLink(
  location: { origin: string; pathname: string; hash?: string },
  questionId?: string,
): string {
  const key = fragmentParams(location).get('k') || '';
  const out = new URLSearchParams();
  if (key) out.set('k', key);
  if (questionId && questionId.length <= QUESTION_ID_MAX) out.set('q', questionId);
  const fragment = out.toString();
  return `${location.origin}${location.pathname}${fragment ? `#${fragment}` : ''}`;
}

export const COLLEAGUE_LINK_WARNING =
  'Anyone with this link can read and change every answer in this questionnaire, and can submit it. Send it only to people in your own company.';

function oneLine(value: string, max: number): string {
  const text = value.replace(/\s+/g, ' ').trim();
  return text.length > max ? `${text.slice(0, max - 3)}...` : text;
}

/** The email a vendor's own mail program opens; the vendor chooses the recipient and sends it. */
export function buildColleagueMailto(input: {
  link: string;
  requesterOrgName: string;
  questionText?: string;
}): string {
  const org = oneLine(input.requesterOrgName || 'our customer', 120);
  const subject = `Can you help with a security questionnaire from ${org}?`;
  const lines = [
    'Hi,',
    '',
    `${org} sent us a security questionnaire. Could you answer this part?`,
    ...(input.questionText ? ['', `Question: ${oneLine(input.questionText, 400)}`] : []),
    '',
    'This link opens the questionnaire at that question. You do not need an account, and what you enter is saved as you go:',
    input.link,
    '',
    'Please keep the link inside our company: it opens all of our answers.',
  ];
  return `mailto:?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(lines.join('\r\n'))}`;
}
