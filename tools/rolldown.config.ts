/**
 * @module rolldown.config
 */

import { defineConfig } from 'rolldown';
import { isBuiltin } from 'node:module';

export default defineConfig({
  platform: 'node',
  input: 'src/index.ts',
  output: {
    format: 'esm',
    file: 'dist/index.js'
  },
  external: isBuiltin
});
