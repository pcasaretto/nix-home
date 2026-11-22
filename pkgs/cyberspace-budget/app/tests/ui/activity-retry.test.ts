// @vitest-environment jsdom
import {afterEach,describe,expect,it,vi} from 'vitest';
import {fireEvent,render,screen,waitFor} from '@testing-library/svelte';
import App from '../../src/App.svelte';

afterEach(()=>{document.body.innerHTML='';vi.restoreAllMocks();});

describe('Activity uncertain save guard',()=>{
 it('requires a successful refresh before another transaction after an unknown save outcome',async()=>{
  let writes=0;
  const projection={accounts:{checking:10000},bankBalances:{checking:10000},cardCredit:{},cardReserves:{},cardFundingGaps:{},liabilities:{},envelopes:{food:0},readyToAssign:10000,expenseMinor:0,incomeMinor:0};
  const fetchMock=vi.fn().mockImplementation((url:string,opts?:RequestInit)=>{
   if(url==='/api/ui-bootstrap')return Promise.resolve(new Response(JSON.stringify({mode:'network'}),{status:200}));
   if(url==='/api/accounts')return Promise.resolve(new Response(JSON.stringify({revision:0,accounts:[{id:'checking',name:'Main checking',type:'checking',closed:false,balance:10000}]}),{status:200}));
   if(String(url).includes('/category-metadata'))return Promise.resolve(new Response(JSON.stringify({revision:0,categories:[{id:'food',name:'Food',archived:false,resolved:true}],groups:[]}),{status:200}));
   if(String(url)==='/api/unified/events'&&opts?.method==='POST'){writes++;return Promise.reject(new TypeError('connection lost'));}
   if(String(url).includes('/api/unified/events?'))return Promise.resolve(new Response(JSON.stringify({events:[],cursor:0}),{status:200}));
   if(String(url).includes('projection'))return Promise.resolve(new Response(JSON.stringify(projection),{status:200}));
   return Promise.resolve(new Response(JSON.stringify({}),{status:200}));
  });
  vi.stubGlobal('fetch',fetchMock);render(App);
  await screen.findByRole('navigation',{name:'Main navigation'});
  await fireEvent.click(screen.getByRole('button',{name:'Activity'}));
  await fireEvent.click(screen.getByRole('button',{name:'Add transaction'}));
  await fireEvent.change(screen.getByLabelText('Account'),{target:{value:'checking'}});
  await fireEvent.click(screen.getByRole('button',{name:'Choose category'}));await fireEvent.click(screen.getByRole('option',{name:'Food'}));
  await fireEvent.input(screen.getByLabelText('Amount'),{target:{value:'12.34'}});
  await fireEvent.click(screen.getByRole('button',{name:'Save transaction'}));
  await screen.findByRole('alert');
  await fireEvent.click(screen.getByRole('button',{name:'Save transaction'}));
  await screen.findByText(/Refresh activity and review the saved result/);
  expect(writes).toBe(1);
 });
 it('keeps a confirmed save visible and blocks resubmission when the follow-up refresh fails',async()=>{
  let writes=0,posted=false,failedRefreshes=0;
  const projection={accounts:{checking:10000},bankBalances:{checking:10000},cardCredit:{},cardReserves:{},cardFundingGaps:{},liabilities:{},envelopes:{food:0},readyToAssign:10000,expenseMinor:0,incomeMinor:0};
  const fetchMock=vi.fn().mockImplementation((url:string,opts?:RequestInit)=>{
   if(url==='/api/ui-bootstrap')return Promise.resolve(new Response(JSON.stringify({mode:'network'}),{status:200}));
   if(url==='/api/accounts')return Promise.resolve(new Response(JSON.stringify({revision:0,accounts:[{id:'checking',name:'Main checking',type:'checking',closed:false,balance:10000}]}),{status:200}));
   if(String(url).includes('/category-metadata'))return Promise.resolve(new Response(JSON.stringify({revision:0,categories:[{id:'food',name:'Food',archived:false,resolved:true}],groups:[]}),{status:200}));
   if(String(url)==='/api/unified/events'&&opts?.method==='POST'){writes++;posted=true;return Promise.resolve(new Response(JSON.stringify({eventCount:1}),{status:201}));}
   if(String(url).includes('/api/unified/events?')){if(posted&&failedRefreshes++<2)return Promise.resolve(new Response('unavailable',{status:503}));return Promise.resolve(new Response(JSON.stringify({events:[],cursor:0}),{status:200}));}
   if(String(url).includes('projection'))return Promise.resolve(new Response(JSON.stringify(projection),{status:200}));
   return Promise.resolve(new Response(JSON.stringify({}),{status:200}));
  });
  vi.stubGlobal('fetch',fetchMock);render(App);
  await screen.findByRole('navigation',{name:'Main navigation'});
  await fireEvent.click(screen.getByRole('button',{name:'Activity'}));
  await fireEvent.click(screen.getByRole('button',{name:'Add transaction'}));
  await fireEvent.change(screen.getByLabelText('Account'),{target:{value:'checking'}});
  await fireEvent.click(screen.getByRole('button',{name:'Choose category'}));await fireEvent.click(screen.getByRole('option',{name:'Food'}));
  await fireEvent.input(screen.getByLabelText('Amount'),{target:{value:'12.34'}});
  await fireEvent.click(screen.getByRole('button',{name:'Save transaction'}));
  await screen.findByText(/Transaction saved, but the activity list could not be refreshed/i);
  await waitFor(()=>expect(screen.queryByRole('dialog')).toBeNull());
  expect(screen.queryByRole('button',{name:'Save transaction'})).toBeNull();
  expect(screen.getByText(/saved, but the activity list could not be refreshed/i)).toBeTruthy();
  await fireEvent.click(screen.getByRole('button',{name:'Activity'}));
  expect(await screen.findByText(/Transaction saved, but the activity list could not be refreshed/i)).toBeTruthy();
  expect(screen.getByRole('alert')).toBeTruthy();
  await fireEvent.click(screen.getByRole('button',{name:'Add transaction'}));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(writes).toBe(1);
  await fireEvent.click(screen.getByRole('button',{name:'Activity'}));
  await screen.findByText(/Activity refreshed. Review the saved result/i);
  await fireEvent.click(screen.getByRole('button',{name:'Add transaction'}));
  expect(await screen.findByRole('dialog')).toBeTruthy();
  expect(writes).toBe(1);
 });
});
