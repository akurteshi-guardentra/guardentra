import React from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import { Button } from './ui/button';
import { cn } from '../lib/utils';

interface BackButtonProps {
  className?: string;
  to?: string;
  /** Where to go when this page is the first one of the visit, so there is nothing to go back to. */
  fallback?: string;
}

export function BackButton({ className, to, fallback }: BackButtonProps) {
  const navigate = useNavigate();

  return (
    <Button
      variant="ghost"
      size="sm"
      className={cn("text-slate-400 hover:text-white transition-colors flex items-center gap-2 mb-4", className)}
      onClick={() => {
        if (to) navigate(to);
        // React Router keeps the position in this visit's history as `idx`.
        else if (fallback && !window.history.state?.idx) navigate(fallback);
        else navigate(-1);
      }}
    >
      <ArrowLeft className="h-4 w-4" />
      <span>Back</span>
    </Button>
  );
}
