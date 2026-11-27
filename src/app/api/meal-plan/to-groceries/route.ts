import crypto from 'node:crypto';
import { NextResponse } from 'next/server';
import { and, eq, gte, lte } from 'drizzle-orm';
import { z } from 'zod';
import { db, parseJsonColumn } from '@/db';
import {
  groceryItems,
  mealPlanEntries,
  pantryItems,
  recipes,
} from '@/db/schema';
import {
  mergeIngredientsForGroceries,
  type GroceryMergeInputItem,
} from '@/domain/groceryMerge';
import { scaleQuantity } from '@/domain/scaling';
import type { Ingredient } from '@/domain/types';
import { requireAuth } from '@/server/auth';
import { broadcastHouseholdEvent } from '@/server/events';

export const dynamic = 'force-dynamic';

const bodySchema = z.object({
  start: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  end: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  skipInPantry: z.boolean().default(true),
});

export async function POST(request: Request) {
  const auth = await requireAuth();
  if (auth.error) return auth.error;

  try {
    const body: unknown = await request.json();
    const parsed = bodySchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: 'Valid start and end dates (YYYY-MM-DD) are required' },
        { status: 400 },
      );
    }

    const [planRows, pantryRows] = await Promise.all([
      db
        .select({
          entry: mealPlanEntries,
          recipe: recipes,
        })
        .from(mealPlanEntries)
        .innerJoin(recipes, eq(mealPlanEntries.recipeId, recipes.id))
        .where(
          and(
            eq(mealPlanEntries.householdId, auth.user.householdId),
            gte(mealPlanEntries.planDate, parsed.data.start),
            lte(mealPlanEntries.planDate, parsed.data.end),
          ),
        ),
      db
        .select()
        .from(pantryItems)
        .where(
          and(
            eq(pantryItems.householdId, auth.user.householdId),
            eq(pantryItems.inStock, true),
          ),
        ),
    ]);

    if (planRows.length === 0) {
      return NextResponse.json({ addedCount: 0, message: 'No meals planned in this week.' });
    }

    const allInputs: GroceryMergeInputItem[] = [];
    for (const { entry, recipe } of planRows) {
      const baseServings = Number(recipe.servings) || 4;
      const targetServings = entry.servingsOverride
        ? Number(entry.servingsOverride)
        : baseServings;
      const ingredients = parseJsonColumn<Ingredient[]>(recipe.ingredients, []);

      for (const ing of ingredients) {
        allInputs.push({
          name: ing.name,
          quantity: scaleQuantity(ing.quantity, baseServings, targetServings),
          unit: ing.unit,
          aisle: ing.aisle,
          sourceRecipeId: recipe.id,
        });
      }
    }

    const inStockPantryNames = new Set(pantryRows.map((p) => p.normalizedName));
    const merged = mergeIngredientsForGroceries(allInputs, {
      inStockPantryNames,
      skipInPantry: parsed.data.skipInPantry,
    });

    if (merged.length > 0) {
      await db.insert(groceryItems).values(
        merged.map((item) => ({
          id: crypto.randomUUID(),
          householdId: auth.user.householdId,
          name: item.name,
          normalizedName: item.normalizedName,
          quantity: item.quantity !== null ? item.quantity.toFixed(2) : null,
          unit: item.unit,
          aisle: item.aisle,
          isChecked: false,
          sourceRecipeIds: item.sourceRecipeIds,
        })),
      );
      broadcastHouseholdEvent(auth.user.householdId, 'groceries');
    }

    return NextResponse.json({
      addedCount: merged.length,
      message:
        merged.length > 0
          ? `Added ${merged.length} items to your Grocery List.`
          : 'All planned ingredients are already in your Pantry!',
    });
  } catch (err) {
    console.error('[api/meal-plan/to-groceries POST] error:', err);
    return NextResponse.json(
      { error: 'Failed to generate grocery list from meal plan' },
      { status: 500 },
    );
  }
}
