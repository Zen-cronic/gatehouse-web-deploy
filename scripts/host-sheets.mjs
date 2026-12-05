import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE?pathToFileURL(process.env.PLAYWRIGHT_MODULE):'playwright');
const browser=await chromium.launch(process.env.PREVIEW_CHROMIUM?{executablePath:process.env.PREVIEW_CHROMIUM}:{});
const sets={
  'sales-flow-desktop':[['Create a promo','live-promo-desktop'],['Edit it as assigned staff','live-scoped-promo-desktop'],['Check in an assigned seat','live-checked-seat-desktop'],['See retained fees','live-fee-ledger-desktop']],
  'sales-flow-mobile':[['Choose a seat','live-seats-poster-mobile'],['Review the total','live-price-poster-mobile'],['Transfer the ticket','live-transfer-poster-mobile'],['See the refunded ticket','live-void-calendar-mobile']],
  'host-flow-desktop':[['Open the workspace','host-overview-desktop'],['Publish the event','host-event-detail-desktop'],['Check in a guest','host-door-desktop'],['Review the ledger','host-ledger-refund-desktop']],
  'host-flow-mobile':[['Open the workspace','host-overview-mobile'],['Join the waitlist','attendee-waitlist-mobile'],['Accept a ticket','attendee-promotion-mobile'],['Check in a guest','host-door-mobile']],
  'team-flow-desktop':[['Assign an event','host-team-assignment-desktop'],['See inherited leads','host-team-lead-desktop'],['Read the team ledger','host-team-ledger-desktop'],['Inspect delivery history','host-webhook-deliveries-desktop']],
};
try{
 for(const [name,items] of Object.entries(sets)){
   const mobile=name.includes('mobile'),w=mobile?242:512,h=mobile?524:341,cols=mobile?4:2;
   const shell=await browser.newPage({viewport:{width:cols*(w+12)+20,height:Math.ceil(items.length/cols)*(h+36)+16},deviceScaleFactor:1});
   const font=(await readFile(resolve('public/fonts/archivo.woff2'))).toString('base64');
   const shots=await Promise.all(items.map(async([label,file])=>'<section><h2>'+label+'</h2><img src="data:image/png;base64,'+(await readFile(resolve('previews',file+'.png'))).toString('base64')+'"></section>'));
   await shell.setContent('<style>@font-face{font-family:Archivo;src:url(data:font/woff2;base64,'+font+')}*{box-sizing:border-box}body{margin:0;background:#dbe3de;color:#162924;padding:12px;display:grid;grid-template-columns:repeat('+cols+','+w+'px);gap:8px 12px;font-family:Archivo}h2{font-size:16px;letter-spacing:-.025em;margin:1px 0 8px}img{display:block;width:100%;height:'+h+'px;object-fit:contain;object-position:top left}</style>'+shots.join(''));
   await shell.evaluate(async()=>{await document.fonts.ready;await Promise.all([...document.images].map(i=>i.decode()));});
   await shell.screenshot({path:resolve('previews',name+'.png')});await shell.close();
 }
 console.log('Created desktop and mobile host workflow sheets and the live Teams sheet from actual rendered screens.');
}finally{await browser.close();}
