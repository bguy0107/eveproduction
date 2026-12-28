const NS = 'http://www.w3.org/2000/svg';
const DAY = 86_400_000;
const PAD = { left: 62, right: 12 };
const PRICE = { top: 10, height: 150 };
const VOLUME = { top: 192, height: 64 };
const HEIGHT = 280;

const s = (tag, attributes = {}, text) => {
  const el = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attributes)) el.setAttribute(k, v);
  if (text !== undefined) el.textContent = text;
  return el;
};

/** Round axis steps: 1, 2 or 5 times a power of ten. */
function ticks(low, high, count) {
  const raw = (high - low) / count || 1;
  const power = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((n) => n * power).find((n) => n >= raw);
  const out = [];
  for (let v = Math.ceil(low / step) * step; v <= high + step * 1e-9; v += step) out.push(v);
  return out;
}

/** Groups days into weeks, so three years still fit as separate bars. */
function byWeek(days, start) {
  const weeks = new Map();
  for (const d of days) {
    const at = start + Math.floor((d.at - start) / (7 * DAY)) * 7 * DAY;
    const w = weeks.get(at) ?? { at, value: 0, volume: 0, highest: -Infinity, lowest: Infinity };
    w.value += d.average * d.volume;
    w.volume += d.volume;
    w.highest = Math.max(w.highest, d.highest);
    w.lowest = Math.min(w.lowest, d.lowest);
    weeks.set(at, w);
  }
  return [...weeks.values()].filter((w) => w.volume).map((w) => ({ ...w, average: w.value / w.volume }));
}

/**
 * Price as a line with its low-to-high range, and units sold as bars below, on one shared time axis.
 * Days nobody traded have no price point and no bar. Longer periods are shown by the week.
 */
