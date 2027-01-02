# EVE Production Manager

A web app for you and your corpmates. It reads your EVE Online assets and blueprints, works out what
each item costs to build, and compares that with current Jita 4-4 prices.

- **Dashboard**: your total net worth, and the assets, open market orders and wallets it is made of, how much each changed over the past day and week,
  and a daily graph over 3 days, a week, a month, 3 months, 6 months or a year. Below them are the 10 items that earned the most from trading, and the 10 that did from building. Switch between corporation totals, personal totals, or both together.
- **Assets**: every item you own and where it is (point at one kept in several places to see them all), how its value moved over a period you pick, and whether it's cheaper
  to build or buy right now. Blueprints are under What To Build.
- **The menu** has four groups. Only the one with the page you are on is open. Press a group's name to open or close it yourself, until you go to another page. While a group is closed, the counts of its pages show next to its name, except those of Market Signals and the Wish List.
- **Production**: a part of the menu with Jobs, What To Build, Build Queue and Build Ledger.
- **Jobs**: the industry jobs of your characters and corporation that are running, paused or ready to deliver. The menu shows
  how many are ready, and tiles at the top count the running ones by activity. A table shows how many job slots each of your characters has free.
- **What To Build**: profit on every item in the game that can be built, how many runs your materials already cover for the
  blueprints you own, and whether it sells enough to be worth building. Pick the trade hub to sell at and the one to buy materials at. Compare prices and sales over 1 day
  to 3 years. Only time frames this server has the data for are listed, so longer ones turn up as its history grows.
- **Build Queue**: the jobs you plan to run. Add a blueprint from What To Build, Recommended Jobs, an item's page, or **Blueprints** on the Assets page, and get every step it
  takes, whether to make or buy each component and reaction, and a shopping list to paste into the game's Multibuy.
- **Build Ledger**: what each finished build cost with the prices you paid and the fee EVE charged, and what it earned once sold. It is an estimate, because EVE doesn't
  say which materials went into which job.
- **Invention**: a part of the menu for pages about invention. **Recommended Jobs** compares building from the Tech II
  blueprints you have with inventing from your Tech I originals, most profitable job first. **Invention Queue** lays out every step of the ones you plan to run.
  **T2 BPC Stock** lists the Tech II blueprint copies you own, with the profit of building with them.
- **Market**: a part of the menu with Margin Finder, Market Signals, Market Orders and Market Research.
- **Margin Finder**: every item with a buy and a sell order at the trade hub you pick (Jita 4-4, Amarr, Dodixie, Rens or Hek) that sells at least once a day, highest margin first, after
  broker fees and sales tax. It starts with margins from 30% to 100%, items that sold 10 or more a day over the last 7 days,
  and a profit of at least 10 million ISK per day. You can change all of these.
