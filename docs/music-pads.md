# Music and Pads

## First rehearsal

1. Open **Music & Pads** in the control window. Keep the system output low and use a disposable profile for testing. Choose **Edit**. Import a local backing file and select a pad before importing a short recording. Imports stay in the local Music Pads folder.
2. Choose **Trigger** for a sound effect, **Gate** to play while held, or **Toggle** to start and stop. Enable **Loop** separately. Give two alternate sounds the same nonempty group to crossfade between them. Other groups keep playing.
3. Choose **Enable audio**, then **Prepare**. This loads the current bank without starting playback. In Edit, preview uses the main output. Stop playback before previewing. In **Live**, start the backing and press a pad. Use the channel faders, individual pad gain and main fader. Stop a playing pad from the list at the bottom, even after changing banks.
4. Pause or stop the backing to leave the pads playing. Selecting a different song is silent. Prepare that song and press play to replace the backing. The book and film icons open Bible and Media. The timer button follows normal timer projection rules.
5. Use the music bar to fade out or stop across pages. **Stop music** or **Ctrl/Command + Shift + .** cancels loads, pending launches and playing music. Other media and timer sounds remain independent.

## Scenes

Stop the music and switch **Free launch** to **Scenes**. Set BPM, 4/4 launch quantization and the default action for empty slots. Edit the scene names at the right and select any empty cell to override its action. A square stops that track, an arrow keeps it playing. These settings apply to the current grid. Tempo and launch controls reset on restart.

Prepare the bank, then launch from the right column in Live. The first launch establishes the downbeat. Later launches use the audio clock with a 50 ms scheduling margin. Cancel an upcoming launch with **Cancel launch**. An invalid row leaves the current audio playing. A new valid row replaces the pending row.

Use trimmed, tempo-matched whole-bar loops in Toggle mode. Gate pads and duplicate groups are excluded from row launches. Check for leading silence, clicks and matching tempo by ear. Length checks cannot validate the musical content. There is no automatic warping or synchronization to the backing player.

## MIDI input

1. In Edit, connect MIDI and select an input. Select a pad to learn its Note or volume CC. You can also learn an absolute CC for tracks 1–8, backing or main output. Confirm before replacing a mapping.
2. For the original **AKAI APC mini**, choose the preset and review any replacements. It maps channel 1 CC 48–55 to tracks 1–8 and CC 56 to backing. The rightmost physical fader controls only backing. Main output remains independent. Note assignments and other ports are preserved. If your device sends different numbers, learn each fader manually.
3. Return to Live to play. Move a fader through its current value to take control, including after reconnecting or recovering audio. Live mode locks assignments. Re-select a disconnected device. Use on-screen controls when MIDI is unavailable.

Each pad stores its own gain. The eight track faders and the backing fader are shared across songs. Check levels when changing songs.

## Limits and recovery

- One audio owner per origin. Close the other playback tab before enabling audio. Avoid concurrent editing. After reload, enable and prepare again. Playback never resumes on its own after a reload.
- Use locally owned files. Reassign missing media or restore it from Trash, then prepare again. Try a trimmed WAV if decoding fails. Backing files are limited to 128 MiB. Each pad is limited to 16 MiB and 90 seconds. Decoded pad cache is limited to 128 MiB. Up to eight active pads can play.
- The control layout owns the engine, Web MIDI listener and music bar. The projection window does not host music. Settings store file IDs and mappings. The engine owns media URLs, gain nodes, decoded buffers and playback state. Clearing data stops playback before cleanup.
- Browser and packaged Electron tests use synthetic WAVs and measure the mix before system output. Verify real hardware, output levels, wired latency, sustained playback and MIDI disconnects separately before live use.

## Clip Gain

In Edit, set **Clip Gain** under the selected backing file or above the selected pad waveform. Drag the slider or enter a value from −70 to +6 dB in 0.1 dB steps. Enter or leaving the field commits a valid value. Escape discards the edit. The reset button restores 0 dB. Positive gain can overload the mix. Start with low monitoring levels and check the main meter.

Each song and pad stores its own value locally, even when sharing a file. Copying a pad copies its starting value. Replacing or clearing a backing file resets its trim for the next playback. Selecting a different song keeps the current audio unchanged. Existing setups start with 0 dB trim and retain the previous mixer levels and MIDI assignments.

- Backing audio passes through Clip Gain, backing fader and main output.
- Pad audio passes through Clip Gain, pad level, track fader and main output. Preview and scene launches use the same trim.
- A manual trigger on a reserved track can cancel a pending scene, including a scheduled stop. If another track needs a new quantized loop, wait for the pending scene or cancel it before triggering the loop.
