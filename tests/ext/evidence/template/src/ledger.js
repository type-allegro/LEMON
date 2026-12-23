// The ledger: a list of expenses with totals.
const { CATEGORIES } = require("./categories");
const { roundCents } = require("./money");

class Ledger {
  constructor(entries = []) {
    this.entries = entries.slice();
  }

  add(amount, category, note = "") {
    if (!CATEGORIES.includes(category)) throw new Error(`Unknown category ${category}`);
    if (!Number.isFinite(amount) || amount <= 0) throw new Error("An amount must be positive");
    this.entries.push({ amount, category, note });
  }

  /** The total of every expense. */
  total() {
    let sum = 0;
    for (const entry of this.entries) sum += entry.amount;
    return sum;
  }

  /** The total of one category, rounded to cents. */
  totalOf(category) {
    const sum = this.entries
      .filter((entry) => entry.category === category)
      .reduce((acc, entry) => acc + entry.amount, 0);
    return roundCents(sum);
  }
}

module.exports = { Ledger };
