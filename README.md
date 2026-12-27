# EVE Production Manager

A web app for you and your corpmates. It reads your EVE Online assets and blueprints, works out what
each item costs to build, and compares that with current Jita 4-4 prices.

- **Build or buy**: every item you own, with its build cost next to its Jita price.
- **What to build**: profit on every blueprint you own, and how many runs your materials already cover.
- **Settings**: each person picks their own price basis, build system, structure, rigs and taxes.
- **Characters**: add alts, connect corporation assets, and choose which corpmates can see them.

## Try it without an EVE login

You need [Node.js](https://nodejs.org) 22.13 or newer.

```
npm install
npm run demo
```

Open http://localhost:3000. The pilot and assets are made up. Prices are live, or made up if EVE can't be reached;
the bar at the top says which.

## Set it up with real characters

**1. Register the app with EVE.** Sign in at https://developers.eveonline.com and create an application.

- Callback URL: `http://localhost:3000/auth/callback`
- Scopes:
  - `esi-assets.read_assets.v1`
  - `esi-characters.read_blueprints.v1`
  - `esi-universe.read_structures.v1`
  - `esi-assets.read_corporation_assets.v1`
  - `esi-corporations.read_blueprints.v1`
  - `esi-characters.read_corporation_roles.v1`

**2. Fill in the settings.** Copy `.env.example` to `.env`. Enter the client ID and secret from step 1, and make an
`APP_SECRET` with the command shown in the file. Keep `.env` private.

**3. Start it.**

```
npm install
npm start
```

The first start downloads EVE's item data and Jita prices, which takes a few minutes. Sign in first yourself: unless
you set `ALLOWED_CORPORATION_IDS`, the first person to sign in decides which corporation can use the app.

**4. Connect corporation assets.** On the Characters page, choose "Connect corporation assets" and sign in with a
character that has the **Director** role. EVE doesn't share these assets with any lesser role. Nobody else sees
them until you tick their name on that page.

## Let corpmates use it

Corpmates need an address they can reach, so run the app on a server with HTTPS in front of it. Set `BASE_URL` to that
address, and set the callback URL in the EVE developer portal to the same address plus `/auth/callback`. With Docker:

```
docker compose up -d --build
```

Everything is stored in `data/`. Back up that folder and `.env` together: the EVE logins in the database can only be
read with the `APP_SECRET` that saved them.

## How costs are worked out

- Materials: `max(runs, ceil(round(runs × base × (1 − ME) × structure and rig bonus, 2)))`, at the Jita price you chose.
  Materials you already own count at that price too.
- Job fee: `EIV × (system cost index × (1 − structure bonus) + facility tax + 4% SCC surcharge)`, where EIV is
  the ME 0 materials at CCP's adjusted prices.
- Tech II and III: datacores, relics, copying and invention fees, averaged over failed attempts.
- Profit: Jita price, minus sales tax and broker fee, minus build cost.

Items nobody is selling in Jita, such as capital ships, use the average price across EVE and are marked with `~`.

What it leaves out:

- The price of faction, storyline and other blueprint copies that have no market price. These show as "+ copy".
- Hauling, decryptors, and the alpha clone surcharge.
- Rigs apply to everything you build, though in game each rig covers certain categories.
- Only orders in Jita 4-4 itself count. Wider-range buy orders placed elsewhere in The Forge don't.

## Development

`npm test` runs the tests. They use a fake EVE server, so they need no internet or login.

| File | What it does |
| --- | --- |
| `src/costs.js` | Build cost rules |
| `src/market.js`, `src/sde.js` | Jita prices, cost indices and EVE's static data |
| `src/sync.js` | Reads assets and blueprints |
| `src/accounts.js`, `src/sso.js` | EVE login, and who can see what |
| `src/server.js`, `public/` | Web API and pages |
