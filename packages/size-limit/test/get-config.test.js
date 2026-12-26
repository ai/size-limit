import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { beforeEach, expect, it, vi } from 'vitest'

import calc from '../calc'
import run from '../run'

vi.mock('../create-reporter', () => {
  return {
    default: () => ({
      error(e) {
        throw e
      },
      results() {}
    })
  }
})
vi.mock('../calc')

function fixture(...files) {
  return join(__dirname, '..', '..', '..', 'fixtures', ...files)
}

async function check(cwd, args = []) {
  let process = {
    argv: ['node', 'size-limit', ...args],
    cwd() {
      return fixture(cwd)
    },
    exit(code) {
      if (code !== 0) {
        throw new Error('Exit code ', code)
      }
    }
  }
  await run(process)
  return calc.mock.calls[0][1]
}

beforeEach(() => {
  calc.mockReset()
})

it('creates config by CLI arguments', async () => {
  expect(await check('file', ['--limit', '10', 'a.js', '/b.js'])).toEqual({
    checks: [
      {
        files: [fixture('file', 'a.js'), '/b.js'],
        limit: '10',
        name: 'a.js, /b.js',
        sizeLimit: 10
      }
    ],
    cwd: fixture('file')
  })
})

it('supports glob and main field', async () => {
  expect(await check('glob')).toEqual({
    checks: [
      {
        files: [fixture('glob', 'a1.js'), fixture('glob', 'a2.js')],
        limit: '1 kB',
        name: 'a',
        path: ['a*.js'],
        sizeLimit: 1000
      },
      {
        files: [fixture('glob', 'b1.js')],
        name: 'b'
      },
      {
        files: [fixture('glob', 'a1.js'), fixture('glob', 'b1.js')],
        name: 'c',
        path: ['*.js', '!a2.js']
      }
    ],
    configPath: 'package.json',
    cwd: fixture('glob')
  })
})

it('ignores a whole directory by its name', async () => {
  expect(await check('glob-dir')).toEqual({
    checks: [
      {
        files: [
          fixture('glob-dir', 'a.js'),
          fixture('glob-dir', 'sub', 'b.js')
        ],
        name: 'without ignored dir',
        path: ['**/*.js', '!skip']
      }
    ],
    configPath: 'package.json',
    cwd: fixture('glob-dir')
  })
})

it('includes file symlinks in configured paths and applies exclusions', async () => {
  let cwd = await mkdtemp(fixture('symlinks-'))
  try {
    await writeFile(join(cwd, 'real.js'), 'export default 42\n')
    await mkdir(join(cwd, 'empty'))
    await symlink('real.js', join(cwd, 'linked.js'), 'file')
    await symlink('missing.js', join(cwd, 'broken.js'), 'file')
    await symlink(join(cwd, 'empty'), join(cwd, 'directory.js'), 'junction')
    await writeFile(join(cwd, 'package.json'), JSON.stringify({
      devDependencies: { '@size-limit/file': '>= 0.0.0' },
      'size-limit': [
        { path: 'linked.js' },
        { path: '*.js' },
        { path: ['*.js', '!linked.js'] }
      ]
    }))

    let config = await check(basename(cwd))
    expect(config.checks.map(i => i.files.map(file => basename(file)).toSorted())).toEqual([
      ['linked.js'],
      ['linked.js', 'real.js'],
      ['real.js']
    ])
  } finally {
    await rm(cwd, { recursive: true, force: true })
  }
})

it('uses index.js by default', async () => {
  expect(await check('simple')).toEqual({
    checks: [
      {
        files: [fixture('simple', 'index.js')],
        limit: '1 kB',
        name: 'index',
        sizeLimit: 1000
      }
    ],
    configPath: 'package.json',
    cwd: fixture('simple')
  })
})

it('uses the root entry of exports without main field', async () => {
  expect(await check('exports')).toEqual({
    checks: [
      {
        files: [fixture('exports', 'lib', 'index.js')],
        limit: '1 kB',
        name: 'index',
        sizeLimit: 1000
      }
    ],
    configPath: 'package.json',
    cwd: fixture('exports')
  })
})

it('uses the first resolvable entry of an exports fallback array', async () => {
  expect(await check('exports-array')).toEqual({
    checks: [
      {
        files: [fixture('exports-array', 'lib', 'index.js')],
        limit: '1 kB',
        name: 'index',
        sizeLimit: 1000
      }
    ],
    configPath: 'package.json',
    cwd: fixture('exports-array')
  })
})

