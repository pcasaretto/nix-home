// @vitest-environment jsdom
import {afterEach,describe,expect,it,vi} from 'vitest';
import {fireEvent,render,screen} from '@testing-library/svelte';
import Activity from '../../src/Activity.svelte';
import TransactionEntry from '../../src/TransactionEntry.svelte';

afterEach(()=>{document.body.innerHTML='';vi.restoreAllMocks();});

describe('Activity slice',()=>{
  it('shows recent transactions and opens a focused named-account expense form',async()=>{
    const save=vi.fn();
    const view=render(Activity,{props:{events:[
      {id:'old',type:'cash-spend',effectiveDate:'2026-11-01',account:'checking',category:'food',amount:425},
      {id:'new',type:'income',effectiveDate:'2026-11-12',account:'checking',amount:1000}
    ],accounts:[{id:'checking',name:'Main checking',type:'checking'}],categories:[{id:'food',name:'Food'}],onSave:save,initialAccountId:'checking'}});
    expect(screen.getAllByText(/Main checking/)).toHaveLength(2);
    expect(screen.getByText(/Food/)).toBeTruthy();
    expect(screen.queryByLabelText('Entry type')).toBeNull();
    view.unmount();
    render(TransactionEntry,{props:{open:true,initialAccountId:'checking',accounts:[{id:'checking',name:'Main checking',type:'checking'}],categories:[{id:'food',name:'Food'}],onSave:save}});
    expect(screen.getByRole('dialog',{name:'New transaction'})).toBeTruthy();
    expect((screen.getByLabelText('Account') as HTMLSelectElement).value).toBe('checking');
    const spending=screen.getByRole('radio',{name:'Spending'}) as HTMLInputElement;
    const income=screen.getByRole('radio',{name:'Income'}) as HTMLInputElement;
    expect(screen.getByRole('group',{name:'Transaction type'})).toBeTruthy();
    expect(spending.checked).toBe(true);expect(income.checked).toBe(false);
    expect(screen.getByRole('button',{name:'Choose category'})).toBeTruthy();
    await fireEvent.input(screen.getByLabelText('Amount'),{target:{value:'12.34'}});
    const date=screen.getByLabelText('Date') as HTMLInputElement;await fireEvent.input(date,{target:{value:'2026-11-10'}});
    await fireEvent.click(income);
    expect(income.checked).toBe(true);expect(spending.checked).toBe(false);
    expect((screen.getByLabelText('Amount') as HTMLInputElement).value).toBe('12.34');expect(date.value).toBe('2026-11-10');
    await fireEvent.click(spending);
    expect(spending.checked).toBe(true);expect(income.checked).toBe(false);expect(document.querySelectorAll('input[name="transaction-type"]:checked')).toHaveLength(1);
    await fireEvent.click(screen.getByRole('button',{name:'Choose category'}));
    expect(document.activeElement).toBe(screen.getByLabelText('Search categories'));
    await fireEvent.click(screen.getByRole('option',{name:'Food'}));
    expect(screen.getByRole('button',{name:'Food'})).toBeTruthy();
    await fireEvent.click(screen.getByRole('button',{name:'Save transaction'}));
    expect(save).toHaveBeenCalledExactlyOnceWith({type:'cash-spend',account:'checking',category:'food',amount:1234,effectiveDate:'2026-11-10'});
  });
  it('shows imported and native activity together with source signs and paginates',async()=>{
    const imported=(cursor:number,payee:string,inflowMinor:number,outflowMinor:number)=>({cursor,account:'checking',normalized:{date:'2026-11-10',accountId:'checking',accountName:'Legacy checking',payee,memo:'memo',cleared:'Cleared',categoryId:'food',categoryName:'Food',groupName:'Living',inflowMinor,outflowMinor}});
    const fetch=vi.fn(async(url:string)=>{if(url.includes('cursor=0'))return new Response(JSON.stringify({rows:[imported(1,'Market',0,1250)],total:2,hasMore:true,nextCursor:1}));return new Response(JSON.stringify({rows:[imported(2,'Refund',500,0)],total:2,hasMore:false,nextCursor:null}));});vi.stubGlobal('fetch',fetch);
    render(Activity,{props:{token:'synthetic',events:[{id:'native',type:'income',effectiveDate:'2026-11-12',account:'checking',amount:2000}],accounts:[{id:'checking',name:'Checking',type:'checking'}]}});
    expect(await screen.findByText(/Market/)).toBeTruthy();expect(screen.getByText('+20.00')).toBeTruthy();expect(screen.getByText('−12.50')).toBeTruthy();
    await fireEvent.click(screen.getByRole('button',{name:'Load more'}));expect(await screen.findByText(/Refund/)).toBeTruthy();expect(screen.getByText('+5.00')).toBeTruthy();expect(fetch).toHaveBeenCalledTimes(2);
  });
  it('retains loaded rows and retries a failed append at the same cursor',async()=>{
    const archive=(cursor:number,payee:string)=>({cursor,account:'checking',normalized:{date:'2026-11-10',accountId:'checking',accountName:'Checking',payee,memo:'',cleared:'',categoryId:null,categoryName:'',groupName:'',inflowMinor:0,outflowMinor:100}});
    const fetch=vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({rows:[archive(1,'First')],total:2,hasMore:true,nextCursor:1}))).mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(new Response(JSON.stringify({rows:[archive(2,'Second')],total:2,hasMore:false,nextCursor:null})));
    vi.stubGlobal('fetch',fetch);
    render(Activity,{props:{token:'synthetic',accounts:[{id:'checking',name:'Checking',type:'checking'}],initialAccountId:'checking'}});
    expect(await screen.findByText('First')).toBeTruthy();
    await fireEvent.click(screen.getByRole('button',{name:'Load more'}));
    expect(await screen.findByText(/offline/)).toBeTruthy();expect(screen.getByText('First')).toBeTruthy();
    await fireEvent.click(screen.getByRole('button',{name:'Retry imported history'}));
    expect(await screen.findByText('Second')).toBeTruthy();expect(screen.getByText('First')).toBeTruthy();
    expect(fetch.mock.calls.map(([url])=>new URL(String(url),'http://localhost').searchParams.get('cursor'))).toEqual(['0','1','1']);
  });
  it('uses payee then memo then category without generic labels or duplicated text',async()=>{
    const fetch=vi.fn(async()=>new Response(JSON.stringify({rows:[
      {cursor:1,account:'checking',normalized:{date:'2026-11-10',accountId:'checking',accountName:'Synthetic account',payee:'  Long synthetic merchant name that wraps on a phone  ',memo:'same title',categoryName:'Food',inflowMinor:0,outflowMinor:1250}},
      {cursor:2,account:'checking',normalized:{date:'2026-11-09',accountId:'checking',accountName:'Synthetic account',payee:' ',memo:'  Memo fallback  ',categoryName:'Food',inflowMinor:500,outflowMinor:0}},
      {cursor:3,account:'checking',normalized:{date:'2026-11-08',accountId:'checking',accountName:'Synthetic account',payee:'',memo:' ',categoryName:'Food',inflowMinor:0,outflowMinor:25}},
      {cursor:4,account:'checking',normalized:{date:'2026-11-07',accountId:'checking',accountName:'Synthetic account',payee:' ',memo:'  ',categoryName:' ',inflowMinor:0,outflowMinor:10}}
    ],total:4,hasMore:false,nextCursor:null})));vi.stubGlobal('fetch',fetch);
    render(Activity,{props:{events:[],accounts:[{id:'checking',name:'Synthetic account',type:'checking'}],token:'synthetic',initialAccountId:'checking'}});
    const merchant=await screen.findByText('Long synthetic merchant name that wraps on a phone');
    expect(merchant.tagName).toBe('STRONG');expect(merchant.parentElement?.querySelector('small')?.textContent).not.toContain('Long synthetic merchant name');
    expect(screen.getByText('Memo fallback').tagName).toBe('STRONG');
    const categoryTitle=screen.getAllByText('Food').find(element=>element.tagName==='STRONG');expect(categoryTitle).toBeTruthy();
    expect(screen.getByText('−12.50')).toBeTruthy();expect(screen.getByText('+5.00')).toBeTruthy();expect(screen.getByText('−0.25')).toBeTruthy();expect(screen.getByText('−0.10')).toBeTruthy();
    expect(document.body.textContent).not.toContain('Imported transaction');
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
