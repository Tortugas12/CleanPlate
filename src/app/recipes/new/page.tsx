'use client';

import React from 'react';
import { useRouter } from 'next/navigation';
import { RecipeForm } from '@/components/RecipeForm';
import type { RecipeInput } from '@/domain/types';

export default function NewRecipePage() {
  const router = useRouter();

  async function handleCreate(payload: RecipeInput) {
    const res = await fetch('/api/recipes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (res.status === 401) {
      router.push('/login');
      return;
    }
    const data = (await res.json()) as { recipe?: { id: string }; error?: string };
    if (!res.ok || !data.recipe) {
      throw new Error(data.error || 'Failed to save recipe');
    }
    router.push(`/recipes/${data.recipe.id}`);
  }

  return (
    <div className="space-y-6 max-w-4xl">
      <div>
        <h1 className="text-2xl sm:text-3xl font-extrabold cp-ink">
          Add Recipe Manually
        </h1>
        <p className="text-sm sm:text-base cp-ink-muted">
          Enter ingredients and numbered steps directly into your household
          cookbook.
        </p>
      </div>

      <RecipeForm
        submitLabel="Save Recipe"
        onSubmit={handleCreate}
        onCancel={() => router.back()}
      />
    </div>
  );
}
