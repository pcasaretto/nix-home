import type { PendingEdit } from './edit-outbox';
import type { CategoryMetadataView } from './unified-client';

type MetadataEvent = Record<string, unknown> & { id: string; type: string };

/** Applies edits not yet represented by the server snapshot, preserving its confirmed revision. */
export function overlayCategoryRows(data: CategoryMetadataView, edits: PendingEdit[]): CategoryMetadataView {
  const groups = data.groups.map(group => ({ ...group }));
  const categories = data.categories.map(category => ({ ...category }));
  for (const edit of edits) {
    if (edit.path !== '/api/category-metadata/events' || edit.state === 'blocked' || (edit.state === 'confirmed' && edit.endRevision !== undefined && edit.endRevision <= data.revision)) continue;
    const events = edit.body.events;
    if (!Array.isArray(events)) continue;
    for (const raw of events) {
      const event = raw as MetadataEvent;
      switch (event.type) {
        case 'group-created':
          if (!groups.some(group => group.id === event.groupId)) groups.push({ id: String(event.groupId), name: String(event.name), order: Number(event.order) });
          break;
        case 'group-renamed': {
          const group = groups.find(row => row.id === event.groupId);
          if (group) group.name = String(event.name);
          break;
        }
        case 'category-created': {
          const category = categories.find(row => row.id === event.categoryId);
          if (category) Object.assign(category, { name: String(event.name), groupId: event.groupId as string | null, order: Number(event.order), archived: false, resolved: true });
          else categories.push({ id: String(event.categoryId), name: String(event.name), groupId: event.groupId as string | null, order: Number(event.order), archived: false, resolved: true });
          break;
        }
        case 'category-renamed': {
          const category = categories.find(row => row.id === event.categoryId);
          if (category && !category.archived) category.name = String(event.name);
          break;
        }
        case 'category-moved': {
          const category = categories.find(row => row.id === event.categoryId);
          if (category && !category.archived) category.groupId = event.groupId as string | null;
          break;
        }
        case 'category-archived': {
          const category = categories.find(row => row.id === event.categoryId);
          if (category) category.archived = true;
          break;
        }
      }
    }
  }
  groups.sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
  categories.sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
  return { groups, categories, revision: data.revision };
}
