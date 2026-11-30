'use client';

import React, { useState } from 'react';
import { Check, Folder, FolderPlus } from 'lucide-react';
import { Button, ErrorBanner, Modal } from '@/components/ui';
import type { FolderRecord } from '@/domain/types';

export interface FolderPickerModalProps {
  open: boolean;
  recipeId: string | null;
  recipeTitle?: string;
  folders: FolderRecord[];
  selectedFolderIds: string[];
  onClose: () => void;
  onChangeFolderIds: (recipeId: string, folderIds: string[]) => void;
  onFolderCreated: (folder: FolderRecord) => void;
}

export function FolderPickerModal({
  open,
  recipeId,
  recipeTitle,
  folders,
  selectedFolderIds,
  onClose,
  onChangeFolderIds,
  onFolderCreated,
}: FolderPickerModalProps) {
  const [busy, setBusy] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const [error, setError] = useState<string | null>(null);

  async function toggleFolder(folderId: string) {
    if (!recipeId) return;
    const prevIds = selectedFolderIds;
    const nextIds = prevIds.includes(folderId)
      ? prevIds.filter((fid) => fid !== folderId)
      : [...prevIds, folderId];

    onChangeFolderIds(recipeId, nextIds);
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/recipes/${recipeId}/folders`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ folderIds: nextIds }),
      });
      if (!res.ok) {
        onChangeFolderIds(recipeId, prevIds);
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        setError(data.error || 'Could not update folders.');
        return;
      }
      const data = (await res.json()) as { folderIds: string[] };
      onChangeFolderIds(recipeId, data.folderIds);
    } catch {
      onChangeFolderIds(recipeId, prevIds);
      setError('Network error while updating folders.');
    } finally {
      setBusy(false);
    }
  }

  async function handleCreateAndAssign(e: React.FormEvent) {
    e.preventDefault();
    if (!recipeId) return;
    const trimmed = newFolderName.trim();
    if (!trimmed) return;

    setBusy(true);
    setError(null);
    try {
      const res = await fetch('/api/folders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: trimmed }),
      });
      const data = (await res.json()) as { folder?: FolderRecord; error?: string };
      if (!res.ok || !data.folder) {
        setError(data.error || 'Could not create folder.');
        return;
      }
      const created = data.folder;
      onFolderCreated(created);
      setNewFolderName('');

      const nextIds = [...selectedFolderIds, created.id];
      const assignRes = await fetch(`/api/recipes/${recipeId}/folders`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ folderIds: nextIds }),
      });
      if (assignRes.ok) {
        const assigned = (await assignRes.json()) as { folderIds: string[] };
        onChangeFolderIds(recipeId, assigned.folderIds);
      }
    } catch {
      setError('Network error while creating folder.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open={open && Boolean(recipeId)}
      title={recipeTitle ? `Folders · ${recipeTitle}` : 'Assign Folders'}
      onClose={() => {
        setError(null);
        setNewFolderName('');
        onClose();
      }}
    >
      <div className="space-y-4">
        {error ? (
          <ErrorBanner message={error} onDismiss={() => setError(null)} />
        ) : null}

        <p className="text-sm cp-ink-muted">
          Tap any folder to add or remove this recipe. Recipes can belong to
          multiple folders at once.
        </p>

        <div
          className="flex flex-wrap gap-2"
          role="group"
          aria-label="Toggle folders for recipe"
        >
          {folders.map((folder) => {
            const selected = selectedFolderIds.includes(folder.id);
            return (
              <button
                key={folder.id}
                type="button"
                aria-pressed={selected}
                disabled={busy}
                onClick={() => void toggleFolder(folder.id)}
                className={`inline-flex items-center gap-1.5 min-h-[42px] px-3.5 rounded-full text-sm font-medium border transition-colors cursor-pointer select-none ${
                  selected
                    ? 'cp-accent-bg border-transparent'
                    : 'cp-surface cp-border cp-ink hover:bg-[var(--cp-surface-muted)]'
                }`}
              >
                {selected ? (
                  <Check className="w-4 h-4" />
                ) : (
                  <Folder className="w-4 h-4 opacity-60" />
                )}
                {folder.name}
              </button>
            );
          })}
        </div>

        <form
          onSubmit={handleCreateAndAssign}
          className="flex gap-2 pt-2 border-t cp-border"
        >
          <input
            type="text"
            value={newFolderName}
            onChange={(e) => setNewFolderName(e.target.value)}
            placeholder="Create & assign new folder…"
            aria-label="New folder name"
            maxLength={80}
            className="flex-1 min-h-[44px] px-3.5 rounded-xl border cp-border cp-surface cp-ink text-sm"
          />
          <Button
            type="submit"
            size="sm"
            disabled={busy || !newFolderName.trim()}
          >
            <FolderPlus className="w-4 h-4" />
            Add
          </Button>
        </form>
      </div>
    </Modal>
  );
}
