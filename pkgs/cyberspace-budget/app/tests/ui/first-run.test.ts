// @vitest-environment jsdom
import {afterEach,describe,expect,it,vi} from 'vitest';
import {fireEvent,render,screen} from '@testing-library/svelte';
import App from '../../src/App.svelte';

afterEach(()=>{document.body.innerHTML='';vi.restoreAllMocks();});
const projection={bankBalances:{},totalBankCash:0,envelopes:{},cardReserves:{},liabilities:{},cardCredits:{},totalBudgetAssets:0,readyToAssign:0,incomeTotal:0,expenseTotal:0,uncategorized:[],sourceEventIds:[]};
function api(accounts:unknown[]=[]){
 let accountList=accounts;
 const fetch=vi.fn(async(url:string,opts?:RequestInit)=>{
  if(url==='/api/accounts'&&opts?.method==='POST'){
   const body=JSON.parse(String(opts.body));accountList=[...accountList,{id:body.id,name:body.name,type:body.type,closed:false,balance:body.openingBalance}];
   return new Response(JSON.stringify({revision:2}),{status:201});
  }
  if(url==='/api/accounts')return new Response(JSON.stringify({revision:1,accounts:accountList}),{status:200});
  if(url==='/api/ui-bootstrap')return new Response(JSON.stringify({mode:'token'}),{status:200});
  if(String(url).includes('/category-metadata'))return new Response(JSON.stringify({revision:1,categories:[],groups:[]}),{status:200});
  if(String(url).includes('/api/unified/events'))return new Response(JSON.stringify({events:[],cursor:1}),{status:200});
  if(String(url).includes('/api/unified/projection'))return new Response(JSON.stringify(projection),{status:200});
  return new Response(JSON.stringify({events:[],cursor:1}),{status:200});
 });vi.stubGlobal('fetch',fetch);return fetch;
}
async function unlock(){await fireEvent.input(await screen.findByLabelText('Access key'),{target:{value:'synthetic-test-key'}});await fireEvent.click(screen.getByRole('button',{name:'Unlock'}));await screen.findByRole('navigation',{name:'Main navigation'});}
describe('first-run product flow',()=>{
 it('keeps locked screen free of workspace and developer controls',async()=>{render(App);expect(await screen.findByRole('heading',{name:/welcome to your budget/i})).toBeTruthy();expect(screen.getByLabelText('Access key')).toBeTruthy();expect(screen.queryByText(/offline unified workspace/i)).toBeNull();expect(screen.queryByText(/legacy card workspace/i)).toBeNull();expect(screen.queryByText(/bearer token/i)).toBeNull();});
 it('unlocks directly into the account-aware Budget empty state with one Add account action',async()=>{api();render(App);await unlock();expect(await screen.findByText('Add your first account')).toBeTruthy();expect(screen.getByRole('button',{name:'Add account'})).toBeTruthy();expect(screen.queryByLabelText('Account name')).toBeNull();expect(screen.queryByLabelText('New category name')).toBeNull();});
 it('creates a focused named checking account with the exact opening-balance append',async()=>{const f=api();render(App);await unlock();await fireEvent.click(await screen.findByRole('button',{name:'Add account'}));await fireEvent.click(await screen.findByRole('button',{name:'Add account'}));expect(screen.getByLabelText('Account name')).toBeTruthy();expect((screen.getByLabelText('Account type') as HTMLSelectElement).value).toBe('checking');expect(screen.queryByLabelText(/account id/i)).toBeNull();await fireEvent.input(screen.getByLabelText('Account name'),{target:{value:'Everyday checking'}});await fireEvent.input(screen.getByLabelText('Opening balance'),{target:{value:'1250.00'}});await fireEvent.click(screen.getByRole('button',{name:/create account/i}));expect(await screen.findByRole('heading',{name:'Everyday checking'})).toBeTruthy();expect(document.querySelector('.account-balance strong')?.textContent).toBe('1250.00');const post=f.mock.calls.find(c=>c[1]?.method==='POST'&&String(c[0])==='/api/accounts');expect(JSON.parse(String(post?.[1]?.body))).toMatchObject({name:'Everyday checking',type:'checking',openingBalance:125000,operationId:expect.any(String)});});
 it('places advanced controls behind Settings',async()=>{api();render(App);await unlock();await fireEvent.click(screen.getByRole('button',{name:/settings/i}));expect(await screen.findByText(/offline workspace/i)).toBeTruthy();expect(screen.getByLabelText(/local budget identity/i)).toBeTruthy();});
 it('provides phone-friendly primary navigation labels',async()=>{api();render(App);await unlock();const nav=screen.getByRole('navigation',{name:/main navigation/i});for(const label of ['Budget','Accounts','Activity','Reports'])expect(nav.textContent).toContain(label);});
});
