export type CategoryMetadataEvent =
  | { id: string; type: 'group-created'; groupId: string; name: string; order: number }
  | { id: string; type: 'group-renamed'; groupId: string; name: string }
  | { id: string; type: 'category-created'; categoryId: string; name: string; groupId: string | null; order: number }
  | { id: string; type: 'category-renamed'; categoryId: string; name: string }
  | { id: string; type: 'category-moved'; categoryId: string; groupId: string | null }
  | { id: string; type: 'category-archived'; categoryId: string };

export interface GroupMetadata { id: string; name: string; order: number }
export interface CategoryMetadata { id: string; name: string; groupId: string | null; order: number; archived: boolean; resolved: boolean }
export interface CategoryMetadataProjection { groups: GroupMetadata[]; categories: CategoryMetadata[]; revision: number }
const validId = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0;
const validName = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0 && value.length <= 120;

export function projectCategoryMetadata(events: readonly CategoryMetadataEvent[], revision = events.length): CategoryMetadataProjection {
  const groups = new Map<string, GroupMetadata>();
  const categories = new Map<string, CategoryMetadata>();
  const ids = new Set<string>();
  for (const event of events) {
    if (!event || !validId(event.id) || ids.has(event.id)) throw Error('invalid or duplicate metadata event ID');
    ids.add(event.id);
    const fields: Record<CategoryMetadataEvent['type'], string[]> = {
      'group-created':['groupId','name','order'], 'group-renamed':['groupId','name'],
      'category-created':['categoryId','name','groupId','order'], 'category-renamed':['categoryId','name'],
      'category-moved':['categoryId','groupId'], 'category-archived':['categoryId'],
    };
    const expected=fields[event.type];
    if(!expected||Object.keys(event).sort().join(',')!==['id','type',...expected].sort().join(','))throw Error('invalid category metadata event payload');
    switch (event.type) {
      case 'group-created':
        if (!validId(event.groupId) || !validName(event.name) || !Number.isSafeInteger(event.order) || event.order < 0 || groups.has(event.groupId)) throw Error('invalid or duplicate group');
        groups.set(event.groupId, { id: event.groupId, name: event.name.trim(), order: event.order }); break;
      case 'group-renamed': {
        const group = groups.get(event.groupId);
        if (!group || !validName(event.name)) throw Error('unknown group or invalid name');
        groups.set(event.groupId, { ...group, name: event.name.trim() }); break;
      }
      case 'category-created':
        if (!validId(event.categoryId) || !validName(event.name) || !Number.isSafeInteger(event.order) || event.order < 0 || categories.has(event.categoryId) || event.groupId !== null && !groups.has(event.groupId)) throw Error('invalid category or unknown group');
        categories.set(event.categoryId, { id: event.categoryId, name: event.name.trim(), groupId: event.groupId, order: event.order, archived: false, resolved: true }); break;
      case 'category-renamed': {
        const category = categories.get(event.categoryId);
        if (!category || category.archived || !validName(event.name)) throw Error('unknown or archived category, or invalid name');
        categories.set(event.categoryId, { ...category, name: event.name.trim() }); break;
      }
      case 'category-moved': {
        const category = categories.get(event.categoryId);
        if (!category || category.archived || event.groupId !== null && !groups.has(event.groupId)) throw Error('unknown or archived category, or unknown group');
        categories.set(event.categoryId, { ...category, groupId: event.groupId }); break;
      }
      case 'category-archived': {
        const category = categories.get(event.categoryId);
        if (!category || category.archived) throw Error('unknown or already archived category');
        categories.set(event.categoryId, { ...category, archived: true }); break;
      }
      default: throw Error('unsupported category metadata event');
    }
  }
  return Object.freeze({ groups: [...groups.values()].sort((a,b) => a.order-b.order || a.id.localeCompare(b.id)), categories: [...categories.values()].sort((a,b) => a.order-b.order || a.id.localeCompare(b.id)), revision });
}

export function resolveLegacyCategories(events: readonly { category?: string | null; categoryId?: string | null }[], projection: CategoryMetadataProjection): CategoryMetadataProjection {
  const known = new Set(projection.categories.map(category => category.id));
  const legacy = new Map<string, CategoryMetadata>();
  for (const event of events) {
    const id = event.category ?? event.categoryId;
    if (typeof id === 'string' && id.trim() && !known.has(id)) legacy.set(id, { id, name: id, groupId: null, order: Number.MAX_SAFE_INTEGER, archived: false, resolved: false });
  }
  return Object.freeze({ ...projection, categories: [...projection.categories, ...legacy.values()].sort((a,b) => a.order-b.order || a.id.localeCompare(b.id)) });
}
