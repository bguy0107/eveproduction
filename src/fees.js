import { SKILLS_SCOPE, STANDINGS_SCOPE } from './sso.js';

/*
 * What trading in Jita 4-4 costs a character, by EVE's rules:
 *  - sales tax = 7.5%, less 11% of that for each level of Accounting
 *  - broker fee = 3%, less 0.3 for each level of Broker Relations, 0.03 for each point of standing with the faction that the
 *    station's owner belongs to, and 0.02 for each point with the owner itself. Bad standings make it higher.
 * Only the standings themselves count, without what Connections or Diplomacy add. EVE's API gives them that way.
 */
const ACCOUNTING = 16622, BROKER_RELATIONS = 3446;
// Jita 4-4 belongs to the Caldari Navy, which is part of the Caldari State.
const CALDARI_STATE = 500001, CALDARI_NAVY = 1000035;

const round = (n) => Number(n.toFixed(4));

/** Both fees in percent */
export const tradingFees = ({ accounting, brokerRelations, state, navy }) => ({
  salesTax: round(7.5 * (1 - 0.11 * accounting)),
  brokerFee: round(3 - 0.3 * brokerRelations - 0.03 * (state ?? 0) - 0.02 * (navy ?? 0)),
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
  db.prepare('UPDATE characters SET state_standing = ?, navy_standing = ? WHERE id = ?')
    .run(standing('faction', CALDARI_STATE), standing('npc_corp', CALDARI_NAVY), characterId);
}

/**
 * The fees of a character and what they come from. known is false while its skills aren't, and then there are none.
 * state and navy are null while its standings aren't. Those count as 0 then.
 * needsLogin: whether it has to sign in again before the app can read all of this
 */
export function characterFees(row) {
  const scopes = row.refresh_token ? row.scopes.split(' ') : [];
  const needsLogin = ![SKILLS_SCOPE, STANDINGS_SCOPE].every((s) => scopes.includes(s));
  if (row.accounting === null) return { known: false, needsLogin };
  const from = { accounting: row.accounting, brokerRelations: row.broker_relations, state: row.state_standing, navy: row.navy_standing };
  return { known: true, needsLogin, ...from, ...tradingFees(from) };
}
