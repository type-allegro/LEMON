// Amounts are numbers of the currency unit, shown with two decimals.
function formatAmount(amount) {
  return (Math.round(amount * 100) / 100).toFixed(2);
}

module.exports = { formatAmount };