it('overrides limit by CLI arg', async () => {
  expect(await check('simple', ['--limit', '10 kB'])).toEqual({
    checks: [
      {
        files: [fixture('simple', 'index.js')],
        limit: '10 kB',
        name: 'index',
        sizeLimit: 10000
      }
    ],
    configPath: 'package.json',
    cwd: fixture('simple')
  })
})

it('normalizes bundle and webpack arguments', async () => {
  let args = [
    '--why',
    '--save-bundle',
    'out',
    '--clean-dir',
    '--hide-passed',
    '--highlight-less'
  ]
  expect(await check('webpack', args)).toEqual({
    checks: [
      {
        config: fixture('webpack', 'webpack.config.js'),
        entry: ['a'],
        highlightLess: true,
        name: 'a'
      }
    ],
    cleanDir: true,
    configPath: 'package.json',
    cwd: fixture('webpack'),
    hidePassed: true,
    highlightLess: true,
    project: 'webpack',
    saveBundle: fixture('webpack', 'out'),
    why: true
  })
})

it.each([false, true])('normalizes comparison arguments with --why last: %s', async whyLast => {
  let args = [
    '--why',
    '--save-bundle',
    'out',
    '--compare-with',
    'before.json',
    '--clean-dir',
    '--hide-passed',
    '--highlight-less'
  ]
  if (whyLast) args.push(args.shift())
  expect(await check('webpack', args)).toEqual({
    checks: [
      {
        config: fixture('webpack', 'webpack.config.js'),
        entry: ['a'],
        highlightLess: true,
        name: 'a'
      }
    ],
    cleanDir: true,
    compareWith: fixture('webpack', 'before.json'),
    configPath: 'package.json',
    cwd: fixture('webpack'),
    hidePassed: true,
    highlightLess: true,
    project: 'webpack',
    saveBundle: fixture('webpack', 'out'),
    why: true
  })
})

it('normalizes bundle and webpack arguments with --why and ui-reports', async () => {
  let args = [
    '--why',
    '--save-bundle',
    'out',
    '--clean-dir',
    '--hide-passed',
    '--highlight-less'
  ]
  expect(await check('ui-reports', args)).toEqual({
    checks: [
      {
        config: fixture('ui-reports', 'webpack.config.js'),
        entry: ['a'],
        highlightLess: true,
        name: 'a',
        uiReports: require(fixture('ui-reports', 'reports.js'))
      }
    ],
    cleanDir: true,
    configPath: '.size-limit.js',
    cwd: fixture('ui-reports'),
    hidePassed: true,
    highlightLess: true,
    project: 'ui-reports',
    saveBundle: fixture('ui-reports', 'out'),
    why: true
  })
})

it('works with .mjs config file', async () => {
  expect(await check('mjs-config-file')).toEqual({
    checks: [
      {
        files: [fixture('mjs-config-file', 'index.js')],
        name: 'index.js',
        path: 'index.js'
      }
    ],
    configPath: '.size-limit.mjs',
    cwd: fixture('mjs-config-file')
  })
})

it('works with .js config file', async () => {
  expect(await check('js-config-file')).toEqual({
    checks: [
      {
        files: [fixture('js-config-file', 'index.js')],
        name: 'index.js',
        path: 'index.js'
      }
    ],
    configPath: '.size-limit.js',
    cwd: fixture('js-config-file')
  })
})

it('works with .js config file and "type": "module"', async () => {
  expect(await check('js-config-file-with-type-module')).toEqual({
    checks: [
      {
        files: [fixture('js-config-file-with-type-module', 'index.js')],
        name: 'index.js',
        path: 'index.js'
      }
    ],
    configPath: '.size-limit.js',
    cwd: fixture('js-config-file-with-type-module')
  })
})

it('works with .js config file and `export default` without "type": "module"', async () => {
  expect(await check('js-config-file-esm')).toEqual({
    checks: [
      {
        files: [fixture('js-config-file-esm', 'index.js')],
        name: 'index.js',
        path: 'index.js'
      }
    ],
    configPath: '.size-limit.js',
    cwd: fixture('js-config-file-esm')
  })
})

it('works with .cjs config file and `module.exports` without "type": "module"', async () => {
  expect(await check('cjs-config-file-cjs')).toEqual({
    checks: [
      {
        files: [fixture('cjs-config-file-cjs', 'index.js')],
        name: 'index.js',
        path: 'index.js'
      }
    ],
    configPath: '.size-limit.cjs',
    cwd: fixture('cjs-config-file-cjs')
  })
})

