import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE?pathToFileURL(process.env.PLAYWRIGHT_MODULE):'playwright');
const browser=await chromium.launch(process.env.PREVIEW_CHROMIUM?{executablePath:process.env.PREVIEW_CHROMIUM}:{});
const root='http://127.0.0.1:18480/?look=calendar#';
const add=async()=>browser.newPage({viewport:{width:1440,height:960},reducedMotion:'reduce'});
const p=await add(), supervisor=await add();const errors=[];p.setDefaultTimeout(10000);supervisor.setDefaultTimeout(10000);
for(const page of [p,supervisor])page.on('pageerror',err=>errors.push(err.name));
for(const page of [p,supervisor])page.on('response',async r=>{
  if(r.status()>=400 && r.status()!==404){const d=await r.json().catch(()=>({}));console.log('Request status',r.request().method(),new URL(r.url()).pathname.split('/').at(-1),r.status(),d.error?.code||d.error||'');}
});
const form=(page,action)=>page.locator('form[data-work-form="'+action+'"]:visible').first();
const heading=(page,name)=>page.getByRole('heading',{name,exact:true}).first().waitFor({timeout:11000});
const go=async(page,path)=>{if(page.url()!==root+path)await page.goto(root+path);};
const submit=(f)=>f.locator('button[type=submit]').click();
const open=(page,text)=>page.locator('summary').filter({hasText:text}).first().click();
const snap=async(page,name)=>{await page.evaluate(()=>document.fonts.ready);assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));await page.screenshot({path:resolve('previews',name+'.png')});};
const current=page=>new URL(page.url()).hash.slice(1);
const status=async(page,text)=>page.locator('#workspace-message').filter({hasText:text}).waitFor({timeout:9000});
async function choose(f,name,match){
 const select=f.locator('[name='+name+']');const options=await select.locator('option').evaluateAll(opts=>opts.map(o=>({value:o.value,label:o.textContent})));
 const option=options.find(o=>match.test(o.label));assert.ok(option,'eligible option for '+name);await select.selectOption(option.value);
}
async function create(page,path,title,child=false){
 await go(page,path);await open(page,child?'Create a child team':'Create a root team');const f=form(page,'team-create');await f.locator('[name=name]').fill(title);await submit(f);await heading(page,title);return current(page);
}
async function assign(page,listPath,title,teamName){
 await go(page,listPath);const r=page.locator('.desk-row').filter({has:page.getByText(title,{exact:true})}).first();
 const details=r.locator('xpath=following-sibling::details[1]');
 await details.locator('summary').click();const f=details.locator('form');
 await choose(f,'target_team_id',new RegExp(teamName));await submit(f);await status(page,'assign');
}
try{
 await go(p,'/host');await p.getByRole('button',{name:'Try as owner'}).click();await heading(p,'Gatehouse Studio');const base=current(p),teams=base+'/teams';
 await go(p,teams);await heading(p,'Teams');const fixture=await p.getByText('Teams preview uses example data.',{exact:false}).count()>0;
 const rootTeam=await create(p,teams,'Print room crew');
 const child=await create(p,rootTeam,'Door shifts',true);
 await open(p,'Edit team name or parent');let f=form(p,'team-update');if(!(await f.count())) f=p.locator('details[open] form').first();await f.locator('[name=name]').fill('Evening door');await submit(f);await heading(p,'Evening door');
 const parentB=await create(p,teams,'Print office');
 for (const name of ['Print office','Print room crew']) {
   await go(p,child);await open(p,'Edit team name or parent');f=form(p,'team-update');await choose(f,'parent_team_id',new RegExp(name));await submit(f);await status(p,'Team updated');
 }
 const target=fixture?'16 mm Matinee':'Studio open house';
 await assign(p,teams,target,'Evening door');await snap(p,'host-team-assignment-desktop');
 await go(p,rootTeam);await heading(p,'Print room crew');await open(p,'Add a member or lead');f=form(p,'team-add-member');
 await choose(f,'user_id',fixture?/Mireille/:/Box office staff/);await f.locator('[name=role]').selectOption('lead');if(await f.locator('[name=confirmed]').count())await f.locator('[name=confirmed]').check();
 await submit(f);await p.getByText(fixture?'Mireille Boucher':'Box office staff',{exact:true}).first().waitFor();
 await go(p,child);await heading(p,'Evening door');await snap(p,'host-team-lead-desktop');await p.setViewportSize({width:375,height:812});await snap(p,'host-team-lead-mobile');await p.setViewportSize({width:1440,height:960});
 const empty=await create(p,teams,'Empty crew');await open(p,'Delete team');f=form(p,'team-delete');await f.locator('[name=confirmed]').check();await submit(f);await heading(p,'Teams');assert.equal(await p.getByText('Empty crew',{exact:true}).count(),0);
 if(fixture){
   await p.reload();await heading(p,'Teams');assert.equal(await p.getByText('Print room crew',{exact:true}).count(),0);
   console.log('PASS clearly labelled isolated Teams fixture: child depth, rename, event assignment, membership and inherited lead, delete, reload reset. Official Teams runtime is unavailable on this target.');
 }else{
   const email='supervisor-'+randomUUID().slice(0,8)+'@gatehouse.invalid';
   await go(supervisor,'/signup');await supervisor.getByLabel('Name',{exact:true}).fill('Studio supervisor');await supervisor.getByLabel('Email').fill(email);await supervisor.getByLabel('Password').fill(randomUUID()+'k');await supervisor.getByRole('button',{name:'Create account'}).click();await heading(supervisor,'Your account');
   await go(p,base+'/members');await open(p,'Add a member');f=form(p,'host-member-add');await f.locator('[name=email]').fill(email);await f.locator('[name=role]').selectOption('owner');await submit(f);await status(p,'Member added');
   const outOfScope=await create(p,teams,'Press office');
   await go(p,base+'/events/new');f=form(p,'event-create');await f.locator('[name=title]').fill('Print room briefing');await f.locator('[name=description]').fill('Staff briefing.');const date=new Date(Date.now()+93*86400000).toISOString().slice(0,10);await f.locator('[name=starts_at_local]').fill(date+'T16:00');await f.locator('[name=ends_at_local]').fill(date+'T17:00');await choose(f,'team_id',/Press office/);await submit(f);await heading(p,'Print room briefing');const privateEvent=current(p);
   await go(p,'/host');await p.getByRole('button',{name:'Try as staff'}).click();await heading(p,'Gatehouse Studio');assert.equal(current(p),base);
   await go(p,base+'/events');await heading(p,'Events');assert.ok(await p.getByText('Studio open house',{exact:true}).count());assert.equal(await p.getByText('Print room briefing',{exact:true}).count(),0);
   await go(p,privateEvent);await heading(p,'Couldn’t open this page');
   const side=await create(p,rootTeam,'Late door team',true);
   await assign(p,teams,target,'Late door team');
   await go(p,side);await open(p,'Add a member or lead');f=form(p,'team-add-member');await choose(f,'user_id',/Box office staff/);await f.locator('[name=role]').selectOption('member');await submit(f);await status(p,'Team member added');
   await open(p,'Remove a team member');f=form(p,'team-remove-member');await choose(f,'user_id',/Box office staff/);await submit(f);await status(p,'removed');
   await go(p,base+'/webhooks');await heading(p,'Webhooks');await open(p,'Connect a service');f=form(p,'host-hook-add');await f.locator('[value="order.refunded"]').check();await submit(f);await heading(p,'Webhook settings');const hook=current(p);
   await go(p,base+'/orders');await heading(p,'Orders');await p.locator('.desk-list a').first().click();f=form(p,'host-refund');await f.locator('[name=ticket_ids]').first().check();await f.locator('[name=confirm]').check();await submit(f);await status(p,'Refund recorded');
   await go(p,base+'/ledger');await heading(p,'Ledger');await p.getByText('Ticket refund',{exact:true}).waitFor();await snap(p,'host-team-ledger-desktop');
   await go(supervisor,hook);await heading(supervisor,'Delivery history');for(let i=0;i<10&&!await supervisor.getByText('Delivered',{exact:true}).count();i++){await supervisor.waitForTimeout(500);await supervisor.reload();await heading(supervisor,'Delivery history');}await supervisor.getByText('Delivered',{exact:true}).waitFor();
   await go(p,base+'/orders');await heading(p,'Orders');await p.locator('.desk-list a').first().click();const openRefund=form(p,'host-refund');await openRefund.locator('[name=ticket_ids]').first().check();await openRefund.locator('[name=confirm]').check();
   await go(supervisor,rootTeam);await heading(supervisor,'Print room crew');await open(supervisor,'Remove a team member');f=form(supervisor,'team-remove-member');await choose(f,'user_id',/Box office staff/);if(await f.locator('[name=confirmed]').count())await f.locator('[name=confirmed]').check();await submit(f);await supervisor.locator('#workspace-message:not(:empty)').waitFor();
   await submit(openRefund);await p.waitForFunction(()=>!document.querySelector('form[data-work-form="host-refund"]'));await snap(p,'host-revoked-refund-desktop');
   await go(p,base+'/ledger');await heading(p,'Couldn’t open this page');await go(p,hook);await heading(p,'Couldn’t open this page');await go(p,privateEvent);await heading(p,'Print room briefing');
   console.log('PASS official Teams endpoints: tree creation, reparenting and rename, inherited-lead child creation, reassignment and restricted membership, assigning event to child, removing and deleting, staff scoped visibility and sibling 404, inherited lead refund/ledger/hook delivery, revocation and final-membership restoration.');
 }
 assert.deepEqual(errors,[]);
}catch(err){console.log('Last screen',await p.locator('main h1').allTextContents(),await p.locator('form[data-work-form]').evaluateAll(fs=>fs.map(f=>f.dataset.workForm)),await p.locator('main [role=alert]').allTextContents());throw err;}finally{await browser.close();}
