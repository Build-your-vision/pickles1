// Mirrors backend/utils/shipping.js for display purposes before checkout.
// The backend recomputes this independently and is the authoritative
// charge — this copy only drives what the customer sees in the cart.
//
// Rule: courier charge is ₹40 per kg (total order weight, rounded up to the
// next whole kg). Orders with an items total above ₹3000 ship free.
export const FREE_SHIPPING_THRESHOLD = 3000;
export const SHIPPING_FEE_PER_KG = 40;
export const EXPECTED_DELIVERY_TEXT = 'Expected delivery in 4-5 days based on your order';

const UNIT_WEIGHT_KG = {
  '100g': 0.1,
  '250g': 0.25,
  '500g': 0.5,
  '1kg': 1
};

// items: cart lines shaped like { unit, quantity, ... }
export const calculateTotalWeightKg = (items) =>
  (items || []).reduce(
    (sum, item) => sum + (UNIT_WEIGHT_KG[item.unit] || 0) * (Number(item.quantity) || 0),
    0
  );

export const calculateShippingFee = (itemsTotal, items) => {
  if (!items || items.length === 0) return 0;
  if (itemsTotal > FREE_SHIPPING_THRESHOLD) return 0;
  const weightKg = Math.round(calculateTotalWeightKg(items) * 1000) / 1000;
  return Math.max(1, Math.ceil(weightKg)) * SHIPPING_FEE_PER_KG;
};
