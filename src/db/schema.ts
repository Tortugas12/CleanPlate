import {
  boolean,
  char,
  decimal,
  int,
  json,
  longtext,
  mysqlEnum,
  mysqlTable,
  text,
  timestamp,
  uniqueIndex,
  varchar,
  index,
} from 'drizzle-orm/mysql-core';
import type { Ingredient, RecipeStep } from '@/domain/types';

export const households = mysqlTable('households', {
  id: char('id', { length: 36 }).primaryKey(),
  name: varchar('name', { length: 120 }).notNull(),
  inviteCode: varchar('invite_code', { length: 8 }).notNull().unique(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const users = mysqlTable(
  'users',
  {
    id: char('id', { length: 36 }).primaryKey(),
    householdId: char('household_id', { length: 36 })
      .notNull()
      .references(() => households.id, { onDelete: 'cascade' }),
    email: varchar('email', { length: 255 }).notNull().unique(),
    displayName: varchar('display_name', { length: 100 }).notNull(),
    passwordHash: varchar('password_hash', { length: 255 }).notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [index('users_household_idx').on(table.householdId)],
);

export const recipes = mysqlTable(
  'recipes',
  {
    id: char('id', { length: 36 }).primaryKey(),
    householdId: char('household_id', { length: 36 })
      .notNull()
      .references(() => households.id, { onDelete: 'cascade' }),
    createdBy: char('created_by', { length: 36 }).references(() => users.id, {
      onDelete: 'set null',
    }),
    title: varchar('title', { length: 255 }).notNull(),
    sourceUrl: text('source_url'),
    sourceType: mysqlEnum('source_type', [
      'web',
      'youtube',
      'tiktok',
      'instagram',
      'manual',
    ])
      .default('manual')
      .notNull(),
    imagePath: varchar('image_path', { length: 255 }),
    servings: decimal('servings', { precision: 6, scale: 2 })
      .default('4.00')
      .notNull(),
    prepMinutes: int('prep_minutes'),
    cookMinutes: int('cook_minutes'),
    ingredients: json('ingredients').$type<Ingredient[]>().notNull(),
    steps: json('steps').$type<RecipeStep[]>().notNull(),
    tags: json('tags').$type<string[]>().notNull(),
    isFavorite: boolean('is_favorite').default(false).notNull(),
    notes: text('notes'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().onUpdateNow().notNull(),
  },
  (table) => [index('recipes_household_idx').on(table.householdId)],
);

export const pantryItems = mysqlTable(
  'pantry_items',
  {
    id: char('id', { length: 36 }).primaryKey(),
    householdId: char('household_id', { length: 36 })
      .notNull()
      .references(() => households.id, { onDelete: 'cascade' }),
    name: varchar('name', { length: 160 }).notNull(),
    normalizedName: varchar('normalized_name', { length: 160 }).notNull(),
    category: varchar('category', { length: 64 }).default('Other').notNull(),
    inStock: boolean('in_stock').default(true).notNull(),
    updatedAt: timestamp('updated_at').defaultNow().onUpdateNow().notNull(),
  },
  (table) => [
    uniqueIndex('pantry_household_norm_uq').on(
      table.householdId,
      table.normalizedName,
    ),
  ],
);

export const mealPlanEntries = mysqlTable(
  'meal_plan_entries',
  {
    id: char('id', { length: 36 }).primaryKey(),
    householdId: char('household_id', { length: 36 })
      .notNull()
      .references(() => households.id, { onDelete: 'cascade' }),
    planDate: varchar('plan_date', { length: 10 }).notNull(),
    mealType: mysqlEnum('meal_type', ['breakfast', 'lunch', 'dinner']).notNull(),
    recipeId: char('recipe_id', { length: 36 })
      .notNull()
      .references(() => recipes.id, { onDelete: 'cascade' }),
    servingsOverride: decimal('servings_override', { precision: 6, scale: 2 }),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('meal_plan_household_date_idx').on(table.householdId, table.planDate),
  ],
);

export const groceryItems = mysqlTable(
  'grocery_items',
  {
    id: char('id', { length: 36 }).primaryKey(),
    householdId: char('household_id', { length: 36 })
      .notNull()
      .references(() => households.id, { onDelete: 'cascade' }),
    name: varchar('name', { length: 160 }).notNull(),
    normalizedName: varchar('normalized_name', { length: 160 }).notNull(),
    quantity: decimal('quantity', { precision: 8, scale: 2 }),
    unit: varchar('unit', { length: 40 }),
    aisle: varchar('aisle', { length: 64 }).default('Other').notNull(),
    isChecked: boolean('is_checked').default(false).notNull(),
    sourceRecipeIds: json('source_recipe_ids').$type<string[]>().notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [index('grocery_household_idx').on(table.householdId)],
);

export const extractionJobs = mysqlTable(
  'extraction_jobs',
  {
    id: char('id', { length: 36 }).primaryKey(),
    householdId: char('household_id', { length: 36 })
      .notNull()
      .references(() => households.id, { onDelete: 'cascade' }),
    userId: char('user_id', { length: 36 })
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    sourceType: varchar('source_type', { length: 24 }).notNull(),
    sourceLabel: varchar('source_label', { length: 500 }).notNull(),
    payloadJson: longtext('payload_json').notNull(),
    status: varchar('status', { length: 24 }).default('queued').notNull(),
    stage: varchar('stage', { length: 32 }).default('queued').notNull(),
    percent: int('percent').default(0).notNull(),
    message: varchar('message', { length: 500 }).default('Queued...').notNull(),
    tokensGenerated: int('tokens_generated').default(0).notNull(),
    model: varchar('model', { length: 120 }),
    resultJson: longtext('result_json'),
    error: text('error'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    startedAt: timestamp('started_at'),
    completedAt: timestamp('completed_at'),
    updatedAt: timestamp('updated_at').defaultNow().onUpdateNow().notNull(),
  },
  (table) => [
    index('extraction_jobs_household_idx').on(table.householdId),
    index('extraction_jobs_status_idx').on(table.status),
    index('extraction_jobs_created_idx').on(table.createdAt),
  ],
);

export const pushSubscriptions = mysqlTable(
  'push_subscriptions',
  {
    id: char('id', { length: 36 }).primaryKey(),
    householdId: char('household_id', { length: 36 })
      .notNull()
      .references(() => households.id, { onDelete: 'cascade' }),
    userId: char('user_id', { length: 36 })
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    endpoint: text('endpoint').notNull(),
    endpointHash: varchar('endpoint_hash', { length: 64 }).notNull().unique(),
    p256dh: varchar('p256dh', { length: 255 }).notNull(),
    auth: varchar('auth', { length: 255 }).notNull(),
    userAgent: varchar('user_agent', { length: 255 }),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('push_subs_household_idx').on(table.householdId),
    index('push_subs_user_idx').on(table.userId),
  ],
);

export const folders = mysqlTable(
  'folders',
  {
    id: char('id', { length: 36 }).primaryKey(),
    householdId: char('household_id', { length: 36 })
      .notNull()
      .references(() => households.id, { onDelete: 'cascade' }),
    name: varchar('name', { length: 80 }).notNull(),
    slug: varchar('slug', { length: 80 }).notNull(),
    isSystem: boolean('is_system').default(false).notNull(),
    sortOrder: int('sort_order').default(100).notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('folders_household_slug_uq').on(table.householdId, table.slug),
    index('folders_household_idx').on(table.householdId),
  ],
);

export const recipeFolders = mysqlTable(
  'recipe_folders',
  {
    recipeId: char('recipe_id', { length: 36 })
      .notNull()
      .references(() => recipes.id, { onDelete: 'cascade' }),
    folderId: char('folder_id', { length: 36 })
      .notNull()
      .references(() => folders.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('recipe_folders_pair_uq').on(table.recipeId, table.folderId),
    index('recipe_folders_folder_idx').on(table.folderId),
  ],
);


