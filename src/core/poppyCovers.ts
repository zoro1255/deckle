/**
 * Original, non-copyrighted, non-neon comic book & manga cover artwork.
 * Rendered as compact inline SVG data URLs so zero external assets or IP are used.
 */

export interface PoppyCoverSpec {
  id: string;
  title: string;
  subtitle: string;
  badge: string;
  kind: 'comic' | 'manga' | 'webtoon';
  tint: string;
  dataUrl: string;
}

function toDataUrl(svg: string): string {
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg.trim())}`;
}

const HALFTONE_DEFS = (id: string, color: string, opacity = 0.22) => `
  <pattern id="${id}" width="8" height="8" patternUnits="userSpaceOnUse">
    <circle cx="4" cy="4" r="1.7" fill="${color}" fill-opacity="${opacity}"/>
  </pattern>
`;

export const POPPY_SHOWCASE_COVERS: PoppyCoverSpec[] = [
  {
    id: 'orbit-04',
    title: 'ORBIT',
    subtitle: 'Issue 04',
    badge: 'Comic',
    kind: 'comic',
    tint: '#2855c7',
    dataUrl: toDataUrl(`
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 360">
        <defs>${HALFTONE_DEFS('ht1', '#f6f4ef', 0.25)}</defs>
        <rect width="240" height="360" fill="#2855c7"/>
        <rect width="240" height="360" fill="url(#ht1)"/>
        <polygon points="0,250 240,185 240,360 0,360" fill="#e05336"/>
        <circle cx="132" cy="176" r="56" fill="#eab839" stroke="#171614" stroke-width="5"/>
        <ellipse cx="132" cy="176" rx="92" ry="20" transform="rotate(-16 132 176)" fill="none" stroke="#f6f4ef" stroke-width="7"/>
        <ellipse cx="132" cy="176" rx="92" ry="20" transform="rotate(-16 132 176)" fill="none" stroke="#171614" stroke-width="2.5"/>
        <rect x="14" y="14" width="212" height="332" fill="none" stroke="#171614" stroke-width="5"/>
        <rect x="24" y="24" width="54" height="24" fill="#eab839" stroke="#171614" stroke-width="3"/>
        <text x="51" y="40" text-anchor="middle" font-family="sans-serif" font-weight="800" font-size="11" fill="#171614">#04</text>
        <text x="26" y="102" font-family="sans-serif" font-weight="900" font-size="52" fill="#f6f4ef" stroke="#171614" stroke-width="2.5" letter-spacing="-1">ORBIT</text>
        <polygon points="24,296 154,284 150,322 24,330" fill="#f6f4ef" stroke="#171614" stroke-width="3"/>
        <text x="36" y="314" font-family="sans-serif" font-weight="800" font-size="14" fill="#171614">STARLINE PRESS</text>
      </svg>
    `),
  },
  {
    id: 'kazekiri-1',
    title: '風切',
    subtitle: 'Vol. 01',
    badge: 'Manga',
    kind: 'manga',
    tint: '#e05336',
    dataUrl: toDataUrl(`
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 360">
        <defs>${HALFTONE_DEFS('ht2', '#171614', 0.12)}</defs>
        <rect width="240" height="360" fill="#f7f3ea"/>
        <rect width="240" height="360" fill="url(#ht2)"/>
        <g stroke="#171614" stroke-width="2" stroke-opacity="0.24">
          <line x1="120" y1="150" x2="0" y2="0"/>
          <line x1="120" y1="150" x2="65" y2="0"/>
          <line x1="120" y1="150" x2="175" y2="0"/>
          <line x1="120" y1="150" x2="240" y2="20"/>
          <line x1="120" y1="150" x2="0" y2="115"/>
          <line x1="120" y1="150" x2="240" y2="190"/>
          <line x1="120" y1="150" x2="10" y2="265"/>
        </g>
        <polygon points="0,120 240,68 240,148 0,204" fill="#e05336" stroke="#171614" stroke-width="4"/>
        <circle cx="136" cy="186" r="46" fill="#171614"/>
        <path d="M108 190 Q138 140 166 196 Q134 218 108 190 Z" fill="#f7f3ea"/>
        <rect x="0" y="282" width="240" height="78" fill="#171614"/>
        <rect x="16" y="294" width="60" height="22" fill="#eab839"/>
        <text x="46" y="309" text-anchor="middle" font-family="sans-serif" font-weight="800" font-size="11" fill="#171614">VOL 01</text>
        <text x="20" y="343" font-family="sans-serif" font-weight="800" font-size="22" fill="#f7f3ea">KAZEKIRI</text>
        <text x="196" y="208" text-anchor="middle" font-family="sans-serif" font-weight="900" font-size="68" fill="#171614" stroke="#f7f3ea" stroke-width="3">風</text>
        <rect x="10" y="10" width="220" height="340" fill="none" stroke="#171614" stroke-width="4"/>
      </svg>
    `),
  },
  {
    id: 'sunny-side',
    title: 'SUNNY SIDE',
    subtitle: 'Graphic Novel',
    badge: 'Comic',
    kind: 'comic',
    tint: '#eab839',
    dataUrl: toDataUrl(`
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 360">
        <defs>${HALFTONE_DEFS('ht3', '#2c7f5b', 0.2)}</defs>
        <rect width="240" height="360" fill="#eab839"/>
        <rect width="240" height="360" fill="url(#ht3)"/>
        <circle cx="120" cy="184" r="68" fill="#f7f3ea" stroke="#171614" stroke-width="4"/>
        <path d="M24 260 L92 190 L132 232 L176 178 L216 260 Z" fill="#2c7f5b" stroke="#171614" stroke-width="4" stroke-linejoin="round"/>
        <rect x="24" y="256" width="192" height="80" fill="#171614"/>
        <text x="120" y="72" text-anchor="middle" font-family="sans-serif" font-weight="900" font-size="38" fill="#171614" letter-spacing="-1">SUNNY</text>
        <text x="120" y="106" text-anchor="middle" font-family="sans-serif" font-weight="900" font-size="30" fill="#e05336" stroke="#171614" stroke-width="1.5">SIDE</text>
        <text x="120" y="294" text-anchor="middle" font-family="sans-serif" font-weight="700" font-size="14" fill="#eab839">MORNING NOTES</text>
        <text x="120" y="316" text-anchor="middle" font-family="sans-serif" font-weight="600" font-size="11" fill="#f7f3ea">BOOK TWO</text>
      </svg>
    `),
  },
  {
    id: 'lantern-tea',
    title: 'LANTERN TEA',
    subtitle: 'Vol. 03',
    badge: 'Manga',
    kind: 'manga',
    tint: '#7b61d9',
    dataUrl: toDataUrl(`
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 360">
        <defs>${HALFTONE_DEFS('ht4', '#f7f3ea', 0.14)}</defs>
        <rect width="240" height="360" fill="#243154"/>
        <rect width="240" height="360" fill="url(#ht4)"/>
        <path d="M36 330 L36 168 A84 84 0 0 1 204 168 L204 330 Z" fill="#f3ede1" stroke="#171614" stroke-width="4"/>
        <line x1="120" y1="84" x2="120" y2="148" stroke="#171614" stroke-width="4"/>
        <ellipse cx="120" cy="184" rx="36" ry="44" fill="#e05336" stroke="#171614" stroke-width="4"/>
        <line x1="86" y1="170" x2="154" y2="170" stroke="#171614" stroke-width="2.5"/>
        <line x1="85" y1="196" x2="155" y2="196" stroke="#171614" stroke-width="2.5"/>
        <circle cx="120" cy="183" r="14" fill="#eab839"/>
        <rect x="24" y="24" width="192" height="34" fill="#7b61d9" stroke="#171614" stroke-width="3"/>
        <text x="120" y="46" text-anchor="middle" font-family="sans-serif" font-weight="800" font-size="14" fill="#f7f3ea">LANTERN TEA</text>
        <rect x="52" y="264" width="136" height="44" fill="#171614"/>
        <text x="120" y="291" text-anchor="middle" font-family="sans-serif" font-weight="700" font-size="14" fill="#eab839">EDITION 03</text>
      </svg>
    `),
  },
  {
    id: 'skyline-ep1',
    title: 'SKYLINE',
    subtitle: 'Ep. 01',
    badge: 'Strip',
    kind: 'webtoon',
    tint: '#2c7f5b',
    dataUrl: toDataUrl(`
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 360">
        <rect width="240" height="360" fill="#f6c7a8"/>
        <polygon points="0,0 240,0 240,185 0,240" fill="#3a6ea5"/>
        <circle cx="176" cy="130" r="34" fill="#eab839" stroke="#171614" stroke-width="3.5"/>
        <rect x="18" y="198" width="46" height="162" fill="#171614"/>
        <rect x="74" y="168" width="54" height="192" fill="#2c7f5b" stroke="#171614" stroke-width="4"/>
        <rect x="140" y="218" width="84" height="142" fill="#171614"/>
        <rect x="86" y="188" width="10" height="14" fill="#f7f3ea"/>
        <rect x="106" y="188" width="10" height="14" fill="#f7f3ea"/>
        <rect x="86" y="218" width="10" height="14" fill="#eab839"/>
        <rect x="158" y="240" width="12" height="14" fill="#eab839"/>
        <rect x="182" y="240" width="12" height="14" fill="#f7f3ea"/>
        <text x="22" y="68" font-family="sans-serif" font-weight="900" font-size="40" fill="#f7f3ea" stroke="#171614" stroke-width="2">SKY</text>
        <text x="22" y="106" font-family="sans-serif" font-weight="900" font-size="40" fill="#eab839" stroke="#171614" stroke-width="2">LINE</text>
        <rect x="22" y="122" width="68" height="22" rx="11" fill="#e05336" stroke="#171614" stroke-width="2.5"/>
        <text x="56" y="137" text-anchor="middle" font-family="sans-serif" font-weight="800" font-size="10" fill="#f7f3ea">EP 01</text>
      </svg>
    `),
  },
];
