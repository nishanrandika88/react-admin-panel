import { z } from 'zod'

export const loginSchema = z.object({
  username: z.string().trim().min(1, 'Enter your username'),
  password: z.string().min(1, 'Enter your password'),
  remember: z.boolean(),
})

export const forgotSchema = z.object({
  identifier: z.string().trim().min(3, 'Enter your username or recovery email'),
})

export const newPasswordSchema = z
  .object({
    password: z.string().min(10, 'Use at least 10 characters').max(72, 'Use at most 72 characters'),
    confirm: z.string(),
  })
  .refine((v) => v.password === v.confirm, { path: ['confirm'], message: 'Passwords do not match' })

export const createUserSchema = z.object({
  username: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9._-]{3,32}$/, '3-32 characters: letters, digits, dot, underscore, hyphen'),
  displayName: z.string().trim().min(1, 'Enter a name').max(80, 'At most 80 characters'),
  email: z.string().trim().toLowerCase().email('Enter a valid email address'),
  role: z.enum(['staff', 'admin']),
})
