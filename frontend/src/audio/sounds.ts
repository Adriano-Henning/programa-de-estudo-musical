import type { Instrument } from '../lib/types'

/** Timbres de reprodução. Programas são números General MIDI (SoundFont GeneralUser GS). */
export interface Sound {
  id: string
  label: string
  family: 'guitar' | 'bass'
  program: number
  pmProgram: number     // notas com palm mute / abafadas
  harmProgram: number   // harmônicos naturais
  reverb: number        // CC91
  chorus: number        // CC93
  strum: number         // segundos entre cordas num acorde (efeito de palhetada)
}

export const SOUNDS: Sound[] = [
  { id: 'clean', label: 'Guitarra limpa', family: 'guitar', program: 27, pmProgram: 28, harmProgram: 31, reverb: 30, chorus: 12, strum: 0.008 },
  { id: 'jazz', label: 'Guitarra jazz', family: 'guitar', program: 26, pmProgram: 28, harmProgram: 31, reverb: 28, chorus: 0, strum: 0.008 },
  { id: 'overdrive', label: 'Guitarra com overdrive', family: 'guitar', program: 29, pmProgram: 29, harmProgram: 31, reverb: 20, chorus: 0, strum: 0.006 },
  { id: 'distortion', label: 'Guitarra distorcida', family: 'guitar', program: 30, pmProgram: 30, harmProgram: 31, reverb: 18, chorus: 0, strum: 0.005 },
  { id: 'steel', label: 'Violão de aço', family: 'guitar', program: 25, pmProgram: 25, harmProgram: 31, reverb: 32, chorus: 0, strum: 0.012 },
  { id: 'nylon', label: 'Violão de nylon', family: 'guitar', program: 24, pmProgram: 24, harmProgram: 31, reverb: 32, chorus: 0, strum: 0.012 },
  { id: 'bass-finger', label: 'Baixo (dedos)', family: 'bass', program: 33, pmProgram: 33, harmProgram: 33, reverb: 8, chorus: 0, strum: 0 },
  { id: 'bass-pick', label: 'Baixo (palheta)', family: 'bass', program: 34, pmProgram: 34, harmProgram: 34, reverb: 8, chorus: 0, strum: 0 },
  { id: 'bass-fretless', label: 'Baixo fretless', family: 'bass', program: 35, pmProgram: 35, harmProgram: 35, reverb: 12, chorus: 0, strum: 0 },
  { id: 'bass-slap', label: 'Baixo slap', family: 'bass', program: 36, pmProgram: 36, harmProgram: 36, reverb: 8, chorus: 0, strum: 0 },
]

/** Timbre padrão de cada instrumento. */
export const defaultSound = (i: Instrument) => (i === 'bass' ? 'bass-finger' : i === 'acoustic' ? 'steel' : 'clean')

/** Timbre escolhido na tab, ou o padrão do instrumento se não houver ou for de outra família (ex.: versão de baixo de uma tab de guitarra). */
export function soundFor(id: string | undefined, i: Instrument): Sound {
  const family = i === 'bass' ? 'bass' : 'guitar'
  return SOUNDS.find(s => s.id === id && s.family === family) ?? SOUNDS.find(s => s.id === defaultSound(i))!
}
