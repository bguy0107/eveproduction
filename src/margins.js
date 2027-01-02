// Units a day. Below this, what someone buys would take too long to sell again.
const MIN_DAILY_SALES = 1;

/**
 * What it takes to buy an item with a buy order and sell it again with a sell order. Placing either costs a broker fee,
 * and a sale is taxed too. The margin is what is left, as a share of what buying cost.
 */
export function tradeMargin({ buy, sell }, { salesTax, brokerFee }) {
  const cost = buy * (1 + brokerFee / 100);
  const profit = sell * (1 - (salesTax + brokerFee) / 100) - cost;
  return { profit, margin: profit / cost * 100 };
}

/**
 * What building one costs, when that is less than the highest buy order. Null when it isn't, or when it can't be told
 * because a material or the blueprint copy has no price.
 */
export function cheaperBuild(recipe, calculator, buy) {
  if (!recipe) return null;
  const { buildCost, blueprint } = calculator.evaluate(recipe);
  if (buildCost === null || blueprint.unknown || buildCost >= buy) return null;
  return { cost: buildCost, blueprint: blueprint.source, blueprintId: recipe.blueprintId };
}

/**
 * One row for each item with both a buy and a sell order at a station that is known to sell often enough.
 * prices, settings: the best prices there, and the fees. calculator: for build costs, which always count with Jita's prices
 * traded: how each item traded, from compare(). Items that aren't in it are left out.
 * ordered: the items this person already has a buy or sell order for at that station
 */
export function marginRows(data, prices, traded, settings, calculator, ordered = new Set()) {
  const rows = [];
  for (const [typeId, { dailyVolume }] of traded) {
    const { buy, sell } = prices.get(typeId) ?? {};
    if (!buy || !sell || dailyVolume === null || dailyVolume < MIN_DAILY_SALES) continue;
    const { name, group } = data.types.get(typeId) ?? {};
    if (!name) continue;
    rows.push({ typeId, name, group, buy, sell, ...tradeMargin({ buy, sell }, settings), dailyVolume, ordered: ordered.has(typeId),
      build: cheaperBuild(data.recipeByProduct.get(typeId), calculator, buy) });
  }
  return rows.sort((a, b) => b.margin - a.margin);
}
