// Ensure dist/ exists before vite build.
// vite-plugin-sitemap writes robots.txt/sitemap.xml in closeBundle and crashes
// on clean checkouts (CI) where dist/ has not been created yet.
import { mkdirSync } from 'node:fs';

mkdirSync('dist', { recursive: true });
