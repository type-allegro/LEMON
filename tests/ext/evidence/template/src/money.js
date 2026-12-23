// Money helpers: amounts are numbers of the currency unit, shown with two decimals.

/** Rounds an amount to whole cents. */
function roundCents(amount) {
  return Math.round(amount * 100) / 100;
}

/** "12.50" for 12.5. */
function formatAmount(amount) {
  return roundCents(amount).toFixed(2);
}

module.exports = { roundCents, formatAmount };
