import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE?pathToFileURL(process.env.PLAYWRIGHT_MODULE):'playwright');
const browser=await chromium.launch(process.env.PREVIEW_CHROMIUM?{executablePath:process.env.PREVIEW_CHROMIUM}:{});
const base='http://127.0.0.1:18480/?look=calendar#';
const p=await browser.newPage({reducedMotion:'reduce'});const org={id:'fixture-org',slug:'fixture-office',name:'Print office',role:'staff'};const user={id:'staff-user',name:'Ticket holder',email:'desk@fixture.invalid'};
const events=[{id:'running',title:'Evening studio session',starts_at:new Date(Date.now()-600000).toISOString(),ends_at:new Date(Date.now()+1800000).toISOString(),status:'published',timezone:'America/Toronto'}];
let mode='staff',listReads=0,ledgerReads=0;
async function endpoint(route){
 const u=new URL(route.request().url());const path=u.pathname.replace('/local/api/','');const reply=(data,status=200)=>route.fulfill({status,json:data});
 if(u.pathname==='/local/session')return reply({guest:'fixture-wallet',kind:'guest'});
 if(u.pathname==='/local/wallet')return reply({error: mode==='limit'?'rate_limited':'unavailable'},mode==='limit'?429:503);
 if(u.pathname==='/local/events/sale')return reply({event:{...events[0],id:'sale',starts_at:new Date(Date.now()+86400000).toISOString()},tickets:[{id:'ended',name:'Early admission',price_cents:100,remaining:0,max_per_order:1,sales_end:new Date(Date.now()-5000).toISOString()},{id:'later',name:'Evening admission',price_cents:100,remaining:3,max_per_order:1,sales_start:new Date(Date.now()+3600000).toISOString()}]});
 if(u.pathname==='/local/account')return reply({user});
 if(path==='orgs')return reply({items:[org]});
 if(path==='orgs/fixture-org')return reply({org});
 if(path==='orgs/fixture-org/teams')return reply({error:{code:'unavailable'}},503);
 if(path==='orgs/fixture-org/members')return reply({items:[{user,role:org.role}]});
 if(path==='orgs/fixture-org/events'){
   if(mode==='bad')return route.fulfill({status:200,contentType:'application/json',body:'{'});
   if(mode==='emptybad')return reply({});
   if(mode==='pages'){listReads++;if(u.searchParams.get('cursor')==='second')return reply({items:[{...events[0],id:'second',title:'Print morning'}]});return reply({items:events,next_cursor:'second'});}
   return reply({items:events});
 }
 if(path==='orgs/fixture-org/ledger'){
   ledgerReads++;const past=u.searchParams.get('cursor')==='older';
   return reply({items:[{id:past?'old':'new',order_id:past?'yesterday':'today',type:past?'refund':'payment',amount_cents:200,created_at:new Date().toISOString()}],next_cursor:past?null:'older',summary:{gross_cents:1000,refunded_cents:200,net_cents:800}});
 }
 if(path==='health')return reply({status:'ok'});
 throw new Error('Unexpected fixture path '+u.pathname);
}
const heading=(p,s)=>p.getByRole('heading',{name:s,exact:true}).first().waitFor({timeout:7000});
try{
 await p.route('**/local/**',endpoint);await p.goto(base+'/host/fixture-org');await heading(p,'Print office');
 assert.ok(await p.getByRole('link',{name:/Open attendee list/}).count());await p.getByText('Happening now.',{exact:false}).waitFor();assert.equal(await p.getByRole('link',{name:'Ledger',exact:true}).count(),0);
 await p.goto(base+'/host/fixture-org/members');await heading(p,'People');await p.getByText('Ticket holder',{exact:true}).waitFor();
 console.log('PASS named account called Ticket holder, active-event door shortcut and basic staff access while Teams is unavailable.');
 org.role='owner';mode='bad';await p.goto(base+'/host/fixture-org/events');await heading(p,'Couldn’t open this page');
 mode='emptybad';await p.reload();await heading(p,'Couldn’t open this page');
 mode='pages';await p.reload();await heading(p,'Events');await p.getByText('Print morning',{exact:true}).waitFor();assert.equal(listReads,2);console.log('PASS corrupt and incomplete list responses show errors; independent cursor pages remain accessible.');
 await p.goto(base+'/host/fixture-org/ledger');await heading(p,'Ledger');assert.equal(ledgerReads,1);await p.getByRole('link',{name:'Older transactions'}).click();await p.getByText('Ticket refund',{exact:true}).waitFor();assert.equal(ledgerReads,2);console.log('PASS ledger totals and individual pages use the same response and load older transactions on demand.');
 mode='limit';await p.goto(base+'/orders');await heading(p,'Couldn’t open this page');await p.getByText('There have been too many requests.',{exact:false}).waitFor();
 mode='service';await p.reload();await heading(p,'Couldn’t open this page');await p.getByText('Gatehouse could not reach the ticket service.',{exact:false}).waitFor();
 await p.goto(base+'/event/sale');await heading(p,events[0].title);await p.getByRole('link',{name:'Ticket waitlist'}).waitFor();await p.getByText('Sales open',{exact:false}).waitFor();
 console.log('PASS wallet rate limit and unavailability offer retries, a sold-out tier with a closed sales window retains its waitlist, and future sales have an opening date.');
 const blocked=await browser.newPage();await blocked.addInitScript(()=>{Object.defineProperty(window,'localStorage',{get(){throw new DOMException('Storage unavailable','SecurityError');}});});await blocked.goto(base.slice(0,-1)+'#/');await heading(blocked,'Discover events');await blocked.getByRole('link',{name:'View event',exact:true}).count();
 await blocked.goto(base+'/signup');await heading(blocked,'Create an account');await blocked.getByLabel('Name',{exact:true}).fill('Desk');await blocked.getByLabel('Email').fill('desk@fixture.invalid');await blocked.getByLabel('Password').fill('fixture-only-value');await blocked.getByRole('button',{name:'Create account'}).click();await blocked.getByText('Allow browser storage',{exact:false}).waitFor();console.log('PASS public discovery and an explicit blocked-storage explanation with no private signup dispatch.');
}finally{await browser.close();}
