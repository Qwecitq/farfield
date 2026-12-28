'use strict'

const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { packager } = require('@electron/packager')
const { execFileSync } = require('node:child_process')

async function run() {
  const output = path.resolve(__dirname, 'out')
  const staging = await fs.mkdtemp(path.join(os.tmpdir(), 'farfield-package-'))
  try {
    const source = path.resolve(__dirname, '..', 'dist')
    // Package only shipped frontend assets and trusted desktop source. No
    // repository, room tokens, local data, developer dependencies or secrets.
    await fs.cp(source, path.join(staging, 'dist'), { recursive: true })
    await fs.cp(path.join(__dirname, 'src'), path.join(staging, 'src'), { recursive: true })
    await fs.copyFile(path.resolve(__dirname, '..', 'LICENSE'), path.join(staging, 'LICENSE'))
    const { name, productName, version, description, author, license, main, devDependencies } = require('./package.json')
    await fs.writeFile(path.join(staging, 'package.json'), JSON.stringify({name, productName, version, description, author, license, main}))
    await fs.mkdir(output, { recursive: true })
    const dirs = await packager({
      name: productName, dir: staging, out: output,
      platform: process.platform, arch: process.arch, electronVersion:devDependencies.electron,
      asar: true, overwrite: true, prune: false, osxSign: false,
      appBundleId: 'io.github.qwecitq.farfield', appCategoryType: 'public.app-category.healthcare-fitness',
      win32metadata: { CompanyName: 'Farfield', FileDescription: description, ProductName: productName },
    })
    // Apple Silicon needs a valid local code signature. An ad-hoc signature is
    // free and does not imply developer identity verification or notarization.
    if (process.platform === 'darwin') {
      for (const dir of dirs) {
        const appPath = path.join(dir, productName + '.app')
        execFileSync('codesign', ['--force', '--deep', '--sign', '-', appPath], { stdio: 'inherit' })
        execFileSync('codesign', ['--verify', '--deep', '--strict', appPath], { stdio: 'inherit' })
      }
    }
    console.log(dirs.join('\n'))
  } finally { await fs.rm(staging, { recursive: true, force: true }) }
}
run().catch(error => { console.error(error.message); process.exitCode = 1 })
