import { SKILLS_SCOPE, STANDINGS_SCOPE } from './sso.js';
import { HUBS, JITA } from './stations.js';

/*
 * What trading at a station costs a character, by EVE's rules:
 *  - sales tax = 7.5%, less 11% of that for each level of Accounting
 *  - broker fee = 3%, less 0.3 for each level of Broker Relations, 0.03 for each point of standing with the faction that the
 *    station's owner belongs to, and 0.02 for each point with the owner itself. Bad standings make it higher.
 * Only the standings themselves count, without what Connections or Diplomacy add. EVE's API gives them that way.
 */
const ACCOUNTING = 16622, BROKER_RELATIONS = 3446;

const round = (n) => Number(n.toFixed(4));

/** Both fees in percent. faction, owner: standings with those of the station */
export const tradingFees = ({ accounting, brokerRelations, faction, owner }) => ({
  salesTax: round(7.5 * (1 - 0.11 * accounting)),
  brokerFee: round(3 - 0.3 * brokerRelations - 0.03 * (faction ?? 0) - 0.02 * (owner ?? 0)),
});

/** Keeps the levels that count now. Without a subscription those can be lower than the trained ones. The rest is for invention. */
export function saveSkills(db, characterId, skills) {
  const level = (id) => skills.find((s) => s.skill_id === id)?.active_skill_level ?? 0;
  db.prepare('UPDATE characters SET accounting = ?, broker_relations = ?, skill_levels = ? WHERE id = ?').run(level(ACCOUNTING), level(BROKER_RELATIONS),
    JSON.stringify(Object.fromEntries(skills.map((s) => [s.skill_id, s.active_skill_level]))), characterId);
}

/** EVE leaves out everyone a character has no standing with, which is the same as 0. */
export function saveStandings(db, characterId, standings) {
  const standing = (type, id) => standings.find((s) => s.from_type === type && s.from_id === id)?.standing ?? 0;
  const hubs = Object.fromEntries(HUBS.flatMap(({ faction, owner }) => [[faction.id, standing('faction', faction.id)], [owner.id, standing('npc_corp', owner.id)]]));
  db.prepare('UPDATE characters SET state_standing = ?, navy_standing = ?, hub_standings = ? WHERE id = ?')
    .run(standing('faction', JITA.faction.id), standing('npc_corp', JITA.owner.id), JSON.stringify(hubs), characterId);
}

/** A character's standings with the owner of a station and its faction, null while they aren't known. */
function standingsAt(row, station) {
  if (station === JITA) return { faction: row.state_standing, owner: row.navy_standing };
  const known = row.hub_standings ? JSON.parse(row.hub_standings) : {};
  return { faction: known[station.faction.id] ?? null, owner: known[station.owner.id] ?? null };
}

/**
 * The fees of a character at a station and what they come from. known is false while its skills aren't, and then there are none.
 * faction and owner are null while its standings aren't known. Those count as 0 then.
 * needsLogin: whether it has to sign in again before the app can read all of this
 */
export function characterFees(row, station = JITA) {
  const scopes = row.refresh_token ? row.scopes.split(' ') : [];
  const needsLogin = ![SKILLS_SCOPE, STANDINGS_SCOPE].every((s) => scopes.includes(s));
  if (row.accounting === null) return { known: false, needsLogin };
  const from = { accounting: row.accounting, brokerRelations: row.broker_relations, ...standingsAt(row, station) };
  return { known: true, needsLogin, ...from, ...tradingFees(from) };
}
