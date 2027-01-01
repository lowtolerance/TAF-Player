# TAF-Player

A keyboard and mouse music player using the MIT-licensed TAF runtime subset in vendor, with a spectrum analyzer and waveform view derived from decoded stereo samples. The project renderer is shared with lowtolerance/TAF-Tracker.

## Start

Install Node 24 or 26 and a current FFmpeg distribution with ffmpeg, ffprobe and ffplay on PATH. Choose a build with libopenmpt for MOD, XM, S3M and IT.

~~~sh
git clone https://github.com/lowtolerance/TAF-Player.git
cd TAF-Player
npm ci
npm start -- ./music
npm start -- ./demo.tracker.json ./recording.wav
npm test
~~~

Pass local files or directories. With no arguments the working directory is scanned. Also supports MP3, Ogg, FLAC and direct HTTPS MP3 radio streams you have permission to play. Use trusted streams only. URLs are visible in the command line. No station directory, credential handling or playlist URL resolution is included. Radio resumes at live position.

Use a terminal at least 50 columns by 15 rows. Mouse support uses SGR reporting. Enter plays, Space pauses or resumes, S stops, N and P skip, Left and Right seek five seconds, +/- adjusts volume and V toggles the analyzer. A adds or removes the selection from the playlist, L switches views and R cycles repeat. Click the progress bar to seek. Q closes playback and exits.

Press **/** to filter the current list by title. Enter applies the filter,
then Enter plays the selected result. Esc cancels typing or clears an applied
filter. Searching leaves playback order alone. **G** jumps to the playing
track. In the playlist, **[** and **]** move the selection up or down one
place after you clear any filter. **?** opens the controls.

On a drag-capable terminal, drag the seek bar to preview a time and release
to seek once. Esc cancels the drag. Live streams cannot be scrubbed.
Reduced motion gives the analyzer's rows to the track list.

The ordered playlist of up to 128 local paths and preferences are stored in ~/.taf-player/playlist.json or TAF_PLAYER_HOME. Open the same directories to restore matching items. Streams are excluded from saved preferences. Position is estimated from decoded frames. Pause and seek restart decoding. Seeking depends on decoder support.

Opening part of your library keeps the other saved paths in their slots.
Only the files you opened are playable. Open their folders again to edit
the remaining entries. A track listed both directly and through a folder
appears once.

Set TEST_AUDIO=1 and SDL_AUDIODRIVER=dummy to run the native audio rehearsal with a disposable nonmusical test signal. No external audio is downloaded by the tests.


## TAF 1.6 client support

Use `npm start -- --detect` at an interactive terminal to negotiate capabilities once.
Startup stays passive by default. Choose `--ansi` instead for keyboard-only CP437
or add `--keyboard-only` to disable pointer input. Add `--client-report` for a
redacted JSON report on stderr after exit. Use a literal `--` before filenames
matching options. Audio, file access and network permissions remain independent.
The vendored runtime source is pinned in `vendor/TAF-REVISION`. Embedded hosts
own their connection and should supply the scoped TAF app view directly.

With `--detect`, a client that supports RBI, such as Relay's experimental build, draws the app from
instructions. Add `--no-rbi` to stay in text, for example to copy from a Relay build without `VIEW1`.
Every other terminal gets the same output as before.

Pass `--bytes-per-second=2400` for adaptive drawing based on an estimated
link speed. File transfers keep their own limits. Use `--reduced-motion`
to set the caller's motion preference. Both work with passive `--ansi`
and with opt-in `--detect`.

The scope uses TAF's Waveform with half blocks on both CP437 and UTF-8.
Reduced motion keeps playback and the seek bar active and hides the
visualizer without changing its saved mode.
