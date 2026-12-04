import { defineCollection, z } from 'astro:content';
import { glob } from 'astro/loaders';

const updates = defineCollection({
  loader: glob({ pattern: '**/*.json', base: './src/content/updates' }),
  schema: z.object({
    title: z.string(),
    date: z.string(),
    category: z.string(),
    summary: z.string(),
    coverImage: z.string().optional(),
    coverAlt: z.string().optional(),
    body: z.array(z.string()).min(1),
  }),
});

export const collections = { updates };
