import type * as React from 'react'
import { cn } from '../../lib/utils.ts'

export const Skeleton = ({ className, ...p }: React.ComponentProps<'div'>) => <div aria-hidden="true" className={cn('animate-pulse rounded-md bg-muted', className)} {...p} />
