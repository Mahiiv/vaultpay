import express from 'express'
import helmet from 'helmet'
import cookieParser from 'cookie-parser'
import jwt from 'jsonwebtoken'
import { randomUUID, randomBytes } from 'node:crypto'
import { rateLimit } from 'express-rate-limit'
import { z } from 'zod'
import { hash, matches, invoiceQuery, error, today } from './db.js'
import { makePDF } from './receipts.js'
import { checkout, webhook } from './payments.js'

const email=z.string().trim().toLowerCase().pipe(z.email().max(150))
const password=z.string().min(1).max(180)
const printable=max=>z.string().trim().min(2).max(max).regex(/^[ -~\u00c0-\u00ff]+$/)
const clientForm=z.strictObject({name:printable(60),email})
const invoiceForm=z.strictObject({
  clientId:z.uuid(), description:printable(155), requestId:z.uuid(),
  cents:z.int().min(50).max(99999999), due:z.iso.date().refine(day=>day>=today())
})
const loginForm=z.strictObject({email,password})
const deny=()=>error(403,'Access denied.')
const fields='id,name,email,role'

export function createApp({db,secret,origin,proxy=false,stripe,webhookSecret,deliver,mailEnabled=false}) {
  if (!secret || secret.length<32) throw Error('JWT_SECRET must be at least 32 characters')
  const app=express()
  if (proxy) app.set('trust proxy',1)
  const secure=origin.startsWith('https:')
  const cookie=secure?'__Host-vaultpay':'vaultpay'
  const options={httpOnly:true,secure,sameSite:'lax',path:'/'}
  const audience='vaultpay-web', issuer='vaultpay-api'
  app.disable('x-powered-by')
  app.use(helmet({contentSecurityPolicy:{directives:{
    'default-src':["'self'"], 'style-src':["'self'"], 'frame-ancestors':["'none'"],
    'script-src':["'self'"], 'upgrade-insecure-requests':secure?[]:null
  }}}))
  app.get('/healthz',async (_req,res)=>{
    await db.query('SELECT 1')
    res.sendStatus(200)
  })
  app.use(express.static('dist',{index:false,redirect:false}))
  app.use((_req,res,next)=>{res.set('Cache-Control','private, no-store'); next()})
  // The exact bytes are required for Stripe signature verification.
  app.post('/api/webhooks/stripe',express.raw({type:'application/json',limit:'256kb'}),
    webhook({db,stripe,webhookSecret,deliver}))
  app.use(cookieParser())
  app.use('/api',(req,res,next)=>{
    if (req.method==='POST' && (!req.is('application/json') ||
        (req.headers.origin && req.headers.origin!==origin) || req.get('sec-fetch-site')==='cross-site'))
      throw deny()
    next()
  }, express.json({limit:'12kb'}))

  const dummyHash=hash(randomBytes(24).toString('hex'))
  const limiter=rateLimit({windowMs:600000,limit:20,standardHeaders:'draft-8',legacyHeaders:false,
    message:{message:'Too many sign-in attempts. Try again in 10 minutes.'},skipSuccessfulRequests:true})
  app.post('/api/login',limiter,async(req,res)=>{
    const body=loginForm.parse(req.body)
    const {rows:[account]}=await db.query('SELECT * FROM accounts WHERE email=$1',[body.email])
    if (!await matches(body.password,account?.password_hash || await dummyHash) || !account)
      throw error(401,'Incorrect email or password.')
    const jti=randomUUID()
    // If a reset happened while checking the password, discard this login.
    const session=await db.query(`INSERT INTO sessions(id,owner_id,expires)
      SELECT $1,id,now()+interval '1 hour' FROM accounts WHERE id=$2 AND password_hash=$3
      FOR SHARE RETURNING id`,[jti,account.id,account.password_hash])
    if (!session.rows.length) throw error(401,'Please sign in again.')
    const token=jwt.sign({sub:account.id,jti},secret,{issuer,audience,algorithm:'HS256',expiresIn:'1h'})
    res.cookie(cookie,token,{...options,maxAge:3600000})
    res.json({role:account.role})
  })

  async function identify(req,res,next) {
    const token=req.get('authorization')?.match(/^Bearer (\S+)$/i)?.[1] || req.cookies[cookie]
    if (token) {
      let claims
      try { claims=jwt.verify(token,secret,{algorithms:['HS256'],issuer,audience}) }
      catch { return next() }
      const {rows:[user]}=await db.query(`
        SELECT a.id,a.email,a.role,a.name FROM accounts a JOIN sessions s ON s.owner_id=a.id
        WHERE s.id=$1 AND a.id=$2 AND s.expires>now()`,[claims.jti,claims.sub])
      req.user=user
      req.sessionId=claims.jti
    }
    next()
  }
  app.use(identify)
  app.use('/api',(req,res,next)=>{
    if (!req.user) throw error(401,'Please sign in again.')
    next()
  })
  const role=expected=>(req,res,next)=>{
    if (req.user.role!==expected) throw deny()
    next()
  }
  app.use('/api/admin',role('Admin'))
  app.get('/api/me',(req,res)=>res.json({...req.user,today:today(),checkout:!!stripe,
    mail:mailEnabled}))
  app.post('/api/logout',async(req,res)=>{
    await db.query('DELETE FROM sessions WHERE id=$1',[req.sessionId])
    res.clearCookie(cookie,options).sendStatus(204)
  })
  app.post('/api/password',limiter,async(req,res)=>{
    const input=z.strictObject({current:password,replacement:password.min(12)}).parse(req.body)
    const {rows:[user]}=await db.query('SELECT password_hash FROM accounts WHERE id=$1',[req.user.id])
    if (!await matches(input.current,user.password_hash)) throw error(400,'Current password is incorrect.')
    const newHash=await hash(input.replacement)
    await db.transaction(async tx=>{
      await tx.query('UPDATE accounts SET password_hash=$1 WHERE id=$2',[newHash,req.user.id])
      await tx.query('DELETE FROM sessions WHERE owner_id=$1',[req.user.id])
    })
    res.clearCookie(cookie,options).sendStatus(204)
  })
  app.get('/api/admin/clients',async(req,res)=>{
    const {rows}=await db.query(`SELECT ${fields} FROM accounts WHERE role='Client' ORDER BY name`)
    res.json(rows)
  })
  app.post('/api/admin/clients',async(req,res)=>{
    const data=clientForm.parse(req.body)
    const initial=randomBytes(18).toString('base64url')
    const {rows:[user]}=await db.query(`INSERT INTO accounts(name,email,role,password_hash)
      VALUES($1,$2,'Client',$3) ON CONFLICT DO NOTHING RETURNING ${fields}`,
      [data.name,data.email,await hash(initial)])
    if (!user) throw error(409,'That email is already registered.')
    res.status(201).json({...user,initial})
  })
  app.post('/api/admin/invoices',async(req,res)=>{
    const {clientId,description,cents,due,requestId}=invoiceForm.parse(req.body)
    const {rows:[bill]}=await db.query(`INSERT INTO invoices(client_id,description,cents,due,request_id)
      SELECT id,$2,$3,$4,$5 FROM accounts WHERE id=$1 AND role='Client'
      ON CONFLICT(request_id) DO UPDATE SET request_id=excluded.request_id
      WHERE invoices.client_id=excluded.client_id AND invoices.description=excluded.description
        AND invoices.cents=excluded.cents AND invoices.due=excluded.due RETURNING id,number`,
      [clientId,description,cents,due,requestId])
    if (!bill) throw error(409,'Choose a valid client or start a new invoice.')
    res.status(201).json(bill)
  })
  app.get('/api/invoices',async(req,res)=>{
    const admin=req.user.role==='Admin'
    const {rows}=await db.query(invoiceQuery+(admin?'':' WHERE i.client_id=$1')+' ORDER BY i.number DESC',
      admin?[]:[req.user.id])
    res.json(rows)
  })
  // All detail, checkout and document handlers share the same ownership gate.
  app.use('/api/invoices/:id',async(req,res,next)=>{
    if (!z.uuid().safeParse(req.params.id).success) throw deny()
    const admin=req.user.role==='Admin'
    const {rows:[bill]}=await db.query(invoiceQuery+' WHERE i.id=$1'+(admin?'':' AND i.client_id=$2'),
      admin?[req.params.id]:[req.params.id,req.user.id])
    if (!bill) throw deny()
    req.bill=bill
    next()
  })
  app.get('/api/invoices/:id',(req,res)=>res.json(req.bill))
  app.get('/api/invoices/:id/pdf',async(req,res)=>{
    const bill=req.bill
    let pdf
    if (bill.status==='Paid') {
      const {rows:[file]}=await db.query('SELECT pdf FROM receipts WHERE invoice_id=$1',[bill.id])
      if (!file?.pdf) throw error(409,'Preparing your receipt. Please try again shortly.')
      pdf=Buffer.from(file.pdf)
    } else pdf=await makePDF(bill)
    res.attachment('INV-'+bill.number+(bill.status==='Paid'?'-receipt':'')+'.pdf').send(pdf)
  })
  app.post('/api/invoices/:id/checkout',role('Client'),async(req,res)=>{
    z.strictObject({}).parse(req.body)
    const url=await checkout(db,stripe,origin,req.bill.id,req.user.id)
    res.json({url})
  })
  app.use('/api',(_req,res)=>res.status(404).json({message:'Endpoint not found.'}))
  const page=(req,res)=>res.sendFile('index.html',{root:'dist',cacheControl:false})
  app.get('/403',(req,res)=>page(req,res.status(403)))
  app.use(['/admin','/client'],(req,res,next)=>{
    if (!req.user) return res.redirect('/login')
    if (req.user.role.toLowerCase()!==req.baseUrl.toLowerCase().slice(1)) return res.redirect('/403')
    next()
  })
  app.get(['/', '/login','/admin/dashboard','/admin/clients','/client/dashboard','/invoices','/invoices/:id'],page)
  app.use((err,req,res,next)=>{
    if (res.headersSent) return next(err)
    if (err.safe) return res.status(err.status).json({message:err.message})
    if (err instanceof z.ZodError || [400,413,415].includes(err.status))
      return res.status(400).json({message:'Check your entries and try again.'})
    console.error('Request failed',err.type?.startsWith('Stripe')?'at Stripe':'on server')
    res.status(503).json({message:'Service temporarily unavailable. Please try again.'})
  })
  return app
}
