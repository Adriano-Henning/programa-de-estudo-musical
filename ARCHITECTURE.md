# Programa de Estudo Musical — Arquitetura

## Visão geral

```
┌──────────────────────── Navegador (React + TypeScript, Vite) ────────────────────────┐
│ Dashboard · Biblioteca · Busca · Studio (editor de tab + player + chat)              │
│                                                                                      │
│  Basic Pitch (Spotify, TensorFlow.js/WebGL)  →  notas MIDI com bends                 │
│  Web Audio: áudio original/stem + SoundFont (SpessaSynth + GeneralUser GS) em sync   │
│  audio/perform: tab → performance MIDI expressiva (playback e exportação .mid)       │
└───────────────▲──────────────────────────────────────────────────────────────────────┘
                │ HTTP/JSON (proxy do Vite /api → :8000)
┌───────────────┴──────────────── Backend Python (FastAPI) ────────────────────────────┐
│ routes/*          API REST: system, folders, projects, tabs, chats (main.py junta)   │
│ audio/loader      decodifica MP3/WAV/FLAC/OGG/M4A (soundfile → ffmpeg embutido)      │
│ audio/analysis    BPM, batidas, compassos, tom, afinação (cents), acordes (librosa)  │
│ audio/separation  Demucs htdemucs_6s: guitarra, baixo, bateria, voz, piano, outros   │
│ music/tabgen      notas → tablatura (grade de batidas + Viterbi de casas/cordas)     │
│ music/transform   transpor, simplificar, versão para baixo, reafinar, acordes, ASCII │
│ ai/chat           Claude (Anthropic SDK) com ferramentas que editam a tab real       │
│ search            MusicBrainz (API aberta) + links de busca nas fontes originais     │
│ db                SQLite: pastas, projetos, arquivos, tabs, versões, conversas       │
└──────────────────────────────────────────────────────────────────────────────────────┘
```

## Por que esta divisão

* **Python** concentra a análise de áudio porque librosa e Demucs não têm equivalentes maduros em JS.
* **Basic Pitch roda no navegador**: é o modelo de transcrição polifônica mais adequado para
  guitarra/baixo com licença aberta (Apache-2.0), e a versão Python depende de TensorFlow/ONNX,
  indisponíveis para o Python 3.15 desta máquina. A versão oficial em TS usa a GPU via WebGL.
* **Um único backend (FastAPI)**: Node.js não acrescentaria nada além de uma camada extra.
* **SQLite**: local, sem servidor, suficiente para biblioteca pessoal; o esquema é simples de
  migrar para Postgres se o app virar multiusuário.

## Fluxo de transcrição

1. Upload → backend salva o arquivo e inicia a análise (job com progresso).
2. Opcional: separação de instrumentos (Demucs) → stems + detecção de instrumentos presentes
   pela energia de cada stem.
3. Usuário (ou o chat) escolhe a fonte (mix ou stem) e o instrumento alvo.
4. Navegador roda o Basic Pitch na fonte escolhida e envia as notas ao backend.
5. `tabgen` quantiza as notas na grade de batidas detectada, escolhe corda/casa com
   programação dinâmica (minimiza abertura de mão e deslocamento) e marca técnicas
   (bend, vibrato, hammer-on, pull-off, slide) a partir das curvas de pitch.

### Importação do YouTube

`youtube.py` extrai o id do vídeo de qualquer formato de link, consulta o oEmbed oficial (título, canal,
miniatura; 404 = indisponível, 401/403 = restrito) e identifica a música no MusicBrainz. O projeto guarda
esses dados em `projects.source` (JSON com link, canal e configurações usadas). O áudio vem de um arquivo
enviado pelo usuário: não há download do YouTube. A tela `YouTubeImport.tsx` encadeia upload (progresso
real dos bytes), análise, detecção de instrumentos e transcrição usando os mesmos jobs e o mesmo
`transcribeToTab` (`lib/transcribeFlow.ts`) do estúdio, mostrando o progresso real de cada etapa.

### Transcrição automática por instrumento

1. `RangeSelector.tsx` decodifica o arquivo no navegador (forma de onda e duração) e permite escolher um trecho.
2. `POST /api/projects/{id}/detect` (job): `separation.separate(start, end)` processa só o trecho (com 1 s de
   margem) e mescla nas faixas já existentes; `stems.covered` guarda os trechos já separados, que não são
   refeitos. Depois `instruments.detect` mede nível e atividade de cada faixa no trecho e estima o timbre da
   guitarra (energia acima de 2,5 kHz e planicidade espectral → distorcida; brilho sem saturação → violão;
   senão limpa), sempre com confiança. Guitarra e baixo viram faixas; piano e "outros" só são sugeridos.
   Sem Demucs, tenta guitarra e baixo do mix, com confiança baixa.
