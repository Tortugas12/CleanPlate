'use client';

import React, { useEffect } from 'react';
import { AlertCircle, RefreshCw, X } from 'lucide-react';

interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger' | 'pantry';
  size?: 'sm' | 'md' | 'lg';
}

export function Button({
  variant = 'primary',
  size = 'md',
  className = '',
  type = 'button',
  ...props
}: ButtonProps) {
  const base =
    'inline-flex items-center justify-center gap-2 rounded-xl font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#D95D39] disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer select-none';

  const sizes = {
    sm: 'min-h-[40px] px-3.5 text-sm',
    md: 'min-h-[48px] px-4 text-base',
    lg: 'min-h-[54px] px-6 text-lg',
  }[size];

  const variants = {
    primary: 'cp-accent-bg shadow-xs',
    secondary:
      'cp-surface border cp-border cp-ink hover:bg-[var(--cp-surface-muted)]',
    ghost: 'bg-transparent cp-ink hover:bg-[var(--cp-surface-muted)]',
    danger: 'bg-[#C62828] text-white hover:bg-[#A51F1F]',
    pantry: 'bg-[#2E7D5B] text-white hover:bg-[#246348]',
  }[variant];

  return (
    <button
      type={type}
      className={`${base} ${sizes} ${variants} ${className}`}
      {...props}
    />
  );
}

interface CardProps extends React.HTMLAttributes<HTMLDivElement> {
  padded?: boolean;
}

export function Card({
  padded = true,
  className = '',
  children,
  ...props
}: CardProps) {
  return (
    <div
      className={`cp-surface border cp-border rounded-2xl shadow-2xs ${
        padded ? 'p-4 sm:p-5' : ''
      } ${className}`}
      {...props}
    >
      {children}
    </div>
  );
}

interface ChipProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  active?: boolean;
}

export function Chip({
  active = false,
  className = '',
  type = 'button',
  ...props
}: ChipProps) {
  return (
    <button
      type={type}
      className={`inline-flex items-center gap-1.5 min-h-[40px] px-3.5 rounded-full text-sm font-medium border transition-colors cursor-pointer select-none ${
        active
          ? 'cp-accent-bg border-transparent'
          : 'cp-surface cp-border cp-ink hover:bg-[var(--cp-surface-muted)]'
      } ${className}`}
      {...props}
    />
  );
}

interface EmptyStateProps {
  icon?: React.ReactNode;
  title: string;
  description: string;
  action?: React.ReactNode;
}

export function EmptyState({
  icon,
  title,
  description,
  action,
}: EmptyStateProps) {
  return (
    <Card className="text-center py-12 px-6 flex flex-col items-center gap-3">
      {icon ? (
        <div className="w-14 h-14 rounded-2xl cp-surface-muted flex items-center justify-center cp-accent-text mb-1">
          {icon}
        </div>
      ) : null}
      <h2 className="text-xl font-bold cp-ink">{title}</h2>
      <p className="text-base cp-ink-muted max-w-md">{description}</p>
      {action ? <div className="mt-3 flex flex-wrap justify-center gap-3">{action}</div> : null}
    </Card>
  );
}

interface ErrorBannerProps {
  message: string;
  onRetry?: () => void;
  onDismiss?: () => void;
}

export function ErrorBanner({ message, onRetry, onDismiss }: ErrorBannerProps) {
  return (
    <div
      role="alert"
      className="cp-danger-soft border border-current/20 rounded-2xl p-4 flex flex-col sm:flex-row sm:items-center gap-3 justify-between"
    >
      <div className="flex items-start gap-3">
        <AlertCircle className="w-5 h-5 shrink-0 mt-0.5" aria-hidden="true" />
        <p className="text-sm sm:text-base font-medium">{message}</p>
      </div>
      <div className="flex items-center gap-2 shrink-0">
        {onRetry ? (
          <Button variant="secondary" size="sm" onClick={onRetry}>
            <RefreshCw className="w-4 h-4" />
            Retry
          </Button>
        ) : null}
        {onDismiss ? (
          <button
            type="button"
            onClick={onDismiss}
            aria-label="Dismiss error"
            className="p-2 rounded-lg hover:bg-black/10 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        ) : null}
      </div>
    </div>
  );
}

export function LoadingSkeleton({
  rows = 3,
  className = '',
}: {
  rows?: number;
  className?: string;
}) {
  return (
    <div className={`space-y-3 ${className}`} aria-busy="true" aria-label="Loading">
      {Array.from({ length: rows }).map((_, i) => (
        <div
          key={i}
          className="h-24 rounded-2xl cp-surface-muted animate-pulse border cp-border"
        />
      ))}
    </div>
  );
}

interface ModalProps {
  open: boolean;
  title: string;
  onClose: () => void;
  children: React.ReactNode;
}

export function Modal({ open, title, onClose, children }: ModalProps) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/55 p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onClick={onClose}
    >
      <div
        className="cp-surface w-full sm:max-w-lg rounded-t-3xl sm:rounded-2xl border cp-border max-h-[88vh] flex flex-col shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-5 py-4 border-b cp-border">
          <h2 className="text-lg font-bold cp-ink">{title}</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl hover:bg-[var(--cp-surface-muted)] cp-ink cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>
        <div className="p-5 overflow-y-auto">{children}</div>
      </div>
    </div>
  );
}
