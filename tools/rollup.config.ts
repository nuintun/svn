/**
 * @module rollup.config
 */

import commonjs from '@rollup/plugin-commonjs';
import { nodeResolve } from '@rollup/plugin-node-resolve';
import { isBuiltin } from 'node:module';
import type { RollupOptions } from 'rollup';

const config: RollupOptions = {
  input: '.build/index.js',
  output: {
    file: 'dist/index.js',
    format: 'es'
  },
  plugins: [nodeResolve(), commonjs()],
  external: isBuiltin
};

export default config;
