import crypto from 'node:crypto';
import { and, asc, eq, inArray } from 'drizzle-orm';
import { db, parseJsonColumn } from '@/db';
import { folders, recipeFolders, recipes } from '@/db/schema';
import {
  inferAutoFolderSlugs,
  SYSTEM_FOLDERS,
} from '@/domain/folders';
import type { Ingredient } from '@/domain/types';

/**
 * Ensures the 4 system folders (Breakfast, Lunch, Dinner, Dessert) exist for a household.
 * On first initialization for a household (when any system folder was missing), idempotently
 * backfills existing household recipes that currently have zero folder assignments.
 */
export async function ensureHouseholdSystemFolders(
  householdId: string,
): Promise<Array<typeof folders.$inferSelect>> {
  const existing = await db
    .select()
    .from(folders)
    .where(eq(folders.householdId, householdId))
    .orderBy(asc(folders.sortOrder), asc(folders.name));

  const existingSlugs = new Set(existing.map((f) => f.slug));
  const missing = SYSTEM_FOLDERS.filter((sf) => !existingSlugs.has(sf.slug));

  if (missing.length === 0) {
    return existing;
  }

  for (const sf of missing) {
    try {
      await db.insert(folders).values({
        id: crypto.randomUUID(),
        householdId,
        name: sf.name,
        slug: sf.slug,
        isSystem: true,
        sortOrder: sf.sortOrder,
      });
    } catch (err) {
      // Ignore concurrent duplicate insert on unique (household_id, slug)
      const code =
        err && typeof err === 'object' && 'code' in err
          ? String((err as { code?: unknown }).code)
          : '';
      if (code !== 'ER_DUP_ENTRY') {
        throw err;
      }
    }
  }

  const allFolders = await db
    .select()
    .from(folders)
    .where(eq(folders.householdId, householdId))
    .orderBy(asc(folders.sortOrder), asc(folders.name));

  // Backfill existing household recipes that have zero folder assignments
  const slugToId = new Map<string, string>();
  for (const folder of allFolders) {
    if (folder.isSystem) {
      slugToId.set(folder.slug, folder.id);
    }
  }

  const householdRecipes = await db
    .select({
      id: recipes.id,
      title: recipes.title,
      tags: recipes.tags,
      ingredients: recipes.ingredients,
    })
    .from(recipes)
    .where(eq(recipes.householdId, householdId));

  if (householdRecipes.length > 0) {
    const recipeIds = householdRecipes.map((r) => r.id);
    const assignedRows = await db
      .select({ recipeId: recipeFolders.recipeId })
      .from(recipeFolders)
      .where(inArray(recipeFolders.recipeId, recipeIds));

    const assignedSet = new Set(assignedRows.map((r) => r.recipeId));
    const inserts: Array<{ recipeId: string; folderId: string }> = [];

    for (const rec of householdRecipes) {
      if (assignedSet.has(rec.id)) continue;
      const tags = parseJsonColumn<string[]>(rec.tags, []);
      const ingredients = parseJsonColumn<Ingredient[]>(rec.ingredients, []);
      const slugs = inferAutoFolderSlugs({
        title: rec.title,
        tags,
        ingredients,
      });
      for (const slug of slugs) {
        const folderId = slugToId.get(slug);
        if (folderId) {
          inserts.push({ recipeId: rec.id, folderId });
        }
      }
    }

    if (inserts.length > 0) {
      await db.insert(recipeFolders).ignore().values(inserts);
    }
  }

  return allFolders;
}

/**
 * Fetches folder IDs for a batch of recipe IDs in a single query.
 */
export async function getFolderIdsByRecipeIds(
  recipeIds: string[],
): Promise<Map<string, string[]>> {
  const map = new Map<string, string[]>();
  if (recipeIds.length === 0) return map;

  const rows = await db
    .select({
      recipeId: recipeFolders.recipeId,
      folderId: recipeFolders.folderId,
    })
    .from(recipeFolders)
    .where(inArray(recipeFolders.recipeId, recipeIds));

  for (const row of rows) {
    const list = map.get(row.recipeId);
    if (list) {
      list.push(row.folderId);
    } else {
      map.set(row.recipeId, [row.folderId]);
    }
  }

  return map;
}

/**
 * Replaces a recipe's folder memberships, validating that all folderIds belong to the household.
 */
export async function setRecipeFolders(
  recipeId: string,
  householdId: string,
  folderIds: string[],
): Promise<string[]> {
  const uniqueIds = Array.from(new Set(folderIds.filter(Boolean)));
  let validIds: string[] = [];

  if (uniqueIds.length > 0) {
    const validRows = await db
      .select({ id: folders.id })
      .from(folders)
      .where(
        and(
          eq(folders.householdId, householdId),
          inArray(folders.id, uniqueIds),
        ),
      );
    validIds = validRows.map((r) => r.id);
  }

  await db
    .delete(recipeFolders)
    .where(eq(recipeFolders.recipeId, recipeId));

  if (validIds.length > 0) {
    await db
      .insert(recipeFolders)
      .ignore()
      .values(validIds.map((folderId) => ({ recipeId, folderId })));
  }

  return validIds;
}
