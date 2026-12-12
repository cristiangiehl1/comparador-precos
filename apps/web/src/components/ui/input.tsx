import type * as React from 'react'
import { cn } from '../../lib/utils.ts'

export const Input = ({ className, ...p }: React.ComponentProps<'input'>) => (
  <input className={cn('flex h-10 w-full rounded-md border bg-card px-3 py-2 text-sm placeholder:text-muted-foreground disabled:opacity-50', className)} {...p} />
)
