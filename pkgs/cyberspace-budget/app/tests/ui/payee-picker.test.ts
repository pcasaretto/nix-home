// @vitest-environment jsdom
import {afterEach,expect,it,vi} from 'vitest';
import {render,screen,fireEvent,cleanup} from '@testing-library/svelte';
import {tick} from 'svelte';
import TransactionEntry from '../../src/TransactionEntry.svelte';
const props={open:true,accounts:[{id:'bank',name:'Synthetic bank',type:'checking'}],categories:[{id:'food',name:'Food'}],onSave:vi.fn(async()=>{}),onClose:vi.fn()};
afterEach(()=>{cleanup();vi.restoreAllMocks();vi.unstubAllGlobals();});
it('invalidates old suggestions immediately when the payee query changes',async()=>{
 let resolveOld!:(value:Response)=>void;
 vi.stubGlobal('fetch',vi.fn(()=>new Promise<Response>(resolve=>{resolveOld=resolve;})));
 render(TransactionEntry,{props});await fireEvent.click(screen.getByRole('button',{name:'Choose payee'}));
 await fireEvent.input(screen.getByLabelText('Find or add a payee'),{target:{value:'New shop'}});
 resolveOld(new Response(JSON.stringify({payees:['Old shop']}),{status:200}));
 await new Promise(resolve=>setTimeout(resolve,0));await tick();
 expect(screen.queryByRole('button',{name:'Old shop'})).toBeNull();
 expect((screen.getByLabelText('Find or add a payee') as HTMLInputElement).value).toBe('New shop');
});
it('locks the viewport and switches to one payee pane without discarding the draft',async()=>{
 vi.stubGlobal('fetch',vi.fn(async()=>new Response(JSON.stringify({payees:['Saved shop']}),{status:200})));
 render(TransactionEntry,{props});const host=document.querySelector<HTMLElement>('.transaction-scrim')!;
 expect(host.style.getPropertyValue('--entry-visual-height')).toMatch(/px$/);expect(document.body.style.position).toBe('fixed');
 await fireEvent.input(screen.getByLabelText('Amount'),{target:{value:'12.34'}});await fireEvent.click(screen.getByRole('button',{name:'Choose payee'}));
 expect(screen.getAllByRole('dialog')).toHaveLength(1);expect(screen.getByRole('dialog',{name:'Payee picker'})).toBeTruthy();expect(screen.queryByLabelText('Amount')).toBeNull();
 await fireEvent.click(screen.getByRole('button',{name:'Back'}));expect((screen.getByLabelText('Amount') as HTMLInputElement).value).toBe('12.34');expect(document.body.style.position).toBe('fixed');
});
it('traps focus inside the payee picker and handles keyboard choice without discarding the outer draft',async()=>{
 vi.stubGlobal('fetch',vi.fn(async()=>new Response(JSON.stringify({payees:['Saved shop']}),{status:200})));
 render(TransactionEntry,{props});await fireEvent.input(screen.getByLabelText('Amount'),{target:{value:'12.34'}});
 await fireEvent.click(screen.getByRole('button',{name:'Choose payee'}));const choice=await screen.findByRole('button',{name:'Saved shop'});
 const back=screen.getByRole('button',{name:'Back'});back.focus();await fireEvent.keyDown(back,{key:'Tab',shiftKey:true});expect(document.activeElement).toBe(choice);
 const search=screen.getByLabelText('Find or add a payee');search.focus();await fireEvent.keyDown(search,{key:'ArrowDown'});expect(document.activeElement).toBe(choice);
 await fireEvent.keyDown(choice,{key:'Escape'});expect(screen.queryByRole('dialog',{name:'Payee picker'})).toBeNull();
 expect(screen.getByRole('button',{name:'Choose payee'}));expect((screen.getByLabelText('Amount') as HTMLInputElement).value).toBe('12.34');expect(document.activeElement).toBe(screen.getByRole('button',{name:'Choose payee'}));
});
it('traps focus without landing on the invisible clear action when no payees exist',async()=>{
 vi.stubGlobal('fetch',vi.fn(async()=>new Response(JSON.stringify({payees:[]}),{status:200})));
 render(TransactionEntry,{props});await fireEvent.click(screen.getByRole('button',{name:'Choose payee'}));await screen.findByText('No payees yet. Enter a name to add one.');
 const back=screen.getByRole('button',{name:'Back'});back.focus();await fireEvent.keyDown(back,{key:'Tab',shiftKey:true});expect(document.activeElement).toBe(screen.getByLabelText('Find or add a payee'));
});
it('restores main scroll on picker Back and keeps category clear-search available',async()=>{
 render(TransactionEntry,{props:{...props,categories:[{id:'food',name:'Food'},{id:'rent',name:'Rent'}]}});
 let main=document.querySelector<HTMLElement>('.transaction-body')!;main.scrollTop=186;
 await fireEvent.click(screen.getByRole('button',{name:'Choose category'}));const search=screen.getByLabelText('Search categories');await fireEvent.input(search,{target:{value:'Food'}});
 const clear=screen.getByRole('button',{name:'Clear search'});expect(clear.classList.contains('search-clear-visible')).toBe(true);await fireEvent.click(clear);expect((search as HTMLInputElement).value).toBe('');expect(document.activeElement).toBe(search);expect(clear.classList.contains('search-clear-visible')).toBe(false);
 await fireEvent.input(search,{target:{value:'Rent'}});expect(clear.classList.contains('search-clear-visible')).toBe(true);await fireEvent.click(screen.getByRole('button',{name:'Back'}));
 main=document.querySelector<HTMLElement>('.transaction-body')!;expect(main.scrollTop).toBe(186);expect(document.activeElement).toBe(screen.getByRole('button',{name:'Choose category'}));
});
it('uses neutral picker rows and keeps Save visually primary',async()=>{
 render(TransactionEntry,{props});
 expect(screen.getByRole('button',{name:'Choose payee'}).classList.contains('primary')).toBe(false);
 expect(screen.getByRole('button',{name:'Choose category'}).classList.contains('primary')).toBe(false);
 expect(screen.getByRole('button',{name:'Save transaction'}).classList.contains('primary')).toBe(true);
});
it('reveals and focuses the first invalid field only after explicit Save',async()=>{
 render(TransactionEntry,{props});expect(screen.queryByRole('alert')).toBeNull();
 await fireEvent.click(screen.getByRole('button',{name:'Save transaction'}));
 expect(screen.getByText('Enter an amount greater than zero.')).toBeTruthy();
 expect(screen.getByLabelText('Amount').getAttribute('aria-describedby')).toContain('amount-error');
 expect(document.activeElement).toBe(screen.getByLabelText('Amount'));
});
it('uses one in-shell discard pane and restores draft scroll and focus on Keep editing',async()=>{
 render(TransactionEntry,{props});const host=document.querySelector('.transaction-scrim');
 await fireEvent.input(screen.getByLabelText('Amount'),{target:{value:'12.34'}});
 document.querySelector<HTMLElement>('.transaction-body')!.scrollTop=120;
 await fireEvent.click(screen.getByRole('button',{name:'Close transaction entry'}));
 expect(document.querySelector('.transaction-scrim')).toBe(host);expect(screen.getAllByRole('dialog')).toHaveLength(1);
 const keep=screen.getByRole('button',{name:'Keep editing'});expect(document.activeElement).toBe(keep);
 await fireEvent.click(keep);expect(screen.getByLabelText('Amount')).toBeTruthy();
 expect(document.querySelector<HTMLElement>('.transaction-body')!.scrollTop).toBe(120);
 expect(document.activeElement).toBe(screen.getByLabelText('Amount'));
 await fireEvent.click(screen.getByRole('button',{name:'Close transaction entry'}));await fireEvent.keyDown(document.querySelector('.transaction-scrim')!,{key:'Escape'});expect(screen.getByLabelText('Amount')).toBeTruthy();expect((screen.getByLabelText('Amount') as HTMLInputElement).value).toBe('12.34');await fireEvent.click(screen.getByRole('button',{name:'Close transaction entry'}));await fireEvent.click(screen.getByRole('button',{name:'Discard draft'}));
 expect(props.onClose).toHaveBeenCalled();expect(document.querySelector('.transaction-scrim')).toBe(host);
});
