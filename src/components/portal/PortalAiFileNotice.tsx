/**
 * Vendor upload screen (#437): says that the requesting company's AI-assisted review may
 * send text from uploaded documents to the AI provider. Shown only when the server said
 * both that uploads are on and that this deployment can read files; anything else hides it.
 */
export function portalAiFileNoticeShown(body: { uploadsEnabled?: unknown; aiFileReading?: unknown }): boolean {
  return body.uploadsEnabled === true && body.aiFileReading === true;
}

export function PortalAiFileNotice({ requesterOrgName }: { requesterOrgName: string }) {
  const named = requesterOrgName && requesterOrgName !== 'Requesting organization';
  return (
    <p className="mt-1 text-xs text-slate-400" data-testid="portal-ai-file-notice">
      Documents you upload are shared with {named ? requesterOrgName : 'the requesting organization'} for this
      assessment. {named ? requesterOrgName : 'The requesting organization'} may use Guardentra’s AI-assisted review,
      which sends text from your documents to Guardentra’s AI provider (Google) to help their reviewer. The AI does
      not make the decision.
    </p>
  );
}
