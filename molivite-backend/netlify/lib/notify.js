/**
 * Emails the shop owner when an order is paid, so a label can be bought in
 * Shippo. Sent through Resend (https://resend.com/docs/api-reference/emails/send-email).
 *
 * Needs RESEND_API_KEY in the Netlify environment; without it this is a no-op.
 *   ORDER_EMAIL_TO    where the alert goes (default: the Gatus mailbox)
 *   ORDER_EMAIL_FROM  sender. The default resend.dev sender can only reach the
 *                     email address that owns the Resend account; a sender on a
 *                     verified domain can reach anyone.
 */
import { shippingFrom, itemFor, bottlesIn } from './shippo.js';

const API = 'https://api.resend.com/emails';
const SHIPPO_ORDERS = 'https://apps.goshippo.com/orders';

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** The alert as { subject, text, html }. Pure, so it can be tested without sending. */
export function orderEmail(session, shippo = null) {
  const ship = shippingFrom(session);
  const a = ship?.address ?? {};
  const item = itemFor(session);
  const bottles = bottlesIn(session);
  const total = `$${((session.amount_total ?? 0) / 100).toFixed(2)} ${(session.currency || 'usd').toUpperCase()}`;
  const name = ship?.name || session.customer_details?.name || 'Customer';
  const address = [a.line1, a.line2, [a.city, a.state, a.postal_code].filter(Boolean).join(', '), a.country].filter(Boolean);
  const inShippo = shippo?.ok
    ? 'This order is in Shippo, ready for a label.'
    : `This order did NOT reach Shippo (${shippo?.reason ?? 'not sent'}). Enter it in Shippo by hand.`;
  const rows = [
    ['Item', `${item.title} x ${item.quantity} (${bottles} bottle${bottles === 1 ? '' : 's'})`],
    ['Paid', total],
    ['Ship to', [name, ...address].join('\n')],
    ['Buyer email', session.customer_details?.email || 'not given'],
    ['Buyer phone', session.customer_details?.phone || 'not given'],
    ['Order reference', session.id],
  ];
  const subject = `New MoLivite order: ${name}, ${item.title.replace('MoLivite — ', '')}, ${total}`;
  const text = [...rows.map(([k, v]) => `${k}:\n${v}`), inShippo, `Buy the label: ${SHIPPO_ORDERS}`].join('\n\n');
  const html =
    `<div style="font-family:Arial,sans-serif;font-size:15px;color:#1a1a1a;max-width:560px">` +
    `<h2 style="margin:0 0 12px">New MoLivite order</h2>` +
    `<table cellpadding="6" style="border-collapse:collapse">` +
    rows.map(([k, v]) => `<tr><td valign="top" style="color:#666;white-space:nowrap">${esc(k)}</td><td>${esc(v).replace(/\n/g, '<br>')}</td></tr>`).join('') +
    `</table><p>${esc(inShippo)}</p>` +
    `<p><a href="${SHIPPO_ORDERS}" style="background:#1d4d3a;color:#fff;padding:10px 18px;border-radius:6px;text-decoration:none">Buy the shipping label in Shippo</a></p></div>`;
  return { subject, text, html };
}

/**
 * @returns {Promise<{ok: boolean, reason?: string, status?: number, id?: string|null, detail?: unknown}>}
 */
export async function sendOrderEmail(session, shippo = null, { retry = false } = {}) {
  const key = process.env.RESEND_API_KEY;
  if (!key) return { ok: false, reason: 'no-key' };
  const body = {
    from: process.env.ORDER_EMAIL_FROM || 'MoLivite Orders <onboarding@resend.dev>',
    to: [process.env.ORDER_EMAIL_TO || 'gatuspharmallc@gmail.com'],
    ...orderEmail(session, shippo),
  };
  const headers = { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' };
  // Stripe can deliver the same event twice; the key stops a second email (kept 24 h by Resend).
  if (!retry) headers['Idempotency-Key'] = `order-${session.id}`;
  try {
    const res = await fetch(API, { method: 'POST', headers, body: JSON.stringify(body) });
    const text = await res.text();
    let data;
    try { data = JSON.parse(text); } catch { data = text.slice(0, 500); }
    if (!res.ok) return { ok: false, reason: 'resend-rejected', status: res.status, detail: data };
    return { ok: true, status: res.status, id: data?.id ?? null };
  } catch (err) {
    return { ok: false, reason: 'network', detail: String(err?.message ?? err) };
  }
}

/** Never throws: an email failure must not stop an order being fulfilled. */
export async function notifyOwner(session, shippo = null) {
  const out = await sendOrderEmail(session, shippo);
  if (out.ok) console.log('order email sent', out.id, 'for', session.id);
  else if (out.reason !== 'no-key') console.error('order email failed', session.id, out.status ?? '', JSON.stringify(out.detail ?? out.reason));
  return out;
}
