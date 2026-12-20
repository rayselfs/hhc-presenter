# Music and Pads

## First rehearsal

1. Open **Music & Pads** in the control window. Keep the system output low and use a disposable profile for testing. Choose **Edit**. Import a local backing file and select a pad before importing a short recording. Imports stay in the local Music Pads folder.
2. Choose **Trigger** for a sound effect, **Gate** to play while held, or **Toggle** to start and stop. Enable **Loop** separately. Give two alternate sounds the same nonempty group to crossfade between them. The same group crossfades for 250 ms during manual, legato and quantized switches. The pad fader stays live throughout the fade.
3. Choose **Enable audio**, then **Prepare**. This loads the current bank without starting playback. In Edit, preview uses the main output. Stop playback before previewing. Starting the backing, switching to Live or leaving Music ends the preview. In **Live**, start the backing and press a pad. Use the channel faders, individual pad gain and main fader. Use the song, bank and slot in the stop list to distinguish clips with the same name, even after changing banks.
4. Pause or stop the backing to leave the pads playing. Selecting a different song is silent. Prepare that song and press play to replace the backing. The book and film icons open Bible and Media. The timer button follows normal timer projection rules.
5. The music bar identifies the playing and selected songs across pages. Use it to fade out, stop or return to Music when a launch fails. **Stop music** or **Ctrl/Command + Shift + .** cancels loads, pending launches and playing music. Other media and timer sounds remain independent.

## Scenes

Stop the music and switch **Free launch** to **Scenes**. Set BPM, 4/4 launch quantization and the default action for empty slots. Edit the scene names at the right and select any empty cell to override its action. A square stops that track, an arrow keeps it playing. These settings apply to the current grid. Tempo and launch controls reset on restart.

Prepare the bank, then launch from the right column in Live. The first launch establishes the downbeat. Later launches use the audio clock with a 50 ms scheduling margin. Cancel an upcoming launch with **Cancel launch**. An invalid or over-capacity launch keeps the previous schedule and current audio intact. A new valid row replaces the pending row.

Preparing a different bank retains the samples needed by the running follow sequence. If the cache limit is reached, wait for the sequence to end before preparing the new bank again.

Use trimmed, tempo-matched whole-bar loops in Toggle mode. A row with Gate or Repeat pads or duplicate groups cannot launch. Check for leading silence, clicks and matching tempo by ear. Length checks cannot validate the musical content. There is no automatic warping or synchronization to the backing player.

The status line shows the current scene, upcoming scene and target beat, including tracks scheduled to stop. Each track displays loop progress or time remaining for a one-shot. In Edit, choose an optional Follow Action on a row. After 1–128 bars it can repeat, advance (wrapping to the first row), jump to a specific row or stop the pad tracks. Use **Free launch** for a backing track with layered pads. **Scenes** uses the pad tracks alone. Check the next row before performing. Cancel the pending change to break the chain.

## Pad regions and timing

- Prepare a bank, enter Edit and select a pad. Drag the waveform handles or enter start and end times in seconds. The loop range must fit inside the trimmed region. Loop playback begins at the loop start. Use the note button to fit whole bars at the selected tempo. These settings leave the source file intact.
- Use the default launch behavior for immediate sound effects and free layering. For an individual pad, choose immediate, next beat or next bar. Row launches use the global setting. One quantized change can be pending at a time. Pressing a queued Trigger again keeps one hit on the beat. Pressing a queued Toggle again cancels it.
- Hold **Repeat** for a hit every beat or bar. A shorter sound leaves silence between hits. For Gate and Repeat, release all held keys and pads to stop. A second hold cancels a conflicting track change. **Legato** switches to another clip on the same track at the corresponding playback position. Use matching lengths for a seamless handoff.
- **M** mutes a track or backing. **S** lets you hear the selected channels through the main output. Neither changes the stored faders. Stereo meters hold overload indicators until clicked. A dash indicates unavailable metering. The sample peak display does not limit the output.

## MIDI input

1. In Edit, connect MIDI and select an input. Select a pad to learn its Note or volume CC. You can also learn an absolute CC for tracks 1–8, backing or main output. Confirm before replacing a mapping.
2. For the original **AKAI APC mini**, choose the preset and review any replacements. It maps channel 1 CC 48–55 to tracks 1–8 and CC 56 to backing. The rightmost physical fader controls only backing. Main output remains independent. Note assignments and other ports are preserved. If your device sends different numbers, learn each fader manually.
3. Return to Live to play. Move a fader through its current value to take control, including after reconnecting or recovering audio. Live mode locks assignments. After an input disconnects, check the device name and select it again, even when other MIDI devices remain connected. Use on-screen controls when MIDI is unavailable.

For the original APC mini, optionally enable the 8 × 8 grid in Edit and select the LED output separately. The grid follows the selected bank. Learned notes take priority. Red means unprepared, yellow ready, green playing and flashing green queued. After reconnecting the input, return to Edit, enable the grid again and select the LED output. Turning off the grid clears the lights when the output is still connected. Check the physical orientation, notes and colors in rehearsal before relying on them. This profile targets the original controller only.

Each pad stores its own gain. The eight track faders and the backing fader are shared across songs. Check levels when changing songs.

## Limits and recovery

- One audio owner per origin. Close the other playback tab before enabling audio. Avoid concurrent editing. After reload, enable and prepare again. Playback never resumes on its own after a reload.
- Use a single editing tab. If another tab has saved changes, this tab can still control playback but changes here are temporary. Reload before editing again. If settings are damaged, the saved copy stays untouched. Keep a backup before any recovery.
- Selecting the same file again preserves pad settings and mappings. When a replacement fails validation, the existing pad remains assigned. Select a failed pad in Edit to see its individual error. After importing a backing, a more recent selection takes precedence.
- Use locally owned files. Reassign missing media or restore it from Trash, then prepare again. Try a trimmed WAV if decoding fails. Backing files are limited to 128 MiB. Each pad is limited to 16 MiB and 90 seconds. Decoded pad cache is limited to 128 MiB. Up to eight active pads can play.
- The control layout owns the engine, Web MIDI listener and music bar. The projection window does not host music. Settings store file IDs and mappings. The engine owns media URLs, gain nodes, decoded buffers and playback state. Clearing data stops playback before cleanup.
- Browser and packaged Electron tests use synthetic WAVs and measure the mix before system output. Verify real hardware, output levels, wired latency, sustained playback and MIDI disconnects separately before live use.

## Clip Gain

In Edit, set **Clip Gain** under the selected backing file or above the selected pad waveform. Drag the slider or enter a value from −70 to +6 dB in 0.1 dB steps. Enter or leaving the field commits a valid value. Escape discards the edit. The reset button restores 0 dB. Positive gain can overload the mix. Start with low monitoring levels and check the main meter.

Each song and pad stores its own value locally, even when sharing a file. Copying a pad copies its starting value. Replacing or clearing a backing file resets its trim for the next playback. Selecting a different song keeps the current audio unchanged. Existing setups start with 0 dB trim and retain the previous mixer levels and MIDI assignments.

- Backing audio passes through Clip Gain, backing fader and main output.
- Pad audio passes through Clip Gain, pad level, track fader and main output. Preview and scene launches use the same trim.
- A manual trigger on a reserved track can cancel a pending scene, including a scheduled stop. If another track needs a new quantized loop, wait for the pending scene or cancel it before triggering the loop.
