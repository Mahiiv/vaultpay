import PDFDocument from 'pdfkit'
import nodemailer from 'nodemailer'
import { invoiceQuery } from './db.js'

const date = value => new Date(value).toLocaleDateString('en-US',{
  month:'short', day:'numeric', year:'numeric', timeZone:'America/New_York'
})
const usd = cents => (cents/100).toLocaleString('en-US',{style:'currency',currency:'USD'})
const ink='#14213c', muted='#566680', blue='#244eea', green='#087657'

export function makePDF(bill) {
  return new Promise((resolve,reject)=>{
    const paid = bill.status==='Paid'
    const doc = new PDFDocument({size:'LETTER',margin:0, info:{ Title:'Nexus · INV-'+bill.number }})
    const chunks=[]
    doc.on('data',c=>chunks.push(c)).on('error',reject).on('end',()=>resolve(Buffer.concat(chunks)))
    function label(value,x,y,size=11,color=ink,bold=false,width=510,align='left') {
      doc.fillColor(color).font(bold?'Helvetica-Bold':'Helvetica').fontSize(size)
        .text(value,x,y,{width,align,lineGap:3})
    }
    function rule(y) { doc.rect(48,y,516,1).fill('#dce2ee') }
    // Nexus monogram, drawn directly into the document.
    doc.roundedRect(48,47,38,38,9).fill(blue)
    doc.path('M58 76 L58 56 L76 76 L76 56').lineWidth(4).lineJoin('round').stroke('white')
    label('Nexus',96,48,18,ink,true)
    label('Corporate Services',96,70,10,muted)
    label('NEW YORK, NY   /   USA',348,61,10,muted,true,216,'right')
    rule(108)
    label(paid?'Payment receipt':'Invoice',48,139,30,ink,true)
    label('INV-'+bill.number,49,183,13,blue,true)
    if(paid){
      doc.save().rotate(-7,{origin:[509,168]}).lineWidth(2)
      doc.roundedRect(461,145,100,44,6).stroke(green)
      label('PAID',461,157,22,green,true,100,'center')
      doc.restore()
    }
    label('BILLED TO',48,242,10,muted,true)
    label(bill.name,48,265,14,ink,true,280)
    label(bill.email,48,306,10,muted,false,290)
    label('Issued',360,242,11,muted)
    label(date(bill.issued),411,242,11,ink,true,153,'right')
    label('Due',360,269,11,muted)
    label(date(bill.due+'T12:00:00Z'),411,269,11,ink,true,153,'right')
    if(paid) {
      label('Paid on',360,296,11,muted)
      label(date(bill.paid_at),411,296,11,ink,true,153,'right')
    }
    doc.roundedRect(48,358,516,37,5).fill('#eff3fd')
    label('SERVICE',62,372,10,muted,true)
    label('AMOUNT (USD)',369,372,10,muted,true,181,'right')
    label(bill.description,62,416,12,ink,false,320)
    label(usd(bill.cents),390,416,12,ink,true,160,'right')
    rule(512)
    label(paid?'Total paid':'Total due',48,541,15,ink,true)
    label(usd(bill.cents),280,535,23,ink,true,284,'right')
    if(paid) label('Balance due    $0.00',300,578,11,green,true,264,'right')
    rule(694)
    label('Nexus Corporate Services',48,717,11,ink,true)
    label('VaultPay   /   Test environment',300,717,10,muted,false,264,'right')
    label('For demonstration only. No funds were transferred.',48,740,10,muted)
    doc.end()
  })
}

// A Nodemailer transport using HTTPS for hosts that restrict outgoing SMTP.
export function mailer(env) {
  if (!env.MAIL_FROM) return null
  if (env.RESEND_API_KEY) {
    return nodemailer.createTransport({
      name:'Resend',version:'1.0',
      send(mail, done) {
        const {from,to,subject,text,attachments:[file]} = mail.data
        fetch('https://api.resend.com/emails',{
          method:'POST', signal:AbortSignal.timeout(15000),
          headers:{'Content-Type':'application/json', Authorization:'Bearer '+env.RESEND_API_KEY,
            'Idempotency-Key':'vaultpay-'+file.filename+'-'+mail.data.messageId.split('@')[0].slice(1)},
          body:JSON.stringify({from,to:[to],subject,text,
            attachments:[{filename:file.filename,content:file.content.toString('base64')}]})
        }).then(async r=>{
          if (!r.ok) throw Error('Email provider declined request')
          return r.json()
        }).then(data=>done(null,{messageId:data.id}),done)
      }
    })
  }
  if (env.SMTP_HOST && env.SMTP_USER && env.SMTP_PASS) {
    const port = Number(env.SMTP_PORT || 587)
    return nodemailer.createTransport({
      host:env.SMTP_HOST, port, secure:port===465, requireTLS:true,
      auth:{user:env.SMTP_USER,pass:env.SMTP_PASS},connectionTimeout:10000,
      greetingTimeout:10000,socketTimeout:15000
    })
  }
  return null
}

export function receiptWorker(db, transport, from) {
  async function deliver(id) {
    try {
      // Atomic lease prevents two workers mailing the same receipt concurrently.
      const {rows:[job]}=await db.query(`UPDATE receipts SET retry_at=now()+interval '3 minutes',
        tries=tries+1 WHERE invoice_id=$1 AND sent_at IS NULL AND retry_at<=now() RETURNING pdf`,[id])
      if (!job) return
      const {rows:[bill]}=await db.query(invoiceQuery+' WHERE i.id=$1',[id])
      const ref='INV-'+bill.number
      let pdf=job.pdf && Buffer.from(job.pdf)
      if (!pdf) {
        pdf=await makePDF(bill)
        await db.query('UPDATE receipts SET pdf=$1 WHERE invoice_id=$2',[pdf,id])
        console.info('PDF receipt saved · '+ref)
      }
      if (!transport || bill.email.endsWith('.example')) {
        console.info('Email paused · '+ref+' · check sender or test recipient')
        return
      }
      await transport.sendMail({from, to:bill.email, subject:'Nexus payment receipt · '+ref,
        text:'Thank you for your test payment of '+usd(bill.cents)+'. Your PDF receipt is attached.',
        messageId:'<'+id+'@vaultpay.nexus.example>',
        attachments:[{filename:ref+'-receipt.pdf',content:pdf,contentType:'application/pdf'}]})
      await db.query('UPDATE receipts SET sent_at=now() WHERE invoice_id=$1',[id])
      console.info('Receipt email accepted by transport · '+ref)
    } catch {
      console.error('Receipt delivery failed. Retrying automatically.')
    }
  }
  async function retry() {
    try {
      const {rows}=await db.query(`SELECT invoice_id FROM receipts r JOIN invoices i ON r.invoice_id=i.id
        JOIN accounts a ON i.client_id=a.id WHERE sent_at IS NULL AND retry_at<=now()
        AND (pdf IS NULL OR ($1 AND a.email NOT LIKE '%.example')) ORDER BY retry_at LIMIT 10`,[!!transport])
      for (const row of rows) await deliver(row.invoice_id)
      await db.query('DELETE FROM sessions WHERE expires<=now()')
    } catch { console.error('Receipt queue check failed') }
  }
  return {deliver,retry}
}
