// Keeps the orders of a range of days, both ends included. Dates are YYYY-MM-DD.
const DAY = /^\d{4}-\d{2}-\d{2}$/;

export function inRange(orders, since, until) {
  for (const day of [since, until])
    if (day !== undefined && (!DAY.test(day) || Number.isNaN(Date.parse(day))))
      throw new Error("Not a date: " + day);
  return orders.filter(
    (order) =>
      (since === undefined || order.date >= since) && (until === undefined || order.date <= until),
  );
}
