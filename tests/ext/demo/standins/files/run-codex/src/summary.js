// One row per customer: how many orders and how much in total.
export function toSummary(orders) {
  const totals = new Map();
  for (const order of orders) {
    const total = totals.get(order.customer) ?? { orders: 0, cents: 0 };
    total.orders += 1;
    total.cents += order.amountCents;
    totals.set(order.customer, total);
  }
  return [...totals].map(([customer, total]) => ({
    customer,
    orders: total.orders,
    amount: (total.cents / 100).toFixed(2),
  }));
}
