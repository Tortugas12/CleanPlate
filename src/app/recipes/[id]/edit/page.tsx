'use client';

import React, { use, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { RecipeForm } from '@/components/RecipeForm';
import { ErrorBanner, LoadingSkeleton } from '@/components/ui';
import type { RecipeInput, RecipeRecord } from '@/domain/types';

export default function EditRecipePage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = use(params);
  const router = useRouter();
  const [recipe, setRecipe] = useState<RecipeRecord | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    fetch(`/api/recipes/${id}`, { cache: 'no-store' })
      .then(async (res) => {
        if (res.status === 401) {
          router.push('/login');
          return null;
        }
        if (!res.ok) throw new Error('Recipe not found');
        const data = (await res.json()) as { recipe: RecipeRecord };
        return data.recipe;
      })
      .then((rec) => {
        if (!active || !rec) return;
        setRecipe(rec);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : 'Unable to load recipe');
        setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [id, router]);

  async function handleUpdate(payload: RecipeInput) {
    const res = await fetch(`/api/recipes/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (res.status === 401) {
      router.push('/login');
      return;
    }
    const data = (await res.json()) as { error?: string };
    if (!res.ok) {
      throw new Error(data.error || 'Failed to update recipe');
    }
    router.push(`/recipes/${id}`);
    router.refresh();
  }

  if (loading) return <LoadingSkeleton rows={4} />;
  if (error || !recipe) {
    return <ErrorBanner message={error || 'Recipe not found'} />;
  }

  return (
    <div className="space-y-6 max-w-4xl">
      <div>
        <h1 className="text-2xl sm:text-3xl font-extrabold cp-ink">
          Edit Recipe
        </h1>
        <p className="text-sm sm:text-base cp-ink-muted">{recipe.title}</p>
      </div>

      <RecipeForm
        recipeId={recipe.id}
        initialValues={{
          title: recipe.title,
          sourceUrl: recipe.sourceUrl || '',
          sourceType: recipe.sourceType,
          imagePath: recipe.imagePath,
          remoteImageUrl: null,
          servings: recipe.servings,
          prepMinutes: recipe.prepMinutes,
          cookMinutes: recipe.cookMinutes,
          ingredients: recipe.ingredients,
          steps: recipe.steps,
          tags: recipe.tags,
          folderIds: recipe.folderIds ?? [],
          isFavorite: recipe.isFavorite,
          notes: recipe.notes || '',
        }}
        submitLabel="Save Changes"
        onSubmit={handleUpdate}
        onCancel={() => router.push(`/recipes/${id}`)}
      />
    </div>
  );
}
