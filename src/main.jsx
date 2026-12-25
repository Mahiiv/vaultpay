import React,{useState,useEffect,useRef} from 'react'
import { createRoot } from 'react-dom/client'
import {ArrowRight,ArrowLeft,FileText,Users,LayoutDashboard,LogOut,LockKeyhole,Eye,EyeOff,Mail,
  ChevronRight,ChevronDown,Search,ArrowUpRight,Download,Plus,LoaderCircle,ShieldCheck,
  X,CalendarDays,CheckCircle2,CircleDollarSign,CreditCard,KeyRound,RotateCw,Clock3} from 'lucide-react'
import Dial from './Dial'
import './style.css'

const cash=value=>(value/100).toLocaleString('en-US',{style:'currency',currency:'USD'})
const nice=value=>new Date(value.length===10?value+'T12:00:00Z':value)
  .toLocaleDateString('en-US',{month:'short',day:'numeric',year:'numeric',timeZone:'America/New_York'})
const paid=b=>b.status==='Paid'
const total=bills=>bills.reduce((sum,i)=>sum+i.cents,0)
const home=user=>'/'+user.role.toLowerCase()+'/dashboard'
const ref=b=>'INV-'+b.number
const status=(b,user)=>paid(b)?'Paid':b.due<user.today?'Overdue':'Outstanding'
const initials=name=>name.split(' ').filter(Boolean).slice(0,2).map(s=>s[0]).join('').toUpperCase()
const formData=e=>Object.fromEntries(new FormData(e.currentTarget))
const path=location.pathname.replace(/\/$/,'')||'/'
const go=url=>location.assign(url)
const spinner=<LoaderCircle className="spin" size={19}/>
const brand=<div className="brand"><img src="/vault.svg" width="36" height="36" alt=""/>VaultPay</div>

async function api(endpoint,data,file=false) {
  let res
  try {
    res=await fetch('/api/'+endpoint,{signal:AbortSignal.timeout(35000),...(data===undefined?{}:{
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)
    })})
  } catch { throw Error('Connection interrupted. Check your network and try again.') }
  if (res.status===403 && path!=='/403') location.replace('/403')
  if (res.status===401 && !['login','me'].includes(endpoint)) location.replace('/login')
  if (!res.ok) {
    const body=await res.json().catch(()=>({}))
    throw Object.assign(Error(body.message||'Please try again shortly.'),{status:res.status})
  }
  if (res.status===204) return
  return file?res.blob():res.json()
}

function useAction() {
  const [busy,setBusy]=useState(false), [error,setError]=useState('')
  const locked=useRef(false)
  async function run(task) {
    if (locked.current) return
    locked.current=true
    setBusy(true)
    setError('')
    try { if (await task()==='leaving') return }
    catch(err) {setError(err.message)}
    locked.current=false
    setBusy(false)
  }
  return {busy,run,alert:error?<p className="error" role="alert">{error}</p>:null}
}

function Login(){
  const [show,setShow]=useState(false)
  const {busy,run,alert}=useAction()
  function submit(e){
    e.preventDefault()
    const input=formData(e)
    run(async()=>{go(home(await api('login',input)));return 'leaving'})
  }
  return <main className="login">
    <section className="signin">{brand}
      <form onSubmit={submit}>
        <h1>Welcome back</h1>
        <p>Sign in to your billing portal.</p>
        <label>Email address<div className="field"><Mail size={19}/>
          <input name="email" placeholder="you@company.com" type="email" autoComplete="username" required/>
        </div></label>
        <label htmlFor="password">Password</label>
        <div className="field"><LockKeyhole size={19}/>
          <input id="password" name="password" type={show?'text':'password'} autoComplete="current-password" placeholder="Enter your password" required/>
          <button type="button" className="icon" aria-label={show?'Hide password':'Show password'} onClick={()=>setShow(!show)}>{show?<EyeOff/>:<Eye/>}</button>
        </div>
        {alert}
        <button className="primary full" disabled={busy}>{busy?<>Signing in {spinner}</>:<>Sign in <ArrowRight size={19}/></>}</button>
        <details><summary>Need help signing in? <ChevronDown size={15}/></summary>
          Use the email and password provided by your billing administrator. Contact them if you need access.
        </details>
      </form>
      <footer><ShieldCheck size={16}/> Secure access <span>·</span> Nexus Corporate Services</footer>
    </section>
    <Dial/>
  </main>
}

