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
  for (let v = Math.ceil(low / step) * step + 0; v <= high + step * 1e-9; v += step) out.push(v);
  return out;
}

const mean = (list) => (list.length ? list.reduce((a, b) => a + b, 0) / list.length : null);

/** One value over time as a line. points: [{ at, value }], oldest first. The axis goes from start to now */
export function valueChart(points, { start, now, format, label }) {
  const TOP = 12, BOTTOM = 172, TALL = 200, LEFT = 58, RIGHT = 14;
  const box = document.createElement('div');
  box.className = 'chart value-chart';
  const tip = document.createElement('div');
  tip.className = 'tip';
  tip.hidden = true;
  const shown = points;
  const text = (at, options) => new Date(at).toLocaleString('en', { timeZone: 'UTC', hourCycle: 'h23', ...options });

  function draw(width) {
    const x = (at) => LEFT + (at - start) / (now - start) * (width - LEFT - RIGHT);
    const values = shown.map((p) => p.value);
    let low = Math.min(...values), high = Math.max(...values);
    // A line that hardly moves should look like it.
    const room = Math.max((high - low) * 0.08, Math.abs(high) * 0.005, 1);
    low = low >= 0 ? Math.max(0, low - room) : low - room;
    high += room;
    const y = (v) => TOP + (high - v) / (high - low) * (BOTTOM - TOP);
    const svg = s('svg', { width, height: TALL, role: 'img', tabindex: 0,
      'aria-label': `${label}, ${text(start, { dateStyle: 'medium' })} to ${text(now, { dateStyle: 'medium' })}. The same numbers are in the table below.` });
    for (const v of ticks(low, high, 4)) {
      svg.append(s('line', { class: 'grid', x1: LEFT, x2: width - RIGHT, y1: y(v), y2: y(v) }), s('text', { x: LEFT - 8, y: y(v) + 4, 'text-anchor': 'end' }, format(v)));
    }
    // Whole days, or hours when the graph is short
    const long = now - start > 1.6 * DAY;
    const step = long ? DAY : now - start > DAY / 3 ? DAY / 4 : DAY / 24;
    const every = Math.ceil(64 / ((width - LEFT - RIGHT) / ((now - start) / step)));
    for (let at = Math.ceil(start / step) * step, i = 0; at <= now; at += step, i++) {
      const px = x(at);
      if (i % every || px < LEFT + 14 || px > width - 22) continue;
      svg.append(s('text', { x: px, y: TALL - 8, 'text-anchor': 'middle' }, text(at, long ? { month: 'short', day: 'numeric' } : { hour: '2-digit', minute: '2-digit' })));
    }
    svg.append(s('path', { class: 'line', d: shown.map((p, i) => `${i ? 'L' : 'M'}${x(p.at).toFixed(1)} ${y(p.value).toFixed(1)}`).join('') }));
    // With few points, each one is marked.
    for (const p of shown.length <= 32 ? shown : shown.slice(-1)) svg.append(s('circle', { class: 'dot', cx: x(p.at), cy: y(p.value), r: 4 }));
    const cursor = s('line', { class: 'cursor', y1: TOP, y2: BOTTOM, visibility: 'hidden' });
    const dot = s('circle', { class: 'dot', r: 4, visibility: 'hidden' });
    svg.append(cursor, dot);

    let at = -1;
    const show = (i) => {
      at = i;
      const p = shown[i], px = x(p.at);
      for (const [k, v] of [['x1', px], ['x2', px], ['visibility', 'visible']]) cursor.setAttribute(k, v);
      for (const [k, v] of [['cx', px], ['cy', y(p.value)], ['visibility', 'visible']]) dot.setAttribute(k, v);
      const value = document.createElement('strong'), when = document.createElement('div');
      value.textContent = `${format(p.value)} ISK`;
      when.textContent = text(p.at, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
      tip.replaceChildren(value, when);
      tip.hidden = false;
      tip.style.left = `${Math.max(0, Math.min(px + 12 + tip.offsetWidth > width ? px - 12 - tip.offsetWidth : px + 12, width - tip.offsetWidth))}px`;
    };
    const hide = () => {
      at = -1;
      tip.hidden = true;
      for (const el of [cursor, dot]) el.setAttribute('visibility', 'hidden');
    };
    svg.addEventListener('pointermove', (e) => {
      const px = e.clientX - svg.getBoundingClientRect().left;
      let best = 0;
      shown.forEach((p, i) => { if (Math.abs(x(p.at) - px) < Math.abs(x(shown[best].at) - px)) best = i; });
      show(best);
    });
    svg.addEventListener('pointerleave', hide);
    svg.addEventListener('blur', hide);
    svg.addEventListener('keydown', (e) => {
      const step = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
      if (!step) return;
      e.preventDefault();
      show(at < 0 ? shown.length - 1 : Math.max(0, Math.min(shown.length - 1, at + step)));
    });
    box.replaceChildren(svg, tip);
  }

  let last = 0;
  new ResizeObserver(([entry]) => {
    const width = Math.floor(entry.contentRect.width);
    if (width && width !== last) { last = width; draw(width); }
  }).observe(box);
  return box;
}

/** Puts a region's sales and a station's order prices of each day together. */
function joinDays(region, station) {
  const days = new Map(region.filter((d) => d.volume)
    .map((d) => [d.date, { ...d, lowest: d.lowest ?? d.average, highest: d.highest ?? d.average, sell: null, buy: null }]));
  for (const { date, sell, buy } of station) {
    if (sell === null && buy === null) continue;
    days.set(date, { average: null, volume: 0, ...days.get(date), date, sell, buy });
  }
  return [...days.values()].map((d) => ({ ...d, at: Date.parse(d.date) })).sort((a, b) => a.at - b.at);
}

/** Groups days into weeks, so three years still fit as separate bars. */
function byWeek(days, start) {
  const weeks = new Map();
  for (const d of days) {
    const at = start + Math.floor((d.at - start) / (7 * DAY)) * 7 * DAY;
    const w = weeks.get(at) ?? { at, value: 0, volume: 0, highest: -Infinity, lowest: Infinity, sell: [], buy: [] };
    weeks.set(at, w);
    for (const side of ['sell', 'buy']) if (d[side] !== null) w[side].push(d[side]);
    if (!d.volume) continue;
    w.value += d.average * d.volume;
    w.volume += d.volume;
    w.highest = Math.max(w.highest, d.highest);
    w.lowest = Math.min(w.lowest, d.lowest);
  }
  return [...weeks.values()].map((w) => ({ ...w, average: w.volume ? w.value / w.volume : null, sell: mean(w.sell), buy: mean(w.buy) }));
}

/**
 * A region's average price as a line with its low-to-high range, a station's sell and buy prices as two more lines, and units
 * sold in the region as bars below, on one shared time axis. The range is left out for regions without one.
 * names: { station, region }
 * Days nobody traded have no price point and no bar. Longer periods are shown by the week.
 */
export function historyChart(region, station, lastDay, range, format, count, names) {
  const box = document.createElement('div');
  box.className = 'chart';
  const tip = document.createElement('div');
  tip.className = 'tip';
  tip.hidden = true;

  const end = Date.parse(lastDay);
  const start = end - (range - 1) * DAY;
  const weekly = range > 200;
  const daily = joinDays(region, station).filter((d) => d.at >= start && d.at <= end);
  const days = weekly ? byWeek(daily, start) : daily;
  const span = weekly ? 7 : 1;
  if (!days.length) {
    box.textContent = `No sales or ${names.station} prices in this period.`;
    return box;
  }
  const traded = days.filter((d) => d.volume);
  const ranged = region.some((d) => d.highest !== null);
  const LINES = [
    { key: 'sell', name: `${names.station} sell price` }, { key: 'buy', name: `${names.station} buy price` }, { key: 'average', name: `${names.region} average` },
  ].filter((l) => days.some((d) => d[l.key] !== null));
  const legend = document.createElement('div');
  legend.className = 'legend';
  for (const { key, name } of LINES) {
    const entry = document.createElement('span');
    entry.className = key;
    entry.textContent = name;
    legend.append(entry);
  }
  const plot = document.createElement('div');
  box.append(legend, plot);
  const date = (at, options) => new Date(at).toLocaleDateString('en', { timeZone: 'UTC', ...options });

  function draw(width) {
    const inner = width - PAD.left - PAD.right;
    const slot = inner / range;
    const x = (at) => PAD.left + ((at - start) / DAY + span / 2) * slot;
    // One typing mistake in a price would flatten the rest, so the range is cut off around what people pay. Orders can
    // ask for anything, so those only widen it when they are within reach of that. Without sales, the orders are all there is.
    const paid = traded.map((d) => d.average);
    const asked = days.flatMap((d) => [d.sell, d.buy]).filter((v) => v !== null);
    const usual = paid.length ? paid : asked;
    const near = [...paid, ...asked.filter((v) => v >= Math.min(...usual) / 1.5 && v <= Math.max(...usual) * 1.5)];
    let low = Math.max(Math.min(...traded.map((d) => d.lowest), ...near), Math.min(...near) * 0.8);
    let high = Math.min(Math.max(...traded.map((d) => d.highest), ...near), Math.max(...near) * 1.2);
    if (low === high) { low *= 0.95; high *= 1.05; }
    const y = (v) => PRICE.top + (1 - (Math.min(Math.max(v, low), high) - low) / (high - low)) * PRICE.height;
    const most = Math.max(...days.map((d) => d.volume), 1);
    const bar = (v) => (v / most) * VOLUME.height;
    const base = VOLUME.top + VOLUME.height;

    const svg = s('svg', { width, height: HEIGHT, role: 'img',
      'aria-label': `${names.station} order prices, and average price and units sold in ${names.region} ${weekly ? 'per week' : 'per day'}, ${date(start, { dateStyle: 'medium' })} to ${date(end, { dateStyle: 'medium' })}. The same numbers are in the table below.` });

    for (const v of ticks(low, high, 4)) {
      svg.append(s('line', { class: 'grid', x1: PAD.left, x2: width - PAD.right, y1: y(v), y2: y(v) }),
        s('text', { x: PAD.left - 8, y: y(v) + 4, 'text-anchor': 'end' }, format(v)));
    }
    svg.append(s('text', { x: PAD.left, y: VOLUME.top - 8 }, `Units sold in ${names.region} per ${weekly ? 'week' : 'day'}`),
      s('text', { x: PAD.left - 8, y: VOLUME.top + 4, 'text-anchor': 'end' }, count(most)),
      s('line', { class: 'base', x1: PAD.left, x2: width - PAD.right, y1: base, y2: base }));
    const labels = Math.min(range, Math.max(2, Math.min(range <= 7 ? 7 : 6, Math.floor(inner / (range <= 7 ? 60 : 110)))));
    for (let i = 0; i < labels; i++) {
      const at = start + Math.round((i * (range - 1)) / (labels - 1 || 1)) * DAY;
      svg.append(s('text', { x: x(at), y: HEIGHT - 6, 'text-anchor': range <= 7 ? 'middle' : i === 0 ? 'start' : i === labels - 1 ? 'end' : 'middle' },
        date(at, range > 100 ? { month: 'short', year: 'numeric' } : { month: 'short', day: 'numeric' })));
    }

    const path = (list, v) => list.map((d, i) => `${i ? 'L' : 'M'}${x(d.at).toFixed(1)} ${y(v(d)).toFixed(1)}`).join('');
    if (traded.length && ranged) svg.append(s('path', { class: 'band', d: `${path(traded, (d) => d.highest)}${path([...traded].reverse(), (d) => d.lowest).replace('M', 'L')}Z` }));
    const inView = (v) => v !== null && v >= low && v <= high;
    for (const { key } of LINES) {
      // The station's line stops where nobody had an order or where one is off the chart. A day without sales is only skipped.
      const runs = [[]];
      for (const d of key === 'average' ? traded : days) {
        if (key === 'average' || inView(d[key])) runs.at(-1).push(d); else runs.push([]);
      }
      for (const run of runs.filter((r) => r.length)) {
        svg.append(s('path', { class: `line ${key}`, d: path(run, (d) => d[key]) }));
        // A few days make a short line or none, so mark each one.
        if (days.length <= 7 || run.length === 1) for (const d of run) svg.append(s('circle', { class: `dot ${key}`, cx: x(d.at), cy: y(d[key]), r: days.length <= 7 ? 4 : 2 }));
      }
    }
    const place = slot * span;
    const barWidth = Math.min(48, Math.max(1, place > 5 ? place - 2 : place * 0.7));
    for (const d of traded) {
      const height = Math.max(1, bar(d.volume));
      svg.append(s('rect', { class: 'bar-mark', x: x(d.at) - barWidth / 2, y: base - height, width: barWidth, height, rx: Math.min(2, barWidth / 3) }));
    }

    const cursor = s('line', { class: 'cursor', y1: PRICE.top, y2: base, visibility: 'hidden' });
    const dots = LINES.map(({ key }) => ({ key, el: s('circle', { class: `dot ${key}`, r: 4, visibility: 'hidden' }) }));
    svg.append(cursor, ...dots.map((d) => d.el));

    let shown = -1;
    const show = (i) => {
      shown = i;
      const d = days[i];
      const at = x(d.at);
      for (const [k, v] of [['x1', at], ['x2', at], ['visibility', 'visible']]) cursor.setAttribute(k, v);
      for (const { key, el } of dots) {
        const seen = key === 'average' ? d.average !== null : inView(d[key]);
        for (const [k, v] of [['cx', at], ['cy', seen ? y(d[key]) : 0], ['visibility', seen ? 'visible' : 'hidden']]) el.setAttribute(k, v);
      }
      const line = (text, strong) => { const el = document.createElement(strong ? 'strong' : 'div'); el.textContent = text; return el; };
      tip.replaceChildren(line(`${weekly ? 'Week from ' : ''}${date(d.at, { dateStyle: 'medium' })}`, true), 
        ...LINES.filter(({ key }) => key !== 'average').map(({ key, name }) => line(`${name} ${d[key] === null ? '–' : format(d[key])}`)),
        ...(d.volume ? [line(`${names.region} average ${format(d.average)}`), ...(ranged ? [line(`Range ${format(d.lowest)} to ${format(d.highest)}`)] : []), line(`${count(d.volume)} sold`)]
          : [line(`No sales in ${names.region}`)]));
      tip.hidden = false;
      tip.style.left = `${Math.max(0, Math.min(at + 12 + tip.offsetWidth > width ? at - 12 - tip.offsetWidth : at + 12, width - tip.offsetWidth))}px`;
    };
    const hide = () => {
      shown = -1;
      tip.hidden = true;
      cursor.setAttribute('visibility', 'hidden');
      for (const { el } of dots) el.setAttribute('visibility', 'hidden');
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
    plot.replaceChildren(svg, tip);
  }

  let last = 0;
  new ResizeObserver(([entry]) => {
    const width = Math.floor(entry.contentRect.width);
    if (width && width !== last) { last = width; draw(width); }
  }).observe(plot);
  return box;
}
