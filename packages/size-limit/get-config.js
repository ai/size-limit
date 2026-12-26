import { lilconfig } from 'lilconfig'
import { glob, stat } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

import { parseBytes } from './bytes.js'
import { SizeLimitError } from './size-limit-error.js'

let require = createRequire(import.meta.url)

const OPTIONS = {
  brotli: 'file',
  compareWith: 'webpack',
  config: ['webpack', 'esbuild', 'rolldown'],
  disableModuleConcatenation: 'webpack',
  disablePlugins: true,
  entry: ['webpack', 'rolldown'],
  gzip: 'file',
  hidePassed: false,
  highlightLess: false,
  ignore: ['webpack', 'esbuild', 'rolldown'],
  import: ['webpack', 'esbuild', 'rolldown'],
  limit: true,
  message: true,
  modifyEsbuildConfig: 'esbuild',
  modifyRolldownConfig: 'rolldown',
  modifyWebpackConfig: 'webpack',
  module: true,
  name: true,
  path: true,
  rolldown: 'rolldown',
  running: 'time',
  time: 'time',
  uiReports: 'webpack',
  webpack: 'webpack'
}

function isStrings(value) {
  if (!Array.isArray(value)) return false
  return value.every(i => typeof i === 'string')
}

function isStringsOrUndefined(value) {
  let type = typeof value
  return type === 'undefined' || type === 'string' || isStrings(value)
}

function isStringArrayOrUndefined(value) {
  return typeof value === 'undefined' || isStrings(value)
}

function endsWithMs(value) {
  return /(?:^|\d)\s*ms\s*$/i.test(value)
}

function endsWithS(value) {
  return /(?:^|\d)\s*s\s*$/i.test(value)
}

function checkChecks(plugins, checks) {
  if (!Array.isArray(checks)) {
    throw new SizeLimitError('noArrayConfig')
  }
  if (checks.length === 0) {
    throw new SizeLimitError('emptyConfig')
  }
  for (let check of checks) {
    if (typeof check !== 'object') {
      throw new SizeLimitError('noObjectCheck')
    }
    if (!isStringsOrUndefined(check.path)) {
      throw new SizeLimitError('pathNotString')
    }
    if (!isStringsOrUndefined(check.entry)) {
      throw new SizeLimitError('entryNotString')
    }
    if (!isStringArrayOrUndefined(check.disablePlugins)) {
      throw new SizeLimitError('disablePluginsNotArray')
    }
    for (let opt in check) {
      let available = OPTIONS[opt]
      if (typeof available === 'string') {
        if (!plugins.has(available)) {
          throw new SizeLimitError('pluginlessConfig', opt, available)
        }
      } else if (Array.isArray(available)) {
        if (available.every(i => !plugins.has(i))) {
          throw new SizeLimitError('multiPluginlessConfig', opt, ...available)
        }
      } else if (available !== true) {
        throw new SizeLimitError('unknownOption', opt)
      }
    }
  }
}

function toAbsolute(file, cwd) {
  return isAbsolute(file) ? file : join(cwd, file)
}

// The package root file from `exports`: the field itself when it is a string,
// otherwise its `.` entry, with conditions resolved in `import`, `default`,
// `require` order
function exportsEntry(exports) {
  if (typeof exports === 'string') return exports
  if (Array.isArray(exports)) {
    for (let entry of exports) {
      let resolved = exportsEntry(entry)
      if (resolved) return resolved
    }
    return undefined
  }
  if (typeof exports !== 'object' || exports === null) return undefined
  if ('.' in exports) return exportsEntry(exports['.'])
  for (let condition of ['import', 'default', 'require']) {
    let entry = exportsEntry(exports[condition])
    if (entry) return entry
  }
  return undefined
}

async function findFiles(patterns, cwd) {
  // Node.js `glob` matches a bare directory as a single entry, while
  // `tinyglobby` expanded it to the files inside. Add a `/**` sibling for
  // every pattern to keep that behavior (e.g. `dist/ui` → `dist/ui/**`).
  let expanded = patterns.flatMap(i => [i, `${i}/**`])
  let found = await Array.fromAsync(
    glob(expanded, { cwd, withFileTypes: true })
  )
  let files = new Set()
  for (let entry of found) {
    let file = join(entry.parentPath, entry.name)
    if (entry.isSymbolicLink()) {
      try {
        entry = await stat(file)
      } catch (error) {
        if (['ENOENT', 'ENOTDIR', 'ELOOP'].includes(error.code)) continue
        throw error
      }
    }
    if (entry.isFile()) files.add(relative(cwd, file))
  }
  return [...files]
}

async function globFiles(patterns, cwd) {
  let ignore = patterns.filter(i => i.startsWith('!'))
  let files = await findFiles(
    patterns.filter(i => !i.startsWith('!')),
    cwd
  )
  if (ignore.length === 0) return files
  let ignored = new Set(
    await findFiles(
      ignore.map(i => i.slice(1)),
      cwd
    )
  )
  return files.filter(i => !ignored.has(i))
}

function toName(files, cwd) {
  return files.map(i => (i.startsWith(cwd) ? relative(cwd, i) : i)).join(', ')
}

async function dynamicImport(filePath) {
  return (await import(pathToFileURL(filePath).href)).default
}

function stripJsonComments(source) {
  let result = ''
  let i = 0
  while (i < source.length) {
    let char = source[i]
    if (char === '"') {
      let end = i + 1
      while (end < source.length && source[end] !== '"') {
        if (source[end] === '\\') end += 1
        end += 1
      }
      result += source.slice(i, end + 1)
      i = end + 1
    } else if (char === '/' && source[i + 1] === '/') {
      while (i < source.length && source[i] !== '\n') i += 1
    } else if (char === '/' && source[i + 1] === '*') {
      let end = source.indexOf('*/', i + 2)
      i = end === -1 ? source.length : end + 2
    } else {
      result += char
      i += 1
    }
  }
  return result
}