it('works with .ts config file and `export default` without "type": "module"', async () => {
  expect(await check('ts-config-file-esm')).toEqual({
    checks: [
      {
        files: [fixture('ts-config-file-esm', 'index.js')],
        name: 'index.js',
        path: 'index.js'
      }
    ],
    configPath: '.size-limit.ts',
    cwd: fixture('ts-config-file-esm')
  })
})

it('works with .jsonc config file', async () => {
  expect(await check('jsonc-config-file')).toEqual({
    checks: [
      {
        files: [fixture('jsonc-config-file', 'index.js')],
        name: 'index.js // "main"',
        path: 'index.js'
      }
    ],
    configPath: '.size-limit.jsonc',
    cwd: fixture('jsonc-config-file')
  })
})

it('works with .ts config file', async () => {
  expect(await check('ts-config-file')).toEqual({
    checks: [
      {
        files: [fixture('ts-config-file', 'index.js')],
        name: 'index.js',
        path: 'index.js'
      }
    ],
    configPath: '.size-limit.ts',
    cwd: fixture('ts-config-file')
  })
})

it('works with .cts config file', async () => {
  expect(await check('cts-config-file')).toEqual({
    checks: [
      {
        files: [fixture('cts-config-file', 'index.js')],
        name: 'index.js',
        path: 'index.js'
      }
    ],
    configPath: '.size-limit.cts',
    cwd: fixture('cts-config-file')
  })
})

it('works with .mts config file', async () => {
  expect(await check('mts-config-file')).toEqual({
    checks: [
      {
        files: [fixture('mts-config-file', 'index.js')],
        name: 'index.js',
        path: 'index.js'
      }
    ],
    configPath: '.size-limit.mts',
    cwd: fixture('mts-config-file')
  })
})

it('works with .ts config file and "type": "module"', async () => {
  expect(await check('ts-config-file-with-type-module')).toEqual({
    checks: [
      {
        files: [fixture('ts-config-file-with-type-module', 'index.js')],
        name: 'index.js',
        path: 'index.js'
      }
    ],
    configPath: '.size-limit.ts',
    cwd: fixture('ts-config-file-with-type-module')
  })
})

it('uses peerDependencies as ignore option', async () => {
  expect(await check('peer')).toEqual({
    checks: [
      {
        files: [fixture('peer', 'index.js')],
        ignore: ['a', 'b'],
        name: 'index.js',
        path: 'index.js'
      }
    ],
    configPath: '.size-limit.json',
    cwd: fixture('peer')
  })
})

it('supports disablePlugins option', async () => {
  expect(await check('disable-plugins')).toEqual({
    checks: [
      {
        disablePlugins: ['@size-limit/esbuild'],
        files: [fixture('disable-plugins', 'index.js')],
        name: 'index.js',
        path: 'index.js'
      }
    ],
    configPath: 'package.json',
    cwd: fixture('disable-plugins')
  })
})

it('normalizes time limits', async () => {
  expect(await check('time')).toEqual({
    checks: [
      {
        files: [fixture('time', 'index.js')],
        limit: '1 s',
        name: 'index.js',
        path: 'index.js',
        timeLimit: 1
      },
      {
        files: [fixture('time', 'index.js')],
        limit: '1 ms',
        name: 'index.js',
        path: 'index.js',
        running: false,
        timeLimit: 0.001
      },
      {
        files: [fixture('time', 'index.js')],
        limit: '10ms',
        name: 'index.js',
        path: 'index.js',
        timeLimit: 0.01
      },
      {
        files: [fixture('time', 'index.js')],
        limit: '10s',
        name: 'index.js',
        path: 'index.js',
        timeLimit: 10
      }
    ],
    configPath: 'package.json',
    cwd: fixture('time')
  })
})

it('rejects invalid limits instead of misreading them as time', async () => {
  await expect(
    check('file', ['--limit', '10 apples', 'a.js'])
  ).rejects.toThrow('Invalid *limit* value *10 apples*')
  await expect(check('file', ['--limit', 'ms', 'a.js'])).rejects.toThrow(
    'Invalid *limit* value *ms*'
  )
  await expect(check('file', ['--limit', '-5 kB', 'a.js'])).rejects.toThrow(
    'Invalid *limit* value *-5 kB*'
  )
})

