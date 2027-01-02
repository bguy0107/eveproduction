import { historyChart, valueChart } from './chart.js';

const main = document.querySelector('#main');
const header = document.querySelector('#header');
const menu = document.querySelector('#menu');

// A list of pages is a part of the menu that folds.
const MENU = {
  dashboard: 'Dashboard', assets: 'Assets',
  Production: { jobs: 'Jobs', blueprints: 'What To Build', queue: 'Build Queue', 'build-ledger': 'Build Ledger' },
  Invention: { 'invention-jobs': 'Recommended Jobs', 'invention-queue': 'Invention Queue', 'bpc-stock': 'T2 BPC Stock' },
  Market: { margins: 'Margin Finder', signals: 'Market Signals', orders: 'Market Orders', research: 'Market Research' },
  'Buying and shipping': { wishlist: 'Wish List', shipping: 'Ready To Sell', courier: 'Shipping Calculator', contracts: 'Contracts' },
  planets: 'Planetary Industry',
  bookmarks: 'Bookmarks',
};
const BANNER_PAGES = { settings: 'Settings', characters: 'Characters' };
const PAGES = { ...Object.fromEntries(Object.entries(MENU).flatMap(([key, entry]) => typeof entry === 'string' ? [[key, entry]] : Object.entries(entry))), ...BANNER_PAGES };
// Counts that only show next to the page itself, and not on its group while that is folded
const OWN_COUNT_ONLY = new Set(['signals', 'wishlist']);
const ITEM_TAB = 'Item Details';
const PAGE_SIZE = 150;
let me = null;
let owner = 'all';

// ---- Helpers ----

/** Builds an element. Text always goes in as text, so names from EVE can't become markup. */
function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props ?? {})) {
    if (value === undefined || value === null || value === false) continue;
    if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
    else if (key === 'class') el.className = value;
    else if (key in el && key !== 'list') el[key] = value;
    else el.setAttribute(key, value === true ? '' : value);
  }
  el.append(...visible(children));
  return el;
}

/** Leaves out the parts of a page that a condition switched off. */
const visible = (children) => children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false);
const fill = (el, ...children) => el.replaceChildren(...visible(children));

/** Where this browser remembers whose fees count and whose game the market window opens in. Every request tells the server. */
const TRADER = 'game-character'; // from when it was only for the window
// The default it was picked over. Changing the default in Settings ends the pick.
const TRADER_INSTEAD = 'game-character-instead';

// Whether someone did anything here since the last request. The server loads past sales faster while nobody uses the app, and a tab that is only open doesn't count.
let used = true;
for (const event of ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchmove']) window.addEventListener(event, () => { used = true; }, { capture: true, passive: true });

async function api(path, options = {}) {
  const active = used;
  used = false;
  const res = await fetch(`/api${path}`, {
    ...options,
    headers: { 'X-Requested-With': 'eveproduction', 'X-Character': localStorage.getItem(TRADER) ?? '', 'X-Character-Instead': localStorage.getItem(TRADER_INSTEAD) ?? '', ...(active && { 'X-Active': '1' }), ...(options.body && { 'Content-Type': 'application/json' }) },
  });
  const body = await res.json().catch(() => ({}));
  if (res.status === 401) { me = null; showSignIn(); throw new Error('signed out'); }
  if (!res.ok) throw new Error(body.error ?? 'Something went wrong.');
  return body;
}

const whole = new Intl.NumberFormat('en', { maximumFractionDigits: 0 });
const cents = new Intl.NumberFormat('en', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const short = new Intl.NumberFormat('en', { notation: 'compact', minimumFractionDigits: 1, maximumFractionDigits: 2 });
const isk = (n) => n === null || n === undefined ? '–' : Math.abs(n) >= 1e6 ? short.format(n) : Math.abs(n) >= 1000 ? whole.format(n) : cents.format(n);
const cubic = (n) => `${new Intl.NumberFormat('en', { maximumFractionDigits: n < 100 ? 2 : 0 }).format(n)} m³`;
const signed = (n) => n === null || n === undefined ? '–' : (n > 0 ? '+' : '') + isk(n);
const percent = (n) => n === null || n === undefined ? '–' : `${n > 0 ? '+' : ''}${n.toFixed(1)}%`;
// Every time in the app is EVE time, which is UTC on a 24-hour clock.
const eveClock = (ms) => new Date(ms).toISOString().slice(11, 16);
const time = (ms) => ms ? `${new Date(ms).toISOString().slice(0, 10)} ${eveClock(ms)} EVE time` : 'not yet';
const icon = (id, kind = 'icon') => h('img', { src: `https://images.evetech.net/types/${id}/${kind}?size=32`, alt: '', loading: 'lazy',
  onerror: (e) => { e.target.style.visibility = 'hidden'; } });

// ---- Shell ----

function showSignIn() {
  fill(header);
  fill(menu);
  const error = {
    corporation: 'That character isn’t in a corporation that can use this app.',
    login: 'EVE sign-in didn’t finish. Try again.',
  }[new URLSearchParams(location.search).get('error')];
  fill(main, h('div', { class: 'signin' },
    h('h1', {}, 'EVE Production Manager'),
    h('p', {}, 'See what your assets cost to build, what they sell for in Jita, and what you could build from the materials you already have.'),
    error && h('p', { class: 'bad', role: 'alert' }, error),
    h('a', { class: 'button primary', href: '/auth/login' }, 'Sign in with EVE Online'),
    h('p', { class: 'quiet small' }, 'You sign in on EVE’s own site. The app can read your assets, blueprints, industry jobs, contracts, market orders, wallets, skills, standings and planetary colonies. It can also open the market window in your game when you ask it to. It can’t change anything else in game.')));
}

/** How many builds and inventions are queued, things are on the Wish List, jobs are ready to deliver, contracts are open, orders are beaten, items are near their yearly low or high, structures have items to ship and characters have an extractor that stopped, in the menu on every page. */
const bubbles = Object.fromEntries(['queue', 'invention-queue', 'wishlist', 'jobs', 'contracts', 'orders', 'signals', 'shipping', 'planets'].map((key) => [key, h('span', { class: 'bubble', hidden: true })]));

/** The parts of the menu someone folded or unfolded by hand: name -> whether it is open. Opening another page forgets them. */
const openedGroups = new Map();
let menuPage = null;

/** A part of the menu that folds. Only the one with the open page is unfolded, so the whole menu fits in the window. While a part is folded, its name shows the counts of its pages. */
function menuGroup(name, pages, page, links) {
  const open = openedGroups.get(name) ?? Object.hasOwn(pages, page);
  const list = h('div', { class: 'group-pages', id: `menu-${Object.keys(pages)[0]}`, role: 'group', 'aria-label': name, hidden: !open }, links(pages));
  const placeBubbles = () => {
    for (const key of Object.keys(pages)) if (bubbles[key]) (list.hidden && !OWN_COUNT_ONLY.has(key) ? button : list.querySelector(`[href="#${key}"]`)).append(bubbles[key]);
  };
  const button = h('button', { type: 'button', 'aria-expanded': String(!list.hidden), 'aria-controls': list.id, onclick: () => {
    list.hidden = !list.hidden;
    button.setAttribute('aria-expanded', String(!list.hidden));
    openedGroups.set(name, !list.hidden);
    placeBubbles();
  } }, name);
  placeBubbles();
  return h('div', { class: 'group' }, button, list);
}

function drawNavigation(page) {
  if (page !== menuPage) openedGroups.clear();
  menuPage = page;
  const links = (pages) => Object.entries(pages).map(([key, label]) => typeof label !== 'string' ? menuGroup(key, label, page, links) :
    h('a', { href: `#${key}`, 'aria-current': key === page && 'page' }, label, bubbles[key]));
  fill(menu, links(MENU));
  fill(header, updateNotice, loadWarning,
    h('div', { class: 'bar' },
      h('span', { class: 'brand' }, 'EVE Production Manager'),
      h('nav', { 'aria-label': 'Setup' }, links(BANNER_PAGES)),
      h('div', { class: 'end' }, timers,
        h('button', { onclick: async () => { await api('/logout', { method: 'POST' }); location.href = '/'; } }, 'Sign out'))),
    me.demo && h('div', { class: 'notice' }, me.sampleMarket
      ? 'Sample data. The pilot, assets and prices are all made up.'
      : 'Sample data. The pilot and assets are made up. Prices are live from Jita.'));
}

// ---- Page data ----

// Opening a page again within this time shows what it had, unless the server has read new prices or assets since.
const KEEP_MS = 5 * 60_000;
const kept = new Map(); // path -> { version, at, data }
let opened = 0;

class LeftPage extends Error {}

/** Waits for what a page shows, and stops it from being drawn when another page was opened meanwhile. */
async function forThisPage(promise) {
  const mine = opened, update = updating;
  const data = await promise;
  if (mine !== opened) throw new LeftPage();
  if (update) await readyToRedraw(update);
  return data;
}

/** Loads the data of a page, or reuses what it had. */
async function pageData(path) {
  const version = `${dataVersion(me)}/${me.contractsVersion}/${me.marginsVersion}/${me.signalsVersion}/${me.stations.map((s) => s.pricesAt)}`;
  const known = kept.get(path);
  if (!updating && known?.version === version && Date.now() - known.at < KEEP_MS) return known.data;
  const data = await forThisPage(api(path));
  for (const [key, k] of kept) if (k.version !== version || Date.now() - k.at >= KEEP_MS) kept.delete(key);
  kept.set(path, { version, at: Date.now(), data });
  return data;
}

/** What the parts of the open page that load on their own got last, so an update doesn't take them away while it asks again. */
const lateAnswers = new Map(); // path -> data

/** Loads such a part and draws it, at once with what it had when the page is only being updated. */
async function latePart(path, draw) {
  const before = lateAnswers.get(path);
  if (before) draw(before);
  const mine = opened;
  let data;
  try { data = await api(path); } catch (err) {
    if (before) return; // still right enough to keep
    throw err;
  }
  if (mine === opened) lateAnswers.set(path, data);
  if (!before) {
    draw(data);
    if (mine === opened) returnToPlace();
    return;
  }
  if (mine !== opened || JSON.stringify(data) === JSON.stringify(before)) return;
  const late = {};
  await readyToRedraw(late);
  draw(data);
  restorePlace(late.place);
}

/** Which page the address asks for. Items have #item/<type>, plus whose assets to count when that isn't everyone's, and contracts #contract/<id>. */
function route() {
  const [page, id, whose] = location.hash.slice(1).split('/');
  if (['item', 'contract'].includes(page) && /^\d+$/.test(id)) return { page, id, whose };
  return { page: Object.hasOwn(PAGES, page) ? page : 'assets' };
}

const drawPage = ({ page, id, whose }) => ({ dashboard: showDashboard, assets: showAssets, blueprints: showBlueprints, margins: showMargins, signals: showSignals, research: showResearch, 'invention-jobs': showInventionJobs, queue: () => showQueue(), 'invention-queue': () => showInventionQueue(), 'bpc-stock': showBpcStock, wishlist: showWishlist, bookmarks: showBookmarks, settings: showSettings, characters: showCharacters, jobs: showJobs, 'build-ledger': showBuildLedger, contracts: showContracts, orders: showOrders, shipping: showShipping, courier: showCourier, planets: showPlanets, contract: () => showContract(id), item: () => showItem(id, whose) }[page]());

async function show() {
  const asked = route();
  const { page } = asked;
  const mine = ++opened;
  updating = null;
  tickPage = null;
  lateAnswers.clear();
  try {
    if (me) drawNavigation(page); // answers the click at once, even if the data takes a moment
    const latest = await api('/me');
    if (mine !== opened) return;
    me = latest;
    checkPlaces();
    startTimers(me, page);
    drawNavigation(page);
    if (PAGES[page]) setTitle(PAGES[page]);
    if (!me.ready && page !== 'characters') {
      fill(main, h('div', { class: 'empty' }, 'Downloading EVE data and Jita prices. The first time takes a few minutes. This page updates by itself.'));
      setTimeout(() => { if (me && !me.ready) show(); }, 10_000);
      return;
    }
    await drawPage(asked);
    returnToPlace();
  } catch (err) {
    if (me && mine === opened) fill(main, h('div', { class: 'empty', role: 'alert' }, err.message));
  }
}

// ---- Showing new data ----

let updating = null; // { place } while the open page is being brought up to date
/** Pages where people fill something in. They show nothing that goes out of date. */
const FORMS = ['settings', 'courier'];

const IDLE_MS = 3000;
const SELECTED_MS = 60_000;
let usedAt = 0;
for (const event of ['pointerdown', 'pointerup', 'keydown', 'input', 'wheel', 'touchmove', 'scroll']) {
  window.addEventListener(event, () => { usedAt = Date.now(); }, { capture: true, passive: true });
}

/** Whether redrawing now would get in someone's way: they are scrolling or typing, have a list open, or selected text to copy. */
function inUse() {
  if (CSS.supports('selector(select:open)') && main.querySelector('select:open')) return true;
  // Something typed in a field that saves when they leave it
  const field = document.activeElement;
  if (main.contains(field) && field.dataset.saved !== undefined && field.value !== field.dataset.saved) return true;
  const selection = getSelection();
  const selected = !selection.isCollapsed && main.contains(selection.anchorNode);
  return Date.now() - usedAt < (selected ? SELECTED_MS : IDLE_MS);
}

/** Waits for a quiet moment, and notes where everything is right before the page is redrawn. */
async function readyToRedraw(update) {
  const mine = opened;
  while (inUse()) {
    await new Promise((done) => { setTimeout(done, 500); });
    if (mine !== opened) throw new LeftPage();
  }
  update.place = notePlace();
}

const scrollers = () => [...main.querySelectorAll('.scroll')];
const insideScrolled = () => scrollers().map((s) => [s.scrollLeft, s.scrollTop]);
/** Scrolls the tables back, unless there are more or fewer of them now. Tells whether it did. */
function scrollInside(places) {
  const now = scrollers();
  if (now.length !== places.length) return false;
  now.forEach((s, i) => { [s.scrollLeft, s.scrollTop] = places[i]; });
  return true;
}
/** The elements that can't be told apart from this one by what they are for */
const alike = (el) => {
  const purpose = (e) => e.getAttribute('aria-label') ?? e.getAttribute('href') ?? e.textContent;
  return [...main.querySelectorAll(el.localName)].filter((e) => purpose(e) === purpose(el));
};

/** How far the page and the tables in it are scrolled, and what has the focus. */
function notePlace() {
  const el = main.contains(document.activeElement) ? document.activeElement : null;
  return {
    y: window.scrollY,
    scrolled: insideScrolled(),
    card: hoverCard.matches(':popover-open'),
    focus: el && { el, nth: alike(el).indexOf(el), cursor: el.type === 'search' && [el.selectionStart, el.selectionEnd] },
  };
}

function restorePlace({ y, scrolled: inside, card, focus }) {
  if (cardFor && !cardFor.isConnected) hideCard();
  if (focus && !focus.el.isConnected) {
    const el = alike(focus.el)[focus.nth];
    el?.focus({ preventScroll: true });
    if (el && focus.cursor) el.setSelectionRange(...focus.cursor);
    if (!card) hideCard(); // focus opens it
  }
  scrollInside(inside);
  window.scrollTo(0, y);
}

/** Redraws the open page with what the server has read since, and leaves everything where it was. */
async function update(latest) {
  const { page } = clock;
  if (updating || FORMS.includes(page) || (!latest.ready && page !== 'characters')) return;
  const mine = updating = { place: null };
  const asked = clock;
  try {
    await readyToRedraw(mine);
    me = latest;
    await drawPage(route());
    restorePlace(mine.place);
    asked.shown = dataVersion(latest, page);
  } catch { /* The page keeps what it had. The next round of the timers tries again. */ } finally {
    if (updating === mine) updating = null;
  }
}

// ---- Going back ----

// Pages are drawn after their data arrives, which is too late for the browser to scroll back by itself.
history.scrollRestoration = 'manual';
const scrolled = new Map(); // history entry -> { y, inside }: how far the page and the tables in it were scrolled
let here = null;            // { id, hash, title, from } of the open history entry
let target = null;          // { y, inside, at }: where to scroll once the page is drawn, and where that got to so far

/** title: names this page in a link back to it */
const setTitle = (title, tab = `${title} · EVE Production Manager`) => { here.title = title; document.title = tab; };

/** Notes which history entry is open now. A new one remembers the page it was opened from. */
function enter() {
  if (here) scrolled.set(here.id, { y: window.scrollY, inside: insideScrolled() });
  if (!history.state?.id) {
    history.replaceState({ id: Date.now(), from: here && { hash: here.hash, title: here.title } }, '');
  }
  const { id, from } = history.state;
  here = { id, from, hash: location.hash || '#assets', title: '' };
  target = { y: 0, inside: null, ...scrolled.get(id), at: null };
}

/** Scrolls to where this page was left, or to the top of a new one. Called again when a late part makes it longer. */
function returnToPlace() {
  if (!target || (target.at !== null && target.at !== window.scrollY)) return; // someone scrolled meanwhile
  if (target.inside && scrollInside(target.inside)) target.inside = null; // a table may still be on its way
  window.scrollTo(0, target.y);
  target.at = window.scrollY;
}

/** Leads back to the page this one was opened from. A new tab has none. */
function backLink() {
  const { from } = here;
  if (!from) return null;
  return h('a', { class: 'back', href: from.hash, onclick: goBack }, `← ${from.title || 'Back'}`);
}

/** Goes back in the browser instead of opening the link, so the page is found as it was left. */
function goBack(e) {
  if (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
  e.preventDefault();
  history.back();
}

/** Leads to the Contracts list, also from a tab of its own. */
const contractsButton = () => h('a', { class: 'button back', href: '#contracts', onclick: here.from?.hash === '#contracts' && goBack }, '← Back to Contracts');

// ---- Refresh timers ----

const POLL_MS = 10_000;
// How often to ask when nothing is due, to notice loads that start without a timer.
const IDLE_POLL_MS = 60_000;
const timers = h('div', { class: 'timers' });
let clock = null; // { page, shown, latest, ahead, prices, assets, loads, askedAt }

/** Pages whose data has a timer of its own */
const READ_FOR = { queue: 'queue', 'invention-queue': 'queue', wishlist: 'wishlist', bookmarks: 'bookmarks', jobs: 'jobs', contracts: 'contracts', contract: 'contracts', orders: 'orders', dashboard: 'dashboard', 'build-ledger': 'dashboard', margins: 'margins', signals: 'signals', planets: 'planets' };
/** The stations picked on a page that has prices for several */
const stationsOn = (page) => page === 'margins' ? [marginFilter.station] : page === 'research' ? [research.station] : page === 'signals' ? [signalStation()] : ['blueprints', 'item', 'queue', 'invention-queue', 'bpc-stock'].includes(page) ? [pickedAt.station, pickedAt.materials] : [];
/** Tells whether the server has read anything since that the page shows. */
const dataVersion = (m, page) => JSON.stringify([m.fees, stationsOn(page).map((id) => stationNamed(id, m).pricesAt), READ_FOR[page] ? m[`${READ_FOR[page]}Version`] : [m.pricesAt, [...m.characters, ...m.corporations].map((x) => [x.id, x.syncedAt])]]);

/** Turns the waiting times from the server into moments on this computer's clock, which may run ahead or behind. */
function setClock(m) {
  startedWith ??= m.pagesVersion;
  updateNotice.hidden = m.pagesVersion === startedWith;
  clock.ahead = m.now - Date.now();
  const at = (ms) => ms === null ? null : Date.now() + ms;
  clock.prices = at(m.pricesIn);
  clock.assets = [...m.characters, ...m.corporations].map((x) => ({ name: x.name, at: at(x.refreshIn) }));
  clock.loads = m.loads.map((l) => ({ kind: l.kind, at: at(l.msLeft) }));
  clock.reads = { jobs: at(m.jobsIn), contracts: at(m.contractsIn), orders: at(m.ordersIn), dashboard: at(m.walletsIn), planets: at(m.planetsIn) };
  clock.jobsReady = m.jobWaits.map(at);
  clock.extractorsStop = m.extractorWaits.map(at);
  clock.contractsEnd = m.openContracts.map(at);
  clock.queued = m.queuedJobs;
  clock.toInvent = m.queuedInventions;
  clock.wishes = m.wishes;
  bookmarked = new Set(m.bookmarks);
  drawBookmarkButton();
  clock.beaten = m.beatenMargins;
  clock.signals = m.signals ?? 0;
  clock.toShip = m.structuresToShip;
  clock.integrity = m.hubOrders;
  clock.latest = dataVersion(m, clock.page);
  clock.askedAt = Date.now();
}

function startTimers(m, page) {
  clock = { page, shown: dataVersion(m, page) };
  setClock(m);
  drawTimers();
}

const nextAssets = () => clock.assets.filter((a) => a.at !== null).sort((a, b) => a.at - b.at);

function countdown(at) {
  const seconds = Math.ceil((at - Date.now()) / 1000);
  if (seconds <= 0) return 'now…';
  const pad = (n) => String(n).padStart(2, '0');
  const hours = Math.floor(seconds / 3600), rest = `${pad(Math.floor(seconds / 60) % 60)}:${pad(seconds % 60)}`;
  return hours ? `${hours}:${rest}` : rest;
}

const assetTimes = () => h('table', {}, h('tbody', {},
  [...nextAssets(), ...clock.assets.filter((a) => a.at === null)].map((a) =>
    h('tr', {}, h('td', {}, a.name), h('td', {}, a.at === null ? 'Needs a new EVE sign-in' : a.at <= Date.now() ? 'now' : `${eveClock(a.at + clock.ahead)} EVE time`)))));

const timer = (label) => {
  const value = h('strong');
  return { el: h('span', {}, `${label} `, value), value };
};
const priceTimer = timer('Current Prices Refresh');
const assetTimer = timer('Assets refresh');
assetTimer.el.tabIndex = 0;
assetTimer.el.setAttribute('aria-describedby', 'hover-card');
// Market orders have none, because the prices of each item run out at their own moment.
const readTimers = { jobs: timer('Jobs refresh'), contracts: timer('Contracts refresh'), dashboard: timer('Wallets refresh'), planets: timer('Planets refresh') };
const eveTimer = timer('EVE time');

// ---- How complete the readings of the orders at the trade hubs are ----

const integrity = timer('All Hub History:');
integrity.el.tabIndex = 0;
integrity.el.setAttribute('aria-describedby', 'hover-card');
const LOW_INTEGRITY = 95;
const DAY_STATES = {
  today: 'So far today',
  later: 'Missed hours are filled in after 00:30 EVE time',
  live: 'Watched live',
  filled: 'Filled in afterwards',
  filling: 'Being filled in now',
  waiting: 'Waiting to be filled in',
  incomplete: 'Incomplete',
};
/** Rounds down, so that a day with a gap doesn't read as a full one. Readings are off by seconds, which don't count. */
const hoursOf = (minutes) => String(Math.floor(minutes / 6 + 0.1) / 10);

function drawIntegrity() {
  if (!clock.integrity) return;
  const { complete, of, recent, rebuilding } = clock.integrity;
  const text = `${complete}/${of} days`;
  const low = rebuilding > 0 || Math.min(complete / of * 100, recent) < LOW_INTEGRITY;
  if (integrity.value.dataset.shown === `${text} ${low}`) return;
  integrity.value.dataset.shown = `${text} ${low}`;
  integrity.value.className = low ? 'caution-text with-sign' : '';
  fill(integrity.value, low && cautionSign(), text);
}

const integrityDetails = () => [
  h('p', {}, `The app has the orders at all five trade hubs for ${clock.integrity.complete} of the past ${clock.integrity.of} days. It works out what sells there from how they change.`),
  h('p', {}, clock.integrity.hubs.map((s) => `${s.name} ${s.complete}`).join(' · ')),
  clock.integrity.rebuilding > 0 && h('p', { class: 'caution-text' }, `Rebuilding: ${plural(clock.integrity.rebuilding, 'day')} left to fill in.`),
  h('p', { class: clock.integrity.recent < LOW_INTEGRITY && 'caution-text' }, `Yesterday and today: ${clock.integrity.recent}% complete.`),
  h('table', {}, h('tbody', {}, clock.integrity.days.map((d) => h('tr', {}, h('td', {}, d.date),
    h('td', {}, `${hoursOf(d.watched)} of ${hoursOf(d.of)} hours`),
    h('td', { class: ['later', 'waiting', 'incomplete'].includes(d.state) && 'caution-text' }, DAY_STATES[d.state]))))),
];

const LOADS = {
  history: 'Loading older market history',
  jita: 'Loading price history of the trade hubs',
  assets: 'Refreshing assets',
  hubs: 'Loading sales history for the other trade hubs',
  prices: 'Refreshing Jita prices',
  sales: 'Filling in past sales at the trade hubs',
};
/** Shown in a tab that was open while the server was updated. Its old code may not understand the new server's answers. */
const updateNotice = h('div', { class: 'warning update', hidden: true, role: 'status' }, h('strong', {}, 'The app was updated'), 'This tab still runs the old version, so some things may not work.',
  h('button', { type: 'button', onclick: () => location.reload() }, 'Reload'));
let startedWith = null; // the version of the pages this tab runs

const loadTimes = h('ul');
const loadWarning = h('div', { class: 'warning', hidden: true },
  h('strong', { role: 'status' }), loadTimes);

/** Rounded, so the text doesn't change every second. The moment it ends helps with waits worth walking away from. */
function timeLeft(at) {
  if (at === null) return 'no estimate yet';
  const minutes = Math.ceil((at - Date.now()) / 60_000);
  if (minutes <= 0) return 'almost done';
  if (minutes === 1) return 'less than a minute left';
  const hours = Math.floor(minutes / 60);
  if (hours >= 24) return `about ${hours} hours left, done around ${time(at + clock.ahead)}`;
  const span = hours ? `${hours} h ${minutes % 60} min` : `${minutes} minutes`;
  return `about ${span} left, done around ${eveClock(at + clock.ahead)} EVE time`;
}

function drawWarning() {
  const lines = clock.loads.map((l) => `${LOADS[l.kind]}: ${timeLeft(l.at)}`);
  if (lines.join() === loadWarning.dataset.shown) return;
  loadWarning.dataset.shown = lines.join();
  loadWarning.hidden = !lines.length;
  // Changing this is what makes screen readers speak, so it stays the same while a load runs.
  // Loading history doesn't slow the pages, but longer time frames need it.
  const title = !lines.length ? '' : clock.loads.some((l) => !['history', 'jita', 'hubs', 'sales'].includes(l.kind))
    ? 'The app may be slow while data loads' : clock.loads.some((l) => l.kind === 'history')
      ? 'Longer time frames may be missing for now' : clock.loads.some((l) => l.kind === 'hubs')
        ? 'The Margin Finder may lack items outside Jita for now' : clock.loads.some((l) => l.kind === 'jita')
          ? 'Past prices at the trade hubs may be missing for now' : 'Sales estimates at the trade hubs may be incomplete for now';
  if (loadWarning.firstChild.textContent !== title) loadWarning.firstChild.textContent = title;
  fill(loadTimes, lines.map((line) => h('li', {}, line)));
}

function drawBubble(bubble, count, meaning) {
  if (bubble.dataset.count === String(count)) return;
  bubble.dataset.count = count;
  bubble.hidden = !count;
  bubble.title = `${whole.format(count)} ${meaning}`; // a folded part of the menu can show several counts
  fill(bubble, count > 0 && [whole.format(count), h('span', { class: 'unseen' }, ` ${meaning}`)]);
}

/** How many characters have an extractor that stopped, in yellow. Without any, how long until the first one stops, rounded down: "2d", "5h" or "40m". */
function drawExtractorBubble(stops, now) {
  const bubble = bubbles.planets, idle = stops.filter((t) => t <= now).length;
  bubble.classList.toggle('alert', idle > 0);
  if (idle || !stops.length) return drawBubble(bubble, idle, idle === 1 ? 'character has an extractor that stopped' : 'characters have an extractor that stopped');
  const left = Math.min(...stops) - now;
  const [n, unit] = [[86_400_000, 'd'], [3600_000, 'h'], [60_000, 'm']].map(([ms, u]) => [Math.floor(left / ms), u]).find(([count]) => count) ?? [1, 'm'];
  const meaning = `First extractor stops in ${jobTimeLeft(left)}`;
  if (bubble.title === meaning) return;
  bubble.dataset.count = `${n}${unit}`;
  bubble.hidden = false;
  bubble.title = meaning;
  fill(bubble, h('span', { 'aria-hidden': 'true' }, `${n}${unit}`), h('span', { class: 'unseen' }, ` ${meaning}`));
}

/** Counted from when each job, contract or extractor ends, so they are right between two reads from EVE too. */
function drawBubbles() {
  const now = Date.now();
  drawBubble(bubbles.queue, clock.queued, 'to build');
  drawBubble(bubbles['invention-queue'], clock.toInvent, 'to invent');
  drawBubble(bubbles.wishlist, clock.wishes, 'to buy');
  drawBubble(bubbles.jobs, clock.jobsReady.filter((t) => t <= now).length, 'ready to deliver');
  drawBubble(bubbles.contracts, clock.contractsEnd.filter((t) => t > now).length, 'open');
  drawBubble(bubbles.orders, clock.beaten.filter((margin) => !lowMargin({ margin })).length, 'undercut or outbid, without those with a caution or stop sign');
  drawBubble(bubbles.signals, clock.signals, 'near their yearly low or high');
  drawBubble(bubbles.shipping, clock.toShip, clock.toShip === 1 ? 'structure with items' : 'structures with items');
  drawExtractorBubble(clock.extractorsStop, now);
}

/** When what this page shows is read next, if it has its own timer. */
const pageRead = () => clock.reads[READ_FOR[clock.page]] ?? null;

function drawTimers() {
  drawWarning();
  drawBubbles();
  drawIntegrity();
  const [next] = nextAssets();
  eveTimer.value.textContent = eveClock(Date.now() + clock.ahead);
  if (next) assetTimer.value.textContent = countdown(next.at);
  if (clock.prices !== null) priceTimer.value.textContent = countdown(clock.prices);
  const readAt = pageRead();
  const readTimer = readTimers[READ_FOR[clock.page]];
  if (readAt !== null && readTimer) readTimer.value.textContent = countdown(readAt);
  const parts = visible([
    readAt !== null && readTimer?.el,
    next && assetTimer.el,
    clock.prices !== null && priceTimer.el,
    clock.integrity && integrity.el,
    eveTimer.el,
  ]);
  // Only touches the page when a part comes or goes, so focus and the hover card stay put.
  if (parts.length !== timers.children.length || parts.some((p, i) => p !== timers.children[i])) fill(timers, parts);
}

setInterval(async () => {
  if (!me || !clock) return;
  drawTimers();
  tickPage?.();
  const due = clock.loads.some((l) => l.at === null) ||
    [clock.prices, pageRead(), nextAssets()[0]?.at, ...clock.loads.map((l) => l.at)].some((at) => at !== null && at !== undefined && at <= Date.now());
  if (document.hidden || Date.now() - clock.askedAt < (due ? POLL_MS : IDLE_POLL_MS)) return;
  clock.askedAt = Date.now();
  const asked = clock;
  try {
    const latest = await api('/me');
    if (clock !== asked) return; // another page was opened meanwhile
    setClock(latest);
    drawTimers();
    if (clock.latest !== clock.shown) update(latest);
  } catch { /* The server may be restarting. The next round asks again. */ }
}, 1000);

// ---- Tables ----

const ownerOptions = () => [
  ['all', 'Everything I can see'],
  ...me.characters.map((c) => [`char:${c.id}`, c.name]),
  ...me.corporations.map((c) => [`corp:${c.id}`, `${c.name} (corporation)`]),
];

/** What a corporation calls one of its seven hangars, or its number while the name isn't known or it has none. owner: like corp:98000001 */
const hangarName = (owner, n) => me.corporations.find((c) => `corp:${c.id}` === owner)?.hangarNames?.[n] ?? `Corporation hangar ${n}`;
/** The names one hangar has in every corporation someone sees, or null when none is known. */
const namesOfHangar = (n) => [...new Set(me.corporations.map((c) => c.hangarNames?.[n]).filter(Boolean))].join(' / ') || null;

const select = (label, options, value, onchange) => {
  const el = h('select', { 'aria-label': label, onchange: () => onchange(el.value) },
    options.map(([v, text]) => h('option', { value: v }, text)));
  el.value = value;
  return el;
};

/** Fills a datalist with the systems whose name starts with what someone types. */
const suggestSystems = (list) => async (e) => {
  if (e.target.value.length < 2) return;
  const names = await api(`/systems?q=${encodeURIComponent(e.target.value)}`).catch(() => []);
  fill(list, ...names.map((n) => h('option', { value: n })));
};

// ---- The character someone trades with, and opening the market window in its game ----

const notice = h('div', { class: 'toast', role: 'status', popover: 'manual' });
document.body.append(notice);
let noticeTimer;
/** Says something at the bottom of the window, so it is seen from anywhere on a long page. */
function notify(...content) {
  clearTimeout(noticeTimer);
  fill(notice, content);
  notice.showPopover();
  noticeTimer = setTimeout(() => notice.hidePopover(), 10_000);
}
window.addEventListener('hashchange', () => notice.hidePopover());

/** The character someone trades with: its fees count, and the market window opens in its game. Until they pick one it is their default, or one the server picks. */
const trader = () => ((localStorage.getItem(TRADER_INSTEAD) || 'none') === me.fees.defaultCharacter && me.characters.find((c) => String(c.id) === localStorage.getItem(TRADER)))
  || me.characters.find((c) => String(c.id) === me.fees.defaultCharacter)
  || me.characters.find((c) => c.id === me.fees.characterId) || me.characters[0];

/** Lets someone with several characters choose. Profits on the open page may be different for another one, so it is loaded again. */
const traderSelect = () => me.characters.length > 1 && select('Character you trade with', me.characters.map((c) => [String(c.id), `Trading as: ${c.name}`]),
  String(trader().id), (v) => { localStorage.setItem(TRADER, v); localStorage.setItem(TRADER_INSTEAD, me.fees.defaultCharacter); show(); });

const feeText = (n) => `${Number(n.toFixed(3))}%`;
const loginLink = (c, text = 'Sign in again') => h('a', { href: `/auth/login${c.corpLogin ? '?corp=1' : ''}` }, text);

/** A station the app has prices for, by its id as a page keeps it */
const stationNamed = (id, m = me) => m.stations.find((s) => String(s.id) === id);

/** Lets someone pick one of those stations, and loads the page again. */
const stationSelect = (label, value, onchange) => h('label', { class: 'station' }, label,
  select(label, me.stations.map((s) => [String(s.id), s.name]), value, (v) => { onchange(v); show(); }));

const JITA_STATION = '60003760';
/**
 * Where someone sells what they build and gets the materials, on every page about building. It starts with the defaults from
 * their settings. The browser remembers what they pick instead, also for other tabs, until those defaults change.
 * An open tab keeps its own, so its numbers don't change behind someone's back.
 */
const PICKED_STATIONS = 'picked-stations';
const pickedAt = { station: JITA_STATION, materials: JITA_STATION, instead: null }; // instead: the defaults it was picked over
const defaultsKey = () => `${me.defaultStations.station}/${me.defaultStations.materials}`;
const atDefaults = () => `${pickedAt.station}/${pickedAt.materials}` === defaultsKey();
const checkPlaces = () => {
  if (pickedAt.instead === defaultsKey()) return;
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem(PICKED_STATIONS)); } catch { /* not something this app wrote */ }
  if (saved?.instead === defaultsKey() && stationNamed(saved.station) && stationNamed(saved.materials)) return Object.assign(pickedAt, saved);
  localStorage.removeItem(PICKED_STATIONS);
  Object.assign(pickedAt, me.defaultStations, { instead: defaultsKey() });
};
const pickPlaces = (picked) => {
  Object.assign(pickedAt, picked);
  if (atDefaults()) localStorage.removeItem(PICKED_STATIONS); else localStorage.setItem(PICKED_STATIONS, JSON.stringify(pickedAt));
};
const placesAsked = () => `station=${pickedAt.station}&materials=${pickedAt.materials}`;
/** Materials come along until someone picks another place for those. */
const sellAt = (v) => pickPlaces({ station: v, ...(pickedAt.materials === pickedAt.station && { materials: v }) });
const placeSelects = () => h('div', { class: 'stations' },
  stationSelect('Sell at', pickedAt.station, sellAt),
  stationSelect('Materials from', pickedAt.materials, (v) => pickPlaces({ materials: v })),
  !atDefaults() && h('button', { type: 'button', class: 'small', title: 'The stations from your settings', onclick: () => { pickPlaces(me.defaultStations); show(); } }, 'Use my defaults'));
/** Those two stations, what to call the first in a price, and which one has no prices yet */
function pickedPlaces() {
  const station = stationNamed(pickedAt.station), from = stationNamed(pickedAt.materials);
  return { station, from, place: pickedAt.station === JITA_STATION ? 'Jita' : station.short, unread: [station, from].find((s) => !s.pricesAt) };
}
const materialsNote = ({ materialFee }, from) => `Materials count at the prices in ${from.short}${pickedAt.materials === JITA_STATION ? '' : materialFee === null ? ', or in Jita for what isn’t for sale there or runs out' : ', or in Jita when nobody trades them there'}${materialFee === null ? ', for the full amount: the cheapest sell orders first, until there are enough' : ''}${
  materialFee === null ? '' : `, with a ${feeText(materialFee)} broker fee for your own buy orders`}.`;
const pricesFrom = ({ station, from }) => [...new Set([station, from])].map((s) => `Prices in ${s.short} from ${time(s.pricesAt)}`).join('. ');
/** For pages that have something to show before the prices of a station are in */
const unreadNote = ({ station, from, unread }) => unread && h('p', { class: 'caution', role: 'status' }, `Prices in ${unread.short} are still loading. Until then this page counts with ${[!from.pricesAt && 'Jita prices for materials', !station.pricesAt && 'EVE-wide averages for sales'].filter(Boolean).join(' and ')}. It updates by itself.`);

/** Whose fees the profits on this page count with, and what is still missing to get them right. standingsKnown: with those at that station */
function feesFrom(station = 'Jita 4-4', standingsKnown = trader().fees.known && trader().fees.faction !== null) {
  const c = trader();
  const change = h('a', { href: '#settings' }, 'Change fees');
  if (!me.fees.fromCharacter) return ['These are the fees from your settings. ', change];
  if (!c.fees.known) return [`These are the fees from your settings, because the app doesn’t know the skills of ${c.name} yet. `, c.fees.needsLogin && !me.demo ? loginLink(c) : change];
  return [`These are the fees of ${c.name} in ${station}, by skills${standingsKnown ? ' and standings' : ' only'}. `,
    !standingsKnown && c.fees.needsLogin && !me.demo ? [loginLink(c), ' to count standings too.'] : change];
}
const feesNote = ({ salesTax, brokerFee } = me.fees, ...at) => h('p', { class: 'quiet small' }, `Profits count with ${feeText(salesTax)} sales tax and, for your own orders, a ${feeText(brokerFee)} broker fee. `, feesFrom(...at));

/**
 * say: shows how it went, at the bottom of the window unless the button has a better place for it
 * orderId: the order that someone may change there. Returns whether EVE was asked to open it.
 */
async function openMarket(button, typeId, name, say = notify, orderId) {
  const character = trader();
  if (!character.opensWindows) {
    return say(`${character.name} has to sign in once more before the app can open windows in the game. `, loginLink(character));
  }
  button.disabled = true;
  try {
    await api(`/items/${typeId}/open-market`, { method: 'POST', body: JSON.stringify({ characterId: character.id, orderId }) });
    say(`Asked EVE to open ${name} for ${character.name}. If nothing shows, check that ${character.name} is logged in to the game.`);
    return true;
  } catch (err) {
    if (me) say(err.message);
  } finally { button.disabled = false; }
}

const salesPopup = h('div', { class: 'popup', role: 'dialog', 'aria-labelledby': 'popup-title', popover: 'auto' });
document.body.append(salesPopup);
window.addEventListener('hashchange', () => salesPopup.hidePopover());

/** Shows something about an item in the middle of the window while EVE opens its market window. It stays until it is closed, because people switch to the game meanwhile. Returns a way to add how opening the market went. */
function openPopup(name, ...content) {
  const outcome = h('p', { class: 'small quiet', role: 'status' }, 'Asking EVE to open the market window…');
  fill(salesPopup, h('h2', { id: 'popup-title' }, name), content, outcome, h('button', { type: 'button', autofocus: true, onclick: () => salesPopup.hidePopover() }, 'Close'));
  salesPopup.showPopover();
  return (...text) => fill(outcome, text);
}

/** About how long something takes, from days: "5.5 hours" or "3.2 days" */
const takes = (days) => days > 365 ? 'over a year' : days >= 10 ? `${whole.format(days)} days` : days >= 1 ? `${Math.round(days * 10) / 10} day${days < 1.05 ? '' : 's'}`
  : days * 24 >= 10 ? `${Math.round(days * 24)} hours` : days * 24 >= 1 ? `${Math.round(days * 240) / 10} hours` : 'under 1 hour';

/**
 * About how long it takes to buy a full day's sales of an item with a buy order, and then sell them with a sell order
 * rates: { toBuy, fromSell }, units a day at the station, and days, over how many. orders: from /top-orders, or null while those aren't known
 */
function timeToTrade({ toBuy, fromSell, days }, orders, station) {
  if (toBuy === null) return h('p', { class: 'quiet small' }, `The app can’t estimate how long buying and selling takes yet, because it has no sales estimates for ${station.short} over this period.`);
  const units = toBuy + fromSell;
  const ahead = orders && { buy: orders.highestBuy?.units ?? 0, sell: orders.lowestSell?.units ?? 0 };
  const time = (rate, first) => rate > 0 && first !== undefined ? (first + units) / rate : null;
  const steps = [['Buy', time(toBuy, 0), time(toBuy, ahead?.buy)], ['Sell', time(fromSell, 0), time(fromSell, ahead?.sell)]];
  const total = (i) => steps.some((s) => s[i] === null) ? null : steps[0][i] + steps[1][i];
  return [h('p', {}, 'Time to buy and sell a day’s sales: ', h('strong', {}, `${perDay(units)} units`)),
    h('table', { class: 'figures' }, h('thead', {}, h('tr', {}, h('td', {}), h('th', { scope: 'col' }, 'You have the best price'), h('th', { scope: 'col' }, 'You match the best price'))),
      h('tbody', {}, [...steps, ['Both', total(1), total(2)]].map(([label, ...times]) => h('tr', {}, h('th', { scope: 'row' }, label), times.map((t) => h('td', {}, t === null ? '–' : takes(t))))))),
    h('p', { class: 'quiet small' }, `With ${perDay(toBuy)} sold to buy orders and ${perDay(fromSell)} from sell orders a day, the average over ${plural(days, 'day')}. `,
      ahead && `If you match the best price, ${whole.format(ahead.buy)} to buy and ${whole.format(ahead.sell)} to sell go before yours right now. `, 'It takes longer when others beat your price.')];
}

/** Shows what sold at a station on the latest day the app knows, how big the orders there are right now, and how long a trade takes. rates: as for timeToTrade() */
function showTrade(typeId, name, station, rates) {
  const line = (label, value, note) => h('tr', {}, h('th', { scope: 'row' }, label, h('small', {}, note)), h('td', {}, value));
  const part = (labels, path, draw) => {
    const body = h('tbody', { 'aria-live': 'polite' }, labels.map((label) => line(label, '…', 'Loading')));
    api(`/items/${typeId}/${path}?station=${station.id}`).then((data) => fill(body, draw(data)))
      .catch((err) => { if (me) fill(body, labels.map((label) => line(label, '–')), h('tr', {}, h('td', { colSpan: 2, class: 'failed' }, err.message))); });
    return body;
  };
  const soldLabels = ['Sold from sell orders', 'Sold to buy orders'], sizeLabels = ['Avg buy order quantity', 'Avg sell order quantity'];
  const sold = part(soldLabels, 'latest-sales', ({ sales }) => [sales?.bySell, sales?.byBuy].map((range, i) =>
    line(soldLabels[i], salesRange(range), sales ? `All of ${sales.day}, estimate` : 'No estimate for this station yet')));
  const size = (kind, label, { average, orders }) => {
    const largest = orders.filter((o) => !o.counted).length;
    return line(label, perDay(average), !orders.length ? `No ${kind} orders right now` : orders.length === 1 ? `The only ${kind} order near the best price`
      : `Best ${orders.length} orders${largest ? `, without the ${largest === 1 ? 'largest' : `${largest} largest`}` : ''}`);
  };
  const time = h('div', { class: 'trade-time' }, timeToTrade(rates, null, station));
  const sizes = part(sizeLabels, 'top-orders', ({ sell, ...buy }) => {
    fill(time, timeToTrade(rates, buy, station));
    return [size('buy', sizeLabels[0], buy), size('sell', sizeLabels[1], sell)];
  });
  return openPopup(name, h('p', { class: 'quiet' }, `At ${station.short}`), h('table', { class: 'figures' }, sold, sizes), time);
}

/**
 * Shows how many of an item are sold a day, its lowest sell price right now and how big the best buy orders are, in the middle of the window.
 * station: where to look at the orders. listed: the lowest sell price on the page, which can be older. Returns a way to add how opening the market went.
 */
function showSales(typeId, name, sold, span, station, listed) {
  const listedAt = station.pricesAt;
  const orders = h('div', { role: 'status' }, h('p', { class: 'quiet' }, 'Reading the orders in the market…'));
  api(`/items/${typeId}/top-orders?station=${station.id}`).then(({ average, orders: top, lowestSell }) => {
    const selling = !lowestSell ? h('p', { class: 'quiet' }, `Nobody sells this in ${station.short} right now.`) : [
      h('p', { class: 'figure' }, isk(lowestSell.price), h('small', {}, ' lowest sell price')),
      h('p', { class: 'quiet' }, `${whole.format(lowestSell.units)} for sale at that price in ${station.short}, just read from EVE`,
        lowestSell.price !== listed && h('small', {}, `The list shows ${isk(listed)}, from ${eveClock(listedAt)} EVE time`))];
    if (!top.length) return fill(orders, selling, h('p', { class: 'quiet' }, `No buy orders reach ${station.short} right now.`));
    const largest = top.filter((o) => !o.counted).length;
    fill(orders, selling, h('p', { class: 'figure' }, perDay(average), h('small', {}, ' units per buy order')),
      h('p', { class: 'quiet' }, top.length === 1 ? `The only buy order near the best price that reaches ${station.short}` : [`Average of the top ${top.length} buy orders that reach ${station.short}`,
        largest > 0 && `, without the ${largest === 1 ? 'largest' : `${largest} largest`}`,
        h('small', {}, 'Best price first: ', top.map((o, i) => [i > 0 && ' · ', o.counted ? whole.format(o.units) : h('s', {}, whole.format(o.units))]))]));
  }).catch((err) => { if (me) fill(orders, h('p', { class: 'quiet' }, `Couldn’t read the orders. ${err.message}`)); });
  return openPopup(name, h('p', { class: 'figure' }, sold, h('small', {}, ' sold per day')), h('p', { class: 'quiet' }, span), orders);
}

const marketButton = (typeId, name, label, props) => h('button', { type: 'button', title: 'Opens the market window for this item in your running game',
  onclick: (e) => openMarket(e.currentTarget, typeId, name), ...props }, label);

/** A sortable, filterable table. columns: { key, label, cell(row), value(row) }, without value when it can't be sorted. rising: starts with the lowest value.
 * under(row): a table row to show right below that one, if any. drawn(box): called each time the table was drawn, also after someone sorts it */
function table(columns, rows, sort, emptyText, under = () => null, drawn = () => {}) {
  sort.limit ??= PAGE_SIZE; // kept with the sort order, so coming back to a long table finds the same rows
  let current = rows;
  const box = h('div', { class: 'scroll' });
  const value = (row) => columns.find((c) => c.key === sort.key).value(row);
  const draw = () => {
    const sorted = [...current].sort((a, b) => {
      const x = value(a), y = value(b);
      // Unknown values go last whichever way the table is sorted.
      if (x === null || x === undefined) return (y === null || y === undefined) ? a.name.localeCompare(b.name) : 1;
      if (y === null || y === undefined) return -1;
      const order = typeof x === 'string' ? x.localeCompare(y) : x - y;
      return sort.down ? -order : order;
    });
    if (!sorted.length) return fill(box, h('div', { class: 'empty' }, emptyText));
    fill(box, h('table', {},
      h('thead', {}, h('tr', {}, columns.map((c) => {
        const active = c.key === sort.key;
        return h('th', { scope: 'col', class: c.text && 'text', 'aria-sort': active && (sort.down ? 'descending' : 'ascending') },
          !c.value ? h('span', { title: c.help }, c.label) : h('button', { title: c.help, onclick: () => {
            sort.down = active ? !sort.down : c.key !== 'name' && !c.rising;
            sort.key = c.key;
            draw();
          } }, c.label, active ? (sort.down ? ' ↓' : ' ↑') : ''));
      }))),
      h('tbody', {}, sorted.slice(0, sort.limit).map((row) => [h('tr', {}, columns.map((c) => h('td', { class: c.text && 'text' }, c.cell(row)))), under(row)]))),
    sorted.length > sort.limit && h('div', { class: 'more' },
      h('button', { onclick: () => { sort.limit += PAGE_SIZE; draw(); } }, `Show more (${sorted.length - sort.limit} left)`)));
    drawn(box);
  };
  draw();
  return { box, filter(rowsNow) { current = rowsNow; sort.limit = PAGE_SIZE; draw(); } };
}

/** What a right-click on a part of a page can add to the Wish List, the first of which it can bookmark too: element -> [{ typeId, name }] */
const wishing = new WeakMap();
/** Lets people right-click an element, or anywhere in its table row, to add these to the Wish List. Leaves out what isn't there. */
function wishable(el, ...things) {
  const known = things.filter((t) => t?.typeId);
  if (known.length) { wishing.set(el, known); el.dataset.wish = ''; }
  return el;
}

/** An item in a table, with a link to its page. whose: whose assets count there */
const itemCell = (row, note, { whose = owner, print } = {}) => wishable(h('div', { class: 'item' }, icon(row.typeId),
  h('div', {}, h('a', { href: `#item/${row.typeId}${whose === 'all' ? '' : `/${whose}`}` }, row.name),
    note && h('small', {}, note))), row, print && { typeId: print, name: 'its blueprint' });

/** A price, marked when it is only the EVE-wide average. */
const priceCell = (row, place = 'Jita') => row.estimate
  ? h('span', { title: `Nobody is selling this in ${place}. This is the average price across EVE.` }, `~${isk(row.jita)}`)
  : isk(row.jita ?? row.sell);
const worth = (row) => {
  const each = row.usualPrice ?? row.sell ?? (row.estimate ? row.jita : null);
  return each === null ? null : each * row.quantity;
};

/** Why a build cost is missing or incomplete. */
const costCell = (row) => {
  if (!row.kind) return h('span', { class: 'quiet' }, 'Can’t be built');
  if (row.buildCost === null) return h('span', { class: 'quiet', title: 'A material has no Jita price right now' }, 'No material price');
  return row.blueprintUnknown
    ? h('span', { title: 'Doesn’t include the blueprint copy, because no public contract sells one right now' }, `${isk(row.buildCost)} + copy`)
    : row.blueprintSource === 'contract'
      ? h('span', { title: 'Includes a blueprint copy, at the cheapest price in public contracts' }, isk(row.buildCost))
      : isk(row.buildCost);
};
/** The build cost, and below it how many materials aren't all for sale at the station they come from. */
const costCellAt = (row, from) => {
  const cost = costCell(row);
  if (row.buildCost === null || !(row.borrowed.length || row.short.length)) return cost;
  return h('div', {}, cost,
    row.borrowed.length > 0 && h('small', { title: `Not enough for sale in ${from.short}, so what is missing there counts at Jita prices: ${row.borrowed.join(', ')}` }, `${row.borrowed.length} at Jita price`),
    row.short.length > 0 && h('small', { class: 'caution-text', title: `Too few are for sale, so the rest counts at the highest price: ${row.short.join(', ')}` }, `${row.short.length} short on the market`));
};
/** What to know about the price of something to buy. units: how many of it are bought */
const supplyNote = ({ atJita, short }, units) => [atJita > 0 && (atJita < Math.floor(units) ? `${whole.format(Math.ceil(atJita))} at Jita prices` : AT_JITA),
  short > 0 && `Only ${whole.format(Math.max(0, units - short))} for sale, the rest counts at the highest price`].filter(Boolean).join(' · ');
/** Only says Build when the blueprint can be had and is paid for in the build cost. */
const verdict = (row) => {
  if (row.difference === null || row.difference === undefined) return null;
  if (row.difference <= 0) return 'Buy'; // dearer even before paying for a blueprint
  if (!row.blueprintUnknown) return 'Build';
  return row.blueprintSource === 'unknown' ? 'Copy' : null;
};
const verdictCell = (row) => {
  const v = verdict(row);
  if (!v) return h('span', { class: 'quiet' }, '–');
  if (v === 'Copy') {
    return h('div', { class: 'quiet', title: 'You don’t own this blueprint, and neither the market nor a public contract sells it right now. If you find a copy, building is only cheaper when the copy costs less than this for each item it makes.' },
      'Needs a blueprint', h('small', {}, `under ${isk(row.difference)} each`));
  }
  return h('div', { title: v === 'Build' && row.blueprintSource === 'market' && 'You’d have to buy the blueprint original first. Its price isn’t included.' },
    h('span', { class: `verdict ${v.toLowerCase()}` }, v), h('small', {}, `${saving(row).toFixed(1)}% less`));
};

const assumptions = (f, lead = 'Building in', prices = `Jita prices from ${time(me.pricesAt)}`) => h('p', { class: 'quiet small' },
  `${me.setup ? `Industry setup “${me.setup}”: ` : ''}${me.setup && lead === 'Building in' ? 'building in' : lead} ${f.manufacturing.system} (cost index ${(f.manufacturing.index * 100).toFixed(2)}%), reactions in ${f.reaction.system} (${(f.reaction.index * 100).toFixed(2)}%). ${prices}. `,
  h('a', { href: '#settings' }, 'Change settings'));

/** How much more or less everything in a row is worth than it was at the start of the period. */
const gained = (row) => {
  const now = worth(row);
  return now === null || row.changePct === null ? null : now - now / (1 + row.changePct / 100);
};
/** How much less the cheaper way costs, as a share of the dearer one. */
const saving = (row) => Math.abs(row.difference) / Math.max(row.jita, row.buildCost) * 100;

/** Shows a list next to an element while it is pointed at or focused. Used where a title would be too slow and plain. */
const hoverCard = h('div', { class: 'hover-card', id: 'hover-card', role: 'tooltip', popover: 'manual' });
document.body.append(hoverCard);
let cardFor = null; // the element it belongs to
let cardTimer = null; // runs while a card with a button waits for the pointer to get to it
const CARD_PATIENCE_MS = 300;
function hideCard() {
  clearTimeout(cardTimer);
  cardTimer = null;
  hoverCard.hidePopover();
}
/** Closes a card with a button in it unless the pointer gets there in time, or the keyboard is there. */
function leaveCard() {
  clearTimeout(cardTimer);
  cardTimer = setTimeout(() => { if (!hoverCard.querySelector(':focus-visible')) hideCard(); }, CARD_PATIENCE_MS);
}
function stayOnCard() {
  clearTimeout(cardTimer);
  cardTimer = null;
}
hoverCard.addEventListener('mouseenter', stayOnCard);
hoverCard.addEventListener('mouseleave', leaveCard);
hoverCard.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' && e.key !== 'Tab') return;
  // From the element, Tab goes on to what is next to it.
  cardFor.focus({ preventScroll: true });
  if (e.key === 'Escape') hideCard();
});
// Leaving the page or scrolling would strand the card. Moving the pointer brings it back.
for (const event of ['scroll', 'hashchange', 'resize']) window.addEventListener(event, hideCard, true);
/** buttons: what to call a card that has buttons. It stays open while the pointer is on it, and a click or Enter on the element goes to its first button. */
function withCard(el, content, { buttons = null } = {}) {
  const open = () => {
    if (hoverCard.matches(':popover-open')) {
      if (cardFor === el) return stayOnCard();
      if (!cardTimer) return;
      hideCard();
    }
    cardFor = el;
    hoverCard.classList.toggle('with-buttons', Boolean(buttons));
    hoverCard.role = buttons ? 'dialog' : 'tooltip';
    hoverCard.ariaLabel = buttons;
    fill(hoverCard, content());
    hoverCard.showPopover();
    const at = el.getBoundingClientRect(), card = hoverCard.getBoundingClientRect();
    const below = at.bottom + 6;
    hoverCard.style.left = `${Math.max(8, Math.min(at.left, innerWidth - card.width - 8))}px`;
    hoverCard.style.top = `${Math.max(8, below + card.height > innerHeight ? at.top - card.height - 6 : below)}px`;
  };
  for (const event of ['mousemove', 'focusin']) el.addEventListener(event, open);
  if (!buttons) {
    for (const event of ['mouseleave', 'focusout']) el.addEventListener(event, hideCard);
    return el;
  }
  el.addEventListener('mouseleave', leaveCard);
  el.addEventListener('focusout', (e) => { if (!hoverCard.contains(e.relatedTarget)) leaveCard(); });
  const enter = () => { open(); hoverCard.querySelector('button')?.focus({ preventScroll: true }); };
  el.addEventListener('click', enter);
  el.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') return hideCard();
    if (e.key !== 'Enter' && e.key !== ' ') return;
    e.preventDefault();
    enter();
  });
  return el;
}

withCard(assetTimer.el, assetTimes);
withCard(integrity.el, integrityDetails);

let assetFilter = { text: '', verdict: '', location: '', period: '7' };
const assetSort = { key: 'worth', down: true };

const WORTH_PARTS = { wallet: 'liquid ISK', orders: 'market orders', assets: 'assets' };
const DASHBOARD_CARDS = [
  { key: 'worth', title: 'Total net worth', wide: true, note: (d) => `Liquid ISK, market orders and assets added up${d.missing.length ? `. Not read yet, so left out: ${d.missing.map((k) => WORTH_PARTS[k]).join(' and ')}` : ''}` },
  { key: 'assets', title: 'Total asset value', note: () => 'At Jita sell prices, without blueprints' },
  { key: 'orders', title: 'Total market order value', note: (d) => `Selling ${isk(d.selling)}, buying ${isk(d.buying)}` },
  { key: 'wallet', title: 'Liquid ISK', note: () => dashboardView.whose === 'corporation' ? 'In all corporation wallets' : dashboardView.whose === 'personal' ? 'In your characters’ wallets' : 'In corporation and character wallets' },
];
const WHOSE = { corporation: 'Corporation', personal: 'Personal', all: 'Both together' };
const dashboardView = { whose: null, days: 7 };
const GRAPH_SPANS = [[3, '3 days'], [7, 'Week'], [30, 'Month'], [90, '3 months'], [180, '6 months'], [365, '1 year']];
const shortTime = (ms) => `${new Date(ms).toLocaleDateString('en', { timeZone: 'UTC', month: 'short', day: 'numeric' })}, ${eveClock(ms)}`;

function changeLine({ days, isk: change, pct, from }) {
  const label = days === 1 ? 'Past day' : 'Past week';
  return h('div', {}, h('dt', {}, label), h('dd', {}, change === null
    ? h('span', { class: 'quiet' }, from ? `Known from ${shortTime(from)}` : 'Nothing on record from then')
    : [h('strong', { class: Math.abs(change) < 0.005 ? '' : change < 0 ? 'bad' : 'good' }, signed(change)), pct !== null && h('span', { class: 'quiet' }, ` ${percent(pct)}`)]));
}

function dashboardCard({ title, note, wide }, d) {
  const look = `panel card${wide ? ' wide' : ''}`;
  if (!d) return h('section', { class: look }, h('h2', {}, title), h('p', { class: 'quiet' }, 'Nothing to show yet.'));
  const { points, start } = d;
  const now = points.at(-1).at, hours = (now - start) / 3600_000;
  const owners = new Map(ownerOptions());
  return h('section', { class: look }, h('h2', {}, title),
    h('div', { class: 'figure' }, isk(d.value), h('small', {}, ' ISK')),
    h('p', { class: 'quiet small' }, note(d)),
    h('dl', { class: 'changes' }, d.changes.map(changeLine)),
    hours >= 1 ? [valueChart(points, { start: points[0].at, now, format: isk, label: title }),
      h('details', { open: unfolded.has(`numbers/${title}`), ontoggle: (e) => unfolded[e.target.open ? 'add' : 'delete'](`numbers/${title}`) }, h('summary', { class: 'quiet small' }, 'Show the numbers'), h('div', { class: 'scroll tall' }, h('table', {},
        h('thead', {}, h('tr', {}, h('th', {}, 'EVE time'), h('th', {}, 'ISK'))),
        h('tbody', {}, points.toReversed().map((p) => h('tr', {}, h('td', {}, shortTime(p.at)), h('td', {}, isk(p.value)))))))) ]
      : h('p', { class: 'quiet small' }, 'The graph starts in about an hour, when the app has noted this total twice. After that it gets a point a day.'),
    hours >= 1 && hours < dashboardView.days * 24 - 3 && h('p', { class: 'quiet small' }, `On record since ${shortTime(start)}.`),
    d.joined.map((j) => h('p', { class: 'quiet small' }, `${owners.get(j.owner)?.replace(' (corporation)', '') ?? 'One of them'} is known since ${shortTime(j.at)}, and counts with that first total before then.`)));
}

const marginsAsked = new Map(); // item -> when its margin was last asked for
let marginsNow = { for: null, rows: new Map() }; // of the sold items, kept to show until newer ones are read. for: the station and fees they count with
let marginCells = []; // [typeId, td] for each margin on the page
const MARGINS_AT_ONCE = 20; // the most the server reads for one request
const MARGIN_MS = 5 * 60_000; // EVE gives the same answer for that long
const MARGIN_RETRY_MS = 60_000;
const marginStation = () => stationNamed(me.defaultStations.station);
const marginDue = (typeId) => (marginsAsked.get(typeId) ?? 0) < Date.now() - MARGIN_MS;

function marginNowCell(typeId) {
  const r = marginsNow.rows.get(typeId), station = marginStation();
  if (!r) return h('span', { class: 'quiet' }, '…');
  if (r.failed) return h('span', { class: 'quiet', title: 'The app couldn’t read the orders. It tries again when the page is opened later.' }, '–');
  if (r.margin === null) return h('span', { class: 'quiet', title: `Without both a buy and a sell order in ${station.short} there is no margin.` }, '–');
  return [marginWithPrices(r, r.margin < 0 ? 'bad' : r.margin > 0 ? 'good' : ''), !r.live && h('small', {}, `from ${eveClock(station.pricesAt)}`)];
}

/** Reads the orders for up to 20 items, and fills in their margins wherever the page shows them. */
async function readMargins(typeIds) {
  const about = marginsNow;
  for (const id of typeIds) marginsAsked.set(id, Date.now());
  try {
    const { rows } = await api(`/margins/now?station=${marginStation().id}&types=${typeIds}`);
    for (const row of rows) about.rows.set(row.typeId, row);
  } catch {
    if (about === marginsNow) for (const id of typeIds) marginsAsked.set(id, Date.now() - MARGIN_MS + MARGIN_RETRY_MS);
  }
  for (const id of typeIds) if (!about.rows.has(id)) about.rows.set(id, { margin: null, failed: true });
  if (me && about === marginsNow) for (const [typeId, cell] of marginCells) if (typeIds.includes(typeId)) fill(cell, marginNowCell(typeId));
}

let marginWatch = null;
/** Reads the margins that are in view. The others follow once they are scrolled to. */
function watchMargins() {
  marginWatch?.disconnect();
  marginCells = marginCells.filter(([, cell]) => cell.isConnected);
  const typeOf = new Map(marginCells.map(([typeId, cell]) => [cell, typeId])), inView = new Set();
  let timer = null;
  const watch = marginWatch = new IntersectionObserver((entries) => {
    for (const { target, isIntersecting } of entries) inView[isIntersecting ? 'add' : 'delete'](target);
    // Only what stays in view for a moment is read, not all that scrolls past.
    timer ??= setTimeout(() => {
      timer = null;
      if (watch !== marginWatch) return;
      const wanted = [...new Set([...inView].map((cell) => typeOf.get(cell)))].filter(marginDue);
      for (const cell of inView) watch.unobserve(cell);
      inView.clear();
      while (wanted.length) readMargins(wanted.splice(0, MARGINS_AT_ONCE));
    }, 200);
  });
  for (const cell of typeOf.keys()) watch.observe(cell);
}

/** The place for an item's margin in a table. watchMargins() gets it filled in. */
function marginPlace(typeId) {
  const cell = h('div', {}, marginNowCell(typeId));
  marginCells.push([typeId, cell]);
  return cell;
}

const soldItem = (r) => r.hasPage ? itemCell(r) : wishable(h('div', { class: 'item' }, itemPicture(r), h('div', {}, r.name)), r);
const soldNote = (d, from, count) => h('p', { class: 'quiet small' }, `Sold in the past ${d.days} days, ${from}.${count ? ` ${plural(count, 'item')} in all.` : ''}`,
  d.since !== null && d.since > Date.now() + clock.ahead - (d.days - 1) * 86_400_000 && ` Sales are on record since ${shortTime(d.since)}.`);
const withEach = (total, units) => [isk(total), h('small', {}, `${isk(total / units)} each`)];
const profitText = (n) => h('strong', { class: n < 0 ? 'bad' : 'good' }, signed(n));
const noneSold = (d, none) => h('p', {}, d.since === null ? 'No market sales or purchases on record yet. The app reads them every hour.' : none);

const TRADED = [
  { key: 'rank', label: 'Rank', help: 'By profit', rising: true, value: (r) => r.rank, cell: (r) => h('span', { class: 'quiet' }, r.rank) },
  { key: 'name', label: 'Item', text: true, value: (r) => r.name, cell: soldItem },
  { key: 'game', label: 'In game', help: 'A button for items you have no open order for', rising: true, value: (r) => r.ordered ? 1 : 0,
    cell: (r) => r.ordered ? h('span', { class: 'quiet', title: 'You have an open market order for this item' }, 'Has an order')
      : marketButton(r.typeId, r.name, 'Open market in game', { class: 'small', 'aria-label': `Open ${r.name} in the in-game market` }) },
  { key: 'units', label: 'Units sold', value: (r) => r.units, cell: (r) => whole.format(r.units) },
  { key: 'paid', label: 'Bought for', value: (r) => r.paid, cell: (r) => withEach(r.paid, r.units) },
  { key: 'received', label: 'Sold for', value: (r) => r.received, cell: (r) => withEach(r.received, r.units) },
  { key: 'fees', label: 'Fees', value: (r) => r.fees, cell: (r) => isk(r.fees) },
  { key: 'margin', label: 'Your margin', help: 'What you made on the units sold, as a share of what they cost', value: (r) => r.margin, cell: (r) => percent(r.margin) },
  { key: 'profit', label: 'Profit', value: (r) => r.profit, cell: (r) => profitText(r.profit) },
  { key: 'now', label: 'Margin now', help: 'Between the best buy and sell orders right now, after fees', value: (r) => marginsNow.rows.get(r.typeId)?.margin ?? null, cell: (r) => marginPlace(r.typeId) },
];

const tradedSort = { key: 'profit', down: true, limit: Infinity };

/** Every item that was bought and sold again, in a table people can sort by any column. */
function tradedCard(d) {
  const rows = d.bought.map((r, i) => ({ ...r, rank: i + 1 }));
  const place = h('div'), progress = h('p', { class: 'quiet small', role: 'status' });
  let reading = false;
  // Sorting by margin needs those of all items, not only the ones in view.
  const readAll = async () => {
    const due = rows.map((r) => r.typeId).filter(marginDue), all = due.length;
    if (reading || !all) return;
    reading = true;
    let done = 0;
    const lane = async () => {
      while (due.length && place.isConnected && tradedSort.key === 'now') {
        fill(progress, `Reading the orders of all items to sort by them: ${whole.format(done)} of ${whole.format(all)} done…`);
        const batch = due.splice(0, MARGINS_AT_ONCE);
        await readMargins(batch);
        done += batch.length;
      }
    };
    await Promise.all([lane(), lane()]);
    reading = false;
    fill(progress);
    if (me && place.isConnected && tradedSort.key === 'now') draw();
  };
  const columns = TRADED.map((c) => c.key === 'now' ? { ...c, label: [c.label, h('small', {}, marginStation().short)] } : c);
  const draw = () => {
    const old = place.querySelector('.scroll'), at = old && [old.scrollLeft, old.scrollTop], onHeader = old?.querySelector('thead').contains(document.activeElement);
    const { box } = table(columns, rows, tradedSort, '', undefined, (sorted) => {
      if (!sorted.isConnected) return; // not sorted by someone, but drawn for the first time
      sorted.scrollTop = 0;
      sorted.querySelector('th[aria-sort] button')?.focus({ preventScroll: true });
      watchMargins();
      if (tradedSort.key === 'now') readAll();
    });
    box.classList.add('all');
    fill(place, box);
    if (at) [box.scrollLeft, box.scrollTop] = at;
    if (onHeader) box.querySelector('th[aria-sort] button')?.focus({ preventScroll: true });
    if (place.isConnected) watchMargins();
  };
  if (rows.length) draw();
  return { start: () => { if (rows.length && tradedSort.key === 'now') readAll(); }, card: h('section', { class: 'panel card traded' }, h('h2', {}, 'Items by trading profit'),
    soldNote(d, 'after being bought on the market', rows.length),
    rows.length ? [place, progress] : noneSold(d, 'Nothing that was bought on the market has been sold again in this time.'),
    h('p', { class: 'quiet small' }, `Fees are a ${feeText(d.brokerFee)} broker fee on both the purchase and the sale, and ${feeText(d.salesTax)} sales tax. `, feesFrom()),
    h('p', { class: 'quiet small' }, 'Open market in game shows for items without an open buy or sell order of any of your characters or your corporation. EVE updates the list of your orders every 20 minutes.')) };
}

function builtCard(d) {
  return h('section', { class: 'panel card traded' }, h('h2', {}, 'Top 10 items by building profit'),
    soldNote(d, 'after being built'),
    d.built.length ? h('div', { class: 'scroll' }, h('table', {},
      h('thead', {}, h('tr', {}, ['Item', 'Units sold', 'Build cost', 'Sold for', 'Fees', 'Your margin', 'Profit', ['Margin now', h('small', {}, marginStation().short)]].map((label) => h('th', {}, label)))),
      h('tbody', {}, d.built.map((r, i) => h('tr', {},
        h('td', {}, h('div', { class: 'ranked' }, h('span', { class: 'quiet' }, i + 1), soldItem(r))),
        [whole.format(r.units), withEach(r.paid, r.units), withEach(r.received, r.units), isk(r.fees), percent(r.margin), profitText(r.profit), marginPlace(r.typeId)].map((content) => h('td', {}, content)))))))
      : noneSold(d, 'Nothing that was built has been sold at a profit in this time.'),
    h('p', { class: 'quiet small' }, `Built units come from your delivered industry jobs. Their build cost is an estimate of what you really paid: each job counts the oldest materials you had, and Jita prices for what isn’t on record. Build Ledger has the details. Fees are a ${feeText(d.brokerFee)} broker fee and ${feeText(d.salesTax)} sales tax on the sale. `, feesFrom()));
}

async function showDashboard() {
  if (!dashboardView.whose || (dashboardView.whose !== 'personal' && !me.corporations.length)) dashboardView.whose = me.corporations.length ? 'corporation' : 'personal';
  const data = await forThisPage(api(`/dashboard?whose=${dashboardView.whose}&days=${dashboardView.days}`));
  const { wallets, orders } = data.problems;
  const station = marginStation();
  const countsFor = JSON.stringify([station.id, trader()?.id, me.fees]);
  if (marginsNow.for !== countsFor) { marginsNow = { for: countsFor, rows: new Map() }; marginsAsked.clear(); }
  const traded = tradedCard(data.sold);
  // One new sign-in covers both, so ask for it once.
  const asked = new Set(wallets?.logins.map((l) => l.name));
  fill(main,
    h('h1', {}, 'Dashboard'),
    h('p', { class: 'quiet' }, 'What everything is worth now, and how that changed over the past day and week.'),
    wallets && readProblems(wallets, 'wallets'),
    orders && readProblems({ ...orders, logins: orders.logins.filter((l) => !asked.has(l.name)) }, 'market orders'),
    h('div', { class: 'filters' },
      me.corporations.length > 0 && select('Whose totals', Object.entries(WHOSE), dashboardView.whose, (v) => { dashboardView.whose = v; show(); }),
      select('Graphs show', GRAPH_SPANS.map(([days, name]) => [String(days), `Graphs: ${name}`]), String(dashboardView.days), (v) => { dashboardView.days = Number(v); show(); }),
      traderSelect()),
    h('div', { class: 'cards' }, DASHBOARD_CARDS.map((c) => dashboardCard(c, data[c.key]))),
    traded.card, builtCard(data.sold),
    h('p', { class: 'quiet small' }, `Your margin is what you made on the units sold. Margin now is what is left when you buy at the highest buy order and sell at the lowest sell order in ${station.name} right now, after broker fees and sales tax, as a share of what buying costs. Buy orders in the same system or 1 jump away count too when their range reaches the station. Point at it for both prices. The station is your default station to sell at, from Settings.`),
    h('p', { class: 'quiet small' }, 'Each sale is set against the oldest unit of that item you hadn’t sold yet, bought or built. Units on record as neither are left out, such as loot or things you had before the app kept track. Under Corporation, only what the corporation itself bought or built counts, and under Personal only what your characters did for themselves. Pick Both together when characters build and the corporation sells.'),
    h('p', { class: 'quiet small' }, 'Graphs show the totals at 00:00 EVE time of each day, and now. EVE keeps a month of wallet history, so liquid ISK goes back further than the app does. Assets and market orders start when the app first read them, and net worth when all three are known. Changes count everything: prices that moved, and what you bought, sold, built or used. Items on the market count as orders, not as assets. An order you placed for the corporation counts as the corporation’s.'),
    !me.corporations.length && h('p', { class: 'quiet small' }, 'Corporation totals show here once a Director or the CEO connects the corporation, or a director approves you. ', h('a', { href: '#characters' }, 'Go to Characters')));
  watchMargins();
  traded.start();
}

let assetView = 'items';
const ASSET_VIEWS = { items: 'Items', blueprints: 'Blueprints' };
/** Switches the Assets page between its two lists. */
const assetViews = () => h('div', { class: 'views', role: 'group', 'aria-label': 'What to show' }, Object.entries(ASSET_VIEWS).map(([key, label]) =>
  h('button', { type: 'button', 'aria-pressed': String(key === assetView), onclick: () => { assetView = key; show(); } }, label)));

const printPlaceFilter = { text: '', kind: '' };
const printPlaceSort = { key: 'name', down: false };

/** The blueprints someone has, with those that are alike and together on one row. */
async function showOwnedBlueprints() {
  const { rows } = await pageData(`/blueprint-places?owner=${owner}`);
  const owners = new Map(ownerOptions());
  const columns = [
    { key: 'name', label: 'Blueprint', value: (r) => r.name, cell: (r) => wishable(h('div', { class: 'item' }, icon(r.typeId, r.original ? 'bp' : 'bpc'),
      h('div', {}, r.hasPage ? h('a', { href: `#item/${r.productId}${owner === 'all' ? '' : `/${owner}`}` }, r.name) : r.name)), r) },
    { key: 'kind', label: 'Kind', text: true, value: (r) => r.original ? 'Original' : 'Copy', cell: (r) => r.original ? (r.count > 1 ? `${whole.format(r.count)} originals` : 'Original') : plural(r.count, 'copy', 'copies') },
    { key: 'runs', label: 'Runs', help: 'Of all copies in the row together', value: (r) => r.original ? null : r.runs, cell: (r) => r.original ? h('span', { class: 'quiet', title: 'An original never runs out' }, '–') : whole.format(r.runs) },
    { key: 'me', label: 'ME', value: (r) => r.me, cell: (r) => r.me },
    { key: 'te', label: 'TE', value: (r) => r.te, cell: (r) => r.te },
    { key: 'location', label: 'Location', text: true, value: (r) => r.place, cell: (r) => h('div', { class: 'place', title: r.place }, r.place, r.container && h('small', { title: r.container.type }, `in ${r.container.name ?? r.container.type}`)) },
    { key: 'owner', label: 'Owner', text: true, value: (r) => owners.get(r.owner), cell: (r) => h('div', { class: 'owner' }, ownerName(owners, r.owner)) },
    { key: 'queue', label: 'Build Queue', text: true, cell: (r) => r.productId ? queueCell(r, r.product) : h('span', { class: 'quiet' }, 'Nothing to build') },
    { key: 'invent', label: 'Invention Queue', text: true, cell: (r) => r.invents.length ? inventPicker(r) : h('span', { class: 'quiet' }, '–') },
  ];
  const matches = () => rows.filter((r) => (!printPlaceFilter.kind || r.original === (printPlaceFilter.kind === 'original')) &&
    `${r.name} ${r.place} ${r.container?.name ?? ''}`.toLowerCase().includes(printPlaceFilter.text.toLowerCase()));
  const grid = table(columns, matches(), printPlaceSort, rows.length ? 'Nothing matches these filters.' : 'No blueprints yet. They appear here after the first sync, which you can check under Characters.');
  grid.box.classList.add('tight', 'blueprints');
  const refilter = () => grid.filter(matches());
  fill(main,
    h('h1', {}, 'Assets'),
    h('p', { class: 'quiet' }, 'The blueprint originals and copies you own. Add one to the build queue or the invention queue to see every step it takes to build with it, or to invent from it.'),
    assetViews(),
    h('div', { class: 'filters' },
      h('input', { type: 'search', placeholder: 'Search blueprints or locations', 'aria-label': 'Search blueprints or locations', value: printPlaceFilter.text,
        oninput: (e) => { printPlaceFilter.text = e.target.value; refilter(); } }),
      select('Whose blueprints', ownerOptions(), owner, (v) => { owner = v; assetFilter.location = ''; show(); }),
      select('Kind', [['', 'Originals and copies'], ['original', 'Originals'], ['copy', 'Copies']], printPlaceFilter.kind, (v) => { printPlaceFilter.kind = v; refilter(); })),
    grid.box);
}

async function showAssets() {
  if (assetView === 'blueprints') return showOwnedBlueprints();
  const data = await pageData(`/items?owner=${owner}&location=${assetFilter.location}&period=${assetFilter.period}`);
  const { period } = data;
  const names = new Map(data.locations.map((l) => [l.id, l.name]));
  const placeName = (p) => names.get(p.id) ?? 'Unknown location';
  const mainPlace = (r) => placeName(r.places[0]);
  const placeList = (r) => h('table', {}, h('tbody', {}, r.places.map((p) =>
    h('tr', {}, h('td', {}, placeName(p)), h('td', {}, whole.format(p.quantity))))));
  const listed = (r, el) => r.places.length > 1 ? withCard(el, () => placeList(r)) : el;
  const placeCell = (r) => r.places.length === 1
    ? h('div', { class: 'place', title: mainPlace(r) }, mainPlace(r))
    : listed(r, h('div', { class: 'place more-places', tabIndex: 0, 'aria-describedby': 'hover-card' },
      mainPlace(r), h('small', {}, `and ${r.places.length - 1} more location${r.places.length > 2 ? 's' : ''}`)));
  const columns = [
    { key: 'name', label: 'Item', value: (r) => r.name, cell: (r) => listed(r, itemCell(r, r.group)) },
    { key: 'location', label: 'Location', help: 'Where most of it is. Point at a row with more than one to see them all.', text: true, value: mainPlace, cell: placeCell },
    { key: 'quantity', label: 'You have', value: (r) => r.quantity, cell: (r) => whole.format(r.quantity) },
    { key: 'jita', label: 'Jita price', help: 'For one unit', value: (r) => r.jita, cell: priceCell },
    { key: 'worth', label: 'Worth in Jita', help: 'Everything in this row, at the sell price', value: worth,
      cell: (r) => r.usualPrice === null ? isk(worth(r)) : h('div', { title: 'The Jita price is more than 10 times what people have paid this month, so the usual price is used instead.' },
        isk(worth(r)), h('small', {}, `usually ${isk(r.usualPrice)} each`)) },
    { key: 'change', label: `Value change, ${periodName(period)}`, help: 'How the market price moved, times what you have now', value: gained,
      cell: (r) => r.changePct === null
        ? h('span', { class: 'quiet', title: 'Not enough sales on record for this period' }, '–')
        : h('div', { class: r.changePct < 0 ? 'bad' : r.changePct > 0 ? 'good' : '' }, signed(gained(r)), h('small', {}, percent(r.changePct))) },
    { key: 'cost', label: 'Build cost', help: 'For one unit', value: (r) => r.buildCost, cell: costCell },
    { key: 'verdict', label: 'Cheaper to', help: 'Building one now, or buying it at the Jita price', value: verdict, cell: verdictCell },
  ];
  const matches = () => data.rows.filter((r) =>
    (!assetFilter.verdict || (assetFilter.verdict === 'none' ? !r.kind : verdict(r) === assetFilter.verdict)) &&
    `${r.name} ${r.group} ${r.places.map(placeName).join(' ')}`.toLowerCase().includes(assetFilter.text.toLowerCase()));
  const grid = table(columns, matches(), assetSort,
    data.rows.length ? 'Nothing matches these filters.' : 'No assets yet. They appear here after the first sync, which you can check under Characters.');
  const total = h('p', { class: 'total', role: 'status' });
  const drawTotal = () => {
    const rows = matches();
    const known = rows.filter((r) => gained(r) !== null);
    const sum = (list, of) => list.reduce((all, r) => all + (of(r) ?? 0), 0);
    const change = sum(known, gained);
    const before = sum(known, worth) - change;
    fill(total, 'Worth ', h('strong', {}, `${isk(sum(rows, worth))} ISK`), ' in Jita',
      before > 0 && [', ', h('strong', { class: change < 0 ? 'bad' : change > 0 ? 'good' : '' }, `${signed(change)} (${percent(change / before * 100)})`),
        ` over the ${lastPeriod(period).toLowerCase().replace('1 ', '')}`,
        known.length < rows.length && h('span', { class: 'quiet' }, `, leaving out ${whole.format(rows.length - known.length)} item${rows.length - known.length > 1 ? 's' : ''} without enough sales on record`)]);
  };
  const refilter = () => { grid.filter(matches()); drawTotal(); };
  drawTotal();

  fill(main, 
    h('h1', {}, 'Assets'),
    h('p', { class: 'quiet' }, 'What you own, where it is, how its value has moved, and whether building or buying it is cheaper right now.'),
    assetViews(),
    h('div', { class: 'filters' },
      h('input', { type: 'search', placeholder: 'Search items or locations', 'aria-label': 'Search items or locations', value: assetFilter.text,
        oninput: (e) => { assetFilter.text = e.target.value; refilter(); } }),
      select('Whose assets', ownerOptions(), owner, (v) => { owner = v; assetFilter.location = ''; show(); }),
      select('Location', [['', 'All locations'], ...data.locations.map((l) => [String(l.id), l.name])], assetFilter.location,
        (v) => { assetFilter.location = v; show(); }),
      periodSelect('Value change period', data, (v) => { assetFilter.period = v; show(); }),
      select('Cheaper to', [['', 'Build or buy'], ['Build', 'Cheaper to build'], ['Buy', 'Cheaper to buy'], ['Copy', 'Needs a blueprint'], ['none', 'Can’t be built']], assetFilter.verdict,
        (v) => { assetFilter.verdict = v; refilter(); })),
    total, grid.box,
    data.historyPending > 0 && h('p', { class: 'small' },
      `Price history is still loading for ${whole.format(data.historyPending)} item${data.historyPending > 1 ? 's' : ''}, at up to 60 a minute. Their value change shows after that.`),
    h('p', { class: 'quiet small' }, 'Value change compares average prices in The Forge now and at the start of the period, for the amount you have now. Days far from an item’s usual price are ignored, because one stray sale can set them.'),
    archiveNote(data.archive),
    assumptions(data.facilities));
}

/**
 * What the lists say about sales at the station itself. units(r): how many of an item sell there a day, in the middle of the estimate, or null while
 * there is no estimate for the station. kind: whether what someone sells goes to buy orders ('buy') or from their own sell orders ('sell')
 */
function salesAtStation({ atStation }, station, kind = 'sell') {
  const at = kind === 'buy' ? 2 : 0;
  const known = (r) => r.stationSold !== null;
  const units = (r) => known(r) ? (r.stationSold[at] + r.stationSold[at + 1]) / 2 : null;
  const sales = ({ stationSold: s }) => s ? { low: s[0] + s[2], high: s[1] + s[3], bySell: { low: s[0], high: s[1] }, byBuy: { low: s[2], high: s[3] }, ...atStation } : { bySell: null };
  const span = atStation.salesDays ? `over ${plural(atStation.salesDays, 'day')}` : 'while the app has days to go by';
  return { units,
    /** The low figure of the estimate, which surely sold */
    low: (r) => known(r) ? r.stationSold[at] : null,
    column: { key: 'stationSales', label: ['Sold per day', h('small', {}, 'at station')], help: `About how many units sell per day ${kind === 'buy' ? 'to buy' : 'from sell'} orders in ${station.short} itself, ${span}. Point at one for more.`,
      value: (r) => known(r) ? units(r) : null, cell: (r) => stationSalesCell({ stationSales: sales(r), daily: r.dailyVolume }, kind) },
    /** An amount for what sells in a day at the station. each: for one unit */
    perDayCell: (r, each, text) => !known(r) ? h('span', { class: 'quiet', title: `The app has no sales estimates for ${station.short} over this period yet` }, '–')
      : h('div', { class: each < 0 ? 'bad' : '' }, text(each * units(r))),
    note: atStation.salesDays ? `The amounts per day count what sells ${kind === 'buy' ? 'to buy' : 'from sell'} orders in ${station.short} itself, in the middle of the app’s estimate over ${plural(atStation.salesDays, 'day')}. Other traders sell there too, so your own share will be smaller.`
      : `The app has no sales estimates for ${station.short} over this period yet, so the amounts per day show – and the filters that go by them do nothing.` };
}

/** Units sold per day. Slow sellers keep a decimal, so "0.3" doesn't turn into "0". */
const perDay = (n) => n === null || n === undefined ? '–' : n >= 1e6 ? short.format(n) : n >= 10 ? whole.format(n) : n === 0 ? '0' : n < 0.1 ? 'under 0.1' : n.toFixed(1);

const SALES_CHOICES = [['1', 'Sells 1+ a day'], ['10', 'Sells 10+ a day'], ['100', 'Sells 100+ a day'], ['1000', 'Sells 1,000+ a day']];
let printFilter = { text: '', source: '', ready: false, sales: '1', period: '30' };

const PERIODS = [['1', '1 day'], ['3', '3 days'], ['7', '7 days'], ['30', '30 days'], ['60', '60 days'], ['90', '90 days'], ['180', '180 days'], ['365', '1 year'], ['730', '2 years'], ['1095', '3 years']];
const periodName = (days) => PERIODS.find(([d]) => d === String(days))[1];
const lastPeriod = (days) => Number(days) === 1 ? 'Latest day' : `Last ${periodName(days)}`;
/** What the price is compared with. Short periods are compared with the days just before them. */
const comparedWith = (days) => Number(days) === 1 ? 'the day before' : days <= 7 ? `the ${days} days before` : `${periodName(days).replace(' ', '-').replace(/s$/, '')} average`;
/** Offers only the periods this server has the data for. Longer ones turn up as its history grows. */
const periodSelect = (label, { periods, period }, onchange) =>
  select(label, (periods.length ? periods : [period]).map((d) => [String(d), lastPeriod(d)]), String(period), onchange);
const printSort = { key: 'profit', down: true };

async function showBlueprints() {
  const data = await pageData(`/blueprints?owner=${owner}&${placesAsked()}&period=${printFilter.period}`);
  const { period } = data;
  // Without a station's prices everything would seem to be missing there.
  const { station, from, place, unread } = pickedPlaces();
  const prints = (r) => [
    r.originals && `${r.originals} original${r.originals > 1 ? 's' : ''}`,
    r.copies && `${r.copies} cop${r.copies > 1 ? 'ies' : 'y'}, ${whole.format(r.copyRuns)} runs`,
    r.kind === 'manufacturing' && `ME ${r.me} TE ${r.te}`,
  ].filter(Boolean).join(' · ');
  const source = (r) => r.owned ? 'owned' : r.blueprintSource.startsWith('invention') ? 'invention' : r.blueprintSource;
  const SOURCES = { market: 'Blueprint original for sale', invention: 'Blueprint from invention', contract: 'Blueprint copy from a contract', unknown: 'Needs a blueprint copy' };
  // What a copy costs isn't known, so neither is the profit.
  const needsCopy = (r) => source(r) === 'unknown';
  /** What the original costs, and when that is earned back. The profit doesn't count it. */
  const noBlueprint = (r) => {
    if (!r.original || r.original.price === null) return h('span', { class: 'quiet' }, 'No blueprint');
    const units = paysBack(r.original.price, r.profit);
    return h('div', { class: 'quiet', title: `NPCs sell the ${r.original.name}${r.original.invent ? ', which this can be invented from,' : ''} for this price. It isn’t in the profit.` },
      `Original ${isk(r.original.price)}`, h('small', {}, units === null ? 'Doesn’t pay back' : `Paid by selling ${whole.format(units)}`));
  };
  const local = salesAtStation(data, station, data.productPrice);
  const dayProfit = (r) => needsCopy(r) || r.profit === null || local.units(r) === null ? null : r.profit * local.units(r);
  const usual = `The ${place} price is more than 3 times what people have paid this month, so the profit counts with the usual price.`;
  const side = data.productPrice === 'buy' ? 'Highest buy price' : 'Lowest sell price';
  const noPrices = `The app has ${plural(data.priceDays.days, 'day')} of prices for ${station.short} so far, too few to compare with ${period <= 7 ? '' : 'the '}${comparedWith(period)}.`;
  const columns = [
    { key: 'name', label: 'Item', value: (r) => r.name, cell: (r) => itemCell(r, r.owned ? prints(r) : SOURCES[source(r)], { print: !r.owned && r.blueprintId }) },
    { key: 'ready', label: 'Can build now', help: 'Runs covered by the materials you hold', value: (r) => r.buildableRuns,
      cell: (r) => h('div', { class: 'with-queue' }, !r.owned ? noBlueprint(r) : r.buildableRuns ? `${whole.format(r.buildableRuns)} run${r.buildableRuns > 1 ? 's' : ''}` : h('span', { class: 'quiet' }, 'Short of materials'),
        queueCell({ queued: r.queued, original: !r.owned || r.originals > 0, count: r.copies }, r.name, { blueprintId: r.blueprintId, ...(r.owned && { best: {} }) }, r)) },
    { key: 'cost', label: 'Build cost', help: `For one unit, with materials from ${from.short}`, value: (r) => r.buildCost,
      cell: (r) => costCellAt(r, from) },
    { key: 'jita', label: `${place} price`, help: 'What one unit sells for', value: (r) => r.jita,
      cell: (r) => r.usualPrice === null ? priceCell(r, place) : h('div', { title: usual }, isk(r.jita), h('small', {}, `usually ${isk(r.usualPrice)}`)) },
    { key: 'profit', label: 'Profit each', help: 'After sales tax and broker fee', value: (r) => needsCopy(r) ? null : r.profit,
      cell: (r) => !needsCopy(r) || r.profit === null || r.profit <= 0 ? h('span', { class: r.profit < 0 ? 'bad' : '' }, signed(r.profit))
        : h('div', { class: 'quiet', title: 'Neither the market nor a public contract sells this blueprint right now. If you find a copy, building only pays when the copy costs less than this for each item it makes.' },
          'Depends on the copy', h('small', {}, `if under ${isk(r.profit)} each`)) },
    { key: 'margin', label: 'Margin', help: 'Profit as a share of build cost', value: (r) => needsCopy(r) ? null : r.margin,
      cell: (r) => needsCopy(r) ? '–' : h('span', { class: r.margin < 0 ? 'bad' : r.margin > 0 ? 'good' : '' }, percent(r.margin)) },
    local.column,
    { key: 'dayProfit', label: 'Profit per day', help: `Profit each times what sells in ${station.short} itself: the most there is to make in a day, if every sale were yours`, value: dayProfit,
      cell: (r) => dayProfit(r) === null ? '–' : local.perDayCell(r, r.profit, signed) },
    { key: 'change', label: ['Price vs', h('small', {}, comparedWith(period))], help: `${side} in ${station.short} itself: ${period <= 7 ? lastPeriod(period).toLowerCase() : 'the last 7 days'} against ${comparedWith(period)}`, value: (r) => r.changePct,
      cell: (r) => r.changePct === null ? changeCell(null, data.priceDays.known ? `Too few days with a price in ${station.short}` : noPrices)
        : h('span', { class: r.changePct < 0 ? 'bad' : r.changePct > 0 ? 'good' : '', title: `${station.short} averaged ${isk(r.periodAverage)} ${period <= 7 ? `over ${comparedWith(period)}` : `over ${periodName(period)}`}` }, percent(r.changePct)) },
  ];
  const matches = () => unread ? [] : data.rows.filter((r) => (!printFilter.ready || r.buildableRuns > 0) &&
    (!printFilter.source || source(r) === printFilter.source) &&
    // While the station has no estimates, nothing can be told about its sales.
    (local.units(r) === null || local.units(r) >= Number(printFilter.sales)) &&
    `${r.name} ${r.group}`.toLowerCase().includes(printFilter.text.toLowerCase()));
  const grid = table(columns, matches(), printSort,
    unread ? `Prices in ${unread.short} are still loading. This page updates by itself.` : 'Nothing matches these filters.');
  grid.box.classList.add('narrow');
  const total = h('p', { class: 'total', role: 'status' });
  const drawTotal = () => {
    const n = matches().length;
    fill(total, h('strong', {}, whole.format(n)), n === 1 ? ' item' : ' items');
  };
  const refilter = () => { grid.filter(matches()); drawTotal(); };
  drawTotal();

  fill(main, 
    h('div', { class: 'page-top' }, h('h1', {}, 'What To Build'), placeSelects()),
    h('p', { class: 'quiet' }, `Profit on every item in EVE that can be built and sells at least once a day ${data.atStation.salesDays ? `in ${station.short}` : `across ${station.region}`}, and how many runs your materials already cover for the blueprints you own. Each row is checked on its own, so two rows can count the same materials. The price of a blueprint original you don’t own yet isn’t in the profit, but shows next to the item, with how many you’d have to sell to earn it back.`),
    h('div', { class: 'filters' },
      h('input', { type: 'search', placeholder: 'Search items', 'aria-label': 'Search items', value: printFilter.text,
        oninput: (e) => { printFilter.text = e.target.value; refilter(); } }),
      select('Whose blueprints', ownerOptions(), owner, (v) => { owner = v; assetFilter.location = ''; show(); }),
      select('Blueprint', [['', 'All buildable items'], ['owned', 'Blueprints I own'], ...Object.entries(SOURCES)], printFilter.source,
        (v) => { printFilter.source = v; refilter(); }),
      periodSelect('Sales and price period', data, (v) => { printFilter.period = v; show(); }),
      select('Sold per day', SALES_CHOICES,
        printFilter.sales, (v) => { printFilter.sales = v; refilter(); }),
      h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: printFilter.ready,
        onchange: (e) => { printFilter.ready = e.target.checked; refilter(); } }), 'Only what I can build now'),
      traderSelect()),
    total, grid.box, archiveNote(data.archive, place === 'Jita' ? undefined : `Sales history for ${station.region}`),
    h('p', { class: 'quiet small' }, `${materialsNote(data, from)} What it costs to move anything isn’t included. ${local.note}`),
    !data.priceDays.known && h('p', { class: 'small' }, `The price change shows –. ${noPrices}`),
    feesNote(data, station.short, data.standingsKnown),
    assumptions(data.facilities, undefined, pricesFrom({ station, from })));
}

/** Says so while older history is still being read, because longer periods are missing until then. */
const archiveNote = (a, what = 'Older market history') => a && a.days < a.wanted * 0.95 && h('p', { class: 'small' },
  `${what} is still loading${a.oldest ? ` and is complete back to ${a.oldest}` : ''}. Longer time frames appear in the list as their data comes in.`);

// ---- Market Research ----

/** What someone searches for, kept while they look at other pages. found: { path, text, rows, total, shortest }, the last answer */
const research = { station: JITA_STATION, text: '', found: null };
const researchList = h('div');
const researchStatus = h('p', { class: 'quiet small', role: 'status' });

const researchPath = () => `/search?station=${research.station}&q=${encodeURIComponent(research.text.trim())}`;
/** Whether the list shows the answer to what is picked and typed now */
const isFound = () => research.found?.path === researchPath();

/** What someone's units of a match are worth. Blueprints have none, as on the Assets page, because a copy isn't worth the price of an original. */
function researchWorth(r) {
  if (!r.held) return h('span', { class: 'quiet' }, '–');
  if (r.blueprint) return h('span', { class: 'quiet', title: 'Blueprints aren’t counted, because a copy isn’t worth what an original sells for' }, '–');
  const each = r.usualPrice ?? r.sell ?? r.average;
  if (each === null) return h('span', { class: 'quiet', title: 'This has no price right now' }, 'No price');
  if (r.usualPrice !== null) return h('div', { title: 'The lowest sell order is more than 10 times what people have paid this month, so the usual price is used instead.' }, isk(each * r.held), h('small', {}, `usually ${isk(r.usualPrice)} each`));
  return r.sell === null ? h('span', { title: 'At the average price across EVE' }, `~${isk(each * r.held)}`) : isk(each * r.held);
}

/** How much a price moved, or a dash that says why that isn't known. */
const changeCell = (pct, unknown) => pct === null ? h('span', { class: 'quiet', title: unknown }, '–')
  : h('span', { class: pct > 0 ? 'good' : pct < 0 ? 'bad' : '' }, percent(pct));

function drawResearch() {
  const { rows = [], total = 0, shortest } = research.found ?? {};
  const tooShort = !research.found || research.found.text.length < shortest;
  const station = stationNamed(research.station), inJita = research.station === JITA_STATION, place = inJita ? 'Jita' : station.short;
  researchStatus.textContent = !rows.length ? '' : total > rows.length
    ? `The best ${whole.format(rows.length)} of ${whole.format(total)} matches. Type more of the name to narrow it down.` : plural(total, 'match', 'matches');
  if (!rows.length) return fill(researchList, h('div', { class: 'empty' }, tooShort ? 'Type at least 2 letters of a name.' : `Nothing in the game has “${research.found.text}” in its name.`));
  const moved = inJita ? 'How the lowest sell price in Jita 4-4 moved' : `How the average sale price across ${station.region} moved`;
  const heads = [['Item'], ['You own', 'Everywhere, yours and your corporation’s'], ['Worth', `Everything you own of it, at the sell price in ${station.short}`],
    [`${place} sell price`, 'The lowest sell order'], [`${place} buy price`, 'The highest buy order'], ...rows[0].changes.map(({ period }) => [periodName(period), `${moved} over ${periodName(period)}`])];
  fill(researchList, h('div', { class: 'scroll tight' }, h('table', {},
    h('thead', {}, h('tr', {}, heads.map(([label, title]) => h('th', { scope: 'col' }, h('span', { title }, label))))),
    h('tbody', {}, rows.map((r) => h('tr', {},
      h('td', {}, wishable(h('div', { class: 'item' }, itemPicture(r), h('div', {}, h('a', { href: `#item/${r.pageId}` }, r.name),
        h('small', {}, r.blueprint ? `Opens what it makes: ${r.product}` : r.group))), r)),
      h('td', {}, r.held ? whole.format(r.held) : h('span', { class: 'quiet' }, '–')),
      h('td', {}, researchWorth(r)),
      h('td', {}, priceCell({ sell: r.sell, estimate: r.sell === null && r.average !== null, jita: r.sell ?? r.average }, place)),
      h('td', {}, isk(r.buy)),
      r.changes.map(({ changePct }) => h('td', {}, changeCell(changePct, inJita ? 'No dependable Jita sell price for now or for back then' : `Too few days with sales in ${station.region}`)))))))));
}

let researchTimer;
/** Searches as someone types. Only the answer to the last thing they typed is shown. */
async function searchNow() {
  clearTimeout(researchTimer);
  const path = researchPath(), text = research.text.trim();
  try {
    const found = await api(path);
    if (path !== researchPath()) return;
    research.found = { path, text, ...found };
    drawResearch();
  } catch (err) {
    if (!me || path !== researchPath()) return;
    researchStatus.textContent = '';
    fill(researchList, h('div', { class: 'empty', role: 'alert' }, err.message));
  }
}

async function showResearch() {
  const path = researchPath(), text = research.text.trim();
  if (text) {
    const found = await pageData(path);
    if (path === researchPath()) research.found = { path, text, ...found };
  } else research.found = null;
  drawResearch();
  const field = h('input', { type: 'search', placeholder: 'Search any item in the game', 'aria-label': 'Search any item in the game', autocomplete: 'off', spellcheck: false, value: research.text,
    oninput: (e) => {
      research.text = e.target.value;
      clearTimeout(researchTimer);
      researchTimer = setTimeout(searchNow, 150);
    } });
  const redraw = Boolean(updating), station = stationNamed(research.station), inJita = research.station === JITA_STATION;
  fill(main,
    h('div', { class: 'page-top' }, h('h1', {}, 'Market Research'), stationSelect('Prices at', research.station, (v) => { research.station = v; })),
    h('p', { class: 'quiet' }, 'Find any item in the game, whether you own it or not. Press Enter to open the first match.'),
    h('form', { class: 'filters', role: 'search', onsubmit: async (e) => {
      e.preventDefault();
      if (!isFound()) await searchNow();
      if (isFound()) researchList.querySelector('a')?.click();
    } }, field),
    researchStatus, researchList,
    h('p', { class: 'quiet small' }, station.pricesAt ? `Prices in ${station.short} from ${time(station.pricesAt)}. ` : `Prices in ${station.short} are still loading. `,
      'A price with ~ is the average across EVE, for things nobody sells there. ',
      inJita ? 'Price changes compare the lowest sell price in Jita now with then, as on an item’s page.'
        : `Price changes are for the average sale price across ${station.region}, up to the last day on record, about two days ago. The app doesn’t keep older prices for ${station.short} itself.`));
  if (!redraw) field.focus({ preventScroll: true });
}

// ---- Margin Finder ----

// dayProfit is in millions of ISK
const marginFilter = { station: JITA_STATION, text: '', min: '30', max: '100', dayProfit: '10', sales: '10', period: '7' };
const marginSort = { key: 'margin', down: true };
/** A buy order of 0.01 ISK makes for a margin of billions of percent, which nobody needs every digit of. */
const marginText = (n) => n >= 1e6 ? `+${short.format(n)}%` : n >= 1000 ? `+${whole.format(n)}%` : percent(n);
// Every digit counts when prices are this close.
const exact = (n) => (n >= 1000 && Number.isInteger(n) ? whole : cents).format(n);
/** A margin after fees, with the prices it comes from when pointed at */
const marginWithPrices = ({ sell, buy, margin }, color) => withCard(h('span', { class: `more-places ${color}`, tabIndex: 0, 'aria-describedby': 'hover-card' }, marginText(margin)), () => h('table', {}, h('tbody', {}, [
  ['Lowest sell order', exact(sell)],
  ['Highest buy order', exact(buy)],
  ['Between them', exact(sell - buy)],
  ['Margin before fees', marginText((sell / buy - 1) * 100)],
  [h('strong', {}, 'Margin after fees'), h('strong', {}, marginText(margin))],
].map(([label, value]) => h('tr', {}, h('td', {}, label), h('td', {}, value))))));

/** A wrench: tells that building an item is cheaper than buying it, even with a buy order, and can put it in the build queue. */
const buildSign = (r) => withCard(h('span', { class: 'sign wrench', tabIndex: 0, role: 'button', 'aria-haspopup': 'dialog', 'aria-label': `Cheaper to build ${r.name}` }),
  () => [h('table', {}, h('tbody', {}, [
    ['Build cost for one', isk(r.build.cost)],
    ['Highest buy order', isk(r.buy)],
    ['Building saves', `${isk(r.buy - r.build.cost)} (${((1 - r.build.cost / r.buy) * 100).toFixed(1)}%)`],
    r.build.blueprint === 'market' && ['Blueprint original', 'Not included, you’d have to buy it'],
    r.build.blueprint === 'invention-ignored' && ['Invention', 'Not included, see Settings'],
  ].filter(Boolean).map(([label, value]) => h('tr', {}, h('td', {}, label), h('td', {}, value))))),
  // The build cost counts with everyone's blueprints, whoever is picked on other pages.
  queueCell({ queued: r.build.queued, original: !r.build.owned || r.build.original, count: r.build.count }, r.name,
    { blueprintId: r.build.blueprintId, ...(r.build.owned && { best: {}, whose: 'all' }) }, r.build, 'Add to build queue')],
  { buttons: `Building ${r.name}` });

async function showMargins() {
  const data = await pageData(`/margins?station=${marginFilter.station}&period=${marginFilter.period}`);
  const { rows } = data;
  const station = stationNamed(marginFilter.station), inJita = marginFilter.station === JITA_STATION;
  const local = salesAtStation(data, station);
  const toBuy = salesAtStation(data, station, 'buy');
  const inDay = (r, each) => local.units(r) === null ? null : each * local.units(r);
  const dayPrice = (r) => inDay(r, r.buy);
  const dayProfit = (r) => inDay(r, r.profit);
  const columns = [
    { key: 'name', label: 'Item', value: (r) => r.name, cell: (r) => itemCell(r, r.group) },
    { key: 'game', label: 'In game', text: true, cell: (r) => h('div', { class: 'with-sign' }, h('span', { class: 'sign-place' }, r.build && buildSign(r)),
      marketButton(r.typeId, r.name, 'Open', { class: 'small', 'aria-label': `Open ${r.name} in the in-game market`,
        onclick: (e) => openMarket(e.currentTarget, r.typeId, r.name, showTrade(r.typeId, r.name, station, { toBuy: toBuy.units(r), fromSell: local.units(r), days: data.atStation.salesDays })) })) },
    { key: 'price', label: 'Unit price', help: `What you pay for one: the highest buy order in ${station.short}, or up to 1 jump away if its range reaches there, before the broker fee. Point at a price to see what it sells for.`, value: (r) => r.buy,
      cell: (r) => h('span', { title: `Lowest sell order: ${isk(r.sell)}` }, isk(r.buy)) },
    { ...toBuy.column, key: 'soldToBuy', label: ['Sold to buy orders', h('small', {}, 'per day')] },
    { ...local.column, label: ['Sold from sell orders', h('small', {}, 'per day')] },
    { key: 'margin', label: 'Margin', help: 'What is left after broker fees and sales tax, as a share of what buying costs', value: (r) => r.margin,
      cell: (r) => h('span', { class: r.margin < 0 ? 'bad' : r.margin > 0 ? 'good' : '' }, marginText(r.margin)) },
    { key: 'profit', label: 'Profit each', help: 'After broker fees and sales tax', value: (r) => r.profit,
      cell: (r) => h('span', { class: r.profit < 0 ? 'bad' : '' }, signed(r.profit)) },
    { key: 'dayPrice', label: 'Price per day', help: `Unit price times what sells in ${station.short} itself: what buying as many as are sold in a day costs`, value: dayPrice, cell: (r) => local.perDayCell(r, r.buy, isk) },
    { key: 'dayProfit', label: 'Profit per day', help: `Profit each times what sells in ${station.short} itself: the most there is to make in a day, if every sale were yours`, value: dayProfit,
      cell: (r) => local.perDayCell(r, r.profit, signed) },
  ];
  const chosen = () => {
    const text = marginFilter.text.toLowerCase();
    const min = marginFilter.min === '' ? -Infinity : Number(marginFilter.min);
    const max = marginFilter.max === '' ? Infinity : Number(marginFilter.max);
    const least = marginFilter.dayProfit === '' ? -Infinity : Number(marginFilter.dayProfit) * 1e6;
    // While the station has no estimates, nothing can be told about its sales.
    const sellsEnough = (r) => local.units(r) === null || (toBuy.low(r) >= 1 && local.units(r) >= Number(marginFilter.sales) && dayProfit(r) >= least);
    return rows.filter((r) => r.margin >= min && r.margin <= max && sellsEnough(r) &&
      `${r.name} ${r.group}`.toLowerCase().includes(text));
  };
  // An item someone already trades is no find.
  const matches = () => chosen().filter((r) => !r.ordered);
  const loading = !station.pricesAt || (data.archive && data.archive.days < data.archive.wanted * 0.95);
  const grid = table(columns, matches(), marginSort, rows.length ? 'Nothing matches these filters.'
    : loading ? `Prices or sales history for ${station.short} are still loading. Items show here once the app has both.` : `The app has no sales history for the items in ${station.short}.`);
  const total = h('p', { class: 'total', role: 'status' });
  const drawTotal = () => {
    const n = matches().length, ordered = chosen().length - n;
    fill(total, h('strong', {}, whole.format(n)), n === 1 ? ' item' : ' items',
      ordered > 0 && h('span', { class: 'quiet' }, `, leaving out ${whole.format(ordered)} you already have a buy or sell order for in ${station.short}`));
  };
  const refilter = () => { grid.filter(matches()); drawTotal(); };
  const limit = (key, label) => h('input', { type: 'number', step: 'any', class: 'limit', placeholder: 'Any', 'aria-label': label, value: marginFilter[key],
    oninput: (e) => { marginFilter[key] = e.target.value; refilter(); } });
  drawTotal();

  fill(main,
    h('div', { class: 'page-top' }, h('h1', {}, 'Margin Finder'),
      stationSelect('Station', marginFilter.station, (v) => { marginFilter.station = v; })),
    h('p', { class: 'quiet' }, `What is left when you buy an item with a buy order in ${station.short} and sell it there with a sell order, for everything with at least 1 unit a day sold to buy orders.`),
    h('div', { class: 'filters' },
      h('input', { type: 'search', placeholder: 'Search items', 'aria-label': 'Search items', value: marginFilter.text,
        oninput: (e) => { marginFilter.text = e.target.value; refilter(); } }),
      h('div', { class: 'check', role: 'group', 'aria-label': 'Margin' }, 'Margin from', limit('min', 'Minimum margin in percent'), 'to', limit('max', 'Maximum margin in percent'), '%'),
      h('div', { class: 'check' }, 'Profit per day from', limit('dayProfit', 'Minimum profit per day in millions of ISK'), 'million ISK'),
      select('Sold per day', SALES_CHOICES, marginFilter.sales, (v) => { marginFilter.sales = v; refilter(); }),
      periodSelect('Sales period', data, (v) => { marginFilter.period = v; show(); }),
      traderSelect()),
    total, grid.box, archiveNote(data.archive, inJita ? undefined : `Sales history for ${station.region}`),
    h('p', { class: 'quiet small' }, `After a ${feeText(data.brokerFee)} broker fee on both orders and ${feeText(data.salesTax)} sales tax on the sale. Prices in ${station.short} from ${time(station.pricesAt)}. Buy orders in the same system or 1 jump away count too when their range reaches the station. `, feesFrom(station.short, data.standingsKnown)),
    h('p', { class: 'quiet small' }, h('span', { class: 'sign wrench' }), ` Building this item costs less than the highest buy order, with your build settings${inJita ? '' : ' and materials from Jita'}. Point at the wrench for the numbers and a button that adds the item to the build queue.`),
    h('p', { class: 'quiet small' }, `Very high margins usually come from a buy order far below what the item is worth, such as 0.01 ISK, or from a lone sell order far above it. The maximum margin hides them. Items with an open buy or sell order in ${station.short} on the Market Orders page aren’t listed. To see more, empty the margin and profit fields and pick Sells 1+ a day. ${local.note} Blueprints aren’t listed, because the app keeps no sales history for them.`));
}

// ---- Market Signals ----

const signalFilter = { station: null, text: '', status: '', sales: '1' };
/** The station picked there, or else the one from their settings */
const signalStation = () => signalFilter.station ?? me.defaultStations.station;
const SIGNALS = { low: 'Yearly Low', high: 'Yearly High' };
const signalSort = { key: 'off', down: false };

async function showSignals() {
  const station = stationNamed(signalStation()), inJita = signalStation() === JITA_STATION, place = inJita ? 'Jita' : station.short;
  const { rows, nearPct, steadyPct, minSold, salesDays, archive, fillsYear } = await pageData(`/signals?station=${station.id}`);
  const salesSpan = `Average over ${periodName(salesDays)}, across ${station.region}`;
  const columns = [
    { key: 'name', label: 'Item', value: (r) => r.name, cell: (r) => itemCell(r, r.group) },
    { key: 'game', label: 'In game', text: true, cell: (r) => marketButton(r.typeId, r.name, 'Open', { class: 'small', 'aria-label': `Open ${r.name} in the in-game market`,
      onclick: (e) => openMarket(e.currentTarget, r.typeId, r.name, showSales(r.typeId, r.name, perDay(r.dailyVolume), salesSpan, station, r.sell)) }) },
    { key: 'status', label: 'Status', text: true, value: (r) => SIGNALS[r.status], cell: (r) => h('span', { class: `signal ${r.status}` }, SIGNALS[r.status]) },
    { key: 'off', label: 'Distance', rising: true, help: `How far the ${place} price is from the yearly low or high in the Status column`, value: (r) => Math.abs(r.offPct),
      cell: (r) => Math.abs(r.offPct) < 0.05 ? `At its ${r.status}` : `${Math.abs(r.offPct).toFixed(1)}% ${r.offPct > 0 ? 'above' : 'below'}` },
    { key: 'sell', label: [`${place} price`, station.pricesAt && h('small', {}, `at ${eveClock(station.pricesAt)}`)], help: `The lowest sell order in ${station.short} when the app last read it, ${time(station.pricesAt)}. Press Open for the price right now.`, value: (r) => r.sell, cell: (r) => isk(r.sell) },
    { key: 'price', label: 'Sold for', help: `What it sold for lately across ${station.region}: the middle one of the last three daily averages`, value: (r) => r.price, cell: (r) => isk(r.price) },
    { key: 'low', label: 'Yearly low', help: 'The least it sold for in the past year, as the middle one of three daily averages in a row, so one stray cheap sale isn’t a low', value: (r) => r.low, cell: (r) => isk(r.low) },
    { key: 'high', label: 'Yearly high', help: 'The most it sold for in the past year, counted the same way. Days with odd prices, far from what it usually sold for around then, aren’t counted', value: (r) => r.high, cell: (r) => isk(r.high) },
    { key: 'last', label: 'Sold latest day', help: `Units sold across ${station.region} on the last day it sold that the app knows of`, value: (r) => r.lastVolume,
      cell: (r) => [perDay(r.lastVolume), h('small', {}, r.lastDay)] },
    { key: 'sales', label: 'Sold per day', help: salesSpan, value: (r) => r.dailyVolume, cell: (r) => perDay(r.dailyVolume) },
  ];
  const inStatus = (status) => rows.filter((r) => r.status === status).length;
  const matches = () => rows.filter((r) => (!signalFilter.status || r.status === signalFilter.status) && r.dailyVolume >= Number(signalFilter.sales) &&
    `${r.name} ${r.group}`.toLowerCase().includes(signalFilter.text.toLowerCase()));
  const loading = archive && archive.days < archive.wanted * 0.95;
  // Items count once they have a whole year, so until then there is nothing to list for a hub.
  const missing = !station.pricesAt ? `Prices in ${station.short} are still loading.`
    : loading && !inJita ? `The app has ${whole.format(archive.days)} of the past ${archive.wanted} days of sales in ${station.region}. Yearly lows and highs need the whole year${fillsYear ? ', so items show here once it has loaded' : ', and this server is set to keep less'}.`
      : loading ? 'The past year of prices is still loading. Items show here once the app has it.' : null;
  const grid = table(columns, matches(), signalSort, rows.length ? 'Nothing matches these filters.'
    : missing ? missing : `Nothing is within ${nearPct}% of its yearly low or high right now.`);
  const total = h('p', { class: 'total', role: 'status' });
  const drawTotal = () => {
    const n = matches().length;
    fill(total, h('strong', {}, whole.format(n)), n === 1 ? ' item' : ' items', n < rows.length && h('span', { class: 'quiet' }, ` of ${whole.format(rows.length)}`));
  };
  const refilter = (key, value) => { signalFilter[key] = value; grid.filter(matches()); drawTotal(); };
  drawTotal();
  fill(main,
    h('div', { class: 'page-top' }, h('h1', {}, 'Market Signals'),
      stationSelect('Station', signalStation(), (v) => { signalFilter.station = v; })),
    h('p', { class: 'quiet' }, `Every item whose ${place} price is within ${nearPct}% of its yearly low or yearly high right now.`),
    h('div', { class: 'filters' },
      h('input', { type: 'search', placeholder: 'Search items', 'aria-label': 'Search items', value: signalFilter.text, oninput: (e) => refilter('text', e.target.value) }),
      select('Status', [['', 'Low and high'], ...Object.entries(SIGNALS).map(([key, label]) => [key, `${label} (${whole.format(inStatus(key))})`])], signalFilter.status, (v) => refilter('status', v)),
      select('Sold per day', SALES_CHOICES, signalFilter.sales, (v) => refilter('sales', v))),
    total, grid.box,
    loading && rows.length > 0 && h('p', { class: 'small' }, 'The past year of prices is still loading, so items are missing.'),
    h('p', { class: 'quiet small' }, `The ${place} price is the lowest sell order from ${time(station.pricesAt)}. For a yearly high, the item must also have sold for no more than ${steadyPct}% less than that lately, because sell orders often ask more than people pay. Items within ${steadyPct}% of both their low and their high are left out, because their price was steady all year.`),
    h('p', { class: 'quiet small' }, `Items that rarely sell are left out too: those below ${minSold} a day over the last ${salesDays} days, and those that sold on fewer than half of these days. So are items that weren’t on the market a year ago. `,
      `Sales, lows and highs cover ${station.region}, the region around ${place}, up to one to three days ago. The count in the menu is for ${stationNamed(me.defaultStations.station).short}, your default station to sell at.`,
      archive ? '' : ' This server doesn’t load the history of the whole market, so only items people here own or could build are listed.'));
}

// ---- Planetary Industry ----

const colonySort = { key: 'stops', down: false };

async function showPlanets() {
  const { rows, problems } = await forThisPage(api('/planets'));
  const now = () => Date.now() + clock.ahead;
  const stopped = (x) => !x.endsAt || x.endsAt <= now();
  const extractorLine = (x) => {
    const off = stopped(x);
    return h('div', { class: 'extractor' },
      h('span', { class: 'sign-place' }, off && h('span', { class: 'sign', role: 'img', 'aria-label': 'Stopped', title: 'This extractor has stopped. Start it again in game.' })),
      x.typeId ? icon(x.typeId) : h('span', { class: 'no-icon' }),
      h('div', {}, x.hasPage ? h('a', { href: `#item/${x.typeId}` }, x.name) : x.name ?? 'Nothing picked',
        off ? h('small', { class: 'caution-text' }, x.endsAt ? `Stopped ${timeAgo(x.endsAt)}` : 'Not running')
          : h('small', { 'data-ends': x.endsAt }, `${jobTimeLeft(x.endsAt - now())} left`)),
      !off && x.startsAt && h('progress', { max: 100, value: Math.min(100, Math.max(0, (now() - x.startsAt) / (x.endsAt - x.startsAt) * 100)), 'aria-label': 'Done so far' }));
  };
  // The first extractor to stop. One that never ran comes before all others, and a colony without any last.
  const firstStop = (r) => r.extractors.length ? Math.min(...r.extractors.map((x) => x.endsAt ?? 0)) : null;
  const columns = [
    { key: 'name', label: 'Planet', value: (r) => r.name, cell: (r) => h('div', { class: 'item' }, r.typeId && icon(r.typeId),
      h('div', {}, r.name, h('small', {}, `${r.kind[0].toUpperCase()}${r.kind.slice(1)}${r.security === null ? '' : `, security ${r.security.toFixed(1)}`}`))) },
    { key: 'extractors', label: 'Extractors', text: true, cell: (r) => r.extractors.length ? r.extractors.map(extractorLine) : h('span', { class: 'quiet' }, 'None') },
    { key: 'stops', label: 'First one stops', help: 'EVE time', rising: true, value: firstStop, cell: (r) => {
      const at = firstStop(r);
      return at ? h('div', {}, eveClock(at), h('small', {}, new Date(at).toISOString().slice(0, 10))) : '–';
    } },
    { key: 'factories', label: 'Factories', value: (r) => r.factories, cell: (r) => whole.format(r.factories) },
    { key: 'level', label: 'Command Center', help: 'Upgrade level', value: (r) => r.level, cell: (r) => `Level ${r.level}` },
    { key: 'updated', label: 'Last updated', help: 'EVE only updates a colony when it is opened in the game', value: (r) => r.updatedAt,
      cell: (r) => h('span', { title: time(r.updatedAt) }, timeAgo(r.updatedAt)) },
  ];
  const needsAttention = (r) => r.extractors.some(stopped);
  // Those above the list have nothing to show yet, which isn't the same as having no colonies.
  const unread = new Set(problems && [...problems.logins.map((l) => l.name), ...problems.reading, ...problems.errors.map((e) => e.name)]);
  const people = me.characters.map((c) => {
    const colonies = rows.filter((r) => r.owner === `char:${c.id}`);
    const status = h('span'), stops = h('span');
    const extractors = colonies.flatMap((r) => r.extractors);
    const grid = colonies.length > 0 && table(columns, colonies, colonySort, '');
    const count = () => colonies.filter(needsAttention).length;
    let shown;
    /** When the next extractor stops that still runs */
    const drawStops = () => {
      const running = extractors.filter((x) => !stopped(x)).map((x) => x.endsAt);
      const next = Math.min(...running);
      const text = !extractors.length ? '' : !running.length ? ' · all extractors stopped'
        : ` · next extractor stops in ${jobTimeLeft(next - now())}, at ${time(next)}`;
      if (stops.textContent !== text) stops.textContent = text;
    };
    const draw = () => {
      drawStops();
      const n = count();
      if (n === shown) return;
      if (shown !== undefined) grid.filter(colonies);
      shown = n;
      fill(status, !colonies.length ? h('span', { class: 'quiet' }, 'No colonies') : n ? h('span', { class: 'with-sign caution-text' }, cautionSign(), `${plural(n, 'planet')} need${n === 1 ? 's' : ''} attention`) : h('span', { class: 'quiet' }, 'Nothing needs attention'));
    };
    draw();
    return { c, colonies, grid, status, stops, count, draw };
  }).filter((p) => p.colonies.length || !unread.has(p.c.name)).sort((a, b) => b.count() - a.count() || b.colonies.length - a.colonies.length || a.c.name.localeCompare(b.c.name));
  const line = ({ c, colonies, stops }) => h('span', {}, h('strong', {}, c.name), colonies.length > 0 && h('small', {}, plural(colonies.length, 'planet'), stops));

  fill(main,
    h('h1', {}, 'Planetary Industry'),
    h('p', { class: 'quiet' }, 'How many planets of each character have an extractor that stopped, and when the next one stops. Open a character to see its planets.'),
    problems && readProblems(problems, 'colonies'),
    h('div', { class: 'breakdown structures' }, people.map((p) => fold(`planets/${p.c.id}`, line(p), p.status, p.grid ? p.grid.box : h('div', { class: 'empty' }, 'No planetary colonies.')))),
    h('p', { class: 'quiet small' }, 'EVE only updates a colony when you open it in the game. The time an extractor stops is set when you start it, so that stays right until you change it. The app can’t tell whether factories have run out of materials or storage is full.'));

  tickPage = () => {
    for (const p of people) p.draw();
    for (const el of main.querySelectorAll('[data-ends]')) {
      const text = `${jobTimeLeft(el.dataset.ends - now())} left`;
      if (el.textContent !== text) el.textContent = text;
    }
  };
}

// ---- Invention: Recommended Jobs ----

const inventionFilter = { text: '', job: '', buy: false, sales: '1', period: '30' };
const inventionSort = { key: 'jobProfit', down: true };
const INVENTION_JOBS = { build: 'Build', invent: 'Invent' };
const plural = (n, one, many = `${one}s`) => `${whole.format(n)} ${n === 1 ? one : many}`;

/** How the ways to invent one item compare, cheapest first. */
const decryptorTable = (r) => h('table', {},
  h('thead', {}, h('tr', {}, ['Decryptor', 'Chance', 'Runs', 'ME', 'Cost each', 'Profit each', 'Profit per job'].map((label) => h('th', { scope: 'col' }, label)))),
  h('tbody', {}, r.ways.map((w) => h('tr', {}, [w.decryptor ?? 'None', `${(w.chance * 100).toFixed(0)}%`, whole.format(w.runs), w.me, isk(w.buildCost), signed(w.profit), signed(w.jobProfit)].map((text) => h('td', {}, text))))));

/** How many of something pay for a blueprint original, at this profit for one. Null when they never do, or it isn't known. */
const paysBack = (price, profit) => price === null || !(profit > 0) ? null : Math.ceil(price / profit);

/** Whether someone has all blueprints an invention needs: the Tech I one, and those of the parts that are cheaper to build */
function needsNote({ needs }) {
  const missing = needs.filter((n) => !n.have), one = needs.length === 1;
  const text = missing.length ? [cautionSign(), one ? ' No Tech I blueprint' : ` ${missing.length} of ${needs.length} blueprints missing`]
    : one ? '✓ Tech I blueprint present' : `✓ All ${needs.length} blueprints present`;
  const list = (title, some) => some.length > 0 && h('p', {}, h('strong', {}, `${title}: `), some.map((n) => n.name).join(', '));
  return withCard(h('div', { class: `needs-note more-places ${missing.length ? 'caution-text' : 'good'}`, tabIndex: 0, 'aria-describedby': 'hover-card' }, text),
    () => [list('Missing', missing), list('Present', needs.filter((n) => n.have)),
      h('p', { class: 'quiet' }, one ? 'The parts are bought, so they need no blueprints.' : 'The Tech I blueprint, and those of the parts that are cheaper to build than to buy. A copy counts too, however few runs it has left.')]);
}

async function showInventionJobs() {
  const data = await pageData(`/invention?owner=${owner}&period=${inventionFilter.period}${inventionFilter.buy ? '&buy=1' : ''}`);
  const { period, rows } = data;
  const colored = (n, text) => h('span', { class: n < 0 ? 'bad' : n > 0 ? 'good' : '' }, text);
  const from = (r) => r.job === 'invent' ? `from ${r.source}`
    : r.original ? `${plural(r.prints, 'original')} · ME ${r.me}` : `${plural(r.prints, 'copy', 'copies')}, ${plural(r.runsLeft, 'run')} · ME ${r.me}`;
  const usual = 'The Jita price is more than 10 times what people have paid this month, so the profit counts with the usual price.';
  const columns = [
    { key: 'name', label: 'Tech II item', value: (r) => r.name, cell: (r) => itemCell(r, r.group) },
    { key: 'job', label: 'Job', help: 'Build with a Tech II blueprint you have, or invent one from a Tech I original', text: true, value: (r) => INVENTION_JOBS[r.job],
      cell: (r) => h('div', {}, h('strong', { class: r.job === 'build' ? 'build' : 'buy' }, INVENTION_JOBS[r.job]), h('small', { class: 'print-name', title: from(r) }, from(r)),
        r.job === 'invent' && needsNote(r),
        r.job === 'build' && queueCell({ queued: r.queued, original: r.original, count: r.prints }, r.name, { blueprintId: r.blueprintId, best: { original: r.original, me: r.me } }, r, 'Add to build queue'),
        // Without a source, a row to build is invented from a Tech I blueprint they have, if any
        inventButton({ blueprintId: r.blueprintId, sourceId: r.sourceId }, r.name)) },
    { key: 'jobProfit', label: 'Profit per job', help: 'Profit on everything one blueprint copy makes. For a Tech II original, on the job size from Settings.', value: (r) => r.jobProfit,
      cell: (r) => h('div', {}, colored(r.jobProfit, signed(r.jobProfit)), h('small', {}, plural(r.units, 'unit'))) },
    inventionFilter.buy && { key: 'original', label: 'Original', help: 'What NPCs sell the Tech I original for, and how many of these jobs pay for it. Its price isn’t in the profit.', rising: true,
      value: (r) => !r.buyOriginal ? 0 : paysBack(r.originalPrice, r.jobProfit),
      cell: (r) => !r.buyOriginal ? h('span', { class: 'quiet' }, r.job === 'build' ? 'Not needed' : 'You have it')
        : r.originalPrice === null ? h('span', { class: 'quiet' }, 'Price not known') : h('div', {}, isk(r.originalPrice), h('small', {}, paysBack(r.originalPrice, r.jobProfit) === null ? 'Doesn’t pay back' : `Paid by ${plural(paysBack(r.originalPrice, r.jobProfit), 'job')}`)) },
    { key: 'profit', label: 'Profit each', help: 'After sales tax and broker fee', value: (r) => r.profit, cell: (r) => colored(r.profit, signed(r.profit)) },
    { key: 'margin', label: 'Margin', help: 'Profit as a share of the cost', value: (r) => r.margin, cell: (r) => colored(r.margin, percent(r.margin)) },
    { key: 'sales', label: 'Sold per day', help: period === 1 ? 'On the latest day EVE has published, across The Forge region' : `Average over ${periodName(period)}, across The Forge region`, value: (r) => r.dailyVolume,
      cell: (r) => perDay(r.dailyVolume) },
    { key: 'invention', label: 'Invention cost', help: 'What one successful copy costs on average, failed attempts included', value: (r) => r.job === 'build' ? 0 : r.copyCost,
      cell: (r) => r.job === 'build' ? h('span', { class: 'quiet', title: 'You already have this blueprint' }, 'None')
        : r.copyCost === null ? h('span', { class: 'quiet', title: 'A datacore has no Jita price right now' }, 'No datacore price')
          : h('div', { title: r.skills?.map((s) => `${s.name}: ${s.missing ? `${s.has}, too low to start` : s.has}`).join('\n') }, isk(r.copyCost), h('small', {}, `${(r.chance * 100).toFixed(0)}% chance`),
            r.skills?.some((s) => s.missing) && h('small', { class: 'lacking' }, 'Skill missing')) },
    { key: 'decryptor', label: 'Decryptor', help: 'The best one: it makes each item cheapest. Point at it to compare them all.', text: true, value: (r) => r.job === 'build' ? null : r.decryptor ?? 'None',
      cell: (r) => !r.ways?.length ? h('span', { class: 'quiet' }, '–')
        : withCard(h('div', { class: 'more-places decryptor', tabIndex: 0, 'aria-describedby': 'hover-card' }, r.decryptor ?? 'None', h('small', {}, `${plural(r.runs, 'run')} · ME ${r.me}`)), () => decryptorTable(r)) },
    { key: 'cost', label: 'Cost each', help: 'For one unit: materials, job fee and invention', value: (r) => r.buildCost, cell: (r) => r.buildCost === null ? costCell(r) : isk(r.buildCost) },
    { key: 'jita', label: 'Jita price', help: 'For one unit', value: (r) => r.jita,
      cell: (r) => r.usualPrice === null ? priceCell(r) : h('div', { title: usual }, isk(r.jita), h('small', {}, `usually ${isk(r.usualPrice)}`)) },
  ].filter(Boolean);
  if (!columns.some((c) => c.key === inventionSort.key)) Object.assign(inventionSort, { key: 'jobProfit', down: true });
  const chosen = () => rows.filter((r) => (!inventionFilter.job || r.job === inventionFilter.job) &&
    `${r.name} ${r.group} ${r.source ?? ''}`.toLowerCase().includes(inventionFilter.text.toLowerCase()));
  // Without a figure the sales history hasn't loaded yet, which doesn't make it a slow seller.
  const matches = () => chosen().filter((r) => !inventionFilter.sales || (r.dailyVolume === null ? inventionFilter.sales === '1' : r.dailyVolume >= Number(inventionFilter.sales)));
  const grid = table(columns, matches(), inventionSort, rows.length ? 'Nothing matches these filters.'
    : 'No Tech II blueprints, and no Tech I originals that something can be invented from. Blueprints appear here after the first sync, which you can check under Characters.');
  grid.box.classList.add('tight');
  const total = h('p', { class: 'total', role: 'status' });
  const drawTotal = () => {
    const list = matches(), slow = chosen().length - list.length;
    fill(total, h('strong', {}, plural(list.length, 'job')), `, ${whole.format(list.filter((r) => r.profit > 0).length)} with a profit`,
      slow > 0 && h('span', { class: 'quiet' }, `, leaving out ${whole.format(slow)} that ${slow === 1 ? 'sells' : 'sell'} too slowly`));
  };
  const refilter = () => { grid.filter(matches()); drawTotal(); };
  drawTotal();

  fill(main,
    h('h1', {}, 'Recommended Jobs'),
    h('p', { class: 'quiet' }, 'The Tech II blueprints you have, next to what you could invent from your Tech I originals, most profitable job first.',
      inventionFilter.buy && ' Originals you’d have to buy are included. Their price isn’t in the profit, but shows next to it, with how many jobs pay for it.'),
    h('div', { class: 'filters' },
      h('input', { type: 'search', placeholder: 'Search items or blueprints', 'aria-label': 'Search items or blueprints', value: inventionFilter.text,
        oninput: (e) => { inventionFilter.text = e.target.value; refilter(); } }),
      select('Whose blueprints', ownerOptions(), owner, (v) => { owner = v; assetFilter.location = ''; show(); }),
      select('Job', [['', 'Build and invent'], ['build', 'Build: Tech II I have'], ['invent', 'Invent: from Tech I originals']], inventionFilter.job,
        (v) => { inventionFilter.job = v; refilter(); }),
      periodSelect('Sales period', data, (v) => { inventionFilter.period = v; show(); }),
      select('Sold per day', [['', 'Any sales'], ...SALES_CHOICES], inventionFilter.sales, (v) => { inventionFilter.sales = v; refilter(); }),
      h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: inventionFilter.buy,
        onchange: (e) => { inventionFilter.buy = e.target.checked; show(); } }), 'Include originals I’d have to buy'),
      traderSelect()),
    total, grid.box, archiveNote(data.archive),
    h('p', { class: 'quiet small' }, 'A Tech II copy you already have counts as free here, because what it took to invent is spent either way. What To Build counts what a new one costs, unless you turned that off in Settings, so its profits are lower. ',
      `Inventing counts datacores, copying and job fees, with ${data.inventor ? `the skills of ${data.inventor}. Point at an invention cost to see them. ` : `every invention skill at level ${data.inventionSkill}, from your settings. `}`,
      `It uses the decryptor that makes each item cheapest, or none if that is cheaper. Point at the decryptor to compare them all, because one with more runs can earn more per job.`),
    feesNote(), assumptions(data.facilities));
}

// ---- Invention: T2 BPC Stock ----

const stockFilter = { text: '', profit: false, sales: '', period: '30' };
const stockSort = { key: 'totalProfit', down: true };

async function showBpcStock() {
  const data = await pageData(`/bpc-stock?owner=${owner}&${placesAsked()}&period=${stockFilter.period}`);
  const { period, rows } = data, { station, from, place, unread } = pickedPlaces();
  const owners = new Map(ownerOptions());
  const colored = (n, text) => h('span', { class: n < 0 ? 'bad' : n > 0 ? 'good' : '' }, text);
  const usual = `The ${place} price is more than 10 times what people have paid this month, so the profit counts with the usual price.`;
  const columns = [
    { key: 'name', label: 'Tech II item', value: (r) => r.name, cell: (r) => itemCell(r, r.group, { print: r.blueprintId }) },
    { key: 'copies', label: 'Copies', help: 'Copies that are alike and in the same place share a row', value: (r) => r.count, cell: (r) => h('div', {}, plural(r.count, 'copy', 'copies'), h('small', {}, `ME ${r.me} · TE ${r.te}`)) },
    { key: 'runs', label: 'Runs', help: 'Of all copies in the row together', value: (r) => r.runs, cell: (r) => whole.format(r.runs) },
    { key: 'totalProfit', label: 'Total profit', help: 'Profit on everything the copies in this row can make', value: (r) => r.totalProfit,
      cell: (r) => h('div', {}, colored(r.totalProfit, signed(r.totalProfit)), h('small', {}, plural(r.units, 'unit'))) },
    { key: 'profit', label: 'Profit each', help: 'After sales tax and broker fee', value: (r) => r.profit, cell: (r) => colored(r.profit, signed(r.profit)) },
    { key: 'margin', label: 'Margin', help: 'Profit as a share of the cost', value: (r) => r.margin, cell: (r) => colored(r.margin, percent(r.margin)) },
    { key: 'cost', label: 'Cost each', help: `Materials from ${from.short} and the job fee, for one unit. The copy counts as free.`, value: (r) => r.buildCost,
      cell: (r) => costCellAt(r, from) },
    { key: 'jita', label: `${place} price`, help: 'What one unit sells for', value: (r) => r.jita,
      cell: (r) => r.usualPrice === null ? priceCell(r, place) : h('div', { title: usual }, isk(r.jita), h('small', {}, `usually ${isk(r.usualPrice)}`)) },
    { key: 'sales', label: 'Sold per day', help: `${period === 1 ? 'On the latest day the app has' : `Average over ${periodName(period)}`}, across ${station.region}`, value: (r) => r.dailyVolume, cell: (r) => perDay(r.dailyVolume) },
    { key: 'location', label: 'Location', help: 'Where the copies are, and whose they are', text: true, value: (r) => r.place, cell: (r) => h('div', { class: 'place', title: r.place }, r.place, r.container && h('small', { title: r.container.type }, `in ${r.container.name ?? r.container.type}`),
      owner === 'all' && h('small', { title: owners.get(r.owner) }, ownerName(owners, r.owner)[0])) },
    { key: 'queue', label: 'Build Queue', text: true, cell: (r) => queueCell(r, r.name) },
  ];
  // Copies without a sales figure stay in, unless someone asks for a number of sales.
  const matches = () => unread ? [] : rows.filter((r) => (!stockFilter.profit || r.profit > 0) && (!stockFilter.sales || r.dailyVolume >= Number(stockFilter.sales)) &&
    `${r.name} ${r.group} ${r.place} ${r.container?.name ?? ''}`.toLowerCase().includes(stockFilter.text.toLowerCase()));
  const grid = table(columns, matches(), stockSort, unread ? `Prices in ${unread.short} are still loading. This page updates by itself.`
    : rows.length ? 'Nothing matches these filters.' : 'No Tech II blueprint copies. They appear here after the first sync, which you can check under Characters.');
  grid.box.classList.add('tight', 'blueprints');
  const total = h('p', { class: 'total', role: 'status' });
  const drawTotal = () => {
    const list = matches(), sum = (of, key) => of.reduce((n, r) => n + r[key], 0), gains = list.filter((r) => r.profit > 0), unpriced = list.filter((r) => r.profit === null);
    fill(total, h('strong', {}, plural(sum(list, 'count'), 'copy', 'copies')), ` with ${plural(sum(list, 'runs'), 'run')}. Building the profitable ones earns `, h('strong', {}, isk(sum(gains, 'totalProfit'))),
      unpriced.length > 0 && h('span', { class: 'quiet' }, `, leaving out ${plural(sum(unpriced, 'count'), 'copy', 'copies')} without a known profit`));
  };
  const refilter = () => { grid.filter(matches()); drawTotal(); };
  drawTotal();

  fill(main,
    h('div', { class: 'page-top' }, h('h1', {}, 'T2 BPC Stock'), placeSelects()),
    h('p', { class: 'quiet' }, 'The Tech II blueprint copies you own, and what building with them earns at current prices.'),
    h('div', { class: 'filters' },
      h('input', { type: 'search', placeholder: 'Search items or locations', 'aria-label': 'Search items or locations', value: stockFilter.text,
        oninput: (e) => { stockFilter.text = e.target.value; refilter(); } }),
      select('Whose blueprints', ownerOptions(), owner, (v) => { owner = v; assetFilter.location = ''; show(); }),
      periodSelect('Sales period', data, (v) => { stockFilter.period = v; show(); }),
      select('Sold per day', [['', 'Any sales'], ...SALES_CHOICES], stockFilter.sales, (v) => { stockFilter.sales = v; refilter(); }),
      h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: stockFilter.profit,
        onchange: (e) => { stockFilter.profit = e.target.checked; refilter(); } }), 'Only with a profit'),
      traderSelect()),
    !unread && total, grid.box, archiveNote(data.archive, place === 'Jita' ? undefined : `Sales history for ${station.region}`),
    h('p', { class: 'quiet small' }, `A copy you have counts as free, because what it took to invent is spent either way. Total profit is for selling everything at today’s price, so it can be too high for items that sell slowly. ${materialsNote(data, from)} What it costs to move anything isn’t included.`),
    feesNote(data, station.short, data.standingsKnown),
    assumptions(data.facilities, undefined, pricesFrom({ station, from })));
}

// ---- Build Queue ----

/**
 * Adds a blueprint to the build queue. what: { itemId } for one they have, { blueprintId } for one they still have to get, or { blueprintId, best }
 * for the best one that isn't queued yet of whoever is picked on the page, or of whose. best: { original, me } when only those will do, or {}
 */
const queueButton = (what, name, { label = 'Add to build queue', onadded = () => {} } = {}) => h('button', { type: 'button', class: 'small', 'aria-label': `Add ${name} to the build queue`, onclick: async (e) => {
  const button = e.currentTarget, { whose = owner, ...asked } = what;
  button.disabled = true;
  try {
    const job = await api(`/queue${what.best ? `?owner=${whose}` : ''}`, { method: 'POST', body: JSON.stringify(asked) });
    kept.clear(); // pages show how many are queued
    notify(`Added ${job.name}, ${plural(job.runs, 'run')}, to the build queue. `, h('a', { href: '#queue' }, 'Open Build Queue'));
    onadded();
    refreshMenu();
  } catch (err) { if (me) notify(err.message); } finally { button.disabled = false; }
} }, label);

/** The same button for a row of blueprints that are alike, with how many of them are queued. what: see queueButton. listed: the row to keep the new count in, so sorting keeps it */
function queueCell(row, name, what = { itemId: row.itemId }, listed = row, label = 'Add to queue') {
  let { queued } = row;
  const note = h('small', { class: 'quiet' });
  const draw = () => { note.textContent = !queued ? '' : row.original ? 'In queue' : `${whole.format(queued)} of ${whole.format(row.count)} in queue`; };
  draw();
  return h('div', {}, queueButton(what, name, { label, onadded: () => { queued = listed.queued = row.original ? 1 : queued + 1; draw(); } }), note);
}

/** Brings the counts in the menu up to date. If this fails, the next round of the timers does it. */
const refreshMenu = () => api('/me').then((m) => { setClock(m); drawTimers(); }).catch(() => {});

/** The switches for the whole queue, and where this browser remembers each. */
const QUEUE_SWITCHES = {
  optimal: { saved: 'queue-make-all', label: 'Optimal Profit', help: 'Builds, reacts or buys each part so the whole build costs the least, as if you had every blueprint and skill and nothing in your hangars. Without it, only parts whose blueprint you have are made.' },
  buyReactions: { saved: 'queue-buy-reactions', label: 'Force Buy Reactions', help: 'Buys everything that comes from a reaction, and finds the cheapest way to build the rest' },
};
const queueView = Object.fromEntries(Object.entries(QUEUE_SWITCHES).map(([key, { saved }]) => [key, localStorage.getItem(saved) === '1']));
const queueSwitch = (key) => {
  const { saved, label, help } = QUEUE_SWITCHES[key];
  return h('label', { class: 'check', title: help }, h('input', { type: 'checkbox', checked: queueView[key], onchange: (e) => {
    queueView[key] = e.target.checked;
    localStorage.setItem(saved, e.target.checked ? '1' : '0');
    show();
  } }), label);
};
// The jobs that are folded up to one line, kept in this browser
function jobFolds(saved) {
  const folded = new Set(JSON.parse(localStorage.getItem(saved) ?? '[]'));
  const fold = (ids, on) => {
    for (const id of ids) folded[on ? 'add' : 'delete'](id);
    localStorage.setItem(saved, JSON.stringify([...folded]));
  };
  return { has: (id) => folded.has(id), fold,
    /** Forgets jobs that are gone */
    keep: (jobs) => fold([...folded].filter((id) => !jobs.some((j) => j.id === id)), false) };
}
const buildFolds = jobFolds('queue-folded'), inventionFolds = jobFolds('invention-queue-folded');
/** The arrow that folds a job up to one line, and what draws its panel that way. panel: gives the panel, which is made later. */
function jobFolder(folds, id, name, panel, what) {
  const button = h('button', { type: 'button', class: 'fold-job', 'aria-label': `Steps and costs of ${name}`, 'aria-controls': `job-${id}`, onclick: () => {
    folds.fold([id], !folds.has(id));
    draw();
  } });
  const draw = () => {
    const folded = folds.has(id);
    panel().classList.toggle('folded', folded);
    button.setAttribute('aria-expanded', String(!folded));
    button.title = folded ? `Expand this ${what}` : `Collapse this ${what}`;
  };
  return { button, draw };
}
const foldAll = (folds, jobs, redraw) => jobs.length > 1 && h('div', { class: 'fold-all' }, [['Collapse all', true], ['Expand all', false]].map(([label, folded]) =>
  h('button', { type: 'button', class: 'small', onclick: () => { folds.fold(jobs.map((j) => j.id), folded); redraw().catch((err) => { if (me && !(err instanceof LeftPage)) notify(err.message); }); } }, label)));
/** The fields at the top of a job. onchange gets what was typed */
const placeField = (label, value, about, placeholder, onchange) => h('label', { class: 'check build-at' }, label, h('input', { type: 'text', list: 'build-places', value: value ?? '', 'data-saved': value ?? '', placeholder, maxLength: 200, autocomplete: 'off', 'aria-label': about,
  onchange: (e) => onchange(e.target.value) }));
/** Picks the industry setup of a job. Nothing to pick while there is only one. */
const setupField = (setups, job, onchange) => setups.length > 1 && h('label', { class: 'check', title: 'Moves this job to the stations of that setup, and counts with its structures, rigs and taxes.' }, 'Setup',
  select(`Industry setup for ${job.name}`, setups.map((x) => [String(x.id), x.name]), String(job.setup), (v) => onchange({ setup: Number(v) })));
function shippingField(cost, name, onchange) {
  const shipping = cost ? whole.format(cost) : '';
  return h('label', { class: 'check', title: 'For the whole job, however many runs. You can type 25,000,000 or 25m' }, 'Shipping cost', h('input', { type: 'text', class: 'shipping-cost', value: shipping, 'data-saved': shipping, placeholder: '0', maxLength: 30, autocomplete: 'off', 'aria-label': `Shipping cost of ${name} in ISK`,
    onchange: (e) => onchange(e.target.value) }), 'ISK');
}
const stockField = (checked, name, title, onchange) => h('label', { class: 'check', title },
  h('input', { type: 'checkbox', checked, 'aria-label': `Use items already in hangar for ${name}`, onchange: (e) => onchange(e.target.checked) }), 'Use Items Already In Hangar');
const buyList = (items) => h('div', { class: 'scroll' }, h('table', {}, headRow('Material', 'To buy', 'Volume', 'Each', 'Total'),
    h('tbody', {}, items.map((b) => h('tr', {}, h('td', {}, itemCell(b, buyNote(b, b.buy))), h('td', {}, whole.format(b.buy)), volumeCell(b), h('td', {}, isk(b.each)), h('td', {}, isk(b.total)))))));
/** The total of what a queue still has to buy, and the list of it */
const shoppingPanel = (shopping, key, ore) => shopping.length > 0 && h('div', { class: 'breakdown queue-list' },
  h('div', { class: 'step-line' }, h('p', { class: 'total' }, 'Still to buy for the whole queue: ', h('strong', {}, `${isk(shopping.reduce((sum, b) => sum + (b.total ?? 0), 0))} ISK`), ', ', volumeToBuy(shopping), ' to ship'), copyButton('shopping list for the whole queue', multibuy(shopping), 'Copy for Multibuy')),
  fold(key, h('span', {}, `Shopping list (${shopping.length})`), isk(shopping.reduce((sum, b) => sum + (b.total ?? 0), 0)), buyList(shopping)), ore);
const percentOf = (n) => `${Number((n * 100).toFixed(1))}%`;
const unitsOf = (items) => items.map((g) => `${whole.format(g.units)} ${g.name}`).join(', ');
/** What to know about something to buy: what a compressed ore gives, or where the price comes from */
const buyNote = (b, units) => b.gives ? `${percentOf(b.share)} gives ${unitsOf(b.gives)}` : supplyNote(b, units);
/** What compressed ore does to a list to buy. used: whether it is in the list, or this only tells what it would save. key: for its fold */
function oreNote(ore, used, key) {
  if (!ore?.yields) return used && h('p', { class: 'quiet small' }, 'No compressed ore for these minerals is for sale where materials come from.');
  const [low, high] = ore.yields.map(percentOf);
  const whose = h('p', { class: 'quiet small' }, `Reprocessing gives ${low === high ? low : `${low} to ${high}, depending on the ore`}, with ${ore.refiner ? `the skills of ${ore.refiner}` : 'the skill level'} and where your `, h('a', { href: '#settings' }, 'Settings'), ' say you reprocess it.');
  if (!ore.ores.length) return used && [h('p', { class: 'small' }, 'The minerals cost less than compressed ore right now, so they are bought as they are.'), whose];
  if (!used) return h('p', { class: 'advice small' }, `With “Use Compressed Ores” on, this would cost about ${isk(ore.saved)} less.`);
  return fold(key, h('span', {}, 'Compressed ore'), h('span', { class: 'good' }, `Saves ${isk(ore.saved)} (${percentOf(ore.saved / ore.before)})`), [
    sumList([['The minerals', isk(ore.before)], ['Ore, and the minerals still to buy', isk(ore.total - ore.tax)], ['Reprocessing tax', isk(ore.tax)]]),
    h('p', { class: 'small' }, `${cubic([...ore.ores, ...ore.minerals].reduce((sum, i) => sum + (i.volume ?? 0), 0))} to ship instead of ${cubic(ore.volumeBefore)}.`),
    ore.spare.length > 0 && h('p', { class: 'small' }, `Left over, and not counted as worth anything: ${unitsOf(ore.spare)}.`), whose]);
}
/** The box for the whole queue. It is half ticked when only some jobs use ore, and leaves jobs alone whose materials are bought. */
function oreSwitch(jobs, onchange) {
  const open = jobs.filter((j) => !j.finished && !j.done.includes('buy')), on = open.filter((j) => j.useOre).length;
  return h('label', { class: 'check', title: 'Buys compressed ore to reprocess when that costs less than the minerals. This sets the box of every job, except those whose materials you ticked as bought.' },
    h('input', { type: 'checkbox', checked: open.length > 0 && on === open.length, indeterminate: on > 0 && on < open.length, disabled: !open.length, onchange: (e) => onchange(e.target.checked) }), 'Use Compressed Ores');
}
const placeList = (places) => h('datalist', { id: 'build-places' }, Object.values(places).sort((a, b) => a.localeCompare(b)).map((name) => h('option', { value: name })));
const sayUnticked = (names) => notify(`There is more to buy for ${names.join(' and ')} now, so “Buy what you’re missing” isn’t ticked any more.`);
const queueSeen = new Set(); // the jobs that were drawn before, so a new one can start unfolded
const buildTime = (seconds) => seconds === null ? null : jobTimeLeft(seconds * 1000);
const NO_PRINT = { market: 'No blueprint original present', contract: 'No blueprint copy present', unknown: 'No blueprint present, and nobody sells one right now', invention: 'No invented blueprint copy present' };
const noPrint = (source) => NO_PRINT[source] ?? 'No blueprint present';
const multibuy = (items) => items.filter((i) => i.buy > 0).map((i) => `${i.name} ${i.buy}`).join('\n');
/** How much room everything to buy takes, for shipping it. */
const volumeToBuy = (items) => {
  const unknown = items.filter((i) => i.volume === null).length;
  return [h('strong', {}, cubic(items.reduce((sum, i) => sum + (i.volume ?? 0), 0))), unknown > 0 && ` without ${plural(unknown, 'item')} of unknown volume`];
};
const AT_JITA = 'At Jita price';
const volumeCell = (i) => h('td', {}, i.volume === null ? '–' : i.volume ? cubic(i.volume) : h('span', { class: 'quiet' }, '–'));
const headRow = (...labels) => h('thead', {}, h('tr', {}, labels.map((label, i) => h('th', { scope: 'col', class: i === 0 && 'text' }, label))));

const hangarsPopup = h('div', { class: 'popup places-popup', role: 'dialog', 'aria-labelledby': 'places-title', popover: 'auto' });
document.body.append(hangarsPopup);
window.addEventListener('hashchange', () => hangarsPopup.hidePopover());

const CANT_USE = { ship: 'move it out of the ship', assembled: 'repackage it first', loose: 'move it to a hangar' };
/** Whose hangar something is in, and the container there */
function hangarText(w) {
  const hangar = w.owner.startsWith('char:') ? 'Personal hangar' : w.hangar ? hangarName(w.owner, w.hangar) : w.hangar === 0 ? 'Outside the corporation hangars' : 'Corporation';
  return `${(new Map(ownerOptions()).get(w.owner) ?? 'Unknown owner').replace(' (corporation)', '')} · ${hangar}${w.container ? ` · in ${w.container}` : ''}`;
}

/** A button that shows where else there is some of what a job needs, and how much. items: { name, needed, there, elsewhere: [{ location, units, and the hangar if known }] } */
function elsewhereButton(label, items, places, props) {
  const total = (list) => whole.format(list.reduce((sum, e) => sum + e.units, 0));
  const show = () => {
    fill(hangarsPopup, h('h2', { id: 'places-title' }, 'Available in other locations'), items.map((m) => [
      h('h3', {}, `${m.name}${m.copies ? ' copies' : ''}`), h('p', { class: 'quiet small' }, `${whole.format(m.needed)}${m.copies ? ' runs' : ''} needed, ${whole.format(m.there)} where the job is, ${total(m.elsewhere)} in other locations`),
      h('table', {}, h('tbody', {}, [...Map.groupBy(m.elsewhere, (e) => e.location)].map(([location, here]) => [here.reduce((sum, e) => sum + e.units, 0), location, here]).sort((a, b) => b[0] - a[0])
        .map(([units, location, here]) => h('tr', {}, h('td', {}, places[location] ?? 'In space or an unknown place',
          here.filter((e) => e.owner).map((e) => h('small', {}, `${whole.format(e.units)} · ${hangarText(e)}${e.problem ? ` (${CANT_USE[e.problem]})` : ''}`))), h('td', {}, h('strong', {}, whole.format(units)))))))]),
    // Without hangars it comes from the plan, which has already given other jobs their share.
    h('p', { class: 'quiet small' }, items[0].elsewhere[0].owner ? 'Other jobs can need some of this too.' : 'What other jobs take is already left out.'),
    h('button', { type: 'button', autofocus: true, onclick: () => hangarsPopup.hidePopover() }, 'Close'));
    hangarsPopup.showPopover();
  };
  return h('button', { type: 'button', class: 'elsewhere', 'aria-haspopup': 'dialog', onclick: show, ...props }, label);
}
const locationsOf = (m) => new Set(m.elsewhere.map((e) => e.location)).size;

/** How many of something are at other places than where a job is built. Press it for where. */
const elsewhereCell = ({ name, needed, held, elsewhere }, places) => h('td', {}, !elsewhere.length ? h('span', { class: 'quiet' }, '–')
  : elsewhereButton(whole.format(elsewhere.reduce((sum, e) => sum + e.units, 0)), [{ name, needed, there: held, elsewhere }], places, { 'aria-label': `${name} in other locations` }));

/** at: the place that was checked, if it wasn't everywhere. reactAt: where the reactions are run, if that is another one. own: whether the job uses what they have */
const buyTable = (items, at, reactAt, own, places) => h('div', { class: 'scroll' }, h('table', {}, headRow('Material', 'Needed', ...(!own ? [] : at ? ['There', 'Elsewhere'] : ['You have']), 'To buy', 'Volume to buy', 'Each', 'Total'),
  h('tbody', {}, items.map((b) => h('tr', {}, h('td', {}, itemCell(b, [b.forInvention && `For inventing${b.inventPlace && b.inventPlace !== at ? ` at ${b.inventPlace}` : ''}`, b.toReact > 0 && `${b.toReact < b.buy ? `${whole.format(b.toReact)} of what to buy` : 'What to buy'} goes to ${reactAt}`, supplyNote(b, b.buy || b.needed)].filter(Boolean).join(' · '))), h('td', {}, whole.format(b.needed)),
    own && h('td', { class: !b.buy && 'good' }, whole.format(b.held)), own && at && elsewhereCell(b, places), h('td', {}, b.buy ? h('strong', {}, whole.format(b.buy)) : h('span', { class: 'good' }, 'Have it all')), volumeCell(b),
    h('td', {}, isk(b.each)), h('td', {}, isk(b.total)))))));

/** Says how to get a blueprint someone doesn't have, one line per thing to do. */
function getBlueprint(b) {
  if (b.source === 'invention' && b.from) {
    const attempts = plural(b.attempts, 'attempt');
    return [
      b.relic ? `Buy ${whole.format(b.attempts)} × ${b.from}. They are in the materials below.`
        : b.readyCopies ? `Use the copies you have of the ${b.from}: ${plural(b.attempts, 'run')}.`
          : [!b.original && `Buy the original ${b.from}. Its price isn’t included. `, `Copy the ${b.from}: ${plural(b.attempts, 'run')} in total, one for each attempt.`],
      `Invent the ${b.name}${b.decryptor ? ` with the ${b.decryptor} decryptor` : ', without a decryptor'}. Expect about ${attempts} at a ${(b.chance * 100).toFixed(0)}% chance, for ${plural(b.copies, 'copy', 'copies')} of ${plural(b.runsEach, 'run')} at ME ${b.me}.`,
    ];
  }
  return [{ market: `Buy the original ${b.name}. Its price isn’t included.`, contract: `Buy a copy of the ${b.name} from a public contract. The cheapest price is included.`,
    invention: `Invent the ${b.name}. Something it takes has no price right now, so the cost isn’t known.` }[b.source] ?? `Find a copy of the ${b.name}. Neither the market nor a public contract sells one right now.`];
}

const cautionSign = () => h('span', { class: 'sign', 'aria-hidden': 'true' });
// Where to get a blueprint, and whether that is in the cost
const GET_PRINT = { market: ['Buy the original', 'price not included in the cost'], contract: ['Buy a copy from a public contract', 'cheapest price included in the cost'],
  invention: ['Invent it', 'included in the cost'], unknown: ['Not sold anywhere right now', 'cost not known'] };
/** Warns about the blueprints a job needs and they don't have. Ticking the step one is for takes it off. */
function lackingPrints(job) {
  const lacking = job.finished ? [] : job.lacking.filter((l) => !job.done.includes(l.step));
  // One can be needed both to invent from and to make a part.
  const names = new Set(lacking.map((l) => l.name));
  const groups = Map.groupBy(lacking.filter((l, n) => lacking.findIndex((other) => other.name === l.name) === n), (l) => {
    const [how, cost] = GET_PRINT[l.source] ?? GET_PRINT.unknown;
    // Inventing only counts what copying costs, not the blueprint that is copied.
    return `${how} (${l.use === 'invent' ? GET_PRINT.market[1] : cost})`;
  });
  const about = (l) => [l.use === 'invent' && 'to invent from', l.copyRuns > 0 && `your copies have ${plural(l.copyRuns, 'run')}, this takes ${whole.format(l.runs)}`].filter(Boolean).join(', ');
  // Their ME comes from the settings, and a new original has none.
  const guessed = lacking.filter((l) => l.use !== 'invent' && l.source === 'market' && l.me > 0);
  return names.size > 0 && h('div', { class: 'caution' }, cautionSign(), ' ', h('strong', {}, `You don’t have ${names.size === 1 ? 'a blueprint' : `${names.size} blueprints`} this job needs`),
    h('ul', {}, [...groups].map(([how, prints]) => h('li', {}, `${how}: `, prints.map((l, n) => [n > 0 && ', ', h('strong', {}, l.name), about(l) && ` (${about(l)})`]), '.'))),
    guessed.length > 0 && h('p', {}, `The materials are counted at ME ${guessed[0].me} for the ${guessed.length === 1 ? 'original' : 'originals'} you still have to buy, from your settings. A new original has ME 0 and takes more, so you would come up short. `,
      h('a', { href: '#settings' }, 'Change “ME for blueprints you don’t own”'), ' to 0 if you won’t research them first.'));
}

/** Which system's cost index the fees of a job count with, and why when that isn't the one it is built in. */
function feesFor(job) {
  const { manufacturing, reaction } = job.facilities;
  const index = (f) => `${f.system}, cost index ${(f.index * 100).toFixed(2)}%`;
  const reactions = job.build.kind === 'reaction';
  const why = job.noReactions ? ` That is the reaction system from your settings, because reactions can’t be run in ${manufacturing.system}.`
    : job.systemKnown ? '' : job.location ? ` That is from your settings, because the app can’t tell which system “${job.location}” is in. Start the name with the system.` : ' That is from your settings, until you fill in where to build.';
  return `Job fees are for ${index(reactions ? reaction : manufacturing)}.${why}`;
}
/** The cost indexes of what else a job can take, at the places it is done */
function otherFees(job) {
  const { reaction, invention, copying, materialResearch, timeResearch } = job.facilities, percentOf = (f) => `${(f.index * 100).toFixed(2)}%`;
  const unsure = (known, location) => known ? '' : location ? ` (from your settings, because the app can’t tell which system “${location}” is in)` : ' (from your settings)';
  return job.build.kind === 'reaction' ? null : [`Reactions in ${reaction.system}: cost index ${percentOf(reaction)}${unsure(job.reactSystemKnown, null)}.`, h('br'),
    `Cost indexes in ${invention.system}: invention ${percentOf(invention)}, copying ${percentOf(copying)}, ME research ${percentOf(materialResearch)}, TE research ${percentOf(timeResearch)}${unsure(job.inventSystemKnown || (job.inventLocation === null && job.systemKnown), job.inventLocation)}.`];
}

const NOT_TOGETHER = 'Everything is there, but not in one hangar or container. A job in EVE takes all its materials from one, so move them together first.';
/** The materials of a step, with how many lie where it is done and in whose hangars. places: the names of all locations, for the buttons that show where else there is some. Without them that is only a note. volumeCell: for what has to be moved */
function checkTable(materials, nameCell, places, volumeCell) {
  const line = (w) => h('div', { class: w.problem ? 'caution-text' : 'good' }, `${whole.format(w.units)} · ${hangarText(w)}`, w.problem && ` (not counted, ${CANT_USE[w.problem]})`);
  const sharing = (m) => m.shared.length > 0 && h('div', { class: 'caution-text' }, `Not enough for everything here: ${m.shared.map((s) => `${s.name ?? 'another step'} takes ${whole.format(s.units)}`).join(', ')}`);
  const other = (m) => { const label = `Available in ${plural(locationsOf(m), 'other location')}`; return m.elsewhere.length > 0 && h('div', {}, places ? elsewhereButton(label, [m], places) : h('span', { class: 'quiet' }, label)); };
  // Only for reactions, which take turns
  const goneFirst = (m) => m.before?.map((b) => h('small', { class: 'quiet' }, `after ${b.name}${b.job && b.job !== b.name ? ` for ${b.job}` : ''} takes ${whole.format(b.units)}`));
  return h('table', { class: 'final-check' }, headRow(...(volumeCell ? ['Item', 'To move', 'Volume'] : ['Material', 'Needed']), 'There', 'Hangars'),
    h('tbody', {}, materials.map((m) => h('tr', {}, h('td', {}, nameCell(m, sharing(m))), h('td', {}, whole.format(m.needed)), volumeCell?.(m),
      h('td', { class: m.there >= m.needed ? 'good' : 'caution-text' }, whole.format(m.there), m.there < m.needed && h('small', {}, `${whole.format(m.needed - m.there)} short`), goneFirst(m)),
      h('td', { class: 'hangars' }, m.where.length ? m.where.map(line) : h('span', { class: 'quiet' }, 'None there'), other(m))))));
}

/** Whether everything for the last step of a job is at the station, and in whose hangars. Unlike the plan, this only counts what lies there now. */
function finalMaterials(job, places, field = 'Build at', key = `queue-final/${job.id}`) {
  const label = h('span', {}, 'Final Materials Check');
  if (job.finished) return null;
  if (!job.final) return fold(key, label, `Fill in ${field}`, h('p', {}, `Fill in where this is done, at “${field}”, to check whether everything for this step is there.`));
  const { ready, together, materials } = job.final, all = ready === materials.length;
  return fold(key, label, h('strong', { class: all ? 'good' : 'caution-text' }, `${ready}/${materials.length}`), [
    h('div', { class: 'scroll' }, checkTable(materials, (m, note) => m.copies ? h('div', { class: 'item' }, icon(m.typeId, 'bpc'), h('div', {}, `${m.name} copies`, h('small', {}, 'Counted in runs', note))) : itemCell(m, note), places)),
    all && !together && h('p', { class: 'caution-text' }, NOT_TOGETHER),
    h('p', { class: 'quiet small' }, `What is at ${job.location} now, ${job.build?.kind === 'reaction' ? 'less what the reactions before this one take' : 'for this step alone'}. EVE updates assets about once an hour, so what you just moved or built can be missing.`)]);
}

/** Says that some of what a job still has to buy is at other places. buying: those materials */
const awayNote = (buying, places) => buying.length > 0 && h('p', { class: 'small' }, `You have some of ${buying.length === 1 ? 'one material' : `${buying.length} of the materials`} on the list to buy: `,
  elsewhereButton('available in other locations', buying.map((b) => ({ ...b, there: b.held })), places));

/** Whether everything for one reaction or component is where it is made. Pointing at it lists the materials and their hangars. */
function materialsThere(m, job, places) {
  const { check } = m, reaction = m.kind === 'reaction', complete = job.finished || job.done.includes(m.step);
  const shared = check?.materials.some((x) => x.shared.length), all = check?.ready === m.materials.length;
  const card = () => !check ? h('table', {}, h('tbody', {}, m.materials.map((x) => h('tr', {}, h('td', {}, x.name), h('td', {}, whole.format(x.quantity))))))
    : [checkTable(check.materials, (x, note) => [x.name, note && h('small', {}, note)]), h('p', { class: 'quiet small' }, `What is at ${reaction ? job.reactsAt : job.location} now${reaction ? ', less what the reactions before this one take' : ''}.`),
      all && !check.together && h('p', { class: 'caution-text small' }, NOT_TOGETHER)];
  const elsewhere = check?.materials.filter((x) => x.elsewhere.length) ?? [], short = check ? m.materials.length - check.ready : 0;
  const label = `${elsewhere.length < short ? `${elsewhere.length} of ${short} missing available` : 'Available'} in other locations`;
  return [withCard(h('div', { class: 'more-places step-check', tabIndex: 0, 'aria-describedby': 'hover-card' },
    complete ? h('strong', { class: 'good' }, 'Complete') : !check ? plural(m.materials.length, 'material') : h('strong', { class: all ? 'good' : 'caution-text' }, `${all ? '✓ ' : ''}${check.ready}/${m.materials.length} there`),
    check && !all && h('small', {}, `Missing ${check.materials.filter((x) => x.there < x.needed).map((x) => x.name).join(', ')}`),
    check?.materials.some((x) => x.there < x.needed && x.before.length) && h('small', {}, 'Reactions that go first take some of it'),
    all && shared && h('small', { class: 'caution-text' }, 'Something else here needs them too'), all && !shared && !check.together && h('small', { class: 'caution-text' }, 'In different hangars'),
    !check && !complete && h('small', {}, `Fill in ${reaction ? 'React at' : 'Build at'} to check`)), card),
  elsewhere.length > 0 && elsewhereButton(label, elsewhere, places, { 'aria-label': `${label}: materials for ${m.name}` })];
}

/** What has to go from one of a job's places to the other, and how much of it is ready to be moved. */
function transportList({ materials, check }, places) {
  const volumes = new Map(materials.map((m) => [m.typeId, m.volume]));
  const volume = (m) => h('td', {}, volumes.get(m.typeId) === null ? '–' : cubic(volumes.get(m.typeId)));
  return h('div', { class: 'scroll' }, check ? checkTable(check.materials, itemCell, places, volume)
    : h('table', {}, headRow('Item', 'To move', 'Volume'), h('tbody', {}, materials.map((m) => h('tr', {}, h('td', {}, itemCell(m)), h('td', {}, whole.format(m.quantity)), volume(m))))));
}

/** When the job of a ticked step is done. finish: from the server, or undefined when there is nothing to say */
function finishNote(finish) {
  if (!finish) return null;
  const { state, endsAt, runs, of } = finish, now = Date.now() + clock.ahead;
  const part = runs !== undefined && h('small', {}, `${whole.format(runs)} of ${plural(of, 'run')} started`);
  if (state === 'delivered') return h('div', { class: 'finish good' }, 'Delivered', part);
  if (state === 'paused') return h('div', { class: 'finish caution-text' }, 'Its job is paused', part);
  if (state === 'ready' || (state === 'running' && endsAt <= now)) return h('div', { class: 'finish good' }, 'Ready to deliver', part);
  if (endsAt <= now) return null;
  const estimate = state === 'estimate';
  return h('div', { class: 'finish', title: estimate ? 'From when you ticked it, for one job without the skills, structure and rigs that make it faster. EVE can take a few minutes to list a job.' : 'From your jobs in the game' },
    estimate ? 'Estimate: done in up to ' : 'Done in ', h('strong', { 'data-ends': endsAt }, jobTimeLeft(endsAt - now)), h('small', {}, time(endsAt)), part, estimate && h('small', {}, 'No job found in the game yet'));
}
/** Jobs that run for ticked steps the plan no longer lists, because what they make already counts */
function finishList(finishes, shown) {
  const rest = finishes.filter((f) => !shown.has(f.step)).map((f) => [f, finishNote(f)]).filter(([, note]) => note);
  return rest.length > 0 && h('div', { class: 'under-way' }, h('strong', {}, 'Already started'), rest.map(([f, note]) => h('div', {}, f.step === 'copy' ? `${f.name} copies` : f.name, note)));
}
/** Counts down on the open page. A job that is done gets drawn again, for the rest of what it changes. */
const countDown = (draw) => () => {
  const now = Date.now() + clock.ahead;
  let over = false;
  for (const el of main.querySelectorAll('.finish [data-ends]')) {
    if (el.dataset.ends <= now) { over = true; continue; }
    const text = jobTimeLeft(el.dataset.ends - now);
    if (el.textContent !== text) el.textContent = text;
  }
  if (over) { tickPage = null; draw().catch((err) => { if (me && !(err instanceof LeftPage)) notify(err.message); }); }
};

/** place: what to call the station it is sold at. setups: the industry setups to pick from */
function queuePanel(job, change, places, place, setups) {
  const at = job.location;
  const has = (step) => job.done.includes(step);
  const tick = (step, label) => h('input', { type: 'checkbox', 'aria-label': `Done: ${label}`, checked: has(step), onchange: (e) => change(job.id, { step, isDone: e.target.checked }) });
  const facts = (m) => [m.kind === 'manufacturing' && `ME ${m.me}`, `${isk(m.fee)} job fee`, m.seconds !== null && `up to ${buildTime(m.seconds)}`].filter(Boolean).join(' · ');
  const finish = (step) => has(step) && finishNote(job.finishes.find((f) => f.step === step));
  const uses = (m) => withCard(h('span', { class: 'more-places', tabIndex: 0, 'aria-describedby': 'hover-card' }, plural(m.materials.length, 'material')),
    () => h('table', {}, h('tbody', {}, m.materials.map((x) => h('tr', {}, h('td', {}, x.name), h('td', {}, whole.format(x.quantity)))))));
  const steps = [];
  /** ticks: the steps to tick for this one to be done */
  const step = (title, ticks, box, ...content) => steps.push(h('li', { class: ticks.every(has) && 'done' },
    h('div', { class: 'step-title' }, box, h('strong', {}, title)), content));

  if (job.blueprint) step('Get the blueprint', ['blueprint'], tick('blueprint', 'Get the blueprint'), wishable(h('div', {}, getBlueprint(job.blueprint).map((line) => h('p', {}, line)), finish('blueprint')),
    { typeId: job.blueprint.typeId, name: job.blueprint.name }, { typeId: job.blueprint.fromId, name: job.blueprint.from }));
  const oreMix = job.withOre, usesOre = Boolean(oreMix?.ore?.ores.length);
  const toBuy = job.buying.filter((b) => b.buy > 0), list = usesOre ? oreMix.shopping : toBuy;
  step(toBuy.length ? 'Buy what you’re missing' : 'Gather the materials', ['buy'], tick('buy', 'Buy what you’re missing'),
    h('div', { class: 'step-line' }, h('p', { class: !toBuy.length && 'good' }, toBuy.length ? [`${plural(list.length, usesOre ? 'ore or other material' : 'material', usesOre ? 'ores and other materials' : undefined)} for ${isk(list.reduce((sum, b) => sum + (b.total ?? 0), 0))} ISK, `, volumeToBuy(list), ' to ship.'] : at ? `Everything this takes is at ${[...new Set([at, job.apart && job.reactLocation, job.blueprint?.source === 'invention' && job.inventLocation].filter(Boolean))].join(' and ')}.` : 'You have everything this takes.'),
      toBuy.length > 0 && copyButton('shopping list', multibuy(list), 'Copy for Multibuy')),
    usesOre && fold(`queue-with-ore/${job.id}`, h('span', {}, `What to buy with ore (${list.length})`), isk(list.reduce((sum, b) => sum + (b.total ?? 0), 0)), buyList(list)),
    oreMix && oreNote(oreMix.ore, true, `queue-ore/${job.id}`),
    fold(`queue-buy/${job.id}`, h('span', {}, `All materials${usesOre ? ' without ore' : ''} (${job.buying.length})`), `${isk(job.buying.reduce((sum, b) => sum + b.heldCost + (b.total ?? 0), 0))}${job.useStock ? ' with what you have' : ''}`, buyTable(job.buying, at, job.apart && job.reactLocation, job.useStock, places)));
  if (usesOre || job.oreSaved > 0) step('Reprocess the ore', ['reprocess'], tick('reprocess', 'Reprocess the ore'),
    h('p', {}, `${job.refineLocation ? `Reprocess it at ${job.refineLocation}. ` : ''}Bring the minerals it gives to ${at ?? 'where you build'}${job.apart && job.makes.some((m) => m.kind === 'reaction') ? ` and ${job.reactLocation}` : ''}.`));
  const away = job.finished ? [] : toBuy.filter((b) => b.elsewhere.length);
  /** The step to move things between where the reactions are run and where it is built */
  const transport = (to) => {
    const move = job.moves.find((m) => m.to === to);
    if (!move) return;
    const [from, there] = to === 'build' ? [job.reactLocation, at] : [at, job.reactLocation], title = `Transport to ${there}`, ready = move.check?.ready;
    step(title, [move.step], tick(move.step, title),
      h('p', {}, `${plural(move.materials.length, 'item')} from ${from}, `, volumeToBuy(move.materials), '.', move.check && [' ', h('span', { class: ready === move.materials.length ? 'good' : 'caution-text' }, `${ready} of ${move.materials.length} ready to move.`)]), transportList(move, places));
  };
  const groups = [...Map.groupBy(job.makes, (m) => `${m.phase}/${m.level}/${m.kind}`).values()];
  groups.forEach((makes, n) => {
    const reaction = makes[0].kind === 'reaction', before = groups[n - 1]?.[0].phase ?? -1, { phase } = makes[0];
    if (before < 1 && phase >= 1) transport('react');
    if (before < 2 && phase === 2) transport('build');
    const open = makes.filter((m) => m.check), ready = open.filter((m) => m.check.ready === m.materials.length).length;
    step(reaction ? 'Run the reactions' : 'Build the components', makes.map((m) => m.step), null,
      open.length > 0 && h('p', { class: ready === open.length ? 'good' : 'caution-text' }, open.length === 1 ? (ready ? 'All its materials are there' : 'Some of its materials aren’t there') : `${ready} of ${open.length} have all their materials there`), h('div', { class: 'scroll' }, h('table', {},
      headRow(reaction ? 'Reaction' : 'Component', 'Runs', 'Makes', 'Needed', 'Left over', 'Materials'),
      h('tbody', {}, makes.map((m) => h('tr', { class: has(m.step) && 'done' },
        h('td', {}, h('div', { class: 'with-tick' }, tick(m.step, m.name), itemCell(m, [facts(m), !m.blueprint && h('div', { class: 'caution-text' }, !has(m.step) && [cautionSign(), ' '], noPrint(m.blueprintSource)), m.blueprint && h('div', { class: m.printMoves ? 'caution-text' : 'good' }, m.printThere ? 'Blueprint is there' : `Blueprint is at ${places[m.printAt] ?? 'an unknown place'}`)], { print: !m.blueprint && m.blueprintId }))),
        h('td', {}, whole.format(m.runs)), h('td', {}, whole.format(m.units)), h('td', {}, whole.format(m.needed)), h('td', { class: 'quiet' }, whole.format(m.spare)), h('td', {}, materialsThere(m, job, places), finish(m.step))))))));
  });
  if ((groups.at(-1)?.[0].phase ?? 0) < 2) transport('build');
  const b = job.build;
  step(b.kind === 'reaction' ? `React ${job.name}` : `Build ${job.name}`, ['build'], tick('build', `Build ${job.name}`),
    h('p', {}, `${plural(b.runs, 'run')}, makes ${whole.format(b.units)}. ${facts(b)}. Uses `, uses(b), '.'), finish('build'), finalMaterials(job, places));

  const partCost = (cost, other) => h('td', { class: cost !== null && (other === null || cost < other) && 'good' }, isk(cost));
  const underWay = finishList(job.finishes, new Set(['blueprint', 'build', ...job.makes.map((m) => m.step)].filter((s) => s !== 'blueprint' || job.blueprint)));
  const parts = job.parts.length > 0 && fold(`queue-parts/${job.id}`, h('span', {}, `Make or buy the parts (${job.parts.length})`),
    job.saved > 0.5 ? `Making parts saves ${isk(job.saved)}` : job.saved < -0.5 ? `Costs ${isk(-job.saved)} more than buying them all` : 'Buying them all is cheapest',
    h('div', { class: 'scroll' }, h('table', {}, headRow('Part', 'To get', 'Buying costs', 'Making costs', 'This job will'),
      h('tbody', {}, job.parts.map((p) => h('tr', {},
        h('td', {}, itemCell(p, [p.kind === 'reaction' ? 'Reaction' : 'Component', !p.blueprint && h('div', { class: p.worthPrint && 'caution-text', title: p.worthPrint && 'Making this would cost less than buying it, but you don’t have the blueprint' }, noPrint(p.blueprintSource), p.worthPrint && '. Forced to buy item'), p.atJita > 0 && h('div', {}, p.atJita < p.needed ? 'Buying partly at Jita prices' : 'Buying at Jita price')], { print: !p.blueprint && p.blueprintId })),
        h('td', {}, whole.format(p.needed)), partCost(p.buy, p.make), partCost(p.make, p.buy),
        h('td', {}, p.mustBuy ? h('span', { class: 'quiet', title: `Because “${QUEUE_SWITCHES.buyReactions.label}” is on` }, 'Buy') : select(`Make or buy ${p.name}`, [['', `Best: ${p.best === 'build' ? 'make' : 'buy'}`], ['build', 'Make it'], ['buy', 'Buy it']], p.chosen ?? '',
          (v) => change(job.id, { part: p.typeId, choice: v || null }))))))))); 

  const { count: worthIt, saves } = job.withBlueprints;
  const hint = worthIt > 0 && !job.finished && h('p', { class: 'advice small' }, `With the blueprints for ${worthIt === 1 ? '1 part' : `${worthIt} parts`} you don’t have, making ${worthIt === 1 ? 'it' : 'them'} would cost about ${isk(saves)} less on this job, before paying for the blueprints.`);

  if (!queueSeen.has(job.id)) { queueSeen.add(job.id); if (!job.finished) unfolded.add(`queue/${job.id}`); }
  const runs = h('input', { type: 'number', class: 'limit', min: 1, max: job.mostRuns, step: 1, value: job.build.runs, 'data-saved': job.build.runs, 'aria-label': `Runs of ${job.name}`,
    onchange: (e) => change(job.id, { runs: Number(e.target.value) }) });
  const print = !job.print ? 'Blueprint still to get' : `${job.copyRuns ? `Copy, ${plural(job.copyRuns, 'run')}` : 'Original'}${b.kind === 'reaction' ? '' : ` · ME ${job.print.me} TE ${job.print.te}`}`;
  const count = steps.filter((s) => s.classList.contains('done')).length;
  const money = (n) => h('span', { class: n < 0 ? 'bad' : n > 0 ? 'good' : '' }, signed(n));
  const done = job.finished ? 'Finished' : `${count} of ${steps.length} steps done`;
  const folder = jobFolder(buildFolds, job.id, job.name, () => panel, 'build');
  const lacks = !job.finished && job.lacking.some((l) => !has(l.step));
  const panel = h('section', { class: 'panel queued', 'aria-label': job.name },
    wishable(h('div', { class: 'heading' }, folder.button, icon(job.typeId),
      h('div', {}, h('h2', {}, h('a', { href: `#item/${job.typeId}` }, job.name)), h('p', { class: job.printThere && !job.finished ? 'good small' : 'quiet small' }, print, job.printThere && !job.finished && ` · Blueprint is at ${places[job.printPlace] ?? 'an unknown place'}`)),
      h('div', { class: 'job-line' }, lacks && h('span', { class: 'sign', role: 'img', 'aria-label': 'Blueprints missing', title: 'You don’t have every blueprint this job needs' }),
        h('span', {}, plural(b.runs, 'run')), h('span', {}, money(job.profit === null ? null : job.profit * job.units), ' profit'), h('strong', { class: job.finished && 'good' }, done)),
      h('div', { class: 'in-game' }, h('label', { class: 'check' }, 'Runs', runs),
        h('button', { type: 'button', 'aria-label': `Remove ${job.name} from the build queue`, onclick: () => change(job.id, null) }, 'Remove'))), job, !job.print && { typeId: job.blueprintId, name: 'its blueprint' }),
    h('div', { class: 'job-body', id: `job-${job.id}` }, h('div', { class: 'job-fields' }, setupField(setups, job, (what) => change(job.id, what)), placeField('Build at', at, `Where to build ${job.name}`, 'Anywhere', (location) => change(job.id, { location })),
      b.kind !== 'reaction' && (job.reactLocation !== null || job.parts.some((p) => p.kind === 'reaction')) && placeField('React at', job.reactLocation, `Where to run the reactions for ${job.name}`, 'Where it is built', (reactLocation) => change(job.id, { reactLocation })),
      placeField('Refine at', job.refineLocation, `Where to reprocess ore for ${job.name}`, 'Not filled in', (refineLocation) => change(job.id, { refineLocation })),
      b.kind !== 'reaction' && placeField('Invent at', job.inventLocation, `Where to copy, invent and research the blueprint of ${job.name}`, 'Where it is built', (inventLocation) => change(job.id, { inventLocation })),
      shippingField(job.costs.shipping, job.name, (shipping) => change(job.id, { shipping })),
      stockField(job.useStock, job.name, 'Uses what you have toward this build, so it isn’t on the list to buy. It still counts as a cost, at what it costs to buy or, if that is less, to make. Without it, everything is bought, and what you bought or made for this build is kept from the others.', (useStock) => change(job.id, { useStock })),
      h('label', { class: 'check', title: has('buy') || job.finished ? 'The materials for this job are ticked as bought. Untick that step to change this.' : 'Buys compressed ore to reprocess when that costs less than the minerals. The box at the top of the page sets this for every job.' },
        h('input', { type: 'checkbox', checked: job.useOre, disabled: has('buy') || job.finished, 'aria-label': `Use compressed ores for ${job.name}`, onchange: (e) => change(job.id, { useOre: e.target.checked }) }), 'Use Compressed Ores')),
    h('p', { class: 'quiet small' }, feesFor(job), b.kind !== 'reaction' && h('br'), otherFees(job)),
    lackingPrints(job),
    !job.placeKnown && !job.finished && h('p', { class: 'caution' }, `You have nothing at “${at}” right now, so everything is on the list to buy. If you do, check the name.`),
    !job.finished && job.reactLocation !== null && (!job.canReact ? h('p', { class: 'caution' }, `Reactions can’t be run at “${job.reactLocation}”, because it is in high security.`)
      : job.reactAt === null && h('p', { class: 'caution' }, `You have nothing at “${job.reactLocation}” right now. If you do, check the name.`)),
    !job.finished && !has('blueprint') && job.blueprint?.source === 'invention' && job.inventLocation !== null && job.inventAt === null && h('p', { class: 'caution' }, `You have nothing at “${job.inventLocation}” right now, so what it takes to invent the blueprint is on the list to buy. If you do, check the name.`),
    job.printAt && !job.finished && h('p', { class: 'caution' }, `The blueprint is at ${places[job.printAt] ?? 'another place'}, so it has to be moved to ${at}.`),
    awayNote(away, places),
    job.gone && !job.finished && h('p', { class: 'caution' }, 'This blueprint is no longer among the ones you can see. A copy is gone once its job is delivered.'),
    job.missing.length > 0 && h('p', { class: 'caution' }, `The total isn’t known, because there is no price for ${job.missing.join(', ')}.`),
    h('dl', { class: 'queue-sums' }, [['Total cost', isk(job.total)], ['Cost each', isk(job.buildCost)], [job.estimate ? 'EVE average each' : `${place} price each`, job.usualPrice === null ? isk(job.jita) : `${isk(job.jita)}, usually ${isk(job.usualPrice)}`],
      ['Profit on the job', money(job.profit === null ? null : job.profit * job.units)], ['Margin', percent(job.margin)], ['Sold per day', perDay(job.dailyVolume)],
      ['End product volume', b.volume === null ? '–' : cubic(b.volume)]].map(([label, value]) => h('div', {}, h('dt', {}, label), h('dd', {}, value)))),
    h('div', { class: 'breakdown' }, parts, hint,
      fold(`queue-cost/${job.id}`, h('span', {}, 'What the cost is made of'), isk(job.total), sumList([['Materials, including those you have', isk(job.costs.materials)], ['Job fees', isk(job.costs.fees)],
        ...[['Copying blueprints to invent from, on average', job.costs.copying], ['Invention, on average', job.costs.invention], ['Blueprint copies from public contracts', job.costs.contracts], ['Shipping', job.costs.shipping], ['Saved with compressed ore', -job.oreSaved]]
          .filter(([, cost]) => cost).map(([label, cost]) => [label, isk(cost)])])),
      fold(`queue/${job.id}`, h('span', {}, 'Steps'), job.finished ? 'Finished' : `${count} of ${steps.length} done`, [underWay, h('ol', { class: 'steps' }, steps)]))));
  folder.draw();
  return panel;
}

async function showQueue(place) {
  // The same for changes, so the server compares the plan someone is looking at
  const view = `owner=${owner}&${placesAsked()}${queueView.buyReactions ? '&reactions=buy' : ''}${queueView.optimal ? '&optimal=1' : ''}`;
  const data = await forThisPage(api(`/queue?${view}`));
  const { jobs, shopping, facilities, places: built } = data;
  const { station, from, place: market, unread } = pickedPlaces();
  /** Saves a change and draws the page again where it was. what: null removes the job */
  const change = async (id, what) => {
    let unticked = [];
    try {
      ({ unticked = [] } = await api(`/queue/${id}${what ? `?${view}` : ''}`, what ? { method: 'PUT', body: JSON.stringify(what) } : { method: 'DELETE' }));
      kept.clear();
      notice.hidePopover(); // what it said about the last try
    } catch (err) { if (me) notify(err.message); }
    try { await showQueue(true); } catch (err) { if (me && !(err instanceof LeftPage)) notify(err.message); }
    if (me && unticked.length) sayUnticked(unticked);
    refreshMenu();
  };
  const changeAll = async (useOre) => {
    try { await api('/queue', { method: 'PUT', body: JSON.stringify({ useOre }) }); } catch (err) { if (me) notify(err.message); }
    try { await showQueue(true); } catch (err) { if (me && !(err instanceof LeftPage)) notify(err.message); }
  };
  buildFolds.keep(jobs);
  const before = place && notePlace();
  fill(main,
    h('div', { class: 'page-top' }, h('h1', {}, 'Build Queue'), placeSelects()),
    h('p', { class: 'quiet' }, 'The jobs you plan to run, and every step it takes to finish them. Parts are built, reacted or bought so the whole build costs the least.'),
    !jobs.length ? h('div', { class: 'empty' }, 'No jobs yet. Press “Add to build queue” on an item’s page, or “Add to queue” next to a blueprint under ', h('a', { href: '#assets', onclick: () => { assetView = 'blueprints'; } }, 'Assets'), '.') : [
      h('div', { class: 'filters' },
        select('Whose materials and blueprints', ownerOptions(), owner, (v) => { owner = v; assetFilter.location = ''; show(); }),
        Object.keys(QUEUE_SWITCHES).map(queueSwitch), oreSwitch(jobs, changeAll),
        traderSelect()),
      unreadNote({ station, from, unread }),
      shoppingPanel(shopping, 'queue-shopping', oreNote(data.ore, data.oreUsed, 'queue-ore')),
      foldAll(buildFolds, jobs, () => showQueue(true)),
      jobs.map((job) => queuePanel(job, change, built, market, data.setups)),
      placeList(built),
      h('p', { class: 'quiet small' }, 'The copied shopping lists can be pasted into Multibuy in the game. Making a part counts whole runs, so what is left over from the last one is part of its cost. “Making costs” is what making a part adds to this job, so it is less when something it takes is made anyway. With “Optimal Profit” on, parts are compared as if you had every blueprint and nothing in your hangars. Without it, parts whose blueprint you don’t have are bought, unless you choose to make them.'),
      h('p', { class: 'quiet small' }, 'Materials only count when they are at the place a job is built, or anywhere if you leave that empty, together with what your running jobs there will make. Job fees are for the system of that place. The structure, rigs and facility tax come from the job’s industry setup in your settings, and so does the system for reactions that make parts, or for jobs without a place. Jobs whose materials you ticked as bought get them first, then the Invention Queue, and then jobs higher in the queue. A job with “Use Items Already In Hangar” off uses none of them, and what you bought or made for it is kept from the others. The volume to ship is only for what is still to buy, with ships packaged. The shipping cost you fill in is for the whole job, and is part of its cost, profit and margin. What you have still counts as a cost: what it costs to buy or, if that is less, to make, and never more than what it saves the job. Times leave out skills, structures and rigs, which make jobs faster.'),
      h('p', { class: 'quiet small' }, `${materialsNote(data, from)} Sold per day is for all of ${station.region}.`),
      feesNote(data, station.short, data.standingsKnown), assumptions(facilities, me.setup ? 'the default for new jobs, building in' : 'In your settings: building in', pricesFrom({ station, from }))]);
  tickPage = countDown(() => showQueue(true));
  if (before) restorePlace(before);
  if (data.unticked.length) sayUnticked(data.unticked); // the places from Settings were filled in
}

// ---- Invention Queue ----

/** Adds an invention to the queue. what: { blueprintId } of what to invent, with { sourceId } or { itemId } for what to invent it from. */
const addToInvent = async (button, what) => {
  button.disabled = true;
  try {
    const job = await api('/invention-queue', { method: 'POST', body: JSON.stringify(what) });
    kept.clear();
    notify(`Added ${job.name}, ${plural(job.runs, 'attempt')}, to the invention queue. `, h('a', { href: '#invention-queue' }, 'Open Invention Queue'));
    refreshMenu();
  } catch (err) { if (me) notify(err.message); } finally { button.disabled = false; }
};
const inventButton = (what, name, { label = 'Add to invention queue' } = {}) => h('button', { type: 'button', class: 'small invent', 'aria-label': `Add inventing ${name} to the invention queue`, onclick: (e) => addToInvent(e.currentTarget, what) }, label);
/** The same for a blueprint, which more than one can be invented from */
function inventPicker({ itemId, name, invents }) {
  if (invents.length === 1) return inventButton({ blueprintId: invents[0].blueprintId, itemId }, invents[0].name, { label: `Invent ${invents[0].name}` });
  const picker = select(`What to invent from ${name}`, [['', 'Invent…'], ...invents.map((i) => [String(i.blueprintId), i.name])], '', async (id) => {
    if (id) await addToInvent(picker, { blueprintId: Number(id), itemId });
    picker.value = '';
  });
  return picker;
}

const chanceText = (n) => n > 0.99 && n < 1 ? 'Over 99%' : `${(n * 100).toFixed(0)}%`;
/** A number that is an average, so it can have a fraction */
const about = (n) => n.toLocaleString('en-US', { maximumFractionDigits: n < 10 ? 1 : 0 });

/** The Tech I copies at the places of a job, for next to its name */
function copiesNote({ copiesThere: places, source, finished, attempts }, names) {
  if (finished || !places.length) return null;
  const sum = (key) => places.reduce((n, p) => n + p[key], 0);
  return h('span', { class: 'original-note good', title: `${places.map((p) => `${plural(p.runs, 'run')} of ${source} copies at ${names[p.location] ?? 'an unknown place'}`).join('\n')}\nThis job takes ${plural(attempts, 'run')}.` },
    `✓ ${plural(sum('copies'), 'Tech I copy', 'Tech I copies')} present, ${plural(sum('runs'), 'run')}`);
}
/** Whether the Tech I original to invent from is where a job copies it, for next to the job's name. Relics have none. */
function originalNote({ original, relic, source, finished, copiesAt, lacking }, places) {
  if (relic || finished) return null;
  const where = original && (places[original.location] ?? 'an unknown place');
  if (original?.there) return h('span', { class: 'original-note good', title: `The original ${source} is at ${where}` }, '✓ Tech I original present');
  return h('span', { class: 'original-note caution-text', title: original ? `The original ${source} has to be moved to ${copiesAt} to copy it there` : `You don’t have an original ${source}${lacking.length ? '' : ', but your copies are enough for this job'}` },
    cautionSign(), original ? ` Tech I original is at ${where}` : ' No Tech I original');
}

function inventionPanel(job, change, places, place, setups) {
  const id = `invent-${job.id}`, at = job.location, { copies } = job;
  const has = (step) => job.done.includes(step);
  const steps = [];
  const step = (key, title, ...content) => steps.push(h('li', { class: has(key) && 'done' }, h('div', { class: 'step-title' },
    h('input', { type: 'checkbox', 'aria-label': `Done: ${title}`, checked: has(key), onchange: (e) => change(job.id, { step: key, isDone: e.target.checked }) }), h('strong', {}, title)), content));
  const facts = (...list) => list.filter(Boolean).join(' · ');
  const upTo = (seconds) => seconds !== null && `up to ${buildTime(seconds)}`;
  const runsOf = (n) => `${plural(n, 'run')} of ${job.source} copies`;
  const finish = (key) => has(key) && finishNote(job.finishes.find((f) => f.step === key));
  const copiesAway = job.final?.materials.find((m) => m.copies);

  const needsPrint = job.lacking.length > 0;
  if (needsPrint) step('blueprint', 'Get the blueprint', h('p', {}, job.lacking[0].source === 'market' ? `Buy the original ${job.source}. Its price isn’t included.` : `Find ${runsOf(job.attempts)}. The market doesn’t sell an original, and what copies cost isn’t included.`));
  const toBuy = job.buying.filter((b) => b.buy > 0);
  step('buy', toBuy.length ? 'Buy what you’re missing' : 'Gather the materials',
    h('div', { class: 'step-line' }, h('p', { class: !toBuy.length && 'good' }, toBuy.length ? [`${plural(toBuy.length, 'item')} for ${isk(toBuy.reduce((sum, b) => sum + (b.total ?? 0), 0))} ISK, `, volumeToBuy(toBuy), ' to ship.'] : at ? `Every item this takes is at ${at}.` : 'You have every item this takes.'),
      toBuy.length > 0 && copyButton('shopping list', multibuy(toBuy), 'Copy for Multibuy')),
    fold(`invention-buy/${job.id}`, h('span', {}, `All materials (${job.buying.length})`), `${isk(job.costs.materials)}${job.useStock ? ' with what you have' : ''}`, buyTable(job.buying, at, null, job.useStock, places)),
    !job.finished && awayNote(toBuy.filter((b) => b.elsewhere.length), places));
  if (copies?.toCopy) {
    const count = copies.perCopy && Math.ceil(copies.toCopy / copies.perCopy);
    step('copy', `Copy the ${job.source}`, h('p', {}, `${plural(copies.toCopy, 'run')} in total, one for each attempt${copies.here + copies.there ? ` your copies don’t cover` : ''}. ${count ? `A copy can have up to ${plural(copies.perCopy, 'run')}, so that takes at least ${plural(count, 'copy', 'copies')}. ` : ''}${facts(`${isk(job.costs.copying)} job fee`, upTo(job.copySeconds))}.`), finish('copy'),
      job.original && h('p', { class: job.original.there ? 'good' : 'caution-text' }, `The original is at ${places[job.original.location] ?? 'an unknown place'}${job.original.there ? '' : `, so it has to be moved to ${job.copiesAt}`}.`));
  }
  if (copies?.moving) step('move', `Transport to ${at}`, h('p', {}, `${runsOf(copies.moving)}, from ${job.copyLocation}. `, h('span', { class: job.readyToMove >= copies.moving ? 'good' : 'caution-text' }, `${whole.format(Math.min(job.readyToMove, copies.moving))} of ${plural(copies.moving, 'run')} ready to move${!copies.toCopy && job.readyToMove < copies.moving ? ', the rest is still being copied' : ''}.`)));
  step('invent', `Invent ${job.name}`,
    h('p', {}, `${plural(job.attempts, 'attempt')} at a ${chanceText(job.chance)} chance${job.decryptorName ? `, with one ${job.decryptorName} decryptor for each` : ', without a decryptor'}. ${facts(`${isk(job.costs.invention)} job fee`, upTo(job.seconds) && `${upTo(job.seconds)}${job.attempts > 1 ? ' one after another' : ''}`)}. `,
      `A success gives a copy of ${plural(job.runsEach, 'run')} at ME ${job.me}.${job.relic ? '' : ' Each job in EVE uses one copy, with as many attempts as that has runs.'}`), finish('invent'),
    finalMaterials({ ...job, id }, places, 'Invent at', `invention-final/${job.id}`));

  const count = steps.filter((s) => s.classList.contains('done')).length;
  if (!queueSeen.has(id)) { queueSeen.add(id); if (!job.finished) unfolded.add(`invention/${job.id}`); }
  const money = (n) => h('span', { class: n < 0 ? 'bad' : n > 0 ? 'good' : '' }, signed(n));
  const profit = job.profit === null ? null : job.profit * job.units;
  const done = job.finished ? 'Finished' : `${count} of ${steps.length} steps done`;
  const missingSkills = job.finished ? [] : job.skills?.filter((s) => s.missing) ?? [];
  const folder = jobFolder(inventionFolds, job.id, job.name, () => panel, 'job');
  const expected = `about ${about(job.copiesOut)} ${job.copiesOut === 1 ? 'copy' : 'copies'}`;
  const fees = (label, f, known, where) => `${label} fees are for ${f.system}, cost index ${(f.index * 100).toFixed(2)}%.${known ? '' : where ? ` That is from your settings, because the app can’t tell which system “${where}” is in.` : ' That is from your settings, until you fill in where to do it.'}`;
  const panel = h('section', { class: 'panel queued', 'aria-label': job.name },
    wishable(h('div', { class: 'heading' }, folder.button, icon(job.blueprintId, 'bpc'),
      h('div', {}, h('h2', {}, h('a', { href: `#item/${job.productId}` }, job.name), originalNote(job, places), copiesNote(job, places)), h('p', { class: 'quiet small' }, `From the ${job.source}`)),
      h('div', { class: 'job-line' }, h('span', {}, plural(job.attempts, 'attempt')), h('span', {}, expected), h('span', {}, money(profit), ' profit'), h('strong', { class: job.finished && 'good' }, done)),
      h('div', { class: 'in-game' }, h('label', { class: 'check' }, 'Attempts', h('input', { type: 'number', class: 'limit', min: 1, max: 10_000, step: 1, value: job.attempts, 'data-saved': job.attempts, 'aria-label': `Attempts at ${job.name}`,
        onchange: (e) => change(job.id, { runs: Number(e.target.value) }) })),
        h('button', { type: 'button', 'aria-label': `Remove ${job.name} from the invention queue`, onclick: () => change(job.id, null) }, 'Remove'))),
    { typeId: job.blueprintId, name: job.name }, { typeId: job.sourceId, name: job.source }),
    h('div', { class: 'job-body', id: `job-${job.id}` }, h('div', { class: 'job-fields' }, setupField(setups, job, (what) => change(job.id, what)),
      placeField('Invent at', at, `Where to invent ${job.name}`, 'Anywhere', (location) => change(job.id, { location })),
      !job.relic && placeField('Copy at', job.copyLocation, `Where to copy the ${job.source}`, 'Where it is invented', (copyLocation) => change(job.id, { copyLocation })),
      job.sources.length > 1 && h('label', { class: 'check' }, 'Invent from', select(`What to invent ${job.name} from`, job.sources.map((s) => [String(s.typeId), s.name]), String(job.sourceId), (v) => change(job.id, { sourceId: Number(v) }))),
      h('label', { class: 'check' }, 'Decryptor', select(`Decryptor for ${job.name}`, [['', `Best: ${job.best ?? 'none'}`], ['0', 'None'], ...job.decryptors.map((d) => [String(d.id), d.name])], job.chosen === null ? '' : String(job.chosen),
        (v) => change(job.id, { decryptor: v === '' ? null : Number(v) }))),
      job.ways.length > 0 && withCard(h('span', { class: 'more-places compare', tabIndex: 0, 'aria-describedby': 'hover-card' }, 'Compare decryptors'), () => decryptorTable(job)),
      shippingField(job.costs.shipping, job.name, (shipping) => change(job.id, { shipping })),
      stockField(job.useStock, job.name, 'Uses the datacores, decryptors and copies you have, so they aren’t on the list to buy or copy. They still count as a cost, at their market price. Without it, everything is bought and copied, and that is kept from the other jobs.', (useStock) => change(job.id, { useStock }))),
    h('p', { class: 'quiet small' }, fees('Invention', job.facilities.invention, job.systemKnown, at), copies?.toCopy ? ` ${fees('Copying', job.facilities.copying, job.copySystemKnown, job.copiesAt)}` : ''),
    missingSkills.length > 0 && h('p', { class: 'caution' }, cautionSign(), ` ${trader().name} can’t start this invention yet: ${missingSkills.map((s) => `${s.name} is at ${s.has}`).join(', ')}, too low.`),
    lackingPrints(job),
    job.alsoBuilt && !job.finished && h('p', { class: 'caution' }, `A job in the `, h('a', { href: '#queue' }, 'Build Queue'), ` also has inventing this blueprint as its first step, so datacores for it are on both shopping lists. Buy them for only one of the two.`),
    !job.placeKnown && !job.finished && h('p', { class: 'caution' }, `You have nothing at “${at}” right now, so everything is on the list to buy. If you do, check the name.`),
    !job.copyPlaceKnown && !job.finished && h('p', { class: 'caution' }, `You have nothing at “${job.copyLocation}” right now. If you do, check the name.`),
    copies?.toCopy > 0 && copies.elsewhere > 0 && !job.finished && at && h('p', { class: 'small' }, `You have or are making ${runsOf(copies.elsewhere)} that this job doesn’t count, because they are at other places${job.useStock ? '' : ' or “Use Items Already In Hangar” is off'}. `,
      copiesAway?.elsewhere.length > 0 && elsewhereButton('Show where', [copiesAway], places)),
    job.missing.length > 0 && h('p', { class: 'caution' }, `The total isn’t known, because there is no price for ${job.missing.join(', ')}.`),
    h('dl', { class: 'queue-sums' }, [['Total cost', isk(job.total)], ['Success chance', chanceText(job.chance)], ['Copies on average', about(job.copiesOut)], ['At least one', chanceText(job.atLeastOne)], ['Cost per copy', isk(job.total === null || !job.copiesOut ? null : job.total / job.copiesOut)],
      [`Cost of each ${job.product}`, isk(job.buildCost)], [job.estimate ? 'EVE average each' : `${place} price each`, job.usualPrice === null ? isk(job.jita) : `${isk(job.jita)}, usually ${isk(job.usualPrice)}`],
      ['Profit if you build them all', money(profit)], ['Margin', percent(job.margin)], ['Sold per day', perDay(job.dailyVolume)]].map(([label, value]) => h('div', {}, h('dt', {}, label), h('dd', {}, value)))),
    h('div', { class: 'breakdown' },
      fold(`invention-cost/${job.id}`, h('span', {}, 'What the cost is made of'), isk(job.total), sumList([['Datacores and other materials, including those you have', isk(job.costs.materials)], ['Invention job fees', isk(job.costs.invention)],
        ...[['Copying job fees', job.costs.copying], ['Shipping', job.costs.shipping]].filter(([, cost]) => cost).map(([label, cost]) => [label, isk(cost)])])),
      fold(`invention/${job.id}`, h('span', {}, 'Steps'), job.finished ? 'Finished' : `${count} of ${steps.length} done`, [finishList(job.finishes, new Set(copies?.toCopy ? ['copy', 'invent'] : ['invent'])), h('ol', { class: 'steps' }, steps)]),
      job.finished && (job.copyId ? h('p', { class: 'advice' }, queueButton({ itemId: job.copyId }, job.product), h('span', { class: 'quiet small' }, ` You have a copy of the ${job.name} to build with.`))
        : h('p', { class: 'quiet small' }, 'Once EVE lists the new copies among your assets, you can add one to the build queue here.')))));
  folder.draw();
  return panel;
}

async function showInventionQueue(place) {
  const view = `owner=${owner}&${placesAsked()}${queueView.buyReactions ? '&reactions=buy' : ''}${queueView.optimal ? '&optimal=1' : ''}`;
  const data = await forThisPage(api(`/invention-queue?${view}`));
  const { jobs, shopping, places } = data;
  const { station, from, place: market, unread } = pickedPlaces();
  const change = async (id, what) => {
    let unticked = [];
    try {
      ({ unticked = [] } = await api(`/invention-queue/${id}${what ? `?${view}` : ''}`, what ? { method: 'PUT', body: JSON.stringify(what) } : { method: 'DELETE' }));
      kept.clear();
      notice.hidePopover();
    } catch (err) { if (me) notify(err.message); }
    try { await showInventionQueue(true); } catch (err) { if (me && !(err instanceof LeftPage)) notify(err.message); }
    if (me && unticked.length) sayUnticked(unticked);
    refreshMenu();
  };
  inventionFolds.keep(jobs);
  const before = place && notePlace();
  fill(main,
    h('div', { class: 'page-top' }, h('h1', {}, 'Invention Queue'), placeSelects()),
    h('p', { class: 'quiet' }, 'The blueprints you plan to invent, and every step it takes: copying, buying datacores and decryptors, and inventing.'),
    !jobs.length ? h('div', { class: 'empty' }, 'No jobs yet. Press “Add to invention queue” under ', h('a', { href: '#invention-jobs' }, 'Recommended Jobs'), ', “Invent” next to a blueprint under ', h('a', { href: '#assets', onclick: () => { assetView = 'blueprints'; } }, 'Assets'), ', or “Add to invention queue” on a Tech II item’s page.') : [
      h('div', { class: 'filters' },
        select('Whose materials and blueprints', ownerOptions(), owner, (v) => { owner = v; assetFilter.location = ''; show(); }),
        traderSelect()),
      unreadNote({ station, from, unread }),
      shoppingPanel(shopping, 'invention-shopping'),
      foldAll(inventionFolds, jobs, () => showInventionQueue(true)),
      jobs.map((job) => inventionPanel(job, change, places, market, data.setups)),
      placeList(places),
      h('p', { class: 'quiet small' }, `The chance counts with ${data.inventor ? `the skills of ${data.inventor}` : `every invention skill at level ${data.inventionSkill}, from your settings`}. Invention is luck: what comes out is an average, so a job can give more or fewer copies. The best decryptor is the one that makes each item cheapest.`),
      h('p', { class: 'quiet small' }, 'What you have only counts when it is at “Invent at”, or for copies at “Copy at” too, together with what your running jobs there will copy. This queue and the Build Queue never count the same item twice: jobs whose materials you ticked as bought get them first, then this queue, then the Build Queue. Structure and facility tax come from the job’s industry setup in your settings. Times leave out skills, structures and rigs, which make jobs faster.'),
      h('p', { class: 'quiet small' }, `${materialsNote(data, from)} Profit counts building with everything that comes out, by your settings, and leaves out the price of blueprint originals. Sold per day is for all of ${station.region}.`),
      feesNote(data, station.short, data.standingsKnown), assumptions(data.facilities, me.setup ? 'the default for new jobs, building in' : 'In your settings: building in', pricesFrom({ station, from }))]);
  tickPage = countDown(() => showInventionQueue(true));
  if (before) restorePlace(before);
  if (data.unticked.length) sayUnticked(data.unticked);
}

// ---- Wish List ----

/** The menu that a right-click on an item or blueprint opens. It is closed by hand, because browsers would close it as soon as the button is let go. */
const itemMenu = h('div', { class: 'item-menu', role: 'menu', 'aria-label': 'Item', popover: 'manual' });
document.body.append(itemMenu);
const closeMenu = () => { if (itemMenu.matches(':popover-open')) itemMenu.hidePopover(); };
for (const event of ['hashchange', 'resize', 'blur']) window.addEventListener(event, (e) => { if (event !== 'blur' || e.target === window) closeMenu(); }, true);
let menuFor = null; // { el, top, left }: what was right-clicked, and where it was
// The last bit of scrolling can be reported after the click, so this looks at whether anything moved.
window.addEventListener('scroll', () => {
  if (!menuFor?.el.isConnected) return;
  const { top, left } = menuFor.el.getBoundingClientRect();
  if (Math.abs(top - menuFor.top) > 1 || Math.abs(left - menuFor.left) > 1) closeMenu();
}, true);
window.addEventListener('pointerdown', (e) => { if (!itemMenu.contains(e.target)) closeMenu(); }, true);

async function addWish(typeId) {
  try {
    const { name, quantity } = await api('/wishlist', { method: 'POST', body: JSON.stringify({ typeId }) });
    notify(quantity > 1 ? `Your Wish List now has ${whole.format(quantity)} × ${name}. ` : `Added ${name} to your Wish List. `, h('a', { href: '#wishlist' }, 'Open Wish List'));
    if (route().page === 'wishlist') await showWishlist();
  } catch (err) { if (me && !(err instanceof LeftPage)) notify(err.message); }
  refreshMenu();
}

document.addEventListener('contextmenu', (e) => {
  closeMenu();
  const { target } = e;
  if (!me || !main.contains(target) || target.closest('input, select, textarea')) return;
  // Selected text keeps the browser's own menu, to copy it.
  const selection = getSelection();
  if (!selection.isCollapsed && selection.containsNode(target, true)) return;
  const el = target.closest('[data-wish]') ?? target.closest('tr')?.querySelector('[data-wish]');
  if (!el) return;
  e.preventDefault();
  hideCard();
  const before = document.activeElement, link = target.closest('a[href]');
  const [thing] = wishing.get(el);
  fill(itemMenu, wishing.get(el).map(({ typeId, name }) => h('button', { type: 'button', role: 'menuitem', onclick: () => { closeMenu(); addWish(typeId); } }, `Add ${name} to Wish List`)),
    h('button', { type: 'button', role: 'menuitem', onclick: () => { closeMenu(); toggleBookmark(thing.typeId, thing.name); } }, bookmarked.has(thing.typeId) ? `Remove ${thing.name} from Bookmarks` : `Bookmark ${thing.name}`),
    // The browser's own menu had this.
    link && h('a', { href: link.getAttribute('href'), target: '_blank', role: 'menuitem', onclick: closeMenu }, 'Open in new tab'));
  itemMenu.onkeydown = (key) => {
    const entries = [...itemMenu.children], at = entries.indexOf(document.activeElement);
    const to = { ArrowDown: at + 1, ArrowUp: at - 1 + entries.length, Home: 0, End: entries.length - 1 }[key.key];
    if (to !== undefined) { key.preventDefault(); entries[to % entries.length].focus(); }
    if (key.key === 'Escape' || key.key === 'Tab') { key.preventDefault(); closeMenu(); before?.focus({ preventScroll: true }); }
  };
  const { top, left } = el.getBoundingClientRect();
  menuFor = { el, top, left };
  itemMenu.showPopover();
  const { width, height } = itemMenu.getBoundingClientRect();
  itemMenu.style.left = `${Math.max(8, Math.min(e.clientX, innerWidth - width - 8))}px`;
  itemMenu.style.top = `${Math.max(8, Math.min(e.clientY, innerHeight - height - 8))}px`;
  itemMenu.firstChild.focus({ preventScroll: true });
});

/** How many units someone has, telling blueprint copies from originals, because a copy can't stand in for an original. */
const unitsHeld = (r, { units, copies }) => !r.blueprint ? whole.format(units)
  : [units > copies && plural(units - copies, 'original'), copies > 0 && plural(copies, 'copy', 'copies')].filter(Boolean).join(', ');

/** Warns that someone already has a thing on their Wish List, and says where. */
function ownedCell(r) {
  if (!r.held) return h('span', { class: 'quiet' }, '–');
  const [most, ...others] = r.places;
  const all = { units: r.held, copies: r.places.reduce((sum, p) => sum + p.copies, 0) };
  return withCard(h('div', { class: 'with-sign more-places', tabIndex: 0, 'aria-describedby': 'hover-card' },
    h('span', { class: 'sign', role: 'img', 'aria-label': `You already own ${r.name}` }),
    h('div', { class: 'place' }, unitsHeld(r, all), h('small', {}, most.name), others.length > 0 && h('small', {}, `and ${plural(others.length, 'more location')}`))),
  () => h('table', {}, h('tbody', {}, h('tr', {}, h('td', {}, h('strong', {}, 'You already own this')), h('td')),
    r.places.map((p) => h('tr', {}, h('td', {}, p.name), h('td', {}, unitsHeld(r, p)))))));
}

const wishSort = { key: 'added', down: true };

async function showWishlist() {
  const { rows } = await forThisPage(api('/wishlist'));
  /** Saves a change and draws the page again where it was. quantity: null takes it off the list */
  const change = (typeId, quantity) => save(`/wishlist/${typeId}`, quantity === null ? { method: 'DELETE' } : { method: 'PUT', body: JSON.stringify({ quantity }) });
  const save = async (path, options) => {
    try {
      await api(path, options);
      notice.hidePopover(); // what it said about the last try
    } catch (err) { if (me) notify(err.message); }
    const place = notePlace();
    try { await showWishlist(); restorePlace(place); } catch (err) { if (me && !(err instanceof LeftPage)) notify(err.message); }
    refreshMenu();
  };
  const nameCell = (r) => !r.blueprint ? itemCell(r, r.group, { whose: 'all' }) : wishable(h('div', { class: 'item' }, icon(r.typeId, 'bp'),
    h('div', {}, r.pageId ? h('a', { href: `#item/${r.pageId}` }, r.name) : r.name, h('small', {}, 'Blueprint'))), r);
  const columns = [
    { key: 'name', label: 'Item', value: (r) => r.name, cell: nameCell },
    { key: 'game', label: 'In game', text: true, cell: (r) => r.onMarket ? marketButton(r.typeId, r.name, 'Open', { class: 'small', 'aria-label': `Open ${r.name} in the in-game market` })
      : h('span', { class: 'quiet', title: 'The market doesn’t trade this. Look for it on contracts.' }, 'Not on the market') },
    { key: 'quantity', label: 'To buy', value: (r) => r.quantity, cell: (r) => h('input', { type: 'number', class: 'units', min: 1, max: 1e9, step: 1, value: r.quantity, 'data-saved': r.quantity,
      'aria-label': `How many ${r.name} to buy`, onchange: (e) => change(r.typeId, Number(e.target.value)) }) },
    { key: 'held', label: 'You have', help: 'Yours and your corporation’s, and where most of it is. Point at one to see every place.', text: true, value: (r) => r.held, cell: ownedCell },
    { key: 'each', label: 'Jita price', help: 'For one unit, on average over everything you want to buy, the way you buy materials in Settings', value: (r) => r.each,
      cell: (r) => r.each === null ? h('span', { class: 'quiet', title: 'There is no price for this in Jita right now' }, 'No Jita price')
        : r.estimate ? h('span', { title: 'There is no price for this in Jita right now. This is the average price across EVE.' }, `~${isk(r.each)}`) : r.short ? h('div', {}, isk(r.each), h('small', { class: 'caution-text', title: 'The rest counts at the highest price' }, `Only ${whole.format(r.quantity - r.short)} for sale`)) : isk(r.each) },
    { key: 'total', label: 'Total', value: (r) => r.total, cell: (r) => isk(r.total) },
    { key: 'volume', label: 'Volume', help: 'With ships packaged', value: (r) => r.volume, cell: (r) => r.volume === null ? '–' : cubic(r.volume) },
    { key: 'added', label: 'Added', help: 'EVE time', value: (r) => r.addedAt, cell: (r) => h('span', { title: time(r.addedAt) }, new Date(r.addedAt).toISOString().slice(0, 10)) },
    { key: 'remove', label: '', cell: (r) => h('button', { type: 'button', class: 'small', 'aria-label': `Remove ${r.name} from the Wish List`, onclick: () => change(r.typeId, null) }, 'Remove') },
  ];
  const grid = table(columns, rows, wishSort, '');
  grid.box.classList.add('tight');
  // Nothing brings the list back, so it takes a second press.
  let sure = false;
  const removeAll = h('button', { type: 'button', class: 'small', onclick: () => {
    if (sure) return save('/wishlist', { method: 'DELETE' });
    sure = true;
    removeAll.textContent = `Press again to remove ${rows.length === 1 ? 'it' : `all ${whole.format(rows.length)}`}`;
    setTimeout(() => { sure = false; removeAll.textContent = 'Remove all'; }, 5000);
  } }, 'Remove all');
  const unpriced = rows.filter((r) => r.total === null).length;
  const forGame = rows.filter((r) => r.onMarket).map((r) => ({ name: r.name, buy: r.quantity }));
  fill(main,
    h('h1', {}, 'Wish List'),
    h('p', { class: 'quiet' }, 'Things you want to buy. Right-click an item or blueprint on any page to add it. Only you see this list. A yellow sign means that you or your corporation already have it.'),
    !rows.length ? h('div', { class: 'empty' }, 'Nothing here yet. Right-click an item or blueprint, for example under ', h('a', { href: '#blueprints' }, 'What To Build'), ', and pick “Add to Wish List”.') : [
      h('div', { class: 'filters' }, traderSelect()),
      h('div', { class: 'step-line wish-total' }, h('p', { class: 'total', role: 'status' }, h('strong', {}, plural(rows.length, 'item')), ' for ', h('strong', {}, `${isk(rows.reduce((sum, r) => sum + (r.total ?? 0), 0))} ISK`),
        unpriced > 0 && `, leaving out ${whole.format(unpriced)} without a price`, ', ', volumeToBuy(rows), ' to ship'),
      forGame.length > 0 && copyButton('Wish List', multibuy(forGame), 'Copy for Multibuy'), removeAll),
      grid.box,
      h('p', { class: 'quiet small' }, `The copied list can be pasted into Multibuy in the game. Adding something again raises its number by one. Things stay here until you remove them, also after you bought them. Jita prices from ${time(me.pricesAt)}. A price with ~ is the average across EVE, for things without a price in Jita.`)]);
}

// ---- Bookmarks ----

let bookmarked = new Set(); // types
let drawBookmarkButton = () => {}; // brings the button on an item's page up to date
const bookmarkSort = { key: 'added', down: true };

/** Draws the Bookmarks page again where it was, if it is open. */
async function redrawBookmarks() {
  if (route().page !== 'bookmarks') return;
  const place = notePlace();
  try { await showBookmarks(); restorePlace(place); } catch (err) { if (me && !(err instanceof LeftPage)) notify(err.message); }
}

// Items open in tabs of their own, so the other tabs hear about a change too.
const otherTabs = new BroadcastChannel('bookmarks');
otherTabs.onmessage = () => { if (me) { refreshMenu(); redrawBookmarks(); } };

async function toggleBookmark(typeId, name) {
  const remove = bookmarked.has(typeId);
  try {
    if (remove) {
      await api(`/bookmarks/${typeId}`, { method: 'DELETE' });
      bookmarked.delete(typeId);
      notify(`Removed ${name} from your Bookmarks.`);
    } else {
      const added = await api('/bookmarks', { method: 'POST', body: JSON.stringify({ typeId }) });
      bookmarked.add(typeId);
      notify(`Added ${added.name} to your Bookmarks. `, h('a', { href: '#bookmarks' }, 'Open Bookmarks'));
    }
  } catch (err) { if (me) notify(err.message); return; }
  drawBookmarkButton();
  otherTabs.postMessage('changed');
  await redrawBookmarks();
  refreshMenu();
}

/** Adds the item of the open page to the bookmarks, or takes it off. */
function bookmarkButton(typeId, name) {
  const button = h('button', { type: 'button', class: 'bookmark', onclick: () => toggleBookmark(typeId, name) });
  drawBookmarkButton = () => {
    const on = bookmarked.has(typeId);
    button.title = on ? 'Remove it from your Bookmarks' : 'Add it to your Bookmarks';
    fill(button, h('span', { 'aria-hidden': 'true' }, on ? '★' : '☆'), on ? ' Bookmarked' : ' Bookmark');
  };
  drawBookmarkButton();
  return button;
}

async function showBookmarks() {
  const { rows } = await forThisPage(api('/bookmarks'));
  const nameCell = (r) => wishable(h('div', { class: 'item' }, itemPicture(r),
    h('div', {}, h('a', { href: `#item/${r.pageId}` }, r.name), h('small', {}, r.blueprint ? 'Blueprint' : r.group))), r);
  const columns = [
    { key: 'name', label: 'Item', value: (r) => r.name, cell: nameCell },
    { key: 'game', label: 'In game', text: true, cell: (r) => r.onMarket ? marketButton(r.typeId, r.name, 'Open', { class: 'small', 'aria-label': `Open ${r.name} in the in-game market` })
      : h('span', { class: 'quiet', title: 'The market doesn’t trade this. Look for it on contracts.' }, 'Not on the market') },
    { key: 'held', label: 'You own', help: 'Everywhere, yours and your corporation’s', value: (r) => r.held, cell: (r) => r.held ? whole.format(r.held) : h('span', { class: 'quiet' }, '–') },
    { key: 'sell', label: 'Jita sell price', help: 'The lowest sell order', value: (r) => r.sell ?? r.average, cell: (r) => priceCell({ sell: r.sell, estimate: r.sell === null && r.average !== null, jita: r.sell ?? r.average }) },
    { key: 'buy', label: 'Jita buy price', help: 'The highest buy order', value: (r) => r.buy, cell: (r) => isk(r.buy) },
    ...(rows[0]?.changes ?? []).map(({ period }, i) => ({ key: `change${period}`, label: periodName(period), help: `How the lowest sell price in Jita 4-4 moved over ${periodName(period)}`, value: (r) => r.changes[i].changePct,
      cell: (r) => changeCell(r.changes[i].changePct, 'No dependable Jita sell price for now or for back then') })),
    { key: 'added', label: 'Added', help: 'EVE time', value: (r) => r.addedAt, cell: (r) => h('span', { title: time(r.addedAt) }, new Date(r.addedAt).toISOString().slice(0, 10)) },
    { key: 'remove', label: '', cell: (r) => h('button', { type: 'button', class: 'small', 'aria-label': `Remove ${r.name} from your Bookmarks`, onclick: () => toggleBookmark(r.typeId, r.name) }, 'Remove') },
  ];
  const grid = table(columns, rows, bookmarkSort, '');
  grid.box.classList.add('tight');
  fill(main,
    h('h1', {}, 'Bookmarks'),
    h('p', { class: 'quiet' }, 'Items you want to find again. Press Bookmark on an item’s page, or right-click an item or blueprint on any page. Only you see this list.'),
    !rows.length ? h('div', { class: 'empty' }, 'Nothing here yet. Find an item under ', h('a', { href: '#research' }, 'Market Research'), ', right-click it and pick “Bookmark”.') : [
      h('div', { class: 'filters' }, traderSelect()),
      grid.box,
      h('p', { class: 'quiet small' }, `Jita prices from ${time(me.pricesAt)}. A price with ~ is the average across EVE, for things nobody sells in Jita.`)]);
}

// ---- Jobs ----

const ACTIVITIES = {
  manufacturing: 'Manufacturing', reaction: 'Reaction', invention: 'Invention', copying: 'Copying',
  material: 'Material research', time: 'Time research', reverse: 'Reverse engineering', other: 'Other',
};
// Only offered as a filter when there are such jobs
const RARE_ACTIVITIES = ['reverse', 'other'];
const JOB_STATUSES = { ready: 'Ready to deliver', active: 'Running', paused: 'Paused' };

const jobFilter = { text: '', activity: '', status: '' };
const jobSort = { key: 'ends', down: false };
let tickPage = null; // keeps the times on the open page current

function jobTimeLeft(ms) {
  const minutes = Math.ceil(ms / 60_000);
  const days = Math.floor(minutes / 1440), hours = Math.floor(minutes / 60) % 24;
  if (days) return `${days} d ${hours} h`;
  return hours ? `${hours} h ${minutes % 60} min` : `${minutes} min`;
}

/** How long ago something was, in its largest unit: "45 min ago", "9 h ago" or "3 d ago". */
function timeAgo(at) {
  const minutes = Math.max(0, Math.floor((Date.now() + clock.ahead - at) / 60_000));
  return `${minutes < 60 ? `${minutes} min` : minutes < 1440 ? `${Math.floor(minutes / 60)} h` : `${Math.floor(minutes / 1440)} d`} ago`;
}

/** How long until an item is compared again: "in 4 min". The server starts a round every minute, so an item that is due can wait a moment. */
function nextRefresh(at) {
  const minutes = Math.ceil((at - Date.now() - clock.ahead) / 60_000);
  return minutes > 0 ? `in ${minutes} min` : 'now';
}

/** Says which logins or refusals keep jobs, contracts, market orders, wallets or colonies from showing, and what to do about each. */
function readProblems({ logins, waiting, errors, reading }, noun) {
  const and = (list) => list.filter(Boolean).join(' and ');
  return [
    logins.length > 0 && h('section', { class: 'panel' }, h('h2', {}, `Some ${noun} need a new EVE sign-in`),
      logins.map((l) => h('div', { class: 'person' },
        h('div', {}, h('strong', {}, l.name), h('div', { class: 'small quiet' }, l.expired
          ? `The EVE login expired, so new ${noun} don’t show.`
          : `Signed in before the app could read ${noun}. Sign in with this character again to see ${and([l.own && `its ${noun}`, l.corporation && `those of ${l.corporation}`])}.`)),
        h('a', { class: 'button end', href: `/auth/login${l.corp ? '?corp=1' : ''}` }, 'Sign in again')))),
    waiting.length > 0 && h('p', { class: 'small' }, `To show the ${noun} of ${and(waiting)}, a director has to sign in to this app again.`),
    errors.map((e) => h('p', { class: 'small bad' }, `Couldn’t read the ${noun} of ${e.name}: ${e.error.replace(/\.?$/, '.')} ${e.readAt ? `Showing them as of ${time(e.readAt)}.` : ''}`)),
    reading.length > 0 && h('p', { class: 'small quiet' }, `Reading the ${noun} of ${and(reading)}. They appear here within a few minutes.`),
  ];
}

const SLOT_KINDS = { manufacturing: 'Manufacturing', science: 'Science', reaction: 'Reactions' };

/** How many more jobs each character can start. draw() keeps it current as jobs finish. */
function slotList(characters, now) {
  const isReady = (j) => j.status === 'ready' || (j.status === 'active' && j.endsAt <= now());
  /** free is null when the skills or jobs aren't known */
  const count = (c, kind) => {
    const { total, jobs } = c.slots[kind];
    const running = jobs.filter((j) => j.status === 'active' && !isReady(j));
    return { total, free: total === null || !c.jobsKnown ? null : Math.max(0, total - jobs.length), ready: jobs.filter(isReady).length,
      next: running.length ? Math.min(...running.map((j) => j.endsAt)) : null };
  };
  const cell = ({ total, free, ready, next }) => {
    if (free === null) return h('td', {}, h('span', { class: 'quiet' }, '–'));
    const soon = ready ? `${whole.format(ready)} ready to deliver` : !free && next !== null && `next in ${jobTimeLeft(next - now())}`;
    return h('td', { title: `Out of ${plural(total, 'slot')}` }, h('strong', { class: free ? 'good' : 'quiet' }, whole.format(free)), soon && h('small', {}, soon));
  };
  const kinds = Object.keys(SLOT_KINDS), body = h('tbody');
  let shown;
  const draw = () => {
    const counts = characters.map((c) => kinds.map((kind) => count(c, kind)));
    const state = JSON.stringify(counts.flat().map((n) => [n.free, n.ready, !n.free && n.next !== null && jobTimeLeft(n.next - now())]));
    if (state === shown) return;
    shown = state;
    // Characters that aren't known yet can't be added up.
    const known = counts.filter((row) => row.every((n) => n.free !== null));
    const sum = (i, key) => known.reduce((n, row) => n + row[i][key], 0);
    fill(body, characters.map((c, i) => h('tr', {}, h('td', {}, c.name,
      c.slots.manufacturing.total === null && h('small', {}, 'Skills not known yet'),
      !c.jobsKnown && h('small', {}, 'Jobs not read yet'),
      c.corporationUnread && h('small', { title: 'The app can’t see the jobs of this corporation until a director connects it. Jobs this character started for it also take slots.' }, 'Without corporation jobs')),
    counts[i].map(cell))),
    known.length > 1 && h('tr', {}, h('td', {}, h('strong', {}, 'Total'), known.length < characters.length && h('small', {}, 'Of the characters above that are known')), kinds.map((_, i) => h('td', { title: `Out of ${plural(sum(i, 'total'), 'slot')}` }, h('strong', {}, whole.format(sum(i, 'free')))))));
  };
  draw();
  const logins = me.demo ? [] : characters.filter((c) => c.needsLogin);
  return { draw, el: h('section', { class: 'slots' }, h('h2', {}, 'Free job slots'),
    h('div', { class: 'scroll' }, h('table', {}, headRow('Character', ...Object.values(SLOT_KINDS)), body)),
    logins.map((c) => h('p', { class: 'small' }, `The app can’t read the skills of ${c.name} yet, so it can’t count its slots. `, loginLink(me.characters.find((m) => m.id === c.id)))),
    h('p', { class: 'quiet small' }, 'Science is research, copying and invention. A finished job keeps its slot until you deliver it.')) };
}

async function showJobs() {
  const { rows, slots, problems } = await forThisPage(api(`/jobs?owner=${owner}`));
  const now = () => Date.now() + clock.ahead;
  const status = (r) => r.status === 'active' && r.endsAt <= now() ? 'ready' : r.status;
  const owners = new Map(ownerOptions());
  const statusCell = (r) => {
    const s = status(r);
    const share = Math.min(100, Math.max(0, (now() - r.startsAt) / (r.endsAt - r.startsAt) * 100));
    return h('div', {}, h('span', { class: `job-status ${s}` }, JOB_STATUSES[s]),
      s === 'active' && [h('small', { 'data-ends': r.endsAt }, `${jobTimeLeft(r.endsAt - now())} left`),
        h('progress', { max: 100, value: share, 'aria-label': 'Done so far' })]);
  };
  const makes = (r) => r.units !== null ? whole.format(r.units)
    : r.runsPerCopy ? h('div', {}, `${whole.format(r.runs)} cop${r.runs > 1 ? 'ies' : 'y'}`, h('small', {}, `${whole.format(r.runsPerCopy)} run${r.runsPerCopy > 1 ? 's' : ''} each`))
      : r.chance ? h('div', {}, 'Blueprint copies', h('small', {}, `${(r.chance * 100).toFixed(1)}% chance per run`)) : '–';
  const picture = (r) => r.hasPage ? 'icon' : ['copying', 'invention'].includes(r.activity) ? 'bpc' : 'bp';
  const nameCell = (r) => r.hasPage ? itemCell(r, ACTIVITIES[r.activity])
    : wishable(h('div', { class: 'item' }, icon(r.typeId, picture(r)), h('div', {}, r.name, h('small', {}, ACTIVITIES[r.activity]))), r);
  const columns = [
    { key: 'name', label: 'Item', value: (r) => r.name, cell: nameCell },
    { key: 'status', label: 'Status', text: true, rising: true, value: (r) => Object.keys(JOB_STATUSES).indexOf(status(r)), cell: statusCell },
    { key: 'ends', label: 'Finishes', help: 'EVE time', rising: true, value: (r) => r.status === 'paused' ? null : r.endsAt,
      cell: (r) => r.status === 'paused' ? h('span', { class: 'quiet', title: 'Not known until the facility is back online' }, '–')
        : h('div', {}, eveClock(r.endsAt), h('small', {}, new Date(r.endsAt).toISOString().slice(0, 10))) },
    { key: 'runs', label: 'Runs', value: (r) => r.runs, cell: (r) => whole.format(r.runs) },
    { key: 'units', label: 'Makes', value: (r) => r.units, cell: makes },
    { key: 'location', label: 'Location', text: true, value: (r) => r.location,
      cell: (r) => h('div', { class: 'place', title: r.location }, r.location ?? 'Unknown location') },
    { key: 'owner', label: 'For', help: 'The character or corporation the job belongs to', text: true, value: (r) => owners.get(r.owner),
      cell: (r) => h('div', {}, owners.get(r.owner)?.replace(' (corporation)', ''), r.owner.startsWith('corp:') && h('small', {}, `Started by ${r.installer ?? 'someone unknown'}`)) },
  ];
  const matches = () => rows.filter((r) => (!jobFilter.activity || r.activity === jobFilter.activity) &&
    (!jobFilter.status || status(r) === jobFilter.status) &&
    `${r.name} ${r.location ?? ''} ${r.installer ?? ''}`.toLowerCase().includes(jobFilter.text.toLowerCase()));
  const grid = table(columns, matches(), jobSort, rows.length ? 'Nothing matches these filters.' : 'No active jobs.');
  const total = h('p', { class: 'total', role: 'status' });
  const readyOnes = () => rows.filter((r) => status(r) === 'ready').length;
  let ready;
  const drawTotal = () => {
    ready = readyOnes();
    const shown = matches();
    fill(total, visible(Object.entries(JOB_STATUSES).map(([key, label]) => {
      const n = shown.filter((r) => status(r) === key).length;
      return n > 0 && h('span', {}, h('strong', {}, whole.format(n)), ` ${label.toLowerCase()}`);
    })).flatMap((part, i) => i ? [', ', part] : [part]));
  };

  // Everyday kinds always have a place, so the tiles don't move around as jobs come and go.
  const offered = Object.entries(ACTIVITIES).filter(([key]) => !RARE_ACTIVITIES.includes(key) || key === jobFilter.activity || rows.some((r) => r.activity === key));
  const activitySelect = select('Activity', [['', 'All activities'], ...offered], jobFilter.activity, (v) => { jobFilter.activity = v; refilter(); });
  // One tile per activity, counting every job of the chosen owner whatever the other filters say
  const tiles = [['', 'All activities'], ...offered].map(([key, label]) => {
    const count = h('strong'), rest = h('small');
    const el = h('button', { class: 'tile', type: 'button', onclick: () => {
      jobFilter.activity = key && jobFilter.activity !== key ? key : '';
      activitySelect.value = jobFilter.activity;
      refilter();
    } }, h('span', {}, label), count, rest);
    return { el, draw() {
      const n = { active: 0, ready: 0, paused: 0 };
      for (const r of rows) if (!key || r.activity === key) n[status(r)]++;
      fill(count, whole.format(n.active), h('span', {}, ' running'));
      fill(rest, [n.ready && `${whole.format(n.ready)} ready`, n.paused && `${whole.format(n.paused)} paused`].filter(Boolean).join(', '));
      el.classList.toggle('none', !n.active);
      el.setAttribute('aria-pressed', jobFilter.activity === key);
    } };
  });
  const drawTiles = () => { for (const t of tiles) t.draw(); };
  const refilter = () => { grid.filter(matches()); drawTotal(); drawTiles(); };
  drawTotal();
  drawTiles();
  const slotTable = slotList(slots, now);

  fill(main,
    h('h1', {}, 'Jobs'),
    h('p', { class: 'quiet' }, 'Industry jobs that are running, paused, or done and waiting to be delivered in game.'),
    problems && readProblems(problems, 'jobs'),
    slotTable.el,
    h('div', { class: 'tiles', role: 'group', 'aria-label': 'Running jobs by activity' }, tiles.map((t) => t.el)),
    h('div', { class: 'filters' },
      h('input', { type: 'search', placeholder: 'Search items, locations or people', 'aria-label': 'Search items, locations or people', value: jobFilter.text,
        oninput: (e) => { jobFilter.text = e.target.value; refilter(); } }),
      select('Whose jobs', ownerOptions(), owner, (v) => { owner = v; assetFilter.location = ''; show(); }),
      activitySelect,
      select('Status', [['', 'Any status'], ...Object.entries(JOB_STATUSES)], jobFilter.status, (v) => { jobFilter.status = v; refilter(); })),
    total, grid.box,
    !me.corporations.length && h('p', { class: 'quiet small' }, 'Corporation jobs show here once a Director or the CEO connects the corporation, or a director approves you. ', h('a', { href: '#characters' }, 'Go to Characters')));

  tickPage = () => {
    slotTable.draw();
    // A job finished: its status, the counts and maybe the filters change.
    if (readyOnes() !== ready) return refilter();
    for (const el of grid.box.querySelectorAll('[data-ends]')) {
      const text = `${jobTimeLeft(el.dataset.ends - now())} left`;
      if (el.textContent !== text) el.textContent = text;
    }
  };
}

// ---- Build Ledger ----

const BUILD_STATES = { sold: 'Sold', part: 'Partly sold', unsold: 'Not sold yet', used: 'Used in other builds' };
const BUILD_SPANS = ['7', '30', '90', '365'];
const profitFilter = { text: '', state: '', period: '90' };
const profitSort = { key: 'built', down: true };
const unfoldedBuilds = new Set();

/** What became of the units of a build. */
const buildState = (r) => r.sold >= r.units ? 'sold' : r.sold > 0 ? 'part' : r.used >= r.units ? 'used' : 'unsold';

/** The row below an unfolded build, with everything that went into it. */
function costsRow(r, columns) {
  const uses = r.uses.filter((u) => u.found > 0 || u.cost !== 0); // copies that cost nothing say nothing
  const source = (u) => u.found >= u.quantity ? 'On record' : u.found > 0 ? `${whole.format(u.found)} on record, others at a Jita price`
    : u.copy ? 'Not on record, at what a copy costs now' : 'Not on record, at a Jita price';
  return h('tr', { class: 'under' }, h('td', { colSpan: columns }, h('div', { class: 'contents', id: `costs-${r.id}` },
    h('div', { class: 'scroll' }, h('table', {}, headRow('What went in', 'Units', 'Cost each', 'Cost', 'Where the cost comes from'), h('tbody', {},
      uses.map((u) => h('tr', {},
        h('td', {}, u.copy ? h('div', { class: 'item' }, icon(u.typeId, 'bpc'), h('div', {}, u.name, h('small', {}, 'Runs of a copy'))) : itemCell(u)),
        h('td', {}, whole.format(u.quantity)), h('td', {}, u.cost === null ? '–' : isk(u.cost / u.quantity)), h('td', {}, isk(u.cost)), h('td', {}, source(u)))),
      h('tr', {}, h('td', {}, 'Job fee'), h('td', {}, '–'), h('td', {}, '–'), h('td', {}, isk(r.fee)), h('td', {}, r.feeKnown ? 'What EVE charged' : 'Not on record, at today’s fee'))))),
    h('p', { class: 'quiet small' }, `Started ${time(r.startedAt)}.`, r.me !== null && ` Counted with ME ${r.me}${r.meKnown ? '' : ', a guess, because the app never saw the blueprint of this job'}.`))));
}

async function showBuildLedger() {
  const data = await forThisPage(api(`/build-ledger?owner=${owner}`));
  const { rows, problems } = data, owners = new Map(ownerOptions());
  const asked = new Set(problems.wallets?.logins.map((l) => l.name)); // one new sign-in covers both
  const colored = (n, text) => h('span', { class: n < 0 ? 'bad' : n > 0 ? 'good' : '' }, text);
  const unfoldButton = (r) => {
    const button = h('button', { type: 'button', class: 'unfold', 'aria-expanded': String(unfoldedBuilds.has(r.id)), 'aria-controls': `costs-${r.id}`,
      'aria-label': `What went into ${r.name}`, title: 'Show what went into it', onclick: () => {
        const row = button.closest('tr'), open = !unfoldedBuilds.has(r.id);
        unfoldedBuilds[open ? 'add' : 'delete'](r.id);
        if (open) row.after(costsRow(r, columns.length)); else row.nextElementSibling.remove();
        button.setAttribute('aria-expanded', String(open));
      } });
    return button;
  };
  const note = (r) => `${plural(r.runs, 'run')}${owner === 'all' ? `, ${owners.get(r.owner)?.replace(' (corporation)', '')}` : ''}`;
  const columns = [
    { key: 'name', label: 'Build', value: (r) => r.name, cell: (r) => h('div', { class: 'item' }, unfoldButton(r),
      r.hasPage ? itemCell(r, note(r)) : wishable(h('div', { class: 'item' }, icon(r.typeId), h('div', {}, r.name, h('small', {}, note(r)))), r)) },
    { key: 'built', label: 'Delivered', help: 'EVE time', value: (r) => r.finishedAt, cell: (r) => h('div', { title: time(r.finishedAt) }, new Date(r.finishedAt).toISOString().slice(0, 10)) },
    { key: 'cost', label: 'Real cost', help: 'What the materials, the job fee and the blueprint copy cost', value: (r) => r.cost,
      cell: (r) => h('div', {}, isk(r.cost), r.each !== null && h('small', {}, `${isk(r.each)} each`)) },
    { key: 'recorded', label: 'On record', help: 'How much of the cost comes from purchases and fees on record. The rest counts at Jita prices, so the lower this is, the rougher the estimate.', value: (r) => r.recordedPct,
      cell: (r) => r.recordedPct === null ? '–' : h('span', { class: r.recordedPct < 50 && 'caution-text' }, `${Math.floor(r.recordedPct + 1e-6)}%`) },
    { key: 'sold', label: 'Sold', value: (r) => r.sold / r.units, cell: (r) => h('div', {}, `${whole.format(r.sold)} of ${whole.format(r.units)}`,
      r.used > 0 && h('small', {}, `${whole.format(r.used)} used in builds`)) },
    { key: 'received', label: 'Sold for', help: 'After sales tax and broker fee', value: (r) => r.sold ? r.received : null, cell: (r) => r.sold ? h('div', {}, isk(r.received), h('small', {}, `${isk(r.received / r.sold)} each`)) : '–' },
    { key: 'profit', label: 'Real profit', help: 'On the units that are sold', value: (r) => r.profit,
      cell: (r) => r.profit === null ? '–' : h('div', {}, colored(r.profit, signed(r.profit)), h('small', {}, percent(r.margin))) },
  ];
  const matches = () => rows.filter((r) => (!profitFilter.state || buildState(r) === profitFilter.state) &&
    r.finishedAt >= Date.now() + clock.ahead - Number(profitFilter.period) * 86_400_000 && r.name.toLowerCase().includes(profitFilter.text.toLowerCase()));
  const grid = table(columns, matches(), profitSort, rows.length ? 'No builds match these filters.' : 'No delivered builds on record yet. They appear here once a manufacturing job or reaction is delivered.',
    (r) => unfoldedBuilds.has(r.id) ? costsRow(r, columns.length) : null);
  grid.box.classList.add('tight', 'contract-list');
  const total = h('p', { class: 'total', role: 'status' });
  const drawTotal = () => {
    const list = matches(), sold = list.filter((r) => r.profit !== null), unknown = list.filter((r) => r.sold && r.profit === null);
    const profit = sold.reduce((n, r) => n + r.profit, 0);
    fill(total, h('strong', {}, plural(list.length, 'build')), sold.length > 0 && [`. What is sold of ${sold.length === 1 ? 'one' : whole.format(sold.length)} of them earned about `, h('strong', { class: profit < 0 ? 'bad' : 'good' }, `${signed(profit)} ISK`)],
      unknown.length > 0 && h('span', { class: 'quiet' }, `, leaving out ${plural(unknown.length, 'build')} with a cost nobody knows`));
  };
  const refilter = () => { grid.filter(matches()); drawTotal(); };
  drawTotal();

  fill(main,
    h('h1', {}, 'Build Ledger'),
    h('p', { class: 'quiet' }, 'What your finished builds cost with the prices you paid, and what they earned once sold.'),
    h('div', { class: 'caution' }, h('strong', {}, 'These figures are estimates.'), ' EVE doesn’t say which materials went into which job, or which unit was sold. The app takes the oldest first: each job uses the oldest materials you bought or made, and each sale sells the oldest unit.'),
    problems.wallets && readProblems(problems.wallets, 'wallets'),
    problems.jobs && readProblems({ ...problems.jobs, logins: problems.jobs.logins.filter((l) => !asked.has(l.name)) }, 'jobs'),
    h('div', { class: 'filters' },
      h('input', { type: 'search', placeholder: 'Search items', 'aria-label': 'Search items', value: profitFilter.text, oninput: (e) => { profitFilter.text = e.target.value; refilter(); } }),
      select('Whose builds', ownerOptions(), owner, (v) => { owner = v; assetFilter.location = ''; show(); }),
      select('Delivered in', BUILD_SPANS.map((d) => [d, `Delivered: last ${periodName(d)}`]), profitFilter.period, (v) => { profitFilter.period = v; refilter(); }),
      select('Sold or not', [['', 'Sold or not'], ...Object.entries(BUILD_STATES)], profitFilter.state, (v) => { profitFilter.state = v; refilter(); }),
      traderSelect()),
    total, grid.box,
    h('p', { class: 'quiet small' }, data.since ? `Purchases and sales are on record since ${time(data.since)}.` : 'No market purchases or sales are on record yet. The app reads them every hour.',
      ' Materials from before that, or that you mined, looted or got by contract, count at the Jita price of the day the job started, or today’s when that isn’t known. Sales by contract aren’t counted. Purchases by all characters and corporations you can see count together, whoever built with them.'),
    h('p', { class: 'quiet small' }, `Sales count with ${feeText(data.salesTax)} sales tax${data.brokerFee ? ` and a ${feeText(data.brokerFee)} broker fee` : ''}${data.buyFee ? `, and purchases with a ${feeText(data.buyFee)} broker fee` : ''}. `, feesFrom()));
}

// ---- Contracts ----

const CONTRACT_TYPES = { item_exchange: 'Item exchange', courier: 'Courier', auction: 'Auction', loan: 'Loan', unknown: 'Other' };
// In the order the status column sorts them: what may need attention comes first.
const CONTRACT_STATES = {
  overdue: 'Overdue', progress: 'In progress', open: 'Open', ended: 'Auction ended', expired: 'Expired', finished: 'Finished',
  failed: 'Failed', rejected: 'Rejected', cancelled: 'Cancelled', reversed: 'Reversed', deleted: 'Deleted',
};
// Only offered as a filter when there are such contracts
const RARE_STATES = ['ended', 'rejected', 'cancelled', 'reversed', 'deleted'];

const contractFilter = { text: '', type: '', state: '' };
const contractSort = { key: 'issued', down: true };

/** EVE keeps calling a contract outstanding after its time is up, until the issuer deletes it or claims what is in it. */
function contractState(c, now = Date.now() + clock.ahead) {
  if (c.status === 'outstanding') return c.expiresAt > now ? 'open' : c.type === 'auction' && (c.highestBid || c.bids?.length) ? 'ended' : 'expired';
  if (c.status === 'in_progress') return c.dueAt && c.dueAt <= now ? 'overdue' : 'progress';
  return c.status.startsWith('finished') ? 'finished' : c.status;
}
const stateLabel = (state) => h('span', { class: `contract-state ${state}` }, CONTRACT_STATES[state] ?? state);

const contractFrom = (c) => c.forCorporation ? c.issuerCorporation : c.issuer;
const contractTo = (c) => c.acceptor ?? c.assignee ?? (c.availability === 'public' ? 'Public' : 'Unknown name');

const itemPicture = (i) => icon(i.typeId, !i.blueprint ? 'icon' : i.copy ? 'bpc' : 'bp');
/** What a contract is, for people: what is in it, or its title when EVE won't say. */
const contractName = (c) => c.name || c.title || CONTRACT_TYPES[c.type];
const NO_ITEMS = { pending: 'Contents still loading', hidden: 'EVE doesn’t say what is in it', known: 'No items' };

/** A contract's items, with what they are worth together. */
const contractItems = (items, { worth, unpriced }) => [
  pricedItems(items),
  h('p', { class: 'total' }, 'Worth ', h('strong', {}, worth === null ? 'an unknown amount' : `${isk(worth)} ISK`), ' in Jita',
    worth !== null && unpriced > 0 && `, leaving out ${unpriced} item${unpriced > 1 ? 's' : ''} without a Jita price`)];

// The contracts that are unfolded in the list, so they still are after sorting, filtering or coming back
const unfoldedContracts = new Set();

/** The row below an unfolded contract, with everything in it. */
function contentsRow(c, columns) {
  const box = h('div', { class: 'contents', id: `contents-${c.id}` }, h('p', { class: 'quiet' }, 'Loading…'));
  latePart(`/contracts/${c.id}`, (full) => {
    const given = full.items.filter((i) => i.included), wanted = full.items.filter((i) => !i.included);
    fill(box, given.length > 0 && contractItems(given, full.given),
      wanted.length > 0 && [h('h3', {}, given.length ? 'The issuer wants in return' : 'The issuer wants'), contractItems(wanted, full.wanted)],
      !full.items.length && h('p', { class: 'quiet' }, `${NO_ITEMS[full.itemsState]}.`));
  }).catch((err) => { if (me && !(err instanceof LeftPage)) fill(box, h('p', { class: 'bad' }, err.message)); });
  return h('tr', { class: 'under' }, h('td', { colSpan: columns }, box));
}

async function showContracts() {
  const { rows, problems } = await pageData(`/contracts?owner=${owner}`);
  // With more kinds of item in it, unfolding it shows them to right-click.
  const unfoldButton = (c) => {
    if (!c.first) return h('span', { class: 'unfold' });
    const button = h('button', { type: 'button', class: 'unfold', 'aria-expanded': String(unfoldedContracts.has(c.id)), 'aria-controls': `contents-${c.id}`,
      'aria-label': `What’s in ${contractName(c)}`, title: 'Show what’s inside', onclick: () => {
        const row = button.closest('tr'), open = !unfoldedContracts.has(c.id);
        unfoldedContracts[open ? 'add' : 'delete'](c.id);
        if (open) row.after(contentsRow(c, columns.length)); else row.nextElementSibling.remove();
        button.setAttribute('aria-expanded', String(open));
      } });
    return button;
  };
  const nameCell = (c) => wishable(h('div', { class: 'item' }, unfoldButton(c), c.first ? itemPicture(c.first) : h('img', { alt: '', style: 'visibility: hidden' }),
    h('div', {}, h('a', { href: `#contract/${c.id}` }, contractName(c), c.first?.copy && ' (copy)'),
      h('small', {}, !c.first ? NO_ITEMS[c.itemsState] : [c.onlyWants && 'Wanted: ', c.first.quantity > 1 && `${whole.format(c.first.quantity)} units`,
        c.first.quantity > 1 && c.kinds > 1 && ', ', c.kinds > 1 && `and ${c.kinds - 1} more kind${c.kinds > 2 ? 's' : ''}`]),
      c.title && c.first && h('small', {}, `“${c.title}”`))), c.kinds === 1 && { typeId: c.first?.typeId, name: contractName(c) });
  // The one amount that matters most for each kind of contract, with the others under it
  const amount = (c) => c.type === 'courier' ? c.reward : c.type === 'auction' ? c.highestBid ?? c.price : c.price || c.reward || 0;
  const amountNote = (c) => c.type === 'courier' ? c.collateral > 0 && `${isk(c.collateral)} collateral`
    : c.type === 'auction' ? (c.bids ? `${whole.format(c.bids)} bid${c.bids > 1 ? 's' : ''}` : 'starting bid') : !c.price && c.reward > 0 && 'reward';
  const ends = (c) => ({ open: ['expires', c.expiresAt], progress: ['due', c.dueAt], overdue: ['was due', c.dueAt],
    expired: ['expired', c.expiresAt], ended: ['ended', c.expiresAt], finished: ['completed', c.completedAt] }[contractState(c)] ?? ['', c.completedAt]);
  const date = (ms, note) => ms ? h('div', { title: time(ms) }, new Date(ms).toISOString().slice(0, 10), note && h('small', {}, note)) : h('span', { class: 'quiet' }, '–');
  const who = (name, note) => h('div', { class: 'place', title: name }, name, note && h('small', {}, note));
  const columns = [
    { key: 'name', label: 'Contract', value: contractName, cell: nameCell },
    { key: 'state', label: 'Status', text: true, rising: true, value: (c) => Object.keys(CONTRACT_STATES).indexOf(contractState(c)),
      cell: (c) => h('div', {}, stateLabel(contractState(c)), h('small', {}, CONTRACT_TYPES[c.type], c.type === 'courier' && c.volume !== null && `, ${cubic(c.volume)}`)) },
    { key: 'amount', label: 'Price', help: 'The reward when the issuer pays, and the highest bid for auctions', value: amount, cell: (c) => h('div', {}, isk(amount(c)), h('small', {}, amountNote(c))) },
    { key: 'worth', label: 'Worth in Jita', help: 'Everything the issuer puts in, at your Jita price', value: (c) => c.worth,
      cell: (c) => h('div', {}, isk(c.worth), c.worth !== null && c.unpriced > 0 && h('small', {}, `${c.unpriced} without a price`)) },
    { key: 'from', label: 'From and to', help: 'Who issued it, and who accepted it or can accept it', text: true, rising: true, value: contractFrom,
      cell: (c) => who(contractFrom(c), `${c.acceptor ? 'accepted by' : 'to'} ${contractTo(c)}`) },
    { key: 'location', label: 'Location', text: true, rising: true, value: (c) => c.from,
      cell: (c) => who(c.from ?? '–', c.type === 'courier' && c.to && `to ${c.to}`) },
    { key: 'issued', label: 'Issued', value: (c) => c.issuedAt, cell: (c) => date(c.issuedAt) },
    { key: 'ends', label: 'Ends', help: 'When it expires, is due, or was completed', rising: true, value: (c) => ends(c)[1], cell: (c) => date(ends(c)[1], ends(c)[0]) },
  ];
  const text = (c) => [c.itemNames, c.title, c.issuer, c.issuerCorporation, c.assignee, c.acceptor, c.from, c.to].join(' ').toLowerCase();
  const matches = () => rows.filter((c) => (!contractFilter.type || c.type === contractFilter.type) &&
    (!contractFilter.state || contractState(c) === contractFilter.state) && text(c).includes(contractFilter.text.toLowerCase()));
  const grid = table(columns, matches(), contractSort, rows.length ? 'Nothing matches these filters.' : 'No contracts in the last 30 days.',
    (c) => c.first && unfoldedContracts.has(c.id) ? contentsRow(c, columns.length) : null);
  grid.box.classList.add('contract-list');
  const total = h('p', { class: 'total', role: 'status' });
  const drawTotal = () => {
    const counts = Map.groupBy(matches(), (c) => contractState(c));
    fill(total, Object.entries(CONTRACT_STATES).filter(([state]) => counts.has(state))
      .flatMap(([state, label], i) => [i > 0 && ', ', h('strong', {}, whole.format(counts.get(state).length)), ` ${label.toLowerCase()}`]));
  };
  const refilter = () => { grid.filter(matches()); drawTotal(); };
  drawTotal();
  const present = (key, filter, has) => key === filter || rows.some(has);

  fill(main,
    h('h1', {}, 'Contracts'),
    h('p', { class: 'quiet' }, 'Contracts you or your corporation issued, accepted or were offered. EVE lists those from the last 30 days, and older ones still in progress. Press the arrow next to a contract to see what’s inside.'),
    problems && readProblems(problems, 'contracts'),
    h('div', { class: 'filters' },
      h('input', { type: 'search', placeholder: 'Search items, people, titles or locations', 'aria-label': 'Search items, people, titles or locations', value: contractFilter.text,
        oninput: (e) => { contractFilter.text = e.target.value; refilter(); } }),
      select('Whose contracts', ownerOptions(), owner, (v) => { owner = v; assetFilter.location = ''; show(); }),
      select('Type', [['', 'All types'], ...Object.entries(CONTRACT_TYPES).filter(([key]) => !['loan', 'unknown'].includes(key) || present(key, contractFilter.type, (c) => c.type === key))], contractFilter.type,
        (v) => { contractFilter.type = v; refilter(); }),
      select('Status', [['', 'Any status'], ...Object.entries(CONTRACT_STATES).filter(([key]) => !RARE_STATES.includes(key) || present(key, contractFilter.state, (c) => contractState(c) === key))], contractFilter.state,
        (v) => { contractFilter.state = v; refilter(); })),
    total, grid.box,
    !me.corporations.length && h('p', { class: 'quiet small' }, 'Corporation contracts show here once a Director or the CEO connects the corporation, or a director approves you. ', h('a', { href: '#characters' }, 'Go to Characters')));
}

// ---- Market orders ----

// In the order the status column sorts them: what may need attention comes first.
const ORDER_STATES = { beaten: 'Undercut or outbid', tied: 'Tied for best', opened: 'Pending Refresh', best: 'Best price', hidden: 'Can’t compare', pending: 'Comparing' };
// Only offered as a filter when there are such orders
const RARE_ORDER_STATES = ['opened', 'hidden', 'pending'];
const orderStateName = (o) => o.state === 'beaten' ? (o.buy ? 'Outbid' : 'Undercut') : o.state === 'best' ? (o.buy ? 'Highest buy' : 'Lowest sell') : ORDER_STATES[o.state];
/** Where an order comes when sorted by status. Those with a single small order ahead come after the others that are beaten, because they may not need a new price. */
const statusRank = (o) => Object.keys(ORDER_STATES).indexOf(o.state) + (o.smallAhead ? 0.5 : 0);
const ORDER_NOTES = {
  opened: 'You opened this item in the game, so its price may have changed. It is checked again about 5 minutes after that.',
  hidden: 'EVE only shows a structure’s market to characters who can use it.',
  pending: 'The prices at this station are read within a few minutes.',
};

// How long the server waits before it checks an order again that someone opened in the game
const OPENED_WAIT_MS = 5 * 60_000;

const MIN_ORDER_MARGIN = 'min-order-margin'; // kept in this browser
const orderFilter = { text: '', side: '', state: '', station: JITA_STATION, minMargin: localStorage.getItem(MIN_ORDER_MARGIN) ?? '' };
/** Several orders for one item, one of which has the best price: nothing to do there, so it is only listed when asked for. */
const isSettled = (o) => o.state === 'best' && o.also.orders > 0;
const orderSort = { key: 'state', down: false };

/** Warns that the only order ahead is so small that it may sell out before a new price is worth it. */
const smallAheadSign = (o) => withCard(h('span', { class: 'sign', tabIndex: 0, role: 'img', 'aria-label': `Only one small order is ahead of yours for ${o.name}`, 'aria-describedby': 'hover-card' }),
  () => {
    const own = [o.id, ...o.also.ids], { units, daily, reason, top } = o.smallAhead;
    const share = (of) => units / of < 0.001 ? 'under 0.1%' : `${(units / of * 100).toFixed(1)}%`;
    return [h('p', {}, h('strong', {}, 'Only one small order is ahead of you, so consider waiting')),
      h('p', {}, reason === 'day' ? 'It has 10% or less of what sells in a day.' : 'It has 10% or less of what your order has left, and no more than half a day of sales.'),
      h('table', {}, h('tbody', {}, [
        ['Units in the order ahead of you', whole.format(units)],
        ['Sold per day in the region, over 30 days', daily < 10 ? daily.toFixed(1) : whole.format(daily)],
        ['As a share of a day’s sales', share(daily)],
        ['As a share of your order', share(o.left)],
        [h('strong', {}, 'Units left'), ''],
        ['Your order', whole.format(o.left)],
        own.length > 1 && [`Your ${own.length} orders together`, whole.format(o.left + o.also.left)],
        ...top.map(({ id, left }, i) => [`${['Best', '2nd best', '3rd best', '4th best', '5th best'][i]} ${o.buy ? 'buy' : 'sell'} order${own.includes(id) ? ' (yours)' : ''}`, whole.format(left)]),
      ].filter(Boolean).map(([label, value]) => h('tr', {}, h('td', {}, label), h('td', {}, value)))))];
  });

/** A flame for items whose orders others change all the time, and an ice cube for those where nothing changes. */
const ACTIVITY = {
  busy: ['🔥', 'Prices keep changing', 'Others may beat a new price of yours again soon.'],
  still: ['🧊', 'Prices hardly change', 'A new price of yours may hold for a while.'],
};
const activitySign = (o) => {
  const { sign, recent, day, latest } = o.activity, [icon, title, meaning] = ACTIVITY[sign];
  return withCard(h('span', { class: 'activity', tabIndex: 0, role: 'img', 'aria-label': `${title} for ${o.name}`, 'aria-describedby': 'hover-card' }, icon), () => [
    h('p', {}, h('strong', {}, title)), h('p', {}, meaning),
    h('table', {}, h('tbody', {}, [
      ['Changes in the last 4 hours', whole.format(recent)],
      ['Changes in the last 24 hours', whole.format(day)],
      ['Latest change', timeAgo(latest)],
    ].map(([label, value]) => h('tr', {}, h('td', {}, label), h('td', {}, value))))),
    h('p', { class: 'quiet small' }, `New orders and prices among the 10 best ${o.buy ? 'buy' : 'sell'} orders of others`)]);
};

const salesRange = (s) => !s ? '–' : perDay(s.low) === perDay(s.high) ? perDay(s.low) : `${perDay(s.low)} to ${perDay(s.high)}`;
const stationSalesCell = (o, kind = 'sell') => {
  const s = o.stationSales, shown = kind === 'buy' ? s?.byBuy : s?.bySell;
  if (!shown) return h('span', { class: 'quiet', title: s ? 'The app doesn’t have sales at this station yet. They load in the background.' : 'The app only estimates sales at the five trade hubs.' }, '–');
  return withCard(h('div', { class: 'more-places', tabIndex: 0, 'aria-describedby': 'hover-card' }, perDay(shown.low), perDay(shown.high) !== perDay(shown.low) && h('small', {}, `to ${perDay(shown.high)}`)), () => [
    h('p', {}, h('strong', {}, 'Sold per day at this station')),
    h('table', {}, h('tbody', {}, [
      ['From sell orders', salesRange(s.bySell)],
      ['To buy orders', salesRange(s.byBuy)],
      ['Both together', salesRange(s)],
      ['Based on', `${plural(s.salesDays, 'day')}${s.share < 0.98 ? `, ${Math.floor(s.share * 100)}% complete` : ''}`],
      ['Whole region, both together, real figure', perDay(o.daily)],
    ].map(([label, value]) => h('tr', {}, h('td', {}, label), h('td', {}, value))))),
    h('p', { class: 'quiet small' }, 'An estimate: the low figure surely sold, the high one may have.')]);
};

/** Whether trading an item leaves less than the minimum margin someone filled in. */
const lowMargin = (o) => orderFilter.minMargin !== '' && o.margin !== null && o.margin < Number(orderFilter.minMargin);
/** Whether the margin is only that low because of small orders in front, so it should recover once those sell. */
const squeezed = (o) => lowMargin(o) && o.marginAfter !== null && o.marginAfter >= Number(orderFilter.minMargin);
const stopSign = (o) => withCard(h('span', { class: 'sign stop', tabIndex: 0, role: 'img', 'aria-describedby': 'hover-card',
  'aria-label': squeezed(o) ? `Small orders squeeze the margin of ${o.name}` : `The margin of ${o.name} is below your minimum` }),
  () => {
    const after = o.marketAfter;
    const front = (side) => after?.front[side].orders > 0 && [`Small ${side} orders in front`, `${plural(after.front[side].units, 'unit')} in ${plural(after.front[side].orders, 'order')}`];
    return [
      h('p', {}, h('strong', {}, squeezed(o) ? 'Small orders squeeze the margin, so leave your order alone' : 'Below your minimum margin')),
      squeezed(o) ? h('p', {}, 'The margin should be above your minimum again once they are gone.') : after && h('p', {}, 'It stays too low even without the small orders in front.'),
      h('table', {}, h('tbody', {}, [
        ['Your minimum', `${Number(orderFilter.minMargin)}%`],
        [h('strong', {}, 'Now'), ''],
        ['Lowest sell order', isk(o.market.sell)],
        ['Highest buy order', isk(o.market.buy)],
        ['Margin after fees', `${o.margin.toFixed(1)}%`],
        ...after ? [
          front('sell'), front('buy'),
          ['Sold per day in the region, over 30 days', o.daily < 10 ? o.daily.toFixed(1) : whole.format(o.daily)],
          [h('strong', {}, 'Once the small orders are gone'), ''],
          ['Lowest sell order', isk(after.sell)],
          ['Highest buy order', isk(after.buy)],
          ['Margin after fees', `${o.marginAfter.toFixed(1)}%`],
        ] : [],
      ].filter(Boolean).map(([label, value]) => h('tr', {}, h('td', {}, label), h('td', {}, value)))))];
  });

/** How many orders the character has open out of how many it can have, and what they are worth, at all stations. */
const orderLimit = (c) => h('p', { class: 'total' },
  `${c.name}: `, h('strong', { title: c.limit === null ? null : c.open < c.limit ? `Room for ${whole.format(c.limit - c.open)} more. Orders at all stations count, also those placed for a corporation.` : 'No room for more orders.' },
    c.limit === null ? whole.format(c.open) : `${whole.format(c.open)} of ${whole.format(c.limit)}`), ' orders open',
  c.needsLogin && [' (', loginLink(me.characters.find((m) => m.id === c.id), 'sign in again'), ' to see how many are allowed)'],
  c.open > 0 && h('span', { title: 'What is left of the orders, at your own prices and before fees. Orders at all stations count, also those placed for a corporation.' },
    '. At all stations, buy orders: ', h('strong', {}, `${isk(c.buying)} ISK`), ', sell orders: ', h('strong', {}, `${isk(c.selling)} ISK`), '.'));

/** Asks EVE about all orders at once. It is kept outside the page, so an update meanwhile doesn't take it away. */
const refreshOrders = (() => {
  const note = h('span', { class: 'quiet small', role: 'status' });
  const button = h('button', { onclick: async () => {
    button.disabled = true;
    note.className = 'quiet small';
    note.textContent = 'Asking EVE…';
    try {
      await api('/orders/refresh', { method: 'POST' });
      note.textContent = `Refreshed at ${eveClock(Date.now() + clock.ahead)} EVE time`;
      if (route().page === 'orders') await show();
    } catch (err) {
      note.className = 'small bad';
      note.textContent = err.message;
    } finally { button.disabled = false; }
  } }, 'Refresh all orders');
  return h('div', { class: 'refresh' }, note, button);
})();

async function showOrders() {
  const { rows, counts: [count], problems } = await forThisPage(api(`/orders${updating ? '' : '?opened=1'}`));
  const owners = new Map(ownerOptions());
  const compared = (o) => !RARE_ORDER_STATES.includes(o.state);
  const gap = (o) => o.rival === null ? null : Math.abs(o.rival - o.price) / o.price * 100;
  const gapNote = (o) => {
    if (o.rival === null) return null;
    if (o.rival === o.price) return 'same as yours';
    return `${gap(o) < 0.01 ? 'under 0.01' : gap(o).toFixed(gap(o) < 1 ? 2 : 1)}% ${o.rival > o.price ? 'above' : 'below'} yours`;
  };
  // Where the order is only matters while the page shows more than one station.
  const sideName = (o) => [o.buy ? 'Buy order' : 'Sell order', !orderFilter.station && ` at ${o.location ?? 'an unknown location'}`];
  const anyBuild = rows.some((o) => o.build); // without any, the column can be narrower
  const marginCell = (o) => {
    if (o.margin === null) return h('span', { class: 'quiet', title: compared(o) ? 'Without both a buy and a sell order at the station there is no margin.' : 'The app has no prices to compare right now.' }, '–');
    const { sell, buy } = o.market;
    // Without a minimum only a loss stands out.
    const color = lowMargin(o) || (orderFilter.minMargin === '' && o.margin < 0) ? 'bad' : orderFilter.minMargin === '' ? '' : 'good';
    return marginWithPrices({ sell, buy, margin: o.margin }, color);
  };
  const columns = [
    { key: 'name', label: 'Item', value: (o) => o.name, cell: (o) => o.hasPage ? itemCell(o, sideName(o), { whose: 'all' })
      : wishable(h('div', { class: 'item' }, itemPicture(o), h('div', {}, o.name, h('small', {}, sideName(o)))), o) },
    { key: 'game', label: 'In game', text: true, cell: (o) => h('div', { class: 'with-sign' }, h('span', { class: 'sign-place' }, o.activity?.sign && activitySign(o)), orderFilter.minMargin !== '' && h('span', { class: 'sign-place' }, lowMargin(o) && stopSign(o)),
      anyBuild && h('span', { class: 'sign-place' }, o.build && buildSign({ ...o, buy: o.market.buy })),
      h('span', { class: 'sign-place' }, o.smallAhead && smallAheadSign(o)),
      marketButton(o.typeId, o.name, 'Open', { class: 'small', 'aria-label': `Open ${o.name} in the in-game market`, onclick: async (e) => {
        if (!await openMarket(e.currentTarget, o.typeId, o.name, notify, o.id) || o.state === 'hidden') return;
        Object.assign(o, { state: 'opened', smallAhead: null, nextAt: Date.now() + clock.ahead + OPENED_WAIT_MS });
        refilter();
      } })) },
    { key: 'state', label: 'Status', help: 'Compared with other people’s orders at the same station, and buy orders that reach it from up to 1 jump away', text: true, rising: true, value: statusRank,
      cell: (o) => h('div', { title: ORDER_NOTES[o.state] }, h('span', { class: `order-state ${o.state}` }, orderStateName(o)),
        o.state === 'beaten' && h('small', { title: `${whole.format(o.unitsAhead)} units at a better price` }, `${whole.format(o.ahead)} order${o.ahead > 1 ? 's' : ''} ahead`),
        o.also?.orders > 0 && h('small', { title: 'Your other orders for this item at this station. They aren’t listed, because this one has the best price of yours.' }, `+${whole.format(o.also.orders)} more of yours`)) },
    { key: 'margin', label: 'Margin', help: 'What is left between the lowest sell and the highest buy order at the station, after broker fees and sales tax, as a share of what buying costs', value: (o) => o.margin, cell: marginCell },
    { key: 'stationSales', label: ['Station sell', h('small', {}, 'per day')], help: 'About how many units sell per day from sell orders at the order’s station, over the last 30 days', value: (o) => o.stationSales?.bySell ? (o.stationSales.bySell.low + o.stationSales.bySell.high) / 2 : null, cell: stationSalesCell },
    { key: 'price', label: 'Your price', help: 'For one unit', value: (o) => o.price, cell: (o) => exact(o.price) },
    { key: 'rival', label: 'Best other price', help: 'The lowest sell order of someone else at the same station, or the highest buy order that reaches it from up to 1 jump away', value: (o) => o.rival,
      cell: (o) => o.rival === null ? h('span', { class: 'quiet' }, compared(o) ? 'No other orders' : '–') : h('div', {}, exact(o.rival), h('small', {}, gapNote(o)),
        o.rivalIn && h('small', { title: 'This buy order is placed there, and its range reaches the station of yours.' }, `in ${o.rivalIn}`)) },
    { key: 'left', label: 'Left', help: 'Units still to be sold or bought', value: (o) => o.left, cell: (o) => h('div', {}, whole.format(o.left), h('small', {}, `of ${whole.format(o.total)}`)) },
    { key: 'worth', label: 'ISK left', help: 'What is left, at your price', value: (o) => o.left * o.price, cell: (o) => isk(o.left * o.price) },
    { key: 'modified', label: 'Modified', help: 'Time since you placed the order or last changed it. Point at one for the date and when it expires.', value: (o) => -o.modifiedAt,
      cell: (o) => h('span', { 'data-since': o.modifiedAt, title: `${time(o.modifiedAt)}. Expires ${time(o.expiresAt)}.` }, timeAgo(o.modifiedAt)) },
    { key: 'next', label: 'Next refresh', help: 'When the app compares this item with the other orders again. Point at one for the time.', rising: true, value: (o) => o.nextAt,
      cell: (o) => h('span', { 'data-next': o.nextAt, title: o.nextAt ? `Within a minute of ${time(o.nextAt)}` : 'As soon as possible' }, nextRefresh(o.nextAt)) },
    { key: 'owner', label: 'For', help: 'The character or corporation the order belongs to', text: true, rising: true, value: (o) => owners.get(o.owner),
      cell: (o) => h('div', {}, owners.get(o.owner)?.replace(' (corporation)', ''),
        o.owner.startsWith('corp:') ? h('small', {}, `Placed by ${o.issuer ?? 'someone unknown'}`) : o.forCorporation && h('small', {}, 'For the corporation')) },
  ];
  // The trade hubs are always there, Jita first, with or without orders.
  const hubs = me.stations.map((s) => String(s.id));
  const hubRank = (id) => hubs.includes(id) ? hubs.indexOf(id) : hubs.length;
  const stations = new Map([...me.stations.map((s) => [String(s.id), s.name]), ...rows.map((o) => [String(o.locationId), o.location ?? `Unknown location ${o.locationId}`])]);
  if (!stations.has(orderFilter.station)) orderFilter.station = '';
  const usual = rows.filter((o) => !isSettled(o));
  const ordersAt = Map.groupBy(usual, (o) => String(o.locationId));
  const stationOptions = [['', `All stations (${whole.format(usual.length)})`], ...[...stations].sort((a, b) => hubRank(a[0]) - hubRank(b[0]) || a[1].localeCompare(b[1]))
    .map(([id, name]) => [id, `${name} (${whole.format(ordersAt.get(id)?.length ?? 0)})`])];
  const chosen = () => rows.filter((o) => (!orderFilter.station || String(o.locationId) === orderFilter.station) && (!orderFilter.side || o.buy === (orderFilter.side === 'buy')) && (!orderFilter.state || o.state === orderFilter.state) &&
    `${o.name} ${o.group ?? ''} ${o.location ?? ''}`.toLowerCase().includes(orderFilter.text.toLowerCase()));
  const matches = () => orderFilter.state === 'best' ? chosen() : chosen().filter((o) => !isSettled(o));
  const grid = table(columns, matches(), orderSort, rows.length ? 'Nothing matches these filters. Orders at other stations show when you pick All stations.' : `${count.name} has no open market orders.`);
  grid.box.classList.add('order-list');
  const total = h('p', { class: 'total', role: 'status' });
  const drawTotal = () => {
    const shown = matches(), all = chosen();
    const counts = Map.groupBy(shown, (o) => o.state);
    const left = all.length - shown.length;
    const sum = (buy) => all.filter((o) => o.buy === buy).reduce((isks, o) => isks + o.left * o.price + (o.also?.isk ?? 0), 0);
    fill(total, Object.entries(ORDER_STATES).filter(([state]) => counts.has(state))
      .flatMap(([state, label], i) => [i > 0 && ', ', h('strong', {}, whole.format(counts.get(state).length)), ` ${label.toLowerCase()}`]),
    left > 0 && [counts.size > 0 && ', ', h('span', { title: 'You have several orders for each of these, and one of them has the best price. Pick the status Best price to see them.' },
      h('strong', {}, whole.format(left)), ` item${left > 1 ? 's' : ''} left out at the best price`)],
    // Without anything filtered out these are the totals at the top.
    all.length > 0 && (all.length < rows.length ? ['. In this selection, buy orders: ', h('strong', {}, `${isk(sum(true))} ISK`), ', sell orders: ', h('strong', {}, `${isk(sum(false))} ISK`), '.'] : '.'));
  };
  const refilter = () => { grid.filter(matches()); drawTotal(); };
  drawTotal();

  fill(main,
    h('div', { class: 'page-top' }, h('h1', {}, 'Market Orders'),
      h('label', { class: 'station' }, 'Station', select('Station', stationOptions, orderFilter.station, (v) => { orderFilter.station = v; refilter(); })),
      h('label', { class: 'station', title: 'Items with a lower margin between the best buy and sell order get a stop sign' }, 'Minimum margin %',
        h('input', { type: 'number', step: 'any', class: 'limit', placeholder: 'None', value: orderFilter.minMargin, oninput: (e) => {
          orderFilter.minMargin = e.target.value;
          localStorage.setItem(MIN_ORDER_MARGIN, e.target.value);
          drawBubbles();
          refilter();
        } })), refreshOrders),
    h('p', { class: 'quiet' }, `The open orders of ${count.name}, and whether each one is the lowest sell or the highest buy order at its station.`),
    orderLimit(count),
    problems && readProblems(problems, 'market orders'),
    h('div', { class: 'filters' },
      h('input', { type: 'search', placeholder: 'Search items or locations', 'aria-label': 'Search items or locations', value: orderFilter.text,
        oninput: (e) => { orderFilter.text = e.target.value; refilter(); } }),
      traderSelect(),
      select('Type', [['', 'Buy and sell'], ['sell', 'Sell orders'], ['buy', 'Buy orders']], orderFilter.side, (v) => { orderFilter.side = v; refilter(); }),
      select('Status', [['', 'Any status'], ...Object.entries(ORDER_STATES).filter(([key]) => !RARE_ORDER_STATES.includes(key) || key === orderFilter.state || rows.some((o) => o.state === key))],
        orderFilter.state, (v) => { orderFilter.state = v; refilter(); })),
    total, grid.box,
    h('p', { class: 'quiet small' }, 'Sell orders count when they are at the same station as yours. Buy orders also count from elsewhere in the same system and from 1 jump away, when their range reaches the station. Then the system shows under the best other price. Your orders in player structures are only compared with others in the same structure. Orders of your other characters and of corporations you can see here don’t count as competition. Of several for the same item, only the one with your best price is listed, and none once that is the lowest sell or highest buy. Pick the status Best price to see those too. The ISK totals count them all. Buy orders with a higher minimum amount than yours are left out.'),
    h('p', { class: 'quiet small' }, 'Each item is checked on its own, every 5 minutes at first. After its status has stayed the same for more than 2 checks, the wait doubles each time, up to 1 hour. It goes back to 5 minutes when the status changes, or when you place an order for the item or change your price. Opening this page, or pressing Refresh all orders, checks everything older than 5 minutes right away. EVE has nothing newer before that. After you press Open, an item says Pending Refresh until it is checked again about 5 minutes later. EVE updates the list of your own orders every 20 minutes, so a new order can take that long to show.'),
    h('p', { class: 'quiet small' }, 'Margin is what is left when you buy at the highest buy order, also one that reaches the station from up to 1 jump away, and sell at the lowest sell order at the station right now, after broker fees and sales tax, as a share of what buying costs. Your own orders count among those two, and it is red below the minimum margin you fill in at the top and green from there up. Without a minimum, only a loss is red. Point at it for both prices and the margin before fees.'),
    h('p', { class: 'quiet small' }, 'Station sell per day is about how many units people buy per day from sell orders at the station your order is in. Sales to buy orders don’t count. It is the average of the last 30 days, or of as many of them as the app has. EVE doesn’t publish sales for a single station, so the app estimates them from how orders change: the low figure surely sold, and the high one adds orders that sold out or were cancelled. Point at it for the sales to buy orders and the real figure of the whole region. It shows – outside the five trade hubs, and while the station has no estimates yet.'),
    anyBuild && h('p', { class: 'quiet small' }, h('span', { class: 'sign wrench' }), ' Building this item costs less than the highest buy order at the station, with your build settings and materials from Jita, so it leaves a higher margin than buying it there. Point at the wrench for the numbers and a button that adds the item to the build queue. Your own orders count among the buy orders.'),
    h('p', { class: 'quiet small' }, 'A flame 🔥 means that prices keep changing: others placed an order or changed a price 3 or more times in the last 4 hours. An ice cube 🧊 means that nobody did in the last 24 hours. Items in between get neither. Only the 10 best-priced orders of others count, on the same side as yours at the same station. Units that sell aren’t a change. These two only inform: they don’t change the order of the list or the number in the menu.'),
    h('p', { class: 'quiet small' }, 'A red stop sign means that the item’s margin is below the minimum you fill in at the top. That is what is left when you buy at the highest buy order and sell at the lowest sell order at the station, with your own orders among them, after broker fees and sales tax. An item without a buy or a sell order there has no margin, so it gets no sign. Point at the sign to see whether small orders are the cause. Orders in front are small while together they are 10% or less of what sells in a day, on the buy and on the sell side each. If the margin is high enough without them, the sign says to leave your order alone, because the margin should recover once they sell. If it isn’t, the margin really is too thin. Your own orders are never skipped. The number in the menu leaves out all orders with a stop sign. ', feesFrom('each trade hub')),
    h('p', { class: 'quiet small' }, 'A yellow sign means that only one order of someone else is ahead of yours at the station, and that it is small, so it may be better to wait than to change your price. It is small when it has 10% or less of what sells in a day, or 10% or less of your order and no more than half a day of sales. With 2 or more orders ahead there is no sign, however small they are. Sales are the average of the last 30 days in the whole region, buy and sell orders together, so the wait can be longer than that suggests. Without sales in that time, or in regions other than those of the five trade hubs, there is no sign. Orders with this sign come after the others that are undercut or outbid, and the number in the menu leaves them out.'));

  tickPage = () => {
    for (const el of grid.box.querySelectorAll('[data-since]')) {
      const text = timeAgo(Number(el.dataset.since));
      if (el.textContent !== text) el.textContent = text;
    }
    for (const el of grid.box.querySelectorAll('[data-next]')) {
      const text = nextRefresh(Number(el.dataset.next));
      if (el.textContent !== text) el.textContent = text;
    }
  };
}

/** A plain table of items with what they are worth. withVolume: also how much room they take */
const pricedItems = (items, withVolume = false) => h('div', { class: 'scroll' }, h('table', {},
  h('thead', {}, h('tr', {}, ['Item', 'Quantity', withVolume && 'Volume', 'Jita price', 'Worth in Jita'].filter(Boolean).map((t) => h('th', { scope: 'col' }, t)))),
  h('tbody', {}, items.map((i) => h('tr', {},
    h('td', {}, i.hasPage ? itemCell(i, i.group) : wishable(h('div', { class: 'item' }, itemPicture(i), h('div', {}, i.name, h('small', {}, !i.blueprint ? i.group : i.copy ? 'Blueprint copy' : 'Blueprint original'))), i)),
    h('td', {}, whole.format(i.quantity)), withVolume && h('td', {}, i.volume === null ? '–' : cubic(i.volume)),
    h('td', {}, priceCell(i)), h('td', {}, isk(i.worth)))))));

async function showContract(id) {
  let c;
  try {
    c = await pageData(`/contracts/${id}`);
  } catch (err) {
    if (updating) throw err; // what the page shows is still better than the message
    if (!(err instanceof LeftPage) && me) fill(main, contractsButton(), h('div', { class: 'empty', role: 'alert' }, err.message));
    return;
  }
  const state = contractState(c);
  const given = c.items.filter((i) => i.included), wanted = c.items.filter((i) => !i.included);
  const title = c.title ?? (given[0] ?? wanted[0])?.name ?? CONTRACT_TYPES[c.type];
  setTitle(title);
  const money = (n) => `${isk(n)} ISK`;
  const facts = [
    ['Status', stateLabel(state)],
    ['Type', CONTRACT_TYPES[c.type]],
    ['From', c.forCorporation ? `${c.issuerCorporation}, by ${c.issuer}` : `${c.issuer}, ${c.issuerCorporation}`],
    ['Available to', c.availability === 'public' ? 'Public' : c.assignee],
    c.acceptor && ['Accepted by', c.acceptor],
    c.type === 'auction' ? ['Starting bid', money(c.price)] : c.price > 0 && ['Price', money(c.price)],
    c.buyout > 0 && ['Buyout', money(c.buyout)],
    (c.reward > 0 || c.type === 'courier') && ['Reward', money(c.reward)],
    (c.collateral > 0 || c.type === 'courier') && ['Collateral', money(c.collateral)],
    c.volume !== null && ['Volume', cubic(c.volume)],
    c.type === 'courier' && c.volume > 0 && ['Reward per m³', money(c.reward / c.volume)],
    c.from && [c.type === 'courier' ? 'Pick up at' : 'Location', c.from],
    c.type === 'courier' && c.to && ['Deliver to', c.to],
    c.type === 'courier' && c.days !== null && ['Days to complete', whole.format(c.days)],
    ['Issued', time(c.issuedAt)], ['Expires', time(c.expiresAt)],
    c.acceptedAt && ['Accepted', time(c.acceptedAt)], c.dueAt && ['Due', time(c.dueAt)], c.completedAt && ['Completed', time(c.completedAt)],
  ].filter(Boolean);
  fill(main, contractsButton(), h('h1', {}, title), sumList(facts),
    h('h2', {}, 'In the contract'), given.length ? contractItems(given, c.given) : h('p', { class: 'quiet' }, c.itemsState === 'known' && wanted.length ? 'The issuer only asks for items.' : `${NO_ITEMS[c.itemsState]}.`),
    wanted.length > 0 && [h('h2', {}, 'The issuer wants in return'), contractItems(wanted, c.wanted)],
    c.type === 'auction' && [h('h2', {}, 'Bids'), c.bids.length ? h('div', { class: 'scroll' }, h('table', {},
      h('thead', {}, h('tr', {}, ['Bidder', 'Bid', 'Placed'].map((t) => h('th', { scope: 'col' }, t)))),
      h('tbody', {}, c.bids.map((b) => h('tr', {}, h('td', {}, b.bidder ?? 'Unknown name'), h('td', {}, isk(b.amount)), h('td', {}, time(b.at)))))))
      : h('p', { class: 'quiet' }, 'No bids known.')]);
}

// ---- Ready To Sell ----

async function showShipping() {
  const { hangar, reading, structures } = await pageData('/shipping');
  const corporations = new Map(me.corporations.map((c) => [`corp:${c.id}`, c.name]));
  const known = structures.filter((s) => s.worth !== null);
  const settings = (text) => h('a', { href: '#settings' }, text);
  const summary = (s) => h('span', {}, h('strong', {}, s.name), h('small', {},
    corporations.size > 1 && `${s.owners.map((o) => corporations.get(o)).join(' and ')} · `,
    `${whole.format(s.items.length)} kind${s.items.length > 1 ? 's' : ''} of item · `,
    h('span', { title: 'With ships packaged' }, cubic(s.volume)), s.volumeUnknown > 0 && ` plus ${whole.format(s.volumeUnknown)} of unknown size`));
  const value = (s) => [s.worth === null ? 'No Jita price' : `${isk(s.worth)} ISK`,
    s.worth !== null && s.unpriced > 0 && h('small', {}, `${whole.format(s.unpriced)} without a price`)];

  fill(main,
    h('h1', {}, 'Ready To Sell'),
    h('p', { class: 'quiet' }, hangar === 'none' ? 'Structures with items waiting in the corporation hangar you sell from.'
      : [`Structures with items waiting in ${namesOfHangar(hangar) ? `the corporation hangar “${namesOfHangar(hangar)}”` : `corporation hangar ${hangar}`}. `, settings('Change hangar')]),
    !me.corporations.length ? h('div', { class: 'empty' }, 'Corporation hangars show here once a Director or the CEO connects the corporation, or a director approves you. ', h('a', { href: '#characters' }, 'Go to Characters'))
      : hangar === 'none' ? h('div', { class: 'empty' }, 'Pick the corporation hangar you keep things for the market in. ', settings('Go to Settings'))
        : [
          reading && h('p', { class: 'small quiet' }, 'Reading which hangar everything is in. This can take a few minutes.'),
          structures.length > 0 && h('p', { class: 'total' }, h('strong', {}, whole.format(structures.length)), ` structure${structures.length > 1 ? 's' : ''}, `,
            h('strong', {}, cubic(structures.reduce((sum, s) => sum + s.volume, 0))),
            known.length > 0 && [', worth ', h('strong', {}, `${isk(known.reduce((sum, s) => sum + s.worth, 0))} ISK`), ' in Jita']),
          structures.length ? h('div', { class: 'breakdown structures' }, structures.map((s) => fold(`shipping/${s.location}`, summary(s), value(s), pricedItems(s.items, true))))
            : !reading && h('div', { class: 'empty' }, `Nothing is waiting in ${namesOfHangar(hangar) ? `“${namesOfHangar(hangar)}”` : `hangar ${hangar}`}.`),
          h('p', { class: 'quiet small' }, 'EVE updates assets about once an hour, so things you move in game take a while to change here. Items inside containers count, but the containers themselves don’t.'),
        ]);
}

// ---- Shipping Calculator ----

/** Browsers only offer the clipboard on https and localhost, so a VM's plain address needs the old way. */
async function copyText(text) {
  if (navigator.clipboard) return navigator.clipboard.writeText(text);
  const box = h('textarea', { value: text, class: 'unseen' });
  const before = document.activeElement;
  document.body.append(box);
  box.select();
  const done = document.execCommand('copy');
  box.remove();
  before?.focus();
  if (!done) throw new Error('refused');
}

const copyButton = (label, text, shown = 'Copy') => h('button', { type: 'button', class: 'small', 'aria-label': `Copy ${label}`, onclick: async (e) => {
  const button = e.currentTarget;
  try { await copyText(text); button.textContent = 'Copied'; } catch { button.textContent = 'Couldn’t copy'; }
  setTimeout(() => { button.textContent = shown; }, 1500);
} }, shown);

/** Everything to fill in for the courier contract, in the order the game asks for it. */
function contractFields({ from, to, volume, collateral, quote }, service) {
  const picked = quote[service];
  const money = (n) => `${whole.format(n)} ISK`;
  const row = (label, value, copy) => h('tr', {}, h('th', { scope: 'row' }, label), h('td', {}, value), h('td', {}, copy !== undefined && copyButton(label, String(copy))));
  return h('div', { class: 'scroll contract-fields' }, h('table', {}, h('tbody', {},
    row('Contract type', 'Courier'),
    row('Availability', 'Private'),
    row('Issue to', quote.issueTo, quote.issueTo),
    row('Pickup', `A station in ${from}`),
    row('Ship to', `A station in ${to}`),
    row('Reward', money(picked.reward), picked.reward),
    row('Collateral', money(collateral), collateral),
    row('Expiration', picked.expires ?? '–'),
    row('Days to complete', picked.days ?? '–'),
    row('Volume', cubic(volume)))));
}

function courierResult(r) {
  const { quote } = r;
  const plural = r.unpriced > 1;
  const fields = h('div');
  const draw = (service) => fill(fields, contractFields(r, service));
  if (quote) draw('normal');
  const services = quote && ['normal', 'rush'].filter((key) => quote[key])
    .map((key) => [key, `${key === 'rush' ? 'Rush' : 'Normal'}: ${whole.format(quote[key].reward)} ISK`]);
  return [
    h('p', { class: 'total' }, h('strong', {}, cubic(r.volume)), ', worth ', h('strong', {}, `${whole.format(r.collateral)} ISK`), ' at Jita sell prices'),
    r.unread.length > 0 && h('div', { class: 'caution', role: 'alert' }, h('strong', {}, 'Janice couldn’t read these lines, so they aren’t counted:'),
      h('ul', {}, r.unread.map((line) => h('li', {}, line)))),
    r.unpriced > 0 && h('div', { class: 'caution', role: 'alert' }, `${whole.format(r.unpriced)} item${plural ? 's have' : ' has'} no Jita sell price, so the collateral doesn’t cover ${plural ? 'them' : 'it'}. A higher collateral can cost more to ship.`),
    r.quoteError && h('div', { class: 'caution', role: 'alert' }, r.quoteError),
    quote && [
      h('div', { class: 'top' }, h('h2', {}, 'Courier contract'),
        services.length > 1 && select('Service', services, 'normal', draw)),
      fields,
      h('p', { class: 'quiet small' }, `${[quote.service, quote.route, quote.promotion && `includes ${quote.promotion}`].filter(Boolean).join(' · ')}. PushX’s price at the time you calculated.`),
      h('p', { class: 'small' }, 'At both ends, use an NPC station or one of ', h('a', { href: 'https://www.pushx.net/structures.php', target: '_blank', rel: 'noreferrer' }, 'the structures PushX accepts'), '.'),
      quote.containers && h('p', { class: 'small' }, h('strong', {}, 'PushX on containers: '), quote.containers),
    ],
    h('h2', {}, 'Items'), pricedItems(r.items, true),
  ];
}

async function showCourier() {
  const { ready } = await pageData('/courier');
  const cargo = { items: '', from: '', to: '' }; // the page starts empty each time it is opened
  const status = h('span', { role: 'status', class: 'small' });
  const result = h('section', { class: 'courier-result' });
  const systems = h('datalist', { id: 'systems' });
  const button = h('button', { class: 'primary' }, 'Calculate');
  // An answer to other items or systems could end up in a real contract.
  const changed = (key) => (e) => { cargo[key] = e.target.value; fill(result); };
  const suggest = suggestSystems(systems);
  const system = (key, label) => h('label', { class: 'field' }, label, h('input', { list: 'systems', autocomplete: 'off', required: true,
    oninput: (e) => { changed(key)(e); suggest(e); } }));
  const form = h('form', { class: 'panel', onsubmit: async (e) => {
    e.preventDefault();
    const { items, from, to } = cargo;
    button.disabled = true;
    status.className = 'small';
    status.textContent = 'Asking Janice and PushX…';
    try {
      const answer = await api('/courier', { method: 'POST', body: JSON.stringify({ items, from, to }) });
      status.textContent = '';
      if (items !== cargo.items || from !== cargo.from || to !== cargo.to) return; // edited meanwhile
      fill(result, courierResult(answer));
    } catch (err) { fill(result); status.className = 'small bad'; status.textContent = err.message; } finally { button.disabled = false; }
  } },
  h('label', { class: 'field' }, 'Items', h('textarea', { rows: 9, required: true, spellcheck: false, placeholder: 'Tritanium\t100000\nRifter\t5', oninput: changed('items') }),
    h('small', {}, 'In EVE, select items in a hangar, copy them with Ctrl+C and paste them here.')),
  h('div', { class: 'fields' }, system('from', 'Pickup system'), system('to', 'Drop-off system')),
  h('div', { class: 'actions' }, button, status), systems);
  fill(main, h('h1', {}, 'Shipping Calculator'),
    h('p', { class: 'quiet' }, 'Works out a courier contract with PushX. The collateral is what the items sell for in Jita, from Janice.'),
    ready ? [form, result] : h('div', { class: 'empty' }, 'This page needs a Janice API key. Whoever runs the server puts it in the .env file as JANICE_API_KEY and restarts the app.'));
}

// ---- Item page ----

const chartPeriod = new Map(); // item -> the period someone picked for its chart

/**
 * Price and sales history for the open item. Loads on its own, so the costs show at once.
 * units: what one job makes, for items that can be built
 * The last one is the station to show, next to its region.
 */
function historySection(typeId, units, { id, short: place, region }) {
  const inJita = String(id) === JITA_STATION, there = inJita ? 'Jita IV-4' : place, name = inJita ? 'Jita' : place;
  const title = () => h('h2', {}, 'Market history');
  const section = h('section', { class: 'history' }, title(), h('p', { class: 'quiet small' }, 'Loading…'));
  const count = (n) => (n >= 1e6 ? short : whole).format(n);
  const cells = (tag, list) => h('tr', {}, list.map((c) => h(tag, { scope: tag === 'th' && 'col' }, c)));
  const grid = (heads, rows, tall) => h('div', { class: `scroll${tall ? ' tall' : ''}` }, h('table', {},
    h('thead', {}, cells('th', heads)), h('tbody', {}, rows.map((r) => cells('td', r)))));
  const onRecord = (p) => p.days < p.period * 0.95 && h('div', { class: 'quiet small' }, `Only ${p.days} days on record`);

  latePart(`/history/${typeId}?station=${id}`, ({ days, periods, lastDay, station }) => {
    if (!days.length && !station.days.length) {
      return fill(section, title(), h('p', { class: 'quiet small' }, station.loading
        ? `No trades on record in ${region}. Prices in ${there} are still loading.` : `No trades on record in ${region}, and no orders in ${there}.`));
    }
    const chart = h('div');
    const full = PERIODS.filter(([d]) => [...periods, ...station.periods].some((p) => p.period === Number(d) && p.days >= d * 0.95));
    const charted = full.length ? full : PERIODS.slice(0, 1);
    const [usual] = charted.findLast(([d]) => d <= 7) ?? charted[0];
    const first = charted.some(([d]) => d === chartPeriod.get(typeId)) ? chartPeriod.get(typeId) : usual;
    const drawChart = (range) => fill(chart, historyChart(days, station.days, lastDay, Number(range), isk, count, { station: name, region }));
    const month = periods.find((p) => p.period === 30);
    const week = periods.find((p) => p.period === 7);
    // How long one job's output would last if you were the only seller
    const wait = units && month.dailyVolume ? Math.ceil(units / month.dailyVolume) : null;

    // Both places side by side, day by day
    const byDate = new Map(days.map((d) => [d.date, d]));
    const stationByDate = new Map(station.days.map((d) => [d.date, d]));
    const dates = [...new Set([...byDate.keys(), ...stationByDate.keys()])].sort().reverse();
    const estimate = (low, high, format = whole.format) => low === null || low === undefined ? '–'
      : format(low) === format(high) ? format(low) : `${format(low)} to ${format(high)}`;

    // The station's history can be shorter, so periods it doesn't reach are left out instead of repeating the same figures.
    const reached = station.periods.filter((p) => Math.max(p.days, p.salesDays) >= p.period * 0.95);
    const stationPeriods = reached.length ? reached : station.periods.slice(0, 1);
    const ranged = periods.some((p) => p.highest !== null); // the app doesn't keep the lowest and highest price of other regions
    // What sold over the days of a period that were watched, as units: the figures per day, times those days
    const soldIn = (p, side) => p[side] ? estimate(p[side].low * p.salesDays * p.share, p[side].high * p.salesDays * p.share, count) : '–';

    fill(section,
      h('div', { class: 'top' }, h('h2', {}, 'Price and sales over time'), select('Period to chart', charted, first, (v) => { chartPeriod.set(typeId, v); drawChart(v); })),
      h('p', { class: 'quiet small' }, `${name} lines are what orders asked and offered in ${there} at the end of each day. The ${region.replace(/^The /, '')} figures are real sales across the whole region.`),
      chart,
      fold(`days/${typeId}`, 'Show every day as a table', null, grid(
        ['Day', `${name} sell price`, `${name} buy price`, `${name} sold to buy orders (estimate)`, `${name} sold from sell orders (estimate)`, `${name} sold (estimate)`, `${region.replace(/^The /, '')} average`, ...(ranged ? ['Forge lowest', 'Forge highest'] : []), `${region.replace(/^The /, '')} sold`],
        dates.map((date) => {
          const f = byDate.get(date), j = stationByDate.get(date);
          return [date, isk(j?.sell), isk(j?.buy), estimate(j?.byBuy?.low, j?.byBuy?.high), estimate(j?.bySell?.low, j?.bySell?.high), [estimate(j?.low, j?.high), j?.share < 0.98 && h('div', { class: 'quiet small' }, `${hoursOf(j.share * 1440)} of 24 hours`)], isk(f?.average), ...(ranged ? [isk(f?.lowest), isk(f?.highest)] : []), f ? whole.format(f.volume) : '–'];
        }), true)),

      h('h2', {}, there),
      station.loading && h('p', { class: 'small' }, `Prices in ${there} are still loading, newest days first.`),
      grid(['Period', 'Sell price', 'Buy price', 'Sold to buy orders (estimate)', 'Sold from sell orders (estimate)', 'Sold per day (estimate)'], stationPeriods.map((p) => [
        [lastPeriod(p.period), onRecord(p)], isk(p.sell), isk(p.buy), soldIn(p, 'byBuy'), soldIn(p, 'bySell'),
        [p.salesDays || !station.nextSalesAt ? estimate(p.low, p.high, perDay) : h('span', { class: 'quiet' }, station.fillingSales ? 'Being filled in' : `Expected ${time(station.nextSalesAt).slice(0, 10)}`), p.salesDays > 0 && (p.salesDays < p.period * 0.95 || p.share < 0.98) && h('div', { class: 'quiet small' }, `From ${p.salesDays} day${p.salesDays > 1 ? 's' : ''}${p.share < 0.98 ? `, ${Math.floor(p.share * 100)}% complete` : ''}`)],
      ])),
      h('p', { class: 'quiet small' }, 'Prices are the best orders at the end of each day, and the middle one of those over a period. They aren’t sales.'),
      h('p', { class: 'quiet small' }, `EVE doesn’t publish sales for ${inJita ? 'Jita' : place} alone, so the app estimates them from how orders change. The low figure is units that certainly sold. The high one adds orders that disappeared while they were within 0.5% of the best price, which either sold out or were cancelled. “Sold to buy orders” and “Sold from sell orders” are units over the whole period, and “Sold per day” is the average of both together. `,
        station.nextSalesAt && stationPeriods.some((p) => !p.salesDays) &&
          `The next estimate is expected ${time(station.nextSalesAt)}, if the app keeps running. ${station.fillingSales ? 'Days it didn’t watch all the way are being filled in from EVE Ref.' : 'A day needs at least 20 hours of readings.'}`),

      h('h2', {}, region),
      days.length ? [
        h('p', { class: 'small' }, wait
          ? `One job makes ${whole.format(units)}. Everyone together sells that many in ${wait === 1 ? 'a day or less' : `about ${whole.format(wait)} days`}. `
          : !month.dailyVolume && 'No sales in the last 30 days. ',
        week.average !== null && `Average price over the last 7 days: ${isk(week.average)}. `,
        `${inJita ? 'EVE’s latest day' : 'The latest day on record'} is ${lastDay}.`),
        grid(['Period', 'Average price', 'Price change', ...(ranged ? ['Lowest', 'Highest'] : []), 'Sold per day'], periods.map((p) => [
          [lastPeriod(p.period), onRecord(p)], isk(p.average),
          [percent(p.changePct), p.changePct !== null && h('div', { class: 'quiet small' }, `vs ${comparedWith(p.period)}`)],
          ...(ranged ? [isk(p.lowest), isk(p.highest)] : []), perDay(p.dailyVolume)])),
        h('p', { class: 'quiet small' }, 'From 30 days up, the price change compares the last 7 days with the average for that period.'),
      ] : h('p', { class: 'quiet small' }, `No trades on record in ${region}.`));
    drawChart(first);
  }).catch((err) => { if (me) fill(section, title(), h('p', { class: 'bad small' }, err.message)); })
    .finally(() => { if (section.isConnected) returnToPlace(); });
  return section;
}

const sumList = (sums) => h('dl', { class: 'sums' }, sums.flatMap(([label, text, sum]) =>
  [h('dt', { class: sum && 'sum' }, label), h('dd', { class: sum && 'sum' }, text)]));

// The lists that are unfolded, so they still are after opening a material and coming back
const unfolded = new Set();

/** A line of the breakdown that unfolds into a list. */
const fold = (key, label, value, list) => h('details', { open: unfolded.has(key),
  ontoggle: (e) => unfolded[e.target.open ? 'add' : 'delete'](key) },
h('summary', {}, label, value !== null && h('span', {}, value)), list);

/** The skills to invent the blueprint of an item, next to what the character someone trades with has. */
function inventionSkillList({ character, known, skills }) {
  const tooLow = skills.filter((s) => known && s.level < s.needed).length;
  const bonus = (n) => `+${(n * 100).toFixed(1)}%`;
  return [h('div', { class: 'scroll' }, h('table', {},
    h('thead', {}, h('tr', {}, ['Skill', 'Needed', known ? character : 'Your level', 'Adds to chance'].map((t) => h('th', { scope: 'col' }, t)))),
    h('tbody', {}, skills.map((s) => h('tr', {},
      h('td', {}, s.name), h('td', {}, s.needed),
      h('td', { class: !known ? 'quiet' : s.level < s.needed ? 'bad' : '' }, known ? s.level : '–'),
      h('td', { class: 'quiet' }, !s.perLevel ? 'Nothing' : known ? bonus(s.level * s.perLevel) : `${bonus(s.perLevel)} a level`)))))),
  h('p', { class: 'quiet small skill-note' }, !known ? [`The app doesn’t know the skills of ${character} yet. `, trader().fees.needsLogin && !me.demo && loginLink(trader())]
    : tooLow ? `${character} can’t start this invention yet.` : `${character} can start this invention. Higher levels only raise the chance, as a share of the base chance.`)];
}
const skillsSummary = ({ known, skills }) => {
  const tooLow = skills.filter((s) => s.level < s.needed).length;
  return !known ? 'Levels not known yet' : tooLow ? `${tooLow} missing` : 'You have them all';
};

/** The sales in the region of a station besides Jita, which the market history below doesn't cover */
const soldThere = ({ sales }, { region }) => sales ? [[`Sold per day in ${region}, over ${periodName(sales.period)}`, perDay(sales.dailyVolume)]] : [];

/** What building it costs, line by line. The materials and blueprints are folded into their lines. */
function buildBreakdown(d, whose, { station, from, place }) {
  const print = {
    owned: ['Blueprint', 'You own it'],
    market: ['Blueprint', 'Not included: you’d need to buy the original'],
    contract: ['Blueprint copies, at the cheapest contract price', isk(d.blueprint.perRun * d.runs)],
    unknown: ['Blueprint copy', 'Not included: no contract sells one right now'],
    'invention-ignored': ['Invention', 'Not included, by your settings'],
    invention: ['Invention', d.blueprint.unknown ? 'Not included: a datacore or relic has no price' : isk(d.blueprint.perRun * d.runs)],
  }[d.blueprint.source];
  const count = d.blueprints.reduce((sum, b) => sum + b.count, 0);
  const copies = d.copies && wishable(copyList(d.productId, d.copies), { typeId: d.blueprintId, name: 'this blueprint' });
  // Contracts only matter when NPCs don't sell this blueprint. What they sell for Tech II is only the one to invent from.
  if (copies && d.buyBlueprint && !d.buyBlueprint.invent) copies.hidden = true;
  return h('div', { class: 'breakdown' },
    fold(`materials/${d.productId}`, h('span', { title: 'Total volume of everything in the list, with ships packaged' },
      `Materials (${d.materials.length})${d.materialVolume === null ? '' : ` · ${cubic(d.materialVolume)}`}`),
    isk(d.materialTotal) + (d.missing.length ? ', without the ones that have no price' : ''),
    h('div', { class: 'scroll' }, h('table', {},
      h('thead', {}, h('tr', {}, ['Material', 'Needed', 'You have', 'Each', 'Total'].map((t) => h('th', { scope: 'col' }, t)))),
      h('tbody', {}, d.materials.map((m) => h('tr', {},
        h('td', {}, itemCell(m, m.build ? 'Cheaper to build, priced that way' : supplyNote(m, m.quantity), { whose })),
        h('td', {}, whole.format(m.quantity)),
        h('td', { class: m.held < m.quantity ? 'quiet' : '' }, whole.format(m.held)),
        h('td', {}, isk(m.each)), h('td', {}, isk(m.total)))))))),
    d.borrowed.length > 0 && h('p', { class: 'quiet small' }, `At Jita prices, all or in part, because ${from.short} doesn’t have enough for sale: ${d.borrowed.map((b) => b.name).join(', ')}.`),
    d.short.length > 0 && h('p', { class: 'quiet small' }, `Too few for sale, so the rest counts at the highest price: ${d.short.map((b) => b.name).join(', ')}.`),
    d.inventionSkills && fold(`skills/${d.productId}`, h('span', {}, `Invention skills (${d.inventionSkills.skills.length})`), skillsSummary(d.inventionSkills), inventionSkillList(d.inventionSkills)),
    d.canInvent && h('p', { class: 'advice' }, inventButton({ blueprintId: d.blueprintId }, d.name), h('span', { class: 'quiet small' }, ' Plans copying and inventing its blueprint.')),
    sumList([
      [`Job fees in ${d.facility.system}`, isk(d.jobFee)],
      ...(count && d.blueprint.source === 'owned' ? [] : [print]),
    ]),
    count > 0 && fold(`blueprints/${d.productId}`, h('span', {}, `Blueprints (${whole.format(count)})`), 'You own it', blueprintList(d.blueprints, d.name)),
    !count && h('p', { class: 'advice' }, queueButton({ blueprintId: d.blueprintId }, d.name), h('span', { class: 'quiet small' }, ' Getting the blueprint becomes the first step.')),
    d.buyBlueprint?.invent && wishable(h('p', { class: 'advice' }, h('strong', {}, 'Recommended: '),
      `buy the original ${d.buyBlueprint.name} (Tech I). You can copy it and invent this item’s blueprint as often as you like.`), d.buyBlueprint),
    d.buyBlueprint && wishable(whereToBuy(d.productId, d.buyBlueprint, () => { if (copies) copies.hidden = false; }), d.buyBlueprint),
    copies,
    sumList([
      ['Total', isk(d.total), true],
      ['Build cost for one', isk(d.buildCost)],
      [d.estimate ? `Average price across EVE (none for sale in ${place})` : `${place} price for one`, isk(d.jita)],
      ['Profit for one, after fees', signed(d.profit)],
      ...soldThere(d, station),
    ]), h('p', { class: 'quiet small' }, materialsNote(d, from)), feesNote(d, station.short, d.standingsKnown));
}

/** The way EVE shows security: one decimal, and never 0.0 for low security. */
const security = (n) => (n > 0 && n < 0.05 ? 0.1 : Math.round(n * 10) / 10).toFixed(1);
/** A table of offers in a window of its own that scrolls, so a long list doesn't push the rest of the page away. */
const offerTable = (label, head, rows) => h('div', { class: 'scroll', tabindex: 0, role: 'region', 'aria-label': label }, h('table', {},
  h('thead', {}, h('tr', {}, head)), h('tbody', {}, rows)));

const placeOf = (o) => o.place ?? `${o.structure ? 'Player structure' : 'Station'}${o.system ? ` in ${o.system}` : ''}`;

const lowest = (offers, key) => isk(Math.min(...offers.map((o) => o[key])));
/** The jumps from Jita, with the way around when the shortest one leaves high security space. */
const jumpsCell = ({ mapped, jumps, safeJumps }) => h('td', {}, !mapped ? h('span', { class: 'quiet', title: 'The server is still downloading EVE’s map. Reload the page in a minute.' }, 'Loading…') : jumps === null ? '–' : whole.format(jumps),
  safeJumps !== null && safeJumps > jumps && h('small', { title: 'The shortest way that stays in high security space' }, `${safeJumps} in high sec`));

/**
 * Where the missing blueprint is for sale, closest to Jita first. Loads on its own, so the costs show at once.
 * onNone is called when it turns out that no NPC sells it.
 */
function whereToBuy(typeId, { name, invent }, onNone) {
  const cheapest = h('span', { class: 'quiet' }, 'Loading…');
  const list = h('div', { class: 'offers' }, h('p', { class: 'quiet small' }, 'Loading…'));
  latePart(`/items/${typeId}/blueprint-offers`, (offers) => {
    if (!offers.length) onNone();
    cheapest.className = '';
    cheapest.textContent = offers.length ? `from ${lowest(offers, 'price')}` : 'None for sale';
    if (!offers.length) return fill(list, h('p', { class: 'quiet small' }, `No NPC is selling the ${name} in the regions the app looks in right now.`));
    fill(list, h('p', { class: 'quiet small' }, `NPCs sell the original ${name} in ${offers.length === 1 ? 'one place' : `${whole.format(offers.length)} places`}, at a fixed price.`),
      offerTable(`Where NPCs sell the ${name}`,
        ['Location', 'Region', 'Security', 'Jumps from Jita', 'For sale', 'Price'].map((t, i) => h('th', { scope: 'col', class: i < 2 ? 'text' : t.startsWith('Jumps') && 'jumps' }, t)),
        offers.map((o) => h('tr', {},
          h('td', { class: 'where' }, placeOf(o)),
          h('td', { class: 'text' }, o.region),
          h('td', {}, o.security === null ? '–' : security(o.security)),
          jumpsCell(o), h('td', {}, whole.format(o.quantity)), h('td', {}, isk(o.price))))));
  }).catch((err) => {
    if (!me) return;
    cheapest.textContent = 'Not available';
    fill(list, h('p', { class: 'bad small' }, err.message));
  });
  return fold(`offers/${typeId}`, h('span', {}, `Where to buy the ${invent ? name : 'blueprint'}`), cheapest, list);
}

/** Public contracts that sell copies of the missing blueprint, closest to Jita first. */
function copyList(typeId, { readAt, offers }) {
  const list = h('div', { class: 'offers' },
    h('p', { class: 'quiet small' }, `${offers.length ? 'Public contracts with only copies of this blueprint' : 'No public contract sells copies of this blueprint'}, as of ${
      new Date(readAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}. This updates once an hour.`),
    offers.length > 0 && offerTable('Blueprint copies on contracts',
      ['Location', 'Jumps from Jita', 'ME / TE', 'Runs', 'Contracts', 'Price', 'Per run'].map((t, i) => h('th', { scope: 'col', class: ['text', 'jumps'][i] }, t)),
      offers.map((o) => h('tr', {},
        h('td', { class: 'where' }, placeOf(o), h('div', { class: 'quiet small' }, [o.region, o.security !== null && security(o.security)].filter(Boolean).join(' · '))),
        jumpsCell(o), h('td', {}, `${o.me} / ${o.te}`),
        h('td', {}, o.copies > 1 ? `${o.copies} × ${whole.format(o.runs)}` : whole.format(o.runs)),
        h('td', {}, whole.format(o.contracts)), h('td', {}, isk(o.price)), h('td', {}, isk(o.perRun))))));
  return fold(`copies/${typeId}`, h('span', {}, 'Blueprint copies on contracts'),
    offers.length ? `from ${lowest(offers, 'perRun')} per run` : 'None for sale', list);
}

/** Whose something is. Long names wrap, so what comes after them stays in view. */
const ownerName = (owners, id) => [(owners.get(id) ?? '').replace(' (corporation)', ''), id.startsWith('corp:') && h('small', {}, 'Corporation')];

/** Where the blueprints for this item are, for the ones this person can see. */
function blueprintList(prints, name) {
  const owners = new Map(ownerOptions());
  return h('div', { class: 'scroll blueprints' }, h('table', {},
    h('thead', {}, h('tr', {}, ['Location', 'Owner', 'Blueprint', 'ME', 'TE', 'Build Queue'].map((t, i) =>
      h('th', { scope: 'col', class: i !== 3 && i !== 4 && 'text' }, t)))),
    h('tbody', {}, prints.map((b) => wishable(h('tr', {},
      h('td', { class: 'where' }, b.place, b.container &&
        h('small', { title: b.container.type }, `in ${b.container.name ?? b.container.type}`)),
      h('td', { class: 'text owner' }, ownerName(owners, b.owner)),
      h('td', { class: 'text' }, b.original
        ? b.count > 1 ? `${whole.format(b.count)} originals` : 'Original'
        : `${b.count > 1 ? `${whole.format(b.count)} copies` : 'Copy'}, ${whole.format(b.runs)} run${b.runs > 1 ? 's' : ''}`),
      h('td', {}, b.me), h('td', {}, b.te), h('td', { class: 'text' }, queueCell(b, name))), { typeId: b.typeId, name: 'this blueprint' })))));
}

/** How the Jita price moved over a few periods, for next to the item's name. */
const priceMoves = (changes) => changes.map(({ period, changePct }) => h('span', {
  title: changePct === null ? 'No dependable Jita sell price for now or for back then'
    : `Lowest sell price in Jita IV-4 now, against ${periodName(period)} ago`,
}, `${periodName(period)} `, h('strong', { class: changePct > 0 ? 'good' : changePct < 0 && 'bad' }, percent(changePct))));

/** What is left of buying an item with an own buy order at a station and selling it with an own sell order, for under its name. */
const tradeLine = ({ trade: { buy, sell, margin, profit }, brokerFee, salesTax }, { short }) => h('div', { class: 'moves' },
  h('span', {}, short),
  h('span', { title: `Highest buy order in ${short}, or up to 1 jump away if its range reaches there` }, 'Buy ', h('strong', {}, buy ? isk(buy) : 'no orders')),
  h('span', { title: `Lowest sell order in ${short}` }, 'Sell ', h('strong', {}, sell ? isk(sell) : 'no orders')),
  margin !== undefined && h('span', { title: `What is left when you buy with a buy order and sell with a sell order, as a share of what buying costs. After a ${
    feeText(brokerFee)} broker fee on both orders and ${feeText(salesTax)} sales tax${me.fees.fromCharacter && trader().fees.known ? `, the fees of ${trader().name}` : ', the fees from your settings'}.` },
  'Margin after fees ', h('strong', { class: margin > 0 ? 'good' : margin < 0 && 'bad' }, marginText(margin)), ` (${signed(profit)} each)`));

async function showItem(typeId, asked) {
  // A link from a corpmate may name a character or corporation that this person can't see.
  const whose = ownerOptions().some(([value]) => value === asked) ? asked : 'all';
  let d;
  try { d = await pageData(`/items/${typeId}?owner=${whose}&${placesAsked()}`); } catch (err) {
    if (updating) throw err; // what the page shows is still better than the message
    if (me && !(err instanceof LeftPage)) {
      setTitle('Item', ITEM_TAB);
      fill(main, backLink(), h('div', { class: 'empty', role: 'alert' }, err.message));
    }
    return;
  }
  setTitle(d.name, `${d.name} · ${ITEM_TAB}`);
  const picked = pickedPlaces(), { station, place } = picked;
  const job = d.kind && `${d.kind === 'reaction' ? 'Reaction' : `ME ${d.me}`}, ${d.runs} run${d.runs > 1 ? 's' : ''}, makes ${whole.format(d.units)}`;
  fill(main, backLink(),
    wishable(h('div', { class: 'heading' }, icon(typeId),
      h('div', {}, h('div', { class: 'name' }, h('h1', {}, d.name),
        h('div', { class: 'moves' }, h('span', {}, 'Jita'), priceMoves(d.changes))), d.onMarket && station.pricesAt && tradeLine(d, station), h('p', { class: 'quiet small' }, job ?? 'Can’t be built')),
      h('div', { class: 'in-game' }, bookmarkButton(Number(typeId), d.name), d.onMarket && [traderSelect(), marketButton(typeId, d.name, 'Open market in game')])),
    { typeId: Number(typeId), name: d.name }, d.kind && !d.blueprints.length && { typeId: d.blueprintId, name: 'its blueprint' }),
    d.kind ? placeSelects() : d.onMarket && h('div', { class: 'stations' }, stationSelect('Prices at', pickedAt.station, sellAt)),
    unreadNote(picked),
    d.kind ? buildBreakdown(d, whose, picked) : sumList([
      d.estimate ? [`Average price across EVE (none for sale in ${place})`, isk(d.jita)] : [`${place} sell price`, isk(d.sell)],
      [`${place} buy price`, isk(d.buy)],
      ...soldThere(d, station),
      ['You have', whole.format(d.held)],
    ]),
    !d.kind && d.onMarket && feesNote(d, station.short, d.standingsKnown),
    historySection(typeId, d.units, station));
}

// ---- Settings ----

async function showSettings() {
  const s = await forThisPage(api('/settings'));
  const status = h('span', { role: 'status', class: 'small' });
  const systems = h('datalist', { id: 'systems' });
  const number = (key, label, note, step = 'any') => h('label', { class: 'field' }, label,
    h('input', { name: key, type: 'number', step, min: 0, value: s[key], required: true }), note && h('small', {}, note));
  const choice = (key, label, options, note) => {
    const el = select(label, options, s[key], () => {});
    el.name = key;
    return h('label', { class: 'field' }, label, el, note && h('small', {}, note));
  };
  const check = (key, label, note) => h('label', { class: 'field check' },
    h('input', { type: 'checkbox', name: key, checked: s[key] }), h('span', {}, label, note && h('small', { class: 'quiet' }, h('br'), note)));
  const system = (key, label, note) => h('label', { class: 'field' }, label,
    h('input', { name: key, value: s[key] ?? '', list: 'systems', autocomplete: 'off', required: true, oninput: suggestSystems(systems) }), note && h('small', {}, note));
  const place = (key, label, note) => h('label', { class: 'field' }, label,
    h('input', { name: key, value: s[key], list: 'my-places', autocomplete: 'off', maxLength: 200 }), h('small', {}, note));
  const feesOf = h('div', { role: 'status' });
  const usualTrader = select('Default trade character', [['none', 'None (remember the last one picked)'], ...me.characters.map((c) => [String(c.id), c.name])], s.tradeCharacter, () => drawFees());
  usualTrader.name = 'tradeCharacter';
  const drawFees = () => {
    const c = me.characters.find((x) => String(x.id) === usualTrader.value) ?? trader(), f = c.fees;
    const standing = (n) => Number(n.toFixed(2));
    fill(feesOf, h('p', {}, !f.known ? `The app doesn’t know the skills of ${c.name} yet. `
      : [h('strong', {}, `${feeText(f.salesTax)} sales tax and ${feeText(f.brokerFee)} broker fee`), ` for ${c.name} in Jita 4-4. `],
    f.needsLogin && !me.demo && [loginLink(c), f.known && f.faction === null ? ' to count standings too.' : ' to keep this up to date.']),
    f.known && h('p', { class: 'quiet small' }, `Accounting ${f.accounting}, Broker Relations ${f.brokerRelations}, ${f.faction === null ? 'standings not known yet and counted as 0'
      : `standing ${standing(f.faction)} with the Caldari State and ${standing(f.owner)} with the Caldari Navy`}. Only the standings themselves count, without what skills such as Connections add.`));
  };
  drawFees();
  const stations = me.stations.map((x) => [String(x.id), x.name]);
  const rigs = [['none', 'No material rig'], ['t1', 'Tech I (2%)'], ['t2', 'Tech II (2.4%)']];

  // The fields of an industry setup are there once, and show the one picked at the top. Nothing is saved until the button at the bottom.
  let { setups, defaultSetup } = s, shown = setups.find((x) => x.id === defaultSetup), added = 0;
  const setupPicker = h('select', { 'aria-label': 'Industry setup to show', onchange: () => {
    if (!filledIn()) { setupPicker.value = shown.id; return; }
    keepSetup();
    showSetup(Number(setupPicker.value));
  } });
  const setupName = h('input', { required: true, maxLength: 50, autocomplete: 'off', oninput: () => { shown.name = setupName.value; drawSetups(); } });
  const isDefault = h('input', { type: 'checkbox', onchange: () => { defaultSetup = shown.id; drawSetups(); } });
  const removeSetup = h('button', { type: 'button', onclick: () => {
    setups = setups.filter((x) => x !== shown);
    if (defaultSetup === shown.id) defaultSetup = setups[0].id;
    showSetup(defaultSetup);
  } }, 'Remove this setup');
  const addSetup = h('button', { type: 'button', onclick: () => {
    if (!filledIn()) return;
    keepSetup();
    const taken = new Set(setups.map((x) => x.name.trim().toLowerCase()));
    let n = 2;
    while (taken.has(`setup ${n}`)) n++;
    // The places are those of another part of space, so only the kinds of structures, rigs and taxes come along.
    const setup = { ...shown, id: --added, name: `Setup ${n}`, buildPlace: '', inventPlace: '', copyPlace: '', reactPlace: '', orePlace: '', onlyPlaces: {} };
    setups = [...setups, setup];
    showSetup(setup.id);
    setupName.select();
  } }, 'Add a setup');
  const setupFields = h('div', { class: 'setup-fields' });
  const ownFields = () => [...setupFields.querySelectorAll('[name]')];
  const valueOf = (el) => el.type === 'checkbox' ? el.checked : el.type === 'number' ? Number(el.value) : el.value;
  /** The browser only checks the setup that is shown when saving, so this checks each before another one is */
  const filledIn = () => [setupName, ...ownFields()].every((el) => el.reportValidity());
  function keepSetup() { for (const el of ownFields()) shown[el.name] = valueOf(el); }
  function drawSetups() {
    fill(setupPicker, ...setups.map((x) => h('option', { value: x.id }, `${x.name || 'No name'}${x.id === defaultSetup && setups.length > 1 ? ' (default)' : ''}`)));
    setupPicker.value = shown.id;
    isDefault.checked = shown.id === defaultSetup;
    isDefault.disabled = isDefault.checked; // another one has to be picked instead
    removeSetup.disabled = setups.length === 1;
  }
  /** The system and tax only matter when they aren't those of manufacturing */
  function drawScience() { const apart = setupFields.querySelector('[name=scienceStructure]').value !== 'same'; for (const key of ['scienceSystem', 'scienceTax']) { const el = setupFields.querySelector(`[name=${key}]`); el.required = apart; el.closest('label').hidden = !apart; } }
  function showSetup(id) {
    shown = setups.find((x) => x.id === id);
    setupName.value = shown.name;
    for (const el of ownFields()) el.value = shown[el.name] ?? '';
    for (const [key, only] of [['buildPlace', 'build'], ['reactPlace', 'react'], ['inventPlace', 'invent']]) setupFields.querySelector(`[name=${key}]`).placeholder = shown.onlyPlaces[only] ?? '';
    drawScience();
    drawSetups();
  }

  const form = h('form', { onsubmit: async (e) => {
    e.preventDefault();
    keepSetup();
    const body = { setups: setups.map(({ onlyPlaces, ...x }) => x), defaultSetup };
    for (const el of form.elements) {
      if (el.name && !setupFields.contains(el)) body[el.name] = valueOf(el);
    }
    status.className = 'small';
    try {
      const saved = await api('/settings', { method: 'PUT', body: JSON.stringify(body) });
      const at = setups.indexOf(shown);
      ({ setups, defaultSetup } = saved); // with the full names of places, and the numbers of new setups
      showSetup(setups[at].id);
      if (body.tradeCharacter !== s.tradeCharacter) for (const key of [TRADER, TRADER_INSTEAD]) localStorage.removeItem(key);
      s.tradeCharacter = body.tradeCharacter;
      kept.clear(); // every cost may be different now
      status.textContent = 'Saved. All pages now use these settings.';
      // The menu may count another hangar now. If this fails, the next round of the timers does it.
      api('/me').then((m) => { me.setup = m.setup; setClock(m); drawTimers(); }).catch(() => {});
    } catch (err) { status.className = 'small bad'; status.textContent = err.message; }
  } },
  h('section', { class: 'panel' }, h('h2', {}, 'Prices'), h('div', { class: 'fields' },
    choice('sellStation', 'Default station to sell at', stations, 'What To Build, both queues and item pages start with these two stations. You can still pick others there.'),
    choice('materialsStation', 'Default station for materials', [['same', 'Same as where you sell'], ...stations]),
    choice('materialPrice', 'Buy materials with', [['sell', 'Sell orders (buy now)'], ['buy', 'Your own buy orders (wait)']], 'Sell orders count from the cheapest up, until there are enough for the whole job. Materials you already own count at these prices too. With your own buy orders, the broker fee is added.'),
    choice('productPrice', 'Sell what you build with', [['sell', 'Your own sell orders (wait)'], ['buy', 'Buy orders (sell now)']]))),
  h('section', { class: 'panel' }, h('h2', {}, 'Trading fees'), me.characters.length > 1 && h('div', { class: 'fields' },
    h('label', { class: 'field' }, 'Default trade character', usualTrader, h('small', {}, '“Trading as” starts on this character. You can still pick another one on a page. That pick stays until you change this default.'))), feesOf, h('div', { class: 'fields' },
    check('characterFees', 'Use this character’s skills and standings', 'Turn this off to use the two fees here instead. They also count while the app doesn’t know the character’s skills.'),
    number('salesTax', 'Sales tax (%)', '3.375 with Accounting V'),
    number('brokerFee', 'Broker fee (%)', 'Charged on your own sell and buy orders. 1.5 with Broker Relations V, before standings.'))),
  h('datalist', { id: 'my-places' }, s.places.map((name) => h('option', { value: name }))),
  h('section', { class: 'panel' }, h('h2', {}, 'Industry setups'),
    h('p', { class: 'quiet' }, 'A setup is a group of stations you work from, such as one near Jita and one near Amarr. New jobs start with the default setup, and each job in the Build Queue and Invention Queue can use another one. All other pages count with the default.'),
    h('div', { class: 'fields' }, h('label', { class: 'field' }, 'Setup to show', setupPicker), h('label', { class: 'field' }, 'Name', setupName),
      h('label', { class: 'field check' }, isDefault, h('span', {}, 'Default setup'))),
    h('div', { class: 'actions' }, addSetup, removeSetup, h('small', { class: 'quiet' }, 'A new one copies the structures, rigs and taxes shown here. Jobs of a removed one go to the default and keep their stations.')),
    setupFields),
  h('section', { class: 'panel' }, h('h2', {}, 'Jobs and blueprints'), h('div', { class: 'fields' },
    number('runs', 'Runs per job', 'Bigger jobs waste less to rounding. Capped by the blueprint.', 1),
    number('defaultMe', 'ME for blueprints you don’t own', 'Invented blueprints use 2, and copies nobody sells as an original use 0.', 1),
    choice('oreImplant', 'Reprocessing implant', [['none', 'None'], ['1', '1%'], ['2', '2%'], ['4', '4%']]),
    check('characterOre', 'Use my best character’s reprocessing skills', 'Whoever gets the most out of ore. Turn this off to use the level here instead. It also counts while the app doesn’t know any skills.'),
    number('oreSkill', 'Reprocessing skill level', 'Used for Reprocessing, Reprocessing Efficiency and the skills for each ore', 1))),
  h('section', { class: 'panel' }, h('h2', {}, 'Ready To Sell'), h('div', { class: 'fields' },
    choice('shipHangar', 'Corporation hangar', [['none', 'None'], ...[1, 2, 3, 4, 5, 6, 7].map((n) => {
      const count = s.hangarCounts[n] ?? 0;
      return [String(n), `${namesOfHangar(n) ?? `Hangar ${n}`} (${count ? `items in ${count} structure${count > 1 ? 's' : ''}` : 'empty'})`];
    })], ['Counted from the top, in the order the game lists them. The Ready To Sell page shows what is in it.',
      me.corporations.some((c) => c.director && !c.hangarNames) && [' ', h('a', { href: '/auth/login?corp=1' }, 'Sign in again'), ' with your director to see the names of the hangars.']]))),
  h('section', { class: 'panel' }, h('h2', {}, 'Components and invention'), h('div', { class: 'fields' },
    check('buildComponents', 'Build components when it’s cheaper', 'Covers capital parts, Tech II components and reactions, all the way down.'),
    check('includeInvention', 'Include invention in Tech II and III costs', 'Averages in failed attempts, without decryptors.'),
    check('characterInvention', 'Use this character’s invention skills', 'The character you trade with. Turn this off to use the level here instead. It also counts while the app doesn’t know the character’s skills.'),
    number('inventionSkill', 'Invention skill level', 'Used for every skill an invention needs', 1))),
  h('div', { class: 'actions' }, h('button', { class: 'primary' }, 'Save settings'), status), systems);
  const engineering = [['raitaru', 'Raitaru'], ['azbel', 'Azbel'], ['sotiyo', 'Sotiyo']];
  fill(setupFields,
    h('h3', {}, 'Manufacturing'), h('div', { class: 'fields' },
      system('buildSystem', 'System'),
      place('buildPlace', 'Station or structure', 'New jobs in the Build Queue start with this as Build at. Left empty, it is your only station in this system, or else where the blueprint is.'),
      choice('structure', 'Structure', [['station', 'NPC station'], ...engineering]),
      choice('rig', 'Material rig', rigs, 'Applied to everything you build, and stronger in low and null security. Ignored in an NPC station.'),
      number('facilityTax', 'Facility tax (%)', '0.25 in NPC stations')),
    h('h3', {}, 'Invention and copying'), h('div', { class: 'fields' },
      choice('scienceStructure', 'Structure', [['same', 'Same as manufacturing'], ['station', 'NPC station, or a structure without a bonus'], ...engineering], 'Its system and tax count for these jobs too.'),
      system('scienceSystem', 'System'),
      number('scienceTax', 'Facility tax (%)', '0.25 in NPC stations'),
      place('inventPlace', 'Station or structure to invent at', 'New jobs in the Invention Queue start with this as Invent at. Left empty, it is where you build, or your only station in the system you fill in here.'),
      place('copyPlace', 'Station or structure to copy at', 'And with this as Copy at. Left empty, blueprints are copied where you invent.')),
    h('h3', {}, 'Reactions'), h('div', { class: 'fields' },
      system('reactionSystem', 'System'),
      place('reactPlace', 'Station or structure', 'New jobs in the Build Queue start with this as React at. Left empty, it is your only station in this system.'),
      choice('reactionRig', 'Material rig', rigs),
      number('reactionTax', 'Facility tax (%)')),
    h('h3', {}, 'Reprocessing'), h('p', { class: 'quiet small' }, 'For the compressed ore the Build Queue compares with minerals.'), h('div', { class: 'fields' },
      place('orePlace', 'Station or structure', 'Shown at the step to reprocess ore. The fields next to it decide the yield.'),
      choice('oreStructure', 'Structure', [['station', 'NPC station'], ['athanor', 'Athanor'], ['tatara', 'Tatara'], ['other', 'Another structure']]),
      choice('oreRig', 'Reprocessing rig', [['none', 'No rig'], ['t1', 'Tech I'], ['t2', 'Tech II']], 'Counts for every kind of ore. Ignored in an NPC station.'),
      choice('oreSecurity', 'Security', [['high', 'High'], ['low', 'Low'], ['null', 'Null, or a wormhole']], 'Rigs work better in low and null security.'),
      number('oreTax', 'Reprocessing tax (%)', '5 in NPC stations, and less with good standings. The owner of a structure sets it.')));
  setupFields.addEventListener('change', (e) => { if (e.target.name === 'scienceStructure') drawScience(); });
  showSetup(defaultSetup);
  fill(main, h('h1', {}, 'Settings'), h('p', { class: 'quiet' }, 'These are yours alone. Corpmates have their own.'), form);
}

// ---- Characters ----

let refreshTimer;

async function showCharacters() {
  const act = (fn) => async (e) => {
    e.target.disabled = true;
    try { await fn(); await show(); } catch (err) {
      e.target.disabled = false;
      main.prepend(h('p', { class: 'bad', role: 'alert' }, err.message));
    }
  };
  const state = (x) => x.error
    ? h('div', { class: 'small bad' }, `Last sync failed: ${x.error}`)
    : h('div', { class: 'small quiet' }, x.reading || !x.syncedAt ? 'Reading assets…' : `Assets read ${time(x.syncedAt)}`);
  // Keep the page current while EVE is still answering.
  const busy = [...me.characters, ...me.corporations].some((x) => !x.error && !x.needsLogin && (x.reading || x.checkingRoles || !x.syncedAt));
  clearTimeout(refreshTimer);
  if (busy) refreshTimer = setTimeout(() => { if (me && location.hash === '#characters') show(); }, 3000);

  fill(main, 
    h('h1', {}, 'Characters'),
    h('p', { class: 'quiet' }, 'Assets are read about once an hour, which is as often as EVE updates them, and wallets every hour too. Industry jobs are read every 20 minutes, contracts and planetary colonies every 15, and prices for your market orders every 5 minutes to 1 hour.'),
    h('section', { class: 'panel' }, h('h2', {}, 'Your characters'),
      me.characters.map((c) => h('div', { class: 'person' },
        !me.demo && h('img', { src: `https://images.evetech.net/characters/${c.id}/portrait?size=64`, alt: '' }),
        h('div', {}, h('strong', {}, c.name), h('div', { class: 'small quiet' }, c.corporation ?? ''), state(c),
          c.missingDirector && h('div', { class: 'small bad' }, `EVE says this character isn’t a Director or the CEO of ${c.corporation}, so it can’t read corporation assets.`),
          c.checkingRoles && h('div', { class: 'small quiet' }, 'Checking corporation access…'),
          c.needsLogin && h('a', { href: '/auth/login' }, 'Sign in again')),
        !me.demo && h('button', { class: 'end', onclick: act(async () => {
          if (me.characters.length === 1 && c.confirm !== true) {
            c.confirm = true;
            throw new Error(`Removing ${c.name} deletes your account here and its assets. Press Remove again to go ahead.`);
          }
          await api(`/characters/${c.id}`, { method: 'DELETE' });
        }) }, 'Remove'))),
      !me.demo && h('div', { class: 'actions' },
        h('a', { class: 'button', href: '/auth/login' }, 'Add a character'),
        h('a', { class: 'button', href: '/auth/login?corp=1' }, 'Connect corporation assets, jobs, contracts, orders and wallets'),
        h('button', { onclick: act(() => api('/sync', { method: 'POST' })) }, 'Check for updates'))),
    me.corporations.map((corp) => h('section', { class: 'panel' }, h('h2', {}, corp.name), state(corp),
      corp.members ? [
        h('p', {}, 'Choose who can see this corporation’s assets, blueprints, jobs, contracts, market orders and wallet balances. Directors who connect it always can. A corpmate shows up here after signing in once.'),
        corp.members.map((m) => h('div', { class: 'person' }, h('label', { class: 'check' },
          h('input', { type: 'checkbox', checked: Boolean(m.director || m.approved), disabled: Boolean(m.director),
            onchange: act(() => api(`/corporations/${corp.id}/viewers/${m.id}`, { method: 'PUT', body: JSON.stringify({ approved: !m.approved }) })) }),
          m.name, m.director ? h('span', { class: 'quiet small' }, 'Director') : null))),
      ] : h('p', { class: 'quiet' }, 'A director gave you access.'))),
    !me.corporations.length && h('p', { class: 'quiet' }, 'To see corporation assets, a Director or the CEO has to connect them, or a director has to approve you.'));
}

window.addEventListener('hashchange', () => { enter(); show(); });
enter();
show();
