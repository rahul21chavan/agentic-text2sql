/**
 * The shop's metric definitions. Both the SQL generator and the ground truth
 * use these, so "revenue" means the same thing to the model and to the grader.
 */
export const BUSINESS_RULES = `Business definitions for Trailhead Outfitters (an outdoor-gear shop):
- A "sale" or "sales order" is an order whose status is 'delivered' or 'shipped'. Cancelled and returned orders are not sales.
- Revenue = SUM(order_items.quantity * order_items.unit_price * (1 - order_items.discount)) over sales orders only.
- Profit = SUM(order_items.quantity * (order_items.unit_price * (1 - order_items.discount) - products.unit_cost)) over sales orders only.
- "Units sold" = SUM(order_items.quantity) over sales orders only.
- Order counts by status, channel or customer include every order unless the question says "sales".
- Dates are TEXT in 'YYYY-MM-DD' format. Use strftime('%Y-%m', col) for months. The data covers 2025-01-01 to 2026-06-30.
- A customer's name is first_name || ' ' || last_name.
- products.is_active is 1 for active products and 0 for discontinued ones.
- Round money, averages and percentages to 2 decimals with ROUND(x, 2). Percentages are 0-100, not 0-1.`;
