// AI evidence review probe for the staging journey (#335).
// Turns the response of POST /api/ai/assessment-review into one redacted line: a fixed
// label and counts only. Finding titles, quotes and vendor text never reach the public log.

const count = (n) => (Number.isInteger(n) && n >= 0 && n <= 999 ? n : 0);

const big = (n) => (Number.isInteger(n) && n >= 0 && n <= 99_999 ? n : 0);
const FILE_STATES = ['read', 'no_text', 'unsupported_type', 'too_large', 'unreadable', 'try_again', 'over_budget'];

/**
 * Only when the review lists uploaded files (#437): how many files ended in each state, pages
 * read, and how many findings quote a file. Counts and fixed labels only, never a file name.
 */
function fileCounts(review, findings) {
  if (!Array.isArray(review.files) || review.files.length === 0) return '';
  const states = FILE_STATES.map((state) => `${state}=${count(review.files.filter((f) => f?.status === state).length)}`);
  const pages = review.files.reduce((sum, f) => sum + (Number.isInteger(f?.pagesRead) && f.pagesRead > 0 ? f.pagesRead : 0), 0);
  const fromFiles = findings.filter((f) => Array.isArray(f?.citations) && f.citations.some((c) => c?.field === 'file')).length;
  return ` files=${count(review.files.length)} ${states.join(' ')} pages_read=${big(pages)} file_findings=${count(fromFiles)} can_retry_files=${review.canRetryFiles === true}`;
}

/**
 * @param {number} status HTTP status of the review request (0 when no response arrived).
 * @param {unknown} body Parsed JSON body, if any.
 * @returns {{ result: 'PASS' | 'UNAVAILABLE' | 'FAIL', line: string }}
 */
export function classifyAiReviewResponse(status, body) {
  const safeStatus = Number.isInteger(status) && status >= 0 && status <= 599 ? status : 0;
  const review = body && typeof body === 'object' ? body.review : null;
  if (safeStatus === 200 && review && typeof review === 'object' && Array.isArray(review.findings)) {
    const findings = review.findings;
    // Every finding the reviewer sees must carry at least one non-empty quote.
    const uncited = findings.filter((f) => !Array.isArray(f?.citations) || f.citations.length === 0 ||
      f.citations.some((c) => typeof c?.quote !== 'string' || c.quote.trim() === '')).length;
    const decided = findings.filter((f) => f?.decision).length;
    const result = uncited === 0 && review.stale !== true ? 'PASS' : 'FAIL';
    return {
      result,
      line: `AI_REVIEW ${result} status=200 findings=${count(findings.length)} uncited=${count(uncited)} discarded=${count(review.discarded)} decided=${count(decided)} reused=${body.reused === true} stale=${review.stale === true} locked=${review.locked === true}${fileCounts(review, findings)}`,
    };
  }
  // 429 = the organisation's AI budget, 503 = the model or its key is not available here,
  // 502/504 = the model answered late or unreadably. None of these is an app defect.
  if ([429, 502, 503, 504].includes(safeStatus)) {
    return { result: 'UNAVAILABLE', line: `AI_REVIEW UNAVAILABLE status=${safeStatus}` };
  }
  return { result: 'FAIL', line: `AI_REVIEW FAIL status=${safeStatus}` };
}
