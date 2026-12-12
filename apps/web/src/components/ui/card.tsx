import type * as React from 'react'
import { cn } from '../../lib/utils.ts'

export const Card = ({ className, ...p }: React.ComponentProps<'div'>) => <div className={cn('rounded-lg border bg-card shadow-sm', className)} {...p} />
export const CardHeader = ({ className, ...p }: React.ComponentProps<'div'>) => <div className={cn('flex flex-col gap-1.5 p-5', className)} {...p} />
export const CardTitle = ({ className, ...p }: React.ComponentProps<'h3'>) => <h3 className={cn('font-semibold leading-tight', className)} {...p} />
export const CardContent = ({ className, ...p }: React.ComponentProps<'div'>) => <div className={cn('p-5 pt-0', className)} {...p} />
