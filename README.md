# DDP Pocket

Professional DDP master player, loudness meter and QC tool for mastering engineers, labels and musicians.
One codebase, installable as an offline app (PWA) on iPhone, iPad, Android, Windows and Mac.

## Features

- **DDP playback** — DDP 2.00 filesets from a folder or a ZIP archive (DDPID, DDPMS, PQ descriptor, CD-Text, MD5 checksums).
  The image is played as one continuous PCM timeline, so playback is gapless and pauses (INDEX 00) are reproduced exactly;
  tracks are PQ markers on that timeline. ISRC, UPC/EAN, CD-Text and index points are shown.
- **Waveform** — stereo, zoomable down to single samples, tap to seek, drag to scroll, pinch / wheel to zoom.
- **Metering** — integrated, momentary and short-term loudness (ITU-R BS.1770-4 / EBU R128), loudness range (EBU Tech 3342),
  true peak (oversampled) and sample peak, per track or for the whole album. Can be switched off.
- **Master QC** — CD Audio / DDP, EBU R128, ATSC A/85 and streaming profiles, plus custom profiles (import / export as JSON).
  Results are split into mandatory requirements, recommendations and criteria that cannot be verified. PDF report export.
- **High resolution** — WAV / BWF / RF64, AIFF / AIFF-C, FLAC and ALAC, up to 24-bit / 192 kHz and 32-bit float.
  A/B comparison of two masters with loudness matching; stereo, mono, left, right and side monitoring.

All processing happens on the device. No audio is uploaded.

## Development

```bash
npm install
npm run dev        # development server
npm test           # unit tests (DDP parsing, loudness reference signals, QC)
npm run build      # production build in dist/
npx vite-node scripts/make-demo.ts out/   # write a synthetic test DDP (folder + ZIP)
```

`dist/` is a static site: host it on any HTTPS server and use "Add to Home Screen" / "Install app".

## Hosting and shared masters

Upload the content of `dist/` to an HTTPS site (for example a sub-domain). To share a master, upload a DDP ZIP or an
audio file into the `masters/` folder of the site and send the link `https://<site>/?master=<file name>`.
Several `master=` parameters open several masters (for A/B). A full `https://` URL also works if that server allows
cross-origin requests. `masters/.htaccess` disables directory listing, but files are not password protected:
use file names that cannot be guessed.

## Layout

- `src/core` — DDP and CD-Text parsers, audio file readers, analysis (loudness, peaks, clipping), QC profiles, PDF report
- `src/audio` — playback engine, resampler; `public/worklet.js` is the audio processor
- `src/ui`, `src/state` — interface and application state

## Known limitations

- ALAC is decoded by the system decoder, which only exists in Safari (iOS, iPadOS, macOS). Other browsers report it as unsupported.
- FLAC and ALAC files are decoded in full when opened; WAV, AIFF and DDP images are streamed from disk.
- The DDP parser has been tested against generated filesets only, not yet against masters from commercial authoring tools.
