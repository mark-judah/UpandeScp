# SCP notification sounds

| File | Plays for | Character |
| --- | --- | --- |
| `success.wav` | a success toast | soft rising two-note chime (E6, A6) |
| `error.wav` | an error toast | low falling pair (G4, D4) |
| `warning.wav` | a warning toast | one mid note struck twice (E5) |
| `info.wav` | an information toast | one short high bell (B5) |

**Source and licence.** All four files are synthesised from scratch by
`generate_sounds.py` in this folder (sine and triangle tones with a soft attack
and an exponential decay). Nothing is sampled, recorded or downloaded, so they
are original works of this project and carry no third-party licence; they are
covered by the same licence as the rest of the app. Re-run
`python3 generate_sounds.py` to regenerate them.

Mono, 16-bit PCM, 22.05 kHz, each under 30 KB. They are imported by
`src/lib/sounds.ts` (Vite fingerprints them into the build).
