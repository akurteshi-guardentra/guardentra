// AI evidence review probe for the staging journey (#335).
// Turns the response of POST /api/ai/assessment-review into one redacted line: a fixed
// label and counts only. Finding titles, quotes and vendor text never reach the public log.

const count = (n) => (Number.isInteger(n) && n >= 0 && n <= 999 ? n : 0);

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
      line: `AI_REVIEW ${result} status=200 findings=${count(findings.length)} uncited=${count(uncited)} discarded=${count(review.discarded)} decided=${count(decided)} reused=${body.reused === true} stale=${review.stale === true} locked=${review.locked === true}`,
    };
  }
  // 429 = the organisation's AI budget, 503 = the model or its key is not available here,
  // 502/504 = the model answered late or unreadably. None of these is an app defect.
  if ([429, 502, 503, 504].includes(safeStatus)) {
    return { result: 'UNAVAILABLE', line: `AI_REVIEW UNAVAILABLE status=${safeStatus}` };
  }
  return { result: 'FAIL', line: `AI_REVIEW FAIL status=${safeStatus}` };
}
