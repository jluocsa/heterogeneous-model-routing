#!/usr/bin/env node
/**
 * Browser Route Simulator parity gate.
 *
 * Runs every state the simulator UI can reach through the docs trace engine and through the
 * Python reference model (python -m lab.trace), using the request body the "Copy curl" button
 * offers for that state. Fails on any difference in gateway rejection, backend attempts,
 * cache-control rewriting, open pool circuits, or the outcome of the next request.
 *
 *   node scripts/check-simulator-parity.mjs              compare the engine with lab/routing.py
 *   node scripts/check-simulator-parity.mjs --self-test  prove each compared field detects drift
 */

import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { fileURLToPath } from 'node:url'

import {
  FAULT_MODES,
  OPERATIONS,
  ROUTE_SUMMARIES,
  buildCatalog,
  requestBody,
  trace,
} from '../docs/.vitepress/theme/simulator/engine.js'
import { resolvePython3Command } from './run-python.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const MAX_REPORTED = 12

function uiStates(catalog) {
  const states = []
  for (const route of catalog.routes)
    for (const operation of OPERATIONS)
      for (const faultMode of FAULT_MODES)
        for (const includeCacheControls of [true, false])
          for (const includeStatefulFlag of [true, false])
            for (const streamSse of [true, false]) {
              const id = [
                route.model,
                operation,
                faultMode,
                includeCacheControls ? 'cache-controls' : 'no-cache-controls',
                includeStatefulFlag ? 'stateful' : 'stateless',
                streamSse ? 'stream' : 'json',
              ].join(' | ')
              states.push({
                id,
                route,
                options: { operation, faultMode, includeCacheControls, includeStatefulFlag, streamSse },
              })
            }
  return states
}

/** Outcomes of the same requests in lab/routing.py, in the order given. */
function referenceOutcomes(states) {
  const python = resolvePython3Command()
  const input = JSON.stringify(
    states.map(({ id, route, options }) => ({
      id,
      operation: options.operation,
      body: requestBody(route, options),
      fault: options.faultMode,
    })),
  )
  const result = spawnSync(python.cmd, [...python.prefixArgs, '-m', 'lab.trace'], {
    cwd: ROOT,
    input,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true,
    env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' },
  })
  if (result.error) throw new Error(`could not run python -m lab.trace: ${result.error.message}`)
  if (result.status !== 0) throw new Error(`python -m lab.trace failed: ${(result.stderr || '').trim()}`)
  const outcomes = JSON.parse(result.stdout)
  if (outcomes.length !== states.length || outcomes.some((outcome, index) => outcome.id !== states[index].id)) {
    throw new Error('python -m lab.trace did not return one outcome per scenario, in order')
  }
  return outcomes
}

/** The fields of a browser trace that the reference model also reports, under the reference's names. */
function comparable(result) {
  return {
    status: result.finalStatus,
    rejection: result.rejection,
    attempts: result.attempts.map((attempt) => ({
      backend: attempt.backend,
      deployment: attempt.deployment,
      status: attempt.status,
      cache_controls: attempt.cacheControls,
    })),
    open_circuits: result.openCircuits,
    next_request: result.nextRequest,
  }
}

function differences(states, browser, reference) {
  const found = []
  states.forEach((state, index) => {
    for (const field of Object.keys(browser[index])) {
      if (!isDeepStrictEqual(browser[index][field], reference[index][field])) {
        found.push(
          `${state.id}\n      ${field}: browser ${JSON.stringify(browser[index][field])} != lab.routing ${JSON.stringify(reference[index][field])}`,
        )
      }
    }
  })
  return found
}

/** One seeded change per compared field. Each must be reported, or that field is not really checked. */
const SEEDED_DRIFT = {
  'final status': (t) => ({ ...t, status: t.status + 1 }),
  'gateway rejection code': (t) => ({ ...t, rejection: t.rejection ? null : 'seeded' }),
  'attempt count': (t) => ({ ...t, attempts: t.attempts.slice(1) }),
  'attempt backend': (t) => ({ ...t, attempts: t.attempts.map((a) => ({ ...a, backend: `${a.backend}-seeded` })) }),
  'attempt deployment': (t) => ({ ...t, attempts: t.attempts.map((a) => ({ ...a, deployment: `${a.deployment}-seeded` })) }),
  'attempt status': (t) => ({ ...t, attempts: t.attempts.map((a) => ({ ...a, status: a.status + 1 })) }),
  'attempt cache controls': (t) => ({ ...t, attempts: t.attempts.map((a) => ({ ...a, cache_controls: 'seeded' })) }),
  'open circuits': (t) => ({ ...t, open_circuits: [...t.open_circuits, { backend: 'seeded', seconds: 1 }] }),
  'next request': (t) => ({ ...t, next_request: t.next_request ? null : { status: 200, backend: 'seeded' } }),
}

function selfTest(states, browser, reference) {
  const missed = Object.entries(SEEDED_DRIFT)
    .filter(([, seed]) => differences(states, browser.map(seed), reference).length === 0)
    .map(([name]) => name)
  if (missed.length > 0) {
    console.error(`Simulator parity self-test FAILED: seeded drift went undetected in ${missed.join(', ')}.`)
    return 1
  }
  console.log(`Simulator parity self-test PASSED (${Object.keys(SEEDED_DRIFT).length} seeded drifts detected).`)
  return 0
}

function main() {
  const config = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'routes.json'), 'utf8'))
  const catalog = buildCatalog(config)
  const states = uiStates(catalog)
  const browser = states.map(({ route, options }) => comparable(trace(catalog, route, options)))
  const reference = referenceOutcomes(states)

  if (process.argv.includes('--self-test')) return selfTest(states, browser, reference)

  const aliases = new Set(catalog.routes.map((route) => route.model))
  const violations = Object.keys(ROUTE_SUMMARIES)
    .filter((alias) => !aliases.has(alias))
    .map((alias) => `ROUTE_SUMMARIES describes "${alias}", which is not an alias in config/routes.json`)
  const drift = differences(states, browser, reference)
  if (violations.length + drift.length > 0) {
    console.error(
      `Simulator parity gate FAILED (${drift.length} difference(s) across ${states.length} UI states, ${violations.length} stale summary entr${violations.length === 1 ? 'y' : 'ies'}):`,
    )
    for (const item of [...violations, ...drift].slice(0, MAX_REPORTED)) console.error(`  - ${item}`)
    const hidden = violations.length + drift.length - MAX_REPORTED
    if (hidden > 0) console.error(`  ... and ${hidden} more`)
    return 1
  }
  console.log(
    `Simulator parity gate PASSED (${catalog.routes.length} routes, ${states.length} UI states; browser traces match lab.routing).`,
  )
  return 0
}

try {
  process.exit(main())
} catch (error) {
  console.error(`Simulator parity gate FAILED: ${error.message}`)
  process.exit(1)
}
