/**
 * What the assessments list says right after the wizard created an assessment.
 * The wizard knows whether an invitation email went out and passes it in the
 * address (`invite=sent|failed|none`); without it the list always claimed that
 * the vendor "receives a private link by email", also when nothing was sent.
 */
export type CreatedAssessmentNotice = { tone: 'ok' | 'warn'; text: string };

export function createdAssessmentNotice(invite: string | null | undefined): CreatedAssessmentNotice {
  if (invite === 'none') {
    return {
      tone: 'warn',
      text: 'Assessment created. No email was sent: this vendor has no contact address. Open the vendor portal from the list and pass the link on yourself, or add a contact in the vendor list and use Send reminder.',
    };
  }
  if (invite === 'failed') {
    return {
      tone: 'warn',
      text: 'Assessment created, but the invitation email could not be sent. Use Send reminder to try again.',
    };
  }
  return {
    tone: 'ok',
    text: 'Assessment created. The vendor receives a private link by email. Use Send reminder to email it again.',
  };
}
