// Single source of truth for the shipping-fee rule (server side — this is
// what actually gets charged; the frontend copy in src/utils/shipping.js
// mirrors it only for display before checkout).
//
// Rule: courier charge is ₹40 per kg (total order weight, rounded up to the
// next whole kg). Orders with an items total above ₹3000 ship free.
const FREE_SHIPPING_THRESHOLD = 3000;
const SHIPPING_FEE_PER_KG = 40;

const UNIT_WEIGHT_KG = {
  '100g': 0.1,
  '250g': 0.25,
  '500g': 0.5,
  '1kg': 1
};

// items: [{ unit, quantity, price }]
function calculateTotalWeightKg(items) {
  return (items || []).reduce((sum, item) => {
    const unitWeight = UNIT_WEIGHT_KG[item.unit] || 0;
    return sum + unitWeight * (Number(item.quantity) || 0);
  }, 0);
}

function calculateItemsTotal(items) {
  return (items || []).reduce(
    (sum, item) => sum + (Number(item.price) || 0) * (Number(item.quantity) || 0),
    0
  );
}

function calculateShippingFee(items) {
  if (!items || items.length === 0) return 0;
  if (calculateItemsTotal(items) > FREE_SHIPPING_THRESHOLD) return 0;
  // Round to avoid float noise (e.g. 0.1 * 3) before taking the ceiling.
  const weightKg = Math.round(calculateTotalWeightKg(items) * 1000) / 1000;
  const billableKg = Math.max(1, Math.ceil(weightKg));
  return billableKg * SHIPPING_FEE_PER_KG;
}

module.exports = {
  calculateShippingFee,
  calculateTotalWeightKg,
  calculateItemsTotal,
  FREE_SHIPPING_THRESHOLD,
  SHIPPING_FEE_PER_KG
};