export function historyChart(allDays, lastDay, range, format, count) {
  const box = document.createElement('div');
  box.className = 'chart';
  const tip = document.createElement('div');
  tip.className = 'tip';
  tip.hidden = true;

  const end = Date.parse(lastDay);
  const start = end - (range - 1) * DAY;
  const weekly = range > 200;
  const daily = allDays.map((d) => ({ ...d, at: Date.parse(d.date) })).filter((d) => d.at >= start);
  const days = weekly ? byWeek(daily, start) : daily;
  const span = weekly ? 7 : 1;
  if (!days.length) {
    box.textContent = 'No sales in this period.';
    return box;
  }
  const date = (at, options) => new Date(at).toLocaleDateString('en', { timeZone: 'UTC', ...options });

  function draw(width) {
    const inner = width - PAD.left - PAD.right;
    const slot = inner / range;
    const x = (at) => PAD.left + ((at - start) / DAY + span / 2) * slot;
    let low = Math.min(...days.map((d) => d.lowest));
    let high = Math.max(...days.map((d) => d.highest));
    // One typing mistake in a price would flatten the rest, so the range is cut off around the averages.
    const averages = days.map((d) => d.average);
    low = Math.max(low, Math.min(...averages) * 0.8);
    high = Math.min(high, Math.max(...averages) * 1.2);
    if (low === high) { low *= 0.95; high *= 1.05; }
    const y = (v) => PRICE.top + (1 - (Math.min(Math.max(v, low), high) - low) / (high - low)) * PRICE.height;
    const most = Math.max(...days.map((d) => d.volume), 1);
    const bar = (v) => (v / most) * VOLUME.height;
    const base = VOLUME.top + VOLUME.height;

    const svg = s('svg', { width, height: HEIGHT, role: 'img',
      'aria-label': `Average price and units sold ${weekly ? 'per week' : 'per day'}, ${date(start, { dateStyle: 'medium' })} to ${date(end, { dateStyle: 'medium' })}. The same numbers are in the table below.` });

    for (const v of ticks(low, high, 4)) {
      svg.append(s('line', { class: 'grid', x1: PAD.left, x2: width - PAD.right, y1: y(v), y2: y(v) }),
        s('text', { x: PAD.left - 8, y: y(v) + 4, 'text-anchor': 'end' }, format(v)));
    }
    svg.append(s('text', { x: PAD.left, y: VOLUME.top - 8 }, weekly ? 'Units sold per week' : 'Units sold per day'),
      s('text', { x: PAD.left - 8, y: VOLUME.top + 4, 'text-anchor': 'end' }, count(most)),
      s('line', { class: 'base', x1: PAD.left, x2: width - PAD.right, y1: base, y2: base }));
    const labels = Math.min(range, Math.max(2, Math.min(range <= 7 ? 7 : 6, Math.floor(inner / (range <= 7 ? 60 : 110)))));
    for (let i = 0; i < labels; i++) {
      const at = start + Math.round((i * (range - 1)) / (labels - 1 || 1)) * DAY;
      svg.append(s('text', { x: x(at), y: HEIGHT - 6, 'text-anchor': range <= 7 ? 'middle' : i === 0 ? 'start' : i === labels - 1 ? 'end' : 'middle' },
        date(at, range > 100 ? { month: 'short', year: 'numeric' } : { month: 'short', day: 'numeric' })));
    }

    const path = (list, v) => list.map((d, i) => `${i ? 'L' : 'M'}${x(d.at).toFixed(1)} ${y(v(d)).toFixed(1)}`).join('');
    svg.append(
      s('path', { class: 'band', d: `${path(days, (d) => d.highest)}${path([...days].reverse(), (d) => d.lowest).replace('M', 'L')}Z` }),
      s('path', { class: 'line', d: path(days, (d) => d.average) }));
    // A few days make a short line or none, so mark each one.
    if (days.length <= 7) for (const d of days) svg.append(s('circle', { class: 'dot', cx: x(d.at), cy: y(d.average), r: 4 }));
    const place = slot * span;
    const barWidth = Math.min(48, Math.max(1, place > 5 ? place - 2 : place * 0.7));
    for (const d of days) {
      const height = Math.max(1, bar(d.volume));
      svg.append(s('rect', { class: 'bar-mark', x: x(d.at) - barWidth / 2, y: base - height, width: barWidth, height, rx: Math.min(2, barWidth / 3) }));
    }

    const cursor = s('line', { class: 'cursor', y1: PRICE.top, y2: base, visibility: 'hidden' });
    const dot = s('circle', { class: 'dot', r: 4, visibility: 'hidden' });
    svg.append(cursor, dot);

    let shown = -1;
    const show = (i) => {
      shown = i;
      const d = days[i];
      const at = x(d.at);
      for (const [k, v] of [['x1', at], ['x2', at], ['visibility', 'visible']]) cursor.setAttribute(k, v);
      for (const [k, v] of [['cx', at], ['cy', y(d.average)], ['visibility', 'visible']]) dot.setAttribute(k, v);
      const line = (text, strong) => { const el = document.createElement(strong ? 'strong' : 'div'); el.textContent = text; return el; };
      tip.replaceChildren(line(`${weekly ? 'Week from ' : ''}${date(d.at, { dateStyle: 'medium' })}`, true), line(`Average ${format(d.average)}`),
        line(`Range ${format(d.lowest)} to ${format(d.highest)}`), line(`${count(d.volume)} sold`));
      tip.hidden = false;
      tip.style.left = `${Math.max(0, Math.min(at + 12 + tip.offsetWidth > width ? at - 12 - tip.offsetWidth : at + 12, width - tip.offsetWidth))}px`;
    };
    const hide = () => {
      shown = -1;
      tip.hidden = true;
      cursor.setAttribute('visibility', 'hidden');
      dot.setAttribute('visibility', 'hidden');
    };
    svg.addEventListener('pointermove', (e) => {
      const px = e.clientX - svg.getBoundingClientRect().left;
      let best = 0;
      days.forEach((d, i) => { if (Math.abs(x(d.at) - px) < Math.abs(x(days[best].at) - px)) best = i; });
      show(best);
    });
    svg.addEventListener('pointerleave', hide);
    svg.setAttribute('tabindex', '0');
    svg.addEventListener('keydown', (e) => {
      const step = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
      if (!step) return;
      e.preventDefault();
      show(shown < 0 ? days.length - 1 : Math.max(0, Math.min(days.length - 1, shown + step)));
    });
    svg.addEventListener('blur', hide);
    box.replaceChildren(svg, tip);
  }

  let last = 0;
  new ResizeObserver(([entry]) => {
    const width = Math.floor(entry.contentRect.width);
    if (width && width !== last) { last = width; draw(width); }
  }).observe(box);
  return box;
}
