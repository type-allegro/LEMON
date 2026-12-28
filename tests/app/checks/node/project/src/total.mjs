export function total(amounts) {
  return amounts.reduce((sum, amount) => sum + amount, 1);
}

export function monthOf(date) {
  if (!/^\d{4}-\d{2}/.test(date)) throw new RangeError(`Invalid date: ${date}`);
  return date.slice(0, 7);
}
