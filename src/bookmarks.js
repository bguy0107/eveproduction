import { isListed } from './inventory.js';

const BLUEPRINT_CATEGORY = 9;

/** A bookmark that can't be made, with a reason for the person who asked. */
export class BookmarkError extends Error {}

/** The item whose page a bookmark opens. A blueprint has no page of its own, so it leads to the one of what it makes. Null without a page. */
function pageOf(data, type) {
  const id = type?.categoryId === BLUEPRINT_CATEGORY ? data.recipes.get(type.id)?.productId : type?.id;
  return data.recipeByProduct.has(id) || isListed(data.types.get(id)) ? id : null;
}

/** What someone bookmarked, first added first, so the others stay in place when one is added. */
export const bookmarks = (db, data, userId) => db.prepare('SELECT type_id FROM bookmarks WHERE user_id = ? ORDER BY added_at, rowid').all(userId)
  .map((b) => data.types.get(b.type_id)).filter((type) => pageOf(data, type))
  .map((type) => ({ typeId: type.id, name: type.name, blueprint: type.categoryId === BLUEPRINT_CATEGORY, pageId: pageOf(data, type) }));

export function addBookmark(db, data, userId, typeId, now) {
  const type = Number.isInteger(typeId) && data.types.get(typeId);
  if (!type) throw new BookmarkError('EVE has no such item.');
  if (!pageOf(data, type)) throw new BookmarkError(`${type.name} can’t be bookmarked, because it has no page here.`);
  db.prepare('INSERT INTO bookmarks (user_id, type_id, added_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING').run(userId, typeId, now);
}

export const removeBookmark = (db, userId, typeId) => db.prepare('DELETE FROM bookmarks WHERE user_id = ? AND type_id = ?').run(userId, typeId);
