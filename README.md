# Programa de Estudo Musical

Plataforma para criar, analisar, editar e tocar tablaturas de guitarra, violão e baixo com IA.
Arquitetura e decisões técnicas: [ARCHITECTURE.md](ARCHITECTURE.md).

## Como rodar

Requisitos: Python 3.11+ e Node.js 20+.

```powershell
.\start.ps1
```

O script cria o ambiente Python (em `%USERPROFILE%\.ai-tab-studio\venv`), compila a interface e abre
http://localhost:8000. Use `.\start.ps1 --rebuild` depois de alterar o frontend.

Desenvolvimento (recarga automática):

```powershell
cd backend; & "$env:USERPROFILE\.ai-tab-studio\venv\Scripts\python.exe" -m uvicorn app.main:app --port 8000 --reload
cd frontend; npm run dev   # http://localhost:5173, com proxy para /api
```

Para o chat, escolha o provedor em **Configurações** e salve a chave: Anthropic direto (ou `ANTHROPIC_API_KEY`)
ou Vercel AI Gateway (ou `AI_GATEWAY_API_KEY`; o app usa a API compatível com Anthropic em `https://ai-gateway.vercel.sh`).

## O que cada parte faz

| Recurso | Implementação |
|---|---|
| Upload MP3/WAV/FLAC/OGG/M4A… | `backend/app/audio/loader.py` (soundfile, ffmpeg embutido) |
| BPM, compassos, tom, afinação, acordes | `backend/app/audio/analysis.py` (librosa) |
| Separação e detecção de instrumentos | `backend/app/audio/separation.py` (Demucs htdemucs_6s) |
| Notas e bends a partir do áudio | `frontend/src/audio/transcribe.ts` (Basic Pitch, TensorFlow.js) |
| Notas → tablatura (cordas/casas, técnicas) | `backend/app/music/tabgen.py`, `fretting.py` |
| Transpor, afinação, capo, simplificar, baixo, acordes | `backend/app/music/transform.py` |
| Chat que edita a tab | `backend/app/ai/chat.py` (Claude + ferramentas) |
| Importar do YouTube (link, metadados, vídeo para comparação) | `backend/app/youtube.py` (oEmbed oficial + MusicBrainz), `frontend/src/views/YouTubeImport.tsx` |
| Busca de tabs existentes | `backend/app/search.py` (MusicBrainz + links às fontes, sem scraping) |
| Editor e visualizador | `frontend/src/studio/TabView.tsx`, `views/Studio.tsx` |
| Reprodução sincronizada, velocidade, loop, metrônomo | `frontend/src/audio/player.ts` (SoundFont via SpessaSynth; `synth.ts` de reserva) |
| Expressão MIDI (bends, slides, vibrato, dinâmica) e timbres | `frontend/src/audio/perform.ts`, `sounds.ts` |
| Exportação MIDI / texto | `frontend/src/audio/midiFile.ts`, `backend/app/music/transform.ascii` |

## Atalhos do editor

Clique numa corda para posicionar o cursor. `0–9` casa (dois dígitos seguidos = casa 10–24),
`Del` apaga, setas movem (`Ctrl` = semicolcheia), `+`/`−` duração, `H` hammer-on, `P` pull-off,
`B` bend (½ → inteiro), `S`/`Shift+S` slide, `V` vibrato, `M` palm mute, `X` abafada, `N` harmônico,
`L` let ring, `A` acento, `G` ghost note, `Ctrl+Z` desfazer, `Espaço` tocar/pausar, `[` `]` compasso anterior/próximo.
`Shift`+clique no número de um compasso define o loop.

## Importar do YouTube

Cole o link do vídeo em **Importar do YouTube**: o app valida o link, lê título, canal e miniatura pela API
oEmbed oficial do YouTube e confirma a música no MusicBrainz (que também dá a duração típica da gravação).
O áudio **não** é baixado do YouTube, porque os termos do serviço só permitem tocar o conteúdo no próprio
player. Envie um arquivo da música que você tenha direito de usar; o vídeo fica vinculado ao projeto e pode
ser assistido incorporado no estúdio para comparação. Depois disso o fluxo é o mesmo do upload: análise,
separação (opcional), transcrição, tab no editor e chat com o contexto da importação.

## Teste rápido

`backend/tests/make_test_audio.py saida.wav` gera uma música sintética (Am–F–C–G, 110 BPM) para testar o fluxo.
`python -m tests.test_youtube` (a partir de `backend/`) testa a validação de links do YouTube.