function jsoncLoader(filePath, content) {
  return JSON.parse(stripJsonComments(content))
}

export default async function getConfig(plugins, process, args, pkg) {
  let config = {
    cwd: process.cwd()
  }
  if (args.why) {
    config.project = pkg.packageJson.name
    config.why = args.why
  }

  if (args.compareWith) {
    config.compareWith = toAbsolute(args.compareWith, process.cwd())
  }

  if (args.saveBundle) {
    config.saveBundle = toAbsolute(args.saveBundle, process.cwd())
  }
  if (args.cleanDir) {
    config.cleanDir = args.cleanDir
  }
  if (args.hidePassed) {
    config.hidePassed = args.hidePassed
  }
  if (args.highlightLess) {
    config.highlightLess = args.highlightLess
  }

  if (args.files.length > 0) {
    config.checks = [{ files: args.files }]
  } else {
    let explorer = lilconfig('size-limit', {
      loaders: {
        '.cjs': dynamicImport,
        '.cts': dynamicImport,
        '.js': dynamicImport,
        '.jsonc': jsoncLoader,
        '.mjs': dynamicImport,
        '.mts': dynamicImport,
        '.ts': dynamicImport
      },
      searchPlaces: [
        'package.json',
        '.size-limit.json',
        '.size-limit.jsonc',
        '.size-limit',
        '.size-limit.js',
        '.size-limit.mjs',
        '.size-limit.cjs',
        '.size-limit.ts',
        '.size-limit.mts',
        '.size-limit.cts'
      ]
    })
    let result = args.config?.trim()
      ? await explorer.load(resolve(args.config.trim()))
      : await explorer.search(process.cwd())

    if (result === null) throw new SizeLimitError('noConfig')
    checkChecks(plugins, result.config)

    config.configPath = relative(process.cwd(), result.filepath)
    config.cwd = dirname(result.filepath)
    config.checks = await Promise.all(
      result.config.map(async check => {
        let processed = { ...check }
        if (check.path) {
          let patterns = Array.isArray(check.path) ? check.path : [check.path]
          processed.files = await globFiles(patterns, config.cwd)
        } else if (!check.entry) {
          if (pkg.packageJson.main) {
            processed.files = [
              require.resolve(join(dirname(pkg.path), pkg.packageJson.main))
            ]
          } else {
            let entry = exportsEntry(pkg.packageJson.exports) || 'index.js'
            processed.files = [join(dirname(pkg.path), entry)]
          }
        }
        return processed
      })
    )
    if (args.ignoreMissing) {
      config.checks = config.checks.filter(
        check => !check.path || check.files.length > 0
      )
    }
  }

  let peer = Object.keys(pkg.packageJson.peerDependencies || {})
  for (let check of config.checks) {
    if (peer.length > 0) check.ignore = peer.concat(check.ignore || [])
    if (check.entry && !Array.isArray(check.entry)) check.entry = [check.entry]
    if (!check.name) check.name = toName(check.entry || check.files, config.cwd)
    if (args.limit) check.limit = args.limit
    if (check.limit) {
      if (endsWithMs(check.limit)) {
        check.timeLimit = parseFloat(check.limit) / 1000
      } else if (endsWithS(check.limit)) {
        check.timeLimit = parseFloat(check.limit)
      } else {
        check.sizeLimit = parseBytes(check.limit)
      }
      let parsedLimit =
        typeof check.timeLimit !== 'undefined'
          ? check.timeLimit
          : check.sizeLimit
      if (
        typeof parsedLimit !== 'number' ||
        Number.isNaN(parsedLimit) ||
        parsedLimit < 0
      ) {
        throw new SizeLimitError('invalidLimit', check.limit)
      }
      if (check.timeLimit && !plugins.has('time')) {
        throw new SizeLimitError('timeWithoutPlugin')
      }
    }
    if (config.highlightLess) check.highlightLess = true
    if (/\sB$|\dB$/.test(check.limit)) check.highlightLess = true
    if (check.files) {
      check.files = check.files.map(i => toAbsolute(i, config.cwd))
    }
    if (check.config) check.config = toAbsolute(check.config, config.cwd)
    if (typeof check.import === 'string') {
      check.import = {
        [check.files[0]]: check.import
      }
    }
    if (check.import) {
      let imports = {}
      for (let i in check.import) {
        if (peer.includes(i)) {
          check.ignore = check.ignore.filter(j => j !== i)
          imports[require.resolve(i, config.cwd)] = check.import[i]
        } else {
          imports[toAbsolute(i, config.cwd)] = check.import[i]
        }
      }
      check.import = imports
    }
    if (check.time) {
      let { latency, networkSpeed } = check.time
      if (typeof latency !== 'undefined') {
        let match =
          typeof latency === 'string' &&
          /^\s*(\d+(?:\.\d+)?)\s*(ms|s)?\s*$/i.exec(latency)
        let value = match
          ? parseFloat(match[1]) / (match[2]?.toLowerCase() === 'ms' ? 1000 : 1)
          : latency
        if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
          throw new SizeLimitError('invalidLatency', latency)
        }
        check.time.latency = value
      }
      if (typeof networkSpeed !== 'undefined') {
        let value = parseBytes(
          typeof networkSpeed === 'string' ? networkSpeed.trim() : networkSpeed
        )
        if (
          typeof value !== 'number' ||
          !Number.isFinite(value) ||
          value <= 0
        ) {
          throw new SizeLimitError('invalidNetworkSpeed', networkSpeed)
        }
        check.time.networkSpeed = value
      }
    }
  }

  return config
}
