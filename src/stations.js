/**
 * The stations whose prices people can trade by, Jita first. The names are EVE's own. Broker fees follow a character's standings with
 * the owner of the station and the faction that belongs to, and EVE only publishes sales for a whole region.
 */
export const STATIONS = [
  { id: 60003760, systemId: 30000142, name: 'Jita IV - Moon 4 - Caldari Navy Assembly Plant', short: 'Jita 4-4', regionId: 10000002, region: 'The Forge',
    owner: { id: 1000035, name: 'Caldari Navy' }, faction: { id: 500001, name: 'Caldari State' } },
  { id: 60008494, systemId: 30002187, name: 'Amarr VIII (Oris) - Emperor Family Academy', short: 'Amarr', regionId: 10000043, region: 'Domain',
    owner: { id: 1000086, name: 'Emperor Family' }, faction: { id: 500003, name: 'Amarr Empire' } },
  { id: 60011866, systemId: 30002659, name: 'Dodixie IX - Moon 20 - Federation Navy Assembly Plant', short: 'Dodixie', regionId: 10000032, region: 'Sinq Laison',
    owner: { id: 1000120, name: 'Federation Navy' }, faction: { id: 500004, name: 'Gallente Federation' } },
  { id: 60004588, systemId: 30002510, name: 'Rens VI - Moon 8 - Brutor Tribe Treasury', short: 'Rens', regionId: 10000030, region: 'Heimatar',
    owner: { id: 1000049, name: 'Brutor Tribe' }, faction: { id: 500002, name: 'Minmatar Republic' } },
  { id: 60005686, systemId: 30002053, name: 'Hek VIII - Moon 12 - Boundless Creation Factory', short: 'Hek', regionId: 10000042, region: 'Metropolis',
    owner: { id: 1000057, name: 'Boundless Creation' }, faction: { id: 500002, name: 'Minmatar Republic' } },
];

export const JITA = STATIONS[0];
/** Any other place. The app doesn't know who owns it, so standings don't count there. */
export const ELSEWHERE = { owner: {}, faction: {} };
/** The others. Their prices and sales are kept apart from Jita's, which every other page counts with. */
export const HUBS = STATIONS.slice(1);
