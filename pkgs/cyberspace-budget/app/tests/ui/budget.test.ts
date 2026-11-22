// @vitest-environment jsdom
import {afterEach,describe,expect,it,vi} from 'vitest';
import {fireEvent,render,screen,waitFor,within} from '@testing-library/svelte';
import App from '../../src/App.svelte';

afterEach(()=>{document.body.innerHTML='';vi.restoreAllMocks();});
const projection={bankBalances:{checking:12500},totalBankCash:12500,envelopes:{food:2500},cardReserves:{},liabilities:{},cardCredits:{},totalBudgetAssets:12500,readyToAssign:10000,incomeTotal:0,expenseTotal:0,uncategorized:[],sourceEventIds:[]};
function api(accounts=[{id:'checking',name:'Everyday checking',type:'checking',closed:false,balance:12500}], projected:{envelopes:Record<string,number>} & Omit<typeof projection,'envelopes'>=projection, unavailableAfterSave=false, post?: (request:RequestInit)=>Response|Promise<Response>){
 let saved=false,cursor=3;
 const fetch=vi.fn().mockImplementation((url:string,options?:RequestInit)=>{
  if(url==='/api/ui-bootstrap')return Promise.resolve(new Response(JSON.stringify({mode:'token'}),{status:200}));
  if(url==='/api/accounts')return Promise.resolve(new Response(JSON.stringify({revision:3,accounts}),{status:200}));
  if(url==='/api/category-metadata')return Promise.resolve(new Response(JSON.stringify({revision:2,groups:[{id:'living',name:'Living',order:0}],categories:[{id:'food-id',name:'Food',groupId:'living',order:0,archived:false,resolved:true}]}),{status:200}));
  if(options?.method==='POST'){if(post)return Promise.resolve().then(()=>post(options)).then(r=>{if(!r.ok&&r.status===409)cursor++;if(r.ok)saved=true;return r;});saved=true;return Promise.resolve(new Response(JSON.stringify({eventCount:1}),{status:201}));}
  if(saved&&unavailableAfterSave&&url.includes('/api/unified/events?'))return Promise.resolve(new Response('unavailable',{status:503}));
  if(url.includes('/api/unified/projection'))return Promise.resolve(new Response(JSON.stringify(projected),{status:200}));
  if(url.includes('/api/unified/events'))return Promise.resolve(new Response(JSON.stringify({events:[],cursor}),{status:200}));
  return Promise.resolve(new Response(JSON.stringify({events:[],cursor:0}),{status:200}));
 });vi.stubGlobal('fetch',fetch);return fetch;
}
async function unlock(){await fireEvent.input(await screen.findByLabelText('Access key'),{target:{value:'synthetic'}});await fireEvent.click(screen.getByRole('button',{name:'Unlock'}));await screen.findByRole('navigation',{name:'Main navigation'});}
describe('integrated Budget',()=>{
 it('keeps negative categories out of Ready to Assign and shows the signed funding shortfall',async()=>{
  api(undefined,{...projection,envelopes:{'food-id':-2500,rent:13000},cardReserves:{card:100},readyToAssign:1900});
  render(App);await unlock();
  const primary=await screen.findByRole('region',{name:'Current budget summary'});
  expect(within(primary).getByText('Funding shortfall')).toBeTruthy();
  expect(within(primary).getByText('-6.00')).toBeTruthy();
  const summary=screen.getByRole('region',{name:'Budget summary'});
  expect(within(summary).getByText('130.00')).toBeTruthy();
  expect(within(summary).getByText('25.00')).toBeTruthy();
  expect(within(summary).getByText('1.00')).toBeTruthy();
  expect(within(primary).getByRole('button',{name:'Assign money'})).not.toHaveProperty('disabled',true);
 });
 it('returns to Budget without offering the acknowledged assignment again when refresh fails',async()=>{
  const f=api(undefined,projection,true);render(App);await unlock();
  await fireEvent.click(await screen.findByRole('button',{name:'Assign money'}));
  await fireEvent.change(screen.getByLabelText('Category'),{target:{value:'food-id'}});
  await fireEvent.input(screen.getByLabelText('Amount'),{target:{value:'12.34'}});
  await fireEvent.click(screen.getByRole('button',{name:'Assign money'}));
  expect(await screen.findByText('Money assigned. Budget balances could not be refreshed.')).toBeTruthy();
  expect(screen.getByRole('heading',{name:'Budget',level:1})).toBeTruthy();
  await fireEvent.click(screen.getByRole('button',{name:'Assign money'}));
  expect((screen.getByLabelText('Amount') as HTMLInputElement).value).toBe('');
  expect(f.mock.calls.filter(c=>c[1]?.method==='POST')).toHaveLength(1);
 });
 it('opens on a ready-to-assign category list without proposal, diagnostics, or category forms',async()=>{api();render(App);await unlock();expect(await screen.findByRole('heading',{name:'Budget'})).toBeTruthy();expect(screen.getByText('Ready to assign')).toBeTruthy();expect(screen.getByText('Food')).toBeTruthy();expect(screen.queryByText('Review a budget suggestion')).toBeNull();expect(screen.queryByText('Card reserves and funding gaps')).toBeNull();expect(screen.queryByLabelText('New category name')).toBeNull();expect(screen.queryByLabelText('Entry type')).toBeNull();});
 it('opens focused Assign money with named category selection, appends exact validated allocation, and can cancel back',async()=>{const f=api();render(App);await unlock();await fireEvent.click(await screen.findByRole('button',{name:'Assign money'}));expect(await screen.findByRole('heading',{name:'Assign money',level:1})).toBeTruthy();expect(screen.getByRole('combobox',{name:'Category'}).textContent).toContain('Food');expect(screen.getByRole('navigation',{name:'Main navigation'})).toBeTruthy();expect(screen.queryByText('Categories')).toBeNull();await fireEvent.change(screen.getByRole('combobox',{name:'Category'}),{target:{value:'food-id'}});await fireEvent.input(screen.getByLabelText('Amount'),{target:{value:'25.501'}});await fireEvent.click(screen.getByRole('button',{name:'Assign money'}));expect(await screen.findByRole('alert')).toBeTruthy();expect(f.mock.calls.filter(c=>c[1]?.method==='POST')).toHaveLength(0);await fireEvent.input(screen.getByLabelText('Amount'),{target:{value:'25.50'}});await fireEvent.click(screen.getByRole('button',{name:'Assign money'}));const post=f.mock.calls.find(c=>c[1]?.method==='POST');const payload=JSON.parse(String(post?.[1]?.body));expect(payload).toMatchObject({expectedRevision:3,operationId:expect.any(String),events:[{id:expect.any(String),type:'allocation',effectiveDate:expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),recordedAt:expect.any(String),category:'food-id',delta:2550}]});expect(Object.keys(payload).sort()).toEqual(['events','expectedRevision','operationId']);expect(Object.keys(payload.events[0]).sort()).toEqual(['category','delta','effectiveDate','id','recordedAt','type']);});
 it('cancels Assign money without posting and returns to Budget',async()=>{const f=api();render(App);await unlock();await fireEvent.click(await screen.findByRole('button',{name:'Assign money'}));await fireEvent.click(screen.getAllByRole('button',{name:'Cancel'})[0]);expect(await screen.findByRole('heading',{name:'Budget'})).toBeTruthy();expect(f.mock.calls.filter(c=>c[1]?.method==='POST')).toHaveLength(0);});
 it('edits a row in place, previews a partial cover, and restores focus on Escape without writing',async()=>{
  const f=api(undefined,{...projection,envelopes:{'food-id':-425}});render(App);await unlock();
  const search=await screen.findByRole('searchbox',{name:'Search categories'}) as HTMLInputElement;
  await fireEvent.input(search,{target:{value:'Food'}});
  const origin=screen.getByRole('button',{name:/Adjust funding for Food/});await fireEvent.click(origin);
  const form=await screen.findByRole('form',{name:'Adjust funding for Food'}),input=within(form).getByLabelText('Amount');
  expect(screen.getByRole('heading',{name:'Budget',level:1})).toBeTruthy();
  expect(form.textContent).toContain('Current available: -4.25');
  await fireEvent.input(input,{target:{value:'1,23'}});
  expect(form.textContent).toContain('Estimated available: -3.02');
  await fireEvent.keyDown(input,{key:'Escape'});
  await waitFor(()=>expect(document.activeElement).toBe(origin));
  expect(search.value).toBe('Food');
  expect(f.mock.calls.filter(c=>c[1]?.method==='POST')).toHaveLength(0);
 });
 it('allows returning more than Available and previews the signed negative balance',async()=>{
  const f=api(undefined,{...projection,envelopes:{'food-id':500}});render(App);await unlock();
  await fireEvent.click(screen.getByRole('button',{name:/Adjust funding for Food/}));
  const form=await screen.findByRole('form',{name:'Adjust funding for Food'});
  await fireEvent.click(within(form).getByRole('radio',{name:'Return to Ready to Assign'}));
  await fireEvent.input(within(form).getByLabelText('Amount'),{target:{value:'10.00'}});
  expect(form.textContent).toContain('Estimated available: -5.00');
  expect(form.textContent).toContain('This category will be negative.');
  expect((within(form).getByRole('button',{name:'Save adjustment'}) as HTMLButtonElement).disabled).toBe(false);
  await fireEvent.click(within(form).getByRole('button',{name:'Save adjustment'}));
  await waitFor(()=>expect(f.mock.calls.filter(c=>c[1]?.method==='POST')).toHaveLength(1));
  expect(JSON.parse(String(f.mock.calls.find(c=>c[1]?.method==='POST')?.[1]?.body)).events[0].delta).toBe(-1000);
 });
 it('freezes a signed return on an unknown outcome, then retires it after acknowledgment even if the read fails',async()=>{
  const bodies:string[]=[];
  const f=api(undefined,{...projection,envelopes:{'food-id':2500}},true,async request=>{
   bodies.push(String(request.body));if(bodies.length===1)throw new TypeError('connection lost');
   return new Response(null,{status:201});
  });
  render(App);await unlock();
  await fireEvent.click(screen.getByRole('button',{name:/Adjust funding for Food/}));
  const form=await screen.findByRole('form',{name:'Adjust funding for Food'});
  await fireEvent.click(within(form).getByRole('radio',{name:'Return to Ready to Assign'}));
  await fireEvent.input(within(form).getByLabelText('Amount'),{target:{value:'25.01'}});
  expect((within(form).getByRole('button',{name:'Save adjustment'}) as HTMLButtonElement).disabled).toBe(false);
  await fireEvent.input(within(form).getByLabelText('Amount'),{target:{value:'12.34'}});
  await fireEvent.click(within(form).getByRole('button',{name:'Save adjustment'}));
  await screen.findByText(/save outcome is unknown/i);
  expect(bodies).toHaveLength(1);
  expect(JSON.parse(bodies[0])).toMatchObject({expectedRevision:3,operationId:expect.any(String),events:[{id:expect.any(String),type:'allocation',category:'food-id',delta:-1234}]});
  expect(within(form).queryByRole('button',{name:'Cancel'})).toBeNull();
  expect((screen.getByRole('button',{name:'Assign money'}) as HTMLButtonElement).disabled).toBe(true);
  await fireEvent.click(within(form).getByRole('button',{name:'Retry adjustment'}));
  await screen.findByText(/Funding adjustment saved. Budget balances could not be refreshed/i);
  expect(screen.queryByRole('form',{name:'Adjust funding for Food'})).toBeNull();
  expect(bodies).toEqual([bodies[0],bodies[0]]);
  expect(f.mock.calls.filter(c=>c[1]?.method==='POST')).toHaveLength(2);
 });
 it('requires review after a revision conflict and only submits the new revision after explicit Save',async()=>{
  const bodies:string[]=[];
  api(undefined,projection,false,request=>{
   bodies.push(String(request.body));return bodies.length===1
    ?new Response(JSON.stringify({error:'revision conflict: expected 3, actual 4'}),{status:409})
    :new Response(null,{status:201});
  });
  render(App);await unlock();await fireEvent.click(screen.getByRole('button',{name:/Adjust funding for Food/}));
  const form=await screen.findByRole('form',{name:'Adjust funding for Food'});
  await fireEvent.input(within(form).getByLabelText('Amount'),{target:{value:'12.34'}});
  await fireEvent.click(within(form).getByRole('button',{name:'Save adjustment'}));
  await fireEvent.click(await within(form).findByRole('button',{name:'Refresh budget'}));
  await within(form).findByText(/Budget refreshed. Review the adjustment/i);
  expect(bodies).toHaveLength(1);
  expect((within(form).getByLabelText('Amount') as HTMLInputElement).value).toBe('12.34');
  await fireEvent.click(within(form).getByRole('button',{name:'Save adjustment'}));
  await screen.findByText('Funding adjustment saved.');
  expect(bodies.map(body=>JSON.parse(body).expectedRevision)).toEqual([3,4]);
  expect(bodies.map(body=>JSON.parse(body).events[0].delta)).toEqual([1234,1234]);
  expect(JSON.parse(bodies[0]).operationId).not.toBe(JSON.parse(bodies[1]).operationId);
 });
 it('shows Add account as the only action when there are no accounts',async()=>{api([]);render(App);await unlock();expect(await screen.findByText('Add your first account')).toBeTruthy();expect(screen.getByRole('button',{name:'Add account'})).toBeTruthy();expect(screen.queryByRole('button',{name:'Assign money'})).toBeNull();expect(screen.queryByText('Give your money a job')).toBeNull();});
 it('opens category management as a separate focused view',async()=>{api();render(App);await unlock();await fireEvent.click(await screen.findByRole('button',{name:'Manage categories'}));expect(await screen.findByRole('heading',{name:'Manage categories',level:2})).toBeTruthy();expect(screen.queryByText('Ready to assign')).toBeNull();expect(screen.getByRole('button',{name:'Back to Budget'})).toBeTruthy();});
});
