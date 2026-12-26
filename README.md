# HHC Presenter

HHC Presenter is a projection system designed for church services. It focuses on reliable
projection, quick media playback, Bible display, timers, and local-first operation.

## Features

- Dual-window projection for a control screen and a dedicated output screen
- Media library with folders, thumbnails, trash, and offline-ready native files
- Image, PDF, and video presentation
- PPTX preview/projection and editable slide copies for supported text, image, and shape content
- Desktop video playback through bundled VLC/libVLC
- Desktop video posters through bundled FFmpeg poster generation
- Web mode with browser-native video playback and thumbnails
- Bible display and timer tools
- Local-first storage using IndexedDB and Electron native file storage

## Desktop vs Web

| Capability                      | Desktop             | Web                 |
| ------------------------------- | ------------------- | ------------------- |
| Image projection                | Yes                 | Yes                 |
| PDF projection                  | Yes                 | Yes                 |
| PPTX preview and projection     | Yes                 | Yes                 |
| Browser-native video formats    | Yes                 | Yes                 |
| MKV playback                    | Yes, via VLC/libVLC | Codec dependent     |
| AVI / WMV / MPG / MPEG playback | Yes, via VLC/libVLC | No                  |
| Video poster generation         | Yes, via FFmpeg     | Browser-native only |
| Native filesystem media storage | Yes                 | No                  |
| IndexedDB media storage         | Legacy fallback     | Yes                 |

## Development

```bash
npm install
npm run dev
```

The browser UI at `http://localhost:5173` can exercise local projection and media workflows.
Production Account deliberately rejects credentialed session requests from localhost, so HHC
browser login requires the hosted Presenter at `https://client.alive.org.tw`. Electron development
uses its native OAuth flow and is unaffected by that browser CORS restriction. Do not proxy
production session cookies through the development server to bypass this boundary.

`VITE_HHC_ACCOUNT_ORIGIN` can select a configured test Account host, but that environment must
also provide an available login service and a registered callback for the originating Presenter
browser. Changing the API origin alone does not make the hosted callback work on localhost.

Useful checks:

```bash
npm run lint
npm run typecheck
npm test
npm run build
```

Desktop packages:

```bash
npm run build:mac
npm run build:win
```

Desktop packages require local video engine binaries before packaging. Keep them
outside git under `.local-runtimes/`, then run the package command:

```text
.local-runtimes/
  vlc/darwin-arm64/
  vlc/darwin-x64/
  vlc/win32-x64/
  ffmpeg/darwin-arm64/ffmpeg
  ffmpeg/darwin-x64/ffmpeg
  ffmpeg/win32-x64/ffmpeg.exe
```

`npm run build` does not require these binaries. `npm run build:unpack` and
desktop packaging run `prepare:video-engine:strict` and fail if the current
platform runtime is missing. `npm run build:unpack` also verifies that the
unpacked app contains the bundled video runtime and license notices.

Release packaging is currently unsigned. See
[`docs/release/unsigned-desktop-releases.md`](docs/release/unsigned-desktop-releases.md)
for GitHub Actions runtime archive variables, OS warning expectations, and the
future signing/notarization path.

## Architecture

HHC Presenter is an Electron + React + TypeScript app.

- `src/main/`: Electron main process, windows, IPC, native protocols
- `src/preload/`: typed renderer bridge
- `src/renderer/src/`: React UI, stores, media services, projection screens
- `src/shared/`: shared IPC contracts and domain types

Desktop playback uses the native media element for compatible files and bundled
VLC/libVLC for MKV, AVI, WMV, MPG, MPEG and supported codec fallbacks. Bundled FFmpeg
generates posters and remuxes MKV files without re-encoding. Web playback uses
browser-native media APIs and checks MKV compatibility before projection.
The presentation workspace keeps original PPTX preview/projection alongside editable
`.lpdeck` documents. Supported PPTX content can be converted to an editable copy;
unsupported OOXML stays on the original-file workflow. Editable slides support text,
images, shapes, geometry controls, undo/redo, autosave, and projection. Conversion is
bounded by the shared capability policy and does not promise full PowerPoint fidelity.

The [capability verification matrix](docs/reports/2026-10-17-capability-verification.md)
separates implemented behavior, CI evidence, local packaged checks, and physical-device
acceptance. Passing a Browser test does not establish native or device acceptance.

## License

HHC Presenter is licensed under GPL-3.0-or-later.

Third-party notices are documented in `THIRD_PARTY_NOTICES.md`.

## Contributing

Keep changes small, typed, and easy to review. Run lint, typecheck, tests, and
build before opening a pull request.

## Security

Please report security issues privately before public disclosure.
