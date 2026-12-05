// Copies runtime assets from node_modules into public/ (SoundFont + SpessaSynth worklet).
import { copyFileSync, existsSync, mkdirSync, statSync } from 'node:fs'
import { dirname } from 'node:path'

const files = [
  ['node_modules/spessasynth_lib/dist/spessasynth_processor.min.js', 'public/synth/spessasynth_processor.min.js'],
  ['node_modules/generaluser/GeneralUser.sf2', 'public/synth/GeneralUser.sf2'],
  ['node_modules/generaluser/LICENSE.txt', 'public/synth/GeneralUser-LICENSE.txt'],
]
for (const [from, to] of files) {
  if (!existsSync(from)) { console.warn(`missing ${from}`); continue }
  if (existsSync(to) && statSync(to).size === statSync(from).size) continue
  mkdirSync(dirname(to), { recursive: true })
  copyFileSync(from, to)
  console.log(`copied ${to}`)
}
