import { describe, expect, it } from 'vitest';
import { projectCategoryMetadata, resolveLegacyCategories, type CategoryMetadataEvent } from '../src/category-metadata.js';

const e = (id: string, type: CategoryMetadataEvent['type'], fields: Record<string, unknown> = {}) => ({ id, type, ...fields }) as CategoryMetadataEvent;

describe('append-only category metadata projection', () => {
  it('projects stable ordered identities through rename, move, and archive without losing the record', () => {
    const events: CategoryMetadataEvent[] = [e('g1','group-created',{groupId:'home',name:'Home',order:1}),e('g2','group-renamed',{groupId:'home',name:'Household'}),e('c1','category-created',{categoryId:'rent',name:'Rent',groupId:'home',order:0}),e('c2','category-renamed',{categoryId:'rent',name:'Mortgage'}),e('c3','category-moved',{categoryId:'rent',groupId:null}),e('c4','category-archived',{categoryId:'rent'})];
    expect(projectCategoryMetadata(events,9)).toMatchObject({revision:9,groups:[{id:'home',name:'Household'}],categories:[{id:'rent',name:'Mortgage',groupId:null,archived:true,resolved:true}]});
  });
  it('rejects invalid references, duplicate creation, and edits to archived categories', () => {
    expect(() => projectCategoryMetadata([e('c1','category-created',{categoryId:'food',name:'Food',groupId:'missing',order:0})])).toThrow(/unknown group/);
    expect(() => projectCategoryMetadata([e('g1','group-created',{groupId:'g',name:'Group',order:0}),e('g2','group-created',{groupId:'g',name:'Again',order:1})])).toThrow(/duplicate group/);
    expect(() => projectCategoryMetadata([e('g1','group-created',{groupId:'g',name:'Group',order:0}),e('c1','category-created',{categoryId:'food',name:'Food',groupId:'g',order:0}),e('c2','category-archived',{categoryId:'food'}),e('c3','category-renamed',{categoryId:'food',name:'Meal'})])).toThrow(/archived/);
  });
  it('retains unresolved legacy IDs as explicit metadata gaps without rewriting them', () => {
    const projection = resolveLegacyCategories([{category:'Food & Dining'},{category:'rent'},{categoryId:'food & dining'}], projectCategoryMetadata([e('g','group-created',{groupId:'living',name:'Living',order:0}),e('c','category-created',{categoryId:'rent',name:'Rent',groupId:'living',order:0})]));
    expect(projection.categories).toEqual(expect.arrayContaining([expect.objectContaining({id:'Food & Dining',resolved:false}),expect.objectContaining({id:'food & dining',resolved:false}),expect.objectContaining({id:'rent',resolved:true})]));
  });
});
