import { cva, type VariantProps } from 'class-variance-authority'
import type * as React from 'react'
import { cn } from '../../lib/utils.ts'

const badgeVariants = cva('inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-medium', {
  variants: {
    variant: { default: 'bg-muted text-foreground', success: 'border-transparent bg-accent text-accent-foreground', outline: 'bg-transparent' },
  },
  defaultVariants: { variant: 'default' },
})

export const Badge = ({ className, variant, ...p }: React.ComponentProps<'span'> & VariantProps<typeof badgeVariants>) => <span className={cn(badgeVariants({ variant }), className)} {...p} />