function Status({b,user}){
  const label=status(b,user)
  return <span className={'pill '+label}><i/>{label}</span>
}

function Dialog({kind,close,clients,user,selected}) {
  const dialog=useRef(null), requestId=useRef(crypto.randomUUID())
  const [created,setCreated]=useState(null)
  const {run,busy,alert}=useAction()
  const client=kind==='client', invoice=kind==='invoice'
  const due=new Date(user.today+'T12:00:00Z')
  due.setUTCDate(due.getUTCDate()+30)
  useEffect(()=>{dialog.current.showModal()},[])
  function submit(e){
    e.preventDefault()
    const data=formData(e)
    run(async()=>{
      if (client) return setCreated(await api('admin/clients',data))
      if (invoice) {
        const [dollars,part='']=data.amount.split('.')
        const cents=Number(dollars)*100+Number(part.padEnd(2,'0'))
        const bill=await api('admin/invoices',{clientId:data.clientId,description:data.description,
          cents,due:data.due,requestId:requestId.current})
        go('/invoices/'+bill.id)
      } else {
        await api('password',data)
        go('/login')
      }
      return 'leaving'
    })
  }
  function dismiss(){if(created)location.reload();else if(!busy)close()}
  return <dialog ref={dialog} aria-labelledby="dialogtitle" onCancel={e=>{e.preventDefault();dismiss()}}>
    <div className="row"><h2 id="dialogtitle">{created?'Client created':client?'Add client':invoice?'New invoice':'Change password'}</h2>
      <button className="icon" aria-label="Close" onClick={dismiss}><X/></button></div>
    {created?<><p>Share these details privately with {created.name}. This password appears only once.</p>
      <div className="secret">{created.email}<br/><code>{created.initial}</code></div>
      <button className="primary full" onClick={dismiss}>Done</button></>:<form onSubmit={submit}>
      {client?<><label>Company name<input name="name" required minLength="2" maxLength="60" placeholder="Company name"/></label>
        <label>Billing email<input name="email" required type="email" maxLength="150" placeholder="billing@company.com"/></label>
        <p>The client will use this email to sign in and receive receipts.</p></>:invoice?
        <><label>Client<select required name="clientId" defaultValue={selected||''}><option disabled value="">Select a client</option>
          {clients.map(c=><option key={c.id} value={c.id}>{c.name} · {c.email}</option>)}</select></label>
          <label>Service description<input name="description" required minLength="2" maxLength="155" placeholder="e.g. Financial systems review"/></label>
          <label>Amount (USD)<input name="amount" type="text" pattern="[0-9]{1,6}([.][0-9]{1,2})?" title="Enter dollars with up to two decimal places" inputMode="decimal" placeholder="0.00" required/></label>
          <label>Due date<input name="due" type="date" min={user.today} defaultValue={due.toISOString().slice(0,10)} required/></label></>:
        <><label>Current password<input name="current" type="password" autoComplete="current-password" required/></label>
          <label>New password<input name="replacement" required minLength="12" maxLength="180" placeholder="At least 12 characters" autoComplete="new-password" type="password"/></label>
          <p>Changing your password signs you out on all devices.</p></>}
      {alert}
      <button disabled={busy} className="primary full">{busy?spinner:client?'Create client':invoice?'Create invoice':'Save password'}</button>
    </form>}
  </dialog>
}

