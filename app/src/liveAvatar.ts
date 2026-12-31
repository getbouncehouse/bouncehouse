import type { PadView } from './padview';

export interface Paint {
  index: number;
  number: number;
  family: string;
  fill: string;
}

const families = ['Xbox 360', 'Xbox One', 'Xbox Series', 'DualSense', 'DualShock 4', 'Switch Pro'];

export function styleFor(pad: PadView, paint?: Paint) {
  const model = paint?.family ?? families.find((name) => pad.id.toLowerCase().includes(name.toLowerCase()))
    ?? (/xbox/i.test(pad.id) ? 'Xbox One' : 'Generic');
  const family = families.includes(model) ? model : 'Generic';
  const fill = paint && /^#[a-f0-9]{6}$/i.test(paint.fill) ? paint.fill : '#2676cf';
  return { family, fill, number: paint && Number.isInteger(paint.number) ? paint.number : pad.index + 1 };
}

const axis = (n = 0) => Math.max(-1, Math.min(1, n));
const move = (p: PadView, i: number) => `translate(${axis(p.axes[i]) * 14} ${axis(p.axes[i + 1]) * 14})`;
const travel = (p: PadView, i: number) => `translate(0 ${Math.max(0, axis(p.buttons[i]?.value)) * 17})`;

// The shell stays mounted. Only the sticks, triggers and changed keys move.
export function updateAvatar(svg: SVGSVGElement, pad: PadView) {
  svg.querySelectorAll<SVGGElement>('[data-key]').forEach((node) => {
    const i = Number(node.dataset.key);
    node.classList.toggle('down', !!pad.buttons[i]?.pressed);
    if (i === 6 || i === 7) node.setAttribute('transform', travel(pad, i));
  });
  svg.querySelectorAll<SVGGElement>('[data-stick]').forEach((node) => {
    node.setAttribute('transform', move(pad, Number(node.dataset.stick)));
  });
}

