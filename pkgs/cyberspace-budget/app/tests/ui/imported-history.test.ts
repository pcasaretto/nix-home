// @vitest-environment jsdom
import {afterEach,describe,expect,it,vi} from 'vitest';
import {cleanup,fireEvent,render,screen} from '@testing-library/svelte';
import AccountsHub from '../../src/AccountsHub.svelte';
import ImportedPlanHistory from '../../src/ImportedPlanHistory.svelte';

afterEach(()=>{cleanup();document.body.innerHTML='';vi.restoreAllMocks();});
describe('imported history UI',()=>{
 it('loads imported account register filtered by stable account ID',async()=>{
  const normalized={date:'2025-04-03',accountId:'tracking-id',accountName:'Archived cash',payee:'Archive shop',memo:'memo',cleared:'Cleared',categoryId:'food',categoryName:'Food',groupName:'Home',inflowMinor:0,outflowMinor:1234};
  const fetch=vi.fn(async(url:string)=>{if(url==='/api/accounts')return new Response(JSON.stringify({revision:1,accounts:[{id:'tracking-id',name:'Archived cash',type:'tracking',closed:false,balance:4500}]}));if(url.includes('/api/unified/events'))return new Response(JSON.stringify({events:[],cursor:1}));if(url==='/api/accounts/reconciliations')return new Response(JSON.stringify({records:[]}));if(url.includes('/api/import-history'))return new Response(JSON.stringify({rows:[{cursor:1,account:'tracking-id',normalized}],total:1,hasMore:false,nextCursor:null}));return new Response('{}');});vi.stubGlobal('fetch',fetch);
  render(AccountsHub,{props:{token:'synthetic'}});await fireEvent.click(await screen.findByRole('button',{name:/Archived cash tracking/}));expect(await screen.findByText(/Archive shop/)).toBeTruthy();expect(screen.queryByRole('button',{name:'Add transaction'})).toBeNull();expect(screen.queryByRole('button',{name:'Transfer'})).toBeNull();expect(screen.queryByRole('button',{name:'Reconcile'})).toBeNull();expect(fetch.mock.calls.some(([url])=>String(url).includes('kind=Register')&&String(url).includes('account=tracking-id')&&String(url).includes('limit=100'))).toBe(true);
 });
 it('requests the selected Plan month and renders source Assigned, Activity, Available values',async()=>{
  const fetch=vi.fn(async(url:string)=>{const query=new URL(url,'http://localhost').searchParams;const month=query.get('month');return new Response(JSON.stringify({rows:month==='2025-04'?[{cursor:4,normalized:{month:'2025-04',categoryId:'food',categoryName:'Food',groupName:'Home',assignedMinor:12000,activityMinor:-3500,availableMinor:8500}}]:[],total:1,hasMore:false,nextCursor:null}));});vi.stubGlobal('fetch',fetch);
  render(ImportedPlanHistory,{props:{token:'synthetic'}});await fireEvent.input(screen.getByLabelText('Imported plan month'),{target:{value:'2025-04'}});await fireEvent.click(screen.getByRole('button',{name:'Load month'}));expect(await screen.findByText('Food')).toBeTruthy();expect(screen.getByText('120.00')).toBeTruthy();expect(screen.getByText('−35.00')).toBeTruthy();expect(screen.getByText('85.00')).toBeTruthy();expect(fetch.mock.calls.some(([url])=>String(url).includes('kind=Plan')&&String(url).includes('month=2025-04'))).toBe(true);
 });
});