function Directory({clients,bills,open}){
  const [q,setQ]=useState('')
  const matches=clients.filter(c=>(c.name+' '+c.email).toLowerCase().includes(q.trim().toLowerCase()))
  return <section className="panel"><div className="row padded"><h2>All clients <span>{clients.length}</span></h2>
    <SearchBox q={q} setQ={setQ} hint="Search clients"/></div>
    {matches.map(c=>{
      const mine=bills.filter(b=>b.client_id===c.id)
      return <div className="clientRow" key={c.id}><div className="flex"><b className="avatar">{initials(c.name)}</b>
        <div><strong>{c.name}</strong><small>{c.email}</small></div></div>
        <div><small>Invoices</small>{mine.length}</div>
        <div><small>Outstanding</small>{cash(total(mine.filter(b=>!paid(b))))}</div>
        <button className="secondary" onClick={()=>open('invoice',c.id)}><Plus/>New invoice</button>
      </div>
    })}
    {!matches.length&&<div className="empty">{q?'No matching clients.':'Add a client to get started.'}</div>}
  </section>
}

function SearchBox({q,setQ,hint='Search invoices'}){
  return <div className="field compact"><Search size={17}/><input aria-label={hint} type="search" value={q}
    placeholder={hint} onChange={e=>setQ(e.target.value)}/></div>
}

