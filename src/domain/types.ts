import { z } from 'zod';

export const AISLE_CATEGORIES = [
  'Produce',
  'Dairy & Eggs',
  'Meat & Seafood',
  'Bakery',
  'Pantry & Dry Goods',
  'Spices',
  'Frozen',
  'Other',
] as const;

export type AisleCategory = (typeof AISLE_CATEGORIES)[number];

export const SOURCE_TYPES = [
  'web',
  'youtube',
  'tiktok',
  'instagram',
  'manual',
] as const;

export type SourceType = (typeof SOURCE_TYPES)[number];

export const MEAL_TYPES = ['breakfast', 'lunch', 'dinner'] as const;
export type MealType = (typeof MEAL_TYPES)[number];

export const MEAL_CATEGORIES = [
  'breakfast',
  'lunch',
  'dinner',
  'dessert',
] as const;
export type MealCategory = (typeof MEAL_CATEGORIES)[number];

export const ingredientSchema = z.object({
  id: z.string().min(1),
  quantity: z.number().finite().positive().nullable(),
  unit: z.string().trim().max(40).nullable(),
  name: z.string().trim().min(1).max(200),
  notes: z.string().trim().max(200).nullable(),
  aisle: z.string().trim().min(1).max(64).default('Other'),
  // Optional Gluten-Free adaptation metadata (preserves original fields above)
  gfReplacement: z.string().trim().max(200).nullable().optional(),
  gfQuantity: z.number().finite().positive().nullable().optional(),
  gfUnit: z.string().trim().max(40).nullable().optional(),
  gfNotes: z.string().trim().max(200).nullable().optional(),
  isGfAddition: z.boolean().optional(),
});

export type Ingredient = z.infer<typeof ingredientSchema>;

export const recipeStepSchema = z.object({
  id: z.string().min(1),
  order: z.number().int().positive(),
  text: z.string().trim().min(1).max(4000),
  // Optional Gluten-Free modification note displayed in distinct color under the step
  gfNote: z.string().trim().max(1000).nullable().optional(),
});

export type RecipeStep = z.infer<typeof recipeStepSchema>;

export const recipeInputSchema = z.object({
  title: z.string().trim().min(1, 'Title is required').max(255),
  sourceUrl: z.string().trim().url().nullable().optional().or(z.literal('')),
  sourceType: z.enum(SOURCE_TYPES).default('manual'),
  imagePath: z.string().trim().max(255).nullable().optional(),
  remoteImageUrl: z.string().trim().url().nullable().optional().or(z.literal('')),
  servings: z.number().finite().positive().max(1000).default(4),
  prepMinutes: z.number().int().min(0).max(10000).nullable().optional(),
  cookMinutes: z.number().int().min(0).max(10000).nullable().optional(),
  ingredients: z.array(ingredientSchema).default([]),
  steps: z.array(recipeStepSchema).default([]),
  tags: z.array(z.string().trim().min(1).max(50)).max(25).default([]),
  folderIds: z.array(z.string().uuid()).max(50).optional(),
  isFavorite: z.boolean().default(false),
  notes: z.string().trim().max(5000).nullable().optional(),
});

export type RecipeInput = z.infer<typeof recipeInputSchema>;

export interface FolderRecord {
  id: string;
  householdId: string;
  name: string;
  slug: string;
  isSystem: boolean;
  sortOrder: number;
  recipeCount: number;
  createdAt: string;
}

export interface RecipeRecord {
  id: string;
  householdId: string;
  createdBy: string | null;
  title: string;
  sourceUrl: string | null;
  sourceType: SourceType;
  imagePath: string | null;
  servings: number;
  prepMinutes: number | null;
  cookMinutes: number | null;
  ingredients: Ingredient[];
  steps: RecipeStep[];
  tags: string[];
  folderIds: string[];
  isFavorite: boolean;
  notes: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PantryItemRecord {
  id: string;
  householdId: string;
  name: string;
  normalizedName: string;
  category: string;
  inStock: boolean;
  updatedAt: string;
}

export interface MealPlanEntryRecord {
  id: string;
  householdId: string;
  planDate: string;
  mealType: MealType;
  recipeId: string;
  servingsOverride: number | null;
  createdAt: string;
  recipe?: {
    id: string;
    title: string;
    imagePath: string | null;
    servings: number;
    prepMinutes: number | null;
    cookMinutes: number | null;
  };
}

export interface GroceryItemRecord {
  id: string;
  householdId: string;
  name: string;
  normalizedName: string;
  quantity: number | null;
  unit: string | null;
  aisle: string;
  isChecked: boolean;
  sourceRecipeIds: string[];
  createdAt: string;
}

export interface AuthUser {
  id: string;
  email: string;
  displayName: string;
  householdId: string;
  householdName: string;
  inviteCode: string;
}

export type TextScale = 'S' | 'M' | 'L' | 'XL';
export type UnitSystem = 'us' | 'metric';
export type ThemePreference = 'system' | 'light' | 'dark';