- **Market Signals**: every item whose price at the trade hub you pick is within 3% of its lowest or highest of the past year, marked Yearly Low or Yearly High, with how many sold on the latest day and per day. Items that rarely sell are left out. The menu shows how many there are.
- **Market Orders**: the open buy and sell orders of the character you trade with, and whether each is the lowest sell or the
  highest buy order at its station. The page starts on Jita 4-4, and
  you can pick Amarr, Dodixie, Rens, Hek, any other station where you have orders, or all of them. The menu shows how many of that character's are undercut or outbid at any station,
  without those that have a [yellow caution sign](#the-caution-sign) or a [red stop sign](#the-stop-sign).
- **Market Research**: a search bar for every item in the game, whether you own it or not. It shows how many you have, what those are worth, and how the price
  moved over 7, 30 and 90 days, in Jita or at another trade hub you pick. Blueprints open the page of what they make.
- **Buying and shipping**: a part of the menu with Wish List, Ready To Sell, Shipping Calculator and Contracts.
- **Wish List**: things you want to buy. Right-click an item or blueprint on any page to add it, then copy the whole list into the game's Multibuy.
  The menu shows how many are on it.
- **Ready To Sell**: the structures with items in one corporation hangar, which you pick under Settings. Open one for what is in it,
  how much room that takes and what it is worth in Jita. The menu shows how many structures have something waiting.
- **Shipping Calculator**: paste items, fill in a pickup and a drop-off system, and get every field of a courier contract to
  [PushX](https://www.pushx.net): volume, collateral (what the items sell for in Jita, from [Janice](https://janice.e-351.com)), reward and
  days, for their normal and rush service. **It only works with a Janice API key**, which you get on [Janice's Discord](https://discord.gg/7McHR3r).
  See [how to add it](#turn-on-the-shipping-calculator).
- **Contracts**: item exchanges, couriers and auctions your characters and corporation issued, accepted or were offered, in every
  status. Open one for its items, what they are worth in Jita, its bids and all its dates.
  The menu shows how many are open.
- **Planetary Industry**: how many planets of each of your characters need attention, because an extractor stopped, and when the next one stops. Open a character to see its colonies and how
  long each extractor keeps running. The menu shows how long until the first extractor stops, such as 2d or 5h. Once one has
  stopped, it shows in yellow how many characters have a planet that needs attention.
- **Bookmarks**: items you want to find again, with their Jita prices. Press **Bookmark** on an item's page, or right-click an item or blueprint on any page. See [Bookmarks](#bookmarks).
- **Settings**: each person picks their own price basis, default stations to sell at and buy materials at, [industry setups](#industry-setups) with stations, structures, rigs and taxes, and the hangar to sell from.
  Sales tax and broker fee come from the skills and standings of the character they trade with, unless they fill those in.
- **Characters**: add alts, connect corporation assets, and choose which corpmates can see them.

While assets or prices load, a warning at the top says the app may be slow and about how long it will take. While older
market history loads, it says longer time frames may be missing, and while past prices or sales at the trade hubs load, that those may be. Loads that take under 10 seconds don't show one.

**Something blank, old or missing?** That is often a limit of the data EVE gives out, and expected on a new server. See
[Data limitations](#data-limitations) first, and [Where the data comes from](#where-the-data-comes-from) for what loads when.

It runs in Docker. You need Docker with the Compose plugin, version 2.24 or newer, and a server with [2 GB of memory or more](#server-specifications).

## Where the data comes from

| Data | Source | How often | First load |
| --- | --- | --- | --- |
| Assets, jobs, contracts, market orders, wallets and colonies | EVE, for each signed-in character and corporation | Every few minutes to an hour | At sign-in |
| Prices at Jita and the other trade hubs | EVE | Every 30 minutes (`MARKET_REFRESH_MINUTES`) | Minutes |
| Sales and average prices in The Forge | EVE for the last year, [EVE Ref](https://everef.net) for up to 3 years | Once a day | [About 2 hours, 600 MB](#the-first-load-takes-a-while) |
| Sales in the regions of the other trade hubs | EVE Ref for up to 3 years | Once a day | About 40 minutes, 600 MB |
| [Best prices of past days at all five trade hubs](#prices-and-sales-at-the-trade-hubs) | EVE Ref | Once a day | 93 days, 10 minutes or more, 1.6 GB. The rest of the year comes with the sales below |
| [Units sold at Jita IV-4, Amarr, Dodixie, Rens and Hek (estimate)](#prices-and-sales-at-the-trade-hubs) | Worked out from the orders there, read from EVE. EVE Ref for hours the app missed | Every 30 minutes | [A year, 10 hours to 2 days, 340 GB](#how-missed-hours-are-filled-in) |
| Blueprint copies for sale in contracts | EVE Ref | Every hour, about 6 MB | A minute or so |
| Items, blueprints and systems | EVE's static data | Checked once a day | Minutes |

The large loads run in the background, one at a time, newest days first. The pages work meanwhile, and a restart goes on where a load stopped.

See [Server specifications](#server-specifications) for what the server needs for this.

## Server specifications

For one corporation, on a VPS or a local VM:

| | Minimum | Recommended |
| --- | --- | --- |
| Processor | 1 core | 2 cores |
| Memory | 2 GB | 4 GB |
| Free disk space | 15 GB | 30 GB, on an SSD |
| Data, first month | 400 GB | 400 GB or more |
| Data, every month after | 50 GB | 50 GB or more |
| Connection | 20 Mbit/s | 100 Mbit/s |
| Uptime | Can be off for a while, and [catches up](#why-the-server-has-to-keep-running) | Always on |

It needs Linux with Docker and the Compose plugin, version 2.24 or newer. The sizes leave room for the system, Docker and Caddy.

**What they are based on.** Measured on a 2.3 GHz server processor, without anyone signed in:

| | Normal use | While the [year of trade hub sales](#how-missed-hours-are-filled-in) loads |
| --- | --- | --- |
| Memory | 300 to 430 MB, up to about 600 MB just after a start | Up to about 1 GB |
| Processor | About 10 seconds of work at each price refresh, otherwise almost idle | One to two cores busy, about 3 minutes for each day of sales. [Up to four cores](#how-missed-hours-are-filled-in) while nobody uses the app |
| Download | About 24 MB at each price refresh, for all five trade hubs, and 6 MB an hour for contracts | About 930 MB for each day of sales, for all five at once |

**Estimates, not measured:**

- **Data:** the downloads above add up to about 40 GB a month. The first loads add about 340 GB, once. Watching four more trade hubs adds nothing a month,
  because the app already reads their orders for the prices.
- **Disk:** the database is about 2.5 GB once the first loads are done, and levels off at [about 7.5 GB](#how-long-data-is-kept). The rest is for Docker's images,
  copies made while updating, and [backups](#update-and-back-up), which are each as large as the database.
- **Time:** the year of trade hub sales takes about 17 hours at the speed above, 15 with 2 cores and 9 to 10 with 4 cores while nobody uses the app, and about 38 hours on a 20 Mbit/s connection. Other loads on a new server
  come on top. A slower or shared processor needs longer, and with a single core
  the pages can be slow until it is done.
- **More people:** each character and corporation adds a little memory and data. The recommended size should do for a corporation of a few dozen people.

**On a smaller server,** change these in `.env`:

- `JITA_FILL_DAYS=30` brings the first load down from 340 to about 28 GB. It needs as much memory as a year, but only for 1 to 2 hours.
- `JITA_FILL_DAYS=0` turns off all filling in, which is what needs the most memory and data: the past year isn't loaded, and hours the app misses
  later stay missing too. Set it before the first start, or before you update from a version without "All Hub History" at the top. The app may then
  fit on a server with 1 GB, but that is tight and wasn't tried.
- `JITA_HISTORY_DAYS=730` keeps two years of prices and estimated sales at the trade hubs, for a database of about 4.5 GB.
- `MARKET_REFRESH_MINUTES=60` halves the data for prices. They are then up to an hour old, and the estimates of sales at the trade hubs are less exact.

The settings with `JITA` in their name are for all five trade hubs. They are from when the app only watched Jita.

## How long data is kept

Once a day, the app deletes downloaded market data older than its limit:

| Data | Kept for | Size at the limit |
| --- | --- | --- |
| Sales and prices in The Forge | 5 years. `HISTORY_DAYS` above 1825 keeps more | About 1.2 GB |
| Daily prices at Jita IV-4, Amarr, Dodixie, Rens and Hek | 5 years, or `JITA_HISTORY_DAYS` | About 4 GB, of which Jita 1.2 GB |
| Estimated sales at those five | 5 years, or `JITA_HISTORY_DAYS` | About 1.1 GB, of which Jita 0.5 GB |
| Sales and prices in the regions of the other trade hubs | 5 years. `HISTORY_DAYS` above 1825 keeps more | About 1.2 GB |
| **Your own data**: wallets, market orders, jobs, contracts, builds and net worth | Not affected by this limit | Depends on how much you do |

The database is about 2.5 GB when the first loads are done, about 4 GB after a year and 5.5 GB after two, and levels off at **about 7.5 GB**. These are calculated by filling a database with
one real day of data over and over, so yours can differ. SQLite uses deleted space again, so the file stops growing but doesn't get
smaller.

Deleted sales estimates can only be loaded again as far back as `JITA_FILL_DAYS`, which is a year unless you change it.

## Data limitations

These are not errors. The app shows "–" when it doesn't know something, instead of a guess or a zero.

**On a new server, some figures need time:**

| What you see | Why | When it fills in |
| --- | --- | --- |
| **"Sold per day (estimate)" for Jita IV-4 or another trade hub shows "Expected" and a date** | EVE doesn't publish what sells at one station. The app works it out from how the orders change, and first has to load the past days. | The [newest days](#how-missed-hours-are-filled-in) within the first hours, the whole past year in 10 hours to 2 days. "All Hub History" at the top counts the days. |
| That estimate says "From 3 days" next to a longer period | Only that many days were loaded or watched so far. | With the rest of the past year. After that, one day is added every day. |
| "All Hub History" at the top shows fewer than 365 of 365 days | Days of the past year still have hours without the orders of all five trade hubs, and are [being filled in](#how-missed-hours-are-filled-in). | 10 hours to 2 days on a new server, minutes after a short outage. Point at it for the days left. |
| [Market Signals](#market-signals) is empty | It needs a year of sales in the region of the station you picked (The Forge for Jita) to know an item's yearly low and high. | Within about the first hour, when [older history](#the-first-load-takes-a-while) has loaded that far. It doesn't wait for the estimates. |
| An estimate isn't split into sell orders and buy orders | It covers days from before the app told them apart. | When those days are [loaded again](#how-missed-hours-are-filled-in), newest first. |
| 2 and 3 year time frames are missing, or some value changes show "–" | Older history is still loading. | [About 2 hours](#the-first-load-takes-a-while) after the first start |
| The Dashboard has no daily or weekly change for assets and market orders, and a short graph | EVE doesn't tell what those were worth earlier. | A day and a week after the first reading |
| A contract says "Contents still loading" | EVE limits how many can be read at a time. | By itself, [oldest contracts last](#contracts) |

Every server does its own watching, so a test server and a live one have slightly different estimates. A new one
loads the [past year](#how-missed-hours-are-filled-in) by itself. Older days only come along with [the database](#update-and-back-up).

**Always, because of what EVE offers:**

- **Sales at a trade hub's own station are an estimate**, shown as a low and a high figure. The app can't tell an order that sold out from one that was cancelled. A day the app
  has less than 20 hours of shows "–" until it is [filled in](#how-missed-hours-are-filled-in), and for good if EVE Ref missed those hours too.
- **All other sales figures are for a whole region**, such as The Forge for Jita. EVE has none per station. Of the other four regions, the app keeps the average price and the units sold, not the lowest and highest price.
- **Sales figures are never from today.** EVE publishes a day's sales at about 11:05 EVE time the next day. For the other trade hubs, and for some items
  in The Forge, they are 2 to 3 days old. The estimates for those hubs' stations end on the same day as their region.
- **Changes in the game take a while to show.** New purchases and moved assets take about an hour. Industry jobs and your own market orders take
  about 20 minutes, contracts about 15. Prices are read every 30 minutes unless you changed that.
- **Planetary colonies are as old as your last visit.** EVE only updates one when you open it in the game, so the app can't see that factories ran out of materials or that storage is full.
  When an extractor stops is always right.
- **Items that rarely sell** can show "–" for a price or value change, however long the app runs. There were too few sales to compare.
- **Items nobody sells in Jita** show the average price across EVE, marked with "~".
- **Player structures** only show their market to characters who can use it. Otherwise your order there says "Can't compare".

If a figure is still blank after the time given here, check that the app kept running and look for errors with `docker compose logs app`.

## Try it without an EVE login

```
docker build -t eveproduction .
docker run --rm -p 3000:3000 eveproduction node src/index.js --demo
```

Open port 3000 on that machine. The pilot and assets are made up. Prices are live, or made up if EVE can't be
reached; the bar at the top says which. Nothing is kept after you stop it.

## Run it on a local VM

**1. Pick the address.** This is what you type in the browser, such as `http://192.168.1.50:3000`.

**2. Register the app with EVE.** Sign in at https://developers.eveonline.com and create an application.

- Callback URL: the address from step 1 plus `/auth/callback`
- Scopes:
  - `esi-assets.read_assets.v1`
  - `esi-characters.read_blueprints.v1`
  - `esi-universe.read_structures.v1`
  - `esi-industry.read_character_jobs.v1`
  - `esi-contracts.read_character_contracts.v1`
  - `esi-markets.read_character_orders.v1`
  - `esi-markets.structure_markets.v1`
  - `esi-ui.open_window.v1`
  - `esi-skills.read_skills.v1`
  - `esi-characters.read_standings.v1`
  - `esi-wallet.read_character_wallet.v1`
  - `esi-planets.manage_planets.v1`
  - `esi-assets.read_corporation_assets.v1`
  - `esi-corporations.read_blueprints.v1`
  - `esi-characters.read_corporation_roles.v1`
  - `esi-industry.read_corporation_jobs.v1`
  - `esi-contracts.read_corporation_contracts.v1`
  - `esi-markets.read_corporation_orders.v1`
  - `esi-wallet.read_corporation_wallets.v1`
  - `esi-corporations.read_divisions.v1`

**3. Fill in the settings.** Run `cp .env.example .env`, then set `BASE_URL` to the address from step 1, the client ID
and secret from step 2, and an `APP_SECRET` made with `openssl rand -hex 32`. Keep `.env` private.

Set `ESI_CONTACT` too, to your email address or an EVE character name, such as `ESI_CONTACT=you@example.com`. The app
runs without it, but CCP asks for it: if the app ever causes trouble, they can write to you instead of only blocking it.
It is sent to EVE and EVE Ref with every data request, and people who use the app don't see it. If the app is already
running, `docker compose up -d` applies the change.

For the Shipping Calculator, set `JANICE_API_KEY` as well. That page doesn't work without a key from
[Janice's Discord](https://discord.gg/7McHR3r), and everything else does. You can [add it later](#turn-on-the-shipping-calculator).

**4. Start it.**

```
docker compose up -d --build
docker compose logs -f app
```

The first start downloads EVE's item data and Jita prices, which takes a few minutes. Older market history then loads in
the background for [about 2 hours](#the-first-load-takes-a-while), and 2 and 3 year figures are missing until then. Sign in first yourself: unless you set
`ALLOWED_CORPORATION_IDS`, the first person to sign in decides which corporation can use the app.

Keep the app running from then on. The estimates of what sells at the trade hubs [need that](#why-the-server-has-to-keep-running). The app also loads
their past year, which is [about 340 GB of download over 10 hours to 2 days](#how-missed-hours-are-filled-in). If your connection or
server has a data limit, set `JITA_FILL_DAYS` in `.env` before the first start.

**5. Connect corporation assets.** On the Characters page, choose "Connect corporation assets, jobs, contracts, orders and wallets" and sign in with a
character that is the CEO or has the **Director** role. EVE doesn't share these assets with any lesser role. Nobody else sees
the assets, jobs, contracts, orders or wallet balances until you tick their name on that page.

If EVE refuses a callback URL with a local address, use `http://localhost:3000` in both places, and open a tunnel from
your own computer with `ssh -L 3000:localhost:3000 you@your-vm`.

## Turn on the Shipping Calculator

The Shipping Calculator needs an API key for [Janice](https://janice.e-351.com), which works out the volume and the collateral.
Without one, the page only says that the key is missing.

1. Join [Janice's Discord](https://discord.gg/7McHR3r) and file a ticket to ask for an API key.
2. Put it in `.env` as `JANICE_API_KEY=your-key`.
3. Run `docker compose up -d` to apply it.

Everyone who uses the app shares that key, and the app never shows it. If the page says Janice refused the request, check the key
first. PushX needs no key.

The items people paste are sent to Janice, and the two systems, the volume and the collateral to PushX.

## Deploy it on a VPS

1. Pick a server with [2 cores and 4 GB of memory](#server-specifications), point a domain name at it, and open ports 80 and 443.
2. In the EVE developer portal, set the callback URL to `https://your-domain/auth/callback`.
3. Copy the project and `.env` to the server, and set `BASE_URL=https://your-domain`. Set `ALLOWED_CORPORATION_IDS` too,
   so a stranger can't be the first to sign in. Check that `ESI_CONTACT` is filled in.
4. Start it with HTTPS:

```
docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d --build
```

Caddy gets the certificate and renews it. The app itself is only reachable through Caddy.

Leave it running: the estimates of what sells at the trade hubs [need the app to be on](#why-the-server-has-to-keep-running).

To avoid typing both files each time, add `COMPOSE_FILE=docker-compose.yml:docker-compose.prod.yml` to the server's `.env`.

## Update and back up

**From a version without the Dashboard, Jobs, Contracts, Market Orders or Planetary Industry page, or without the Open market in game button, fees by character or names of corporation hangars:** add the scopes that part needs to your application at
https://developers.eveonline.com *before* you update:

- Dashboard: `esi-wallet.read_character_wallet.v1` and `esi-wallet.read_corporation_wallets.v1`
- Jobs: `esi-industry.read_character_jobs.v1` and `esi-industry.read_corporation_jobs.v1`
- Contracts: `esi-contracts.read_character_contracts.v1` and `esi-contracts.read_corporation_contracts.v1`
- Market Orders: `esi-markets.read_character_orders.v1`, `esi-markets.read_corporation_orders.v1` and `esi-markets.structure_markets.v1`
- Planetary Industry: `esi-planets.manage_planets.v1`
- Open market in game: `esi-ui.open_window.v1`
- How many market orders a character can have: `esi-skills.read_skills.v1`
- Fees by character: `esi-skills.read_skills.v1` and `esi-characters.read_standings.v1`
- Names of corporation hangars: `esi-corporations.read_divisions.v1`. Only connecting a corporation asks for this one, so only a director has to sign in again.

The app asks for them at every sign-in, and EVE refuses a sign-in that asks for scopes the application doesn't have. After
the update, each character has to sign in once more, just once for all of them. The new pages say which, and so does the button. Until then everything else keeps working.

Update with `git pull`, then the same `docker compose` command with `up -d --build`. Your data is in a Docker volume
and stays. New settings have defaults, so your `.env` keeps working. Tabs that were open during the update ask to be
reloaded within about a minute.

An update can add to the market history it keeps, and then loads the older files again. See [how long that takes](#the-first-load-takes-a-while).

**From a version without "All Hub History" at the top:** the app then loads a year of sales and prices at all five trade hubs once, [about 340 GB over 10 hours to 2
days](#how-missed-hours-are-filled-in). That takes up to about 1 GB of memory. To load less, set `JITA_FILL_DAYS` in `.env` before you update.
Jita days loaded by an earlier version stay visible, but don't count until they are loaded again: they have no other hubs, and count more cancelled orders.

To back up, stop the app so the database is complete, copy it out, and start it again:

```
docker compose stop app
docker compose cp app:/app/data ./backup
docker compose start app
```

Keep `.env` with the backup: the EVE logins in the database can only be read with the `APP_SECRET` that saved them.

## How costs are worked out

- Materials: `max(runs, ceil(round(runs × base × (1 − ME) × structure and rig bonus, 2)))`, at the Jita price you chose.
  With your own buy orders, the broker fee is added. Materials you already own count at that price too.
- Sell orders count for the full amount: the cheapest ones first, until there are enough for the whole job, so "Each" is an average. See [Prices for the full amount](#prices-for-the-full-amount).
- Job fee: `EIV × (system cost index × (1 − structure bonus) + facility tax + 4% SCC surcharge)`, where EIV is
  the ME 0 materials at CCP's adjusted prices.
- Tech II and III: datacores, relics, copying and invention fees, averaged over failed attempts.
  The chance is `base × (1 + 2.5% × encryption skill + 3.33% × each science skill) × decryptor`, with the active skill levels of the character under
  [**Trading as**](#trading-fees). Until its skills are known, or with "Use this character's invention skills" turned off in Settings, it uses the level there.
  An item's page lists the skills to invent its blueprint, with the level needed and the level that character has.
- Blueprints: an item only counts as cheaper to build if you own its blueprint, or can buy or invent it.
  The app checks once a week that originals are really for sale. For blueprints that only come as copies, such as faction
  ones, the cost includes the cheapest copy in public contracts, per run. When there is none it says "Needs a blueprint", with the most
  a copy may cost for building to pay off. Items such as the Praxis, whose recipe in EVE's data is only a stand-in,
  count as unbuildable unless you own a blueprint.
- Blueprints you don't own: the ME from Settings (10 unless you change it) when the original is for sale, 2 when it is
  invented, and that of the cheapest contract for blueprints that only come as copies, or 0 when there is none.
- Profit: Jita price, minus sales tax and broker fee, minus build cost. The price of a blueprint original isn't included.
  Items that need a copy nobody sells show no profit, only what that copy may cost at most.

What To Build lists every item the market trades that has a real recipe and sells at least 1 a day in the region you sell in over the
period you pick, whether or not you own the blueprint. Items whose sales history hasn't loaded yet stay in the list. When the cheapest sell order where you sell asks more
than 3 times the item's usual price that month, its profit counts with the usual price. So do Recommended Jobs, T2 BPC Stock, the Build Queue and the Invention Queue. On pages about what you own, such as Assets, that takes more than 10 times. The usual price is the middle one of
the region's daily averages over the last month, so an item traded on fewer than 5 days has none and counts at the asking price.
**Sold per day at station** is about how many units sell per day at the station itself, over that period but never more than the last 30 days. It counts the sales from sell orders, or those to
buy orders if Settings says you sell that way. It is an [estimate](#data-limitations).
**Profit per day** is the profit each times what sells at the station: the most there is to make in a day, if every sale were yours.
**The filter for how many sell a day** goes by the same sales at the station, in the middle of the estimate, so items below 1 a day there aren't listed either. While the app has no
estimate for the station, the filter does nothing and profit per day shows "–".
**Add to queue** puts an item in the [Build Queue](#build-queue), and once it is there the row says so.

**Blueprint** picks between the blueprints you own and those you'd have to buy, invent or find as a copy. Where NPCs sell an original you don't have, or the Tech I original to
invent it from, the row shows its NPC price and how many units pay for it. The profit doesn't count that price, and other players often ask more.

**Sell at** and **Materials from** pick two of the trade hubs. They start on the default stations from Settings, which are Jita 4-4 for both until you change them. Materials follow the station you sell at until you pick another
one for them. The price, broker fee, sales and price change of the finished item are those where you sell, and materials, datacores included, count at the
prices where you buy them. A material nobody trades there counts at Jita prices, and so does what is missing when there is too little for sale. The build cost says how many materials that goes for. Moving
things between stations isn't included. Outside The Forge, longer time frames turn up as the older sales of those regions load. An item's page
and the Build Queue have the same two lists. The browser remembers what you pick for all three, so an item you open or queue from this list costs and sells for the same there.
**Use my defaults** goes back to the stations from Settings, and so does changing those.

Items nobody is selling in Jita, such as capital ships, use the average price across EVE and are marked with `~`.

### Prices for the full amount

A few units at a low price don't make a large job cheap. When you buy materials from sell orders, the app goes through those at the station from the cheapest up, until there are enough.
With your own buy orders it uses one price, because you wait until they are filled.

| Page | The amount that counts |
| --- | --- |
| What To Build, Recommended Jobs, Assets, an item's page, Margin Finder, Dashboard | One job of the size in Settings, or less if a blueprint allows fewer runs. Invention counts the attempts that takes on average |
| Build Queue | Everything that job takes. Parts are made instead when that is cheaper for the amount it needs |
| Invention Queue | All attempts of the job, and the materials to build with everything that comes out |
| T2 BPC Stock | The materials for all copies in the row together |
| Wish List | The number you want to buy |

- **The shopping list** of a queue adds up all jobs first, so it can cost more than the jobs do one by one.
- **Too few for sale:** at another trade hub, the rest comes from Jita. What Jita doesn't have either counts at the highest price reached, and the page says so.
- **Stray orders** for more than 10 times the average price across EVE are left out, unless there is nothing cheaper.
- **What you sell** still counts at one price, also when you sell straight to buy orders.
- After an update from a version without this, the best price counts until the next price refresh.

## Trading fees

Profits and margins count with the fees the character picked under **Trading as** pays in Jita 4-4, or at the station you pick on the Margin Finder, What To Build, the Build Queue and an item's page. With one character there is nothing to pick.
**Trading as** starts on the **Default trade character** from Settings. The browser remembers it when you pick another one, until you change that default.

- Sales tax: `7.5% × (1 − 11% × Accounting)`
- Broker fee: `3% − 0.3% × Broker Relations − 0.03% × standing with the Caldari State − 0.02% × standing with the Caldari Navy`. At the other trade hubs, the standings that count are
  those with the Amarr Empire and the Emperor Family (Amarr), the Gallente Federation and the Federation Navy (Dodixie), and the Minmatar Republic with
  the Brutor Tribe (Rens) or Boundless Creation (Hek)

Standings count without what Connections or Diplomacy add, and bad ones raise the fee. Skills count at the level that is active, which can be lower without a
subscription. Both are read once an hour. Until a character has signed in again for standings, they count as 0, and until its skills are known, the fees in
Settings count. To always use those, turn off "Use this character's skills and standings" there.

On all other pages the fees are for Jita, also for sales on the Dashboard that happened elsewhere. Changing the price of an order costs a fee too, which isn't counted.

## Margin Finder

The margin is what is left when you buy with a buy order at the highest buy price at the station you pick, and sell there with a sell order at the lowest sell price:
`sell × (1 − sales tax − broker fee) − buy × (1 + broker fee)`, as a share of what buying costs, broker fee included. The fees are [those of the character you trade with](#trading-fees). An item's page shows the margin at the station it says to sell at under the item's name.

- **Station** starts on Jita 4-4. The others are Amarr VIII (Oris) - Emperor Family Academy, Dodixie IX - Moon 20 - Federation Navy Assembly Plant,
  Rens VI - Moon 8 - Brutor Tribe Treasury and Hek VIII - Moon 12 - Boundless Creation Factory. Buying at one and selling at another isn't covered. Their prices are read right after Jita's.
  The choice here is separate from the one that [What To Build, the Build Queue and item pages](#how-costs-are-worked-out) share. All other pages use Jita prices.
- **The filters** for profit per day and for how many sell a day go by what sells from sell orders at the station you picked, in the middle of the estimate, the same as the columns. While the app has no estimate for
  that station, both do nothing. Items with less than 1 unit a day sold to buy orders there, by the low figure of the estimate, are never listed once the app has one, because a buy order would hardly fill. Items that sell below 1 a day in the station's whole region (The Forge, Domain, Sinq Laison, Heimatar or Metropolis), and items whose sales history hasn't loaded yet, are never listed.
- **Sold to buy orders** and **Sold from sell orders** are about how many units a day go to buy orders and are bought from sell orders at the station itself, over the period you pick but never more than the last 30 days. Point at one for
  how many days it is based on. It is the same [estimate](#data-limitations) as on Market Orders, because EVE doesn't publish sales per station.
- **Very high margins** usually come from a 0.01 ISK buy order or a lone overpriced sell order. The maximum margin hides them.
- **Unit price** is the highest buy order at the station, or [one from nearby that reaches it](#buy-orders-from-nearby). Price and profit per day are the unit price and the profit each, times what sells from sell orders at the station you picked, in the
  middle of the estimate. They show "–" while the app has no estimate for that station. They count every sale there, so they are the most there is to make, not
  what one trader can expect.
- **Items you already trade** are left out: those that the character you trade with has an open buy or sell order for, at any station, also when the order is for your corporation. Orders of your other characters
  don't hide anything. An item comes back once the last of those orders is filled, cancelled or expired. EVE updates the list of your orders every 20 minutes, so hiding an item can take that long after you place an order.
- **The wrench** next to Open means that building the item costs less than its highest buy order at the station, with materials at Jita prices. Point at it for the numbers and **Add to build queue**, which takes your best blueprint for the item that isn't queued yet. Without one, getting the blueprint becomes the first step. It uses the
  [build cost](#how-costs-are-worked-out) with your settings, so the price of a blueprint original you don't own isn't included. Items that need a copy nobody sells never show it.
- **Open** opens the item's market window in the game. Until you close it, a popup in the middle of the page shows these figures for the station you picked. **Sold from sell orders** and **Sold to buy orders** are
  [estimates](#data-limitations) for one whole day, whatever period you pick: the latest day the app has for that station, with its date next to it. **Avg buy order quantity** and **Avg sell order quantity** are the average number of units left in the ten best-priced orders, without the
  three largest, read from EVE at that moment. With fewer than six orders, only the largest is left out, and with one or two, none. Left out are buy orders below half of the best price, sell orders above twice the best
  price, and orders that only take a larger minimum amount: some ask for millions of units at 0.01 ISK. Buy orders [from nearby that reach the station](#buy-orders-from-nearby) count too.
- **Time to buy and sell** in that popup is about how long it takes to buy a full day's sales with a buy order and then sell them with a sell order. A day's sales are the units sold to buy orders and from sell orders together, the same averages as in the list. Buying goes by the
  first of those and selling by the second: with 40 and 60 a day, buying 100 takes 2.5 days and selling them 1.7. **You have the best price** is the fastest it can go, when every sale is yours until you are done. **You match the best price** first waits for the units
  that are at that price now, because EVE fills older orders first. Nobody knows when others will beat your price, so neither counts that, and a trade usually takes longer.
- **Blueprints** aren't listed, because the app keeps no sales history for them.
- **Sales outside The Forge** are 2 to 3 days older, because they only come from EVE Ref. They go back as far as `HISTORY_DAYS`, three years unless you change it. The first load takes about 40 minutes, newest
  days first. That is an estimate: 90 days took about 3 minutes in a test.
- With `HISTORY_DAYS=0`, only items people here own or could build have a sales history in Jita, so only those are listed, and the other stations list nothing.

## Market Signals

Lists every item on the market whose price at the station you pick is within 3% of its lowest or highest of the past year right now, with the status **Yearly Low** or **Yearly High**. The count in the menu covers
both, whatever you filter on the page.

- **Station** starts on your default station to sell at, from Settings, and the count in the menu is always for that one. You can pick Jita 4-4, Amarr, Dodixie, Rens or Hek. The prices are that station's, and the sales,
  yearly lows and yearly highs those of the region around it (The Forge, Domain, Sinq Laison, Heimatar or Metropolis).
- **Jita price**, or the name of another station, is its lowest sell order when the app last read the prices there. The time below it, in EVE time, says when. With a refresh every 30 minutes and lists from EVE that can be
  5 minutes old, it can be about 35 minutes behind the game, and a cheap order that sold since still counts.
- **Open** opens the item's market window in the game and reads its lowest sell price from EVE at that moment. When that differs from the list, it shows both.
- **Yearly low** and **yearly high** are the least and most an item sold for across the region over the past 365 days, each the middle one of three daily averages in a row, so one item sold to a 0.01 ISK
  buy order is not a low. Days with odd prices are left out first: more than twice or less than half of what the item usually sold for around then, which is the middle price of the nine days with sales that start or
  end with that day. A drop or rise that lasts more than half of those nine days is real and counts. A newer one counts too, once the last three days with sales are all like that and today's price at the station is close to them. EVE only publishes sales for whole regions. **Sold for** is the same for the last three days with sales.
- **Yearly Low** means that the price is at most 3% above the yearly low. It can also be below it, when the price just fell further.
- **Yearly High** means that the price is within 3% of the yearly high, and that the item lately sold for no more than 10% less than that high. Sell orders often ask more than people pay, so an asking price alone doesn't make a high.
- **Sold latest day** is the last day it sold that the app knows of, usually one to three days ago, with its date. **Sold per day** is the average over 30 days.
- **Left out** are items that sold less than 1 a day over the last 30 days or on fewer than half of those days, items that didn't sell in the last 7 days, items that weren't on the market
  a year ago, and blueprints, because the app keeps no sales history for them.
- **Steady prices** are left out: an item within 10% of both its low and its high gives no signal. So is an item nobody sells at the station right now.
- The list changes with every refresh of the prices. The lows and highs are worked out again when a new day of prices comes in, and at least once an hour. It stays empty until the past year of [The Forge's sales](#the-first-load-takes-a-while) has loaded, about the first hour on
  a new server. Another station needs the past year of its own region, and the page says how many days there are until then. The [estimates for the stations](#prices-and-sales-at-the-trade-hubs) aren't used here, so "All Hub History" at the top doesn't matter for this page. With `HISTORY_DAYS` under a year, only
  items people here own or could build are listed.

## Market Research

- **You own** counts everything you can see, yours and your corporation's. **Worth** is that times the sell price at the station you pick. As on the Assets page, it uses
  the usual price when the lowest sell order is far above it, and leaves out blueprints.
- **Price changes in Jita** compare the lowest sell price in Jita 4-4 now with then, the same as next to the name on an item's page.
- **Price changes at the other trade hubs** are for the average sale price across the region, not the station's own prices. Each end is the middle one of the three
  traded days closest to it, so an item that rarely sells there shows "–". The newest day on record is about two days old.

## Recommended Jobs

Under Invention in the menu. Each row is one job, for the characters and corporations you pick:

- **Build**: a Tech II blueprint you have, one row for each ME. A copy counts as free, because what it took to invent is spent either way. What To Build
  counts what inventing a new one costs, unless you turned that off in Settings, so it shows a lower profit for the same item.
- **Invent**: a Tech II blueprint you could invent from a Tech I original you have. The [cost](#how-costs-are-worked-out) includes datacores, copying and
  invention fees, averaged over failed attempts, with [your character's skills](#how-costs-are-worked-out) and the best decryptor. **Skill missing** means that this character can't start the job. It always counts, whatever Settings says about invention.
  Tick **Include originals I'd have to buy** to add what you could invent from Tech I originals that NPCs sell and you don't have. **Original** then shows its NPC price, and how
  many of these jobs it takes to earn that back. That price isn't in the profit or the cost. An original that any of your characters or corporations has isn't one to buy, no matter whose blueprints the page shows.
  Tech I blueprints you only have copies of count as ones you don't have, and Tech III isn't listed, because it is invented from relics.
- **Blueprints present**: each invention says in green whether you have every blueprint it needs, or how many are missing. That is the Tech I blueprint and, with **Build components when it's cheaper** on in
  Settings, those of the parts that are cheaper to build than to buy, all the way down. Point at it for their names. Blueprints of any of your characters or corporations count, wherever they are, and so do copies, however few runs they have left.
- **Decryptor** is the one that makes each item cheapest, counting its Jita price, chance, runs and ME, or none if that is cheaper. Point at it to compare all eight.
  One with more runs can earn more per job at a higher cost each. Only this page counts decryptors: everywhere else, invention is worked out without one.
- **Profit per job** is the profit on everything one copy makes: the copy with the most runs you have, or a newly invented one. For a Tech II original it uses the job size from Settings.
- **Sold per day** covers The Forge. Items below 1 a day are left out unless you pick **Any sales**.
- **Add to invention queue** is on every row and puts inventing that item in the [Invention Queue](#invention-queue). **Build** rows also have **Add to build queue**, for the [Build Queue](#build-queue).

## Invention Queue

Under Invention in the menu, for the blueprints you plan to invent. It works like the [Build Queue](#build-queue), and everyone has one of their own.

- **Adding a job:** press **Add to invention queue** on Recommended Jobs, **Invent** next to a blueprint on the Assets page under **Blueprints**, or **Add to invention queue** on
  the page of a Tech II or III item. A job from a copy starts with as many attempts as that copy has runs, and others with what one success takes on average without skills.
- **Steps:** getting the Tech I blueprint if you have none, buying datacores, decryptors and relics, copying, moving the copies, and inventing. The last one has a Final Materials Check, which counts the copies in runs. What is missing but **available in other locations** opens the same popup as in the Build Queue. Ticking the step to copy or to invent shows when that job is done, also like there.
- **Invent at** and **Copy at** start with the two stations under Invention and copying in the job's [industry setup](#industry-setups), and each job can change them. Without one there, inventing starts where you build, or at your only station in the setup's system for invention if it has one, and copying is
  done where you invent. Only datacores at Invent at count as yours, and only copies at one of the two places, along with those your running jobs there will make. Each place's system sets the cost index for its fees.
- **The Tech I original** has a note next to each job's name: green when it is where the job copies, and a caution when you don't have it or it is at another station, with where. Copies at the job's two places are listed next to it in green, with their runs. Tech III has neither, because it is invented from relics.
- **Decryptor:** starts on the one that makes each item cheapest, or none. **Compare decryptors** lists them all.
- **What comes out** is an average: attempts times the chance, with [your character's skills](#how-costs-are-worked-out). The profit is for building with all of it.
- **Sharing with the Build Queue:** the two never count the same item twice. First come builds and then inventions whose step to buy is ticked, or that have **Use Items Already In Hangar** off, then the other inventions, then the other builds.
  A copy that is queued to build with isn't used to invent from. A build job without its Tech II blueprint still plans inventing it by itself, so the Invention Queue warns when both plan the same blueprint.
- **Left out:** the data sheets that copying a handful of old blueprints takes, and what skills, structures and rigs take off the times.

## T2 BPC Stock

Under Invention in the menu. It lists the Tech II blueprint copies that the Assets page shows under **Blueprints**, most profitable first. Copies that are alike and in the same place share a row.

- **Total profit** is for everything the copies in a row can make, sold at today's price. Each copy counts as a job of its own. It can be too high for items that sell slowly, so compare it with **Sold per day**.
- **A copy counts as free**, as on [Recommended Jobs](#recommended-jobs), because what it took to invent is spent either way.
- **Sell at** and **Materials from** pick the stations whose prices count, as on What To Build.
- **Add to queue** puts one copy in the [Build Queue](#build-queue).
- **Left out:** Tech II originals, and Tech III copies. Recommended Jobs has the originals.

## Build Queue

Everyone has a queue of their own. A blueprint you add is a job.

- **Adding a job:** press **Add to queue** on What To Build, **Add to build queue** next to a **Build** row on Recommended Jobs or on the wrench on Market Orders and the Margin Finder, or **Add to queue** next to a blueprint on the item's page or on the Assets page under **Blueprints**.
  A copy can be queued once. Of several alike in one place, the one with the most runs goes first. What To Build takes an original before copies, then the best ME. Without the blueprint,
  What To Build has the button too and the item's page has **Add to build queue**, and getting the
  blueprint becomes the first step: buying it, or copying and inventing with the decryptor that makes the job cheapest.
- **Sell at** and **Materials from** pick two trade hubs for the whole queue, and are the same as on What To Build. The shopping list has the prices where you buy, and marks
  what isn't for sale there, or not enough, and counts at Jita prices. "Sold per day" is for the region you sell in.
- **Collapsing:** the arrow next to a job collapses it to one line with its runs, profit and how many steps are done, and a caution sign when a blueprint is missing. **Collapse
  all** and **Expand all** do that for every job. The browser remembers it.
- **Steps** are in the order they can be done: get the blueprint, buy what is missing, run reactions and build components, and build the item. Parts in one step can be
  made at the same time. Ticking a step only marks it. When you change the runs, **Build at** or what a job makes itself, and there is
  more to buy because of it, the tick for buying comes off, so it is on the shopping list again. The boxes at the top and new prices don't take ticks off. Once the last one is ticked, the job no longer needs any materials.
- **When a ticked step is done:** ticking a reaction, a component or the last step shows when its job in the game finishes, counting down, and then that it is ready to deliver
  or delivered. The app finds the job by what it makes and where. If steps of more than one job make the same thing, each gets the job that started closest to when it was ticked. If you started fewer runs
  than the step takes, it says how many. EVE can take a few minutes to list a job, so until then you see an estimate, counted from when you ticked the step. That is for one job without the skills, structure and rigs that make it faster, so it is the longest it should take.
  A part that no longer has a line, because what is being made already counts as something you have, is listed above the steps. A blueprint you invent for the job shows it too, without an estimate.
  This needs the industry jobs of the character or corporation that runs it, and steps you ticked before this was added don't get an estimate.
- **Final Materials Check** is in the last step of a job. It folds out to a list of what that step takes, with how much is at **Build at** and in whose hangar: a
  character's, or which of a corporation's, by the name the corporation gave it, and the container it is in. The line itself counts how many of the materials are there in full, like 5/8. It only
  counts what lies there now, whether or not **Use Items Already In Hangar** is on for the job, for the owner picked at the top. Things in a ship, assembled ships and what
  isn't in a corporation hangar are listed but don't count, because a job can't use them like that. It warns when another step or job needs the same materials
  and there isn't enough for all, and when they aren't together in one hangar or container, which a job in EVE needs.
- **Reactions take turns.** Of the reactions that can be run at the same time, the one that uses the fewest units of materials, all added up, is at the top. One that
  needs what another makes always comes after it. Each is checked against what is left once the ones above it have taken all they need, even when one above can't
  be run yet. The amounts under **Materials** say which reactions go first and how much they take. Reactions of other jobs at the same place count too, in the order in which jobs
  share what is in your hangars, but what such a job still has to buy isn't taken from what is there. What another job made in a step that is ticked is kept for that job. A reaction that is ticked takes nothing. The order of the jobs themselves stays yours.
- **Available in other locations** shows when a step lacks something that you have at another station or structure. Press it for a popup with each place, how much is there, and
  in which hangar and container. It is in the Final Materials Check, on the lines of reactions and components, in the list of what to transport, and with what there is to buy.
  Next to a check it counts everything that lies there, even if another job needs it. Next to what to buy, what other jobs take is left out.
- **Materials** on the line of each reaction and component says how many of its materials are there in full, like 2/3, which are missing, and when something else
  needs the same ones. Point at it for the amounts and hangars. It follows the same rules as the Final Materials Check. Components are checked at **Build at**, and reactions at
  **React at**. A line that is ticked says **Complete** instead. What is at the right place, a blueprint too, is green. A blueprint is also green while
  the place isn't filled in, and yellow when it has to be moved.
- **Make or buy:** parts are built, reacted or bought so that the whole job costs the least. Only whole runs count, so a reaction that makes 10,000 units for a job
  that needs 400 costs the whole run, but parts that need the same thing share it. You can choose otherwise for each part, which also overrides **Optimal Profit**. The app
  tries many combinations, and not every one there is, so for large builds there could be a slightly cheaper one.
- **Optimal Profit** chooses as if you had every blueprint, formula and skill, and nothing in your hangars. The yellow caution lists the blueprints you lack. What
  blueprint originals cost isn't counted. The chance of inventing still goes by real skills. With it off, only parts whose blueprint you have are made.
- **Force Buy Reactions** buys everything that comes from a reaction, and finds the cheapest way to do the rest. It works with **Optimal Profit** on or off. A reaction
  you queued yourself is still run.
- **Use Items Already In Hangar** is a check box on each job, off for a new one. (In the Invention Queue it starts on.) It uses what you have toward the build, so it isn't on the list to buy. It still counts as a
  cost: what it costs to buy or, when that is less, what it costs this job to make. It never counts for more than what it saves the job, so checking the box doesn't make a job look worse. With it off, the job takes nothing from your hangars and everything it needs is on the list to buy.
- **How jobs share what is in your hangars:** an item is never counted for two jobs. What a job made is its own: once you tick a reaction or component, what that job still
  needs of it is kept for that job, whichever comes first below.
  1. First come jobs whose step to buy materials is ticked, because those were bought for them, from the top of the queue down. For a job with the check box off, what you
     bought or made for it is set aside in the same way, as far as its unticked steps still take it, so no other job counts on it.
  2. Then the [Invention Queue](#invention-queue) takes what it needs.
  3. Then the other jobs with the check box on, from the top of the queue down. What the first one takes, the next can't, so that is on the next one's list to buy.
  4. A finished job takes nothing.

  The checks of each step are different: they show what lies in the hangars right now, also for a job with the check box off, because what you buy for it ends up there. They warn
  when another job takes the same items and there isn't enough for both.
- **Parts whose blueprint you don't have** are bought when **Optimal Profit** is off. The page says how much making them would save, and marks in yellow what they need. Copies count when they have enough runs together and
  aren't queued themselves. This doesn't depend on "Build components when it's cheaper" in Settings, which is for the other pages.
- **What the cost is made of** has separate lines for copying the Tech I blueprint, for invention (datacores, decryptor and job fee) and for copies from public
  contracts. Copying and invention are averaged over failed attempts. Copying costs nothing when you have Tech I copies with enough runs for the attempts.
- **The yellow caution** at the top of a job lists each blueprint it needs that you don't have, or whose copies have too few runs: its own, the Tech I one to
  invent it from, and those of the parts it makes. Each says where to get it and whether that is in the cost. Ticking the step it is for takes it off the list.
  Materials for an original you still have to buy are counted at **ME for blueprints you don't own** in Settings. A new one has ME 0, so set that to 0 unless you research
  them first, or you come up short.
- **Build at** is where a job is built. Type part of a station's or structure's name, or pick one from the list that appears. Only what is there counts as something you
  have, and the job says when its blueprint is somewhere else. What you have at other places is still on the list to buy, with how many under
  **Elsewhere**. Press the number for where. Leave the field empty to count everything you have.
- **Invent at** is where the job's blueprint is copied and invented. Those fees count with the cost index there, and the datacores and decryptors for it have to be there. The structure and tax are those of the
  job's industry setup. Left empty, it is where the job is built. A queued reaction doesn't have one.
- **Refine at** is where compressed ore is reprocessed. The app takes the structure, rig, security and tax of the industry setup that has this place under Reprocessing, and when none does, those of the job's own setup.
- **Cost indexes** of all these places are under the fields: for building, reactions, invention, copying, and ME and TE research. Research is only there to compare, because no job in the queue includes it.
- **All four places start with those from Settings**, and can be changed for each job. Each [industry setup](#industry-setups) has a station or structure under Manufacturing, under Reactions, under Invention and copying, and under Reprocessing. While
  one of the first two is empty, a job gets the only place you have something in the system from Settings. If there is none or more than one, it is built where its blueprint is, and **React at** stays empty.
  Without one for inventing, it is where jobs are built, or the only place you have something in the system for it. **Refine at** stays empty without one.
  Changing Settings later leaves the places of jobs alone, except where none was ever filled in. A field you emptied yourself stays empty.
- **React at** is where the reactions for the parts are run. Leave it empty when that is where the job is built, which can't be in high
  security. What reactions take then has to be there, and the list of materials says what to bring there. A **Transport** step after the reactions lists what to
  move to **Build at**, with amounts, m³ and how much is ready. If you build something reactions take, such as fuel blocks, another one before them brings that over.
  Everything in the reaction station is done in one go, so all reactions come before the components.
- **Job fees** are for the system of that place, with its cost index: for the build and its components. The app reads the
  system from the start of the place's name. Reactions that make parts use the system of **React at**, or else of the place it is built, or the reaction system from Settings when they can't be run there. A reaction you queued yourself uses its own place,
  unless that is in high security, where reactions can't be run. Without a place, or when the name doesn't start with a system, the systems from Settings count.
  The structure, rigs and facility tax are always those of the job's industry setup, with the rigs as strong as they are at that place's security.
- **What you have** at that place is used first, together with what your running jobs there will make. Jobs whose step to buy materials is ticked get it first, because it was bought
  for them, and then jobs higher in the queue. It still counts as a cost,
  at the cheaper of buying and making it. EVE updates assets about once an hour, so something you just bought or delivered can take that long to count.
- **Shipping cost** is what you expect to pay to move things for a job, in ISK. Type it in full or short, like 25,000,000 or 25m. It is for the whole job, so check it
  when you change the runs. It counts in the job's total cost, cost each, profit and margin.
- **End product volume** is the m³ of everything the job makes, for all its runs, with ships packaged.
- **Use Compressed Ores** buys ore to reprocess instead of minerals, when that costs less. See [Compressed ore](#compressed-ore).
- **Volume to ship** is the m³ of what is still to buy, for each job and for the whole queue, with ships packaged.
- **Times** are for the runs and the blueprint's TE. Skills, structures and rigs make jobs faster, and aren't counted.
- **Not included:** the price of blueprint originals, and shipping you haven't filled in.

## Industry setups

A setup is a group of stations someone works from, such as one near Jita and one near Amarr. Each has its own stations, structures, rigs and taxes for manufacturing, for invention and copying, for
reactions and for reprocessing. Settings can have up to 20 of them, each with its own name.

- **The default setup** is what new jobs start with, and what every page other than the two queues counts with.
- **Each job in the Build Queue and Invention Queue has a Setup** once there is more than one. Picking another moves the job to the stations of that setup, over any you typed yourself, and counts with its structures, rigs and taxes. If that
  means there is more to buy, the step to buy materials is no longer ticked.
- **Changing the default** leaves queued jobs with the setup they have. Jobs of a setup you remove go to the default, and keep their stations.
- **Invention and copying** use the system, structure and tax of manufacturing until you pick another structure for them.
- **Compressed ore** is reprocessed where each job says, at **Refine at**, which starts with the place in its setup. The shopping list for the whole queue adds up what that takes.
- **Not part of a setup:** the hubs to sell at and buy materials from, and research jobs, which the app doesn't plan. The Build Ledger counts all finished builds with the default setup.

## Compressed ore

**Use Compressed Ores** on the Build Queue buys compressed ore to reprocess when that costs less than the minerals a job needs.

- **Each job has a box, and so does the whole queue.** The one at the top turns all of them on or off, whatever each was set to. You can change single jobs after that, and the top one is then half ticked.
  A new job goes along when all the others use ore. Until a job uses it, the page says how much it would save.
- **What it changes:** the shopping lists and **Copy for Multibuy** have the ore, with what it gives, in place of the minerals, and the job's cost, profit and margin count what that saves. There is one more step, to reprocess the ore.
- **The list for the whole queue** buys for all jobs in one go, so its mix can differ from what each job would buy by itself.
- **Once the step to buy materials is ticked,** the box of that job is fixed, and the job keeps what ore saved at that moment. Untick the step to change it.
- **When minerals cost less,** they are bought as they are, and the page says so.
- **The mix** is worked out over all the minerals together, because most ores hold several. Any compressed ore with minerals in it can be part of it, moon ore too. It is bought where materials come from, in whole
  batches, and only as much counts at each price as is for sale at it. Ore isn't taken from Jita when materials come from another hub, though minerals that run out there are. An ore that would save less than 0.1% is left out, so there is less to buy.
- **Yield:** `(50% + rig) × security × structure × (1 + 3% × Reprocessing) × (1 + 2% × Reprocessing Efficiency) × (1 + 2% × the skill for that ore) × implant`. A rig adds 1% (Tech I) or 3% (Tech II),
  and works 6% better in low security and 12% better in null security or a wormhole. An Athanor adds 2% and a Tatara 5.5%. Fill in yours under Reprocessing in each industry setup, which starts with an NPC station in high security.
- **Skills** are those of whichever of your characters gets the most out of ore. Until they are known, or with "Use my best character's skills" turned off, the level in Settings counts.
- **Reprocessing tax** is a share of what comes out, at CCP's adjusted prices, and is part of the cost.
- **Left-over minerals** count as worth nothing, though you can use or sell them.
- **Not included:** moving the ore to where you reprocess it and the minerals to where you build. The volume of both is shown. Whether to make or buy a part is still decided by the prices of minerals, and compressed ore you already have isn't counted.
- **One rig for everything:** in the game a smaller rig only covers asteroid ore, moon ore or ice. The app takes yours to cover all ore.

## Wish List

Everyone has a list of their own. Right-click an item or blueprint, or anywhere in its table row, and pick **Add to Wish List**.

- **Blueprints:** where you don't have the blueprint of an item, on What To Build, in the Build Queue and on the item's own page, the same menu can add that too.
- **Adding something again** raises its number by one. You can change the number on the Wish List page.
- **Prices** are for one unit in Jita 4-4, from sell or buy orders as you picked for materials in Settings. Without one, the average across EVE is shown with a ~. Many blueprint originals
  are only sold by NPCs elsewhere. The item's page lists where.
- **The yellow caution sign** means you already own it, in your own or your corporation's assets. Next to it is how many you have and where most of them are. Point at it to see
  every place. For blueprints it tells originals from copies. EVE updates assets about once an hour.
- **Copy for Multibuy** leaves out things the market doesn't trade, such as faction blueprint copies.
- Things stay on the list until you remove them, also after you bought them. **Remove all** empties the list, and asks for a second press first.
- **The browser's own menu** still opens when you right-click anything else, a field or selected text.

## Bookmarks

The last page in the menu lists the items you bookmarked, with how many you own, their Jita prices and how the sell price moved. Everyone has a list of their own.

- **To add one**, press **Bookmark** on an item's page, or right-click an item or blueprint, or anywhere in its table row, and pick **Bookmark**.
- **To remove one**, press **Remove** on the Bookmarks page, or use the same button or right-click again.
- **Blueprints** open the page of what they make. Things without a page in the app can't be bookmarked.

## Times

Every time and date in the app is EVE time (UTC). The banner shows it, next to how long until prices and assets are read
again. With several characters or corporations, it counts down to the first one. Point at it to see them all.

## Dashboard

The app notes every character's and corporation's totals once an hour, and compares what they are now with a day and a week ago.

- **Net worth** is liquid ISK, market orders and assets added up. Its graph starts once all three are on record, so it can be shorter than the one for liquid ISK.
- **Assets** count at the Jita sell price, the same way as on the Assets page, so blueprints aren't included. The change covers both prices
  that moved and items that came or went. On the Assets page, it only covers prices.
- **Market orders** count what is left in open sell and buy orders at your price. An order placed for the corporation is the corporation's, not personal.
- **Liquid ISK** is read every hour. It adds up all seven corporation wallets, your characters' wallets, or both. EVE keeps a month of wallet history, so the
  first reading fills in the past month.
- **History:** EVE doesn't tell what assets and orders were worth earlier. Their first daily change shows a day after the update, and the weekly one
  after a week. Hours when the app was off are missing, except for wallets. Graphs have one point a day, at 00:00 EVE time, and one for now. A graph shows as much of the time frame as is on record. The totals only exist in the app's database, so [back it up](#update-and-back-up).
- **Items by trading profit** lists everything you bought and sold again, also at a loss, and **Top 10 items by building profit** the best of what you built. Both cover sales of the past 30 days. Each sale is set against the oldest unit of that
  item that wasn't sold yet, up to a year back, and the unit decides which list the sale counts for. Units on record as neither bought nor built are left out.
  Materials you buy to build with aren't told apart from ones you trade.
  - Bought units cost what you paid. The broker fee counts for both the purchase and the sale.
  - Built units come from delivered industry jobs, as far back as EVE still lists them on the first reading. They count at the
    [real cost](#build-ledger) of the job that made them. Items without a known build cost are left out.
  - **Your margin** is what you made on the units sold. **Margin now** comes from the highest buy and lowest sell order at your default
    station to sell at, after fees, as on Market Orders. The app reads those orders when an item comes into view.
  - Click a header of the list by trading profit to sort by it. Sorting by Margin now first reads the
    orders of every item in the list, which takes a while for a long one.
  - In the list by trading profit, items you have no open order for get an **Open market in game** button. Buy and sell orders anywhere count, of
    all your characters and your corporation, whichever totals the page shows.
  - Broker fees and sales tax are [those of the character you trade with](#trading-fees) today, not what EVE charged.
  - Corporation counts what the corporation bought, built and sold itself. When characters build and the corporation sells, pick Both together.
- **Transactions:** the app also saves every line of each wallet's journal and every market sale and purchase, once an hour. EVE only keeps
  about a month of those. They stay in the database for good, except that removing a character deletes its own.
- **Characters added later** count with their first known total for the time before, so adding one doesn't look like a profit.

The same people can see the corporation's totals who can see its assets.

## Jobs

Jobs are read every 20 minutes, and at once when you press "Check for updates" under Characters. A job counts as ready to
deliver as soon as its time is up, without waiting for that. It leaves the list once it is delivered in game and the app has read the jobs again. Corporation jobs are those started
for the corporation, by anyone in it. The same people can see them who can see its assets.

**Free job slots** shows how many more jobs of each kind every character you signed in with can start, whoever is picked under Whose jobs. Point at a number to see how many slots there are in all.

- **Slots** come from skills: one of each kind, and one more for each level of Mass Production and Advanced Mass Production (manufacturing), Laboratory Operation and
  Advanced Laboratory Operation (science), or Mass Reactions and Advanced Mass Reactions (reactions). Only the levels that work now count, which can be lower without a subscription. Skills are read about once an hour.
- **What takes a slot:** running and paused jobs, and finished ones until they are delivered. Jobs a character started for its corporation count too, once a director connects that
  corporation. Until then the character says **Without corporation jobs**, and can have fewer slots free than it shows.

## Build Ledger

EVE doesn't say which materials went into which job, or which unit was sold, so every figure on this page is an **estimate**. The app replays the past year and takes the oldest first:
each job uses up the oldest materials you had, and each sale sells the oldest unit.

- **Materials** cost what you paid for them on the market. Parts and reactions you made yourself cost what their own job did. Jobs that still run have used their materials too.
- **On record** says how much of a build's cost comes from purchases, fees and earlier jobs the app knows. The rest is material from before the app was installed, or that was mined, looted or bought by
  contract. It counts at the Jita price of the day the job started, or today's when the app doesn't have that one. EVE keeps about a month of purchases, so on a new server the first builds are the roughest.
- **Job fee** is what EVE charged. Press the arrow next to a build for its fee and everything that went in.
- **How much material** a job took isn't in EVE's data either. It follows from the ME of the blueprint, and the structure and rig from Settings. Jobs in stations count without those two. For a
  copy that was used up before the app saw it, the ME is a guess, and the build says so.
- **Blueprint copies** cost what copying or inventing them did, with failed attempts paid by the next copies that worked. EVE doesn't say which decryptor was used, so neither its price nor its extra runs count. Copies that aren't on record
  count at [what getting one costs now](#how-costs-are-worked-out).
- **Real profit** covers the units that are sold, after [sales tax and broker fee](#trading-fees) at today's rates. Purchases only include a broker fee when Settings says you buy materials with your own buy orders.
- **Whose builds** only picks which builds show. Purchases and sales of all characters and corporations you can see always count together, so it doesn't matter who bought the materials.
- **Not counted:** sales by contract, and hauling.

## Contracts

The list is read every 15 minutes, and at once when you press "Check for updates" under Characters. EVE gives contracts from the last 30 days, and older ones
only while they are in progress, so the app shows the same. Other people's public contracts aren't included. The same people
can see corporation contracts who can see its assets.

- **What's inside** shows right in the list when you press the arrow next to a contract. The contract's own page has it too.
- **Contents** take one request per contract, and EVE limits those to about 300 in 15 minutes for each character. The app stays
  under that, so with several hundred contracts the oldest ones say "Contents still loading" for a while the first time.
  Contents never change, so they are read once.
- **Bids** on auctions are read again with the list, or about every hour for corporation auctions, which is as often as EVE updates those.
- **Worth in Jita** covers what the issuer puts in, at the Jita price from your settings. Blueprint copies have no market price
  and are left out.
- **Expired** contracts are ones nobody accepted in time. EVE lists them until the issuer deletes them.

## Market Orders

Each order is compared with everyone else's orders for the same item at the same station, and with [buy orders that reach it from nearby](#buy-orders-from-nearby).

- **Only one character's orders** are listed: the one picked under [**Trading as**](#trading-fees), with those it placed for a corporation.
  The totals and the number in the menu are about that character too. Orders that others placed for the corporation aren't listed.
- **Your own orders** don't compete with each other. That covers every character and corporation you can see in the app.
- **Several orders for one item** at the same station: only your lowest sell order is listed, and only your highest buy order, whether
  or not someone else beats it. It says how many more there are. Once that one has the best price at the station, the item leaves the
  list, unless you pick the status "Best price". The ISK totals count all of them.
- **Signs** left of the Open button help to decide whether an order needs a new price: a [yellow caution sign](#the-caution-sign) when only
  one small order is ahead of it, and a [red stop sign](#the-stop-sign) when the item's margin is low, which also tells whether small orders are the cause. An order can have both.
  A [flame or an ice cube](#the-flame-and-the-ice-cube) next to those tells how often others change their prices.
- **The wrench** left of the Open button means that building the item costs less than the highest buy order at that station, so it leaves a higher margin than buying it there. It follows the
  same rule as [on the Margin Finder](#margin-finder), with your build settings and materials at Jita prices. Point at it for the build cost and how much building saves. Your own orders count
  among the buy orders, and an item without both a buy and a sell order at the station never shows it. Point at it for the numbers and **Add to build queue**, as on the Margin Finder. The wrench doesn't change the order of the list, the number in the menu or the other signs.
- **Buy orders placed elsewhere** count when they are [close enough and reach the station](#buy-orders-from-nearby).
- **Buy orders with a minimum amount** higher than yours don't count, because they don't take smaller sales.
- **Player structures** only show their market to characters who can use it, which is what `esi-markets.structure_markets.v1` is for. If EVE
  refuses, the order says "Can't compare", and the app tries again after an hour.
- **How often it checks:** an item is checked every 5 minutes, which is as often as EVE updates prices. Once its status (best, tied, or
  beaten) has stayed the same for more than 2 checks, the wait doubles with every check, up to an hour. A new status, a new order, or
  another price on yours brings it back to 5 minutes. So after a quiet spell, an undercut can take up to an hour to show. Opening the
  page, or pressing "Refresh all orders", checks everything older than 5 minutes right away. EVE has nothing newer before that.
- **Pending Refresh** shows after you press Open for an order, because you may be changing it in the game. The item is checked again 5
  minutes later, when EVE's prices are sure to be newer, and starts over at checks every 5 minutes. "Refresh all orders" can end the wait
  sooner, if EVE already has newer prices.
- **Margin** is what is left when you buy at the highest buy order and sell at the lowest sell order at that station, after [your broker fees and sales tax](#trading-fees),
  as a share of what buying costs. It is as fresh as the item's last check. Your own orders count among those two, and it is the margin that the [stop sign](#the-stop-sign) compares
  with your minimum: it is red below the **Minimum margin %** and green at or above it. Without a minimum, only a loss is red. Point at it for both prices, the difference in ISK and the margin before fees. It shows "–" without both a buy and a sell order there.
- **Station sell per day** is about how many units people buy per day from sell orders at the order's own station, as a low and a high figure. Sales to
  buy orders don't count. It covers the last 30 days, or as many of those as the app has. These are the [estimates for the trade hubs](#prices-and-sales-at-the-trade-hubs).
  Point at it for the sales to buy orders, how many days it is based on, and what the whole region really sold per day. It shows "–" at stations and structures
  outside the five trade hubs, and while a station has no estimates yet.
- **Modified** is the time since you placed the order or last changed its price. Sales don't count as a change. Point at it for the
  date and for when the order expires.
- **Orders open** are shown out of how many the character's Trade, Retail, Wholesale and Tycoon skills allow. Orders
  at all stations count, also those it placed for a corporation. Skills are read once an hour.
- **The value of the buy orders and of the sell orders** is next to that: the units left times your own price, before fees, over the same orders. While a station
  or a filter leaves some out, the line above the table has the values for that selection.
- **Next refresh** counts down to the item's next check. It says "now" when the check is due, and the app starts those once a minute.
- **The station** is picked at the top of the page. The five trade hubs are always in the list, and other stations while you have orders there. With "All stations", each order says where it is.
- **Your own orders:** EVE updates that list every 20 minutes, so a new order can take that long to show. One that sold out or was
  cancelled leaves the page at the item's next check, or when EVE drops it from the list.

EVE shows a corporation's orders to characters with the Accountant, Trader or Director role, and the app asks with a director's
login. The page only lists the ones that the character you trade with placed.

### Buy orders from nearby

People can sell to a buy order from any station within its range, so an order next door competes with yours. A buy order that isn't at the station
counts when both of these are true:

1. It is in the **same system or 1 jump away**, in a station or a player structure.
2. Its **range reaches the station**. EVE keeps every order inside its own region, so one across a region border never counts.

| Placed in | Range | Counts in Jita 4-4 |
| --- | --- | --- |
| Perimeter, 1 jump away | 1 jump or more, or region | Yes |
| Perimeter | Station or solar system | No |
| Another station in Jita | Solar system, any number of jumps, or region | Yes |
| 2 or more jumps away | Any, also region | No |

- On Market Orders they count for everything that compares buy orders: the status, the margin, the signs, the wrench, and the flame and ice cube. When the
  best other price is such an order, its system shows below it.
- The [Margin Finder](#margin-finder), **Margin now** on the Dashboard and the margin on an item's page follow the same rule. Other pages use the buy orders at the station itself.
- **Sell orders** have no range, so only those at the same station count.
- **Your orders in player structures** are only compared with others in the same structure.

### The caution sign

A yellow sign means that **only one order** of someone else is ahead of yours at the station, and that it is small. It may sell out soon, so waiting can be
better than changing your price. The order ahead is small when either of these is true:

1. **It should sell quickly:** it has 10% or less of what sells in a day.
2. **It is small next to your order:** it has 10% or less of what your order has left, and no more than half a day of sales.
   This is for items that sell slowly, where 10% of a day is less than one unit.

With **2 or more orders ahead** there is no sign, however small they are.

| Sold per day | Your order | Ahead of you | Sign |
| --- | --- | --- | --- |
| 1,000 | 500 | 90 | Yes, by the first rule |
| 1,000 | 500 | 360 | No, too large |
| 1,000 | 500 | 40 + 30 | No, two orders |
| 5 | 20 | 1 | Yes, by the second rule |
| 5 | 20 | 4 | No, too large |

- **Sold per day** is the average of the last 30 days. EVE only gives it for the whole region, with sales to buy orders and from sell
  orders together. So the order ahead can take longer to sell than the percentage suggests.
- **No sales figures, no sign:** that goes for items that didn't sell in those 30 days, stations outside the regions of the five trade hubs, and a
  new server that is still loading its [market history](#market-history). The order then counts as any other that is undercut or outbid.
- **What doesn't count as ahead:** your own orders, orders at the same price as yours, and buy orders with a minimum amount higher than yours.
- **Several orders of yours** for one item: the second rule looks only at the one that is listed, which has your best price.
- **Point at the sign** for the numbers behind it, and the units left in your orders and in the five best-priced orders at the station.
- **In the list and the menu:** orders with this sign come after the others that are undercut or outbid, and the number in the menu
  leaves them out. The sign goes away when you press Open, until the item is checked again.
- The percentages can't be changed on the page. They are at the top of `src/orders.js`.

### The stop sign

A red sign means that the item's margin is below the **Minimum margin %** at the top of the page, so think twice before you change your price.
Point at it to see which of these it is:

- **Small orders squeeze the margin, so leave your order alone.** One or more small orders in front have a price that leaves too little margin. Without them it is
  at or above your minimum, so it should recover once they sell. Following them would only give that margin away.
- **Below your minimum margin.** The margin is too thin even without small orders in front, or there are none.

How that is worked out:

- **The margin** is what is left when you buy at the highest buy order and sell at the lowest sell order at that station, after
  [your broker fees and sales tax](#trading-fees), as a share of what buying costs. Your own orders count among those two. Buy orders with a minimum amount don't.
- **Small orders in front** are the best-priced ones that together have 10% or less of what sells in a day, as in the first rule of the
  [caution sign](#the-caution-sign). The buy side and the sell side are each counted on their own. The app then works out the margin again with the next order on each side.
- **Your own orders are never skipped**, because waiting doesn't make them go away. Neither is a side where every order is small, because
  then there is no price to expect after them.
- **Without sales figures** for the item, the app can't tell what is small, so the sign only says that the margin is below your minimum.
- **No margin, no sign:** an item without a buy or a sell order at the station has no margin.
- **Outside the five trade hubs**, standings don't count in the broker fee.
- **The minimum** is remembered by the browser. Without one, no stop signs show.
- **In the menu and the list:** the number in the menu leaves out every order with a stop sign, whichever of the two it is. It uses the
  minimum of the browser you look with. The sign doesn't change the order of the list.

For example, with a minimum of 10% and 1,000 sold per day, without fees:

| Sell orders | Highest buy order | Margin now | Without small orders | The sign says |
| --- | --- | --- | --- | --- |
| 30 at 104, 40 at 105, 800 at 120 | 500 at 100 | 4% | 20% | Leave your order alone |
| 30 at 104, 800 at 106 | 500 at 100 | 4% | 6% | Below your minimum |
| 800 at 104 | 500 at 100 | 4% | Nothing to skip | Below your minimum |

### The flame and the ice cube

These tell how often other people change their orders for an item, so you know what to expect after you change yours.

- 🔥 **Prices keep changing:** 3 or more changes in the last 4 hours. Others may beat a new price of yours again soon.
- 🧊 **Prices hardly change:** no change in the last 24 hours. A new price of yours may hold for a while.
- **Neither:** anything in between, or nobody else has an order there.

How changes are counted:

- **A change** is a new order or a new price on an existing one. Units that sell aren't a change, and neither is an order that is cancelled.
- **Which orders count:** the 10 best-priced ones of others at the same station, on the same side as yours. Orders of people who use this app don't count,
  and neither do buy orders with a minimum amount.
- **No extra requests:** EVE tells when each order was placed or last got a new price, so one check is enough. It only tells the last time. When someone changes
  the same order more than once, the app counts the changes that it saw between checks, so an item that it checks once an hour can have more changes than it shows.
- **The 4 and the 24 hours** count back from the item's last check. Point at the icon for both numbers and the time of the latest change.
- These icons only inform. They don't change the order of the list, the number in the menu or the other signs.
- The limits are at the top of `src/orders.js`.

## Open the market in game

**Open market in game** on an item's page, **Open** on each row of Market Orders, and the button on the Dashboard's items by trading profit, show that item's market window with all its
active orders in the running EVE client. With several characters, pick whose client under **Trading as**. It starts on the default trade character from Settings. Profits count with the fees of that same character.

The character has to be logged in to the game. EVE doesn't tell the app whether the window opened. This uses
`esi-ui.open_window.v1`, which can only open windows: the app can't place, change or cancel orders.

## Ready To Sell

The hangar in Settings is one of the corporation's seven, counted from the top as the game lists them. Settings shows what your
corporation calls each, and in how many structures it has items. EVE only tells the names to a director's login that covers `esi-corporations.read_divisions.v1`, and doesn't for
hangars that still have their standard name, so those show by number. Stations with an office count too. The page follows the
assets, which EVE updates about once an hour. The same people can see it who can see the corporation's assets.

Items inside containers and ships in that hangar count. A container in use doesn't count itself, so an empty one left there
isn't something to ship. Items in Deliveries don't count.

## Market history

EVE publishes sales for whole regions, not for stations. An item's page shows the region of the station you pick at the top of it, such as The Forge
for Jita or Domain for Amarr, and next to that [what is known about the station itself](#prices-and-sales-at-the-trade-hubs). The price changes next to the
item's name are always for Jita. "Sold per day" counts days
without sales as zero. EVE publishes one figure per day, at about 11:05 UTC the next day, so "Latest day" is the last
full day, not the last 24 hours.

On the Assets page, the value change compares the price now with the price that many days earlier, times what you have
now. The app doesn't record how much you owned before. Each end is the middle one of three daily averages, or a single
one for 1 day, from up to 14 days before the start. A day more than twice or less than half the item's usual price that
month is ignored, unless the last three days traded all agree with today's Jita price: often it is one item sold to a 0.01 ISK buy order. Items
traded on fewer than 5 days in a month show nothing.

When the cheapest Jita sell order asks more than 10 times an item's usual price that month, such as a lone order with
too many zeros, "Worth in Jita" uses the usual price instead and says so.

On What To Build and in an item's details, the price change depends on the period. For 1, 3 and 7 days it compares those days with the same number of days before
them. From 30 days up it compares the last 7 days with the average over the period.

- **In an item's details** that is the average sale price in the region, weighted by the number sold.
- **On What To Build** it is the price at the station you sell at: the lowest sell order at the end of each day, or the highest buy order if Settings says you sell
  that way. Every day counts the same, because EVE doesn't publish what was paid at a station. A day more than 10 times above or below the item's middle price is left out. It shows "–" when the
  item had a price there on fewer than half of the days, and for every item, with a line below the list, while the app has less than 90% of the days of that station. It never uses the region's price instead.

- **The last year or so** comes from EVE itself, once a day for each item you own or could build, one a second at most,
  and whenever someone opens an item. The first time, 1,000 items take about 20 minutes.
  Other items on What To Build only have the prices below, so their latest days are about two days older.
- **Up to three years** comes from [EVE Ref](https://everef.net), a community archive, for everything on the market. It
  loads in the background, see below.

### Prices and sales at the trade hubs

The app follows the orders at Jita IV-4, Amarr, Dodixie, Rens and Hek, all five the same way.

- **Prices** are the best sell and buy orders at the end of each day, from EVE Ref. They are what people asked and
  offered, not sales. Over a period, the page shows the middle one of those prices. The last 93 days load in the
  background, newest first, and older ones come with the sales. After that, one day is
  added every day. With `HISTORY_DAYS=0` this is off.
- **Units sold** are an estimate, made by comparing the orders at each price refresh with the refresh before. For hours the app wasn't running, and
  for the year before it was installed, it compares EVE Ref's copies of the orders the same way.
- **The low figure** is units that left an order that is still there. Those certainly sold.
- **The high figure** adds orders that disappeared. Each sold out or was cancelled, and EVE doesn't say which. Trades happen at the best price, so an order only
  counts when it was within 0.5% of the best one of its kind just before. The high figure is also never more than the whole region sold that day.
- **Sold to buy orders and sold from sell orders** show before the sales per day: the units people sold to buy orders, and bought from sell orders, over the whole period. When
  only some of its days are known, they are for those days, and the sales per day say how many.
- **What it misses:** orders placed and sold out between two refreshes. And a sale to a buy order placed at the station counts even if the item was
  handed over elsewhere in its range.

#### Why the server has to keep running

Nobody publishes what sells at one station. The app works it out by reading the orders at the trade hubs every 30 minutes and noting what
changed. While it is off, asleep or offline, nobody is watching. It can catch up from the copies of the orders that EVE Ref saves about
every 30 minutes, but only the next day, with a download of about 930 MB for each day it missed part of, and only up to a year back.

After the app was off, everything catches up by itself:

| Data | After the app was off |
| --- | --- |
| Units sold at the trade hubs (estimate) | Filled in from EVE Ref, up to a year back. About 930 MB for each day |
| Sell and buy prices at the trade hubs | Filled in from EVE Ref, up to a year back |
| Sales and prices in their regions | Filled in from EVE and EVE Ref |
| Current prices, assets, jobs, contracts and market orders | Read again when it starts |

So run it on a machine that stays on, such as a VPS, rather than a computer that sleeps. Nobody has to have the page open.

**All Hub History**, at the top of every page, counts for how many of the past 365 days the app has the orders of all five trade hubs, such as "212/365 days". A
day counts when it has at least 23 of its 24 hours at every hub, and today isn't counted yet. Point at it, or tap it, for the days of each hub, how complete yesterday and today are, and the
hours of each of the last 7 days. An item's page shows "15 of 24 hours" with a day that isn't complete.

- **Rebuilding**, when you point at it, means days are still being filled in, and says how many are left. That includes the days from before
  the app was installed.
- **The warning sign** shows while days are being filled in, and when the past year, or yesterday and today, are less than 95% complete.
- **It can stay below 365.** A day that EVE Ref has no complete copies of is tried once and then stays missing. With `JITA_FILL_DAYS` below 365 the count only
  grows by a day each day, and with `JITA_HISTORY_DAYS` below 365 it never gets there.

#### How missed hours are filled in

On a new server, and after updating from a version that didn't do this yet, the app loads the whole past year: **about 340 GB of
download, and 10 hours to 2 days**, for all five trade hubs. One pass over each copy covers them all. The copies aren't kept, and what comes out takes about 1 GB on disk. You can use the app meanwhile. After a restart or
an update it goes on with the days that are left, and only starts the day it was working on again.

- Any finished day with less than 23 hours is worked out again in full, once EVE Ref has all its copies. That is after 00:30
  EVE time, so hours missed today are filled in tomorrow.
- It takes a few minutes and about 930 MB of download for each day, and up to about 1 GB of memory for the app meanwhile.
- **It goes faster while nobody uses the app.** Unpacking the copies is most of the work. After 30 minutes without anyone, the app uses up to four processor cores
  for that, and as soon as someone is back it uses one again. A tab that is only open doesn't count as use. On a server with 2 cores a day of sales then takes about
  2 minutes and 20 seconds instead of 2:50, and with 4 cores about 1:30. With 1 core there is no difference. Prices, orders and wallets refresh as always,
  because skipping those would leave gaps.
- The copies are unpacked with the `lbunzip2` program, which the Docker image has. Without Docker, the app uses `bunzip2` when there is no `lbunzip2`, on a single core. Without
  either it takes more than twice as long.
- This goes up to a year back. The newest days go first, and other loads get a turn after each day. After the first load, only
  days the app missed are left to do. A month offline takes about 28 GB and 1 to 2 hours.
- `JITA_FILL_DAYS` in `.env` changes how far back. `30` is about 28 GB. `0` turns it off, and then missed hours stay missing. With
  `HISTORY_DAYS=0` and nothing set here, only days since the app first ran are filled in.
- If EVE Ref can't be reached, the app tries again every hour. If EVE Ref itself missed part of a day, that part stays missing.

#### When a day shows up

Days are EVE days, from 00:00 to 24:00 EVE time.

- A day counts once the app has watched at least 20 of its 24 hours. Days with less show "–" and are left out of the
  averages, not counted as zero sales, until they are filled in.
- A finished day shows from about 11:05 EVE time the next day, when EVE publishes The Forge's sales for it. For the other trade hubs it takes two days longer,
  because the sales of their regions come from EVE Ref.
- With `JITA_FILL_DAYS=0`, the first estimate is for the first full EVE day the app runs. Longer periods say how many days they are based on, and
  get more reliable as days build up.
- Past days that are filled in show as soon as each is done.
- While an item has no estimate yet, its page says "Being filled in", or shows the date the next figure is expected.

**What a restart costs.** Nothing, if the app is back within 2 hours of its last price refresh, as with a normal update.
It saves the orders at every refresh, and compares the first ones it reads after the restart with those. Only orders
placed and sold out while it was off are missed. After a longer gap, too much happened unseen, so that time isn't counted
until it is filled in. The same goes for when EVE can't be reached.

**Moving to another server.** The estimates only exist in the app's database, so take a [backup](#update-and-back-up) along.
Otherwise the new server loads the past year again, and anything older is lost.

All of this is [kept for five years](#how-long-data-is-kept).

### The first load takes a while

After the first start, the app reads about 1,120 daily files from EVE Ref, newest first. Expect **about 2 hours** on a
small VM, a 600 MB download, and roughly 450 MB on disk. The year of trade hub sales is separate and [takes 10 hours to 2 days](#how-missed-hours-are-filled-in). You can use the app meanwhile, but until the load gets far
enough back:

- **Longer time frames can be missing** from the lists. One is added once at least half of the items people here own, or
  have blueprints for, have prices from that far back.
- **Some value changes stay blank** ("–") in a time frame that is already listed, because that item's older prices
  aren't there yet. The total at the top leaves those items out and says how many. Items that can't be built, such as gas
  and faction modules, are affected most after updating from an early version, which didn't keep older prices for them.

The 2 year figures need about 760 days loaded, which took about 75 minutes on one VM, and the 3 year ones need the full
load. Those times are from a version that saved each day on its own and
slowed down along the way. It now saves 10 days at a time, which should be quicker. Pages say how far back it has got,
and so does the log, every 100 days:

```
docker compose logs app | grep "Older market history"
```

It ends with "Older market history is complete". If you restart the app, it continues where it stopped, reading
at most the last 10 days again. After that, only
new and corrected days are read. A value change that is still blank then means the item didn't sell on enough days around
the start or the end of the time frame.

Days stay until they are [five years old](#how-long-data-is-kept). `HISTORY_DAYS` in `.env` sets how far back to fill in, and EVE Ref's
files start in February 2022.

## What the costs leave out


- The price of faction, storyline and other blueprint copies when no public contract sells one. These show as "+ copy". An
  item's page lists the copies in public contracts, which the app reads from EVE Ref once an hour (about 6 MB each time). Contracts
  that also hold something else are left out, and so are all of them when NPCs sell the original.
  For Tech II items the page lists the copies and recommends buying the Tech I original to invent from, unless you have it.
- Hauling, decryptors (except on Recommended Jobs), and the alpha clone surcharge.
- Rigs apply to everything you build, though in game each rig covers certain categories.
- Only orders in Jita 4-4 itself count, except for [buy orders from nearby](#buy-orders-from-nearby) on Market Orders and the Margin Finder, in Margin now on the Dashboard, and for the margin on an item's page.

## Planetary Industry

Colonies are read every 15 minutes, and at once when you press "Check for updates" under Characters. Everyone only sees those of their own characters.

- **Extractors:** EVE sets when one stops at the moment you start it, so the time left is right even when EVE hasn't updated the colony since. One that has
  stopped gets a yellow caution sign, and its planet counts as needing attention. Characters with the most of those come first.
- **What the app can't tell:** EVE only updates a colony when you open it in the game. **Last updated** says when that was. Whether factories have run out of
  materials or storage is full isn't known in between, so the page doesn't show it.
- **The permission** is called "manage planets", because EVE has none that only reads. The app only reads, and EVE's API has no way to change a colony.

## Development

With [Node.js](https://nodejs.org) 22.13 or newer you can also run it without Docker: `npm install`, then `npm start` or
`npm run demo`.

`npm test` runs the tests. They use a fake EVE server, so they need no internet or login.

| File | What it does |
| --- | --- |
| `src/costs.js` | Build cost rules |
| `src/search.js` | Finding items by name for Market Research |
| `src/market.js`, `src/sde.js`, `src/jumps.js` | Jita prices, cost indices, EVE's static data, and jumps from Jita |
| `src/supply.js` | What is for sale at each price, and what a whole amount costs |
| `src/blueprint-sales.js` | Which blueprints are really for sale, and where |
| `src/blueprint-copies.js` | Blueprint copies in public contracts, from EVE Ref |
| `src/history.js`, `src/archive*.js` | Market history from EVE and EVE Ref |
| `src/station-history.js`, `src/station-sales.js`, `src/sales-gaps.js` | Daily prices at the trade hubs from EVE Ref, the sales estimates, and filling in what they missed |
| `src/unpack.js` | Unpacking EVE Ref's files |
| `src/activity.js` | Whether someone is using the app |
| `src/cleanup.js` | Deletes market data older than the limit |
| `src/progress.js` | How long running loads will still take, for the warning at the top |
| `src/fees.js` | Sales tax and broker fee from a character's skills and standings |
| `src/margins.js` | What is left between a station's buy and sell orders after fees |
| `src/signals.js` | Which items are near their lowest or highest price of the year |
| `src/stations.js`, `src/hubs.js` | The trade hubs, and prices and sales at those besides Jita |
| `src/step-jobs.js` | Which running job belongs to a ticked step of the queues, and when it is done |
| `src/ore.js` | Yields of compressed ore, and the cheapest mix of ore and minerals for a shopping list |
| `src/invention-queue.js` | The Invention Queue: what each job buys, copies and moves, and what comes out |
| `src/invention.js` | Tech II jobs to build or invent with the blueprints someone has |
| `src/sync.js`, `src/jobs.js`, `src/contracts.js` | Reads assets and blueprints, industry jobs, and contracts |
| `src/slots.js` | How many job slots each character has, and what takes them |
| `src/planets.js` | Reads planetary colonies, and when each extractor stops |
| `src/orders.js` | Reads market orders and compares them with the others at the same station |
| `src/build-ledger.js` | What finished builds really cost and earned, oldest materials first |
| `src/shipping.js` | What is waiting in the hangar for the market |
| `src/courier.js` | Values cargo with Janice and gets PushX's price for moving it |
| `src/reads.js` | What jobs, contracts, market orders, wallets and colonies share: who to read them for, and what stands in the way |
| `src/names.js` | Names of places and characters |
| `src/schedule.js` | Runs the background jobs and knows when each is next |
| `src/accounts.js`, `src/sso.js` | EVE login, and who can see what |
| `src/server.js`, `public/` | Web API and pages |
