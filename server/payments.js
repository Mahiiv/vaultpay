import { error } from './db.js'
import Stripe from 'stripe'

export function sandboxClient(key, signingSecret) {
  // The CLI also issues short-lived keys for claimable sandboxes.
  if (key && !/^(?:sk|rk|rkcs)_test_[A-Za-z0-9]+$/.test(key))
    throw Error('Only Stripe sandbox keys are accepted')
  if (!key || !signingSecret?.startsWith('whsec_') || signingSecret.length <= 6) return null
  return new Stripe(key, {maxNetworkRetries:1,timeout:10000})
}

// The row lock covers session lookup and creation across tabs and processes.
// Use the same Stripe key even if the process dies before committing the ID.
export async function checkout(db, stripe, origin, invoiceId, clientId) {
  if (!stripe) throw error(503,'Stripe test checkout is not configured yet.')
  return db.transaction(async tx => {
    const {rows:[bill]} = await tx.query(`
      SELECT i.*, a.email FROM invoices i JOIN accounts a ON a.id=i.client_id
      WHERE i.id=$1 AND i.client_id=$2 FOR UPDATE OF i`, [invoiceId,clientId])
    if (!bill) throw error(403,'Access denied.')
    if (bill.status==='Paid') throw error(409,'This invoice has already been paid.')
    const sessions = stripe.checkout.sessions
    if (bill.stripe_session) {
      const previous = await sessions.retrieve(bill.stripe_session)
      if (previous.status==='open' && previous.url) return previous.url
      if (previous.status!=='expired') throw error(409,'Payment confirmation is pending. Refresh in a moment.')
      bill.attempt++
    }
    const path = origin + '/invoices/' + bill.id
    const session = await sessions.create({
      mode:'payment', allowed_payment_method_types:['card'], customer_email:bill.email,
      client_reference_id:bill.id,
      metadata:{ invoiceId:bill.id, clientId, attempt:String(bill.attempt) },
      line_items:[{ quantity:1, price_data:{
        currency:'usd', unit_amount:bill.cents,
        product_data:{ name:'Nexus Corporate Services · INV-' + bill.number, description:bill.description }
      }}],
      success_url:path+'?checkout=returned', cancel_url:path+'?checkout=cancelled'
    }, { idempotencyKey:'vaultpay-'+bill.id+'-'+bill.attempt })
    if (!session.url || session.livemode !== false) throw error(502,'Checkout is unavailable.')
    await tx.query('UPDATE invoices SET stripe_session=$1, attempt=$2 WHERE id=$3',
      [session.id,bill.attempt,bill.id])
    return session.url
  })
}

export function webhook({db,stripe,webhookSecret,deliver}) {
  return async (req,res) => {
    if (!stripe || !webhookSecret) return res.sendStatus(503)
    let event
    try {
      event = stripe.webhooks.constructEvent(req.body,req.get('stripe-signature'),webhookSecret)
    } catch { return res.status(400).send('Invalid signature') }
    if (!['checkout.session.completed','checkout.session.async_payment_succeeded'].includes(event.type))
      return res.sendStatus(200)
    const s = event.data.object
    if (event.livemode !== false || s.livemode !== false || s.object!=='checkout.session' ||
        s.mode!=='payment' || s.status!=='complete' || s.payment_status!=='paid' ||
        typeof s.payment_intent!=='string' || !s.payment_intent || !s.id || !event.id)
      return res.sendStatus(400)
    const id = await db.transaction(async tx => {
      const {rows:[bill]} = await tx.query('SELECT * FROM invoices WHERE stripe_session=$1 FOR UPDATE',[s.id])
      if (!bill || s.metadata?.invoiceId!==bill.id || s.client_reference_id!==bill.id ||
          s.metadata.clientId!==bill.client_id || s.metadata.attempt!==String(bill.attempt) ||
          s.amount_total!==bill.cents || s.currency!=='usd')
        throw error(400,'Checkout does not match invoice.')
      if (bill.status==='Paid') {
        if (bill.payment_intent!==s.payment_intent) throw error(409,'Payment mismatch.')
        return null
      }
      await tx.query(`UPDATE invoices SET status='Paid', paid_at=now(), event_id=$1, payment_intent=$2
                      WHERE id=$3`,[event.id,s.payment_intent,bill.id])
      await tx.query('INSERT INTO receipts(invoice_id) VALUES($1)',[bill.id])
      console.info('Stripe signature and payment verified · INV-'+bill.number)
      return bill.id
    })
    res.sendStatus(200)
    if (id) void deliver(id)
  }
}
