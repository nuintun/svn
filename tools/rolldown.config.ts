/**
 * @module rolldown.config
 */

import { isBuiltin } from 'node:module';
import { defineConfig } from 'rolldown';

export default defineConfig({
  input: '.build/index.js',
  platform: 'node',
  output: {
    file: 'dist/index.js',
    format: 'es'
  },
  external: isBuiltin
});