function Ledger({user,bills,overview,clients}){
  const [q,setQ]=useState(''), [filter,setFilter]=useState('All')
  const admin=user.role==='Admin'
  const outstanding=bills.filter(b=>!paid(b)), settled=bills.filter(paid)
  const visible=bills.filter(b=>([ref(b),b.name,b.description].join(' ').toLowerCase().includes(q.trim().toLowerCase()))
    && (filter==='All'||(filter==='Outstanding'?!paid(b):status(b,user)===filter)))
  const metrics=[
    [admin?'Total revenue':'Total paid',cash(total(settled)),CircleDollarSign,settled.length+' paid'],
    ['Outstanding',cash(total(outstanding)),Clock3,outstanding.length+' unpaid'],
    admin?['Clients',clients.length,Users,bills.length+(bills.length===1?' invoice':' invoices')]:
      ['Next due date',outstanding.length?nice(outstanding.map(b=>b.due).sort()[0]):'—',CalendarDays,'']
  ]
  return <>
    {overview&&<div className="metrics">{metrics.map(([name,amount,Icon,tag])=><section key={name}>
      <div className="row"><span className="flex"><Icon size={18}/>{name}</span><small>{tag}</small></div>
      <strong>{amount}</strong></section>)}</div>}
    <section className="panel">
      <div className="row padded"><h2>{overview?'Recent invoices':'All invoices'} <span>{bills.length}</span></h2>
        <div className="flex filters"><SearchBox q={q} setQ={setQ}/>
          <select aria-label="Invoice status" value={filter} onChange={e=>setFilter(e.target.value)}>
            <option value="All">All statuses</option><option>Paid</option><option>Outstanding</option><option>Overdue</option>
          </select></div>
      </div>
      <div className="ledger">
        <div className="billRow head"><span>Invoice</span><span>{admin?'Client':'Service'}</span><span>Due date</span><span>Status</span><span>Amount</span><span/></div>
        {visible.slice(0,overview?6:undefined).map(b=><a className="billRow" href={'/invoices/'+b.id} key={b.id}>
          <strong className="flex"><FileText size={17}/>{ref(b)}</strong><span className="ellip">{admin?b.name:b.description}</span>
          <span>{nice(b.due)}</span><span><Status b={b} user={user}/></span>
          <strong>{cash(b.cents)}</strong><ChevronRight size={16}/></a>)}
      </div>
      {!visible.length&&<div className="empty"><FileText/><h3>{bills.length?'No matching invoices':'No invoices yet'}</h3>
        {bills.length?'Try another search or status.':admin?'Create an invoice to start billing a client.':'Your invoices will appear here when issued.'}</div>}
      {overview&&visible.length>6&&<a href="/invoices" className="more">View all invoices <ArrowRight size={16}/></a>}
    </section>
  </>
}
function Detail({user,initial}){
  const [bill,setBill]=useState(initial)
  const [timedOut,setTimedOut]=useState(false)
  const pay=useAction(),download=useAction()
  const result=new URLSearchParams(location.search).get('checkout')
  const done=paid(bill), confirming=result==='returned'&&!done,client=user.role==='Client'
  const endpoint='invoices/'+bill.id
  useEffect(()=>{
    if (!(confirming || (done&&!bill.ready))) return
    let active=true,count=0,timeout
    const check=async()=>{
      try {
        const fresh=await api(endpoint)
        if (!active) return
        setBill(fresh)
        if (fresh.ready) return
      } catch { /* retry until timeout */ }
      if (active && ++count<15) timeout=setTimeout(check,2000)
      else if(active) setTimedOut(true)
    }
    timeout=setTimeout(check,1200)
    return ()=>{active=false;clearTimeout(timeout)}
  },[endpoint,confirming,done,bill.ready])
  function pdf(){
    download.run(async()=>{
      const file=await api(endpoint+'/pdf',undefined,true)
      const a=document.createElement('a')
      a.href=URL.createObjectURL(file)
      a.download=ref(bill)+(done?'-receipt':'')+'.pdf'
      a.click()
      setTimeout(()=>URL.revokeObjectURL(a.href),10000)
    })
  }
  function checkout(){
    pay.run(async()=>{
      const {url}=await api(endpoint+'/checkout',{})
      go(url)
      return 'leaving'
    })
  }
  return <>
    <a className="back" href="/invoices"><ArrowLeft size={17}/> All invoices</a>
    <div className="row title"><h1>Invoice {ref(bill)}</h1><Status user={user} b={bill}/></div>
    <div className="detail">
      <section className="paper panel">
        <div className="flex vendor"><b className="nexus">N</b><div>Nexus Corporate Services<small>New York, NY, USA</small></div></div>
        <div className="parties"><div><small>Billed to</small><strong>{bill.name}</strong><small>{bill.email}</small></div>
          <div><small>Issued</small>{nice(bill.issued)}</div><div><small>Due date</small>{nice(bill.due)}</div></div>
        <div className="row desc head"><span>Service</span><span>Amount</span></div>
        <div className="row desc"><span>{bill.description}</span><strong>{cash(bill.cents)}</strong></div>
        <div className="row sum">Total (USD)<strong>{cash(bill.cents)}</strong></div>
      </section>
      <section className="panel summary">
        <small>{done?'Amount paid':'Balance due'}</small><h2>{cash(bill.cents)}</h2>
        {done?<p className="ok"><CheckCircle2 size={17}/>Paid on {nice(bill.paid_at)}</p>:<p>Due {nice(bill.due)}</p>}
        {confirming&&<p>{timedOut?'Still awaiting confirmation. Refresh to check again.':'Waiting for Stripe confirmation…'}</p>}
        {!done&&result==='cancelled'&&<p>Checkout cancelled. You can try again when ready.</p>}
        {!done&&client&&!confirming&&<>
          <button className="primary full" onClick={checkout} disabled={pay.busy||!user.checkout}>
            {pay.busy?<>{spinner} Opening checkout…</>:<><CreditCard/> Pay invoice <ArrowUpRight size={17}/></>}</button>
          <small>{user.checkout?'Stripe test checkout · No real charges':'Checkout is unavailable until Stripe test mode is configured.'}</small>
        </>}
        {pay.alert}
        <button className="secondary full" onClick={pdf} disabled={download.busy||(done&&!bill.ready)}>
          {download.busy?spinner:<Download/>}{done&&!bill.ready?'Preparing receipt…':'Download PDF'}</button>
        {download.alert}
        {done&&<small>{bill.sent_at?'Receipt emailed to '+bill.email:bill.email.endsWith('.example')?'Email is off for sample accounts.':'Receipt email pending.'}</small>}
        {timedOut&&<button className="plain" onClick={()=>location.reload()}><RotateCw/>Refresh</button>}
      </section>
    </div>
  </>
}

