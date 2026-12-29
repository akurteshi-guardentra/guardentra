/**
 * Look check: measures a rendered page for layout faults that a function test
 * cannot see (something sticks out of its box, is cut off, overlaps, is too
 * small to tap), and keeps a picture of the page at several screen sizes.
 *
 * `auditLayout` runs inside the page and returns plain findings. `lookAt`
 * resizes the page through SIZES, waits for it to settle, saves a picture and
 * collects the findings in one JSON line per picture.
 */
import { appendFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';

export const SIZES = [
  { name: 'computer', width: 1440, height: 900 },
  { name: 'laptop', width: 1024, height: 768 },
  { name: 'tablet', width: 768, height: 1024 },
  { name: 'phone', width: 390, height: 844 },
  { name: 'small-phone', width: 360, height: 740 },
];

/** Runs in the browser. Returns [{ rule, text, where, by }]. */
export function auditLayout() {
  const TOL = 2;
  const vw = document.documentElement.clientWidth;
  const out = [];
  const seen = new Set();
  const label = (el) => {
    const text = (el.getAttribute('aria-label') || el.innerText || el.getAttribute('placeholder') || el.value || '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 70);
    return text || `<${el.tagName.toLowerCase()}>`;
  };
  const where = (el) => {
    const parts = [];
    for (let e = el; e && e !== document.body && parts.length < 4; e = e.parentElement) {
      const id = e.id ? `#${e.id}` : '';
      const tid = e.getAttribute('data-testid') ? `[data-testid=${e.getAttribute('data-testid')}]` : '';
      const cls = typeof e.className === 'string' && e.className ? `.${e.className.trim().split(/\s+/).slice(0, 3).join('.')}` : '';
      parts.unshift(`${e.tagName.toLowerCase()}${id}${tid}${id || tid ? '' : cls}`);
    }
    return parts.join(' > ');
  };
  const add = (rule, el, by, extra = '') => {
    const key = `${rule}|${where(el)}|${label(el)}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ rule, text: label(el), where: where(el), by: Math.round(by), extra });
  };
  const hiddenTree = (el) => Boolean(el.closest('[inert], [aria-hidden="true"], .sr-only, [hidden]'));
  const visible = (el) => {
    if (hiddenTree(el)) return false;
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    for (let e = el; e && e !== document.documentElement; e = e.parentElement) {
      const s = getComputedStyle(e);
      if (s.display === 'none' || s.visibility === 'hidden' || Number(s.opacity) === 0) return false;
    }
    return true;
  };
  const scrollsX = (s, e) => /(auto|scroll)/.test(s.overflowX) && e.scrollWidth > e.clientWidth + 1;
  const scrollsY = (s, e) => /(auto|scroll)/.test(s.overflowY) && e.scrollHeight > e.clientHeight + 1;
  const clips = (s) => /(hidden|clip)/.test(`${s.overflowX} ${s.overflowY}`);
  const hasBox = (s) => {
    const border = ['Top', 'Right', 'Bottom', 'Left'].some(
      (side) => parseFloat(s[`border${side}Width`]) > 0 && s[`border${side}Style`] !== 'none' && !/rgba\(0, 0, 0, 0\)|transparent/.test(s[`border${side}Color`]),
    );
    const bg = !/rgba\(0, 0, 0, 0\)|transparent/.test(s.backgroundColor) || s.backgroundImage !== 'none';
    return border || bg || s.boxShadow !== 'none';
  };
  const fixedOrSticky = (el) => {
    for (let e = el; e && e !== document.body; e = e.parentElement) {
      const p = getComputedStyle(e).position;
      if (p === 'fixed' || p === 'sticky') return true;
    }
    return false;
  };

  // 1. The page itself scrolls sideways.
  const sideways = document.documentElement.scrollWidth - vw;
  if (sideways > 1) out.push({ rule: 'page-scrolls-sideways', text: '', where: 'page', by: sideways, extra: '' });

  const interactive = [...document.querySelectorAll('button, a[href], input:not([type=hidden]), select, textarea, [role=button], [role=tab], [role=link], [role=checkbox], [role=switch], summary')].filter(visible);
  const withText = [...document.querySelectorAll('body *')].filter(
    (el) =>
      !['SCRIPT', 'STYLE', 'OPTION', 'SVG', 'PATH'].includes(el.tagName.toUpperCase()) &&
      [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim().length > 1) &&
      visible(el),
  );
  const candidates = [...new Set([...interactive, ...withText])];

  for (const el of candidates) {
    const r = el.getBoundingClientRect();
    let insideScrollerX = false;
    let insideScrollerY = false;
    let absolute = false;
    for (let p = el.parentElement; p && p !== document.documentElement; p = p.parentElement) {
      const ps = getComputedStyle(p);
      if (scrollsX(ps, p)) insideScrollerX = true;
      if (scrollsY(ps, p)) insideScrollerY = true;
    }
    for (let p = el.parentElement; p && p !== document.documentElement; p = p.parentElement) {
      const s = getComputedStyle(p);
      const selfPos = getComputedStyle(el).position;
      if (selfPos === 'absolute' || selfPos === 'fixed') absolute = true;
      const pr = p.getBoundingClientRect();
      const boxed = p === document.body ? false : hasBox(s) || clips(s);
      if (!boxed) {
        if (getComputedStyle(p).position === 'absolute' || getComputedStyle(p).position === 'fixed') absolute = true;
        continue;
      }
      if (pr.width < 4 || pr.height < 4) continue;
      const right = r.right - pr.right;
      const left = pr.left - r.left;
      const bottom = r.bottom - pr.bottom;
      const top = pr.top - r.top;
      const x = Math.max(insideScrollerX ? 0 : right, insideScrollerX ? 0 : left);
      const y = Math.max(insideScrollerY ? 0 : bottom, insideScrollerY ? 0 : top);
      const by = Math.max(x, y);
      // Badges and close buttons placed on a corner on purpose are absolute and stick out a little.
      if (by > TOL && !(absolute && by <= 16)) {
        const rule = clips(s) && !scrollsX(s, p) && !scrollsY(s, p) ? 'cut-off-by-its-box' : 'sticks-out-of-its-box';
        add(rule, el, by, `${x > y ? 'sideways' : 'up/down'}; box: ${where(p).split(' > ').pop()}`);
      }
      break;
    }
    // 2. Past the edge of the screen (and not inside a strip that scrolls on purpose).
    if (!insideScrollerX && !absolute && (r.right > vw + TOL || r.left < -TOL)) {
      add('off-the-screen', el, Math.max(r.right - vw, -r.left));
    }
  }

  // 3. Text that does not fit its own element.
  for (const el of withText) {
    const s = getComputedStyle(el);
    if (s.display === 'inline') continue;
    const overX = el.scrollWidth - el.clientWidth;
    const overY = el.scrollHeight - el.clientHeight;
    if (overX > TOL && el.clientWidth > 0) {
      if (/(hidden|clip)/.test(s.overflowX)) {
        if (s.textOverflow === 'ellipsis') add('shortened-with-dots', el, overX, el.getAttribute('title') ? 'has full text on hover' : 'no way to read the rest');
        else add('text-cut-off', el, overX, 'sideways');
      } else if (s.overflowX === 'visible' && s.whiteSpace !== 'normal') add('text-runs-out', el, overX, 'sideways');
    }
    if (overY > TOL + 2 && el.clientHeight > 0 && /(hidden|clip)/.test(s.overflowY) && !s.webkitLineClamp?.match(/\d/)) {
      add('text-cut-off', el, overY, 'up/down');
    }
  }

  // 4. Two controls on top of each other. A control that lies under an open dialog does not count.
  const onTop = ({ el, r }) => {
    const x = r.left + r.width / 2;
    const y = r.top + r.height / 2;
    if (x < 0 || y < 0 || x > vw || y > window.innerHeight) return true;
    const hit = document.elementFromPoint(x, y);
    return !hit || el.contains(hit) || hit.contains(el) || Boolean(hit.closest('button, a, label') && el.contains(hit.closest('button, a, label')));
  };
  const boxes = interactive.map((el) => ({ el, r: el.getBoundingClientRect() })).filter((b) => b.r.bottom > 0 && b.r.top < 20000);
  for (let i = 0; i < boxes.length; i += 1) {
    for (let j = i + 1; j < boxes.length; j += 1) {
      const a = boxes[i];
      const b = boxes[j];
      if (a.el.contains(b.el) || b.el.contains(a.el)) continue;
      // A field with a button inside it (show password, clear search) is a common, intended pattern.
      const w = Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left);
      const h = Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top);
      if (w <= 4 || h <= 4) continue;
      const tags = [a.el.tagName, b.el.tagName];
      const fieldWithButton = tags.some((t) => /INPUT|TEXTAREA|SELECT/.test(t)) && tags.some((t) => /BUTTON|A/.test(t));
      if (fieldWithButton) continue;
      if (fixedOrSticky(a.el) !== fixedOrSticky(b.el)) continue;
      if (!onTop(a) || !onTop(b)) continue;
      add('controls-overlap', a.el, Math.min(w, h), `with "${label(b.el)}"`);
    }
  }

  // 5. Too small to tap on a phone (WCAG 2.2 target size minimum, 24 px).
  if (vw <= 480) {
    for (const el of interactive) {
      const r = el.getBoundingClientRect();
      const s = getComputedStyle(el);
      if (s.display === 'inline' && el.tagName === 'A') continue; // a link inside a sentence
      if (/checkbox|radio/.test(el.type || '') && el.closest('label')) continue; // the label is the target
      if (r.width < 24 || r.height < 24) add('too-small-to-tap', el, Math.min(r.width, r.height), `${Math.round(r.width)}x${Math.round(r.height)}`);
    }
  }

  // 6. Pictures that did not load.
  for (const img of document.querySelectorAll('img')) {
    if (visible(img) && img.complete && img.naturalWidth === 0) add('broken-picture', img, 0, img.getAttribute('src') || '');
  }
  return out;
}

const outDir = () => process.env.LOOK_OUT || path.resolve('look-out');

/**
 * Photographs the page at every size and records the findings.
 * `name` is "<area>/<nn-page-state>"; `who` is the kind of user.
 */
export async function lookAt(page, name, { who = '', sizes = SIZES, settle = 700, prepare } = {}) {
  const dir = outDir();
  const before = page.viewportSize();
  const problems = page.__lookProblems || [];
  for (const size of sizes) {
    await page.setViewportSize({ width: size.width, height: size.height });
    if (prepare) await prepare(page, size);
    await page.waitForTimeout(settle);
    const file = path.join(dir, 'pictures', `${name}__${size.name}.png`);
    mkdirSync(path.dirname(file), { recursive: true });
    const findings = await page.evaluate(auditLayout);
    // One picture of the whole page. A bar fixed to the screen edge would land in the
    // middle of a stitched picture, so the window is made as tall as the page instead.
    // With a dialog open the picture is the screen as the person sees it.
    const { tall, modal } = await page.evaluate(() => ({
      tall: Math.max(document.documentElement.scrollHeight, document.body.scrollHeight),
      modal: Boolean(document.querySelector('[role="dialog"], [aria-modal="true"]')),
    }));
    if (!modal && tall > size.height + 4) {
      await page.setViewportSize({ width: size.width, height: Math.min(tall, 12000) });
      await page.waitForTimeout(250);
    }
    await page.screenshot({ path: file, animations: 'disabled' });
    appendFileSync(
      path.join(dir, 'findings.jsonl'),
      `${JSON.stringify({ name, who, size: size.name, width: size.width, url: new URL(page.url()).pathname, picture: path.relative(dir, file), findings, pageErrors: problems.splice(0) })}\n`,
    );
  }
  if (before) await page.setViewportSize(before);
}

/** Collects browser errors of a page so `lookAt` can report them with the picture. */
export function watchProblems(page) {
  page.__lookProblems = [];
  page.on('pageerror', (e) => page.__lookProblems.push(`error: ${String(e.message).slice(0, 200)}`));
  page.on('console', (m) => {
    if (m.type() === 'error') page.__lookProblems.push(`console: ${m.text().slice(0, 200)}`);
  });
  page.on('response', (r) => {
    if (r.status() >= 500) page.__lookProblems.push(`server ${r.status()}: ${new URL(r.url()).pathname}`);
  });
}