3. Para cada parte, o Basic Pitch roda no navegador apenas sobre o trecho (`transcribe.ts` recorta o áudio) e
   `tabs/from-notes` gera a tab com `source.batch`/`part`/`confidence`. Todas as tabs de um projeto usam a
   mesma grade de compassos da análise, por isso tocam alinhadas.
4. Retranscrição: `tabs/from-notes` com `replace_tab_id` troca só os compassos do trecho na tab existente e
   salva como versão.

O player (`player.ts`) junta a faixa do editor e até 3 outras: cada faixa usa um bloco de 16 canais MIDI
(o SpessaSynth recebe 64 canais), então bends e timbres de uma não afetam as outras.

## Formato da tablatura (JSON)

```jsonc
{
  "instrument": "guitar | acoustic | bass",
  "tuning": [40,45,50,55,59,64],   // MIDI, da corda mais grave para a mais aguda
  "sound": "clean",                // timbre de reprodução (frontend/src/audio/sounds.ts)
  "capo": 0, "tempo": 120, "timeSig": [4,4], "subdivision": 4,  // 4 ticks por batida
  "measures": [{
    "beatTimes": [t0,t1,t2,t3,t4], // segundos no áudio (null em tabs manuais)
    "chords": [{"beat":0,"name":"Am"}],
    "events": [{"tick":0,"dur":2,"notes":[{"s":0,"f":3,"fx":{"h":true}}]}]
  }]
}
```

## Motor de reprodução

* **Som**: SpessaSynth (AudioWorklet) toca o SoundFont GeneralUser GS (licença livre, copiado de
  `node_modules` para `public/synth/` por `scripts/copy-assets.mjs`). Se não carregar, o Karplus-Strong
  de `synth.ts` assume. Timbres: guitarra limpa/jazz/overdrive/distorcida, violão aço/nylon e
  quatro baixos; palm mute e notas abafadas usam o programa "muted", harmônicos o "harmonics".
* **Expressão** (`audio/perform.ts`): um canal MIDI por corda (bends não afetam outras cordas), faixa de
  pitch bend de 12 semitons via RPN, curvas de bend com ease-out, vibrato que entra gradualmente após o
  bend, slides com glissando até a nota seguinte, legato em hammer-on/pull-off, palheta de acordes
  (strum) e velocidade por tempo forte, acento e ghost note. A exportação .mid usa a mesma performance.
* **Sincronia** (`audio/player.ts`): o relógio é o `AudioContext` (preciso à amostra). O `<audio>` começa
  no mesmo instante agendado, trava no primeiro movimento real e é seguido com correção suave a cada
  200 ms. Eventos MIDI são enviados só 100 ms à frente; em pausa/seek o barramento é silenciado até os
  eventos já enfileirados passarem, sem cliques. O loop reinicia na mesma linha do tempo. O cursor e o
  destaque das notas usam `tempo ouvido = relógio − latência de saída` e são desenhados por
  `requestAnimationFrame` direto no DOM, sem re-render do React. Medido: ±3 ms entre áudio e tab.

## Limitações conhecidas (honestas)

* Transcrição automática de guitarra distorcida e mixes densos erra; por isso há edição manual,
  correção via chat e versões salvas (desfazer).
* Afinação: detectamos o desvio em cents do A440 e a nota mais grave tocada; afinações como
  Drop D são inferidas, não garantidas.
* Detecção de compasso assume 4/4 (o usuário pode ajustar).
* Separação com Demucs em CPU: medido ~4× o tempo do áudio (40 s de música ≈ 3 min). Selecionar um trecho
  reduz bastante.
* Importação do YouTube não obtém o áudio do vídeo (não há meio autorizado); o usuário envia o arquivo.
* O Demucs junta todas as guitarras numa faixa só: guitarra base e solo tocadas juntas saem na mesma tab.
* O timbre (limpa/distorcida/violão) é uma heurística calibrada em sinais sintéticos; muda o som da
  reprodução e o rótulo da faixa, não o algoritmo de transcrição.
* Em guitarra distorcida o Basic Pitch ouve harmônicos e oscilações como notas, bends e vibratos que não
  existem; a afinação exige repetição da nota mais grave para não ser enganada por notas falsas.
