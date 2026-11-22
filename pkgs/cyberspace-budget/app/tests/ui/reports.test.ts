// @vitest-environment jsdom
import {afterEach,describe,expect,it,vi} from 'vitest';
import {cleanup,fireEvent,render,screen,waitFor} from '@testing-library/svelte';
import Reports from '../../src/Reports.svelte';
import ImportedPlanHistory from '../../src/ImportedPlanHistory.svelte';
import App from '../../src/App.svelte';

afterEach(()=>{cleanup();document.body.innerHTML='';vi.restoreAllMocks();});
const report={expenseMinor:-90071992547409,incomeMinor:123456789012345,groups:[{key:'food-id',amount:-90071992547409,transactionIds:['t1']}],transactions:[{id:'t1',date:'2025-04-03',type:'card-refund',account:'a1',category:'food-id',amount:-90071992547409,group:'food-id'}]};

describe('Reports',()=>{
 it('mounts through App navigation and defers assistant reads until explicitly opened',async()=>{
  const appProjection={bankBalances:{a1:10000},totalBankCash:10000,envelopes:{},cardReserves:{},liabilities:{},cardCredits:{},totalBudgetAssets:10000,readyToAssign:10000,incomeTotal:0,expenseTotal:0,uncategorized:[],sourceEventIds:[]};
  const fetch=vi.fn(async(url:string)=>new Response(JSON.stringify(url==='/api/ui-bootstrap'?{mode:'network'}:url==='/api/accounts'?{accounts:[{id:'a1',name:'Everyday account',type:'checking',closed:false}]}:url.includes('category-metadata')?{categories:[{id:'food-id',name:'Food',archived:false,resolved:true}],groups:[]}:url.includes('/api/unified/events')?{events:[],cursor:0}:url.includes('projection')?appProjection:{}),{status:200}));
  vi.stubGlobal('fetch',fetch);render(App);
  await screen.findByRole('navigation',{name:'Main navigation'});
  await fireEvent.click(screen.getByRole('button',{name:'Reports'}));
  expect(await screen.findByRole('heading',{name:'Reports'})).toBeTruthy();
  expect(screen.getByRole('heading',{name:'Spending'})).toBeTruthy();
  expect(screen.getByLabelText('Account')).toBeTruthy();expect(screen.getByLabelText('Category')).toBeTruthy();
  expect(fetch.mock.calls.some(([url])=>String(url).includes('/report/status')||String(url)==='/api/agent-jobs')).toBe(false);
  await fireEvent.click(screen.getByRole('button',{name:'Ask assistant'}));
  await waitFor(()=>expect(fetch.mock.calls.some(([url])=>String(url).includes('/report/status'))).toBe(true));
  await fireEvent.click(screen.getByRole('button',{name:'Imported budget history'}));
  await fireEvent.input(screen.getByLabelText('Imported plan month'),{target:{value:'2025-04'}});
  await fireEvent.click(screen.getByRole('button',{name:'Load month'}));
  await waitFor(()=>expect(fetch.mock.calls.some(([url])=>String(url).includes('/import-history')&&String(url).includes('2025-04'))).toBe(true));
 });
 it('defaults to native Spending with explicit coverage and no provider requests',()=>{
  const fetch=vi.fn();vi.stubGlobal('fetch',fetch);
  render(Reports,{props:{token:'synthetic',accounts:[{id:'a1',name:'Everyday account'}],categories:[{id:'food-id',name:'Food'}]}});
  expect(screen.getByRole('heading',{name:'Spending'})).toBeTruthy();
  expect(screen.getByText(/Spending recorded in this app/)).toBeTruthy();
  expect(screen.getByText(/imported register.*excluded/i)).toBeTruthy();
  expect(fetch).not.toHaveBeenCalled();
 });
 it('submits named filter IDs, groups, renders exact signed values and reveals transactions',async()=>{
  const fetch=vi.fn(async(_url:string)=>new Response(JSON.stringify(report)) );vi.stubGlobal('fetch',fetch);
  render(Reports,{props:{token:'synthetic',accounts:[{id:'a1',name:'Everyday account'}],categories:[{id:'food-id',name:'Food'}]}});
  await fireEvent.change(screen.getByLabelText('Account'),{target:{value:'a1'}});
  await fireEvent.change(screen.getByLabelText('Category'),{target:{value:'food-id'}});
  await fireEvent.change(screen.getByLabelText('Report grouping'),{target:{value:'month'}});
  await fireEvent.click(screen.getByRole('button',{name:'Run report'}));
  await waitFor(()=>expect(fetch).toHaveBeenCalledTimes(1));
  const url=new URL(String(fetch.mock.calls[0][0]),'http://localhost');
  expect(url.searchParams.get('account')).toBe('a1');expect(url.searchParams.get('category')).toBe('food-id');expect(url.searchParams.get('groupBy')).toBe('month');
  expect((await screen.findAllByText('−900719925474.09')).length).toBe(2);
  expect(screen.getByText('1234567890123.45')).toBeTruthy();
  await fireEvent.click(screen.getByRole('button',{name:/transactions/i}));
  expect(screen.getByText(/2025-04-03 · Food · Everyday account/)).toBeTruthy();
  expect(screen.getByText(/Food · Everyday account/)).toBeTruthy();
 });
 it('shows bounded API failure and narrow-range recovery guidance',async()=>{
  vi.stubGlobal('fetch',vi.fn(async()=>new Response(JSON.stringify({error:'report exceeds 500 transactions; narrow the date range or filters'}),{status:400})));
  render(Reports,{props:{token:'synthetic'}});await fireEvent.click(screen.getByRole('button',{name:'Run report'}));
  expect(await screen.findByRole('alert')).toBeTruthy();expect(screen.getByText(/narrow the date range or filters/i)).toBeTruthy();
 });
 it('keeps the latest selected month when older deferred replies arrive',async()=>{
  let resolveOld!:(response:Response)=>void;
  const fetch=vi.fn((url:string)=>url.includes('month=2025-04')?new Promise<Response>(resolve=>{resolveOld=resolve;}):Promise.resolve(new Response(JSON.stringify({rows:[{cursor:2,normalized:{month:'2025-05',categoryId:'b',categoryName:'May category',assignedMinor:200,activityMinor:0,availableMinor:200}}],total:2,hasMore:true,nextCursor:3}))));
  vi.stubGlobal('fetch',fetch);render(ImportedPlanHistory,{props:{token:'synthetic'}});
  const month=screen.getByLabelText('Imported plan month');await fireEvent.input(month,{target:{value:'2025-04'}});await fireEvent.click(screen.getByRole('button',{name:'Load month'}));
  await fireEvent.input(month,{target:{value:'2025-05'}});await fireEvent.click(screen.getByRole('button',{name:'Load month'}));
  expect(await screen.findByText('May category')).toBeTruthy();expect(screen.getByRole('button',{name:'Load more imported plan history'})).toBeTruthy();
  resolveOld(new Response(JSON.stringify({rows:[{cursor:1,normalized:{month:'2025-04',categoryId:'a',categoryName:'April category',assignedMinor:100,activityMinor:0,availableMinor:100}}],hasMore:true,nextCursor:2})));
  await new Promise(resolve=>setTimeout(resolve,0));expect(screen.queryByText('April category')).toBeNull();expect(screen.getByText('May category')).toBeTruthy();
 });
});
