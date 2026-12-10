/** Synthetic evidence bytes for the #124 scanner steps. PDF so the portal allowlist accepts them. */

export const EICAR_SIGNATURE =
  'X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*';

function pdf(extra) {
  return Buffer.from(
    `%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n` +
      `2 0 obj<</Type/Pages/Count 0>>endobj\n${extra}` +
      `trailer<</Root 1 0 R>>\n%%EOF\n`,
    'utf8',
  );
}

export function cleanPdfBytes() {
  return pdf('% synthetic clean fixture\n');
}

export function eicarPdfBytes() {
  // Raw EICAR file declared as application/pdf: hosted ClamAV only flags EICAR at file start.
  return Buffer.from(EICAR_SIGNATURE, 'ascii');
}
