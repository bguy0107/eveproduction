import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import path from 'node:path';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);

-- Static game data
CREATE TABLE IF NOT EXISTS types (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, group_name TEXT, category_id INTEGER,
  market_group_id INTEGER, volume REAL,
  -- 0 for what EVE keeps in its data but not in the game. Empty until static data that says so is downloaded.
  published INTEGER,
  -- For blueprint originals, what NPCs sell them for
  base_price REAL);
CREATE TABLE IF NOT EXISTS systems (id INTEGER PRIMARY KEY, name TEXT NOT NULL, security REAL);
CREATE TABLE IF NOT EXISTS stargates (from_id INTEGER, to_id INTEGER, PRIMARY KEY (from_id, to_id)) WITHOUT ROWID;
-- number is its place from the star, which its name ends with. name is only for the few that have one of their own.
CREATE TABLE IF NOT EXISTS planets (id INTEGER PRIMARY KEY, number INTEGER NOT NULL, name TEXT);
CREATE TABLE IF NOT EXISTS blueprint_defs (id INTEGER PRIMARY KEY, data TEXT NOT NULL);
-- What compressed ore is reprocessed into: portion is the size of a batch, skill_id the skill for it, and materials what a batch holds, as JSON: { type: units }
CREATE TABLE IF NOT EXISTS ores (id INTEGER PRIMARY KEY, portion INTEGER NOT NULL, skill_id INTEGER, materials TEXT NOT NULL);

-- Market data
CREATE TABLE IF NOT EXISTS prices (
  type_id INTEGER PRIMARY KEY, sell REAL, buy REAL, sell_volume INTEGER, buy_volume INTEGER);
-- What is for sale at Jita 4-4 and the other trade hubs, as JSON: [price, units, price, units, ...], cheapest first
CREATE TABLE IF NOT EXISTS sell_orders (
  station_id INTEGER, type_id INTEGER, steps TEXT NOT NULL, PRIMARY KEY (station_id, type_id));
CREATE TABLE IF NOT EXISTS adjusted_prices (
  type_id INTEGER PRIMARY KEY, adjusted REAL, average REAL);
CREATE TABLE IF NOT EXISTS cost_indices (
  system_id INTEGER, activity TEXT, value REAL, PRIMARY KEY (system_id, activity));
-- Blueprints in the market tree, and whether anyone really sells them
CREATE TABLE IF NOT EXISTS blueprint_sales (
  type_id INTEGER PRIMARY KEY, on_sale INTEGER NOT NULL, checked_at INTEGER NOT NULL);
