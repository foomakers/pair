/// <reference types="node" preserve="true" />

import { constants, Dirent, promises as fs, Stats, copyFileSync, mkdirSync } from 'fs'
import {
  readFileSync,
  existsSync,
  accessSync,
  realpathSync,
  writeFileSync,
  rmSync,
  readdirSync,
  statSync,
  chmodSync,
  mkdtempSync,
  cpSync,
  symlinkSync,
  watch,
} from 'fs'
import { dirname, resolve as pathResolve } from 'path'
import AdmZip from 'adm-zip'

/** Open a private append target that can be inherited as child process output. */
export const openAppendFile = (path: string) => fs.open(path, 'a', 0o600)

/** Open a readable descriptor. Bounded readers can refuse a symlink and skip blocking opens. */
export const openReadFile = (path: string, { noFollow = false } = {}) =>
  fs.open(path, noFollow ? constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK : 'r')

// File system service interface
export interface FileSystemService {
  accessSync: (path: string) => void
  readdir: (path: string) => Promise<Dirent[]>
  readdirSync: (path: string) => Dirent[]
  watchDirectory?: (path: string, changed: () => void, failed: () => void) => () => void
  readFile: (file: string) => Promise<string>
  /**
   * Byte-mode read. `readFile` decodes as utf-8, which is LOSSY on binary content —
   * an identity derived from it (e.g. the content hash keying a local ZIP's cache
   * slot, US-395/#429) would not be the identity of the bytes on disk.
   */
  readFileBytes: (file: string) => Promise<Buffer>
  readFileSync: (file: string) => string
  existsSync: (file: string) => boolean
  writeFile: (file: string, content: string) => Promise<void>
  writeFileSync: (file: string, content: string) => void
  readFileBytesSync: (file: string) => Buffer
  statSync: (path: string) => Stats
  chmodSync: (file: string, mode: number) => void
  mkdtempSync: (prefix: string) => string
  cpSync: (src: string, dest: string, options?: { recursive?: boolean }) => void
  symlinkSync: (target: string, path: string) => void
  appendFile: (file: string, content: string) => Promise<void>
  writeFileBinary: (file: string, content: Buffer) => Promise<void>
  /** Set a file's permission bits (e.g. `0o755` for a generated shell script) */
  chmod: (file: string, mode: number) => Promise<void>
  exists: (path: string) => Promise<boolean>
  unlink: (path: string) => Promise<void>
  mkdir: (path: string, options?: { recursive?: boolean }) => Promise<void>
  mkdirSync: (path: string, options?: { recursive?: boolean }) => void
  rename: (oldPath: string, newPath: string) => Promise<void>
  rm: (path: string, options?: { recursive?: boolean; force?: boolean }) => Promise<void>
  rmSync: (path: string, options?: { recursive?: boolean; force?: boolean }) => void
  stat: (path: string) => Promise<Stats>
  /**
   * The PHYSICAL path, every symlink component resolved. Rejects/throws when the path
   * does not exist.
   *
   * The one primitive a lexical path check cannot substitute for: `stat` FOLLOWS
   * symlinks, so a name that looks contained can still read from anywhere on the
   * machine. Containment of untrusted content (an external KB) is decided on this.
   */
  realpath: (path: string) => Promise<string>
  realpathSync: (path: string) => string
  copy: (oldPath: string, newPath: string) => Promise<void>
  copySync: (oldPath: string, newPath: string) => void
  rootModuleDirectory: () => string
  currentWorkingDirectory: () => string
  chdir: (path: string) => void
  resolve: (...paths: string[]) => string
  isFile: (path: string) => Promise<boolean>
  isFolder: (path: string) => Promise<boolean>
  symlink: (target: string, path: string) => Promise<void>
  /** The link's own target text (never followed). */
  readlink: (path: string) => Promise<string>
  createZip: (sourcePaths: string[], outputPath: string) => Promise<void>
  extractZip: (zipPath: string, outputDir: string) => Promise<void>
}

/**
 * Default file system service implementation using Node.js fs
 */
export const fileSystemService: FileSystemService = {
  accessSync: path => accessSync(path, constants.R_OK),
  readdir: path => fs.readdir(path, { withFileTypes: true }),
  readdirSync: path => readdirSync(path, { withFileTypes: true }),
  watchDirectory: (path, changed, failed) => {
    const watcher = watch(path, { persistent: false }, changed)
    watcher.on('error', failed)
    return () => watcher.close()
  },
  readFile: file => fs.readFile(file, 'utf-8'),
  readFileBytes: file => fs.readFile(file),
  existsSync: file => existsSync(file),
  readFileSync: file => readFileSync(file, 'utf-8'),
  writeFile: (file, content) => fs.writeFile(file, content, 'utf-8'),
  writeFileSync: (file, content) => writeFileSync(file, content, 'utf-8'),
  readFileBytesSync: file => readFileSync(file),
  statSync: path => statSync(path),
  chmodSync: (file, mode) => chmodSync(file, mode),
  mkdtempSync: prefix => mkdtempSync(prefix),
  cpSync: (src, dest, options) => cpSync(src, dest, options),
  symlinkSync: (target, path) => symlinkSync(target, path, 'dir'),
  appendFile: (file, content) => fs.appendFile(file, content, 'utf-8'),
  writeFileBinary: (file, content) => fs.writeFile(file, content),
  chmod: (file, mode) => fs.chmod(file, mode),
  exists: async path => {
    try {
      await fs.stat(path)
      return true
    } catch {
      return false
    }
  },
  unlink: path => fs.unlink(path),
  mkdir: async (path, options) => {
    await fs.mkdir(path, options)
  },
  mkdirSync: (path, options) => mkdirSync(path, options),
  rename: (oldPath, newPath) => fs.rename(oldPath, newPath),
  copy: (oldPath, newPath) => fs.copyFile(oldPath, newPath),
  copySync: (oldPath, newPath) => copyFileSync(oldPath, newPath),
  symlink: (target, path) => fs.symlink(target, path, 'dir'),
  readlink: path => fs.readlink(path),
  rm: async (path, options) => {
    await fs.rm(path, options)
  },
  rmSync: (path, options) => rmSync(path, options),
  stat: path => fs.stat(path),
  realpath: path => fs.realpath(path),
  realpathSync: path => realpathSync(path),
  rootModuleDirectory: () => {
    // Return the directory of the main module, or fallback to cwd
    return typeof require !== 'undefined' && require.main?.path
      ? dirname(require.main.path)
      : process.cwd()
  },
  currentWorkingDirectory: () => process.cwd(),
  chdir: path => process.chdir(path),
  resolve: (...paths: string[]) => pathResolve(...paths),
  isFile: (path: string) => fs.stat(path).then(stats => stats.isFile()),
  isFolder: (path: string) => fs.stat(path).then(stats => stats.isDirectory()),
  createZip: async (sourcePaths: string[], outputPath: string) => {
    const zip = new AdmZip()
    for (const sourcePath of sourcePaths) {
      const stats = await fs.stat(sourcePath)
      if (stats.isDirectory()) {
        zip.addLocalFolder(sourcePath)
      } else {
        zip.addLocalFile(sourcePath)
      }
    }
    await new Promise<void>((resolve, reject) => {
      try {
        zip.writeZip(outputPath)
        resolve()
      } catch (error) {
        reject(error)
      }
    })
  },
  extractZip: async (zipPath: string, outputDir: string) => {
    const zip = new AdmZip(zipPath)
    await new Promise<void>((resolve, reject) => {
      try {
        zip.extractAllTo(outputDir, true)
        resolve()
      } catch (error) {
        reject(error)
      }
    })
  },
}
