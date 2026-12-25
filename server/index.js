import Stripe from 'stripe'
import { database, setup } from './db.js'
import { createApp } from './app.js'
import { mailer, receiptWorker } from './receipts.js'

const env=process.env
const port=Number(env.PORT || 3000)
const origin=env.APP_URL || env.RENDER_EXTERNAL_URL || 'http://localhost:'+port
if (env.NODE_ENV==='production' && !origin.startsWith('https://')) throw Error('Public HTTPS URL required')
if (env.STRIPE_SECRET_KEY && !/^(sk|rk)_test_/.test(env.STRIPE_SECRET_KEY))
  throw Error('Only Stripe sandbox keys are accepted')
const webhookSecret=env.STRIPE_WEBHOOK_SECRET
const stripe=env.STRIPE_SECRET_KEY && webhookSecret?.startsWith('whsec_')
  ? new Stripe(env.STRIPE_SECRET_KEY,{maxNetworkRetries:1,timeout:10000}) : null
const db=database(env.DATABASE_URL)
await setup(db,env)
const mail=mailer(env)
const worker=receiptWorker(db,mail,env.MAIL_FROM)
const app=createApp({db,stripe,webhookSecret,deliver:worker.deliver,
  origin:new URL(origin).origin,secret:env.JWT_SECRET,mailEnabled:!!mail,proxy:!!env.RENDER})
const server=app.listen(port,'0.0.0.0',()=>{
  console.info('VaultPay ready · Stripe test checkout '+(stripe?'configured':'disabled')+' · mail '+(mail?'configured':'paused'))
})
const timer=setInterval(worker.retry,60000)
void worker.retry()
process.on('SIGTERM',()=>{
  clearInterval(timer)
  server.close(()=>db.end())
})