-- Public contracts that sell copies of one blueprint. runs is for each copy.
CREATE TABLE IF NOT EXISTS blueprint_copies (
  contract_id INTEGER PRIMARY KEY, type_id INTEGER NOT NULL, price REAL NOT NULL, runs INTEGER NOT NULL,
  copies INTEGER NOT NULL, me INTEGER NOT NULL, te INTEGER NOT NULL, location_id INTEGER NOT NULL, system_id INTEGER,
  region_id INTEGER NOT NULL, expires_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS blueprint_copies_type ON blueprint_copies (type_id);
-- Daily trading in The Forge. day counts from 1970-01-01.
CREATE TABLE IF NOT EXISTS history_days (
  type_id INTEGER, day INTEGER, average REAL NOT NULL, highest REAL NOT NULL, lowest REAL NOT NULL,
  volume INTEGER NOT NULL, PRIMARY KEY (type_id, day)) WITHOUT ROWID;
-- Items read from EVE's API, and the days that covers
CREATE TABLE IF NOT EXISTS history_types (
  type_id INTEGER PRIMARY KEY, refresh_after INTEGER NOT NULL, covered_from INTEGER NOT NULL,
  covered_to INTEGER NOT NULL);
-- Archive files already read, with the row count EVE Ref listed for them. all_items is 0 for files read by the first
-- version, which only kept items that can be built.
CREATE TABLE IF NOT EXISTS history_files (
  day INTEGER PRIMARY KEY, total INTEGER NOT NULL, all_items INTEGER NOT NULL DEFAULT 0);

-- The best prices at each trade hub's own station at the end of each day, and the days read
CREATE TABLE IF NOT EXISTS station_days (
  station_id INTEGER, type_id INTEGER, day INTEGER, sell REAL, buy REAL, PRIMARY KEY (station_id, type_id, day)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS station_files (station_id INTEGER, day INTEGER, PRIMARY KEY (station_id, day)) WITHOUT ROWID;
-- Estimated sales at each of those stations. low and high are all of them, buy_low and buy_high the part that was sold to buy orders. That part is
-- empty for days from before the app told them apart.
CREATE TABLE IF NOT EXISTS station_sales (
  station_id INTEGER, type_id INTEGER, day INTEGER, low INTEGER NOT NULL, high INTEGER NOT NULL, buy_low INTEGER, buy_high INTEGER,
  PRIMARY KEY (station_id, type_id, day)) WITHOUT ROWID;
-- For how many minutes of each day the orders there were watched. filled is 1 for days worked out again from EVE Ref's copies of the orders, and
-- outdated is 1 for days counted the way the app first did, which are worked out again.
CREATE TABLE IF NOT EXISTS station_sales_days (
  station_id INTEGER, day INTEGER, minutes REAL NOT NULL, filled INTEGER NOT NULL DEFAULT 0, outdated INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (station_id, day)) WITHOUT ROWID;
-- The orders there as last read, packed, so the estimate goes on where it was after a restart
CREATE TABLE IF NOT EXISTS station_readings (station_id INTEGER PRIMARY KEY, at INTEGER NOT NULL, orders BLOB NOT NULL);

-- The best prices at the trade hubs besides Jita, and how many of each item sold there per day and at what average price, for the whole region. Then the archive files read for that.
CREATE TABLE IF NOT EXISTS hub_prices (
  station_id INTEGER, type_id INTEGER, sell REAL, buy REAL, PRIMARY KEY (station_id, type_id)) WITHOUT ROWID;
-- The best buy orders from nearby that reach a trade hub, Jita too, where they beat the ones at the hub itself
CREATE TABLE IF NOT EXISTS near_buys (
  station_id INTEGER, type_id INTEGER, price REAL NOT NULL, PRIMARY KEY (station_id, type_id)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS hub_sales (
  region_id INTEGER, day INTEGER, type_id INTEGER, volume INTEGER NOT NULL, average REAL, PRIMARY KEY (region_id, type_id, day)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS hub_files (region_id INTEGER, day INTEGER, total INTEGER NOT NULL, PRIMARY KEY (region_id, day)) WITHOUT ROWID;

-- People
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY, settings TEXT NOT NULL DEFAULT '{}', created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS sessions (
  id_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS oauth_states (
  state TEXT PRIMARY KEY, link_user_id INTEGER, corp INTEGER NOT NULL, expires_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS characters (
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL, owner_hash TEXT, corporation_id INTEGER, corp_checked_at INTEGER DEFAULT 0,
  -- 1 for directors and the CEO. roles_checked_at is empty until EVE has been asked.
  is_director INTEGER NOT NULL DEFAULT 0, roles_checked_at INTEGER, scopes TEXT NOT NULL DEFAULT '',
  refresh_token TEXT, access_token TEXT, access_expires_at INTEGER DEFAULT 0,
  synced_at INTEGER, sync_after INTEGER DEFAULT 0, sync_error TEXT,
  -- How many market orders their skills allow. Empty until EVE has been asked.
  order_limit INTEGER,
  -- What their trading fees come from: two skill levels, and standings with the Caldari State and the Caldari Navy
  accounting INTEGER, broker_relations INTEGER, state_standing REAL, navy_standing REAL,
  -- Standings with the owners of the other trade hubs and their factions, as JSON: { id: standing }
  hub_standings TEXT,
  -- The active level of every skill, as JSON: { type: level }. Empty until EVE has been asked.
  skill_levels TEXT);
CREATE TABLE IF NOT EXISTS corporations (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL,
  synced_at INTEGER, sync_after INTEGER DEFAULT 0, sync_error TEXT,
  -- The names it gave its hangars, as { "1": "name" }, without those that have none. Empty until they are read, and hangars_at is when that was.
  hangar_names TEXT, hangars_at INTEGER);
-- Corpmates a director has approved to see the corporation's assets.
CREATE TABLE IF NOT EXISTS corporation_viewers (
  corporation_id INTEGER NOT NULL, character_id INTEGER NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  PRIMARY KEY (corporation_id, character_id));

-- What they own. owner is 'char:<id>' or 'corp:<id>'.
CREATE TABLE IF NOT EXISTS assets (
  owner TEXT NOT NULL, item_id INTEGER NOT NULL, type_id INTEGER NOT NULL,
  quantity INTEGER NOT NULL, root_location_id INTEGER,
  -- The corporation hangar it is in, from 1 to 7, also when it is in a container there. 0 when it isn't in one, and empty
  -- when it was last read before the app kept this. assembled is 1 for things that are unpacked, such as a container in use.
  hangar INTEGER, assembled INTEGER,
  -- The container or ship it is in, as for blueprints. Only containers get a name here, not ships.
  container_id INTEGER, container_type_id INTEGER, container_name TEXT, PRIMARY KEY (owner, item_id));
CREATE TABLE IF NOT EXISTS blueprints (
  owner TEXT NOT NULL, item_id INTEGER NOT NULL, type_id INTEGER NOT NULL, quantity INTEGER NOT NULL,
  runs INTEGER NOT NULL, me INTEGER NOT NULL, te INTEGER NOT NULL,
  root_location_id INTEGER,
  -- The container or ship it is in, if any. container_name is empty when nobody named it.
  container_id INTEGER, container_type_id INTEGER, container_name TEXT, PRIMARY KEY (owner, item_id));
CREATE TABLE IF NOT EXISTS locations (
  id INTEGER PRIMARY KEY, name TEXT, checked_at INTEGER NOT NULL);
-- Corporations and alliances too
CREATE TABLE IF NOT EXISTS character_names (
  id INTEGER PRIMARY KEY, name TEXT, checked_at INTEGER NOT NULL);

-- Their industry jobs that aren't delivered yet
CREATE TABLE IF NOT EXISTS jobs (
  owner TEXT NOT NULL, job_id INTEGER NOT NULL, activity_id INTEGER NOT NULL, blueprint_type_id INTEGER NOT NULL,
  product_type_id INTEGER, runs INTEGER NOT NULL, licensed_runs INTEGER, probability REAL, status TEXT NOT NULL,
  starts_at INTEGER NOT NULL, ends_at INTEGER NOT NULL, location_id INTEGER NOT NULL, installer_id INTEGER NOT NULL,
  PRIMARY KEY (owner, job_id));
-- The ones that are delivered. EVE only lists those for a while, so they are kept. cost is the fee for installing the job.
CREATE TABLE IF NOT EXISTS finished_jobs (
  owner TEXT NOT NULL, job_id INTEGER NOT NULL, activity_id INTEGER NOT NULL, blueprint_id INTEGER, blueprint_type_id INTEGER NOT NULL,
  product_type_id INTEGER, runs INTEGER NOT NULL, successful_runs INTEGER, cost REAL, installer_id INTEGER, location_id INTEGER,
  started_at INTEGER NOT NULL, finished_at INTEGER NOT NULL,
  -- The ME of the blueprint when the job was saved, empty when it wasn't known then, and for copying, how many runs each copy got
  me INTEGER, licensed_runs INTEGER, PRIMARY KEY (owner, job_id));
-- Every blueprint that was ever read. A copy is gone once its last run is used, but what was built with it still needs its ME.
CREATE TABLE IF NOT EXISTS known_blueprints (item_id INTEGER PRIMARY KEY, me INTEGER NOT NULL, original INTEGER NOT NULL);
-- When each owner's jobs were last read, and last differed from the time before
CREATE TABLE IF NOT EXISTS job_reads (owner TEXT PRIMARY KEY, read_at INTEGER, changed_at INTEGER, error TEXT);

-- What people plan to build, one line per job. item_id is the blueprint they picked, and empty when they still have to get one.
-- location is the name of the place to build at, as typed, and an empty text for anywhere. Without a value it is still to be filled in from Settings. react_location is the same for the reactions
-- that make parts, and empty when that is where it is built.
-- use_stock is 1 when the job uses what is in the hangars. shipping is what moving everything costs, in ISK. copy_runs is empty for originals. choices says which parts to 'build' or 'buy' instead of what is cheapest, done which steps are ticked.
CREATE TABLE IF NOT EXISTS build_queue (
  id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  blueprint_id INTEGER NOT NULL, item_id INTEGER, me INTEGER, te INTEGER, copy_runs INTEGER, runs INTEGER NOT NULL,
  choices TEXT NOT NULL DEFAULT '{}', done TEXT NOT NULL DEFAULT '[]', added_at INTEGER NOT NULL,
  location TEXT, shipping REAL NOT NULL DEFAULT 0, react_location TEXT, use_stock INTEGER NOT NULL DEFAULT 1,
  -- Whether it buys compressed ore when that is cheaper than minerals, and what that saved when its materials were ticked as bought
  use_ore INTEGER NOT NULL DEFAULT 0, ore_saved REAL,
  -- The id of the industry setup it counts with, from the person's settings. Empty for the default one.
  setup INTEGER);
CREATE INDEX IF NOT EXISTS build_queue_user ON build_queue (user_id);
-- What people plan to invent, one line per job. source_id is the blueprint or relic it is invented from, and runs the number of attempts.
-- decryptor is the item, 0 for none, and empty for the one that makes the item cheapest. location and copy_location are like location and react_location above.
CREATE TABLE IF NOT EXISTS invention_queue (
  id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  blueprint_id INTEGER NOT NULL, source_id INTEGER NOT NULL, runs INTEGER NOT NULL, decryptor INTEGER,
  location TEXT, copy_location TEXT, shipping REAL NOT NULL DEFAULT 0, use_stock INTEGER NOT NULL DEFAULT 1,
  done TEXT NOT NULL DEFAULT '[]', added_at INTEGER NOT NULL, setup INTEGER);
CREATE INDEX IF NOT EXISTS invention_queue_user ON invention_queue (user_id);
-- What people want to buy, items and blueprints alike
CREATE TABLE IF NOT EXISTS wish_list (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, type_id INTEGER NOT NULL, quantity INTEGER NOT NULL,
  added_at INTEGER NOT NULL, PRIMARY KEY (user_id, type_id));
-- The items and blueprints people want to find again
CREATE TABLE IF NOT EXISTS bookmarks (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, type_id INTEGER NOT NULL, added_at INTEGER NOT NULL, PRIMARY KEY (user_id, type_id));

-- Their contracts, as EVE describes them. The items and bids belong to the contract, whoever it was read for.
CREATE TABLE IF NOT EXISTS contracts (
  owner TEXT NOT NULL, contract_id INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY (owner, contract_id));
-- When the items and bids were read. items_known is 0 when EVE wouldn't say what is in it.
CREATE TABLE IF NOT EXISTS contract_details (
  contract_id INTEGER PRIMARY KEY, items_at INTEGER, items_known INTEGER NOT NULL, bids_at INTEGER);
-- included is 0 for items the issuer asks for. raw_quantity is -1 for a blueprint original and -2 for a copy.
CREATE TABLE IF NOT EXISTS contract_items (
  contract_id INTEGER NOT NULL, record_id INTEGER NOT NULL, type_id INTEGER NOT NULL, quantity INTEGER NOT NULL,
  included INTEGER NOT NULL, raw_quantity INTEGER, PRIMARY KEY (contract_id, record_id));
CREATE TABLE IF NOT EXISTS contract_bids (
  contract_id INTEGER NOT NULL, bid_id INTEGER NOT NULL, bidder_id INTEGER NOT NULL, amount REAL NOT NULL,
  placed_at INTEGER NOT NULL, PRIMARY KEY (contract_id, bid_id));
CREATE TABLE IF NOT EXISTS contract_reads (owner TEXT PRIMARY KEY, read_at INTEGER, changed_at INTEGER, error TEXT);

-- Their open market orders, as EVE describes them
CREATE TABLE IF NOT EXISTS market_orders (
  owner TEXT NOT NULL, order_id INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY (owner, order_id));
CREATE TABLE IF NOT EXISTS order_reads (owner TEXT PRIMARY KEY, read_at INTEGER, changed_at INTEGER, error TEXT);
-- Everyone's orders for the same items at the same places, to compare with. orders is empty when EVE won't show that market.
CREATE TABLE IF NOT EXISTS market_books (
  location_id INTEGER NOT NULL, type_id INTEGER NOT NULL, read_at INTEGER NOT NULL, orders TEXT,
  -- When EVE may have something newer
  due_at INTEGER,
  -- How people's orders there compared, and how many checks in a row found the same
  status TEXT, quiet INTEGER,
  -- When the best-priced orders of others last changed, for the flame and the ice cube
  changes TEXT, PRIMARY KEY (location_id, type_id));
-- Orders whose market someone opened in the game, probably to change them. They wait here for newer prices.
CREATE TABLE IF NOT EXISTS opened_orders (order_id INTEGER PRIMARY KEY, opened_at INTEGER NOT NULL);

-- Their planetary colonies, as last seen in the game
CREATE TABLE IF NOT EXISTS colonies (
  owner TEXT NOT NULL, planet_id INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY (owner, planet_id));
CREATE TABLE IF NOT EXISTS planet_reads (owner TEXT PRIMARY KEY, read_at INTEGER, changed_at INTEGER, error TEXT);

-- Their wallets. A corporation has 7 divisions, a character only 1.
CREATE TABLE IF NOT EXISTS wallets (
  owner TEXT NOT NULL, division INTEGER NOT NULL, balance REAL NOT NULL, PRIMARY KEY (owner, division));
CREATE TABLE IF NOT EXISTS wallet_reads (owner TEXT PRIMARY KEY, read_at INTEGER, changed_at INTEGER, error TEXT);
-- Every time ISK moved in a wallet and why, and what was bought and sold on the market. EVE only keeps about a month of these, so
-- they are never deleted, except when their character is removed. The id is EVE's. An owner's own wallets can share one, for a transfer between them.
CREATE TABLE IF NOT EXISTS wallet_journal (
  owner TEXT NOT NULL, division INTEGER NOT NULL, id INTEGER NOT NULL, at INTEGER NOT NULL, type TEXT NOT NULL, amount REAL, balance REAL,
  first_party_id INTEGER, second_party_id INTEGER, context_id INTEGER, context_type TEXT, description TEXT, reason TEXT,
  tax REAL, tax_receiver_id INTEGER, PRIMARY KEY (owner, division, id));
CREATE INDEX IF NOT EXISTS wallet_journal_at ON wallet_journal (owner, division, at);
-- personal is 0 for what a character traded for its corporation, and empty in a corporation's own list. journal_id is the line with the payment.
CREATE TABLE IF NOT EXISTS wallet_transactions (
  owner TEXT NOT NULL, division INTEGER NOT NULL, id INTEGER NOT NULL, at INTEGER NOT NULL, type_id INTEGER NOT NULL,
  quantity INTEGER NOT NULL, unit_price REAL NOT NULL, buy INTEGER NOT NULL, personal INTEGER, client_id INTEGER, location_id INTEGER,
  journal_id INTEGER, PRIMARY KEY (owner, division, id));
CREATE INDEX IF NOT EXISTS wallet_transactions_at ON wallet_transactions (owner, division, at);
-- What each owner's 'assets', 'orders' and 'wallet' were worth, about once an hour. EVE can't tell this afterwards.
CREATE TABLE IF NOT EXISTS value_points (
  owner TEXT NOT NULL, kind TEXT NOT NULL, at INTEGER NOT NULL, value REAL NOT NULL, PRIMARY KEY (owner, kind, at)) WITHOUT ROWID;
`;

/**
 * Opens a database that already has its tables. The web server and the archive worker each have a connection: reading
 * never waits for the other one, and writing waits for its turn. With synchronous = NORMAL a power cut can lose the
 * last moments of writing, but can't damage the file, and saving doesn't wait for the disk each time.
 */
export function connect(file) {
  const db = new DatabaseSync(file);
  db.exec('PRAGMA busy_timeout = 10000; PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON;');
  return db;
}

/** Before it followed every trade hub, the app had tables for Jita alone. Its sales from then stay until they are worked out again. */
function moveJitaTables(db) {
  const has = (table) => db.prepare('SELECT 1 FROM pragma_table_info(?)').get(table);
  const move = (table, sql) => {
    if (has(table)) transaction(db, () => db.exec(`${sql}; DROP TABLE ${table}`));
  };
  const jita = 60003760;
  move('jita_days', `INSERT OR IGNORE INTO station_days SELECT ${jita}, type_id, day, sell, buy FROM jita_days`);
  move('jita_files', `INSERT OR IGNORE INTO station_files SELECT ${jita}, day FROM jita_files`);
  move('jita_sales', `INSERT OR IGNORE INTO station_sales SELECT ${jita}, type_id, day, low, high, NULL, NULL FROM jita_sales`);
  move('jita_sales_days', `INSERT OR IGNORE INTO station_sales_days SELECT ${jita}, day, minutes, 0, 1 FROM jita_sales_days`);
  move('jita_reading', 'SELECT 1');
}

export function openDb(file) {
  if (file !== ':memory:') mkdirSync(path.dirname(file), { recursive: true });
  const db = connect(file);
  db.exec(SCHEMA);
  // Added after the first release, so databases from then don't have it yet.
  const added = [['characters', 'roles_checked_at', 'INTEGER'], ['corporations', 'hangar_names', 'TEXT'], ['corporations', 'hangars_at', 'INTEGER'], ['history_files', 'all_items', 'INTEGER NOT NULL DEFAULT 0'],
    ['types', 'volume', 'REAL'], ['types', 'published', 'INTEGER'], ['types', 'base_price', 'REAL'], ['blueprints', 'root_location_id', 'INTEGER'],
    ['blueprints', 'container_id', 'INTEGER'], ['blueprints', 'container_type_id', 'INTEGER'], ['blueprints', 'container_name', 'TEXT'],
    ['assets', 'hangar', 'INTEGER'], ['assets', 'assembled', 'INTEGER'],
    ['assets', 'container_id', 'INTEGER'], ['assets', 'container_type_id', 'INTEGER'], ['assets', 'container_name', 'TEXT'], ['market_books', 'due_at', 'INTEGER'],
    ['market_books', 'status', 'TEXT'], ['market_books', 'quiet', 'INTEGER'], ['market_books', 'changes', 'TEXT'],
    ['characters', 'order_limit', 'INTEGER'],
    ['characters', 'accounting', 'INTEGER'], ['characters', 'broker_relations', 'INTEGER'],
    ['build_queue', 'location', 'TEXT'], ['build_queue', 'shipping', 'REAL NOT NULL DEFAULT 0'], ['build_queue', 'react_location', 'TEXT'], ['build_queue', 'use_stock', 'INTEGER NOT NULL DEFAULT 1'], ['build_queue', 'use_ore', 'INTEGER NOT NULL DEFAULT 0'], ['build_queue', 'ore_saved', 'REAL'],
    ['build_queue', 'setup', 'INTEGER'], ['invention_queue', 'setup', 'INTEGER'], ['build_queue', 'invent_location', 'TEXT'], ['build_queue', 'refine_location', 'TEXT'], ['build_queue', 'ticked', "TEXT NOT NULL DEFAULT '{}'"], ['invention_queue', 'ticked', "TEXT NOT NULL DEFAULT '{}'"],
    ['characters', 'skill_levels', 'TEXT'], ['characters', 'state_standing', 'REAL'], ['characters', 'navy_standing', 'REAL'], ['characters', 'hub_standings', 'TEXT'],
    ['hub_sales', 'average', 'REAL'], ['finished_jobs', 'me', 'INTEGER'], ['finished_jobs', 'licensed_runs', 'INTEGER']];
  for (const [table, column, type] of added) {
    const columns = db.prepare('SELECT name FROM pragma_table_info(?)').all(table).map((c) => c.name);
    if (columns.includes(column)) continue;
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
    // Reads everything again soon, instead of leaving containers out until it is due.
    if (column === 'container_id') db.exec('UPDATE characters SET sync_after = 0; UPDATE corporations SET sync_after = 0');
    if (column === 'average') db.exec('DELETE FROM hub_files');
    if (column === 'hangar') db.exec('UPDATE corporations SET sync_after = 0');
  }
  // These sales were first kept by day, when there were only 90. Years of them are read item by item.
  if (db.prepare("SELECT pk FROM pragma_table_info('hub_sales') WHERE name = 'day'").get().pk === 2) {
    transaction(db, () => {
      db.exec('ALTER TABLE hub_sales RENAME TO hub_sales_by_day');
      db.exec(SCHEMA);
      db.exec('INSERT INTO hub_sales (region_id, type_id, day, volume, average) SELECT region_id, type_id, day, volume, average FROM hub_sales_by_day ORDER BY 1, 2, 3; DROP TABLE hub_sales_by_day');
    });
  }
  moveJitaTables(db);
  // Copies may be used up before the first reading after an update.
  db.exec('INSERT OR IGNORE INTO known_blueprints SELECT item_id, me, runs = -1 FROM blueprints');
  db.exec('CREATE INDEX IF NOT EXISTS assets_hangar ON assets (hangar, owner)');
  return db;
}

/** Runs fn inside a transaction. fn must be synchronous. */
export function transaction(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export const getMeta = (db, key) =>
  db.prepare('SELECT value FROM meta WHERE key = ?').get(key)?.value ?? null;

export const setMeta = (db, key, value) =>
  db.prepare('INSERT INTO meta VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value')
    .run(key, String(value));
