import test from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { PGlite } from '@electric-sql/pglite'
import nodemailer from 'nodemailer'
import Stripe from 'stripe'
import { createApp } from '../server/app.js'
import { setup, database } from '../server/db.js'
import { receiptWorker } from '../server/receipts.js'
import { sandboxClient } from '../server/payments.js'

const random=()=>randomBytes(32).toString('hex')

test('only sandbox secret keys enable checkout, including temporary CLI keys',()=>{
  const signingSecret='whsec_'+random()
  for (const prefix of ['sk_test_', 'rk_test_', 'rkcs_test_']) {
    const key=prefix+random()
    assert.ok(sandboxClient(key,signingSecret).checkout.sessions)
    assert.equal(sandboxClient(key,undefined),null)
  }
  for (const prefix of ['sk_live_', 'rk_live_', 'rkcs_live_', 'pk_test_', 'other_'])
    assert.throws(()=>sandboxClient(prefix+random(),signingSecret),/Only Stripe sandbox/)
  assert.equal(sandboxClient('',signingSecret),null)
})

test('VaultPay API',async t=>{
  const db=process.env.TEST_DATABASE_URL?database(process.env.TEST_DATABASE_URL):new PGlite()
  t.after(()=>db.close?db.close():db.end())
  const env={ADMIN_PASSWORD:random(), CLIENT_PASSWORD:random(), ATLAS_PASSWORD:random()}
  await setup(db,env)
  const stripe=new Stripe('sk_test_'+random())
  const webhookSecret='whsec_'+random()
  const sessions=[]
  let expired=false
  stripe.checkout.sessions.create=async (input,options)=>{
    assert.deepEqual(input.allowed_payment_method_types,['card'])
    assert.equal('payment_method_types' in input,false)
    assert.equal(input.line_items[0].price_data.unit_amount,1234567)
    assert.match(options.idempotencyKey,/^vaultpay-/)
    const session={...input,object:'checkout.session',id:'cs_test_'+random(),livemode:false,
      url:'https://checkout.stripe.com/test/'+random(),status:'open'}
    await new Promise(r=>setTimeout(r,40))
    sessions.push(session)
    return session
  }
  stripe.checkout.sessions.retrieve=async id=>{
    const s=sessions.find(s=>s.id===id)
    return expired?{...s,status:'expired'}:s
  }
  const mail=[]
  const transport=nodemailer.createTransport({streamTransport:true,buffer:true})
  const worker=receiptWorker(db,{async sendMail(opts){
    mail.push(await transport.sendMail(opts))
  }},'billing@nexus.example')
  let work
  const app=createApp({db,secret:random(),origin:'http://localhost',stripe,webhookSecret,
    deliver:id=>work=worker.deliver(id)})
  const server=app.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(()=>server.close())
  const api=(path,cookie='',body,more={})=>fetch('http://127.0.0.1:'+server.address().port+path,{
    headers:{cookie,'content-type':'application/json',...more},redirect:'manual',
    ...(body!==undefined?{method:'POST',body:JSON.stringify(body)}:{})
  })
  async function login(email,password){
    const res=await api('/api/login','',{email,password})
    assert.equal(res.status,200)
    assert.match(res.headers.get('set-cookie'),/HttpOnly/)
    return res.headers.get('set-cookie').split(';')[0]
  }
  const admin=await login('admin@nexus.example',env.ADMIN_PASSWORD)
  const other=await login('billing@atlas.example',env.ATLAS_PASSWORD)
  const account=await (await api('/api/admin/clients',admin,{name:'Northwind Co',email:'demo@example.org'})).json()
  const client=await login(account.email,account.initial)
  const data={clientId:account.id,cents:1234567,due:'2099-11-30',description:'Systems review',requestId:randomUUID()}
  const bill=await (await api('/api/admin/invoices',admin,data)).json()
  const path='/api/invoices/'+bill.id
  await t.test('anonymous, revoked, wrong role, cross-site and client promotion requests fail',async()=>{
    assert.equal((await api(path)).status,401)
    assert.equal((await api('/api/admin/clients',other)).status,403)
    assert.equal((await api('/api/admin/invoices',other,data)).status,403)
    assert.equal((await api('/admin/dashboard',client)).headers.get('location'),'/403')
    assert.equal((await api('/api/logout',client,{},{origin:'https://unrelated.example'})).status,403)
    assert.equal((await api('/api/admin/clients',admin,{name:'Aaa',email:'a@example.org',role:'Admin'})).status,400)
    const extra=await login(account.email,account.initial)
    assert.equal((await api('/api/logout',extra,{})).status,204)
    assert.equal((await api(path,extra)).status,401)
  })
  await t.test('admin invoice retries, invalid data and list isolation',async()=>{
    assert.equal((await (await api('/api/admin/invoices',admin,data)).json()).id,bill.id)
    for(const invalid of [{cents:1.23},{status:'Paid'},{due:'2026-02-31'},{cents:-500}])
      assert.equal((await api('/api/admin/invoices',admin,{...data,...invalid})).status,400)
    assert.deepEqual(await (await api('/api/invoices',other)).json(),[])
    assert.equal((await (await api('/api/invoices',client)).json()).length,1)
  })
  await t.test('ownership applies to detail, PDF and checkout',async()=>{
    assert.equal((await api(path,other)).status,403)
    assert.equal((await api(path+'/pdf',other)).status,403)
    assert.equal((await api(path+'/checkout',other,{})).status,403)
    assert.equal((await api(path+'/checkout',admin,{})).status,403)
    const pdf=await api(path+'/pdf',client)
    assert.match(pdf.headers.get('content-disposition'),/attachment/)
    assert.equal(Buffer.from(await pdf.arrayBuffer()).subarray(0,4).toString(),'%PDF')
  })
  await t.test('concurrent pay clicks share one session and only expired sessions are replaced',async()=>{
    assert.equal((await api(path+'/checkout',client,{cents:50})).status,400)
    const urls=await Promise.all([1,2,3].map(async()=> (await (await api(path+'/checkout',client,{})).json()).url))
    assert.equal(new Set(urls).size,1)
    assert.equal(sessions.length,1)
    expired=true
    assert.equal((await api(path+'/checkout',client,{})).status,200)
    assert.equal(sessions.length,2)
  })
  const s={...sessions.at(-1),status:'complete',currency:'usd',amount_total:data.cents,
    payment_status:'paid',payment_intent:'pi_'+random()}
  function post(session,key=webhookSecret,id='evt_test') {
    const event={id,livemode:false,type:'checkout.session.completed',data:{object:session}}
    const signature=stripe.webhooks.generateTestHeaderString({payload:JSON.stringify(event),secret:key})
    return api('/api/webhooks/stripe','',event,{'stripe-signature':signature})
  }
  await t.test('untrusted, mismatched, unpaid and superseded events cannot settle an invoice',async()=>{
    assert.equal((await post(s,random())).status,400)
    for (const change of [{livemode:true},{amount_total:50},{currency:'eur'},{payment_status:'unpaid'},
      {id:sessions[0].id},{metadata:{...s.metadata,clientId:randomUUID()}}])
      assert.equal((await post({...s,...change})).status,400)
    assert.equal((await (await api(path+'?checkout=returned',client)).json()).status,'Outstanding')
  })
  await t.test('valid signature settles exactly once, stores receipt and mails the registered address',async()=>{
    const responses=await Promise.all([post(s),post(s),post(s,webhookSecret,'evt_other')])
    for(const res of responses) assert.equal(res.status,200)
    await work
    await worker.retry()
    assert.equal(mail.length,1)
    assert.deepEqual(mail[0].envelope.to,[account.email])
    assert.match(mail[0].message.toString(),/application\/pdf/)
    const pdf=await api(path+'/pdf',client)
    assert.match(pdf.headers.get('content-disposition'),/receipt.pdf/)
    const bytes=Buffer.from(await pdf.arrayBuffer())
    assert.ok(mail[0].message.toString().replace(/\s/g,'').includes(bytes.toString('base64')))
    assert.equal((await (await api(path,client)).json()).status,'Paid')
    assert.equal((await api(path+'/checkout',client,{})).status,409)
    assert.equal((await api(path+'/pdf',other)).status,403)
  })
  await t.test('a demo reset is atomic, revokes only demo sessions and runs once',async()=>{
    const next={ADMIN_PASSWORD:random(), CLIENT_PASSWORD:random(), ATLAS_PASSWORD:random(), DEMO_RESET_ID:randomUUID()}
    const meridian=await login('billing@meridian.example',env.CLIENT_PASSWORD)
    const adminId=(await (await api('/api/me',admin)).json()).id
    await assert.rejects(setup(db,{...next,ATLAS_PASSWORD:''}),/three distinct passwords/)
    assert.equal((await api('/api/me',admin)).status,200)
    await setup(db,next)
    for (const cookie of [admin,meridian,other])
      assert.equal((await api('/api/me',cookie)).status,401)
    assert.equal((await api(path,client)).status,200)
    const fresh=await login('  ADMIN@NEXUS.EXAMPLE  ',next.ADMIN_PASSWORD)
    assert.equal((await (await api('/api/me',fresh)).json()).id,adminId)
    await login('billing@meridian.example',next.CLIENT_PASSWORD)
    await login('billing@atlas.example',next.ATLAS_PASSWORD)
    const replacement=random()
    assert.equal((await api('/api/password',fresh,{current:next.ADMIN_PASSWORD,replacement})).status,204)
    await setup(db,next)
    assert.equal((await api('/api/login','',{email:'admin@nexus.example',password:next.ADMIN_PASSWORD})).status,401)
    const changed=await login('admin@nexus.example',replacement)
    assert.equal((await api(path,changed)).status,200)
  })
})