export function liveAvatar(p: PadView, family: string, fill: string) {
  const sony = family.startsWith('Dual');
  const classic = family === 'Xbox 360';
  const pro = family === 'Switch Pro';
  const series = family === 'Xbox Series';
  const id = 'shell' + p.index;
  const key = (i: number, contents: string) => `<g data-key="${i}" class="key${p.buttons[i]?.pressed ? ' down' : ''}"
    ${i === 6 || i === 7 ? `transform="${travel(p, i)}"` : ''}>${contents}</g>`;
  const at = (x: number, y: number, s: string) => `<g transform="translate(${x} ${y})">${s}</g>`;
  const text = (label: string, color = '#e6ebf5', size = 16) =>
    `<text y="1" text-anchor="middle" dominant-baseline="central" font-size="${size}" font-weight="700" fill="${color}">${label}</text>`;
  const stick = (x: number, y: number, i: number) => at(x, y, `
    <circle r="52" fill="#101622" stroke="#ffffff52" stroke-width="3"/>
    <circle r="43" fill="#070b13" stroke="#354052" stroke-width="2"/>
    <g data-stick="${i}" transform="${move(p, i)}">
      <circle cy="4" r="35" fill="#070910"/>
      ${key(i === 0 ? 10 : 11, `<circle class="surface" r="35" fill="url(#${id}key)" stroke="#697486" stroke-width="2"/>
        <circle r="29" fill="none" stroke="#ffffff55" stroke-width="2" stroke-dasharray="2 3"/>
        <circle r="24" fill="#0002" stroke="#0004"/>`)}
    </g>`);
  // Paint all resting directions first. A single glow around the active layer
  // keeps the four arms from clipping each other, including diagonal presses.
  const directions = [12, 15, 13, 14];
  const arm = `<path class="surface" d="M-16 -16V-39Q-16 -44 -11 -44H11Q16 -44 16 -39V-16L0 0Z" fill="${classic ? '#d2d8df' : '#262f40'}"/>
    <path class="arrow" d="M-6 -29L0 -35L6 -29" fill="none" stroke="${classic ? '#596475' : '#b2bdce'}" stroke-width="3"/>`;
  const arms = (active: boolean) => directions.map((i, n) =>
    `<g transform="rotate(${90*n})">${active ? key(i, arm) : arm}</g>`).join('');
  const dpad = at(sony ? 143 : 219, sony ? 159 : 247, `
    ${series ? '<circle r="52" fill="#222a38" stroke="#ffffff52" stroke-width="2"/>' : '<circle r="52" fill="#10162942" stroke="#ffffff32"/>'}
    <circle r="20" fill="#222938"/>
    ${arms(false)}<g class="dpad-light">${arms(true)}</g>`);
  const labels = sony ? ['&#10005;', '&#9675;', '&#9633;', '&#9651;'] : pro ? ['B','A','Y','X'] : ['A','B','X','Y'];
  const inks = sony ? ['#98cfff','#ff8e87','#ffa0ce','#74ebbe'] : pro ? Array(4).fill('#fff') : ['#80ed80','#ff6761','#67bdff','#ffd459'];
  const face = [[0,41],[41,0],[-41,0],[0,-41]].map(([x,y], i) => at(457+x,159+y, `
    <circle cy="2" r="20" fill="#101828" stroke="#ffffff44" stroke-width="2"/>
    ${key(i, `<circle class="surface" r="17" fill="${classic ? inks[i] : `url(#${id}key)`}"/>${text(labels[i],classic ? '#182432' : inks[i], 20)}`)}`)).join('');
  const shoulders = [0,1].map((i) => at(i ? 453 : 147, 0, `
    ${key(6+i, `<rect class="surface" x="-34" y="6" width="68" height="65" rx="18" fill="#323c50"/>${at(0,23,text(sony ? ['L2','R2'][i] : pro ? ['ZL','ZR'][i] : ['LT','RT'][i], '#e8ecf5',14))}`)}
    ${key(4+i, `<rect class="surface" x="-59" y="44" width="118" height="45" rx="20" fill="#192131"/>${at(0,58,text(sony ? ['L1','R1'][i] : pro ? ['L','R'][i] : ['LB','RB'][i], '#e8ecf5',14))}`)}`)).join('');
  const body = sony ? 'M146 70Q80 68 61 154L18 334Q9 404 75 378L162 309H438L525 378Q591 404 582 334L539 154Q520 68 454 70Z'
    : classic ? 'M137 70Q300 99 463 70Q529 61 559 186Q617 391 542 387Q515 385 441 321Q300 298 159 321Q85 385 58 387Q-17 391 41 186Q71 61 137 70Z'
    : pro ? 'M130 70H470Q528 70 551 155L585 345Q582 398 530 380L439 315H161L70 380Q18 398 15 345L49 155Q72 70 130 70Z'
    : 'M139 70H461Q527 70 555 175L588 329Q597 386 545 387Q517 387 446 323Q426 308 400 308H200Q174 308 154 323Q83 387 55 387Q3 386 12 329L45 175Q73 70 139 70Z';
  return `<svg class="live-pad" viewBox="0 0 600 400" role="img" aria-label="${family}">
    <defs>
      <linearGradient id="${id}" x2="0" y2="1"><stop stop-color="#fff" stop-opacity=".24"/><stop offset=".42" stop-color="#fff" stop-opacity="0"/><stop offset="1" stop-opacity=".26"/></linearGradient>
      <linearGradient id="${id}key" x2="0" y2="1"><stop stop-color="#475368"/><stop offset="1" stop-color="#141b28"/></linearGradient>
    </defs>
    ${shoulders}
    <path d="${body}" transform="translate(0 6)" fill="#0d1524"/>
    <path d="${body}" fill="${fill}" stroke="#172444" stroke-opacity=".35" stroke-width="2"/>
    <path d="${body}" fill="url(#${id})"/>
    ${sony ? `<path d="M90 208Q142 260 205 204H395Q458 260 510 208L432 309H168Z" fill="#191f2d"/>
      <rect x="227" y="81" width="146" height="86" rx="15" fill="#222b3b" stroke="#8797ae" stroke-width="2"/>` : ''}
    ${pro ? '<path d="M53 186L138 317M547 186L462 317" stroke="#0004" stroke-width="3"/>' : ''}
    ${stick(sony ? 219 : 143,sony ? 246 : 159,0)}
    ${stick(381,246,2)}${dpad}${face}
    ${[0,1].map((i) => at(300+(i ? 1 : -1)*(sony ? 93 : 49),sony ? 110 : 152,
      key(8+i, `<rect class="surface" x="-17" y="-12" width="34" height="24" rx="12" fill="#182233"/>${text(pro ? ['-','+'][i] : ['&#9635;','&#8801;'][i])}`))).join('')}
    ${sony || pro ? at(300, sony ? 242 : 112, '<path aria-hidden="true" d="M-10 0L0 -9L10 0M-7 -2V8H7V-2" fill="none" stroke="#fff" stroke-opacity=".25" stroke-width="3" stroke-linecap="round"/>') : ''}
  </svg>`;
}
