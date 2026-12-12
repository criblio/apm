import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { defineConfig, loadConfigFromFile, mergeConfig } from 'vite'

// Load the installed scaffold so preview, config HMR and packaging stay together.
const sdk = dirname(createRequire(import.meta.url).resolve('@cribl/apps'))
const template = resolve(sdk, '../assets/vite.config.ts')

export default defineConfig(async env => {
  const scaffold = await loadConfigFromFile(env, template, process.cwd(), undefined, undefined, 'bundle')
  if (!scaffold) throw new Error('Missing @cribl/apps Vite configuration')
  return mergeConfig(scaffold.config, {
    resolve: { dedupe: ['react', 'react-dom', '@capra/core', 'd3-array', 'd3-scale', 'd3-shape', 'd3-time-format'] },
  })
})
