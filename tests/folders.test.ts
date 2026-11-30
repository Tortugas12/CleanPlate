import { describe, expect, it } from 'vitest';
import {
  inferAutoFolderSlugs,
  isRecipeNew,
  NEW_FOLDER_DAYS,
  slugifyFolderName,
  SYSTEM_FOLDERS,
} from '@/domain/folders';

describe('folder domain helpers', () => {
  it('defines the 4 system folders in expected sort order', () => {
    expect(SYSTEM_FOLDERS.map((f) => f.slug)).toEqual([
      'breakfast',
      'lunch',
      'dinner',
      'dessert',
    ]);
  });

  it('slugifies folder names cleanly and strips accents and symbols', () => {
    expect(slugifyFolderName('  Weeknight Meals!  ')).toBe('weeknight-meals');
    expect(slugifyFolderName('Crème Brûlée & Sweets')).toBe('creme-brulee-sweets');
    expect(slugifyFolderName('   ---   ')).toBe('');
  });

  it('computes dynamic New smart folder with exact 14-day boundary', () => {
    const now = new Date('2026-11-30T12:00:00Z');
    const within = new Date(
      now.getTime() - (NEW_FOLDER_DAYS - 1) * 24 * 60 * 60 * 1000,
    );
    const exactBoundary = new Date(
      now.getTime() - NEW_FOLDER_DAYS * 24 * 60 * 60 * 1000,
    );
    const justOutside = new Date(exactBoundary.getTime() - 1000);

    expect(isRecipeNew(within.toISOString(), now)).toBe(true);
    expect(isRecipeNew(exactBoundary.toISOString(), now)).toBe(true);
    expect(isRecipeNew(justOutside.toISOString(), now)).toBe(false);
    expect(isRecipeNew('invalid-date', now)).toBe(false);
  });

  it('infers auto folder slugs from mealCategory, tags, title, and ingredients', () => {
    expect(
      inferAutoFolderSlugs({
        title: 'Fluffy Buttermilk Pancakes',
        tags: ['morning'],
      }),
    ).toEqual(['breakfast']);

    expect(
      inferAutoFolderSlugs({
        title: 'Weekend Brunch Frittata',
        tags: ['brunch'],
      }),
    ).toEqual(['breakfast', 'lunch']);

    expect(
      inferAutoFolderSlugs({
        title: 'Preppy Kitchen Chocolate Cake',
        mealCategory: 'dessert',
      }),
    ).toEqual(['dessert']);

    expect(
      inferAutoFolderSlugs({
        title: 'Chicken Pot Pie',
        tags: ['comfort food'],
      }),
    ).toEqual(['dinner']);

    expect(
      inferAutoFolderSlugs({
        title: 'Sweet Potato Tacos',
        tags: [],
      }),
    ).toEqual(['dinner']);

    expect(
      inferAutoFolderSlugs({
        title: 'Untitled Bake',
        ingredients: [
          { name: 'semi-sweet chocolate chips' },
          { name: 'brown sugar' },
          { name: 'vanilla extract' },
        ],
      }),
    ).toEqual(['dessert']);
  });
});