function Portal({user,bills,clients,detail}){
  const [modal,setModal]=useState(null)
  const open=(kind,selected)=>setModal({kind,selected})
  const admin=user.role==='Admin', directory=path==='/admin/clients', overview=path===home(user)
  const logout=useAction()
  return <div className="shell">
    <header><div className="wrap">
      <a href={home(user)}>{brand}</a>
      <nav>{[[home(user),'Overview',LayoutDashboard],['/invoices','Invoices',FileText],...(admin?[['/admin/clients','Clients',Users]]:[])].map(([url,title,Icon])=>
        <a href={url} key={url} className={(url===path||detail&&url==='/invoices')?'active':''}><Icon size={17}/>{title}</a>)}</nav>
      <details className="profile"><summary><b className="avatar">{initials(user.name)}</b><div>{user.name}<small>{user.role}</small></div><ChevronDown size={16}/></summary>
        <div className="menu"><small>{user.email}</small><button onClick={()=>open('password')}><KeyRound/>Change password</button>
          <button disabled={logout.busy} onClick={()=>logout.run(async()=>{await api('logout',{});go('/login');return 'leaving'})}><LogOut/>Sign out</button>
          {logout.alert}</div>
      </details>
    </div></header>
    <main className="wrap content">
      {detail?<Detail initial={detail} user={user}/>:<>
        <div className="row title"><div>
          <h1>{directory?'Clients':overview?(admin?'Billing overview':'Your billing'):'Invoices'}</h1>
          <p>{directory?'Manage billing accounts and issue invoices.':overview?user.name:'Invoice history and PDF documents'}</p>
        </div>
        {admin&&<button className="primary" onClick={()=>open(directory||!clients.length?'client':'invoice')}><Plus/>{directory||!clients.length?'Add client':'New invoice'}</button>}</div>
        {directory?<Directory clients={clients} bills={bills} open={open}/>:<Ledger user={user} bills={bills} overview={overview} clients={clients}/>}
      </>}
      <footer className="row"><span className="flex"><ShieldCheck size={16}/>{user.role} account</span>
        <span>Test environment{admin&&(!user.checkout||!user.mail)?' · '+[!user.checkout&&'Checkout off',!user.mail&&'Email off'].filter(Boolean).join(' · '):''}</span>
      </footer>
      {modal&&<Dialog {...modal} clients={clients} user={user} close={()=>setModal(null)}/>}
    </main>
  </div>
}

function App(){
  const [data,setData]=useState(null),[error,setError]=useState('')
  useEffect(()=>{
    if(path==='/403') return
    async function load(){
      let user
      try{user=await api('me')}catch(e){
        if(e.status!==401) throw e
        if (path!=='/login'&&path!=='/') return location.replace('/login')
        setData({})
        return
      }
      if (path==='/'||path==='/login') return location.replace(home(user))
      const detail=path.startsWith('/invoices/')
      const [bills,clients,invoice]=await Promise.all([
        detail?[]:api('invoices'),user.role==='Admin'&&!detail?api('admin/clients'):[],
        detail?api(path.slice(1)):null
      ])
      setData({user,bills,clients,detail:invoice})
    }
    load().catch(e=>setError(e.message))
  },[])
  if (path==='/403'||error) return <main className="center">{brand}<h1>{error?'Could not load account':'403 Unauthorized'}</h1>
    <p>{error||'Your account does not have access to this page.'}</p><a className="primary" href={error?location.href:'/'}>{error?'Try again':'Return to portal'}</a></main>
  if (!data) return <div role="status" className="center">{spinner} Opening VaultPay…</div>
  return data.user?<Portal {...data}/>:<Login/>
}
window.addEventListener('pageshow',e=>{if(e.persisted)location.reload()})
createRoot(document.getElementById('root')).render(<App/>)
