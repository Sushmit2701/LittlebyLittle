// Pip, a small mouse with a backpack, climbing a mountain. Height = how well your systems held
// over the last four weeks. Pip never falls: on a quiet week it rests at camp with a hot drink.
import { CAMPS } from './life.js';

// the ridge Pip walks up, from the foot to the summit
const RIDGE = [[28, 214], [78, 200], [122, 172], [160, 150], [196, 132], [226, 104], [256, 82], [282, 58], [304, 36]];
const SEGS = RIDGE.slice(1).map((p, i) => Math.hypot(p[0] - RIDGE[i][0], p[1] - RIDGE[i][1]));
const TOTAL = SEGS.reduce((a, b) => a + b, 0);

export function along(f) {
  let left = Math.max(0, Math.min(1, f)) * TOTAL;
  for (let i = 0; i < SEGS.length; i++) {
    if (left <= SEGS[i] || i === SEGS.length - 1) {
      const t = SEGS[i] ? Math.min(1, left / SEGS[i]) : 0;
      const [x0, y0] = RIDGE[i];
      const [x1, y1] = RIDGE[i + 1];
      return [x0 + (x1 - x0) * t, y0 + (y1 - y0) * t];
    }
    left -= SEGS[i];
  }
  return RIDGE[RIDGE.length - 1];
}

function mouse(resting) {
  return `<g class="pip-body">
    <path class="pip-tail" d="M-11 -6 q-9 -1 -12 7 q-1 4 3 5" fill="none" stroke-width="2" stroke-linecap="round"/>
    <ellipse class="pip-fur" cx="0" cy="-9" rx="11" ry="8.5"/>
    <rect class="pip-pack" x="-12" y="-19" width="10" height="12" rx="3.5"/>
    <rect class="pip-strap" x="-4" y="-17" width="2" height="9" rx="1"/>
    <circle class="pip-fur" cx="10" cy="-15" r="7"/>
    <circle class="pip-fur" cx="6" cy="-22.5" r="4.6"/>
    <circle class="pip-ear" cx="6" cy="-22.5" r="2.4"/>
    <circle class="pip-nose" cx="17" cy="-14" r="1.6"/>
    <circle class="pip-eye" cx="12.6" cy="-16.6" r="1.25"/>
    <path class="pip-cheek" d="M12 -11.5 q2 1 4 0" fill="none" stroke-width="1" stroke-linecap="round"/>
    <ellipse class="pip-fur" cx="-5" cy="-1.2" rx="3.4" ry="1.9"/>
    <ellipse class="pip-fur" cx="6" cy="-1.2" rx="3.4" ry="1.9"/>
    ${resting ? `<g transform="translate(19 -8)"><rect class="pip-mug" x="0" y="0" width="7" height="7" rx="1.5"/><path class="pip-steam" d="M2 -2 q-1.5 -3 0 -5 M5 -2 q1.5 -3 0 -5" fill="none" stroke-width="1" stroke-linecap="round"/></g>` : ''}
  </g>`;
}

/** The whole scene. score 0–1; resting when the last week was quiet. */
export function pipScene(score, { resting = false, mini = false } = {}) {
  const [x, y] = along(score);
  const camps = CAMPS.map((c) => {
    const [cx, cy] = along(c.at);
    if (c.at === 0) return '';
    if (c.at >= 0.92) return `<g transform="translate(${cx} ${cy})"><path class="pip-pole" d="M0 0 V-22" stroke-width="1.6"/><path class="pip-flag" d="M0 -22 l13 4 l-13 4 z"/></g>`;
    const reached = score >= c.at;
    return `<g transform="translate(${cx} ${cy})" class="${reached ? 'camp reached' : 'camp'}"><path class="pip-tent" d="M-7 0 L0 -10 L7 0 Z"/><path class="pip-door" d="M-1.6 0 L0 -4 L1.6 0 Z"/></g>`;
  }).join('');
  const trail = RIDGE.map((p) => p.join(' ')).join(' L');
  const [tx, ty] = along(score);
  return `<svg class="pip-scene ${mini ? 'mini' : ''}" viewBox="0 0 360 240" role="img" aria-label="Pip the mouse is ${Math.round(score * 100)}% of the way up the mountain">
    <circle class="pip-sun" cx="${mini ? 330 : 70}" cy="${mini ? 40 : 48}" r="18"/>
    <path class="pip-far" d="M150 240 L230 120 L262 150 L310 70 L360 130 L360 240 Z"/>
    <path class="pip-hill" d="M0 240 L0 214 L28 214 L78 200 L122 172 L160 150 L196 132 L226 104 L256 82 L282 58 L304 36 L322 52 L340 80 L360 104 L360 240 Z"/>
    <path class="pip-snow" d="M290 47 L304 36 L322 52 L313 50 L306 56 L298 49 Z"/>
    <path class="pip-trail" d="M${trail}" fill="none" stroke-width="2" stroke-dasharray="2 5" stroke-linecap="round"/>
    <path class="pip-done" d="M${RIDGE.filter((p) => p[1] >= ty - 0.5).map((p) => p.join(' ')).join(' L')} L${tx} ${ty}" fill="none" stroke-width="3" stroke-linecap="round"/>
    ${camps}
    <g class="pip ${resting ? 'resting' : ''}" transform="translate(${x.toFixed(1)} ${(y + 1).toFixed(1)})">${mouse(resting)}</g>
  </svg>`;
}
