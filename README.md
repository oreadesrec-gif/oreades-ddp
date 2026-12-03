# DDP Pocket

Professional DDP master player, loudness meter and QC tool for mastering engineers, labels and musicians.
One codebase, installable as an offline app (PWA) on iPhone, iPad, Android, Windows and Mac.

## Features

- **DDP playback** — DDP 2.00 filesets from a folder or a ZIP archive (DDPID, DDPMS, PQ descriptor, CD-Text, MD5 checksums).
  The image is played as one continuous PCM timeline, so playback is gapless and pauses (INDEX 00) are reproduced exactly;
  tracks are PQ markers on that timeline. ISRC, UPC/EAN, CD-Text and index points are shown.
- **Timeline** — an editor-style stereo waveform: time ruler with minor ticks, one clip per track with a header that plays
  the track when clicked, hatched pauses, a level ruler in dB with a choice of vertical scale (automatic fit to what is in view, linear ×1 to ×8, or decibels),
  the peak envelope with the loudness body inside it, and the reconstructed (band-limited) curve with the samples as dots
  when zoomed all the way in. Tap to seek, drag to scroll, pinch / Ctrl + wheel to zoom. The pointer shows time and peak level.
- **Metering** — integrated, momentary and short-term loudness (ITU-R BS.1770-4 / EBU R128), loudness range (EBU Tech 3342),
  true peak (oversampled) and sample peak, per track or for the whole album. Can be switched off.
- **Live instruments** — vertical peak (L/R, with hold, maximum and over lamps) and loudness (momentary / short-term) bargraphs,
  goniometer with phase correlation, and a spectrum analyser, all driven by the audio actually playing. Dark and light looks.
- **Master QC** (producer only) — CD Audio / DDP, EBU R128, ATSC A/85 and streaming profiles, plus custom profiles (import / export as JSON).
  Results are split into mandatory requirements, recommendations and criteria that cannot be verified. PDF report export.
- **Albums from audio files** — select several WAV, BWF, AIFF or FLAC files of the same format (for example
  24-bit / 96 kHz) and they open as one album, one track per file in name order, played gapless. No DDP needed.
  To compare two versions instead (A/B), open them one after the other.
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

Two browser checks (Playwright) run against a build, using that synthetic DDP (`out/demo-ddp.zip`, or `DDP_FIXTURE=<zip>`):

```bash
npx vite preview --port 4173 &                 # static preview
node scripts/layout-check.cjs                  # six screen sizes: nothing overflows, panels fit under the timeline
(cd dist && php -S 127.0.0.1:4180) &           # with the PHP server, on an empty dist/data
node scripts/contrast-audit.cjs                # every visible text: contrast of 4.5:1 or more, 11 px or larger
```

`dist/` is a static site: host it on any HTTPS server and use "Add to Home Screen" / "Install app".

## Hosting, producer access and artist links

Upload the content of `dist/` to an HTTPS site with PHP 8 (the `Deploy` workflow does this by FTP on every push).

- **Producer access** — the home page asks for the producer password before showing anything. The first person to
  open it on a fresh server chooses that password; it can be changed later. Signed in, the producer sees the album
  list, imports a new album, uploads it and gets a link.
- **Artist link** — `https://<site>/?m=<id>` opens that master only, read-only: no import, no other master, nothing to
  modify or delete. The artist gets the player, the timeline, the track list and the live instruments; levels per track,
  QC, A/B and technical details stay with the producer. Deleting the master in the producer panel kills the link.
- **Approval and comments** — the artist approves or asks for changes, and can pin comments at exact places on the
  timeline (a "Comment" mode, so that an ordinary click still moves the playhead). The producer sees them as pins,
  ticks each one as done, and the artist sees those marks.
- **Versions** — a new upload can be published as the next version of an album: the artist keeps the same link, which
  opens the latest version, with the earlier ones and the comments made on them still at hand.
- **Cover** — an optional picture per album, shown at the centre of the disc and in the album list.
- **Offline for artists** — *Save offline* keeps the master on the artist's device; the link, or the installed app's
  "Saved on this device" list, then works without a connection. If the producer deletes the album, the saved copy is
  removed the next time the device is online.
- **Instant opening** — a share is uploaded with a manifest of everything already computed on the producer's device
  (tracks, metadata, checksums, waveform, loudness). The artist's player opens at once and streams the audio by byte
  range; nothing is re-analysed. Shares made before this feature still open, by full download.
- Server side is one file, `public/api.php`. Masters and the password hash are stored in `data/`, which the web server
  never serves directly (files are only streamed by `api.php` to holders of the unguessable link id).

## Layout
## Layout

- `public/api.php` — server: producer password, uploads, share links
- `src/core` — DDP and CD-Text parsers, audio file readers, analysis (loudness, peaks, clipping), QC profiles, PDF report
- `src/audio` — playback engine, resampler; `public/worklet.js` is the audio processor
- `src/ui`, `src/state` — interface and application state

## Known limitations

- ALAC is decoded by the system decoder, which only exists in Safari (iOS, iPadOS, macOS). Other browsers report it as unsupported.
- FLAC and ALAC files are decoded in full when opened; WAV, AIFF and DDP images are streamed from disk.
- The DDP parser has been tested against generated filesets and one master from a commercial authoring tool; other tools may lay their files out differently.
