# VLC packaged fixtures

These fixed fixtures exercise the packaged native-video boundary without depending on encoders in
the bundled LGPL FFmpeg runtime.

They were generated on macOS arm64 with FFmpeg 8.1.2:

```bash
ffmpeg -f lavfi -i testsrc2=size=320x180:rate=15 \
  -f lavfi -i sine=frequency=440:sample_rate=48000 -t 8 \
  -c:v libx264 -preset veryfast -crf 28 -pix_fmt yuv420p \
  -c:a aac -b:a 64k -shortest -movflags +faststart healthy.mp4
ffmpeg -i healthy.mp4 -map 0 -c copy -f matroska healthy.mkv
cp healthy.mkv broken-cues-readable.mkv
truncate -s 192579 broken-cues-readable.mkv
cp healthy.mkv unreadable-truncated.mkv
truncate -s 4000 unreadable-truncated.mkv
```

The audio track makes queued volume controls observable on Windows, where libVLC reports zero when
no audio output exists. The broken-cues fixture ends exactly where the actual Cues element begins.
Its SeekHead still references Cues and both Clusters remain readable. The unreadable fixture ends
inside the first Cluster before FFmpeg can decode a complete frame. `manifest.json` is the canonical
byte and behavior contract.

### Optional UHD desktop check

Use an isolated local profile and an unpacked graphics-capable build. Set
`PACKAGED_APP_PATH` to its executable. Generate a silent synthetic H.264 fixture
in a new temporary directory, then run the opt-in case from the repository root.

```sh
sample=$(mktemp -d)
ffmpeg -f lavfi -i testsrc2=size=640x360:rate=24 -vf scale=3840:2160:flags=neighbor -t 8 -an -threads 2 -vcodec libx264 -crf 29 -preset veryfast -g 24 -pix_fmt yuv420p "$sample/loop.mp4"
ffmpeg -stream_loop 59 -i "$sample/loop.mp4" -c copy "$sample/uhd-sample.mkv"
PACKAGED_UHD_FIXTURE="$sample/uhd-sample.mkv" npx playwright test --config playwright.electron.config.ts -g UHD
```

For an 80-minute large-file comparison use 599 repeats instead of 59. Indexed MKV must skip remux and leave no
duplicate cache file. Missing or damaged indexes exercise the repair path in
the production matrix. The packaged harness checks for a clean process exit.

The opt-in check requires a visible decoded live preview before pressing Play, paused near zero, in under 5 seconds on the
reference machine. It measures working set samples
and playback clock progress over two continuous minutes. It checks rapid
seeks, seeking past the end and replay. It does not measure panel latency,
frame drops, audio drift, native-detail UHD complexity or HDMI behavior.