it('normalizes import', async () => {
  expect(await check('integration-esm')).toEqual({
    checks: [
      {
        files: [fixture('integration-esm', 'index.js')],
        highlightLess: true,
        import: {
          [fixture('integration-esm', 'index.js')]:
            '{ VERY_LONG_NAME_FOR_CONST_TO_TEST_TREE_SHAKING }'
        },
        limit: '1 B',
        name: 'index.js',
        sizeLimit: 1
      },
      {
        files: [fixture('integration-esm', 'index.js')],
        highlightLess: true,
        limit: '99 B',
        name: 'all',
        sizeLimit: 99
      }
    ],
    configPath: 'package.json',
    cwd: fixture('integration-esm')
  })
})

it('normalizes networkSpeed option for time plugin', async () => {
  let cwd = 'time-network-speed'
  expect(await check(cwd)).toEqual({
    checks: [
      {
        files: [fixture(cwd, 'index.js')],
        name: 'index.js',
        path: 'index.js',
        time: { networkSpeed: 20 }
      },
      {
        files: [fixture(cwd, 'index.js')],
        name: 'index.js',
        time: { networkSpeed: 20000 }
      }
    ],
    configPath: 'package.json',
    cwd: fixture(cwd)
  })
})

it('normalizes latency option for time plugin', async () => {
  let cwd = 'time-latency'
  expect(await check(cwd)).toEqual({
    checks: [
      {
        files: [fixture(cwd, 'index.js')],
        name: 'index.js',
        path: 'index.js',
        time: { latency: 0.2 }
      },
      {
        files: [fixture(cwd, 'index.js')],
        name: 'index.js',
        time: { latency: 2.35 }
      }
    ],
    configPath: 'package.json',
    cwd: fixture(cwd)
  })
})

it('rejects invalid latency and networkSpeed instead of misreading them', async () => {
  await expect(check('time-invalid-latency')).rejects.toThrow(
    'Invalid *latency* value *1 min*'
  )
  await expect(check('time-invalid-network-speed')).rejects.toThrow(
    'Invalid *networkSpeed* value *5 MB/s*'
  )
})

it('takes config from CLI config argument', async () => {
  let cwd = 'config-file-from-arg'
  let configPath = 'src/configs/my-size-limit.config.js'
  expect(await check(cwd, ['--config', fixture(cwd, configPath)])).toEqual({
    checks: [
      {
        files: [fixture(cwd, 'index.js')],
        limit: 10,
        name: 'index',
        path: '../../index.js',
        sizeLimit: 10
      },
      {
        files: [fixture(cwd, 'src/main.js')],
        limit: 20,
        name: 'main',
        path: '../main.js',
        sizeLimit: 20
      }
    ],
    configPath,
    cwd: fixture(cwd, dirname(configPath))
  })
})

// `.mjs` and `.mts` are always ESM, `.cjs` and `.cts` are always CommonJS.
// Only `.js` and `.ts` allow both syntaxes, since Node.js detects them.
let configFiles = [
  { exportSyntax: 'export default', extension: 'mjs', moduleType: 'esm' },
  { exportSyntax: 'export default', extension: 'js', moduleType: 'esm' },
  { exportSyntax: 'module.exports', extension: 'js', moduleType: 'cjs' },
  { exportSyntax: 'module.exports', extension: 'cjs', moduleType: 'cjs' },
  { exportSyntax: 'export default', extension: 'mts', moduleType: 'esm' },
  { exportSyntax: 'export default', extension: 'ts', moduleType: 'esm' },
  { exportSyntax: 'module.exports', extension: 'ts', moduleType: 'cjs' },
  { exportSyntax: 'module.exports', extension: 'cts', moduleType: 'cjs' }
]

it.each(configFiles)(
  'works with `.$extension` config file and $exportSyntax',
  async ({ extension, moduleType }) => {
    expect(await check(`${extension}-config-file-${moduleType}`)).toEqual({
      checks: [
        {
          files: [
            fixture(`${extension}-config-file-${moduleType}`, 'index.js')
          ],
          name: 'index.js',
          path: 'index.js'
        }
      ],
      configPath: `.size-limit.${extension}`,
      cwd: fixture(`${extension}-config-file-${moduleType}`)
    })
  }
)

it('ignores missing configured paths only when requested', async () => {
  let config = await check('file-not-found', ['--ignore-missing'])
  expect(config.checks).toEqual([])
  expect(await check('glob', ['--ignore-missing'])).toEqual(await check('glob'))
})
