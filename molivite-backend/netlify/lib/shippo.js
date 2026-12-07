/**
 * Hands a paid order to Shippo as an Order, so it appears in
 * apps.goshippo.com → Orders ready to buy a label. No label is bought here:
 * the parcel size, service and sender address are chosen in Shippo (its
 * default sender address and parcel templates apply), so nothing is spent
 * automatically.
 *
 * Needs SHIPPO_API_KEY in the Netlify environment; without it this is a no-op.
 */
const API = 'https://api.goshippo.com/orders/';

/** Stripe moved the shipping address under collected_information in newer API versions. */
export function shippingFrom(session) {
  const s = session.collected_information?.shipping_details ?? session.shipping_details ?? null;
  const address = s?.address ?? session.customer_details?.address ?? null;
  return address ? { name: s?.name ?? session.customer_details?.name ?? null, address } : null;
}

const NAMES = { 'molivite-1-month': '1-Month Supply', 'molivite-3-month': '3-Month Supply', 'molivite-6-month': '6-Month Supply' };

const BOTTLES = { 'molivite-1-month': 1, 'molivite-3-month': 3, 'molivite-6-month': 6 };

/** How many bottles the order holds: bundle size times quantity. */
export function bottlesIn(session) {
  return (BOTTLES[session.metadata?.product_id] ?? 1) * (Number(session.metadata?.quantity) || 1);
}

/** The one line item of a MoLivite order, as Shippo shows it. */
export function itemFor(session) {
  const id = session.metadata?.product_id ?? 'molivite-1-month';
  return { title: `MoLivite — ${NAMES[id] ?? id}`, sku: id, quantity: Number(session.metadata?.quantity) || 1 };
}

/**
 * Sends the order to Shippo and reports exactly what happened, so a failure
 * can be read by the owner instead of only living in a 24-hour function log.
 * @returns {Promise<{ok: boolean, reason?: string, status?: number, id?: string|null, detail?: unknown}>}
 */
export async function sendShippoOrder(session, item = itemFor(session)) {
  const key = process.env.SHIPPO_API_KEY;
  if (!key) return { ok: false, reason: 'no-key' };
  const ship = shippingFrom(session);
  if (!ship) return { ok: false, reason: 'no-shipping-address' };
  const currency = (session.currency || 'usd').toUpperCase();
  const total = ((session.amount_total ?? 0) / 100).toFixed(2);
  const a = ship.address;
  const body = {
    order_number: session.id,
    order_status: 'PAID',
    placed_at: new Date((session.created ?? Date.now() / 1000) * 1000).toISOString(),
    to_address: {
      name: ship.name || session.customer_details?.name || 'Customer',
      street1: a.line1,
      street2: a.line2 || '',
      city: a.city,
      state: a.state || '',
      zip: a.postal_code || '',
      country: a.country,
      email: session.customer_details?.email || '',
      phone: session.customer_details?.phone || '',
    },
    line_items: [
      { title: item.title, sku: item.sku || undefined, quantity: item.quantity || 1, total_price: total, currency },
    ],
    total_price: total,
    currency,
    // Shippo refuses an order without a weight. 5.4 oz per bottle is the owner's figure (2026-12-07;
    // the box is not included, so the weight is checked in Shippo before buying a label);
    // SHIPPO_OZ_PER_BOTTLE in Netlify overrides it.
    weight: String(bottlesIn(session) * (Number(process.env.SHIPPO_OZ_PER_BOTTLE) || 5.4)),
    weight_unit: 'oz',
  };
  try {
    const res = await fetch(API, {
      method: 'POST',
      headers: { Authorization: `ShippoToken ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const text = await res.text();
    let data;
    try { data = JSON.parse(text); } catch { data = text.slice(0, 500); }
    if (!res.ok) return { ok: false, reason: 'shippo-rejected', status: res.status, detail: data };
    return { ok: true, status: res.status, id: data?.object_id ?? null };
  } catch (err) {
    return { ok: false, reason: 'network', detail: String(err?.message ?? err) };
  }
}

/**
 * @param {object} session  paid Stripe Checkout Session
 * @param {{ title: string, sku?: string|null, quantity?: number }} [item]
 * @returns {Promise<string|null>} the Shippo order object_id, or null if skipped/failed
 */
export async function createShippoOrder(session, item) {
  const out = await sendShippoOrder(session, item);
  if (out.ok) {
    console.log('shippo order created', out.id, 'for', session.id);
    return out.id ?? null;
  }
  if (out.reason === 'no-key') return null;
  if (out.reason === 'no-shipping-address') console.warn('shippo: session has no shipping address; order not sent', session.id);
  else console.error('shippo order failed', session.id, out.status ?? '', JSON.stringify(out.detail ?? out.reason));
  return null;
}
