import { describe, expect, it } from 'vitest';
import { createdAssessmentNotice } from '../lib/vendor/createdAssessmentNotice';

describe('createdAssessmentNotice', () => {
  it('claims an email only when one was queued', () => {
    expect(createdAssessmentNotice('sent')).toMatchObject({ tone: 'ok' });
    expect(createdAssessmentNotice('sent').text).toContain('receives a private link by email');
  });
  it('says that nothing was sent to a vendor without a contact address', () => {
    const notice = createdAssessmentNotice('none');
    expect(notice.tone).toBe('warn');
    expect(notice.text).toContain('No email was sent');
    expect(notice.text).not.toContain('receives a private link by email');
  });
  it('says that the invitation failed', () => {
    const notice = createdAssessmentNotice('failed');
    expect(notice.tone).toBe('warn');
    expect(notice.text).toContain('could not be sent');
  });
  it('keeps the earlier wording for an address without the note', () => {
    expect(createdAssessmentNotice(null).tone).toBe('ok');
    expect(createdAssessmentNotice('anything-else').tone).toBe('ok');
  });
});
